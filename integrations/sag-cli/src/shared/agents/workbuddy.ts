import { chmod, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";

import { lock } from "proper-lockfile";
import { z } from "zod";

import { CliError, exitCodes } from "../cli/errors.js";
import type { McpConnectionSpec } from "../mcp/connection.js";
import {
  fingerprintConnection,
  type AgentAdapter,
  type AgentConnection,
  type AgentInstallation,
  type AgentScope,
} from "./adapter.js";

const workBuddyConfigSchema = z
  .object({ mcpServers: z.record(z.string(), z.unknown()).optional() })
  .passthrough();

const workBuddyHttpEntrySchema = z.object({
  type: z.literal("http"),
  transport: z.literal("streamable_http"),
  url: z.string().url(),
  headers: z.record(z.string(), z.string()),
});

export interface WorkBuddyAdapterOptions {
  configDir?: string;
}

function invalidSpec(): CliError {
  return new CliError("INVALID_ARGUMENT", "WorkBuddy 仅支持用户级 HTTP MCP 连接", {
    exitCode: exitCodes.invalidArgument,
  });
}

function hostNotFound(cause?: unknown): CliError {
  return new CliError("HOST_NOT_FOUND", "找不到 WorkBuddy 用户配置", {
    exitCode: exitCodes.hostNotFound,
    ...(cause ? { cause } : {}),
    hint: "请先启动一次 WorkBuddy，以创建用户配置目录。",
  });
}

function hostFailure(message: string): CliError {
  return new CliError("HOST_CONFIG_FAILED", message, {
    exitCode: exitCodes.hostConfigFailed,
    hint: "请检查 WorkBuddy 用户 MCP 配置后重新执行命令。",
  });
}

function conflict(): CliError {
  return new CliError("CONFIG_CONFLICT", "同名 WorkBuddy MCP 已由其他配置管理", {
    exitCode: exitCodes.configConflict,
    hint: "请选择其他 MCP 名称，或先移除现有的用户配置。",
  });
}

function changedConfigConflict(): CliError {
  return new CliError(
    "CONFIG_CONFLICT",
    "WorkBuddy MCP 配置在本次操作期间已被其他程序修改",
    {
      exitCode: exitCodes.configConflict,
      hint: "请检查 WorkBuddy 的 mcp.json，并重新执行命令。",
    },
  );
}

export class WorkBuddyAdapter implements AgentAdapter {
  readonly id = "workbuddy" as const;
  readonly capabilities = {
    transports: ["streamable-http"],
    scopes: ["user"],
    structuredRead: true,
    projectApproval: false,
  } as const;
  private readonly configDir: string;
  private readonly configPath: string;

  constructor(options: WorkBuddyAdapterOptions = {}) {
    this.configDir = options.configDir ?? path.join(os.homedir(), ".workbuddy");
    this.configPath = path.join(this.configDir, "mcp.json");
  }

  async #ensureConfigDirectory(): Promise<void> {
    try {
      if (!(await stat(this.configDir)).isDirectory())
        throw new Error("not a directory");
    } catch (cause) {
      throw hostNotFound(cause);
    }
  }

  async #readConfig(): Promise<{
    config: Record<string, unknown>;
    raw: string;
  }> {
    await this.#ensureConfigDirectory();
    let raw: string;
    try {
      raw = await readFile(this.configPath, "utf8");
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") throw hostNotFound(cause);
      throw hostFailure("无法读取 WorkBuddy 用户 MCP 配置");
    }
    try {
      return { config: workBuddyConfigSchema.parse(JSON.parse(raw)), raw };
    } catch {
      throw hostFailure("WorkBuddy 用户 MCP 配置无效");
    }
  }

  async #writeConfig(
    config: Record<string, unknown>,
    originalRaw: string,
  ): Promise<void> {
    await this.#ensureConfigDirectory();
    const temporaryPath = path.join(
      this.configDir,
      `.${path.basename(this.configPath)}.${process.pid}.${randomUUID()}.tmp`,
    );
    let release: (() => Promise<void>) | undefined;
    try {
      release = await lock(this.configPath, {
        realpath: false,
        retries: { retries: 40, factor: 1, minTimeout: 10, maxTimeout: 25 },
      });
      if ((await readFile(this.configPath, "utf8")) !== originalRaw) {
        throw changedConfigConflict();
      }
      await writeFile(temporaryPath, `${JSON.stringify(config, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
      await rename(temporaryPath, this.configPath);
      await chmod(this.configPath, 0o600);
    } catch (cause) {
      await unlink(temporaryPath).catch(() => undefined);
      if (cause instanceof CliError) throw cause;
      throw hostFailure("无法写入 WorkBuddy 用户 MCP 配置");
    } finally {
      await release?.().catch(() => undefined);
    }
  }

  async detect(): Promise<AgentInstallation> {
    await this.#readConfig();
    return { id: this.id, version: "configured" };
  }

  async read(name: string, scope: AgentScope): Promise<AgentConnection | null> {
    if (scope !== "user") throw invalidSpec();
    const { config } = await this.#readConfig();
    const mcpServers = workBuddyConfigSchema.parse(config).mcpServers ?? {};
    const rawEntry = mcpServers[name];
    if (!rawEntry) return null;
    try {
      const entry = workBuddyHttpEntrySchema.parse(rawEntry);
      const spec: McpConnectionSpec = {
        transport: "streamable-http",
        url: entry.url,
        headers: entry.headers,
      };
      return {
        agent: this.id,
        name,
        scope,
        spec,
        fingerprint: fingerprintConnection(spec),
      };
    } catch {
      throw hostFailure("WorkBuddy MCP 配置项无效");
    }
  }

  async add(name: string, scope: AgentScope, spec: McpConnectionSpec): Promise<void> {
    if (scope !== "user" || spec.transport !== "streamable-http") throw invalidSpec();
    const { config, raw } = await this.#readConfig();
    const current = workBuddyConfigSchema.parse(config).mcpServers ?? {};
    const nextEntry = {
      type: "http" as const,
      transport: "streamable_http" as const,
      url: spec.url,
      headers: spec.headers,
    };
    if (name in current) {
      try {
        const existing = workBuddyHttpEntrySchema.parse(current[name]);
        const existingSpec: McpConnectionSpec = {
          transport: "streamable-http",
          url: existing.url,
          headers: existing.headers,
        };
        if (fingerprintConnection(existingSpec) === fingerprintConnection(spec)) return;
      } catch {
        // A non-HTTP or unrecognized same-name entry is user-owned too.
      }
      throw conflict();
    }
    await this.#writeConfig(
      {
        ...config,
        mcpServers: { ...current, [name]: nextEntry },
      },
      raw,
    );
  }

  async remove(name: string, scope: AgentScope): Promise<void> {
    if (scope !== "user") throw invalidSpec();
    const { config, raw } = await this.#readConfig();
    const current = workBuddyConfigSchema.parse(config).mcpServers ?? {};
    if (!(name in current)) return;
    const remaining = Object.fromEntries(
      Object.entries(current).filter(([serverName]) => serverName !== name),
    );
    await this.#writeConfig({ ...config, mcpServers: remaining }, raw);
  }
}
