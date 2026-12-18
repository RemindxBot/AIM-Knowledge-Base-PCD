import { CliError, exitCodes } from "../../../../shared/cli/errors.js";
import {
  connectionKey,
  fingerprintConnection,
  type AgentAdapter,
  type AgentConnection,
  type AgentId,
  type AgentMcpVerifier,
} from "../../../../shared/agents/adapter.js";
import type { HttpMcpConnectionSpec } from "../../../../shared/mcp/connection.js";
import type { EnterpriseMcpVerificationReport } from "../connection/enterprise-mcp-verifier.js";
import type { EnterpriseMcpAgentManagedState } from "./managed-state.js";
import type { EnterpriseMcpConnection, StageResult } from "../connection/model.js";

export type EnterpriseAgentAction =
  "create" | "unchanged" | "update-managed" | "takeover-unmanaged" | "blocked-drift";

interface EnterpriseManagedAgentStore {
  getAgent(id: string): Promise<EnterpriseMcpAgentManagedState | null>;
  setAgent(agent: EnterpriseMcpAgentManagedState): Promise<unknown>;
  deleteAgent(id: string): Promise<unknown>;
  listAgents(): Promise<EnterpriseMcpAgentManagedState[]>;
}

export interface EnterpriseMcpAgentRuntime {
  adapters: Record<AgentId, AgentAdapter>;
  managed: EnterpriseManagedAgentStore;
  verifier: AgentMcpVerifier<EnterpriseMcpVerificationReport>;
  confirm(message: string): Promise<boolean>;
  now(): Date;
}

export interface AttachEnterpriseMcpInput {
  connection: EnterpriseMcpConnection;
  spec: HttpMcpConnectionSpec;
  agent: AgentId;
  yes: boolean;
  timeoutMs: number;
  dryRun?: boolean;
  installSkill?: boolean;
}

export interface DetachEnterpriseMcpInput {
  connection: EnterpriseMcpConnection;
  agent: AgentId;
  yes: boolean;
  dryRun?: boolean;
}

export interface InspectEnterpriseAgentInput {
  connection: EnterpriseMcpConnection;
  agent: AgentId;
  spec?: HttpMcpConnectionSpec;
}

export interface EnterpriseAgentInspection {
  agent: AgentId;
  connectionId: string;
  managed: boolean;
  drifted: boolean;
  connected: boolean;
}

function stateId(agent: AgentId, connectionId: string): string {
  return connectionKey(agent, "user", connectionId);
}

function configurationConflict(message: string): CliError {
  return new CliError("CONFIG_CONFLICT", message, {
    exitCode: exitCodes.configConflict,
    hint: "请检查该 Agent 的同名 MCP 配置后重试。",
  });
}

function hostFailure(message: string): CliError {
  return new CliError("HOST_CONFIG_FAILED", message, {
    exitCode: exitCodes.hostConfigFailed,
    hint: "请检查并修正该 Agent 的同名 MCP 配置后重试。",
  });
}

function ensureSupported(adapter: AgentAdapter, spec: HttpMcpConnectionSpec): void {
  if (!adapter.capabilities.scopes.includes("user")) {
    throw new CliError("INVALID_ARGUMENT", "该 Agent 不支持用户级 MCP 配置", {
      exitCode: exitCodes.invalidArgument,
    });
  }
  if (!adapter.capabilities.transports.includes(spec.transport)) {
    throw new CliError("INVALID_ARGUMENT", "该 Agent 不支持 HTTP MCP 连接", {
      exitCode: exitCodes.invalidArgument,
    });
  }
}

function determineAction(input: {
  host: AgentConnection | null;
  managed: EnterpriseMcpAgentManagedState | null;
  desired: HttpMcpConnectionSpec;
  connectionId: string;
}): EnterpriseAgentAction {
  const { connectionId, desired, host, managed } = input;
  if (!managed && !host) return "create";
  if (!managed && host) return "takeover-unmanaged";
  if (!managed) return "create";
  if (
    managed.connectionId !== connectionId ||
    !host ||
    host.fingerprint !== managed.fingerprint
  ) {
    return "blocked-drift";
  }
  return fingerprintConnection(host.spec) === fingerprintConnection(desired)
    ? "unchanged"
    : "update-managed";
}

function success(
  target: AgentId,
  status: Extract<StageResult["status"], "created" | "updated" | "skipped">,
  message: string,
): StageResult {
  return { stage: "agent", target, ok: true, status, message };
}

function failed(target: string, cause: unknown): StageResult {
  return {
    stage: "agent",
    target,
    ok: false,
    status: "failed",
    ...(cause instanceof CliError
      ? { code: cause.code }
      : { code: "HOST_CONFIG_FAILED" }),
    message: "企业 MCP 在 Agent 中刷新失败，请检查同名配置后重试。",
  };
}

async function restoreHost(
  adapter: AgentAdapter,
  name: string,
  backup: AgentConnection | null,
): Promise<void> {
  try {
    await adapter.remove(name, "user");
    if (backup) await adapter.add(name, "user", backup.spec);
  } catch {
    throw hostFailure(
      "企业 MCP 更新失败且无法恢复原有 Agent 配置，请检查同名配置后重试。",
    );
  }
}

function managedRecord(input: {
  agent: AgentId;
  connectionId: string;
  fingerprint: string;
  now: Date;
}): EnterpriseMcpAgentManagedState {
  return {
    id: stateId(input.agent, input.connectionId),
    connectionId: input.connectionId,
    fingerprint: input.fingerprint,
    updatedAt: input.now.toISOString(),
  };
}

export async function attachEnterpriseMcp(
  runtime: EnterpriseMcpAgentRuntime,
  input: AttachEnterpriseMcpInput,
): Promise<StageResult> {
  const adapter = runtime.adapters[input.agent];
  ensureSupported(adapter, input.spec);
  await adapter.detect();
  const id = stateId(input.agent, input.connection.id);
  const [host, managed] = await Promise.all([
    adapter.read(input.connection.id, "user"),
    runtime.managed.getAgent(id),
  ]);
  const action = determineAction({
    host,
    managed,
    desired: input.spec,
    connectionId: input.connection.id,
  });

  if (action === "blocked-drift") {
    throw configurationConflict("受管 Agent MCP 配置已在 SAG CLI 之外被修改");
  }
  if (action === "unchanged") {
    return success(input.agent, "skipped", "Agent 中的企业 MCP 配置已经是最新状态。");
  }
  if (input.dryRun) {
    return success(
      input.agent,
      action === "create" ? "created" : "updated",
      "已生成企业 MCP 接入计划，未写入 Agent 配置。",
    );
  }
  if (
    action === "takeover-unmanaged" &&
    !input.yes &&
    !(await runtime.confirm(
      `是否替换 ${input.agent} 中现有的 ${input.connection.id} MCP？`,
    ))
  ) {
    return success(input.agent, "skipped", "已取消接管 Agent 中的企业 MCP 配置。");
  }

  try {
    if (host) await adapter.remove(input.connection.id, "user");
    await adapter.add(input.connection.id, "user", input.spec);
    const readBack = await adapter.read(input.connection.id, "user");
    if (
      !readBack ||
      fingerprintConnection(readBack.spec) !== fingerprintConnection(input.spec)
    ) {
      throw configurationConflict("Agent MCP 回读结果与请求的连接不一致");
    }
    await runtime.verifier.verify(readBack.spec, { timeoutMs: input.timeoutMs });
    await runtime.managed.setAgent(
      managedRecord({
        agent: input.agent,
        connectionId: input.connection.id,
        fingerprint: readBack.fingerprint,
        now: runtime.now(),
      }),
    );
  } catch {
    await restoreHost(adapter, input.connection.id, host);
    throw hostFailure("企业 MCP 更新失败，已恢复 Agent 中原有的配置。");
  }

  return success(
    input.agent,
    action === "create" ? "created" : "updated",
    "企业 MCP 已接入 Agent 并通过验证。",
  );
}

export async function inspectEnterpriseAgent(
  runtime: EnterpriseMcpAgentRuntime,
  input: InspectEnterpriseAgentInput,
): Promise<EnterpriseAgentInspection> {
  const adapter = runtime.adapters[input.agent];
  const id = stateId(input.agent, input.connection.id);
  const [host, managed] = await Promise.all([
    adapter.read(input.connection.id, "user"),
    runtime.managed.getAgent(id),
  ]);
  return {
    agent: input.agent,
    connectionId: input.connection.id,
    managed: Boolean(managed),
    connected: Boolean(host),
    drifted: Boolean(
      managed &&
      (managed.connectionId !== input.connection.id ||
        !host ||
        host.fingerprint !== managed.fingerprint ||
        (input.spec !== undefined &&
          fingerprintConnection(host.spec) !== fingerprintConnection(input.spec))),
    ),
  };
}

export async function detachEnterpriseMcp(
  runtime: EnterpriseMcpAgentRuntime,
  input: DetachEnterpriseMcpInput,
): Promise<StageResult> {
  const adapter = runtime.adapters[input.agent];
  const id = stateId(input.agent, input.connection.id);
  const [host, managed] = await Promise.all([
    adapter.read(input.connection.id, "user"),
    runtime.managed.getAgent(id),
  ]);
  if (!managed || managed.connectionId !== input.connection.id || !host) {
    throw configurationConflict("该 Agent MCP 配置不受当前企业连接管理");
  }
  if (host.fingerprint !== managed.fingerprint) {
    throw configurationConflict("受管 Agent MCP 配置已在 SAG CLI 之外被修改");
  }
  if (input.dryRun) {
    return success(
      input.agent,
      "updated",
      "已生成企业 MCP 移除计划，未修改 Agent 配置。",
    );
  }
  if (
    !input.yes &&
    !(await runtime.confirm(`是否从 ${input.agent} 移除 ${input.connection.id}？`))
  ) {
    return success(input.agent, "skipped", "已取消移除 Agent 中的企业 MCP 配置。");
  }

  try {
    await adapter.remove(input.connection.id, "user");
    await runtime.managed.deleteAgent(id);
  } catch {
    try {
      await adapter.add(input.connection.id, "user", host.spec);
    } catch {
      throw hostFailure("企业 MCP 移除失败，且无法恢复 Agent 中原有的配置。");
    }
    throw hostFailure("企业 MCP 移除失败，已恢复 Agent 中原有的配置。");
  }
  return success(input.agent, "updated", "已从 Agent 移除企业 MCP 配置。");
}

function agentForState(
  state: EnterpriseMcpAgentManagedState,
  connectionId: string,
): AgentId | null {
  return (
    (["codex", "claude-code", "workbuddy"] as const).find(
      (agent) => state.id === stateId(agent, connectionId),
    ) ?? null
  );
}

export async function refreshManagedAgents(
  runtime: EnterpriseMcpAgentRuntime,
  input: Omit<AttachEnterpriseMcpInput, "agent" | "yes">,
): Promise<StageResult[]> {
  const managed = await runtime.managed.listAgents();
  const matching = managed.filter(
    (state) => state.connectionId === input.connection.id,
  );
  return Promise.all(
    matching.map(async (state) => {
      const agent = agentForState(state, input.connection.id);
      if (!agent) return failed(state.id, configurationConflict("受管 Agent 状态无效"));
      try {
        return await attachEnterpriseMcp(runtime, { ...input, agent, yes: true });
      } catch (cause) {
        return failed(agent, cause);
      }
    }),
  );
}
