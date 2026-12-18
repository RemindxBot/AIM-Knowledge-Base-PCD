import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { lock } from "proper-lockfile";
import { parse, stringify } from "yaml";
import { z } from "zod";

import { CliError, exitCodes } from "../../../../shared/cli/errors.js";
import type { EnterpriseMcpMutationReceipt } from "../connection/store.js";

const agentManagedStateSchema = z.strictObject({
  id: z.string().min(1),
  connectionId: z.string().min(1),
  fingerprint: z.string().min(1),
  updatedAt: z.string().min(1),
});

const skillManagedStateSchema = z.strictObject({
  id: z.string().min(1),
  fingerprint: z.string().min(1),
  backupPath: z.string().min(1),
  updatedAt: z.string().min(1),
});

const enterpriseMcpManagedStateSchema = z.strictObject({
  version: z.literal(1),
  agents: z.record(z.string().min(1), agentManagedStateSchema),
  skills: z.record(z.string().min(1), skillManagedStateSchema),
});

export type EnterpriseMcpAgentManagedState = z.infer<typeof agentManagedStateSchema>;
export type EnterpriseMcpSkillManagedState = z.infer<typeof skillManagedStateSchema>;
export type EnterpriseMcpManagedState = z.infer<typeof enterpriseMcpManagedStateSchema>;

function emptyState(): EnterpriseMcpManagedState {
  return { version: 1, agents: {}, skills: {} };
}

function invalidState(cause: unknown, filePath: string): CliError {
  return new CliError("CONFIG_CONFLICT", "企业 MCP 受管状态无效", {
    exitCode: exitCodes.configConflict,
    cause,
    hint: `请检查或恢复 ${filePath}。`,
  });
}

function receiptFor(
  state: EnterpriseMcpManagedState,
): EnterpriseMcpMutationReceipt<EnterpriseMcpManagedState> {
  return { previous: structuredClone(state) };
}

export class EnterpriseMcpManagedStateStore {
  constructor(readonly filePath: string) {}

  async #withLock<T>(operation: () => Promise<T>): Promise<T> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    let release: (() => Promise<void>) | undefined;
    try {
      release = await lock(this.filePath, { realpath: false, retries: 0 });
    } catch (cause) {
      throw new CliError("CONFIG_CONFLICT", "企业 MCP 受管状态正被其他命令使用", {
        exitCode: exitCodes.configConflict,
        cause,
        hint: "请等待其他 SAG CLI 企业 MCP 命令完成后重试。",
      });
    }
    try {
      return await operation();
    } finally {
      await release();
    }
  }

  async load(): Promise<EnterpriseMcpManagedState> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return emptyState();
      }
      throw error;
    }
    try {
      return enterpriseMcpManagedStateSchema.parse(parse(raw));
    } catch (cause) {
      throw invalidState(cause, this.filePath);
    }
  }

  async #saveUnlocked(state: EnterpriseMcpManagedState): Promise<void> {
    let validated: EnterpriseMcpManagedState;
    try {
      validated = enterpriseMcpManagedStateSchema.parse(state);
    } catch (cause) {
      throw invalidState(cause, this.filePath);
    }
    const directory = path.dirname(this.filePath);
    await mkdir(directory, { recursive: true });
    const temporaryPath = path.join(
      directory,
      `.${path.basename(this.filePath)}.${process.pid}.${Date.now()}.tmp`,
    );
    try {
      await writeFile(temporaryPath, stringify(validated), {
        encoding: "utf8",
        mode: 0o600,
      });
      await rename(temporaryPath, this.filePath);
      await chmod(this.filePath, 0o600);
    } catch (error) {
      await unlink(temporaryPath).catch(() => undefined);
      throw error;
    }
  }

  async getAgent(id: string): Promise<EnterpriseMcpAgentManagedState | null> {
    return (await this.load()).agents[id] ?? null;
  }

  async setAgent(
    agent: EnterpriseMcpAgentManagedState,
  ): Promise<EnterpriseMcpMutationReceipt<EnterpriseMcpManagedState>> {
    let validated: EnterpriseMcpAgentManagedState;
    try {
      validated = agentManagedStateSchema.parse(agent);
    } catch (cause) {
      throw invalidState(cause, this.filePath);
    }
    return this.#withLock(async () => {
      const state = await this.load();
      const receipt = receiptFor(state);
      state.agents[validated.id] = validated;
      await this.#saveUnlocked(state);
      return receipt;
    });
  }

  async deleteAgent(
    id: string,
  ): Promise<EnterpriseMcpMutationReceipt<EnterpriseMcpManagedState>> {
    return this.#withLock(async () => {
      const state = await this.load();
      const receipt = receiptFor(state);
      delete state.agents[id];
      await this.#saveUnlocked(state);
      return receipt;
    });
  }

  async listAgents(): Promise<EnterpriseMcpAgentManagedState[]> {
    return Object.values((await this.load()).agents).sort((left, right) =>
      left.id.localeCompare(right.id),
    );
  }

  async getSkill(id: string): Promise<EnterpriseMcpSkillManagedState | null> {
    return (await this.load()).skills[id] ?? null;
  }

  async setSkill(
    skill: EnterpriseMcpSkillManagedState,
  ): Promise<EnterpriseMcpMutationReceipt<EnterpriseMcpManagedState>> {
    let validated: EnterpriseMcpSkillManagedState;
    try {
      validated = skillManagedStateSchema.parse(skill);
    } catch (cause) {
      throw invalidState(cause, this.filePath);
    }
    return this.#withLock(async () => {
      const state = await this.load();
      const receipt = receiptFor(state);
      state.skills[validated.id] = validated;
      await this.#saveUnlocked(state);
      return receipt;
    });
  }

  async deleteSkill(
    id: string,
  ): Promise<EnterpriseMcpMutationReceipt<EnterpriseMcpManagedState>> {
    return this.#withLock(async () => {
      const state = await this.load();
      const receipt = receiptFor(state);
      delete state.skills[id];
      await this.#saveUnlocked(state);
      return receipt;
    });
  }

  async listSkills(): Promise<EnterpriseMcpSkillManagedState[]> {
    return Object.values((await this.load()).skills).sort((left, right) =>
      left.id.localeCompare(right.id),
    );
  }

  async restore(
    receipt: EnterpriseMcpMutationReceipt<EnterpriseMcpManagedState>,
  ): Promise<EnterpriseMcpMutationReceipt<EnterpriseMcpManagedState>> {
    return this.#withLock(async () => {
      const currentState = await this.load();
      const restoreReceipt = receiptFor(currentState);
      await this.#saveUnlocked(receipt.previous);
      return restoreReceipt;
    });
  }
}
