import { CliError, exitCodes } from "../../../shared/cli/errors.js";

export type LocalMcpFailureStage = "entrypoint" | "protocol" | "tools" | "knowledge";

interface LocalMcpFailureCause {
  stage: LocalMcpFailureStage;
  cause?: unknown;
}

export function localMcpFailure(
  stage: LocalMcpFailureStage,
  message: string,
  options: { cause?: unknown; hint?: string } = {},
): CliError {
  const failureCause: LocalMcpFailureCause = {
    stage,
    ...(options.cause ? { cause: options.cause } : {}),
  };
  return new CliError("MCP_FAILED", message, {
    exitCode: exitCodes.mcpFailed,
    cause: failureCause,
    hint: options.hint ?? "Check the SAG API container logs and retry `sag mcp test`.",
  });
}

export function localMcpFailureStage(
  error: CliError,
): LocalMcpFailureStage | undefined {
  if (error.code !== "MCP_FAILED" || typeof error.cause !== "object") {
    return undefined;
  }
  const stage = (error.cause as { stage?: unknown } | null)?.stage;
  return stage === "entrypoint" ||
    stage === "protocol" ||
    stage === "tools" ||
    stage === "knowledge"
    ? stage
    : undefined;
}
