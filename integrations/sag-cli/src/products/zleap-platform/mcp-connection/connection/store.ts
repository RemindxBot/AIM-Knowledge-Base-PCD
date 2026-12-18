import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import path from "node:path";

import { lock } from "proper-lockfile";
import { parse, stringify } from "yaml";
import { z } from "zod";

import { CliError, exitCodes } from "../../../../shared/cli/errors.js";
import type { EnterpriseMcpConnection } from "./model.js";

const toolRiskSummarySchema = z.strictObject({
  readOnly: z.number().int().nonnegative(),
  write: z.number().int().nonnegative(),
  destructive: z.number().int().nonnegative(),
  unknown: z.number().int().nonnegative(),
  hasWarning: z.boolean(),
});

const enterpriseMcpConnectionSchema = z
  .strictObject({
    id: z.string().min(1),
    serverKey: z.string().min(1),
    preferredId: z.string().min(1),
    transport: z.literal("streamable-http"),
    url: z.string().url(),
    headerNames: z.array(z.string().min(1)),
    credentialStore: z.enum(["keychain", "file"]),
    credentialRef: z.string().min(1),
    toolSnapshot: z.strictObject({
      count: z.number().int().nonnegative(),
      fingerprint: z.string().min(1),
      risk: toolRiskSummarySchema,
      observedAt: z.string().min(1),
    }),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1),
    lastVerifiedAt: z.string().min(1).optional(),
  })
  .superRefine((connection, context) => {
    if (connection.credentialRef !== `enterprise-mcp/${connection.id}`) {
      context.addIssue({
        code: "custom",
        message: "企业 MCP 凭据引用与连接名称不一致。",
        path: ["credentialRef"],
      });
    }
  });

const enterpriseMcpConnectionStateSchema = z
  .strictObject({
    version: z.literal(1),
    activeId: z.string().min(1).optional(),
    connections: z.record(z.string().min(1), enterpriseMcpConnectionSchema),
  })
  .superRefine((state, context) => {
    if (state.activeId && !state.connections[state.activeId]) {
      context.addIssue({
        code: "custom",
        message: "当前使用的企业 MCP 连接不存在。",
        path: ["activeId"],
      });
    }
  });

export type EnterpriseMcpConnectionState = z.infer<
  typeof enterpriseMcpConnectionStateSchema
>;

export interface EnterpriseMcpMutationReceipt<State> {
  previous: State;
}

function emptyState(): EnterpriseMcpConnectionState {
  return { version: 1, connections: {} };
}

function invalidState(cause: unknown, filePath: string): CliError {
  return new CliError("CONFIG_CONFLICT", "企业 MCP 连接状态无效", {
    exitCode: exitCodes.configConflict,
    cause,
    hint: `请检查或恢复 ${filePath}。`,
  });
}

function receiptFor(
  state: EnterpriseMcpConnectionState,
): EnterpriseMcpMutationReceipt<EnterpriseMcpConnectionState> {
  return { previous: structuredClone(state) };
}

function toConnection(
  connection: z.infer<typeof enterpriseMcpConnectionSchema>,
): EnterpriseMcpConnection {
  return {
    id: connection.id,
    serverKey: connection.serverKey,
    preferredId: connection.preferredId,
    transport: connection.transport,
    url: connection.url,
    headerNames: connection.headerNames,
    credentialStore: connection.credentialStore,
    credentialRef: connection.credentialRef,
    toolSnapshot: connection.toolSnapshot,
    createdAt: connection.createdAt,
    updatedAt: connection.updatedAt,
    ...(connection.lastVerifiedAt === undefined
      ? {}
      : { lastVerifiedAt: connection.lastVerifiedAt }),
  };
}

export class EnterpriseMcpConnectionStore {
  constructor(readonly filePath: string) {}

  async #withLock<T>(operation: () => Promise<T>): Promise<T> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    let release: () => Promise<void>;
    try {
      release = await lock(this.filePath, { realpath: false, retries: 0 });
    } catch (cause) {
      throw new CliError("CONFIG_CONFLICT", "企业 MCP 连接状态正被其他命令使用", {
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

  async withPersistenceLock<T>(operation: () => Promise<T>): Promise<T> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const operationPath = `${this.filePath}.operation`;
    let release: () => Promise<void>;
    try {
      release = await lock(operationPath, {
        realpath: false,
        retries: { retries: 100, factor: 1, minTimeout: 10, maxTimeout: 10 },
      });
    } catch (cause) {
      throw new CliError("CONFIG_CONFLICT", "企业 MCP 持久化操作正忙", {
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

  async load(): Promise<EnterpriseMcpConnectionState> {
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
      return enterpriseMcpConnectionStateSchema.parse(parse(raw));
    } catch (cause) {
      throw invalidState(cause, this.filePath);
    }
  }

  async #saveUnlocked(state: EnterpriseMcpConnectionState): Promise<void> {
    let validated: EnterpriseMcpConnectionState;
    try {
      validated = enterpriseMcpConnectionStateSchema.parse(state);
    } catch (cause) {
      throw invalidState(cause, this.filePath);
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
        await handle.chmod(0o600);
        await handle.writeFile(stringify(validated), "utf8");
      } finally {
        await handle.close();
      }
      await rename(temporaryPath, this.filePath);
    } catch (error) {
      if (temporaryCreated) {
        await unlink(temporaryPath).catch(() => undefined);
      }
      throw error;
    }
  }

  async list(): Promise<EnterpriseMcpConnection[]> {
    return Object.values((await this.load()).connections)
      .sort((left, right) => left.id.localeCompare(right.id))
      .map(toConnection);
  }

  async get(id: string): Promise<EnterpriseMcpConnection | null> {
    const connection = (await this.load()).connections[id];
    return connection ? toConnection(connection) : null;
  }

  async active(): Promise<EnterpriseMcpConnection | null> {
    const state = await this.load();
    const connection = state.activeId ? state.connections[state.activeId] : undefined;
    return connection ? toConnection(connection) : null;
  }

  async upsert(
    connection: EnterpriseMcpConnection,
  ): Promise<EnterpriseMcpMutationReceipt<EnterpriseMcpConnectionState>> {
    let validated: z.infer<typeof enterpriseMcpConnectionSchema>;
    try {
      validated = enterpriseMcpConnectionSchema.parse(connection);
    } catch (cause) {
      throw invalidState(cause, this.filePath);
    }
    return this.#withLock(async () => {
      const state = await this.load();
      const receipt = receiptFor(state);
      state.connections[validated.id] = validated;
      state.activeId ??= validated.id;
      await this.#saveUnlocked(state);
      return receipt;
    });
  }

  async restore(
    receipt: EnterpriseMcpMutationReceipt<EnterpriseMcpConnectionState>,
  ): Promise<EnterpriseMcpMutationReceipt<EnterpriseMcpConnectionState>> {
    return this.#withLock(async () => {
      const currentState = await this.load();
      const restoreReceipt = receiptFor(currentState);
      await this.#saveUnlocked(receipt.previous);
      return restoreReceipt;
    });
  }

  async use(
    id: string,
  ): Promise<EnterpriseMcpMutationReceipt<EnterpriseMcpConnectionState>> {
    return this.#withLock(async () => {
      const state = await this.load();
      if (!state.connections[id]) {
        throw new CliError("RESOURCE_NOT_FOUND", `找不到企业 MCP 连接：${id}`, {
          exitCode: exitCodes.resourceNotFound,
        });
      }
      const receipt = receiptFor(state);
      state.activeId = id;
      await this.#saveUnlocked(state);
      return receipt;
    });
  }

  async remove(
    id: string,
  ): Promise<EnterpriseMcpMutationReceipt<EnterpriseMcpConnectionState>> {
    return this.#withLock(async () => {
      const state = await this.load();
      if (!state.connections[id]) {
        throw new CliError("RESOURCE_NOT_FOUND", `找不到企业 MCP 连接：${id}`, {
          exitCode: exitCodes.resourceNotFound,
        });
      }
      const receipt = receiptFor(state);
      delete state.connections[id];
      if (state.activeId === id) {
        state.activeId = Object.keys(state.connections).sort()[0];
        if (!state.activeId) {
          delete state.activeId;
        }
      }
      await this.#saveUnlocked(state);
      return receipt;
    });
  }
}
