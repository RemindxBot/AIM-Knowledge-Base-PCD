import { Command, Option } from "commander";

import {
  registerPersonalSagCommands,
  type PersonalSagRuntime,
} from "../../products/sag-personal/index.js";
import {
  commandOutputIsNdjson,
  ReportedSkillOutcome,
  ReportedSkillTargetFailure,
  registerZleapPlatformCommands,
  skillEvent,
  SkillError,
  toSkillErrorCode,
  type ZleapPlatformRuntime,
} from "../../products/zleap-platform/index.js";
import type { KnowledgeSkillPresenter } from "../../products/zleap-platform/index.js";
import { success } from "../../shared/cli/result.js";
import type { CliCommandTopology } from "../../shared/cli/topology.js";
import { renderJson } from "../../shared/output/index.js";
import { executeRootCli } from "../root-runner.js";

export interface SharedRuntime {
  readonly program: Command;
  readonly presenter: KnowledgeSkillPresenter;
  readonly version: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly writeStdout: (value: string) => void;
  readonly writeStderr: (value: string) => void;
}

export interface FullCliRuntime {
  readonly shared: SharedRuntime;
  readonly personal: PersonalSagRuntime;
  readonly enterprise: ZleapPlatformRuntime;
}

interface GlobalOptions {
  json?: boolean;
  output?: "human" | "ndjson";
  quiet?: boolean;
  yes?: boolean;
  profile?: string;
  url?: string;
}

function commandOptions(program: Command): GlobalOptions {
  return program.opts<GlobalOptions>();
}

export function createFullCliProgram(runtime: FullCliRuntime): Command {
  const { program, presenter } = runtime.shared;
  program
    .name("sag")
    .description("Command-line client and diagnostics for SAG")
    .showHelpAfterError()
    .exitOverride()
    .option("--json", "Output a stable JSON envelope")
    .addOption(
      new Option("--output <format>", "Output format")
        .choices(["human", "ndjson"])
        .conflicts("json"),
    )
    .option("--quiet", "Output only essential values")
    .option("--profile <name>", "Use a configured SAG profile")
    .option("--url <origin>", "Use a SAG origin without saving it")
    .option("--yes", "Confirm the requested operation, including permanent deletion, only with explicit user approval")
    .configureOutput({
      writeOut: runtime.shared.writeStdout,
      writeErr: runtime.shared.writeStderr,
    });

  program.command("version").action(() => {
    const options = commandOptions(program);
    if (options.output === "ndjson") {
      presenter.complete(
        skillEvent(program, "completed", {
          name: "sag",
          version: runtime.shared.version,
        }),
      );
    } else if (options.json) {
      runtime.shared.writeStdout(
        renderJson(success({ name: "sag", version: runtime.shared.version })),
      );
    } else {
      runtime.shared.writeStdout(`sag ${runtime.shared.version}\n`);
    }
  });

  const topology: CliCommandTopology = {
    program,
    mcp: new Command("mcp").description("验证本机 SAG MCP，并管理企业 SAG MCP 连接"),
  };
  registerPersonalSagCommands(topology, runtime.personal);
  registerZleapPlatformCommands(topology, runtime.enterprise);
  return program;
}

export async function executeFullCli(
  arguments_: string[],
  runtime: FullCliRuntime,
): Promise<number> {
  const program = createFullCliProgram(runtime);
  return executeRootCli({
    arguments_,
    program,
    environment: runtime.shared.environment,
    writeStdout: runtime.shared.writeStdout,
    writeStderr: runtime.shared.writeStderr,
    outputIsNdjson: (values) => commandOutputIsNdjson([...values]),
    classifyDomainError: (error) =>
      error instanceof SkillError
        ? {
            code: error.code,
            message: error.message,
            details: error.details,
            exitCode: error.exitCode,
          }
        : undefined,
    earlyExit: (error) =>
      error instanceof ReportedSkillTargetFailure ||
      error instanceof ReportedSkillOutcome
        ? error.exitCode
        : undefined,
    emitNdjsonFailure: ({ code, message, retryable, details, operationId, domain }) => {
      runtime.shared.presenter.complete({
        ...skillEvent(program, "failed", undefined, {
          code: (domain
            ? code
            : toSkillErrorCode(
                code as Parameters<typeof toSkillErrorCode>[0],
              )) as ReturnType<typeof toSkillErrorCode>,
          message,
          retryable,
          ...(details ? { details } : {}),
        }),
        ...(operationId ? { operation_id: operationId } : {}),
      });
    },
  });
}
