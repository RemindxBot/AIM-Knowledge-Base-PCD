import { exitCodes } from "../../../../shared/cli/errors.js";
import { KnowledgeSkillPresenter, skillEvent } from "../ndjson/presenter.js";
import type { SkillTargetsReport } from "./installer.js";

export class ReportedSkillTargetFailure extends Error {
  constructor(readonly exitCode: number) {
    super("Skill target operation completed with errors");
  }
}

export class KnowledgeSkillInstallationPresenter extends KnowledgeSkillPresenter {
  emitTargets(report: SkillTargetsReport): void {
    if (this.program.opts<{ output?: "human" | "ndjson" }>().output !== "ndjson") {
      this.emit(report);
      return;
    }
    const operationId = `cli-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    for (const target of report.targets) {
      const failed = target.status === "failed" || target.status === "conflict";
      this.emitEvent(
        skillEvent(
          this.program,
          failed ? "target_failed" : "target_completed",
          {
            agent: target.agent,
            target: target.target,
            status: target.status,
            ...(target.version ? { version: target.version } : {}),
            ...(target.package ? { package: target.package } : {}),
            ...(target.code ? { code: target.code } : {}),
          },
          undefined,
          operationId,
        ),
      );
    }
    this.complete(
      skillEvent(
        this.program,
        report.completedWithErrors ? "completed_with_errors" : "completed",
        {
          package: report.package,
          version: report.version,
          target_count: report.targets.length,
          ...(report.warnings?.length ? { warnings: report.warnings } : {}),
        },
        undefined,
        operationId,
      ),
    );
  }

  async executeTargets(report: Promise<SkillTargetsReport>): Promise<void> {
    const resolved = await report;
    this.emitTargets(resolved);
    if (resolved.completedWithErrors) {
      const conflict = resolved.targets.some((target) => target.status === "conflict");
      throw new ReportedSkillTargetFailure(
        conflict ? exitCodes.configConflict : exitCodes.internalError,
      );
    }
  }
}
