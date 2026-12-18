import { isDeepStrictEqual } from "node:util";

import {
  connectionKey,
  fingerprintValue,
  type AgentId,
  type AgentMcpVerifier,
} from "../../../shared/agents/adapter.js";
import type { EnterpriseMcpVerificationReport } from "./connection/enterprise-mcp-verifier.js";
import { CliError, exitCodes } from "../../../shared/cli/errors.js";
import type { CredentialStore } from "../../../shared/credentials/store.js";
import type { HttpMcpConnectionSpec } from "../../../shared/mcp/connection.js";
import {
  attachEnterpriseMcp,
  detachEnterpriseMcp,
  inspectEnterpriseAgent,
  refreshManagedAgents,
  type EnterpriseMcpAgentRuntime,
} from "./agent-integration/service.js";
import type { EnterpriseMcpCredentialStores } from "./connection/credentials.js";
import {
  connectionIdForCollision,
  parseEnterpriseMcpCandidates,
  selectEnterpriseMcpCandidates,
  validateEnterpriseMcpServer,
  type EnterpriseMcpServerCandidate,
} from "./connection/import.js";
import type {
  EnterpriseMcpConnection,
  McpToolSummary,
  ParsedEnterpriseServer,
  StageResult,
  ToolRiskSummary,
} from "./connection/model.js";
import { classifyTools } from "./connection/risk.js";
import {
  inspectEnterpriseSkill,
  installEnterpriseSkill,
  uninstallEnterpriseSkill,
  type EnterpriseMcpSkillRuntime,
} from "./skill-installation/service.js";
import { resolveEnterpriseMcpSpec } from "./connection/runtime.js";
import type {
  EnterpriseMcpConnectionState,
  EnterpriseMcpConnectionStore,
} from "./connection/store.js";

export type EnterpriseMcpCollisionAction = "replace" | "keep-both";

export interface EnterpriseMcpServerChoice {
  serverKey: string;
}

export interface EnterpriseMcpCollisionChoice {
  serverKey: string;
  existingUrl: string;
  incomingUrl: string;
}

export interface EnterpriseMcpConnectRuntime {
  store: EnterpriseMcpConnectionStore;
  credentials: EnterpriseMcpCredentialStores;
  verifier: AgentMcpVerifier<EnterpriseMcpVerificationReport>;
  agents: EnterpriseMcpAgentRuntime;
  skill: EnterpriseMcpSkillRuntime;
  client?: EnterpriseMcpLifecycleHttpClient;
  now(): Date;
}

export interface EnterpriseMcpLifecycleHttpClient {
  listTools(
    spec: HttpMcpConnectionSpec,
    options: { cliVersion: string; timeoutMs: number },
  ): Promise<{ tools: readonly McpToolSummary[] }>;
  callTool(input: {
    spec: HttpMcpConnectionSpec;
    cliVersion: string;
    timeoutMs: number;
    tool: string;
    arguments_: Record<string, unknown>;
    yes: boolean;
  }): Promise<{ tool: string; result: unknown }>;
}

export interface EnterpriseConnectConnectionReport {
  serverKey: string;
  id: string;
  url: string;
  toolCount: number;
  risk: ToolRiskSummary;
  persisted: boolean;
}

export interface EnterpriseConnectReport {
  kind: "enterprise-mcp-stages";
  dryRun: boolean;
  activeId: string | null;
  plannedActiveId?: string;
  connections: EnterpriseConnectConnectionReport[];
  stages: StageResult[];
}

export interface ConnectEnterpriseMcpInput {
  runtime: EnterpriseMcpConnectRuntime;
  raw: string;
  requestedServers: readonly string[];
  requestedAgents: readonly AgentId[];
  credentialStore: EnterpriseMcpConnection["credentialStore"];
  collisionAction?: EnterpriseMcpCollisionAction;
  allowInsecureHttp: boolean;
  timeoutMs: number;
  yes: boolean;
  noSkill: boolean;
  dryRun: boolean;
  interactive: boolean;
  selectMcpServers(
    servers: readonly EnterpriseMcpServerChoice[],
  ): Promise<readonly string[]>;
  selectAgents(agents: readonly AgentId[]): Promise<readonly AgentId[]>;
  selectCollisionAction(
    collision: EnterpriseMcpCollisionChoice,
  ): Promise<EnterpriseMcpCollisionAction>;
}

interface VerifiedServer {
  parsed: ParsedEnterpriseServer;
  tools: McpToolSummary[];
  risk: ToolRiskSummary;
  observedAt: string;
}

const supportedAgents = ["codex", "claude-code", "workbuddy"] as const;

export async function resolveEnterpriseMcpConnection(input: {
  store: EnterpriseMcpConnectionStore;
  server?: string;
}): Promise<EnterpriseMcpConnection> {
  if (input.server !== undefined) {
    const id = input.server.trim();
    if (!id) {
      throw new CliError("INVALID_ARGUMENT", "企业 MCP 连接名称不能为空", {
        exitCode: exitCodes.invalidArgument,
      });
    }
    const connection = await input.store.get(id);
    if (connection) {
      return connection;
    }
    throw new CliError("RESOURCE_NOT_FOUND", `找不到企业 MCP 连接：${id}`, {
      exitCode: exitCodes.resourceNotFound,
    });
  }

  const connection = await input.store.active();
  if (connection) {
    return connection;
  }
  throw new CliError("RESOURCE_NOT_FOUND", "当前没有正在使用的企业 MCP 连接", {
    exitCode: exitCodes.resourceNotFound,
    hint: "请先选择或导入一个企业 MCP 连接。",
  });
}

async function restoreCredential(
  credentials: CredentialStore,
  reference: string,
  previous: string | null,
): Promise<void> {
  if (previous === null) {
    await credentials.delete(reference);
    return;
  }
  await credentials.set(reference, previous);
}

function assertCredentialRef(connection: EnterpriseMcpConnection): void {
  if (connection.credentialRef !== `enterprise-mcp/${connection.id}`) {
    throw new CliError("INVALID_ARGUMENT", "企业 MCP 凭据引用无效", {
      exitCode: exitCodes.invalidArgument,
    });
  }
}

async function restoreAndVerifyPersistence(input: {
  credentials: CredentialStore;
  store: EnterpriseMcpConnectionStore;
  reference: string;
  previousCredential: string | null;
  previousState: EnterpriseMcpConnectionState;
  failure: unknown;
  restoreConnection: boolean;
}): Promise<void> {
  const {
    credentials,
    failure,
    previousCredential,
    previousState,
    reference,
    restoreConnection,
    store,
  } = input;
  const recoveryFailures: unknown[] = [];
  const operations = await Promise.allSettled([
    ...(restoreConnection ? [store.restore({ previous: previousState })] : []),
    restoreCredential(credentials, reference, previousCredential),
  ]);
  if (restoreConnection && operations[0]?.status === "rejected") {
    recoveryFailures.push(operations[0].reason);
  }
  const credentialRestore = operations.at(-1);
  if (credentialRestore?.status === "rejected") {
    recoveryFailures.push(credentialRestore.reason);
  }

  const [stateReadback, credentialReadback] = await Promise.allSettled([
    store.load(),
    credentials.get(reference),
  ]);
  if (
    stateReadback.status === "rejected" ||
    !isDeepStrictEqual(stateReadback.value, previousState)
  ) {
    recoveryFailures.push(new Error("无法验证企业 MCP 连接是否已回滚"));
  }
  if (
    credentialReadback.status === "rejected" ||
    credentialReadback.value !== previousCredential
  ) {
    recoveryFailures.push(new Error("无法验证企业 MCP 凭据是否已回滚"));
  }

  if (recoveryFailures.length) {
    throw new AggregateError(
      [failure, ...recoveryFailures],
      "企业 MCP 持久化恢复过程中出现其他失败",
      { cause: failure },
    );
  }
}

async function recover(input: {
  credentials: CredentialStore;
  store: EnterpriseMcpConnectionStore;
  reference: string;
  previousCredential: string | null;
  previousState: EnterpriseMcpConnectionState;
  failure: unknown;
  restoreConnection: boolean;
}): Promise<never> {
  await restoreAndVerifyPersistence(input);
  throw input.failure;
}

export async function persistVerifiedConnection(input: {
  store: EnterpriseMcpConnectionStore;
  credentials: CredentialStore;
  connection: EnterpriseMcpConnection;
  encodedCredential: string;
}): Promise<void> {
  const { connection, credentials, encodedCredential, store } = input;
  assertCredentialRef(connection);

  await store.withPersistenceLock(async () => {
    const previousState = await store.load();
    const previousCredential = await credentials.get(connection.credentialRef);

    try {
      await credentials.set(connection.credentialRef, encodedCredential);
    } catch (failure) {
      return recover({
        credentials,
        store,
        reference: connection.credentialRef,
        previousCredential,
        previousState,
        failure,
        restoreConnection: false,
      });
    }

    try {
      await store.upsert(connection);
      const [persistedConnection, persistedCredential] = await Promise.all([
        store.get(connection.id),
        credentials.get(connection.credentialRef),
      ]);
      if (!isDeepStrictEqual(persistedConnection, connection)) {
        throw new Error("企业 MCP 连接未能持久化");
      }
      if (persistedCredential !== encodedCredential) {
        throw new Error("企业 MCP 凭据未能持久化");
      }
    } catch (failure) {
      return recover({
        credentials,
        store,
        reference: connection.credentialRef,
        previousCredential,
        previousState,
        failure,
        restoreConnection: true,
      });
    }
  });
}

function stageSuccess(
  stage: StageResult["stage"],
  target: string,
  status: Exclude<StageResult["status"], "failed">,
  message: string,
): StageResult {
  return { stage, target, ok: true, status, message };
}

function stageFailure(
  stage: StageResult["stage"],
  target: string,
  cause: unknown,
  message: string,
): StageResult {
  const code =
    cause instanceof CliError
      ? cause.code
      : stage === "verify" || stage === "reverify"
        ? "MCP_FAILED"
        : stage === "agent"
          ? "HOST_CONFIG_FAILED"
          : "INTERNAL_ERROR";
  return { stage, target, ok: false, status: "failed", code, message };
}

function unique<T>(values: readonly T[]): T[] {
  return [...new Set(values)];
}

async function selectServers(
  input: ConnectEnterpriseMcpInput,
  servers: readonly EnterpriseMcpServerCandidate[],
): Promise<EnterpriseMcpServerCandidate[]> {
  if (input.requestedServers.length) {
    return unique(
      selectEnterpriseMcpCandidates(servers, unique(input.requestedServers)).map(
        (server) => server.serverKey,
      ),
    ).map(
      (serverKey) =>
        servers.find(
          (server) => server.serverKey === serverKey,
        ) as EnterpriseMcpServerCandidate,
    );
  }
  if (!input.interactive) {
    throw new CliError(
      "INVALID_ARGUMENT",
      "请至少使用一次 --server 明确选择 MCP Server",
      {
        exitCode: exitCodes.invalidArgument,
        hint: "可重复使用 --server 选择多个 Server；--yes 不会自动选择目标。",
      },
    );
  }
  const requested = await input.selectMcpServers(
    servers.map((server) => ({
      serverKey: server.serverKey,
    })),
  );
  if (!requested.length) return [];
  return selectEnterpriseMcpCandidates(servers, unique(requested));
}

async function selectInstalledAgents(
  input: ConnectEnterpriseMcpInput,
): Promise<AgentId[]> {
  if (input.requestedAgents.length) return unique(input.requestedAgents);
  if (!input.interactive) return [];

  const detected = await Promise.all(
    supportedAgents.map(async (agent) => {
      try {
        await input.runtime.agents.adapters[agent].detect();
        return agent;
      } catch {
        return null;
      }
    }),
  );
  const installed = detected.filter((agent): agent is AgentId => agent !== null);
  return unique(await input.selectAgents(installed));
}

async function verifyServer(
  runtime: EnterpriseMcpConnectRuntime,
  server: ParsedEnterpriseServer,
  timeoutMs: number,
): Promise<VerifiedServer> {
  const report = await runtime.verifier.verify(server.connection, { timeoutMs });
  if (report.transport !== "streamable-http") {
    throw new CliError("MCP_FAILED", "企业 MCP 返回了不支持的传输类型", {
      exitCode: exitCodes.mcpFailed,
    });
  }
  const tools = [...report.tools];
  return {
    parsed: server,
    tools,
    risk: classifyTools(tools),
    observedAt: runtime.now().toISOString(),
  };
}

async function connectionIdentity(input: {
  connect: ConnectEnterpriseMcpInput;
  server: ParsedEnterpriseServer;
}): Promise<{ id: string; previous: EnterpriseMcpConnection | null }> {
  const preferred = await input.connect.runtime.store.get(input.server.preferredId);
  if (!preferred || preferred.url === input.server.connection.url) {
    return { id: input.server.preferredId, previous: preferred };
  }

  let action = input.connect.collisionAction;
  if (!action) {
    if (!input.connect.interactive) {
      throw new CliError(
        "CONFIG_CONFLICT",
        `MCP Server ${input.server.serverKey} 已保存为其他 URL`,
        {
          exitCode: exitCodes.configConflict,
          hint: "自动化请明确使用 --replace 或 --keep-both。",
        },
      );
    }
    action = await input.connect.selectCollisionAction({
      serverKey: input.server.serverKey,
      existingUrl: preferred.url,
      incomingUrl: input.server.connection.url,
    });
  }
  if (action === "replace") {
    return { id: input.server.preferredId, previous: preferred };
  }

  const id = connectionIdForCollision(
    input.server.serverKey,
    input.server.connection.url,
  );
  return { id, previous: await input.connect.runtime.store.get(id) };
}

function buildConnection(input: {
  verified: VerifiedServer;
  id: string;
  previous: EnterpriseMcpConnection | null;
  credentialStore: EnterpriseMcpConnection["credentialStore"];
  now: string;
}): EnterpriseMcpConnection {
  const { id, previous, verified } = input;
  return {
    id,
    serverKey: verified.parsed.serverKey,
    preferredId: verified.parsed.preferredId,
    transport: "streamable-http",
    url: verified.parsed.connection.url,
    headerNames: Object.keys(verified.parsed.connection.headers).sort((left, right) =>
      left.localeCompare(right),
    ),
    credentialStore: input.credentialStore,
    credentialRef: `enterprise-mcp/${id}`,
    toolSnapshot: {
      count: verified.tools.length,
      fingerprint: fingerprintValue(verified.tools),
      risk: verified.risk,
      observedAt: verified.observedAt,
    },
    createdAt: previous?.createdAt ?? input.now,
    updatedAt: input.now,
    lastVerifiedAt: input.now,
  };
}

function translatedAgentStage(result: StageResult): StageResult {
  return {
    ...result,
    message: result.ok
      ? result.status === "skipped"
        ? "Agent 中的企业 MCP 配置已经是最新状态。"
        : "Agent 中的企业 MCP 配置已完成并通过验证。"
      : "Agent 中的企业 MCP 配置未能更新，请检查该 Agent 后重试。",
  };
}

async function reverifyAgent(
  input: ConnectEnterpriseMcpInput,
  agent: AgentId,
  connectionId: string,
  spec: HttpMcpConnectionSpec,
): Promise<StageResult> {
  const target = `${agent}:${connectionId}`;
  try {
    await input.runtime.verifier.verify(spec, { timeoutMs: input.timeoutMs });
    return stageSuccess(
      "reverify",
      target,
      "updated",
      input.dryRun ? "已完成只读的最终验证计划。" : "Agent 接入后的 MCP 已再次验证。",
    );
  } catch (cause) {
    return stageFailure(
      "reverify",
      target,
      cause,
      "Agent 接入后的 MCP 最终验证失败，请检查该 Agent 后重试。",
    );
  }
}

async function attachSelectedAgent(input: {
  connect: ConnectEnterpriseMcpInput;
  connection: EnterpriseMcpConnection;
  spec: HttpMcpConnectionSpec;
  agent: AgentId;
}): Promise<{ stage: StageResult; connected: boolean }> {
  let confirmed = true;
  const runtime: EnterpriseMcpAgentRuntime = {
    ...input.connect.runtime.agents,
    confirm: async () => {
      confirmed = await input.connect.runtime.agents.confirm(
        `Agent ${input.agent} 中已有同名 MCP，是否由 sag-cli 接管并替换？`,
      );
      return confirmed;
    },
  };
  try {
    const result = await attachEnterpriseMcp(runtime, {
      connection: input.connection,
      spec: input.spec,
      agent: input.agent,
      yes: input.connect.yes,
      timeoutMs: input.connect.timeoutMs,
      dryRun: input.connect.dryRun,
    });
    return { stage: translatedAgentStage(result), connected: confirmed };
  } catch (cause) {
    return {
      stage: stageFailure(
        "agent",
        input.agent,
        cause,
        "Agent 中的企业 MCP 配置失败；已保存的连接不受影响。",
      ),
      connected: false,
    };
  }
}

function skippedAgentStage(agent: AgentId): StageResult {
  return stageSuccess(
    "agent",
    agent,
    "skipped",
    "MCP 未返回可用工具，已跳过新的 Agent 配置。",
  );
}

function skippedSkillStage(agent: AgentId): StageResult {
  return stageSuccess(
    "skill",
    agent,
    "skipped",
    "MCP 未返回可用工具，已跳过 Skill 安装。",
  );
}

async function installSkillForAgent(
  input: ConnectEnterpriseMcpInput,
  agent: AgentId,
): Promise<StageResult> {
  if (input.noSkill) {
    return stageSuccess("skill", agent, "skipped", "已按 --no-skill 跳过 Skill 安装。");
  }
  if (input.dryRun) {
    return stageSuccess(
      "skill",
      agent,
      "created",
      "已生成 Skill 安装计划，未写入文件或备份。",
    );
  }
  const result = await installEnterpriseSkill({ ...input.runtime.skill, agent });
  return {
    ...result,
    message: result.ok
      ? "企业 SAG MCP Skill 已安装。"
      : "Skill 安装失败；连接和 Agent MCP 配置保持不变。",
  };
}

export async function connectEnterpriseMcp(
  input: ConnectEnterpriseMcpInput,
): Promise<EnterpriseConnectReport> {
  const candidates = parseEnterpriseMcpCandidates(input.raw);
  const selected = await selectServers(input, candidates);
  const stages: StageResult[] = [];
  const verified: VerifiedServer[] = [];

  for (const candidate of selected) {
    let server: ParsedEnterpriseServer;
    try {
      server = validateEnterpriseMcpServer(candidate, {
        allowInsecureHttp: input.allowInsecureHttp,
      });
      stages.push(
        stageSuccess(
          "parse",
          candidate.serverKey,
          "created",
          "MCP Server 输入校验通过。",
        ),
      );
    } catch (cause) {
      stages.push(
        stageFailure(
          "parse",
          candidate.serverKey,
          cause,
          "MCP Server 输入校验失败，其他已选 Server 将继续处理。",
        ),
      );
      continue;
    }
    try {
      const result = await verifyServer(input.runtime, server, input.timeoutMs);
      verified.push(result);
      stages.push(
        stageSuccess(
          "verify",
          server.serverKey,
          "updated",
          "MCP 初始化和工具列表验证通过。",
        ),
      );
    } catch (cause) {
      stages.push(
        stageFailure(
          "verify",
          server.serverKey,
          cause,
          "MCP 验证失败，请检查该 Server 的地址和凭据。",
        ),
      );
    }
  }

  const agents = verified.length ? await selectInstalledAgents(input) : [];
  const initialActive = await input.runtime.store.active();
  const connections: EnterpriseConnectConnectionReport[] = [];
  const skillEligibleAgents = new Set<AgentId>();
  const zeroToolSkillAgents = new Set<AgentId>();
  const reverifications: Array<{
    agent: AgentId;
    connectionId: string;
    spec: HttpMcpConnectionSpec;
  }> = [];
  let plannedActiveId: string | undefined;

  for (const item of verified) {
    let connection: EnterpriseMcpConnection;
    let previous: EnterpriseMcpConnection | null;
    try {
      const identity = await connectionIdentity({
        connect: input,
        server: item.parsed,
      });
      previous = identity.previous;
      if (previous && previous.credentialStore !== input.credentialStore) {
        throw new CliError(
          "CONFIG_CONFLICT",
          "不能直接切换企业 MCP 的凭据存储；请先断开连接，再使用所需存储重新连接。",
          {
            exitCode: exitCodes.configConflict,
            hint: "先运行 sag mcp disconnect，再重新运行 sag mcp connect。",
          },
        );
      }
      connection = buildConnection({
        verified: item,
        id: identity.id,
        previous,
        credentialStore: input.credentialStore,
        now: input.runtime.now().toISOString(),
      });
      if (!input.dryRun) {
        await persistVerifiedConnection({
          store: input.runtime.store,
          credentials: input.runtime.credentials[input.credentialStore],
          connection,
          encodedCredential: JSON.stringify(item.parsed.connection.headers),
        });
        await input.runtime.store.use(connection.id);
      }
      plannedActiveId = connection.id;
      connections.push({
        serverKey: item.parsed.serverKey,
        id: connection.id,
        url: connection.url,
        toolCount: item.tools.length,
        risk: item.risk,
        persisted: !input.dryRun,
      });
      stages.push(
        stageSuccess(
          "persist",
          connection.id,
          previous ? "updated" : "created",
          input.dryRun
            ? "已生成连接和凭据保存计划，未写入本机状态。"
            : "连接元数据和凭据已保存。",
        ),
      );
    } catch (cause) {
      stages.push(
        stageFailure(
          "persist",
          item.parsed.serverKey,
          cause,
          cause instanceof CliError && cause.code === "CONFIG_CONFLICT"
            ? cause.message
            : "连接未能保存；其他 Server 不受影响。",
        ),
      );
      continue;
    }

    const successfulAgents = new Set<AgentId>();
    const refreshedAgents = new Set<AgentId>();
    if (previous) {
      try {
        const refreshed = await refreshManagedAgents(input.runtime.agents, {
          connection,
          spec: item.parsed.connection,
          timeoutMs: input.timeoutMs,
          dryRun: input.dryRun,
        });
        for (const result of refreshed) {
          const translated = translatedAgentStage(result);
          stages.push(translated);
          if (supportedAgents.includes(result.target as AgentId)) {
            const agent = result.target as AgentId;
            refreshedAgents.add(agent);
            if (result.ok) successfulAgents.add(agent);
          }
        }
      } catch (cause) {
        stages.push(
          stageFailure(
            "agent",
            connection.id,
            cause,
            "无法读取受管 Agent 状态；已保存的连接保持有效，其他 Server 将继续处理。",
          ),
        );
      }
    }

    if (item.tools.length === 0) {
      for (const agent of successfulAgents) {
        reverifications.push({
          agent,
          connectionId: connection.id,
          spec: item.parsed.connection,
        });
      }
      for (const agent of agents) {
        stages.push(skippedAgentStage(agent));
        zeroToolSkillAgents.add(agent);
      }
      continue;
    }

    let riskAccepted = input.yes || input.dryRun || !item.risk.hasWarning;
    if (!riskAccepted && agents.length) {
      riskAccepted = await input.runtime.agents.confirm(
        `MCP ${connection.id} 含有写入、删除或风险未知的工具，是否继续接入所选 Agent？`,
      );
    }

    for (const agent of agents) {
      if (!riskAccepted) {
        stages.push(
          stageSuccess(
            "agent",
            agent,
            "skipped",
            "用户取消了风险确认，未修改 Agent 配置。",
          ),
        );
        continue;
      }
      if (refreshedAgents.has(agent)) continue;
      const attached = await attachSelectedAgent({
        connect: input,
        connection,
        spec: item.parsed.connection,
        agent,
      });
      stages.push(attached.stage);
      if (attached.stage.ok && attached.connected) successfulAgents.add(agent);
    }

    for (const agent of successfulAgents) {
      if (agents.includes(agent)) skillEligibleAgents.add(agent);
      reverifications.push({
        agent,
        connectionId: connection.id,
        spec: item.parsed.connection,
      });
    }
  }

  for (const agent of agents) {
    if (skillEligibleAgents.has(agent)) {
      stages.push(await installSkillForAgent(input, agent));
    } else if (zeroToolSkillAgents.has(agent)) {
      stages.push(skippedSkillStage(agent));
    }
  }
  for (const reverify of reverifications) {
    stages.push(
      await reverifyAgent(input, reverify.agent, reverify.connectionId, reverify.spec),
    );
  }

  const active = input.dryRun ? initialActive : await input.runtime.store.active();
  return {
    kind: "enterprise-mcp-stages",
    dryRun: input.dryRun,
    activeId: active?.id ?? null,
    ...(plannedActiveId === undefined ? {} : { plannedActiveId }),
    connections,
    stages,
  };
}

export interface EnterpriseMcpStagesReport {
  kind: "enterprise-mcp-stages";
  dryRun: boolean;
  connection?: { id: string; endpoint: string };
  stages: StageResult[];
  nextActions: string[];
}

export interface EnterpriseMcpAgentStatus {
  agent: AgentId;
  mcp: "connected" | "disconnected" | "drifted" | "unavailable";
  skill: "valid" | "missing" | "drifted" | "unmanaged" | "unavailable";
  nextActions: string[];
}

export interface EnterpriseMcpStatusReport {
  kind: "enterprise-mcp-status";
  connection: { id: string; active: boolean; endpoint: string };
  health: "ready" | "unavailable";
  toolCount: number;
  risk: ToolRiskSummary;
  agents: EnterpriseMcpAgentStatus[];
  nextActions: string[];
}

interface EnterpriseMcpMutationInput {
  runtime: EnterpriseMcpConnectRuntime;
  server?: string;
  yes: boolean;
  dryRun: boolean;
  confirm(message: string): Promise<boolean>;
}

function publicConnection(connection: EnterpriseMcpConnection): {
  id: string;
  endpoint: string;
} {
  return { id: connection.id, endpoint: connection.url };
}

function cancelledStage(
  stage: Extract<StageResult["stage"], "agent" | "skill" | "persist">,
  target: string,
): StageResult {
  return stageSuccess(stage, target, "skipped", "用户取消了操作，未修改本机状态。");
}

async function mutationConfirmed(
  input: Pick<EnterpriseMcpMutationInput, "dryRun" | "yes" | "confirm">,
  message: string,
): Promise<boolean> {
  return input.dryRun || input.yes || input.confirm(message);
}

function lifecycleAgentStage(
  target: AgentId,
  cause: unknown,
  message: string,
): StageResult {
  return stageFailure("agent", target, cause, message);
}

function skillConflict(message: string): CliError {
  return new CliError("CONFIG_CONFLICT", message, {
    exitCode: exitCodes.configConflict,
    hint: "请先检查该 Agent 的 sag-mcp Skill，再重试。",
  });
}

export async function attachEnterpriseMcpConnection(
  input: EnterpriseMcpMutationInput & {
    agent: AgentId;
    timeoutMs: number;
    noSkill: boolean;
  },
): Promise<EnterpriseMcpStagesReport> {
  const connection = await resolveEnterpriseMcpConnection({
    store: input.runtime.store,
    ...(input.server === undefined ? {} : { server: input.server }),
  });
  if (connection.toolSnapshot.count === 0) {
    throw new CliError("MCP_FAILED", "该企业 MCP 没有可用工具，不能接入 Agent。", {
      exitCode: exitCodes.mcpFailed,
      hint: "请检查平台权限或服务状态，确认 tools/list 返回工具后再重试。",
    });
  }
  const spec = await resolveEnterpriseMcpSpec(connection, input.runtime.credentials);
  if (
    !(await mutationConfirmed(
      input,
      `将企业 MCP ${connection.id} 接入 ${input.agent}？`,
    ))
  ) {
    return {
      kind: "enterprise-mcp-stages",
      dryRun: false,
      connection: publicConnection(connection),
      stages: [cancelledStage("agent", input.agent)],
      nextActions: [],
    };
  }
  const stage = await attachEnterpriseMcp(input.runtime.agents, {
    connection,
    spec,
    agent: input.agent,
    yes: true,
    timeoutMs: input.timeoutMs,
    dryRun: input.dryRun,
  });
  const skillStage = input.noSkill
    ? stageSuccess("skill", input.agent, "skipped", "已按 --no-skill 跳过 Skill 安装。")
    : input.dryRun
      ? stageSuccess(
          "skill",
          input.agent,
          "created",
          "已生成 Skill 安装计划，未写入文件或备份。",
        )
      : await installEnterpriseSkill({ ...input.runtime.skill, agent: input.agent });
  return {
    kind: "enterprise-mcp-stages",
    dryRun: input.dryRun,
    connection: publicConnection(connection),
    stages: [translatedAgentStage(stage), skillStage],
    nextActions: [
      ...(skillStage.ok ? [] : [`sag mcp skill install --agent ${input.agent}`]),
      `sag mcp status --server ${connection.id}`,
    ],
  };
}

export async function detachEnterpriseMcpConnection(
  input: EnterpriseMcpMutationInput & { agent: AgentId },
): Promise<EnterpriseMcpStagesReport> {
  const connection = await resolveEnterpriseMcpConnection({
    store: input.runtime.store,
    ...(input.server === undefined ? {} : { server: input.server }),
  });
  if (
    !(await mutationConfirmed(
      input,
      `从 ${input.agent} 移除企业 MCP ${connection.id}？`,
    ))
  ) {
    return {
      kind: "enterprise-mcp-stages",
      dryRun: false,
      connection: publicConnection(connection),
      stages: [cancelledStage("agent", input.agent)],
      nextActions: [],
    };
  }
  const stage = await detachEnterpriseMcp(input.runtime.agents, {
    connection,
    agent: input.agent,
    yes: true,
    dryRun: input.dryRun,
  });
  return {
    kind: "enterprise-mcp-stages",
    dryRun: input.dryRun,
    connection: publicConnection(connection),
    stages: [
      {
        ...stage,
        message: input.dryRun
          ? "已检查受管 Agent 配置，将只移除指纹匹配的 MCP 项。"
          : "已从 Agent 移除受管企业 MCP 配置。",
      },
    ],
    nextActions: [`sag mcp status --server ${connection.id}`],
  };
}

export async function disconnectEnterpriseMcp(
  input: EnterpriseMcpMutationInput,
): Promise<EnterpriseMcpStagesReport> {
  const connection = await resolveEnterpriseMcpConnection({
    store: input.runtime.store,
    ...(input.server === undefined ? {} : { server: input.server }),
  });
  if (!(await mutationConfirmed(input, `断开并删除企业 MCP ${connection.id}？`))) {
    return {
      kind: "enterprise-mcp-stages",
      dryRun: false,
      connection: publicConnection(connection),
      stages: [cancelledStage("persist", connection.id)],
      nextActions: [],
    };
  }

  const stages: StageResult[] = [];
  for (const agent of supportedAgents) {
    const managed = await input.runtime.agents.managed.getAgent(
      connectionKey(agent, "user", connection.id),
    );
    if (!managed) continue;
    try {
      await inspectEnterpriseAgent(input.runtime.agents, {
        connection,
        agent,
      });
    } catch (cause) {
      stages.push(
        lifecycleAgentStage(
          agent,
          cause,
          "无法检查 Agent 中的受管 MCP；连接和凭据保持不变。",
        ),
      );
      continue;
    }
    try {
      const detached = await detachEnterpriseMcp(input.runtime.agents, {
        connection,
        agent,
        yes: true,
        dryRun: input.dryRun,
      });
      stages.push({
        ...detached,
        message: input.dryRun
          ? "已检查受管 Agent 配置，将移除指纹匹配的 MCP 项。"
          : "已从 Agent 移除受管企业 MCP 配置。",
      });
    } catch (cause) {
      stages.push(
        lifecycleAgentStage(agent, cause, "Agent MCP 移除失败；连接和凭据保持不变。"),
      );
    }
  }

  if (stages.some((stage) => !stage.ok)) {
    return {
      kind: "enterprise-mcp-stages",
      dryRun: input.dryRun,
      connection: publicConnection(connection),
      stages,
      nextActions: [`sag mcp status --server ${connection.id}`],
    };
  }

  if (input.dryRun) {
    stages.push(
      stageSuccess(
        "persist",
        connection.id,
        "updated",
        "将先删除凭据，再删除连接记录；不会卸载共享 Skill。",
      ),
    );
    return {
      kind: "enterprise-mcp-stages",
      dryRun: true,
      connection: publicConnection(connection),
      stages,
      nextActions: ["sag mcp list"],
    };
  }

  const credentialStore = input.runtime.credentials[connection.credentialStore];
  const previousState = await input.runtime.store.load();
  const previousCredential = await credentialStore.get(connection.credentialRef);
  const remaining = (await input.runtime.store.list())
    .filter((candidate) => candidate.id !== connection.id)
    .sort((left, right) => {
      const byUpdated = right.updatedAt.localeCompare(left.updatedAt);
      return byUpdated || left.id.localeCompare(right.id);
    });
  try {
    await credentialStore.delete(connection.credentialRef);
    await input.runtime.store.remove(connection.id);
    const next = remaining[0];
    if (next) await input.runtime.store.use(next.id);
    stages.push(
      stageSuccess(
        "persist",
        connection.id,
        "updated",
        "凭据和连接记录已删除；共享 Skill 保持安装。",
      ),
    );
  } catch (cause) {
    try {
      await restoreAndVerifyPersistence({
        credentials: credentialStore,
        store: input.runtime.store,
        reference: connection.credentialRef,
        previousCredential,
        previousState,
        failure: cause,
        restoreConnection: true,
      });
    } catch (recoveryFailure) {
      throw new CliError(
        "INTERNAL_ERROR",
        "企业 MCP 删除失败，且连接、凭据或当前选择的恢复无法确认。",
        {
          exitCode: exitCodes.internalError,
          cause: recoveryFailure,
          hint: "请运行 `sag mcp list` 检查当前状态，并手动核对凭据存储。",
        },
      );
    }
    stages.push(
      stageFailure(
        "persist",
        connection.id,
        cause,
        "连接删除失败；连接、凭据和当前选择已恢复并验证。",
      ),
    );
  }
  return {
    kind: "enterprise-mcp-stages",
    dryRun: false,
    connection: publicConnection(connection),
    stages,
    nextActions: stages.every((stage) => stage.ok)
      ? ["sag mcp list"]
      : [`sag mcp status --server ${connection.id}`],
  };
}

function mcpState(input: {
  connected: boolean;
  managed: boolean;
  drifted: boolean;
}): EnterpriseMcpAgentStatus["mcp"] {
  if (input.drifted) return "drifted";
  return input.connected && input.managed ? "connected" : "disconnected";
}

function skillState(input: {
  installed: boolean;
  managed: boolean;
  drifted: boolean;
}): EnterpriseMcpAgentStatus["skill"] {
  if (input.drifted) return "drifted";
  if (!input.installed) return "missing";
  return input.managed ? "valid" : "unmanaged";
}

export async function inspectEnterpriseMcpStatus(input: {
  runtime: EnterpriseMcpConnectRuntime;
  server?: string;
  timeoutMs: number;
}): Promise<EnterpriseMcpStatusReport> {
  const connection = await resolveEnterpriseMcpConnection({
    store: input.runtime.store,
    ...(input.server === undefined ? {} : { server: input.server }),
  });
  const active = await input.runtime.store.active();
  let health: EnterpriseMcpStatusReport["health"];
  let toolCount = connection.toolSnapshot.count;
  let risk = connection.toolSnapshot.risk;
  let resolvedSpec: HttpMcpConnectionSpec | undefined;
  try {
    resolvedSpec = await resolveEnterpriseMcpSpec(
      connection,
      input.runtime.credentials,
    );
    const verified = await input.runtime.verifier.verify(resolvedSpec, {
      timeoutMs: input.timeoutMs,
    });
    if (verified.transport !== "streamable-http") {
      throw new Error("unexpected enterprise MCP transport");
    }
    const verifiedTools = [...verified.tools];
    toolCount = verifiedTools.length;
    risk = classifyTools(verifiedTools);
    health = "ready";
  } catch {
    health = "unavailable";
  }

  const agents = await Promise.all(
    supportedAgents.map(async (agent): Promise<EnterpriseMcpAgentStatus> => {
      const [mcpInspection, skillInspection] = await Promise.allSettled([
        inspectEnterpriseAgent(input.runtime.agents, {
          connection,
          agent,
          ...(resolvedSpec === undefined ? {} : { spec: resolvedSpec }),
        }),
        inspectEnterpriseSkill({ ...input.runtime.skill, agent }),
      ]);
      const mcp =
        mcpInspection.status === "fulfilled"
          ? mcpState(mcpInspection.value)
          : "unavailable";
      const skill =
        skillInspection.status === "fulfilled"
          ? skillState(skillInspection.value)
          : "unavailable";
      const nextActions: string[] = [];
      if (mcp === "disconnected") {
        nextActions.push(`sag mcp attach ${agent} --server ${connection.id}`);
      } else if (mcp === "drifted") {
        nextActions.push(`检查 ${agent} 中名为 ${connection.id} 的 MCP 配置`);
      } else if (mcp === "unavailable") {
        nextActions.push(`检查 ${agent} 的 MCP 配置是否可读`);
      }
      if (skill !== "valid" && skill !== "unavailable") {
        nextActions.push(`sag mcp skill install --agent ${agent}`);
      } else if (skill === "unavailable") {
        nextActions.push(`检查 ${agent} 的 Skill 目录是否可读`);
      }
      return { agent, mcp, skill, nextActions };
    }),
  );
  const nextActions = agents.flatMap((agent) => agent.nextActions);
  if (health !== "ready") {
    nextActions.unshift(`检查企业 MCP ${connection.id} 的网络和凭据`);
  }
  return {
    kind: "enterprise-mcp-status",
    connection: {
      id: connection.id,
      active: active?.id === connection.id,
      endpoint: connection.url,
    },
    health,
    toolCount,
    risk,
    agents,
    nextActions,
  };
}

export async function installEnterpriseMcpSkill(
  input: Pick<EnterpriseMcpMutationInput, "runtime" | "yes" | "dryRun" | "confirm"> & {
    agent: AgentId;
  },
): Promise<EnterpriseMcpStagesReport> {
  const inspection = await inspectEnterpriseSkill({
    ...input.runtime.skill,
    agent: input.agent,
  });
  if (!(await mutationConfirmed(input, `为 ${input.agent} 安装企业 SAG MCP Skill？`))) {
    return {
      kind: "enterprise-mcp-stages",
      dryRun: false,
      stages: [cancelledStage("skill", input.agent)],
      nextActions: [],
    };
  }
  const stage = input.dryRun
    ? stageSuccess(
        "skill",
        input.agent,
        inspection.installed ? "updated" : "created",
        "已检查现有 Skill，将安装并保留被替换版本的备份。",
      )
    : await installEnterpriseSkill({ ...input.runtime.skill, agent: input.agent });
  return {
    kind: "enterprise-mcp-stages",
    dryRun: input.dryRun,
    stages: [stage],
    nextActions: [`sag mcp skill status --agent ${input.agent}`],
  };
}

export async function inspectEnterpriseMcpSkillStatus(input: {
  runtime: EnterpriseMcpConnectRuntime;
  agents: readonly AgentId[];
}): Promise<
  Array<{
    agent: AgentId;
    status: EnterpriseMcpAgentStatus["skill"];
    nextAction: string;
  }>
> {
  return Promise.all(
    input.agents.map(async (agent) => {
      try {
        const inspection = await inspectEnterpriseSkill({
          ...input.runtime.skill,
          agent,
        });
        const status = skillState(inspection);
        return {
          agent,
          status,
          nextAction:
            status === "valid"
              ? `sag mcp status`
              : `sag mcp skill install --agent ${agent}`,
        };
      } catch {
        return {
          agent,
          status: "unavailable" as const,
          nextAction: `检查 ${agent} 的 Skill 目录是否可读`,
        };
      }
    }),
  );
}

export async function uninstallEnterpriseMcpSkill(
  input: Pick<EnterpriseMcpMutationInput, "runtime" | "yes" | "dryRun" | "confirm"> & {
    agent: AgentId;
    force: boolean;
  },
): Promise<EnterpriseMcpStagesReport> {
  const inspection = await inspectEnterpriseSkill({
    ...input.runtime.skill,
    agent: input.agent,
  });
  if (
    !input.force &&
    (!inspection.installed || !inspection.managed || inspection.drifted)
  ) {
    throw skillConflict("受管 SAG MCP Skill 已被修改或不完整，普通卸载已停止。");
  }
  if (input.force && !inspection.installed) {
    throw skillConflict("找不到可卸载的 SAG MCP Skill。");
  }
  if (!(await mutationConfirmed(input, `从 ${input.agent} 卸载企业 SAG MCP Skill？`))) {
    return {
      kind: "enterprise-mcp-stages",
      dryRun: false,
      stages: [cancelledStage("skill", input.agent)],
      nextActions: [],
    };
  }
  const stage = input.dryRun
    ? stageSuccess(
        "skill",
        input.agent,
        "updated",
        input.force
          ? "已检查 Skill；强制卸载前会先创建备份。"
          : "已核对受管 Skill 指纹，将安全卸载。",
      )
    : await uninstallEnterpriseSkill({
        ...input.runtime.skill,
        agent: input.agent,
        force: input.force,
      });
  return {
    kind: "enterprise-mcp-stages",
    dryRun: input.dryRun,
    stages: [stage],
    nextActions: [`sag mcp skill status --agent ${input.agent}`],
  };
}
