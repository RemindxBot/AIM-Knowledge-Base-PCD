import type { Command } from "commander";

import type { KnowledgeSkillPresenter } from "../ndjson/presenter.js";
import {
  prepareSkillAccess,
  type SkillAccessPreparationRuntime,
} from "./prepare-access.js";

export interface SkillPreparationCommandRuntime extends SkillAccessPreparationRuntime {
  readonly presenter: KnowledgeSkillPresenter;
}

export function registerKnowledgeSkillPreparationCommand(
  skill: Command,
  runtime: SkillPreparationCommandRuntime,
): void {
  skill
    .command("prepare")
    .description("Prepare SAG Knowledge for installation by the current Agent")
    .requiredOption("--origin <origin>", "Full SAG HTTP or HTTPS Origin")
    .requiredOption("--link-token <token>", "Open Link token for this Origin")
    .action(async (options: { origin: string; linkToken: string }) => {
      runtime.presenter.emit(await prepareSkillAccess(runtime, options));
    });
}
