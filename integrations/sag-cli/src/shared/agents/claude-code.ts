import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { z } from "zod";

import { CliError, exitCodes } from "../cli/errors.js";
import type { McpConnectionSpec } from "../mcp/connection.js";
import type { ProcessResult, ProcessRunner } from "../process/runner.js";
import {
  fingerprintConnection,
  type AgentAdapter,
  type AgentConnection,
  type AgentInstallation,
  type AgentScope,
} from "./adapter.js";

const claudeConfigSchema = z.object({
  mcpServers: z.record(z.string(), z.unknown()).optional(),
});

const claudeEntrySchema = z.union([
  z.object({
    type: z.literal("stdio").optional(),
    command: z.string().min(1),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
  }),
  z.object({
    type: z.literal("http"),
    url: z.string().url(),
    headers: z.record(z.string(), z.string()),
  }),
]);

export interface ClaudeCodeAdapterOptions {
  configPath?: string;
  readConfig?(): Promise<string>;
}

function invalidSpec(): CliError {
  return new CliError(
    "INVALID_ARGUMENT",
    "The Claude Code adapter supports user-scoped stdio and HTTP MCP connections only",
    {
      exitCode: exitCodes.invalidArgument,
    },
  );
}

function hostFailure(message: string): CliError {
  return new CliError("HOST_CONFIG_FAILED", message, {
    exitCode: exitCodes.hostConfigFailed,
    hint: "Run `claude mcp list` to inspect the current Claude Code MCP configuration.",
  });
}

function conflict(): CliError {
  return new CliError(
    "CONFIG_CONFLICT",
    "The Claude Code MCP entry is already owned by a different configuration",
    {
      exitCode: exitCodes.configConflict,
      hint: "Choose another MCP server name or remove the existing user-owned entry.",
    },
  );
}

function sameSpec(left: McpConnectionSpec, right: McpConnectionSpec): boolean {
  return fingerprintConnection(left) === fingerprintConnection(right);
}

export class ClaudeCodeAdapter implements AgentAdapter {
  readonly id = "claude-code" as const;
  readonly capabilities = {
    transports: ["stdio", "streamable-http"],
    scopes: ["user"],
    structuredRead: true,
    projectApproval: false,
  } as const;
  private readonly readConfig: () => Promise<string>;

  constructor(
    private readonly runner: ProcessRunner,
    options: ClaudeCodeAdapterOptions = {},
  ) {
    const configPath = options.configPath ?? path.join(os.homedir(), ".claude.json");
    this.readConfig =
      options.readConfig ??
      (() =>
        readFile(configPath, "utf8").catch((error) => {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return "{}";
          throw error;
        }));
  }

  async detect(): Promise<AgentInstallation> {
    try {
      const result = await this.runner.run({
        command: "claude",
        args: ["--version"],
        timeoutMs: 5_000,
      });
      if (result.exitCode !== 0) {
        throw new Error("Claude Code returned an error");
      }
      return { id: this.id, version: result.stdout.trim() };
    } catch (cause) {
      throw new CliError("HOST_NOT_FOUND", "Claude Code CLI was not found", {
        exitCode: exitCodes.hostNotFound,
        cause,
        hint: "Install Claude Code and ensure `claude` is available on PATH.",
      });
    }
  }

  async read(name: string, scope: AgentScope): Promise<AgentConnection | null> {
    try {
      const config = claudeConfigSchema.parse(JSON.parse(await this.readConfig()));
      const rawEntry = config.mcpServers?.[name];
      if (!rawEntry) return null;
      const entry = claudeEntrySchema.parse(rawEntry);
      const spec: McpConnectionSpec =
        entry.type === "http"
          ? {
              transport: "streamable-http",
              url: entry.url,
              headers: entry.headers,
            }
          : {
              transport: "stdio",
              command: entry.command,
              args: entry.args ?? [],
              env: entry.env ?? {},
            };
      return {
        agent: this.id,
        name,
        scope,
        spec,
        fingerprint: fingerprintConnection(spec),
      };
    } catch {
      throw hostFailure("Claude Code user MCP configuration is invalid");
    }
  }

  async add(name: string, scope: AgentScope, spec: McpConnectionSpec): Promise<void> {
    if (scope !== "user") {
      throw invalidSpec();
    }
    if (spec.transport === "stdio" && Object.keys(spec.env).length) {
      throw invalidSpec();
    }
    const existing = await this.read(name, scope);
    if (existing) {
      if (sameSpec(existing.spec, spec)) return;
      throw conflict();
    }
    const args =
      spec.transport === "streamable-http"
        ? [
            "mcp",
            "add",
            "--transport",
            "http",
            "--scope",
            "user",
            name,
            spec.url,
            ...Object.entries(spec.headers).flatMap(([key, value]) => [
              "--header",
              `${key}: ${value}`,
            ]),
          ]
        : ["mcp", "add", "--scope", scope, name, "--", spec.command, ...spec.args];
    let result: ProcessResult | undefined;
    try {
      result = await this.runner.run({ command: "claude", args, timeoutMs: 15_000 });
    } catch {
      // A failed invocation does not prove that Claude Code created an entry.
    }
    if (result?.exitCode === 0) return;
    const afterFailure = await this.read(name, scope);
    if (afterFailure && sameSpec(afterFailure.spec, spec)) {
      let rollback: ProcessResult | undefined;
      try {
        rollback = await this.runner.run({
          command: "claude",
          args: ["mcp", "remove", "--scope", "user", name],
          timeoutMs: 15_000,
        });
      } catch {
        // Report an incomplete rollback without carrying a potentially sensitive cause.
      }
      if (!rollback || rollback.exitCode !== 0) {
        throw hostFailure("Claude Code add failed and rollback did not complete");
      }
    }
    throw hostFailure("Claude Code failed to add the MCP server");
  }

  async remove(name: string, scope: AgentScope): Promise<void> {
    if (scope !== "user") throw invalidSpec();
    if (!(await this.read(name, scope))) return;
    let result: ProcessResult;
    try {
      result = await this.runner.run({
        command: "claude",
        args: ["mcp", "remove", "--scope", scope, name],
        timeoutMs: 15_000,
      });
    } catch {
      throw hostFailure("Claude Code failed to remove the MCP server");
    }
    if (
      result.exitCode !== 0 &&
      !/not found|does not exist|no mcp server/iu.test(result.stderr)
    ) {
      throw hostFailure("Claude Code failed to remove the MCP server");
    }
  }
}
