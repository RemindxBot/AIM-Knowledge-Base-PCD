import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import path from "node:path";

import { normalizeEnterpriseOrigin } from "@zleap-ai/sag-sdk/enterprise";
import type {
  AccountSessionStore,
  EnterpriseAccount,
} from "@zleap-ai/sag-sdk/enterprise";

import { lock } from "proper-lockfile";
import { z } from "zod";

import { CliError, exitCodes } from "../../../../shared/cli/errors.js";

const recentKnowledgeBaseSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
});

const skillAccountSchema = z.strictObject({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  accessExpiresAt: z.string().datetime({ offset: true }),
  refreshExpiresAt: z.string().datetime({ offset: true }),
  user: z.strictObject({ id: z.string().min(1), name: z.string().min(1) }),
  recentKnowledgeBase: recentKnowledgeBaseSchema.optional(),
});

const skillLinkTokenSchema = z.strictObject({
  kind: z.literal("open_link"),
  token: z.string().regex(/^zmp_[A-Za-z0-9_-]{32,}$/),
});

const skillAuthorizationSchema = z.union([skillAccountSchema, skillLinkTokenSchema]);

const skillAccountConfigSchema = z
  .object({
    version: z.literal(1),
    currentOrigin: z.string().optional(),
    accounts: z.record(z.string(), skillAuthorizationSchema),
  })
  .passthrough();

export type SkillAccount = z.infer<typeof skillAccountSchema>;
export type SkillLinkToken = z.infer<typeof skillLinkTokenSchema>;
export type SkillAuthorization = z.infer<typeof skillAuthorizationSchema>;
export type SkillAccountConfig = z.infer<typeof skillAccountConfigSchema>;

export interface SkillAccountConfigWarning {
  readonly code: "CLEANUP_FAILED";
  readonly stage: "account_config_lock_release" | "account_refresh_lock_release";
  readonly retryable: false;
  readonly filesystem_code?: string;
}

type AcquireConfigLock = (
  target: string,
  options: Parameters<typeof lock>[1],
) => Promise<() => Promise<void>>;

function configurationConflict(message: string, filePath?: string): CliError {
  return new CliError("CONFIG_CONFLICT", message, {
    exitCode: exitCodes.configConflict,
    hint: filePath ? `Review or restore ${filePath}.` : "Provide a pure SAG Origin.",
  });
}

export function normalizeSkillOrigin(input: string): string {
  try {
    return normalizeEnterpriseOrigin(input);
  } catch {
    throw configurationConflict("SAG address must be a pure HTTP or HTTPS Origin");
  }
}

export class SkillAccountConfigStore {
  readonly #warnings: SkillAccountConfigWarning[] = [];

  constructor(
    readonly filePath: string,
    readonly acquireLock: AcquireConfigLock = lock,
  ) {}

  consumeWarnings(): readonly SkillAccountConfigWarning[] {
    return this.#warnings.splice(0);
  }

  async load(): Promise<SkillAccountConfig> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { version: 1, accounts: {} };
      }
      throw error;
    }
    try {
      return skillAccountConfigSchema.parse(JSON.parse(raw));
    } catch {
      throw configurationConflict(
        "SAG account configuration is invalid",
        this.filePath,
      );
    }
  }

  asAccountSessionStore(
    options: { selectOriginOnSave?: boolean } = {},
  ): AccountSessionStore {
    return {
      read: async (origin) => {
        const account = await this.getAccount(origin);
        if (!account) return null;
        const { accessToken, refreshToken, accessExpiresAt, refreshExpiresAt, user } =
          account;
        return { accessToken, refreshToken, accessExpiresAt, refreshExpiresAt, user };
      },
      save: (origin, account) =>
        options.selectOriginOnSave
          ? this.saveAccount(origin, account)
          : this.#saveRefreshedAccount(origin, account),
      remove: (origin) => this.removeAccount(origin),
      exclusive: (origin, operation) => this.withRefreshLock(origin, operation),
    };
  }

  async #saveRefreshedAccount(
    origin: string,
    account: EnterpriseAccount,
  ): Promise<void> {
    const normalizedOrigin = normalizeSkillOrigin(origin);
    let validated: SkillAccount;
    try {
      validated = skillAccountSchema.parse(account);
    } catch {
      throw configurationConflict("SAG account is invalid", this.filePath);
    }
    await this.#withLock(async () => {
      const config = await this.load();
      const latest = config.accounts[normalizedOrigin];
      config.accounts[normalizedOrigin] = {
        ...validated,
        ...(latest && !("kind" in latest) && latest.recentKnowledgeBase
          ? { recentKnowledgeBase: latest.recentKnowledgeBase }
          : {}),
      };
      await this.#saveUnlocked(config);
    });
  }

  async saveAccount(origin: string, account: SkillAccount): Promise<void> {
    const normalizedOrigin = normalizeSkillOrigin(origin);
    let validated: SkillAccount;
    try {
      validated = skillAccountSchema.parse(account);
    } catch {
      throw configurationConflict("SAG account is invalid", this.filePath);
    }
    await this.#withLock(async () => {
      const config = await this.load();
      config.accounts[normalizedOrigin] = validated;
      config.currentOrigin = normalizedOrigin;
      await this.#saveUnlocked(config);
    });
  }

  async saveLinkToken(origin: string, token: string): Promise<void> {
    const normalizedOrigin = normalizeSkillOrigin(origin);
    let authorization: SkillLinkToken;
    try {
      authorization = skillLinkTokenSchema.parse({ kind: "open_link", token });
    } catch {
      throw configurationConflict("Open Link token is invalid", this.filePath);
    }
    await this.#withLock(async () => {
      const config = await this.load();
      config.accounts[normalizedOrigin] = authorization;
      config.currentOrigin = normalizedOrigin;
      await this.#saveUnlocked(config);
    });
  }

  async removeAccount(origin: string): Promise<void> {
    const normalizedOrigin = normalizeSkillOrigin(origin);
    await this.#withLock(async () => {
      const config = await this.load();
      delete config.accounts[normalizedOrigin];
      if (config.currentOrigin === normalizedOrigin) {
        config.currentOrigin = Object.keys(config.accounts).sort()[0];
      }
      await this.#saveUnlocked(config);
    });
  }

  async setCurrentOrigin(origin: string): Promise<void> {
    const normalizedOrigin = normalizeSkillOrigin(origin);
    await this.#withLock(async () => {
      const config = await this.load();
      config.currentOrigin = normalizedOrigin;
      await this.#saveUnlocked(config);
    });
  }

  async getAccount(origin: string): Promise<SkillAccount | null> {
    const authorization = (await this.load()).accounts[normalizeSkillOrigin(origin)];
    return authorization && !("kind" in authorization) ? authorization : null;
  }

  async getAuthorization(origin: string): Promise<SkillAuthorization | null> {
    return (await this.load()).accounts[normalizeSkillOrigin(origin)] ?? null;
  }

  async saveRecentKnowledgeBase(
    origin: string,
    knowledgeBase: Readonly<{ id: string; name: string }>,
  ): Promise<void> {
    const normalizedOrigin = normalizeSkillOrigin(origin);
    const validated = recentKnowledgeBaseSchema.parse(knowledgeBase);
    await this.#withLock(async () => {
      const config = await this.load();
      const account = config.accounts[normalizedOrigin];
      if (!account) {
        throw configurationConflict(
          "SAG account authorization is required",
          this.filePath,
        );
      }
      if ("kind" in account) return;
      config.accounts[normalizedOrigin] = {
        ...account,
        recentKnowledgeBase: validated,
      };
      config.currentOrigin = normalizedOrigin;
      await this.#saveUnlocked(config);
    });
  }

  async withRefreshLock<T>(origin: string, operation: () => Promise<T>): Promise<T> {
    const normalizedOrigin = normalizeSkillOrigin(origin);
    const digest = createHash("sha256").update(normalizedOrigin).digest("hex");
    await mkdir(path.dirname(this.filePath), { recursive: true });
    let release: (() => Promise<void>) | undefined;
    try {
      release = await this.acquireLock(`${this.filePath}.refresh-${digest}`, {
        realpath: false,
        stale: 10_000,
        update: 2_000,
        retries: { retries: 300, factor: 1, minTimeout: 100, maxTimeout: 100 },
      });
    } catch {
      throw new CliError("CONFIG_CONFLICT", "SAG account refresh is busy", {
        exitCode: exitCodes.configConflict,
        hint: "Wait for the other SAG Skill refresh to finish and retry.",
      });
    }
    try {
      return await operation();
    } finally {
      await this.#release(release, "account_refresh_lock_release");
    }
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
      throw new CliError("CONFIG_CONFLICT", "SAG account configuration is busy", {
        exitCode: exitCodes.configConflict,
        hint: "Wait for the other SAG Skill operation to finish and retry.",
      });
    }
    try {
      return await operation();
    } finally {
      await this.#release(release, "account_config_lock_release");
    }
  }

  async #release(
    release: () => Promise<void>,
    stage: SkillAccountConfigWarning["stage"],
  ): Promise<void> {
    await release().catch((error: unknown) => {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      this.#warnings.push({
        code: "CLEANUP_FAILED",
        stage,
        retryable: false,
        ...(typeof code === "string" ? { filesystem_code: code } : {}),
      });
    });
  }

  async #saveUnlocked(config: SkillAccountConfig): Promise<void> {
    let validated: SkillAccountConfig;
    try {
      validated = skillAccountConfigSchema.parse(config);
    } catch {
      throw configurationConflict(
        "SAG account configuration is invalid",
        this.filePath,
      );
    }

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
        await handle.chmod(0o600).catch(() => undefined);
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
}
