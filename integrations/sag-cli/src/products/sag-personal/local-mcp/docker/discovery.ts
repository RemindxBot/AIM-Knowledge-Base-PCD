import { CliError, exitCodes } from "../../../../shared/cli/errors.js";
import { localMcpFailure } from "../failure.js";
import type { DockerContainerInspection, DockerContainerSummary } from "./schemas.js";

export interface DockerDiscoveryClient {
  version(): Promise<{ platformName: string }>;
  listRunningContainers(): Promise<DockerContainerSummary[]>;
  inspect(container: string): Promise<DockerContainerInspection>;
  canImportMcp(container: string): Promise<boolean>;
}

export interface SagDockerTarget {
  id: string;
  name: string;
  composeProject?: string;
  composeService?: string;
  health: DockerContainerInspection["health"];
}

export interface DiscoverSagContainerInput {
  docker: DockerDiscoveryClient;
  container?: string;
  interactive: boolean;
  select?(candidates: SagDockerTarget[]): Promise<string>;
}

const CONTAINER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u;

function validateContainer(value: string): void {
  if (!CONTAINER_PATTERN.test(value)) {
    throw new CliError("INVALID_ARGUMENT", "Invalid Docker container name or id", {
      exitCode: exitCodes.invalidArgument,
      hint: "Use 1-128 letters, numbers, dots, underscores, or dashes.",
    });
  }
}

function toTarget(inspection: DockerContainerInspection): SagDockerTarget {
  const composeProject = inspection.labels["com.docker.compose.project"] || undefined;
  const composeService = inspection.labels["com.docker.compose.service"] || undefined;
  return {
    id: inspection.id,
    name: inspection.name,
    ...(composeProject ? { composeProject } : {}),
    ...(composeService ? { composeService } : {}),
    health: inspection.health,
  };
}

async function validateTarget(
  docker: DockerDiscoveryClient,
  container: string,
): Promise<SagDockerTarget> {
  const inspection = await docker.inspect(container);
  if (
    !inspection.running ||
    inspection.health === "unhealthy" ||
    inspection.health === "starting"
  ) {
    throw new CliError("SERVICE_NOT_READY", "SAG API container is not ready", {
      exitCode: exitCodes.serviceNotReady,
      hint: "Check the SAG API container health and logs.",
    });
  }
  if (!(await docker.canImportMcp(inspection.name))) {
    throw localMcpFailure(
      "entrypoint",
      "SAG API container does not provide the stdio MCP entrypoint",
      {
        hint: "Use a compatible SAG image that includes sag_api.mcp.server.",
      },
    );
  }
  return toTarget(inspection);
}

export async function discoverSagContainer(
  input: DiscoverSagContainerInput,
): Promise<SagDockerTarget> {
  await input.docker.version();

  if (input.container) {
    validateContainer(input.container);
    return validateTarget(input.docker, input.container);
  }

  const containers = await input.docker.listRunningContainers();
  const apiCandidates = containers.filter(
    (container) => container.labels["com.docker.compose.service"] === "api",
  );
  if (!apiCandidates.length) {
    throw new CliError("RESOURCE_NOT_FOUND", "No SAG API container was found", {
      exitCode: exitCodes.resourceNotFound,
      hint: "Start SAG Docker or pass `--container <name-or-id>`.",
    });
  }

  const targets: SagDockerTarget[] = [];
  let firstFailure: unknown;
  let preferredFailure: unknown;
  for (const candidate of apiCandidates) {
    try {
      targets.push(await validateTarget(input.docker, candidate.id));
    } catch (error) {
      firstFailure ??= error;
      if (candidate.labels["com.docker.compose.project"] === "sag") {
        preferredFailure ??= error;
      }
    }
  }
  if (!targets.length) {
    throw preferredFailure ?? firstFailure;
  }
  const preferredTargets = targets.filter((target) => target.composeProject === "sag");
  const rankedTargets = preferredTargets.length ? preferredTargets : targets;
  if (rankedTargets.length === 1) {
    return rankedTargets[0]!;
  }
  if (!input.interactive || !input.select) {
    throw new CliError("CONFIG_CONFLICT", "Multiple SAG API containers were found", {
      exitCode: exitCodes.configConflict,
      hint: "Pass `--container <name-or-id>` to select one.",
    });
  }

  const selectedId = await input.select(rankedTargets);
  const selected = rankedTargets.find(
    (target) => target.id === selectedId || target.name === selectedId,
  );
  if (!selected) {
    throw new CliError("INVALID_ARGUMENT", "Invalid Docker container selection", {
      exitCode: exitCodes.invalidArgument,
    });
  }
  return selected;
}
