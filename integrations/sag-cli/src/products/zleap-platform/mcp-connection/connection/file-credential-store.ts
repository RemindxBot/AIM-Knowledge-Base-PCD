import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import path from "node:path";

import { lock } from "proper-lockfile";
import { z } from "zod";

import { CliError, exitCodes } from "../../../../shared/cli/errors.js";
import type { CredentialStore } from "../../../../shared/credentials/store.js";

const credentialStateSchema = z.strictObject({
  version: z.literal(1),
  credentials: z.record(z.string().min(1), z.string()),
});
type FileCredentialState = z.infer<typeof credentialStateSchema>;

export class FileCredentialStore implements CredentialStore {
  readonly kind = "file" as const;

  constructor(readonly filePath: string) {}

  async #withLock<T>(operation: () => Promise<T>): Promise<T> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    let release: () => Promise<void>;
    try {
      release = await lock(this.filePath, { realpath: false, retries: 0 });
    } catch (cause) {
      throw this.#busy(cause);
    }
    try {
      try {
        const target = await lstat(this.filePath);
        if (!target.isFile() || target.isSymbolicLink()) {
          throw this.#invalid(new Error("Credential target is not a regular file"));
        }
        await chmod(this.filePath, 0o600);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      return await operation();
    } finally {
      await release();
    }
  }

  async #load(): Promise<FileCredentialState> {
    try {
      return credentialStateSchema.parse(
        JSON.parse(await readFile(this.filePath, "utf8")),
      );
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") {
        return { version: 1, credentials: {} };
      }
      throw this.#invalid(cause);
    }
  }

  async #save(state: FileCredentialState): Promise<void> {
    let validated: FileCredentialState;
    try {
      validated = credentialStateSchema.parse(state);
    } catch (cause) {
      throw this.#invalid(cause);
    }
    const temporaryPath = path.join(
      path.dirname(this.filePath),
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
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw this.#busy(error);
      throw error;
    }
  }

  async get(reference: string): Promise<string | null> {
    return this.#withLock(
      async () => (await this.#load()).credentials[reference] ?? null,
    );
  }

  async set(reference: string, value: string): Promise<void> {
    await this.#withLock(async () => {
      const state = await this.#load();
      state.credentials[reference] = value;
      await this.#save(state);
    });
  }

  async delete(reference: string): Promise<boolean> {
    return this.#withLock(async () => {
      const state = await this.#load();
      if (!(reference in state.credentials)) return false;
      delete state.credentials[reference];
      await this.#save(state);
      return true;
    });
  }

  #invalid(cause: unknown): CliError {
    return new CliError("CONFIG_CONFLICT", "企业 MCP 凭据状态无效", {
      exitCode: exitCodes.configConflict,
      cause,
      hint: `请检查或恢复 ${this.filePath}。`,
    });
  }

  #busy(cause: unknown): CliError {
    return new CliError("CONFIG_CONFLICT", "企业 MCP 凭据状态正被其他命令使用", {
      exitCode: exitCodes.configConflict,
      cause,
      hint: "请等待其他 SAG CLI 企业 MCP 命令完成后重试。",
    });
  }
}
