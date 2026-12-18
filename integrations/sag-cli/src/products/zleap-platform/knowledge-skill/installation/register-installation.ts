import type { Command } from "commander";

import type { AgentId } from "../../../../shared/agents/adapter.js";
import { CliError, exitCodes } from "../../../../shared/cli/errors.js";
import {
  inspectSkillTargets,
  installSkillTargets,
  uninstallSkillTargets,
  type SkillInstallerCommandRuntime,
  type SkillInstallerRuntime,
} from "./installer.js";

function parseSkillAgent(value: string): AgentId {
  if (value === "codex" || value === "claude-code" || value === "workbuddy") {
    return value;
  }
  throw new CliError("INVALID_ARGUMENT", `不支持的 Agent：${value}`, {
    exitCode: exitCodes.invalidArgument,
    hint: "请选择 codex、claude-code 或 workbuddy。",
  });
}

function commandRuntime(runtime: SkillInstallerRuntime): SkillInstallerCommandRuntime {
  if (!runtime.commands) {
    throw new CliError(
      "DEPENDENCY_MISSING",
      "SAG Knowledge Skill command runtime is unavailable",
      { exitCode: exitCodes.dependencyMissing },
    );
  }
  return runtime.commands;
}

export function registerKnowledgeSkillInstallationCommands(
  skill: Command,
  runtime: SkillInstallerRuntime,
): void {
  const selectedAgents = (value: string, previous: AgentId[]): AgentId[] => [
    ...previous,
    parseSkillAgent(value),
  ];
  const addInstall = (name: "install" | "update", description: string) => {
    const command = skill
      .command(name, { hidden: true })
      .description(description)
      .option(
        "--agent <agent>",
        "Target codex, claude-code, or workbuddy",
        selectedAgents,
        [],
      );
    command.option("--origin <origin>", "Full SAG HTTP or HTTPS Origin");
    command.option(
      "--link-token <token>",
      "Open Link token; replaces the saved authorization for this Origin",
    );
    command.action(
      async (options: { agent: AgentId[]; origin?: string; linkToken?: string }) => {
        if (options.linkToken && !options.origin) {
          throw new CliError("INVALID_ARGUMENT", "--link-token requires --origin", {
            exitCode: exitCodes.invalidArgument,
          });
        }
        const commands = commandRuntime(runtime);
        if (options.origin) {
          if (options.linkToken) {
            await commands.config.saveLinkToken(options.origin, options.linkToken);
          } else {
            await commands.config.setCurrentOrigin(options.origin);
          }
        }
        await commands.executeTargets(
          installSkillTargets(runtime, {
            ...(options.agent.length ? { agents: options.agent } : {}),
            yes: commands.yes(),
            update: name === "update",
          }),
        );
      },
    );
  };
  addInstall("install", "Install SAG Knowledge for every detected Agent");
  addInstall("update", "Resolve the running @latest package and update managed Skills");

  skill
    .command("status")
    .description("Inspect managed SAG Knowledge Skill targets")
    .option(
      "--agent <agent>",
      "Target codex, claude-code, or workbuddy",
      selectedAgents,
      [],
    )
    .action(async (options: { agent: AgentId[] }) => {
      const commands = commandRuntime(runtime);
      commands.emitTargets(
        await inspectSkillTargets(runtime, {
          ...(options.agent.length ? { agents: options.agent } : {}),
        }),
      );
    });

  skill
    .command("uninstall")
    .description("Remove unchanged SAG CLI-managed Skills")
    .option(
      "--agent <agent>",
      "Target codex, claude-code, or workbuddy",
      selectedAgents,
      [],
    )
    .action(async (options: { agent: AgentId[] }) => {
      const commands = commandRuntime(runtime);
      await commands.executeTargets(
        uninstallSkillTargets(runtime, {
          ...(options.agent.length ? { agents: options.agent } : {}),
          yes: commands.yes(),
        }),
      );
    });

  const commandOrder = new Map([
    ["prepare", 0],
    ["install", 1],
    ["update", 2],
    ["auth", 3],
    ["knowledge", 4],
    ["status", 5],
    ["uninstall", 6],
  ]);
  (skill.commands as Command[]).sort(
    (left, right) =>
      (commandOrder.get(left.name()) ?? Number.MAX_SAFE_INTEGER) -
      (commandOrder.get(right.name()) ?? Number.MAX_SAFE_INTEGER),
  );
}
