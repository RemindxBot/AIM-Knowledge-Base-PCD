import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { lock } from "proper-lockfile";
import { parse, stringify } from "yaml";
import { z } from "zod";

import { CliError, exitCodes } from "../../../shared/cli/errors.js";
import {
  connectionKey,
  type AgentId,
  type AgentScope,
} from "../../../shared/agents/adapter.js";

const managedConnectionSchema = z.strictObject({
  agent: z.enum(["codex", "claude-code"]),
  provider: z.literal("docker-stdio"),
  profile: z.string().min(1),
  serverName: z.string().min(1),
  docker: z.strictObject({
    composeProject: z.string().min(1).optional(),
    composeService: z.string().min(1).optional(),
    containerName: z.string().min(1),
  }),
  sourceId: z.string().min(1).nullable(),
  scope: z.literal("user"),
  fingerprint: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  createdAt: z.string().min(1),
});

const managedConnectionsSchema = z.strictObject({
  version: z.literal(1),
  connections: z.record(z.string(), managedConnectionSchema),
});

export type ManagedConnection = z.infer<typeof managedConnectionSchema>;

export interface ManagedConnections {
  version: 1;
  connections: Record<string, ManagedConnection>;
}

function emptyState(): ManagedConnections {
  return { version: 1, connections: {} };
}

function invalidState(cause: unknown, filePath: string): CliError {
  return new CliError("CONFIG_CONFLICT", "Managed connection state is invalid", {
    exitCode: exitCodes.configConflict,
    cause,
    hint: `Review or restore ${filePath}.`,
  });
}

export class ManagedConnectionStore {
  constructor(readonly filePath: string) {}

  async #withLock<T>(operation: () => Promise<T>): Promise<T> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    let release: (() => Promise<void>) | undefined;
    try {
      release = await lock(this.filePath, {
        realpath: false,
        stale: 10_000,
        update: 2_000,
        retries: {
          retries: 40,
          factor: 1,
          minTimeout: 25,
          maxTimeout: 100,
        },
      });
    } catch (cause) {
      throw new CliError("CONFIG_CONFLICT", "Managed connection state is busy", {
        exitCode: exitCodes.configConflict,
        cause,
        hint: "Wait for the other SAG CLI Agent command to finish and retry.",
      });
    }
    try {
      return await operation();
    } finally {
      await release();
    }
  }

  async load(): Promise<ManagedConnections> {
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
      return managedConnectionsSchema.parse(parse(raw));
    } catch (cause) {
      throw invalidState(cause, this.filePath);
    }
  }

  async #saveUnlocked(state: ManagedConnections): Promise<void> {
    let validated: ManagedConnections;
    try {
      validated = managedConnectionsSchema.parse(state);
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

  async save(state: ManagedConnections): Promise<void> {
    await this.#withLock(() => this.#saveUnlocked(state));
  }

  async get(key: string): Promise<ManagedConnection | null> {
    return (await this.load()).connections[key] ?? null;
  }

  async set(connection: ManagedConnection): Promise<void> {
    const validated = (() => {
      try {
        return managedConnectionSchema.parse(connection);
      } catch (cause) {
        throw invalidState(cause, this.filePath);
      }
    })();
    await this.#withLock(async () => {
      const state = await this.load();
      const key = connectionKey(validated.agent, validated.scope, validated.serverName);
      state.connections[key] = validated;
      await this.#saveUnlocked(state);
    });
  }

  async delete(key: string): Promise<void> {
    await this.#withLock(async () => {
      const state = await this.load();
      delete state.connections[key];
      await this.#saveUnlocked(state);
    });
  }

  async list(input?: {
    agent?: AgentId;
    scope?: AgentScope;
  }): Promise<ManagedConnection[]> {
    return Object.values((await this.load()).connections).filter(
      (connection) =>
        (!input?.agent || connection.agent === input.agent) &&
        (!input?.scope || connection.scope === input.scope),
    );
  }
}
