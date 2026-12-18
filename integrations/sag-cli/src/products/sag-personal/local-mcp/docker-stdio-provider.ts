import { CliError, exitCodes } from "../../../shared/cli/errors.js";
import type {
  McpConnectionProvider,
  ProviderReport,
  StdioMcpConnectionSpec,
} from "../../../shared/mcp/connection.js";
import type { SagDockerTarget } from "./docker/discovery.js";

export interface DockerProviderInput {
  target: SagDockerTarget;
  sourceId?: string;
}

const SOURCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;

export class DockerStdioProvider implements McpConnectionProvider<
  DockerProviderInput,
  DockerProviderInput
> {
  readonly id = "docker-stdio";

  async inspect(input: DockerProviderInput): Promise<ProviderReport> {
    return {
      provider: this.id,
      ready: true,
      target: input.target.name,
    };
  }

  async createSpec(input: DockerProviderInput): Promise<StdioMcpConnectionSpec> {
    if (input.sourceId && !SOURCE_ID_PATTERN.test(input.sourceId)) {
      throw new CliError("INVALID_ARGUMENT", "Invalid SAG source id", {
        exitCode: exitCodes.invalidArgument,
        hint: "Use 1-128 letters, numbers, underscores, or dashes.",
      });
    }
    const sourceArguments = input.sourceId
      ? ["-e", `SAG_MCP_SOURCE_ID=${input.sourceId}`]
      : [];
    return {
      transport: "stdio",
      command: "docker",
      args: [
        "exec",
        "-i",
        ...sourceArguments,
        input.target.name,
        "python",
        "-m",
        "sag_api.mcp.server",
      ],
      env: {},
    };
  }
}
