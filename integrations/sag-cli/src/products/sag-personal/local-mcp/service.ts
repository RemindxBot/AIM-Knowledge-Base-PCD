import type { DoctorCheck } from "../diagnostics/doctor.js";
import {
  discoverSagContainer,
  type DockerDiscoveryClient,
  type SagDockerTarget,
} from "./docker/discovery.js";
import { toCliError } from "../../../shared/cli/errors.js";
import { DockerStdioProvider } from "./docker-stdio-provider.js";
import { localMcpFailureStage } from "./failure.js";
import type {
  PersonalMcpVerificationReport,
  PersonalMcpVerifyOptions,
} from "./personal-mcp-verifier.js";

export interface LocalMcpVerifier {
  verify(
    spec: Awaited<ReturnType<DockerStdioProvider["createSpec"]>>,
    options: PersonalMcpVerifyOptions,
  ): Promise<PersonalMcpVerificationReport>;
}

export interface PersonalMcpRuntime {
  docker: DockerDiscoveryClient;
  verifier: LocalMcpVerifier;
  interactive: boolean;
  selectContainer(candidates: SagDockerTarget[]): Promise<string>;
}

export interface LocalMcpTestInput {
  container?: string;
  sourceId?: string;
  timeoutMs: number;
}

export type LocalMcpTestReport = PersonalMcpVerificationReport & {
  provider: "docker-stdio";
  container: SagDockerTarget;
  sourceId: string | null;
};

export async function testLocalMcp(
  runtime: PersonalMcpRuntime,
  input: LocalMcpTestInput,
): Promise<LocalMcpTestReport> {
  const container = await discoverSagContainer({
    docker: runtime.docker,
    ...(input.container ? { container: input.container } : {}),
    interactive: runtime.interactive,
    select: runtime.selectContainer,
  });
  const spec = await new DockerStdioProvider().createSpec({
    target: container,
    ...(input.sourceId ? { sourceId: input.sourceId } : {}),
  });
  const verification = await runtime.verifier.verify(spec, {
    timeoutMs: input.timeoutMs,
  });
  return {
    provider: "docker-stdio",
    container,
    sourceId: input.sourceId ?? null,
    ...verification,
  };
}

function skipped(name: DoctorCheck["name"], detail: string): DoctorCheck {
  return {
    name,
    status: "warn",
    code: "CHECK_SKIPPED",
    detail,
  };
}

export async function localMcpDoctorChecks(
  runtime: PersonalMcpRuntime,
  input: LocalMcpTestInput,
): Promise<DoctorCheck[]> {
  try {
    const report = await testLocalMcp(runtime, input);
    return [
      {
        name: "docker",
        status: "pass",
        code: "DOCKER_READY",
        detail: "Docker daemon is available",
      },
      {
        name: "sagContainer",
        status: "pass",
        code: "SAG_CONTAINER_READY",
        detail: `${report.container.name} is ${report.container.health}`,
      },
      {
        name: "mcpEntrypoint",
        status: "pass",
        code: "MCP_ENTRYPOINT_READY",
        detail: "sag_api.mcp.server is importable",
      },
      {
        name: "mcpProtocol",
        status: "pass",
        code: "MCP_PROTOCOL_READY",
        detail: `${report.protocolVersion} ${report.era}`,
      },
      {
        name: "mcpTools",
        status: "pass",
        code: "MCP_TOOLS_READY",
        detail: `${report.tools.length} tools`,
      },
      {
        name: "mcpKnowledge",
        status: "pass",
        code: "MCP_KNOWLEDGE_READY",
        detail: "list_sources callable",
      },
    ];
  } catch (error) {
    const cliError = toCliError(error);
    const mcpStage = localMcpFailureStage(cliError);
    const failedName: DoctorCheck["name"] =
      cliError.code === "DEPENDENCY_MISSING"
        ? "docker"
        : cliError.code === "RESOURCE_NOT_FOUND" ||
            cliError.code === "SERVICE_NOT_READY"
          ? "sagContainer"
          : mcpStage === "entrypoint"
            ? "mcpEntrypoint"
            : mcpStage === "tools"
              ? "mcpTools"
              : mcpStage === "knowledge"
                ? "mcpKnowledge"
                : "mcpProtocol";
    const names: DoctorCheck["name"][] = [
      "docker",
      "sagContainer",
      "mcpEntrypoint",
      "mcpProtocol",
      "mcpTools",
      "mcpKnowledge",
    ];
    const failedIndex = names.indexOf(failedName);
    return names.map((name, index) => {
      if (index < failedIndex) {
        return {
          name,
          status: "pass",
          code: "CHECK_COMPLETED",
          detail: "Prerequisite check passed",
        };
      }
      if (index === failedIndex) {
        return {
          name,
          status: "fail",
          code: cliError.code,
          detail: cliError.message,
          ...(cliError.hint ? { hint: cliError.hint } : {}),
        };
      }
      return skipped(name, `Skipped because ${failedName} failed`);
    });
  }
}
