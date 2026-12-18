import { CliError, exitCodes } from "../../../shared/cli/errors.js";
import type {
  McpConnectionSpec,
  StdioMcpConnectionSpec,
} from "../../../shared/mcp/connection.js";
import type { PersonalMcpVerificationReport } from "../local-mcp/personal-mcp-verifier.js";
import type { SagDockerTarget } from "../local-mcp/docker/discovery.js";
import {
  connectionKey,
  fingerprintConnection,
  type AgentAdapter,
  type AgentMcpVerifier,
  type AgentScope,
} from "../../../shared/agents/adapter.js";
import type { PersonalAgentId } from "./adapter.js";
import type { ManagedConnection } from "./state.js";

export interface AgentConnectionState {
  get(key: string): Promise<ManagedConnection | null>;
  set(connection: ManagedConnection): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface ResolvedAgentConnection {
  target: SagDockerTarget;
  spec: StdioMcpConnectionSpec;
}

export type AgentPlanAction = "create" | "update" | "unchanged";

export interface AgentConnectionPlan {
  action: AgentPlanAction;
  agent: PersonalAgentId;
  serverName: string;
  scope: AgentScope;
  provider: "docker-stdio";
  target: string;
  sourceId: string | null;
  currentFingerprint?: string;
  desiredFingerprint: string;
}

export interface AgentOperationReport {
  agent: PersonalAgentId;
  serverName: string;
  scope: AgentScope;
  action: AgentPlanAction | "disconnect" | "cancelled";
  changed: boolean;
  verified: boolean;
  dryRun: boolean;
  plan: AgentConnectionPlan;
}

export interface ConnectAgentInput {
  agent: PersonalAgentId;
  serverName: string;
  scope: AgentScope;
  profile: string;
  sourceId?: string | undefined;
  timeoutMs: number;
  dryRun: boolean;
  yes: boolean;
  resolveConnection(): Promise<ResolvedAgentConnection>;
  verifier: AgentMcpVerifier<PersonalMcpVerificationReport>;
  adapter: AgentAdapter;
  state: AgentConnectionState;
  confirm(message: string): Promise<boolean>;
  now(): Date;
}

export interface DisconnectAgentInput {
  agent: PersonalAgentId;
  serverName: string;
  scope: AgentScope;
  adapter: AgentAdapter;
  state: AgentConnectionState;
  yes: boolean;
  confirm(message: string): Promise<boolean>;
}

const SERVER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u;

function validateServerName(serverName: string): void {
  if (!SERVER_NAME_PATTERN.test(serverName)) {
    throw new CliError("INVALID_ARGUMENT", "Invalid MCP server name", {
      exitCode: exitCodes.invalidArgument,
      hint: "Use 1-64 letters, numbers, dots, underscores, or dashes.",
    });
  }
}

function conflict(message: string): CliError {
  return new CliError("CONFIG_CONFLICT", message, {
    exitCode: exitCodes.configConflict,
    hint: "Choose another `--name` or restore the SAG CLI managed entry.",
  });
}

function hostFailure(message: string, cause?: unknown, hint?: string): CliError {
  return new CliError("HOST_CONFIG_FAILED", message, {
    exitCode: exitCodes.hostConfigFailed,
    ...(cause ? { cause } : {}),
    hint: hint ?? "Inspect the Agent MCP configuration and run the command again.",
  });
}

function determinePlan(input: {
  agent: PersonalAgentId;
  serverName: string;
  scope: AgentScope;
  target: SagDockerTarget;
  sourceId?: string;
  desiredFingerprint: string;
  hostFingerprint?: string;
  hostSpecFingerprint?: string;
  managed: ManagedConnection | null;
}): AgentConnectionPlan {
  let action: AgentPlanAction;
  if (!input.hostFingerprint || !input.hostSpecFingerprint) {
    if (input.managed) {
      throw conflict("Managed state exists but the Agent MCP entry is missing");
    }
    action = "create";
  } else if (!input.managed) {
    throw conflict("The Agent MCP name is already owned by the user");
  } else if (input.managed.fingerprint !== input.hostFingerprint) {
    throw conflict("The managed Agent MCP entry was changed outside SAG CLI");
  } else if (input.hostSpecFingerprint === input.desiredFingerprint) {
    action = "unchanged";
  } else {
    action = "update";
  }

  return {
    action,
    agent: input.agent,
    serverName: input.serverName,
    scope: input.scope,
    provider: "docker-stdio",
    target: input.target.name,
    sourceId: input.sourceId ?? null,
    ...(input.hostSpecFingerprint
      ? { currentFingerprint: input.hostSpecFingerprint }
      : {}),
    desiredFingerprint: input.desiredFingerprint,
  };
}

function managedConnection(
  input: ConnectAgentInput,
  resolved: ResolvedAgentConnection,
  fingerprint: string,
  existing: ManagedConnection | null,
): ManagedConnection {
  return {
    agent: input.agent,
    provider: "docker-stdio",
    profile: input.profile,
    serverName: input.serverName,
    docker: {
      ...(resolved.target.composeProject
        ? { composeProject: resolved.target.composeProject }
        : {}),
      ...(resolved.target.composeService
        ? { composeService: resolved.target.composeService }
        : {}),
      containerName: resolved.target.name,
    },
    sourceId: input.sourceId ?? null,
    scope: input.scope,
    fingerprint,
    createdAt: existing?.createdAt ?? input.now().toISOString(),
  };
}

async function rollbackHost(input: {
  adapter: AgentAdapter;
  serverName: string;
  scope: AgentScope;
  previousSpec?: McpConnectionSpec;
  previousFingerprint?: string;
}): Promise<void> {
  if (input.previousSpec) {
    try {
      await input.adapter.remove(input.serverName, input.scope);
    } catch {
      // The failed update may already have removed the replacement entry.
    }
    await input.adapter.add(input.serverName, input.scope, input.previousSpec);
    const restored = await input.adapter.read(input.serverName, input.scope);
    if (
      !restored ||
      restored.fingerprint !==
        (input.previousFingerprint ?? fingerprintConnection(input.previousSpec))
    ) {
      throw new Error("Previous Agent MCP entry was not restored");
    }
    return;
  }
  await input.adapter.remove(input.serverName, input.scope);
}

export async function connectAgent(
  input: ConnectAgentInput,
): Promise<AgentOperationReport> {
  validateServerName(input.serverName);
  const resolved = await input.resolveConnection();
  if (!input.adapter.capabilities.transports.includes(resolved.spec.transport)) {
    throw new CliError(
      "INVALID_ARGUMENT",
      `${input.agent} adapter does not support ${resolved.spec.transport} MCP connections`,
      {
        exitCode: exitCodes.invalidArgument,
        hint: "Choose a provider supported by the installed Agent adapter.",
      },
    );
  }
  if (!input.adapter.capabilities.scopes.includes(input.scope)) {
    throw new CliError(
      "INVALID_ARGUMENT",
      `${input.agent} adapter does not support ${input.scope} scope`,
      { exitCode: exitCodes.invalidArgument },
    );
  }
  await input.verifier.verify(resolved.spec, { timeoutMs: input.timeoutMs });
  await input.adapter.detect();
  const host = await input.adapter.read(input.serverName, input.scope);
  const key = connectionKey(input.agent, input.scope, input.serverName);
  const managed = await input.state.get(key);
  const desiredFingerprint = fingerprintConnection(resolved.spec);
  const plan = determinePlan({
    agent: input.agent,
    serverName: input.serverName,
    scope: input.scope,
    target: resolved.target,
    ...(input.sourceId ? { sourceId: input.sourceId } : {}),
    desiredFingerprint,
    ...(host ? { hostFingerprint: host.fingerprint } : {}),
    ...(host ? { hostSpecFingerprint: fingerprintConnection(host.spec) } : {}),
    managed,
  });

  if (plan.action === "unchanged") {
    return {
      agent: input.agent,
      serverName: input.serverName,
      scope: input.scope,
      action: "unchanged",
      changed: false,
      verified: true,
      dryRun: false,
      plan,
    };
  }
  if (input.dryRun) {
    return {
      agent: input.agent,
      serverName: input.serverName,
      scope: input.scope,
      action: plan.action,
      changed: false,
      verified: true,
      dryRun: true,
      plan,
    };
  }
  if (
    !input.yes &&
    !(await input.confirm(
      `${plan.action === "create" ? "Add" : "Update"} ${input.serverName} in ${input.agent}?`,
    ))
  ) {
    return {
      agent: input.agent,
      serverName: input.serverName,
      scope: input.scope,
      action: "cancelled",
      changed: false,
      verified: true,
      dryRun: false,
      plan,
    };
  }

  try {
    if (plan.action === "update") {
      await input.adapter.remove(input.serverName, input.scope);
    }
    await input.adapter.add(input.serverName, input.scope, resolved.spec);
    const readBack = await input.adapter.read(input.serverName, input.scope);
    if (!readBack || fingerprintConnection(readBack.spec) !== desiredFingerprint) {
      throw hostFailure("Agent MCP read-back did not match the requested connection");
    }
    await input.verifier.verify(readBack.spec, { timeoutMs: input.timeoutMs });
    await input.state.set(
      managedConnection(input, resolved, readBack.fingerprint, managed),
    );
  } catch (cause) {
    try {
      await rollbackHost({
        adapter: input.adapter,
        serverName: input.serverName,
        scope: input.scope,
        ...(host ? { previousSpec: host.spec } : {}),
        ...(host ? { previousFingerprint: host.fingerprint } : {}),
      });
    } catch {
      throw hostFailure(
        "Agent MCP configuration failed and rollback also failed",
        cause,
        `Inspect the ${input.agent} MCP entry \`${input.serverName}\` before retrying.`,
      );
    }
    throw hostFailure(
      "Agent MCP configuration failed; changes were rolled back",
      cause,
    );
  }

  return {
    agent: input.agent,
    serverName: input.serverName,
    scope: input.scope,
    action: plan.action,
    changed: true,
    verified: true,
    dryRun: false,
    plan,
  };
}

export async function disconnectAgent(
  input: DisconnectAgentInput,
): Promise<AgentOperationReport> {
  validateServerName(input.serverName);
  await input.adapter.detect();
  const key = connectionKey(input.agent, input.scope, input.serverName);
  const managed = await input.state.get(key);
  if (!managed) {
    throw conflict("The Agent MCP entry is not managed by SAG CLI");
  }
  const host = await input.adapter.read(input.serverName, input.scope);
  if (!host) {
    throw conflict("Managed state exists but the Agent MCP entry is missing");
  }
  if (host.fingerprint !== managed.fingerprint) {
    throw conflict("The managed Agent MCP entry was changed outside SAG CLI");
  }
  const plan: AgentConnectionPlan = {
    action: "unchanged",
    agent: input.agent,
    serverName: input.serverName,
    scope: input.scope,
    provider: "docker-stdio",
    target: managed.docker.containerName,
    sourceId: managed.sourceId,
    currentFingerprint: host.fingerprint,
    desiredFingerprint: host.fingerprint,
  };
  if (
    !input.yes &&
    !(await input.confirm(`Remove ${input.serverName} from ${input.agent}?`))
  ) {
    return {
      agent: input.agent,
      serverName: input.serverName,
      scope: input.scope,
      action: "cancelled",
      changed: false,
      verified: true,
      dryRun: false,
      plan,
    };
  }

  await input.adapter.remove(input.serverName, input.scope);
  try {
    await input.state.delete(key);
  } catch (cause) {
    try {
      await input.adapter.add(input.serverName, input.scope, host.spec);
    } catch {
      throw hostFailure(
        "Managed state cleanup failed and the Agent entry could not be restored",
        cause,
      );
    }
    throw hostFailure(
      "Managed state cleanup failed; the Agent entry was restored",
      cause,
    );
  }

  return {
    agent: input.agent,
    serverName: input.serverName,
    scope: input.scope,
    action: "disconnect",
    changed: true,
    verified: true,
    dryRun: false,
    plan,
  };
}
