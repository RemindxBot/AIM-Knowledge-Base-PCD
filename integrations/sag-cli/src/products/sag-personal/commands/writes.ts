import path from "node:path";
import type { Command } from "commander";
import {
  inspectPersonalUpload,
  type PersonalWriteOptions,
  type SagClient as SdkClient,
} from "@zleap-ai/sag-sdk/personal";
import { CliError, exitCodes } from "../../../shared/cli/errors.js";
import type { CliCommandTopology } from "../../../shared/cli/topology.js";
import type { PersonalSagRuntime, CliSagClient } from "../runtime.js";
import type { RuntimeContext } from "../runtime-context.js";
import {
  PersonalOperationStore, operationDigest, rejectedSubmission,
} from "../knowledge/operation-store.js";
import { toPersonalCliError } from "../knowledge/client.js";
import { milliseconds, queryJob, waitForSubmission } from "../knowledge/jobs.js";
import { usesLocalProfile } from "../knowledge/local-write.js";
import { createLocalSource } from "../knowledge/local-source.js";
import { LocalUpload } from "../knowledge/local-upload.js";
import { ingestFailure, readIngest, type IngestOptions } from "../knowledge/ingest.js";
import { reprocessFailure, restartHint, verifyProcessJob } from "../knowledge/reprocess.js";
import { approveDocumentDelete, DeleteDeclined } from "../knowledge/delete.js";
interface WriteFlags {
  operationKey?: string;
  wait?: boolean;
  timeout?: number;
}
interface Hooks {
  context(): Promise<RuntimeContext<CliSagClient>>;
  emit(value: unknown): void;
}
const invalid = (message: string) =>
  new CliError("INVALID_ARGUMENT", message, { exitCode: exitCodes.invalidArgument });
function integer(input: string) {
  return milliseconds(Number(input));
}
function flags(command: Command, wait = false) {
  command.option("--operation-key <key>", "Reuse an explicit durable idempotency key");
  if (wait)
    command
      .option("--wait", "Wait for the returned job to reach a terminal state")
      .option("--timeout <milliseconds>", "Job wait deadline", integer);
  return command;
}
function writable(context: RuntimeContext<CliSagClient>): SdkClient {
  if (!context.clientOptions.apiBasePath?.endsWith("/client/v1/api"))
    throw invalid(
      "Personal writes require a client-v1 profile; add a profile with --auth-mode device",
    );
  return context.client as SdkClient;
}
async function cancellable<T>(operation: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  try {
    return await operation(controller.signal);
  } finally {
    process.removeListener("SIGINT", abort);
    process.removeListener("SIGTERM", abort);
  }
}
async function execute(
  runtime: PersonalSagRuntime,
  hooks: Hooks,
  operation: string,
  input: unknown,
  options: WriteFlags,
  run: (client: SdkClient, options: PersonalWriteOptions) => Promise<unknown>,
  resolved?: RuntimeContext<CliSagClient>,
) {
  const context = resolved ?? await hooks.context();
  const client = writable(context);
  const journal = new PersonalOperationStore(
    path.join(path.dirname(runtime.configStore.filePath), "personal-operations.json"),
  );
  const digest = operationDigest(input);
  const current = await client.currentSession();
  const metadata = await client.clientInfo();
  const { entry, claimed } = await journal.claim(
    `${context.connection.url}${context.clientOptions.apiBasePath}`,
    operation,
    digest,
    options.operationKey,
    {
      subject: current.user.id,
      serverId: metadata.server_id,
      sessionId: current.session_id,
    },
    [context.token, ...(context.clientOptions.diagnosticCredentials ?? []),
      (input as { confirmationToken?: string }).confirmationToken],
  );
  let result: unknown;
  let verified = false;
  try {
    if (!claimed) {
      // A 404 (or an empty recovery response) cannot prove non-submission.
      const original = await client.getOperation(entry.key);
      if (original.status === "pending") {
        hooks.emit({
          ...original,
          outcome: "unknown",
          operationKey: entry.key,
          hint: "Acceptance remains uncertain. Keep this key, query it again, and manually inspect the target knowledge before any replacement write.",
        });
        return;
      }
      if (original.status === "failed")
        throw new CliError(
          "SERVICE_NOT_READY",
          "Original operation failed; inspect its outcome before starting another write",
          {
            exitCode: exitCodes.serviceNotReady,
            details: {
              operationKey: entry.key,
              operationId: original.operation_id,
              outcome: "failed",
              status: original.http_status,
            },
          },
        );
      if (original.response === undefined)
        throw new CliError("INVALID_RESPONSE", "Missing original operation response", {
          exitCode: exitCodes.internalError,
        });
      result = original.response;
    } else {
      result = await cancellable((signal) =>
        run(client, { idempotencyKey: entry.key, signal }),
      );
    }
    if (operation === "document.reprocess") {
      const request = input as { source: string; documentId: string; confirmationToken?: string };
      verifyProcessJob(result, { sourceId: request.source, documentId: request.documentId });
      if (request.confirmationToken && JSON.stringify(result).includes(request.confirmationToken))
        throw new CliError("INVALID_RESPONSE", "Unsafe reprocessing response", { exitCode: exitCodes.internalError });
    }
    verified = result !== undefined;
    await journal.completed(entry.key);
    if (options.wait && result && typeof result === "object") {
      const record = result as Record<string, unknown>;
      if (record.ok === true && !record.job_id && !("attempts" in record)) {
        hooks.emit({ ...record, operationKey: entry.key });
        return;
      }
      const request = input as { source?: string; sourceId?: string; documentId?: string };
      hooks.emit(await cancellable(signal => waitForSubmission(
        context.clientOptions, { ...record, operationKey: entry.key }, { signal, timeoutMs: options.timeout },
        {
          sourceId: request.source ?? request.sourceId, documentId: request.documentId,
          deletion: operation === "document.delete", reprocess: operation === "document.reprocess",
        },
      )));
      return;
    }
    hooks.emit(
      result && typeof result === "object"
        ? { ...result, operationKey: entry.key }
        : { result, operationKey: entry.key },
    );
  } catch (error) {
    const failure = toPersonalCliError(error);
    const mapped = operation === "document.ingest" ? ingestFailure(failure)
      : operation === "document.reprocess" ? reprocessFailure(failure) : failure;
    const rejected = claimed && rejectedSubmission.safeParse(mapped.metadata.status).success;
    throw new CliError(mapped.code, mapped.message, {
      exitCode: mapped.exitCode,
      ...mapped.metadata,
      details: {
        outcome: verified ? "confirmed" : rejected ? "failed" : "unknown",
        ...mapped.metadata.details, operationKey: entry.key,
        stage: operation === "document.reprocess" && mapped.metadata.details?.restartRequired
          ? "restart_confirmation" : verified && options.wait ? mapped.metadata.details?.stage ?? "write" : "write",
      },
      hint: mapped.hint ?? `Query sag operation get ${entry.key} before starting a replacement write.`,
    });
  }
}
async function confirmDelete(
  topology: CliCommandTopology,
  runtime: PersonalSagRuntime,
  message: string,
) {
  return (
    topology.program.opts<{ yes?: boolean }>().yes || (await runtime.confirm(message))
  );
}
function ingestValue(flag: string) {
  return (value: string, previous?: string) => {
    if (previous !== undefined) throw invalid("Specify " + flag + " only once");
    // Commander accepts the following option as a required argument if the value is missing.
    if (/^--(?:source|text|text-file|messages-file|title|wait|timeout|operation-key|json|output|profile|help)(?:=|$)/u.test(value))
      throw invalid("Expected a value after " + flag);
    return value;
  };
}
export function registerPersonalWrites(
  topology: CliCommandTopology,
  runtime: PersonalSagRuntime,
  hooks: Hooks,
) {
  const source = topology.program.commands.find(
    (command) => command.name() === "source",
  )!;
  const document = topology.program.commands.find(
    (command) => command.name() === "document",
  )!;
  flags(
    source
      .command("create")
      .description("Create a source (local SAG supports file_upload with empty config only)")
      .argument("<name>")
      .option("--description <text>")
      .option("--connector <kind>")
      .option("--config <json>"),
  ).action(
    async (
      name: string,
      options: WriteFlags & {
        description?: string;
        connector?: string;
        config?: string;
      },
    ) => {
      let config: Record<string, unknown> | undefined;
      if (options.config) {
        try {
          config = JSON.parse(options.config) as Record<string, unknown>;
        } catch {
          throw invalid("Invalid connector config JSON");
        }
      }
      const context = await hooks.context();
      if (usesLocalProfile(context.connection)) {
        if (options.connector !== undefined && options.connector !== "file_upload")
          throw invalid("Local source creation only supports --connector file_upload");
        if (options.config !== undefined && (!config || typeof config !== "object"
          || Array.isArray(config) || Object.keys(config).length !== 0))
          throw invalid("Local source creation only accepts an empty config object");
        hooks.emit(await cancellable(signal =>
          createLocalSource(context, name, options.description, options.operationKey, signal)));
        return;
      }
      const input = {
        name,
        ...(options.description ? { description: options.description } : {}),
        ...(options.connector ? { connector_kind: options.connector } : {}),
        ...(config ? { config } : {}),
      };
      await execute(runtime, hooks, "source.create", input, options,
        (client, write) => client.createSource(input, write), context);
    },
  );
  flags(
    source
      .command("update")
      .argument("<source-id>")
      .option("--name <name>")
      .option("--description <text>")
      .option("--status <status>"),
  ).action(
    async (
      sourceId: string,
      options: WriteFlags & {
        name?: string;
        description?: string;
        status?: "active" | "paused" | "error";
      },
    ) => {
      const input = {
        ...(options.name ? { name: options.name } : {}),
        ...(options.description === undefined
          ? {}
          : { description: options.description }),
        ...(options.status ? { status: options.status } : {}),
      };
      await execute(
        runtime,
        hooks,
        "source.update",
        { sourceId, input },
        options,
        (client, write) => client.updateSource(sourceId, input, write),
      );
    },
  );
  flags(source.command("sync").argument("<source-id>"), true).action(
    async (sourceId: string, options: WriteFlags) =>
      execute(runtime, hooks, "source.sync", { sourceId }, options, (client, write) =>
        client.syncSource(sourceId, write),
      ),
  );
  flags(source.command("delete").argument("<source-id>"), true).action(
    async (sourceId: string, options: WriteFlags) => {
      if (
        !(await confirmDelete(
          topology,
          runtime,
          `Delete source ${sourceId} and its documents?`,
        ))
      ) {
        hooks.emit({ cancelled: true });
        return;
      }
      await execute(
        runtime,
        hooks,
        "source.delete",
        { sourceId },
        options,
        (client, write) => client.deleteSource(sourceId, write),
      );
    },
  );
  flags(
    document
      .command("upload")
      .description("Upload one file to an explicit source (local SAG uses server limits, client-v1 also caps at 25 MiB)")
      .allowExcessArguments(false)
      .argument("<file>")
      .requiredOption("--source <source-id>", "Single target source ID", (value: string, previous?: string) => {
        if (previous !== undefined) throw invalid("Specify --source exactly once for upload");
        if (!value.trim() || value.trim().startsWith("-")) throw invalid("Expected a source ID after --source");
        return value;
      }),
    true,
  ).action(async (file: string, options: WriteFlags & { source: string }) => {
    const context = await hooks.context();
    if (usesLocalProfile(context.connection)) {
      const sourceId = options.source.trim();
      if (!/^[A-Za-z0-9_-]+$/u.test(sourceId)) throw invalid("Specify a valid --source ID for upload");
      hooks.emit(await cancellable(async signal => context.localWrite({
        operation: "documents.upload", sourceId, file: await LocalUpload.open(file),
      }, { operationKey: options.operationKey, wait: options.wait, timeoutMs: options.timeout, signal })));
      return;
    }
    let snapshot: Awaited<ReturnType<typeof inspectPersonalUpload>>;
    try {
      snapshot = await inspectPersonalUpload(file);
    } catch (error) {
      throw toPersonalCliError(error);
    }
    await execute(
      runtime,
      hooks,
      "document.upload",
      { source: options.source, ...snapshot },
      options,
      (client, write) =>
        client.uploadDocument(options.source, file, {
          ...write,
          expectedSha256: snapshot.sha256,
        }),
      context,
    );
  });
  flags(
    document
      .command("ingest")
      .description("Submit text or messages to one explicit source. Use --wait to check processing.")
      .allowExcessArguments(false)
      .requiredOption("--source <source-id>", "Single target source ID", ingestValue("--source"))
      .option("--text <text>", "Plain text or Markdown", ingestValue("--text"))
      .option("--text-file <file>", "UTF-8 text or Markdown file", ingestValue("--text-file"))
      .option("--messages-file <file>", "UTF-8 JSON array of messages with text", ingestValue("--messages-file"))
      .option("--title <title>", "Optional document title", ingestValue("--title")),
    true,
  ).action(async (options: WriteFlags & IngestOptions) => {
    const sourceId = options.source.trim();
    if (!sourceId || sourceId.startsWith("-")) throw invalid("Expected a source ID after --source");
    const context = await hooks.context();
    const local = usesLocalProfile(context.connection);
    if (local && !/^[A-Za-z0-9_-]+$/u.test(sourceId)) throw invalid("Specify a valid --source ID for ingest");
    const input = await readIngest(options, local);
    if (local) {
      hooks.emit(await cancellable(signal => context.localWrite({
        operation: "documents.ingest", sourceId, ...input,
      }, { operationKey: options.operationKey, wait: options.wait, timeoutMs: options.timeout, signal })));
      return;
    }
    await execute(
      runtime,
      hooks,
      "document.ingest",
      { source: options.source, input },
      options,
      (client, write) => client.ingestDocument(options.source, input, write),
      context,
    );
  });
  flags(
    document.command("reprocess")
      .description("Request or track processing of a document. Confirm local restarts in the SAG UI.")
      .allowExcessArguments(false)
      .argument("<document-id>")
      .requiredOption("--source <source-id>", "Single target source ID", (value: string, previous?: string) => {
        if (previous !== undefined) throw invalid("Specify --source exactly once for reprocess");
        return value;
      })
      .option("--restart-confirmation <token>", "Explicit server-issued confirmation for client-v1 only",
        (value: string, previous?: string) => {
          if (previous !== undefined || !/^[A-Za-z0-9_-]{32,128}$/u.test(value))
            throw invalid("Expected one server-issued restart confirmation. " + restartHint);
          return value;
        }),
    true,
  ).action(async (documentId: string, options: WriteFlags & { source: string; restartConfirmation?: string }) => {
    const sourceId = options.source.trim();
    documentId = documentId.trim();
    if (![sourceId, documentId].every(id => /^[A-Za-z0-9_][A-Za-z0-9_-]*$/u.test(id)))
      throw invalid("Specify a valid source ID and document ID for reprocess");
    const context = await hooks.context();
    const confirmationToken = options.restartConfirmation;
    if (usesLocalProfile(context.connection)) {
      if (confirmationToken !== undefined) throw invalid("Local CLI does not accept restart tokens. " + restartHint);
      hooks.emit(await cancellable(signal => context.localWrite({
        operation: "documents.reprocess", sourceId, documentId,
      }, { operationKey: options.operationKey, wait: options.wait, timeoutMs: options.timeout, signal })));
      return;
    }
    const confirmation = confirmationToken ? { confirmationToken } : {};
    await execute(runtime, hooks, "document.reprocess", { source: sourceId, documentId, ...confirmation },
      options, (client, write) => client.reprocessDocument(sourceId, documentId, { ...write, ...confirmation }), context);
  });
  flags(
    document.command("delete")
      .description("Permanently remove one document and its derived knowledge from the current source version. Saved snapshots may retain copies. Use --yes only with explicit user approval.")
      .allowExcessArguments(false)
      .argument("<document-id>")
      .requiredOption("--source <source-id>", "Single target source ID", (value: string, previous?: string) => {
        if (previous !== undefined) throw invalid("Specify --source exactly once for delete");
        return value;
      }),
    true,
  ).action(async (documentId: string, options: WriteFlags & { source: string }) => {
    const sourceId = options.source.trim();
    documentId = documentId.trim();
    if (![sourceId, documentId].every(id => /^[A-Za-z0-9_][A-Za-z0-9_-]*$/u.test(id)))
      throw invalid("Specify one valid source ID and one document ID for deletion");
    const global = topology.program.opts<{ yes?: boolean; json?: boolean; output?: string }>();
    if (!global.yes && (global.json || global.output === "ndjson" || !process.stdin.isTTY || !process.stdout.isTTY))
      throw invalid("Deletion needs explicit confirmation. Verify the file and source and obtain user approval before using --yes.");
    const context = await hooks.context();
    const approveDelete = (message: string) => confirmDelete(topology, runtime, message);
    if (usesLocalProfile(context.connection)) {
      hooks.emit(await cancellable(signal => context.localWrite({
        operation: "documents.delete", sourceId, documentId,
      }, { operationKey: options.operationKey, wait: options.wait, timeoutMs: options.timeout, signal, approveDelete })));
      return;
    }
    // Preserve the SDK's explicit, non-interactive device path and operation recovery.
    const client = writable(context);
    if (!global.yes) {
      try {
        await approveDocumentDelete(client, { sourceId, documentId }, approveDelete);
      } catch (error) {
        if (!(error instanceof DeleteDeclined)) throw error;
        hooks.emit({ cancelled: true });
        return;
      }
    }
    await execute(runtime, hooks, "document.delete", { source: sourceId, documentId }, options,
      (sdk, write) => sdk.deleteDocument(sourceId, documentId, write), context);
  });
  for (const action of ["pause", "resume"] as const) {
    flags(
      document
        .command(action)
        .argument("<document-id>")
        .requiredOption("--source <source-id>"),
      true,
    )
      .option(
        "--restart-confirmation <token>",
        "Explicit server-issued restart confirmation for reprocess only",
      )
      .action(
        async (
          documentId: string,
          options: WriteFlags & { source: string; restartConfirmation?: string },
        ) => {
          if (options.restartConfirmation)
            throw invalid("--restart-confirmation is supported only for reprocess");
          await execute(
            runtime,
            hooks,
            `document.${action}`,
            { source: options.source, documentId },
            options,
            (client, write) => client[`${action}Document`](options.source, documentId, write),
          );
        },
      );
  }
  const job = topology.program
    .command("job")
    .description("Inspect or wait for personal SAG jobs");
  job
    .command("get")
    .argument("<job-id>")
    .action(async (jobId: string) => {
      const context = await hooks.context();
      hooks.emit(await cancellable(signal => queryJob(context.clientOptions, jobId, false, { signal })));
    });
  job
    .command("wait")
    .argument("<job-id>")
    .option("--timeout <milliseconds>", "Job wait deadline", integer)
    .option("--interval <milliseconds>", "Polling interval", integer)
    .action(async (jobId: string, options: { timeout?: number; interval?: number }) => {
      const context = await hooks.context();
      hooks.emit(await cancellable(signal => queryJob(context.clientOptions, jobId, true, {
        signal, timeoutMs: options.timeout, intervalMs: options.interval,
      })));
    });
  topology.program
    .command("operation")
    .description("Recover the original outcome of a write")
    .command("get")
    .argument("<operation-key>")
    .action(async (key: string) => {
      const context = await hooks.context();
      if (context.clientOptions.apiBasePath?.endsWith("/client/v1/api")) {
        hooks.emit(await writable(context).getOperation(key));
      } else {
        hooks.emit(await context.getLocalOperation(key));
      }
    });
}
