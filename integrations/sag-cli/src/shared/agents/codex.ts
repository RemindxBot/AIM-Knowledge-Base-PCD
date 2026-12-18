import {
  chmod,
  mkdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { z } from "zod";

import { CliError, exitCodes } from "../cli/errors.js";
import type { McpConnectionSpec } from "../mcp/connection.js";
import type { ProcessResult, ProcessRunner } from "../process/runner.js";
import {
  fingerprintValue,
  type AgentAdapter,
  type AgentConnection,
  type AgentInstallation,
  type AgentScope,
} from "./adapter.js";

const codexEntrySchema = z
  .object({
    name: z.string().optional(),
    enabled: z.boolean(),
    disabled_reason: z.unknown().optional(),
    transport: z.union([
      z
        .object({
          type: z.literal("stdio"),
          command: z.string().min(1),
          args: z.array(z.string()).optional(),
          env: z.record(z.string(), z.string()).nullish(),
        })
        .passthrough(),
      z
        .object({
          type: z.enum(["http", "streamable-http", "streamable_http"]),
          url: z.string().url(),
        })
        .passthrough(),
    ]),
    startup_timeout_sec: z.number().nullish(),
    tool_timeout_sec: z.number().nullish(),
    auth_status: z.unknown().optional(),
  })
  .passthrough();

const CODEX_STATUS_FIELDS = new Set(["name", "disabled_reason", "auth_status"]);

export interface CodexAdapterOptions {
  configPath?: string;
}

function invalidSpec(): CliError {
  return new CliError(
    "INVALID_ARGUMENT",
    "The Codex adapter supports user-scoped stdio and HTTP MCP connections only",
    {
      exitCode: exitCodes.invalidArgument,
    },
  );
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

function headerTable(name: string): string {
  return `[mcp_servers.${tomlString(name)}.http_headers]`;
}

function skipTomlWhitespace(input: string, index: number): number {
  let cursor = index;
  while (input[cursor] === " " || input[cursor] === "\t") cursor += 1;
  return cursor;
}

function parseTomlBasicKey(
  input: string,
  start: number,
): { value: string; next: number } | null {
  let cursor = start + 1;
  let value = "";
  while (cursor < input.length) {
    const current = input[cursor];
    if (current === '"') return { value, next: cursor + 1 };
    if (current !== "\\") {
      if (current === undefined) return null;
      value += current;
      cursor += 1;
      continue;
    }
    const escaped = input[cursor + 1];
    const simple =
      escaped &&
      { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", '"': '"', "\\": "\\" }[escaped];
    if (simple !== undefined) {
      value += simple;
      cursor += 2;
      continue;
    }
    const digits = escaped === "u" ? 4 : escaped === "U" ? 8 : 0;
    const encoded = input.slice(cursor + 2, cursor + 2 + digits);
    if (!digits || !/^[0-9A-Fa-f]+$/u.test(encoded)) return null;
    const codePoint = Number.parseInt(encoded, 16);
    if (codePoint > 0x10ffff) return null;
    value += String.fromCodePoint(codePoint);
    cursor += 2 + digits;
  }
  return null;
}

function parseTomlLiteralKey(
  input: string,
  start: number,
): { value: string; next: number } | null {
  const end = input.indexOf("'", start + 1);
  return end === -1 ? null : { value: input.slice(start + 1, end), next: end + 1 };
}

function parseTomlString(
  input: string,
  start: number,
): { value: string; next: number } | null {
  if (input[start] === '"') return parseTomlBasicKey(input, start);
  if (input[start] === "'") return parseTomlLiteralKey(input, start);
  return null;
}

function parseTomlHeaderAssignment(
  line: string,
): { key: string; value: string } | null {
  let cursor = skipTomlWhitespace(line, 0);
  const key = parseTomlString(line, cursor);
  const bareKey = /^[A-Za-z0-9_-]+/u.exec(line.slice(cursor));
  const parsedKey =
    key ?? (bareKey ? { value: bareKey[0], next: cursor + bareKey[0].length } : null);
  if (!parsedKey) return null;
  cursor = skipTomlWhitespace(line, parsedKey.next);
  if (line[cursor] !== "=") return null;
  cursor = skipTomlWhitespace(line, cursor + 1);
  const value = parseTomlString(line, cursor);
  if (!value) return null;
  cursor = skipTomlWhitespace(line, value.next);
  if (cursor !== line.length && line[cursor] !== "#") return null;
  return { key: parsedKey.value, value: value.value };
}

function parseTomlTablePath(line: string): string[] | null {
  let cursor = skipTomlWhitespace(line, 0);
  if (line[cursor] !== "[") return null;
  cursor = skipTomlWhitespace(line, cursor + 1);
  const segments: string[] = [];
  while (cursor < line.length) {
    const current = line[cursor];
    const quoted = parseTomlString(line, cursor);
    const bareKey = /^[A-Za-z0-9_-]+/u.exec(line.slice(cursor));
    const parsed =
      quoted ??
      (current === '"' || current === "'" || !bareKey
        ? null
        : { value: bareKey[0], next: cursor + bareKey[0].length });
    if (!parsed) return null;
    segments.push(parsed.value);
    cursor = skipTomlWhitespace(line, parsed.next);
    if (line[cursor] === "]") {
      cursor = skipTomlWhitespace(line, cursor + 1);
      return cursor === line.length || line[cursor] === "#" ? segments : null;
    }
    if (line[cursor] !== ".") return null;
    cursor = skipTomlWhitespace(line, cursor + 1);
  }
  return null;
}

function findHeaderTables(config: string, name: string): number[] {
  const target = ["mcp_servers", name, "http_headers"];
  return config.split(/\r?\n/u).flatMap((line, index) => {
    const path = parseTomlTablePath(line);
    return path &&
      path.length === target.length &&
      path.every((part, partIndex) => part === target[partIndex])
      ? [index]
      : [];
  });
}

function readHttpHeaders(config: string, name: string): Record<string, string> {
  const tables = findHeaderTables(config, name);
  if (tables.length > 1) {
    throw new Error("The targeted Codex HTTP header table is ambiguous");
  }
  const tableIndex = tables[0];
  if (tableIndex === undefined) return {};

  const lines = config.split(/\r?\n/u);
  const headers: Record<string, string> = {};
  const seenHeaderNames = new Set<string>();
  for (let index = tableIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined) break;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (trimmed.startsWith("[")) break;
    const assignment = parseTomlHeaderAssignment(trimmed);
    if (!assignment) {
      throw new Error("The targeted Codex HTTP header table is invalid");
    }
    const normalizedKey = assignment.key.toLowerCase();
    if (seenHeaderNames.has(normalizedKey)) {
      throw new Error("The targeted Codex HTTP header table has duplicate headers");
    }
    seenHeaderNames.add(normalizedKey);
    headers[assignment.key] = assignment.value;
  }
  return headers;
}

function sameHeaders(
  left: Record<string, string>,
  right: Record<string, string>,
): boolean {
  const leftEntries = Object.entries(left).sort(([leftKey], [rightKey]) =>
    leftKey.localeCompare(rightKey),
  );
  const rightEntries = Object.entries(right).sort(([leftKey], [rightKey]) =>
    leftKey.localeCompare(rightKey),
  );
  return JSON.stringify(leftEntries) === JSON.stringify(rightEntries);
}

function appendHeaderTable(
  config: string,
  name: string,
  headers: Record<string, string>,
): string {
  const tables = findHeaderTables(config, name);
  if (tables.length > 1) {
    throw new Error("The targeted Codex HTTP header table is ambiguous");
  }
  if (tables.length === 1) {
    if (!sameHeaders(readHttpHeaders(config, name), headers)) {
      throw new Error(
        "The targeted Codex HTTP header table already has different values",
      );
    }
    return config;
  }
  const entries = Object.entries(headers)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${tomlString(key)} = ${tomlString(value)}`);
  return `${config}${config.endsWith("\n") ? "\n" : "\n\n"}${headerTable(name)}\n${entries.join("\n")}\n`;
}

function removeHeaderTable(config: string, name: string): string {
  const tables = findHeaderTables(config, name);
  if (tables.length > 1) {
    throw new Error("The targeted Codex HTTP header table is ambiguous");
  }
  const tableIndex = tables[0];
  if (tableIndex === undefined) return config;

  const lines = config.split(/\r?\n/u);
  let end = tableIndex + 1;
  while (end < lines.length && !lines[end]?.trimStart().startsWith("[")) end += 1;
  lines.splice(tableIndex, end - tableIndex);
  return lines.join("\n");
}

async function atomicWrite(filePath: string, contents: string): Promise<void> {
  const directory = path.dirname(filePath);
  let mode = 0o600;
  try {
    mode = (await stat(filePath)).mode & 0o600;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause;
  }
  await mkdir(directory, { recursive: true });
  const temporaryPath = path.join(
    directory,
    `.${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`,
  );
  try {
    await writeFile(temporaryPath, contents, { encoding: "utf8", mode: 0o600 });
    await rename(temporaryPath, filePath);
    await chmod(filePath, mode);
  } catch (cause) {
    await unlink(temporaryPath).catch(() => undefined);
    throw cause;
  }
}

function hostFailure(message: string): CliError {
  return new CliError("HOST_CONFIG_FAILED", message, {
    exitCode: exitCodes.hostConfigFailed,
    hint: "Run `codex mcp list` to inspect the current Codex MCP configuration.",
  });
}

function conflict(): CliError {
  return new CliError(
    "CONFIG_CONFLICT",
    "The Codex MCP entry is already owned by a different configuration",
    {
      exitCode: exitCodes.configConflict,
      hint: "Choose another MCP server name or remove the existing user-owned entry.",
    },
  );
}

function sameSpec(left: McpConnectionSpec, right: McpConnectionSpec): boolean {
  return fingerprintValue(left) === fingerprintValue(right);
}

function matchesCreatedHttpEntry(
  connection: AgentConnection | null,
  spec: McpConnectionSpec,
): boolean {
  return (
    connection?.spec.transport === "streamable-http" &&
    spec.transport === "streamable-http" &&
    connection.spec.url === spec.url
  );
}

function ensureSuccess(result: ProcessResult, action: string): void {
  if (result.exitCode !== 0) {
    throw hostFailure(`Codex failed to ${action}`);
  }
}

export class CodexAdapter implements AgentAdapter {
  readonly id = "codex" as const;
  readonly capabilities = {
    transports: ["stdio", "streamable-http"],
    scopes: ["user"],
    structuredRead: true,
    projectApproval: false,
  } as const;

  private readonly configPath: string;

  constructor(
    private readonly runner: ProcessRunner,
    options: CodexAdapterOptions = {},
  ) {
    this.configPath =
      options.configPath ?? path.join(os.homedir(), ".codex", "config.toml");
  }

  async #readConfig(): Promise<string> {
    try {
      return await readFile(this.configPath, "utf8");
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw cause;
    }
  }

  async #rollbackAddedHttpEntry(name: string): Promise<void> {
    try {
      const result = await this.runner.run({
        command: "codex",
        args: ["mcp", "remove", name],
        timeoutMs: 15_000,
      });
      if (result.exitCode !== 0) {
        throw hostFailure("Codex rollback did not complete");
      }
    } catch {
      throw hostFailure("Codex rollback did not complete");
    }
  }

  async detect(): Promise<AgentInstallation> {
    try {
      const result = await this.runner.run({
        command: "codex",
        args: ["--version"],
        timeoutMs: 5_000,
      });
      if (result.exitCode !== 0) throw new Error("Codex returned an error");
      return { id: this.id, version: result.stdout.trim() };
    } catch (cause) {
      throw new CliError("HOST_NOT_FOUND", "Codex CLI was not found", {
        exitCode: exitCodes.hostNotFound,
        cause,
        hint: "Install Codex CLI and ensure `codex` is available on PATH.",
      });
    }
  }

  async read(name: string, scope: AgentScope): Promise<AgentConnection | null> {
    let result: ProcessResult;
    try {
      result = await this.runner.run({
        command: "codex",
        args: ["mcp", "get", name, "--json"],
        timeoutMs: 15_000,
      });
    } catch {
      throw hostFailure("Codex failed to read the MCP configuration");
    }
    if (result.exitCode !== 0) {
      if (/not found|does not exist|no mcp server/iu.test(result.stderr)) {
        return null;
      }
      throw hostFailure("Codex failed to read the MCP configuration");
    }
    try {
      const entry = codexEntrySchema.parse(JSON.parse(result.stdout));
      const spec: McpConnectionSpec =
        entry.transport.type === "stdio"
          ? {
              transport: "stdio",
              command: entry.transport.command,
              args: entry.transport.args ?? [],
              env: entry.transport.env ?? {},
            }
          : {
              transport: "streamable-http",
              url: entry.transport.url,
              headers: readHttpHeaders(await this.#readConfig(), name),
            };
      const configuration = Object.fromEntries(
        Object.entries(entry).filter(([key]) => !CODEX_STATUS_FIELDS.has(key)),
      );
      return {
        agent: this.id,
        name,
        scope,
        spec,
        fingerprint: fingerprintValue(
          spec.transport === "streamable-http"
            ? { ...configuration, http_headers: spec.headers }
            : configuration,
        ),
      };
    } catch {
      throw hostFailure("Codex returned an invalid MCP configuration");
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
    if (spec.transport === "stdio") {
      try {
        ensureSuccess(
          await this.runner.run({
            command: "codex",
            args: ["mcp", "add", name, "--", spec.command, ...spec.args],
            timeoutMs: 15_000,
          }),
          "add the MCP server",
        );
      } catch {
        throw hostFailure("Codex failed to add the MCP server");
      }
      return;
    }

    let result: ProcessResult | undefined;
    try {
      result = await this.runner.run({
        command: "codex",
        args: ["mcp", "add", name, "--url", spec.url],
        timeoutMs: 15_000,
      });
    } catch {
      // A failed invocation does not prove that Codex created an entry.
    }
    if (!result || result.exitCode !== 0) {
      const afterFailure = await this.read(name, scope);
      if (matchesCreatedHttpEntry(afterFailure, spec)) {
        try {
          await this.#rollbackAddedHttpEntry(name);
        } catch {
          throw hostFailure("Codex add failed and rollback did not complete");
        }
      }
      throw hostFailure("Codex failed to add the MCP server");
    }
    try {
      await atomicWrite(
        this.configPath,
        appendHeaderTable(await this.#readConfig(), name, spec.headers),
      );
    } catch {
      try {
        await this.#rollbackAddedHttpEntry(name);
      } catch {
        throw hostFailure(
          "Codex HTTP header persistence failed and rollback did not complete",
        );
      }
      throw hostFailure(
        "Codex HTTP header persistence failed; changes were rolled back",
      );
    }
  }

  async remove(name: string, scope: AgentScope): Promise<void> {
    if (scope !== "user") {
      throw invalidSpec();
    }
    if (!(await this.read(name, scope))) return;
    let result: ProcessResult;
    try {
      result = await this.runner.run({
        command: "codex",
        args: ["mcp", "remove", name],
        timeoutMs: 15_000,
      });
    } catch {
      throw hostFailure("Codex failed to remove the MCP server");
    }
    if (
      result.exitCode !== 0 &&
      !/not found|does not exist|no mcp server/iu.test(result.stderr)
    ) {
      throw hostFailure("Codex failed to remove the MCP server");
    }
    try {
      const config = await this.#readConfig();
      const next = removeHeaderTable(config, name);
      if (next !== config) await atomicWrite(this.configPath, next);
    } catch {
      throw hostFailure("Codex MCP removal left an unresolved HTTP header table");
    }
  }
}
