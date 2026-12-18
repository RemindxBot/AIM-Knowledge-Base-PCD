import { CliError, exitCodes } from "../../../../shared/cli/errors.js";
import type { ProcessRunner } from "../../../../shared/process/index.js";
import {
  dockerInspectSchema,
  dockerPsLineSchema,
  dockerVersionSchema,
  type DockerContainerInspection,
  type DockerContainerSummary,
} from "./schemas.js";

const DOCKER_TIMEOUT_MS = 5_000;

function dependencyFailure(message: string, cause?: unknown): CliError {
  return new CliError("DEPENDENCY_MISSING", message, {
    exitCode: exitCodes.dependencyMissing,
    ...(cause ? { cause } : {}),
    hint: "Check that Docker Desktop or Docker Engine is running and accessible.",
  });
}

function invalidDockerResponse(cause: unknown): CliError {
  return new CliError("INVALID_RESPONSE", "Docker returned an invalid response", {
    exitCode: exitCodes.internalError,
    cause,
    hint: "Check the installed Docker CLI version and try again.",
  });
}

function parseLabels(value: string): Record<string, string> {
  const labels: Record<string, string> = {};
  for (const pair of value.split(",")) {
    if (!pair) continue;
    const separator = pair.indexOf("=");
    if (separator === -1) continue;
    labels[pair.slice(0, separator)] = pair.slice(separator + 1);
  }
  return labels;
}

export class DockerClient {
  constructor(private readonly runner: ProcessRunner) {}

  async version(): Promise<{ platformName: string }> {
    const result = await this.runner.run({
      command: "docker",
      args: ["version", "--format", "{{json .Server}}"],
      timeoutMs: DOCKER_TIMEOUT_MS,
    });
    if (result.exitCode !== 0) {
      throw dependencyFailure("Docker daemon is unavailable");
    }
    try {
      const parsed = dockerVersionSchema.parse(JSON.parse(result.stdout));
      return { platformName: parsed.Platform.Name };
    } catch (cause) {
      throw invalidDockerResponse(cause);
    }
  }

  async listRunningContainers(): Promise<DockerContainerSummary[]> {
    const result = await this.runner.run({
      command: "docker",
      args: ["ps", "--format", "{{json .}}"],
      timeoutMs: DOCKER_TIMEOUT_MS,
    });
    if (result.exitCode !== 0) {
      throw dependencyFailure("Unable to list Docker containers");
    }
    if (!result.stdout.trim()) return [];
    try {
      return result.stdout
        .trim()
        .split(/\r?\n/u)
        .map((line) => dockerPsLineSchema.parse(JSON.parse(line)))
        .map((container) => ({
          id: container.ID,
          name: container.Names,
          image: container.Image,
          labels: parseLabels(container.Labels),
        }));
    } catch (cause) {
      throw invalidDockerResponse(cause);
    }
  }

  async inspect(container: string): Promise<DockerContainerInspection> {
    const result = await this.runner.run({
      command: "docker",
      args: ["inspect", container],
      timeoutMs: DOCKER_TIMEOUT_MS,
    });
    if (result.exitCode !== 0) {
      if (/no such (?:object|container)/iu.test(result.stderr)) {
        throw new CliError("RESOURCE_NOT_FOUND", "Docker container was not found", {
          exitCode: exitCodes.resourceNotFound,
          hint: "Check the container name or omit `--container` to auto-discover SAG.",
        });
      }
      throw dependencyFailure("Unable to inspect the Docker container");
    }
    try {
      const inspection = dockerInspectSchema.parse(JSON.parse(result.stdout))[0]!;
      return {
        id: inspection.Id,
        name: inspection.Name.replace(/^\/+/u, ""),
        running: inspection.State.Running,
        health: inspection.State.Health?.Status ?? "none",
        labels: inspection.Config.Labels ?? {},
      };
    } catch (cause) {
      throw invalidDockerResponse(cause);
    }
  }

  async canImportMcp(container: string): Promise<boolean> {
    const result = await this.runner.run({
      command: "docker",
      args: ["exec", container, "python", "-c", "import sag_api.mcp.server"],
      timeoutMs: DOCKER_TIMEOUT_MS,
    });
    return result.exitCode === 0;
  }
}
