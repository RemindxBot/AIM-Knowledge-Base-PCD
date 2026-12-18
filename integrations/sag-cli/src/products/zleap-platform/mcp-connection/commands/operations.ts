import { CliError, exitCodes } from "../../../../shared/cli/errors.js";
import type { AgentId } from "../../../../shared/agents/adapter.js";
import type { HttpMcpCommandOptions } from "../tool-execution/commands.js";
import { callHttpMcpTool, listHttpMcpTools } from "../tool-execution/commands.js";
import type { HttpMcpConnectionSpec } from "../../../../shared/mcp/connection.js";
import type { EnterpriseMcpCredentialStores } from "../connection/credentials.js";
import {
  type EnterpriseMcpConnection,
  type McpToolSummary,
  toMcpToolSummary,
} from "../connection/model.js";
import { classifyTools } from "../connection/risk.js";
import { resolveEnterpriseMcpSpec } from "../connection/runtime.js";
import {
  attachEnterpriseMcpConnection,
  connectEnterpriseMcp,
  detachEnterpriseMcpConnection,
  disconnectEnterpriseMcp,
  inspectEnterpriseMcpSkillStatus,
  inspectEnterpriseMcpStatus,
  installEnterpriseMcpSkill,
  resolveEnterpriseMcpConnection,
  uninstallEnterpriseMcpSkill,
  type ConnectEnterpriseMcpInput,
  type EnterpriseConnectReport,
  type EnterpriseMcpConnectRuntime,
  type EnterpriseMcpLifecycleHttpClient,
  type EnterpriseMcpStagesReport,
} from "../service.js";
import type { EnterpriseMcpConnectionStore } from "../connection/store.js";

export type EnterpriseMcpHttpClient = EnterpriseMcpLifecycleHttpClient;

const httpClient: EnterpriseMcpHttpClient = {
  async listTools(spec, options) {
    const listed = await listHttpMcpTools(spec, options);
    return { tools: listed.tools.map(toMcpToolSummary) };
  },
  callTool: callHttpMcpTool,
};

export interface EnterpriseMcpCommandRuntime {
  store: EnterpriseMcpConnectionStore;
  credentials: EnterpriseMcpCredentialStores;
  cliVersion: string;
  timeoutMs: number;
  client?: EnterpriseMcpHttpClient;
}

export interface EnterpriseMcpConnectionSelection {
  server?: string;
}

export type EnterpriseMcpLifecycleCommandRuntime = EnterpriseMcpConnectRuntime & {
  cliVersion: string;
  timeoutMs: number;
};

function connectionSummary(connection: EnterpriseMcpConnection, active?: boolean) {
  return {
    id: connection.id,
    endpoint: connection.url,
    toolCount: connection.toolSnapshot.count,
    risk: connection.toolSnapshot.risk,
    updatedAt: connection.updatedAt,
    ...(active === undefined ? {} : { active }),
  };
}

export async function connectEnterpriseMcpCommand(
  input: ConnectEnterpriseMcpInput,
): Promise<EnterpriseConnectReport> {
  return connectEnterpriseMcp(input);
}

async function resolveConnectionRuntime(
  runtime: EnterpriseMcpCommandRuntime,
  input: EnterpriseMcpConnectionSelection,
): Promise<{ connection: EnterpriseMcpConnection; spec: HttpMcpConnectionSpec }> {
  const connection = await resolveEnterpriseMcpConnection({
    store: runtime.store,
    ...(input.server === undefined ? {} : { server: input.server }),
  });
  return {
    connection,
    spec: await resolveEnterpriseMcpSpec(connection, runtime.credentials),
  };
}

function clientFor(runtime: EnterpriseMcpCommandRuntime): EnterpriseMcpHttpClient {
  return runtime.client ?? httpClient;
}

function commandOptions(runtime: EnterpriseMcpCommandRuntime): HttpMcpCommandOptions {
  return { cliVersion: runtime.cliVersion, timeoutMs: runtime.timeoutMs };
}

export async function listConnections(runtime: EnterpriseMcpCommandRuntime): Promise<{
  activeId: string | null;
  connections: ReturnType<typeof connectionSummary>[];
}> {
  const [state, connections] = await Promise.all([
    runtime.store.load(),
    runtime.store.list(),
  ]);
  return {
    activeId: state.activeId ?? null,
    connections: connections.map((connection) =>
      connectionSummary(connection, state.activeId === connection.id),
    ),
  };
}

export async function useConnection(
  runtime: EnterpriseMcpCommandRuntime,
  input: { server: string; dryRun: boolean },
): Promise<{
  connection: ReturnType<typeof connectionSummary>;
  dryRun: boolean;
  plannedActiveId: string;
}> {
  const connection = await resolveEnterpriseMcpConnection({
    store: runtime.store,
    server: input.server,
  });
  if (!input.dryRun) await runtime.store.use(connection.id);
  const active = await runtime.store.active();
  return {
    connection: connectionSummary(connection, active?.id === connection.id),
    dryRun: input.dryRun,
    plannedActiveId: connection.id,
  };
}

export async function statusConnection(
  runtime: EnterpriseMcpCommandRuntime,
  input: EnterpriseMcpConnectionSelection,
): Promise<{
  connection: ReturnType<typeof connectionSummary>;
  active: boolean;
}> {
  const connection = await resolveEnterpriseMcpConnection({
    store: runtime.store,
    ...(input.server === undefined ? {} : { server: input.server }),
  });
  const active = await runtime.store.active();
  const isActive = active?.id === connection.id;
  return { connection: connectionSummary(connection, isActive), active: isActive };
}

export async function listConnectionTools(
  runtime: EnterpriseMcpCommandRuntime,
  input: EnterpriseMcpConnectionSelection,
): Promise<{
  connection: ReturnType<typeof connectionSummary>;
  tools: McpToolSummary[];
  toolCount: number;
  risk: ReturnType<typeof classifyTools>;
}> {
  const { connection, spec } = await resolveConnectionRuntime(runtime, input);
  const tools = [
    ...(await clientFor(runtime).listTools(spec, commandOptions(runtime))).tools,
  ];
  return {
    connection: connectionSummary(connection),
    tools,
    toolCount: tools.length,
    risk: classifyTools(tools),
  };
}

export async function callConnectionTool(
  runtime: EnterpriseMcpCommandRuntime,
  input: EnterpriseMcpConnectionSelection & {
    tool: string;
    arguments_: Record<string, unknown>;
    yes: boolean;
  },
): Promise<{
  connection: ReturnType<typeof connectionSummary>;
  tool: string;
  result: unknown;
}> {
  const { connection, spec } = await resolveConnectionRuntime(runtime, input);
  const tools = await clientFor(runtime).listTools(spec, commandOptions(runtime));
  const tool = tools.tools.find((candidate) => candidate.name === input.tool);
  if (!tool) {
    throw new CliError("RESOURCE_NOT_FOUND", `找不到 MCP 工具：${input.tool}`, {
      exitCode: exitCodes.resourceNotFound,
    });
  }
  if (tool.annotations?.readOnlyHint !== true && !input.yes) {
    throw new CliError(
      "INVALID_ARGUMENT",
      `MCP 工具 ${input.tool} 可能会修改数据，需使用 --yes 确认`,
      {
        exitCode: exitCodes.invalidArgument,
        hint: "请检查工具参数，并使用 --yes 重新执行以确认。",
      },
    );
  }
  const result = await clientFor(runtime).callTool({
    spec,
    tool: input.tool,
    arguments_: input.arguments_,
    yes: input.yes,
    ...commandOptions(runtime),
  });
  return { connection: connectionSummary(connection), ...result };
}

export async function inspectConnectionStatus(
  runtime: EnterpriseMcpLifecycleCommandRuntime,
  input: EnterpriseMcpConnectionSelection,
) {
  return inspectEnterpriseMcpStatus({
    runtime,
    ...(input.server === undefined ? {} : { server: input.server }),
    timeoutMs: runtime.timeoutMs,
  });
}

export async function attachConnection(
  runtime: EnterpriseMcpLifecycleCommandRuntime,
  input: EnterpriseMcpConnectionSelection & {
    agent: AgentId;
    yes: boolean;
    dryRun: boolean;
    noSkill: boolean;
    confirm(message: string): Promise<boolean>;
  },
): Promise<EnterpriseMcpStagesReport> {
  return attachEnterpriseMcpConnection({
    runtime,
    ...(input.server === undefined ? {} : { server: input.server }),
    agent: input.agent,
    yes: input.yes,
    dryRun: input.dryRun,
    noSkill: input.noSkill,
    confirm: input.confirm,
    timeoutMs: runtime.timeoutMs,
  });
}

export async function detachConnection(
  runtime: EnterpriseMcpLifecycleCommandRuntime,
  input: EnterpriseMcpConnectionSelection & {
    agent: AgentId;
    yes: boolean;
    dryRun: boolean;
    confirm(message: string): Promise<boolean>;
  },
): Promise<EnterpriseMcpStagesReport> {
  return detachEnterpriseMcpConnection({
    runtime,
    ...(input.server === undefined ? {} : { server: input.server }),
    agent: input.agent,
    yes: input.yes,
    dryRun: input.dryRun,
    confirm: input.confirm,
  });
}

export async function disconnectConnection(
  runtime: EnterpriseMcpLifecycleCommandRuntime,
  input: EnterpriseMcpConnectionSelection & {
    yes: boolean;
    dryRun: boolean;
    confirm(message: string): Promise<boolean>;
  },
): Promise<EnterpriseMcpStagesReport> {
  return disconnectEnterpriseMcp({
    runtime,
    ...(input.server === undefined ? {} : { server: input.server }),
    yes: input.yes,
    dryRun: input.dryRun,
    confirm: input.confirm,
  });
}

export async function installSkill(
  runtime: EnterpriseMcpLifecycleCommandRuntime,
  input: {
    agent: AgentId;
    yes: boolean;
    dryRun: boolean;
    confirm(message: string): Promise<boolean>;
  },
): Promise<EnterpriseMcpStagesReport> {
  return installEnterpriseMcpSkill({ runtime, ...input });
}

export async function skillStatus(
  runtime: EnterpriseMcpLifecycleCommandRuntime,
  input: { agents: readonly AgentId[] },
) {
  return inspectEnterpriseMcpSkillStatus({ runtime, agents: input.agents });
}

export async function uninstallSkill(
  runtime: EnterpriseMcpLifecycleCommandRuntime,
  input: {
    agent: AgentId;
    yes: boolean;
    dryRun: boolean;
    force: boolean;
    confirm(message: string): Promise<boolean>;
  },
): Promise<EnterpriseMcpStagesReport> {
  return uninstallEnterpriseMcpSkill({ runtime, ...input });
}
