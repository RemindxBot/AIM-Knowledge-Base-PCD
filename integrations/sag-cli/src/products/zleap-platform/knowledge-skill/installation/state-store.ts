import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import path from "node:path";

import { lock } from "proper-lockfile";
import { z } from "zod";

import type { AgentId } from "../../../../shared/agents/adapter.js";
import { CliError, exitCodes } from "../../../../shared/cli/errors.js";

const agentSchema = z.enum(["codex", "claude-code", "workbuddy"]);
const digestSchema = z.string().regex(/^sha256:[a-f0-9]{64}$/u);
const managedSkillSchema = z.strictObject({
  agent: agentSchema,
  backupPath: z.string().min(1).optional(),
  fingerprint: digestSchema,
  target: z.string().min(1),
  version: z.string().min(1),
});
const skillStateSchema = z.strictObject({
  schema: z.literal(2),
  managedSkills: z.record(z.string(), managedSkillSchema),
});

export type ManagedSkill = z.infer<typeof managedSkillSchema>;
export type SkillState = z.infer<typeof skillStateSchema>;

export interface SkillStateWarning {
  readonly code: "CLEANUP_FAILED";
  readonly stage: "skill_state_lock_release";
  readonly retryable: false;
  readonly filesystem_code?: string;
}

type AcquireStateLock = (
  target: string,
  options: Parameters<typeof lock>[1],
) => Promise<() => Promise<void>>;

function emptyState(): SkillState {
  return { schema: 2, managedSkills: {} };
}

function invalidState(filePath: string): CliError {
  return new CliError("CONFIG_CONFLICT", "Skill installation state is invalid", {
    exitCode: exitCodes.configConflict,
    hint: `Remove the unpublished legacy state at ${filePath}, then reinstall the Skill.`,
  });
}

function managedSkillKey(agent: AgentId, target: string): string {
  return `${agent}:${target}`;
}

export class SkillStateStore {
  readonly #warnings: SkillStateWarning[] = [];

  constructor(
    readonly filePath: string,
    readonly acquireLock: AcquireStateLock = lock,
  ) {}

  consumeWarnings(): readonly SkillStateWarning[] {
    return this.#warnings.splice(0);
  }

  async #withLock<T>(operation: () => Promise<T>): Promise<T> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    let release: (() => Promise<void>) | undefined;
    try {
      release = await this.acquireLock(this.filePath, {
        realpath: false,
        stale: 10_000,
        update: 2_000,
        retries: { retries: 100, factor: 1, minTimeout: 10, maxTimeout: 10 },
      });
    } catch {
      throw new CliError("CONFIG_CONFLICT", "Skill installation state is busy", {
        exitCode: exitCodes.configConflict,
      });
    }
    try {
      return await operation();
    } finally {
      await release().catch((error: unknown) => {
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        this.#warnings.push({
          code: "CLEANUP_FAILED",
          stage: "skill_state_lock_release",
          retryable: false,
          ...(typeof code === "string" ? { filesystem_code: code } : {}),
        });
      });
    }
  }

  async load(): Promise<SkillState> {
    try {
      return skillStateSchema.parse(JSON.parse(await readFile(this.filePath, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyState();
      throw invalidState(this.filePath);
    }
  }

  async #saveUnlocked(state: SkillState): Promise<void> {
    const validated = skillStateSchema.parse(state);
    const directory = path.dirname(this.filePath);
    await mkdir(directory, { recursive: true });
    const temporaryPath = path.join(
      directory,
      `.${path.basename(this.filePath)}.${randomUUID()}.tmp`,
    );
    let temporaryCreated = false;
    try {
      const handle = await open(temporaryPath, "wx", 0o600);
      temporaryCreated = true;
      try {
        await handle.chmod(0o600);
        await handle.writeFile(JSON.stringify(validated), "utf8");
      } finally {
        await handle.close();
      }
      await rename(temporaryPath, this.filePath);
    } catch (error) {
      if (temporaryCreated) await unlink(temporaryPath).catch(() => undefined);
      throw error;
    }
  }

  async getManagedSkill(agent: AgentId, target: string): Promise<ManagedSkill | null> {
    return (await this.load()).managedSkills[managedSkillKey(agent, target)] ?? null;
  }

  async saveManagedSkill(managedSkill: ManagedSkill): Promise<void> {
    const validated = managedSkillSchema.parse(managedSkill);
    await this.#withLock(async () => {
      const state = await this.load();
      state.managedSkills[managedSkillKey(validated.agent, validated.target)] =
        validated;
      await this.#saveUnlocked(state);
    });
  }

  async deleteManagedSkill(agent: AgentId, target: string): Promise<void> {
    await this.#withLock(async () => {
      const state = await this.load();
      delete state.managedSkills[managedSkillKey(agent, target)];
      await this.#saveUnlocked(state);
    });
  }
}
