import { CommanderError } from "commander";
import type { Command } from "commander";

import { CliError, exitCodes, toCliError } from "../shared/cli/errors.js";
import { failure } from "../shared/cli/result.js";
import { renderJson, redact } from "../shared/output/index.js";

export interface RootDomainError {
  readonly code: string;
  readonly message: string;
  readonly details: Record<string, unknown> | undefined;
  readonly exitCode: number;
}

export interface RootRunnerOptions {
  readonly arguments_: readonly string[];
  readonly program: Command;
  readonly environment: NodeJS.ProcessEnv;
  readonly writeStdout: (value: string) => void;
  readonly writeStderr: (value: string) => void;
  readonly outputIsNdjson: (arguments_: readonly string[]) => boolean;
  readonly classifyDomainError: (error: unknown) => RootDomainError | undefined;
  readonly emitNdjsonFailure: (input: {
    readonly code: string;
    readonly message: string;
    readonly retryable: boolean;
    readonly details?: Record<string, unknown>;
    readonly operationId?: string;
    readonly domain: boolean;
  }) => void;
  readonly earlyExit?: (error: unknown) => number | undefined;
}

export async function executeRootCli(options: RootRunnerOptions): Promise<number> {
  const json = options.arguments_.includes("--json");
  const ndjson = options.outputIsNdjson(options.arguments_);
  if (ndjson) {
    options.program.configureOutput({
      writeOut: options.writeStdout,
      writeErr: () => undefined,
    });
  }
  try {
    await options.program.parseAsync([...options.arguments_]);
    return exitCodes.success;
  } catch (error) {
    const earlyExit = options.earlyExit?.(error);
    if (earlyExit !== undefined) return earlyExit;
    if (error instanceof CommanderError && error.exitCode === 0) return 0;
    const domain = options.classifyDomainError(error);
    if (domain) {
      if (json) {
        options.writeStdout(
          renderJson({
            schema: "sag.cli.v1",
            ok: false,
            error: {
              code: domain.code,
              message: domain.message,
              ...(domain.details ? { details: domain.details } : {}),
            },
          } as never),
        );
      } else if (ndjson) {
        const operationId = domain.details?.operation_id;
        options.emitNdjsonFailure({
          code: domain.code,
          message: domain.message,
          retryable:
            domain.code === "NETWORK_UNREACHABLE" || domain.code === "REQUEST_TIMEOUT",
          ...(domain.details ? { details: domain.details } : {}),
          ...(typeof operationId === "string" ? { operationId } : {}),
          domain: true,
        });
      } else {
        const operationId = domain.details?.operation_id;
        options.writeStderr(
          `Error [${domain.code}]: ${domain.message}${
            typeof operationId === "string" ? `\nOperation ID: ${operationId}` : ""
          }\n`,
        );
      }
      return domain.exitCode;
    }
    const cliError =
      error instanceof CommanderError
        ? new CliError("INVALID_ARGUMENT", error.message, {
            exitCode: exitCodes.invalidArgument,
          })
        : toCliError(error);
    if (json) {
      options.writeStdout(renderJson(failure(cliError)));
    } else if (ndjson) {
      options.emitNdjsonFailure({
        code: cliError.code,
        message: cliError.message,
        retryable: cliError.code === "NETWORK_UNREACHABLE",
        domain: false,
      });
    } else {
      options.writeStderr(
        `Error [${cliError.code}]: ${cliError.message}${
          cliError.hint ? `\nHint: ${cliError.hint}` : ""
        }\n`,
      );
      if (options.environment.SAG_DEBUG === "1" && cliError.cause instanceof Error) {
        options.writeStderr(
          `${String(redact(cliError.cause.stack ?? cliError.cause.message))}\n`,
        );
      }
    }
    return cliError.exitCode;
  }
}
