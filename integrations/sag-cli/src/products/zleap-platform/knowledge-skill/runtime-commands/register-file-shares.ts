import { InvalidArgumentError, type Command } from "commander";
import {
  FileShareVisitorClient,
  validateFileShareCreation,
  type FileShareReceiptKind,
} from "@zleap-ai/sag-sdk/enterprise";
import { ReportedSkillOutcome } from "../errors.js";
import { SkillError } from "../knowledge/model.js";
import { toSkillSdkError } from "../sdk-errors.js";
import type { KnowledgeSkillRuntime } from "../runtime.js";
import {
  readShareInput,
  downloadShareFile,
  type ShareInputOptions,
} from "./file-share-io.js";
import {
  shareClient,
  waitShareReceipt,
  withShareSignal,
} from "./file-share-operations.js";

type Options = ShareInputOptions & {
  origin?: string;
  space?: string;
  shareId?: string;
  etag?: string;
  name?: string;
  expiresIn?: "1d" | "7d" | "30d";
  file?: string[];
  folder?: string;
  yes?: boolean;
  dryRun?: boolean;
  offset?: number;
  limit?: number;
  cursor?: string;
  expectedVersion?: number;
  outputPath?: string;
  kind?: "drive" | "knowledge" | FileShareReceiptKind;
  resourceId?: string;
  parentFolder?: string;
  targetSpace?: string;
  targetFolder?: string;
  knowledgeBase?: string;
  requestKey?: string;
  receiptId?: string;
  wait?: boolean;
  timeout: number;
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
function id(value: string): string {
  if (!UUID.test(value)) throw new InvalidArgumentError("Expected a UUID");
  return value;
}
function number(value: string): number {
  const parsed = Number(value);
  if (!/^\d+$/u.test(value) || !Number.isSafeInteger(parsed))
    throw new InvalidArgumentError("Expected a nonnegative integer");
  return parsed;
}
function files(value: string, previous: string[] = []): string[] {
  return [...previous, id(value)];
}
function fail(message: string): never {
  throw new SkillError("INVALID_ARGUMENT", message, { exitCode: 2 });
}
function oneFile(options: Options): string {
  if (options.file?.length !== 1) fail("Select exactly one --file");
  return options.file[0]!;
}
function selection(options: Options) {
  if (Boolean(options.file?.length) === Boolean(options.folder))
    fail("Select one or more --file values or one --folder");
  return {
    ...(options.file?.length ? { file_ids: options.file } : {}),
    ...(options.folder ? { folder_id: options.folder } : {}),
  };
}
export function registerFileShareCommands(
  filesCommand: Command,
  runtime: KnowledgeSkillRuntime,
): void {
  const shares = filesCommand
    .command("shares")
    .description("Share management and anonymous file access");
  const command = (name: string, description: string) =>
    shares
      .command(name)
      .description(description)
      .option("--origin <origin>", "Target Open Link Origin");
  const source = (node: Command) =>
    node
      .option("--share-url <url>", "Share URL (prefer stdin or file)")
      .option("--share-url-file <path>", "Read share URL from a protected file")
      .option("--share-url-stdin", "Read share URL from stdin");
  const select = (node: Command) =>
    node
      .option("--file <uuid>", "Selected file ID; repeat for multiple files", files)
      .option("--folder <uuid>", "Selected source folder ID", id);
  const paging = (node: Command) =>
    node
      .option("--limit <count>", "Page size", number)
      .option("--cursor <cursor>", "Continuation cursor");
  const confirmation = (node: Command) =>
    node
      .option("--yes", "Confirm this write")
      .option("--dry-run", "Validate or preflight without accepting work");
  const waiting = (node: Command) =>
    node.option("--wait", "Wait for server work without owning or canceling it").option(
      "--timeout <seconds>",
      "Maximum wait, up to 3600 seconds",
      (value) => {
        const parsed = number(value);
        if (parsed > 3600)
          throw new InvalidArgumentError("Timeout must be at most 3600 seconds");
        return parsed;
      },
      60,
    );
  const confirm = (options: Options) => {
    if (
      !options.dryRun &&
      !options.yes &&
      !shares.optsWithGlobals<{ yes?: boolean }>().yes
    )
      throw new SkillError("CONFIRMATION_REQUIRED", "This write requires --yes", {
        exitCode: 2,
      });
  };
  const emit = (value: unknown) => runtime.account.presenter.emit(value);
  command("capabilities", "Inspect this Open Link's share operations").action(
    (options: Options) =>
      withShareSignal(async (signal) => {
        try {
          emit(
            await (await shareClient(runtime, options.origin)).capabilities({ signal }),
          );
        } catch (error) {
          if (error instanceof SkillError && error.code === "AUTH_REQUIRED") {
            emit({ authorized: false, operations: [], anonymous_read_available: true });
            return;
          }
          throw error;
        }
      }),
  );
  confirmation(
    select(
      command("create", "Create a share; returns its URL once")
        .requiredOption("--space <uuid>", "Source Drive Space", id)
        .requiredOption("--name <name>", "Share name")
        .option(
          "--expires-in <duration>",
          "1d, 7d or 30d",
          (value) => {
            if (!["1d", "7d", "30d"].includes(value))
              throw new InvalidArgumentError("Choose 1d, 7d or 30d");
            return value;
          },
          "7d",
        ),
    ),
  ).action((options: Options) =>
    withShareSignal(async (signal) => {
      confirm(options);
      const validity =
        options.expiresIn === "1d" ? 1 : options.expiresIn === "30d" ? 30 : 7;
      const input = validateFileShareCreation({
        drive_space_id: options.space!,
        name: options.name!,
        validity_days: validity,
        ...selection(options),
      });
      if (options.dryRun) {
        emit({ status: "planned", authorization_verified: false, plan: input });
        return;
      }
      try {
        emit(
          await (await shareClient(runtime, options.origin)).create(input, { signal }),
        );
      } catch (error) {
        const failure = toSkillSdkError(error);
        throw new SkillError(failure.code, failure.message, {
          exitCode: failure.exitCode,
          details: {
            recovery:
              "Creation is not retried. List shares to confirm; rotate explicitly if the one-time URL was lost.",
          },
        });
      }
    }),
  );
  paging(
    command(
      "list",
      "List shares owned by this account in a granted space",
    ).requiredOption("--space <uuid>", "Source Drive Space", id),
  ).action((options: Options) =>
    withShareSignal(async (signal) =>
      emit(
        await (
          await shareClient(runtime, options.origin)
        ).list(
          {
            spaceId: options.space!,
            ...(options.limit !== undefined ? { limit: options.limit } : {}),
            ...(options.cursor ? { cursor: options.cursor } : {}),
          },
          { signal },
        ),
      ),
    ),
  );
  for (const verb of ["rotate", "revoke"] as const) {
    command(
      verb,
      verb === "rotate"
        ? "Invalidate the old URL and return a replacement without extending expiry"
        : "Revoke share access; existing recipient copies remain",
    )
      .requiredOption("--space <uuid>", "Source Drive Space", id)
      .requiredOption("--share-id <uuid>", "Share ID", id)
      .requiredOption("--etag <etag>", "Current management ETag")
      .option("--yes", "Confirm invalidation")
      .action((options: Options) =>
        withShareSignal(async (signal) => {
          confirm(options);
          const client = await shareClient(runtime, options.origin);
          emit(
            await client[verb](
              {
                spaceId: options.space!,
                shareId: options.shareId!,
                etag: options.etag!,
              },
              { signal },
            ),
          );
        }),
      );
  }
  source(command("inspect", "Read a share without Open Link authorization"))
    .option("--folder <uuid>", "Browse one shared folder", id)
    .option("--offset <count>", "Entry offset", number)
    .option("--limit <count>", "Page size", number)
    .action((options: Options) =>
      withShareSignal(async (signal) => {
        const share = await readShareInput(options, signal);
        emit(
          await new FileShareVisitorClient(share.origin).inspect(
            share,
            {
              ...(options.folder ? { folderId: options.folder } : {}),
              ...(options.offset !== undefined ? { offset: options.offset } : {}),
              ...(options.limit !== undefined ? { limit: options.limit } : {}),
            },
            { signal },
          ),
        );
      }),
    );
  source(command("read", "Read one bounded text chunk from an anonymous share"))
    .requiredOption("--file <uuid>", "Shared file ID", files)
    .requiredOption(
      "--expected-version <number>",
      "Version returned by inspect",
      number,
    )
    .option("--offset <bytes>", "Next byte offset", number, 0)
    .action((options: Options) =>
      withShareSignal(async (signal) => {
        const file = oneFile(options);
        const share = await readShareInput(options, signal);
        emit(
          await new FileShareVisitorClient(share.origin).read(
            share,
            {
              fileId: file,
              offset: options.offset ?? 0,
              expectedVersion: options.expectedVersion!,
            },
            { signal },
          ),
        );
      }),
    );
  source(
    command(
      "preview",
      "Get preview metadata and, for PDF/images, a short-lived preview URL",
    ),
  )
    .requiredOption("--file <uuid>", "Shared file ID", files)
    .action((options: Options) =>
      withShareSignal(async (signal) => {
        const file = oneFile(options);
        const share = await readShareInput(options, signal);
        emit(
          await new FileShareVisitorClient(share.origin).preview(share, file, {
            signal,
          }),
        );
      }),
    );
  source(command("download", "Stream one shared file into a new local file"))
    .requiredOption("--file <uuid>", "Shared file ID", files)
    .requiredOption("--output-path <path>", "Destination; never overwritten")
    .action((options: Options) =>
      withShareSignal(async (signal) => {
        const file = oneFile(options);
        const share = await readShareInput(options, signal);
        emit(
          await downloadShareFile(
            options.outputPath!,
            () =>
              new FileShareVisitorClient(share.origin, { timeoutMs: 300_000 }).download(
                share,
                file,
                { signal },
              ),
            signal,
          ),
        );
      }),
    );
  paging(
    command("targets", "List writable granted destinations or their child folders")
      .requiredOption("--kind <kind>", "drive or knowledge", (value) => {
        if (value !== "drive" && value !== "knowledge")
          throw new InvalidArgumentError("Choose drive or knowledge");
        return value;
      })
      .option("--resource-id <uuid>", "List folders within this target", id)
      .option("--parent-folder <uuid>", "List this target folder's children", id),
  ).action((options: Options) =>
    withShareSignal(async (signal) =>
      emit(
        await (
          await shareClient(runtime, options.origin)
        ).targets(
          {
            kind: options.kind as "drive" | "knowledge",
            ...(options.resourceId ? { resourceId: options.resourceId } : {}),
            ...(options.parentFolder ? { parentFolderId: options.parentFolder } : {}),
            ...(options.limit !== undefined ? { limit: options.limit } : {}),
            ...(options.cursor ? { cursor: options.cursor } : {}),
          },
          { signal },
        ),
      ),
    ),
  );
  for (const kind of ["save", "import"] as const) {
    const node = waiting(
      confirmation(
        select(
          source(
            command(
              kind,
              kind === "save"
                ? "Save an independent copy to this Open Link's authorized Drive Space"
                : "Import supported shared files into an authorized Knowledge Base",
            ),
          ),
        ),
      ),
    )
      .requiredOption(
        "--request-key <key>",
        "Stable key for retries and status recovery",
      )
      .option("--target-folder <uuid>", "Destination subfolder", id);
    if (kind === "save")
      node.requiredOption("--target-space <uuid>", "Destination Drive Space", id);
    else
      node.requiredOption("--knowledge-base <uuid>", "Destination Knowledge Base", id);
    node.action((options: Options) =>
      withShareSignal(async (signal) => {
        confirm(options);
        const selected = selection(options);
        const share = await readShareInput(options, signal);
        const client = await shareClient(runtime, options.origin);
        const saveInput = {
          target_space_id: options.targetSpace!,
          ...(options.targetFolder ? { target_folder_id: options.targetFolder } : {}),
          ...selected,
        };
        const importInput = {
          target_knowledge_base_id: options.knowledgeBase!,
          ...(options.targetFolder ? { target_folder_id: options.targetFolder } : {}),
          ...selected,
        };
        if (options.dryRun) {
          const preflight =
            kind === "save"
              ? await client.preflightSave(share, saveInput, { signal })
              : await client.preflightImport(share, importInput, { signal });
          emit({ status: "planned", kind, preflight });
          return;
        }
        let receipt;
        try {
          receipt =
            kind === "save"
              ? await client.save(share, saveInput, {
                  signal,
                  requestKey: options.requestKey!,
                })
              : await client.importShare(share, importInput, {
                  signal,
                  requestKey: options.requestKey!,
                });
        } catch (error) {
          const failure = toSkillSdkError(error);
          throw new SkillError(failure.code, failure.message, {
            exitCode: failure.exitCode,
            details: {
              request_key: options.requestKey,
              kind,
              recovery: "Query status by this request key before submitting again.",
            },
            ...(failure.problemCode ? { problemCode: failure.problemCode } : {}),
          });
        }
        if (!options.wait) {
          emit({ status: "accepted", kind, request_key: options.requestKey, receipt });
          return;
        }
        const operationId = runtime.account.presenter.createUploadOperationId();
        runtime.account.presenter.emitShareProgress(
          {
            status: "accepted",
            kind,
            receipt_id: receipt.id,
            request_key: options.requestKey,
          },
          operationId,
        );
        const result = await waitShareReceipt(client, kind, receipt, {
          signal,
          timeout: options.timeout,
        });
        runtime.account.presenter.emitShareResult(
          { ...result, kind, request_key: options.requestKey },
          operationId,
        );
        if (signal.aborted) throw new ReportedSkillOutcome(130);
        if (result.status === "failed") throw new ReportedSkillOutcome(1);
      }),
    );
  }
  const receiptKind = (value: string) => {
    if (value !== "save" && value !== "import")
      throw new InvalidArgumentError("Choose save or import");
    return value;
  };
  paging(
    command("receipts", "List operations submitted by this Open Link")
      .requiredOption("--kind <kind>", "save or import", receiptKind)
      .option("--share-id <uuid>", "Filter to one share", id),
  ).action((options: Options) =>
    withShareSignal(async (signal) =>
      emit(
        await (
          await shareClient(runtime, options.origin)
        ).receipts(
          {
            kind: options.kind as FileShareReceiptKind,
            ...(options.shareId ? { shareId: options.shareId } : {}),
            ...(options.limit !== undefined ? { limit: options.limit } : {}),
            ...(options.cursor ? { cursor: options.cursor } : {}),
          },
          { signal },
        ),
      ),
    ),
  );
  waiting(
    command(
      "status",
      "Read or wait for this Open Link's receipt without a source token",
    )
      .requiredOption("--kind <kind>", "save or import", receiptKind)
      .option("--receipt-id <uuid>", "Accepted receipt ID", id)
      .option("--request-key <key>", "Original request key"),
  ).action((options: Options) =>
    withShareSignal(async (signal) => {
      if (Boolean(options.receiptId) === Boolean(options.requestKey))
        fail("Choose --receipt-id or --request-key");
      const client = await shareClient(runtime, options.origin);
      const kind = options.kind as FileShareReceiptKind;
      const receipt = await client.status(
        {
          kind,
          ...(options.receiptId ? { receiptId: options.receiptId } : {}),
          ...(options.requestKey ? { requestKey: options.requestKey } : {}),
        },
        { signal },
      );
      if (!options.wait) {
        emit({ kind, receipt });
        return;
      }
      const operationId = runtime.account.presenter.createUploadOperationId();
      runtime.account.presenter.emitShareProgress(
        { kind, receipt_id: receipt.id },
        operationId,
      );
      const result = await waitShareReceipt(client, kind, receipt, {
        signal,
        timeout: options.timeout,
      });
      runtime.account.presenter.emitShareResult({ ...result, kind }, operationId);
      if (signal.aborted) throw new ReportedSkillOutcome(130);
      if (result.status === "failed") throw new ReportedSkillOutcome(1);
    }),
  );
}
