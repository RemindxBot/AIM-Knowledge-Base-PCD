import { registerPersonalWrites } from "./writes.js";
import type { Profile } from "../profile/schema.js";
import { toPersonalCliError, type SagClient } from "../knowledge/client.js";
import { loginLocalProfile, usesLocalProfile } from "../knowledge/local-write.js";
import { Option, type Command } from "commander";

import type { CliCommandTopology } from "../../../shared/cli/topology.js";
import { CliError, exitCodes } from "../../../shared/cli/errors.js";
import { success } from "../../../shared/cli/result.js";
import { renderJson } from "../../../shared/output/json.js";
import {
  connectLocalAgent,
  disconnectLocalAgent,
  listAgentHosts,
  statusLocalAgents,
} from "../agent-integration/commands.js";
import type { PersonalAgentId } from "../agent-integration/adapter.js";
import { login, logout, status } from "../authentication/auth.js";
import { queryCapabilities } from "../diagnostics/capabilities.js";
import { runDoctor } from "../diagnostics/doctor.js";
import { renderPersonalHuman, type SearchDisplayOptions } from "../human.js";
import { documentStatus, getDocument, listDocuments, selectDocumentSource } from "../knowledge/document.js";
import { getEntityContext, grep, outline, read } from "../knowledge/operations.js";
import { readImage } from "../knowledge/read-image.js";
import { MAX_IMAGE_MIB } from "../knowledge/local-api.js";
import {
  DEFAULT_MAX_READ_CHARS, parseChunkRequest, readChunk, type ChunkOptions,
} from "../knowledge/read-chunk.js";
import {
  MAX_SEARCH_TOP_K,
  parseSearchTopK,
  searchKnowledge,
  searchStrategies,
  type SearchStrategy,
} from "../knowledge/search.js";
import { getSource, listSources, sourceStatus } from "../knowledge/source.js";
import { localMcpDoctorChecks, testLocalMcp } from "../local-mcp/service.js";
import { createRuntimeContext, loginHint } from "../runtime-context.js";
import type { PersonalSagRuntime } from "../runtime.js";

interface GlobalOptions {
  json?: boolean;
  output?: "human" | "ndjson";
  quiet?: boolean;
  yes?: boolean;
  profile?: string;
  url?: string;
}

function commandOptions(topology: CliCommandTopology): GlobalOptions {
  return topology.program.opts<GlobalOptions>();
}

function emit(
  topology: CliCommandTopology,
  runtime: PersonalSagRuntime,
  data: unknown,
  searchDisplay?: SearchDisplayOptions,
): void {
  const options = commandOptions(topology);
  if (options.output === "ndjson") {
    runtime.writeNdjson?.(data);
    return;
  }
  runtime.writeStdout(
    options.json
      ? renderJson(success(data))
      : renderPersonalHuman(data, options.quiet ?? false, searchDisplay, options),
  );
}

async function personalContext(
  topology: CliCommandTopology,
  runtime: PersonalSagRuntime,
  purpose?: "login" | "status" | "logout" | "doctor",
  verificationUri?: string,
) {
  const options = commandOptions(topology);
  return createRuntimeContext<SagClient>({
    purpose,
    verificationUri,
    options: {
      ...(options.url !== undefined ? { url: options.url } : {}),
      ...(options.profile !== undefined ? { profile: options.profile } : {}),
    },
    environment: runtime.environment,
    configStore: runtime.configStore,
    credentialStore: runtime.credentialStore,
    createClient: runtime.createClient,
  });
}

function parseInteger(value: string): number {
  return Number.parseInt(value, 10);
}

function parsePositiveInteger(value: string): number {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new CliError("INVALID_ARGUMENT", "参数必须是正整数", {
      exitCode: exitCodes.invalidArgument,
    });
  }
  return parsed;
}

function parseAgent(value: string): PersonalAgentId {
  if (value === "codex" || value === "claude-code") return value;
  throw new CliError("INVALID_ARGUMENT", `Unsupported Agent: ${value}`, {
    exitCode: exitCodes.invalidArgument,
    hint: "Choose codex or claude-code.",
  });
}

async function selectedProfileName(
  topology: CliCommandTopology,
  runtime: PersonalSagRuntime,
): Promise<string> {
  const options = commandOptions(topology);
  if (options.profile) {
    await runtime.configStore.getProfile(options.profile);
    return options.profile;
  }
  return (await runtime.configStore.load()).currentProfile ?? "local";
}

async function selectedServerName(
  topology: CliCommandTopology,
  runtime: PersonalSagRuntime,
  explicitName?: string,
): Promise<{ profile: string; serverName: string }> {
  const profile = await selectedProfileName(topology, runtime);
  return {
    profile,
    serverName: explicitName ?? `sag-knowledge-${profile}`,
  };
}

function addProfileCommands(
  topology: CliCommandTopology,
  runtime: PersonalSagRuntime,
): void {
  const profile = topology.program
    .command("profile")
    .description("Manage SAG profiles");
  profile
    .command("add")
    .argument("<name>")
    .argument("<url>")
    .addOption(new Option("--deployment <deployment>").choices(["standard", "fnos"]))
    .addOption(new Option("--auth-mode <mode>").choices(["legacy", "device"]))
    .option("--api-prefix <path>", "Full API prefix including /client/v1/api")
    .addOption(new Option("--credential-store <store>").choices(["keychain", "file"]))
    .option("--session-file <path>", "Explicit absolute headless session file")
    .option(
      "--web-url <url>",
      "Explicit browser approval URL if the server cannot advertise one",
    )
    .option(
      "--timeout <milliseconds>",
      "Connection request budget",
      parsePositiveInteger,
      15000,
    )
    .option(
      "--retrieval-timeout <milliseconds>",
      "Retrieval budget",
      parsePositiveInteger,
      60000,
    )
    .option(
      "--upload-timeout <milliseconds>",
      "Upload budget",
      parsePositiveInteger,
      120000,
    )
    .option(
      "--job-timeout <milliseconds>",
      "Job wait budget",
      parsePositiveInteger,
      300000,
    )
    .action(
      async (
        name: string,
        url: string,
        options: {
          deployment?: Profile["deployment"];
          authMode?: Profile["authMode"];
          apiPrefix?: string;
          credentialStore?: Profile["credentialStore"];
          sessionFile?: string;
          webUrl?: string;
          timeout: number;
          retrievalTimeout: number;
          uploadTimeout: number;
          jobTimeout: number;
        },
      ) => {
        emit(
          topology,
          runtime,
          await runtime.configStore.addProfile(name, url, {
            ...(options.deployment ? { deployment: options.deployment } : {}),
            ...(options.authMode ? { authMode: options.authMode } : {}),
            ...(options.apiPrefix ? { apiBasePath: options.apiPrefix } : {}),
            ...(options.credentialStore
              ? { credentialStore: options.credentialStore }
              : {}),
            ...(options.sessionFile ? { sessionFile: options.sessionFile } : {}),
            ...(options.webUrl ? { webUrl: options.webUrl } : {}),
            timeouts: {
              connectionMs: options.timeout,
              retrievalMs: options.retrievalTimeout,
              uploadMs: options.uploadTimeout,
              jobWaitMs: options.jobTimeout,
            },
          }),
        );
      },
    );
  profile.command("list").action(async () => {
    emit(topology, runtime, await runtime.configStore.listProfiles());
  });
  profile
    .command("use")
    .argument("<name>")
    .action(async (name: string) => {
      emit(topology, runtime, await runtime.configStore.useProfile(name));
    });
  profile
    .command("show")
    .argument("[name]")
    .action(async (name?: string) => {
      emit(topology, runtime, await runtime.configStore.getProfile(name));
    });
  profile
    .command("remove")
    .argument("<name>")
    .action(async (name: string) => {
      if (
        !commandOptions(topology).yes &&
        !(await runtime.confirm(`Remove profile ${name}?`))
      ) {
        emit(topology, runtime, { removed: null, cancelled: true });
        return;
      }
      await runtime.configStore.removeProfile(name);
      emit(topology, runtime, { removed: name });
    });
}

function addAuthCommands(
  topology: CliCommandTopology,
  runtime: PersonalSagRuntime,
): void {
  const auth = topology.program.command("auth").description("Manage SAG credentials");
  auth
    .command("login")
    .option("--name <name>", "Exact existing local SAG name (a different name may rename the local user)")
    .option("--web-url <url>", "SAG approval page if the device endpoint does not advertise one")
    .option(
      "--no-browser",
      "Show the browser approval URL and user code without opening a browser",
    )
    .option("--client-name <name>", "Device name shown by the SAG server", "SAG CLI")
    .action(
      async (options: { name?: string; browser?: boolean; clientName: string; webUrl?: string }) => {
        const context = await personalContext(topology, runtime, "login", options.webUrl);
        if (context.session) {
          if (options.name !== undefined)
            throw new CliError("INVALID_ARGUMENT", "Select the SAG account in the browser for device login", {
              exitCode: exitCodes.invalidArgument,
            });
          if (
            context.connection.profile?.credentialStore !== "file" &&
            runtime.credentialStore.kind !== "keychain"
          )
            throw new CliError(
              "CONFIG_CONFLICT",
              "Device login requires a writable system credential store or an explicit file session store",
              {
                exitCode: exitCodes.configConflict,
                hint: "Use profile add --credential-store file --session-file <absolute-path> for headless automation.",
              },
            );
          try {
            const attempt = await context.session.beginAuthorization(
              options.clientName,
            );
            if (attempt.approvalRequired === false) {
              runtime.writeStderr?.(
                "Recovering the previously approved device session.\n",
              );
            } else {
              runtime.writeStderr?.(
                `Approve ${attempt.userCode} at ${attempt.verificationUri}\n`,
              );
              if (options.browser !== false && runtime.openBrowser)
                await runtime
                  .openBrowser(attempt.verificationUri)
                  .catch(() =>
                    runtime.writeStderr?.(
                      "Open the approval URL manually to continue.\n",
                    ),
                  );
            }
            const controller = new AbortController();
            const abort = () => controller.abort();
            process.once("SIGINT", abort);
            process.once("SIGTERM", abort);
            try {
              emit(
                topology,
                runtime,
                await context.session.completeAuthorization(attempt, {
                  signal: controller.signal,
                }),
              );
            } finally {
              process.removeListener("SIGINT", abort);
              process.removeListener("SIGTERM", abort);
            }
          } catch (error) {
            throw toPersonalCliError(error);
          }
          return;
        }
        if (
          context.clientOptions.apiBasePath?.endsWith("/client/v1/api") &&
          !context.connection.environmentToken
        )
          throw new CliError(
            "INVALID_ARGUMENT",
            "Create a device profile before authorizing this client-v1 endpoint",
            { exitCode: exitCodes.invalidArgument },
          );
        if (context.connection.detectedMode === "local" && !options.name && !process.stdin.isTTY)
          throw new CliError("AUTH_REQUIRED", "Run sag auth login --name with the exact existing local SAG name.", {
            exitCode: exitCodes.authRequired,
          });
        emit(
          topology,
          runtime,
          await login({
            credentialRef: context.credentialRef,
            ...(context.connection.environmentToken
              ? { environmentToken: context.connection.environmentToken }
              : {}),
            ...(options.name ? { name: options.name } : {}),
            promptName: runtime.promptName,
            authenticate: (name) => usesLocalProfile(context.connection)
              ? loginLocalProfile(context.connection, context.clientOptions, runtime.credentialStore.kind, name)
              : runtime
                .createClient({
                  origin: context.connection.url,
                  apiBasePath: context.clientOptions.apiBasePath ?? "/api/v1",
                })
                .login(name),
            validate: async (token) =>
              runtime.createClient({ ...context.clientOptions, token }).me(),
            store: runtime.credentialStore,
          }),
        );
      },
    );
  auth.command("status").action(async () => {
    const context = await personalContext(topology, runtime, "status");
    const showStatus = <T extends { authenticated: boolean }>(result: T) => {
      const { detectedMode, url } = context.connection;
      emit(topology, runtime, detectedMode ? {
        ...result, url, mode: detectedMode,
        ...(!result.authenticated ? { hint: loginHint(context.connection) } : {}),
      } : result);
    };
    if (context.session) {
      try {
        const saved = await context.session.status();
        if (!saved.authenticated) {
          showStatus(saved);
          return;
        }
        const remote = await context.session.session();
        showStatus({
          ...(await context.session.status()),
          user: remote.user,
        });
        return;
      } catch (error) {
        throw toPersonalCliError(error);
      }
    }
    showStatus(
      await status({
        credentialRef: context.credentialRef,
        ...(context.connection.environmentToken
          ? { environmentToken: context.connection.environmentToken }
          : {}),
        validate: async (token) =>
          runtime.createClient({ ...context.clientOptions, token }).me(),
        store: runtime.credentialStore,
      }),
    );
  });
  auth.command("logout").action(async () => {
    const context = await personalContext(topology, runtime, "logout");
    if (context.connection.environmentToken) {
      emit(topology, runtime, {
        authenticated: true,
        staticOverride: true,
        hint: "Unset SAG_TOKEN to stop using the static access override; saved authorization was retained.",
      });
      return;
    }
    if (context.session) {
      try {
        await context.session.revoke();
        emit(topology, runtime, {
          authenticated: false,
          credentialRef: context.credentialRef,
        });
        return;
      } catch (error) {
        throw toPersonalCliError(error);
      }
    }
    emit(
      topology,
      runtime,
      await logout({
        credentialRef: context.credentialRef,
        store: runtime.credentialStore,
      }),
    );
  });
}

// Commander consumes global --url even after a subcommand. Only for read-image
// separate the connection option before the verb from the resource after it.
// Leave normal global flags (including a trailing --json) with the root.
function separateImageUrl(root: Command, child: Command): void {
  if (child.name() !== "read-image") return;
  const argv = (root as Command & { rawArgs: string[] }).rawArgs;
  let afterCommand = false;
  let origin: string | undefined;
  let resource: string | undefined;
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") break;
    if (arg === "--profile" || arg === "--output" || arg === "--dest") {
      i++;
    } else if (arg === "read-image") {
      afterCommand = true;
    } else if (arg === "--url" || arg.startsWith("--url=")) {
      const value = arg === "--url" ? argv[++i] : arg.slice(6);
      if (!value?.trim() || (afterCommand ? resource : origin) !== undefined) {
        throw new CliError("INVALID_ARGUMENT", "Expected one image --url after read-image", {
          exitCode: exitCodes.invalidArgument,
        });
      }
      if (afterCommand) resource = value;
      else origin = value;
    }
  }
  root.setOptionValue("url", origin);
  if (resource !== undefined) child.setOptionValueWithSource("url", resource, "cli");
}

function addKnowledgeCommands(
  topology: CliCommandTopology,
  runtime: PersonalSagRuntime,
): void {
  const program = topology.program;
  program.command("doctor").action(async () => {
    const context = await personalContext(topology, runtime, "doctor");
    if (context.connection.profile?.authMode === "device" || context.connection.detectedMode === "password") {
      const info = await context.client.clientInfo!();
      const current = await context.client.currentSession!();
      emit(topology, runtime, {
        status: "pass",
        url: context.connection.url,
        protocol: info.protocol,
        deployment: info.deployment,
        serverId: info.server_id,
        user: current.user,
        session: { id: current.session_id, generation: current.generation },
        checks: [
          {
            name: "service",
            status: "pass",
            code: "CLIENT_V1",
            detail: "Client protocol available",
          },
          {
            name: "authentication",
            status: "pass",
            code: "SESSION_ACTIVE",
            detail: "Device session accepted",
          },
        ],
      });
      return;
    }
    emit(
      topology,
      runtime,
      await runDoctor(
        context.client,
        {
          url: context.connection.url,
          ...(context.connection.profileName
            ? { profileName: context.connection.profileName }
            : {}),
        },
        runtime.localMcpAvailable === false
          ? undefined
          : () => localMcpDoctorChecks(runtime.localMcp, { timeoutMs: 15_000 }),
      ),
    );
  });

  program
    .command("capabilities")
    .description("Show SAG service capabilities, source counts and verified access")
    .action(async () => {
      const context = await personalContext(topology, runtime);
      emit(topology, runtime, await queryCapabilities(context));
    });

  const source = program.command("source").description("Inspect SAG sources");
  source.command("list").action(async () => {
    const context = await personalContext(topology, runtime);
    emit(topology, runtime, await listSources(context.client));
  });
  source
    .command("get")
    .argument("<source-id>")
    .action(async (sourceId: string) => {
      const context = await personalContext(topology, runtime);
      emit(topology, runtime, await getSource(context.client, sourceId));
    });
  source
    .command("status")
    .argument("[source-id]")
    .action(async (sourceId: string | undefined) => {
      const context = await personalContext(topology, runtime);
      emit(topology, runtime, await sourceStatus(context.client, sourceId));
    });

  const document = program.command("document").description("Inspect SAG documents");
  const sourceHelp = "Knowledge source ID (otherwise use the configured default or the only available source)";
  document
    .command("list")
    .option("--source <source-id>", sourceHelp)
    .action(async (options: { source?: string }) => {
      const context = await personalContext(topology, runtime);
      const sourceId = await selectDocumentSource(context, options.source);
      emit(topology, runtime, await listDocuments(context.client, sourceId));
    });
  document
    .command("get")
    .argument("<document-id>")
    .option("--source <source-id>", sourceHelp)
    .action(async (documentId: string, options: { source?: string }) => {
      const context = await personalContext(topology, runtime);
      const sourceId = await selectDocumentSource(context, options.source, documentId);
      emit(topology, runtime, await getDocument(context.client, sourceId, documentId));
    });
  document
    .command("status")
    .argument("[document-id]")
    .option("--source <source-id>", sourceHelp)
    .action(async (documentId: string | undefined, options: { source?: string }) => {
      const context = await personalContext(topology, runtime);
      const sourceId = await selectDocumentSource(context, options.source, documentId);
      emit(topology, runtime, await documentStatus(context.client, sourceId, documentId));
    });

  program
    .command("search")
    .argument("<query>")
    .option("--source <source-id...>")
    .option("--top-k <number>", `Maximum result count (1-${MAX_SEARCH_TOP_K})`, parseSearchTopK)
    .addOption(new Option("--strategy <strategy>").choices([...searchStrategies]))
    .action(
      async (
        query: string,
        options: {
          source?: string[];
          topK?: number;
          strategy?: SearchStrategy;
        },
      ) => {
        // The SDK trims and deduplicates IDs, but drops an empty list and widens the search.
        if (options.source !== undefined && !options.source.some((id) => id.trim() !== "")) {
          throw new CliError("INVALID_ARGUMENT", "--source requires at least one non-blank source ID", {
            exitCode: exitCodes.invalidArgument,
          });
        }
        const context = await personalContext(topology, runtime);
        emit(
          topology,
          runtime,
          await searchKnowledge(context, query, {
            ...(options.source !== undefined ? { sourceIds: options.source } : {}),
            ...(options.topK !== undefined ? { topK: options.topK } : {}),
            ...(options.strategy ? { strategy: options.strategy } : {}),
          }),
          {
            topK: options.topK,
            origin: context.clientOptions.origin,
            apiBasePath: context.clientOptions.apiBasePath,
          },
        );
      },
    );
  program
    .command("outline")
    .argument("<document-id>")
    .requiredOption("--source <source-id>")
    .action(async (documentId: string, options: { source: string }) => {
      const context = await personalContext(topology, runtime);
      emit(
        topology,
        runtime,
        await outline(context.client, options.source, documentId),
      );
    });
  program
    .command("grep")
    .argument("<pattern>")
    .requiredOption("--source <source-id>")
    .option("--limit <number>", "Maximum result count", parseInteger)
    .action(async (pattern: string, options: { source: string; limit?: number }) => {
      const context = await personalContext(topology, runtime);
      emit(
        topology,
        runtime,
        await grep(context.client, options.source, pattern, options.limit),
      );
    });
  program
    .command("read")
    .argument("<document-id>")
    .requiredOption("--source <source-id>")
    .option("--offset <number>", "Starting line (1-based)", parseInteger)
    .option("--limit <number>", "Lines to read", parseInteger)
    .action(
      async (
        documentId: string,
        options: { source: string; offset?: number; limit?: number },
      ) => {
        const context = await personalContext(topology, runtime);
        emit(
          topology,
          runtime,
          await read(
            context.client,
            options.source,
            documentId,
            options.offset,
            options.limit,
          ),
        );
      },
    );
  program
    .command("read-chunk")
    .description("Read a search hit by --evidence-ref or by --source and --chunk")
    .option("--evidence-ref <reference>", "Local evidence reference returned by sag search")
    .option("--source <source-id>", "Knowledge source ID (requires --chunk)")
    .option("--chunk <chunk-id>", "Chunk ID (requires --source)")
    .option("--offset <number>", "Starting Unicode code point, zero-based (default 0)")
    .option("--max-chars <number>", "Page size in code points, capped by defaults.maxReadChars (default "
      + DEFAULT_MAX_READ_CHARS + ")")
    .action(async (options: ChunkOptions) => {
      const request = parseChunkRequest(options);
      const context = await personalContext(topology, runtime);
      emit(topology, runtime, await readChunk(context, request));
    });
  program.hook("preSubcommand", separateImageUrl);
  program
    .command("read-image")
    .description(`Save one original SAG image (up to ${MAX_IMAGE_MIB} MiB). Place any service --url before read-image.`)
    .requiredOption("--url <image-url>", "SAG image URL from search or read-chunk")
    .requiredOption("--dest <file>", "New local file in an existing directory (no overwrite)")
    .action(async (options: { url: string; dest: string }) => {
      const context = await personalContext(topology, runtime);
      emit(topology, runtime, await readImage(context.clientOptions, options.url, options.dest));
    });
  program
    .command("get-entity")
    .argument("<name>")
    .requiredOption("--source <source-id>")
    .action(async (name: string, options: { source: string }) => {
      const context = await personalContext(topology, runtime);
      emit(
        topology,
        runtime,
        await getEntityContext(context.client, options.source, name),
      );
    });
}

function addLocalMcpCommand(
  topology: CliCommandTopology,
  runtime: PersonalSagRuntime,
): void {
  topology.mcp
    .command("test")
    .option("--source-id <source-id>")
    .option("--container <name-or-id>")
    .option("--timeout <milliseconds>", "MCP timeout", parsePositiveInteger, 15_000)
    .action(
      async (options: { sourceId?: string; container?: string; timeout: number }) => {
        emit(
          topology,
          runtime,
          await testLocalMcp(runtime.localMcp, {
            ...(options.sourceId ? { sourceId: options.sourceId } : {}),
            ...(options.container ? { container: options.container } : {}),
            timeoutMs: options.timeout,
          }),
        );
      },
    );
}

function addAgentCommands(
  topology: CliCommandTopology,
  runtime: PersonalSagRuntime,
): void {
  const agent = topology.program
    .command("agent")
    .description("Manage Agent MCP connections");
  agent.command("list").action(async () => {
    emit(topology, runtime, await listAgentHosts(runtime.localMcp));
  });
  agent
    .command("connect")
    .argument("<agent>", "codex or claude-code", parseAgent)
    .option("--source-id <source-id>")
    .option("--container <name-or-id>")
    .option("--name <server-name>")
    .option("--timeout <milliseconds>", "MCP timeout", parsePositiveInteger, 15_000)
    .option("--dry-run", "Show the plan without changing configuration")
    .action(
      async (
        agentId: PersonalAgentId,
        options: {
          sourceId?: string;
          container?: string;
          name?: string;
          timeout: number;
          dryRun?: boolean;
        },
      ) => {
        const selection = await selectedServerName(topology, runtime, options.name);
        emit(
          topology,
          runtime,
          await connectLocalAgent(runtime.localMcp, {
            agent: agentId,
            serverName: selection.serverName,
            profile: selection.profile,
            ...(options.sourceId ? { sourceId: options.sourceId } : {}),
            ...(options.container ? { container: options.container } : {}),
            timeoutMs: options.timeout,
            dryRun: options.dryRun ?? false,
            yes: commandOptions(topology).yes ?? false,
            confirm: runtime.confirm,
            now: () => new Date(),
          }),
        );
      },
    );
  agent
    .command("status")
    .argument("[agent]", "codex or claude-code", parseAgent)
    .option("--name <server-name>")
    .action(
      async (agentId: PersonalAgentId | undefined, options: { name?: string }) => {
        const selection = await selectedServerName(topology, runtime, options.name);
        emit(
          topology,
          runtime,
          await statusLocalAgents(runtime.localMcp, {
            ...(agentId ? { agent: agentId } : {}),
            serverName: selection.serverName,
          }),
        );
      },
    );
  agent
    .command("disconnect")
    .argument("<agent>", "codex or claude-code", parseAgent)
    .option("--name <server-name>")
    .action(async (agentId: PersonalAgentId, options: { name?: string }) => {
      const selection = await selectedServerName(topology, runtime, options.name);
      emit(
        topology,
        runtime,
        await disconnectLocalAgent(runtime.localMcp, {
          agent: agentId,
          serverName: selection.serverName,
          yes: commandOptions(topology).yes ?? false,
          confirm: runtime.confirm,
        }),
      );
    });
}

export function registerPersonalSagCommands(
  topology: CliCommandTopology,
  runtime: PersonalSagRuntime,
): void {
  addProfileCommands(topology, runtime);
  addAuthCommands(topology, runtime);
  addKnowledgeCommands(topology, runtime);
  registerPersonalWrites(topology, runtime, {
    context: () => personalContext(topology, runtime),
    emit: (value) => emit(topology, runtime, value),
  });
  if (!topology.mcp.parent) {
    topology.mcp.copyInheritedSettings(topology.program);
    topology.program.addCommand(topology.mcp);
  }
  addLocalMcpCommand(topology, runtime);
  addAgentCommands(topology, runtime);
}
