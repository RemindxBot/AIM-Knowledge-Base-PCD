import {
  connectionKey,
  type AgentAdapter,
  type AgentMcpVerifier,
  type AgentScope,
} from "../../../shared/agents/adapter.js";
import type { PersonalAgentId } from "./adapter.js";
import {
  connectAgent,
  disconnectAgent,
  type AgentConnectionState,
  type AgentOperationReport,
} from "./orchestrator.js";
import type { PersonalMcpVerificationReport } from "../local-mcp/personal-mcp-verifier.js";
import type { ManagedConnection } from "./state.js";
import { DockerStdioProvider } from "../local-mcp/docker-stdio-provider.js";
import {
  discoverSagContainer,
  type SagDockerTarget,
} from "../local-mcp/docker/discovery.js";
import type { PersonalMcpRuntime } from "../local-mcp/service.js";

export interface AgentRuntime extends PersonalMcpRuntime {
  state: AgentConnectionState & {
    list(input?: {
      agent?: PersonalAgentId;
      scope?: AgentScope;
    }): Promise<ManagedConnection[]>;
  };
  adapters: Record<PersonalAgentId, AgentAdapter>;
  verifier: AgentMcpVerifier<PersonalMcpVerificationReport>;
}

export interface ConnectLocalAgentInput {
  agent: PersonalAgentId;
  serverName: string;
  profile: string;
  sourceId?: string;
  container?: string;
  timeoutMs: number;
  dryRun: boolean;
  yes: boolean;
  confirm(message: string): Promise<boolean>;
  now(): Date;
}

export interface AgentStatusReport {
  agent: PersonalAgentId;
  installed: boolean;
  version?: string;
  serverName: string;
  status: "connected" | "disconnected" | "unmanaged" | "drifted" | "unavailable";
  managed: boolean;
  verified: boolean;
}

export async function connectLocalAgent(
  runtime: AgentRuntime,
  input: ConnectLocalAgentInput,
): Promise<AgentOperationReport> {
  return connectAgent({
    agent: input.agent,
    serverName: input.serverName,
    scope: "user",
    profile: input.profile,
    ...(input.sourceId ? { sourceId: input.sourceId } : {}),
    timeoutMs: input.timeoutMs,
    dryRun: input.dryRun,
    yes: input.yes,
    resolveConnection: async () => {
      const target = await discoverSagContainer({
        docker: runtime.docker,
        ...(input.container ? { container: input.container } : {}),
        interactive: runtime.interactive,
        select: runtime.selectContainer,
      });
      const spec = await new DockerStdioProvider().createSpec({
        target,
        ...(input.sourceId ? { sourceId: input.sourceId } : {}),
      });
      return { target, spec };
    },
    verifier: runtime.verifier,
    adapter: runtime.adapters[input.agent],
    state: runtime.state,
    confirm: input.confirm,
    now: input.now,
  });
}

async function agentStatus(
  runtime: AgentRuntime,
  agent: PersonalAgentId,
  serverName: string,
): Promise<AgentStatusReport> {
  const adapter = runtime.adapters[agent];
  let version: string;
  try {
    version = (await adapter.detect()).version;
  } catch {
    return {
      agent,
      installed: false,
      serverName,
      status: "unavailable",
      managed: false,
      verified: false,
    };
  }
  const key = connectionKey(agent, "user", serverName);
  const [managed, host] = await Promise.all([
    runtime.state.get(key),
    adapter.read(serverName, "user"),
  ]);
  if (!host) {
    return {
      agent,
      installed: true,
      version,
      serverName,
      status: managed ? "drifted" : "disconnected",
      managed: Boolean(managed),
      verified: false,
    };
  }
  if (!managed) {
    return {
      agent,
      installed: true,
      version,
      serverName,
      status: "unmanaged",
      managed: false,
      verified: false,
    };
  }
  if (host.fingerprint !== managed.fingerprint) {
    return {
      agent,
      installed: true,
      version,
      serverName,
      status: "drifted",
      managed: true,
      verified: false,
    };
  }
  try {
    await runtime.verifier.verify(host.spec, { timeoutMs: 15_000 });
    return {
      agent,
      installed: true,
      version,
      serverName,
      status: "connected",
      managed: true,
      verified: true,
    };
  } catch {
    return {
      agent,
      installed: true,
      version,
      serverName,
      status: "unavailable",
      managed: true,
      verified: false,
    };
  }
}

export async function statusLocalAgents(
  runtime: AgentRuntime,
  input: {
    agent?: PersonalAgentId;
    serverName: string;
  },
): Promise<AgentStatusReport[]> {
  const agents: PersonalAgentId[] = input.agent
    ? [input.agent]
    : ["codex", "claude-code"];
  return Promise.all(
    agents.map((agent) => agentStatus(runtime, agent, input.serverName)),
  );
}

export async function listAgentHosts(runtime: AgentRuntime): Promise<
  Array<{
    agent: PersonalAgentId;
    installed: boolean;
    version?: string;
    managedConnections: number;
  }>
> {
  return Promise.all(
    (["codex", "claude-code"] as const).map(async (agent) => {
      const managedConnections = (await runtime.state.list({ agent })).length;
      try {
        const installation = await runtime.adapters[agent].detect();
        return {
          agent,
          installed: true,
          version: installation.version,
          managedConnections,
        };
      } catch {
        return { agent, installed: false, managedConnections };
      }
    }),
  );
}

export async function disconnectLocalAgent(
  runtime: AgentRuntime,
  input: {
    agent: PersonalAgentId;
    serverName: string;
    yes: boolean;
    confirm(message: string): Promise<boolean>;
  },
): Promise<AgentOperationReport> {
  return disconnectAgent({
    agent: input.agent,
    serverName: input.serverName,
    scope: "user",
    adapter: runtime.adapters[input.agent],
    state: runtime.state,
    yes: input.yes,
    confirm: input.confirm,
  });
}

export type { SagDockerTarget };
