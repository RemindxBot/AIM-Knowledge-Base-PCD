import { createHash } from "node:crypto";

import { CliError, exitCodes } from "../../../../shared/cli/errors.js";
import type { HttpMcpConnectionSpec } from "../../../../shared/mcp/connection.js";
import type { ParsedEnterpriseServer, ParseEnterpriseMcpOptions } from "./model.js";

interface RawServer {
  transport?: unknown;
  type?: unknown;
  url?: unknown;
  headers?: unknown;
}

export interface EnterpriseMcpServerCandidate {
  serverKey: string;
  raw: unknown;
}

function invalidImport(message: string, cause?: unknown): CliError {
  return new CliError("INVALID_ARGUMENT", message, {
    exitCode: exitCodes.invalidArgument,
    ...(cause ? { cause } : {}),
  });
}

function parseDocument(input: string): Record<string, RawServer> {
  let decoded: unknown;
  try {
    decoded = JSON.parse(input);
  } catch (cause) {
    throw invalidImport("MCP 连接信息必须是有效的 JSON", cause);
  }
  if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
    throw invalidImport("MCP 连接信息必须是 JSON 对象");
  }

  const root = decoded as Record<string, unknown>;
  if (Object.keys(root).length !== 1 || !("mcpServers" in root)) {
    throw invalidImport("MCP 连接信息的根字段必须且只能使用 mcpServers");
  }
  const servers = root.mcpServers;
  if (!servers || typeof servers !== "object" || Array.isArray(servers)) {
    throw invalidImport("MCP 连接信息必须包含服务器配置");
  }
  const parsedServers = servers as Record<string, RawServer>;
  if (!Object.keys(parsedServers).length) {
    throw invalidImport("MCP 连接信息中没有服务器");
  }
  return parsedServers;
}

function hasForbiddenRawUrlDelimiter(value: string): boolean {
  const schemeEnd = value.indexOf("://");
  const authorityAndPath = schemeEnd < 0 ? "" : value.slice(schemeEnd + 3);
  const authorityEnd = authorityAndPath.search(/[/?#]/u);
  const authority =
    authorityEnd < 0 ? authorityAndPath : authorityAndPath.slice(0, authorityEnd);
  return authority.includes("@") || value.includes("#");
}

function parseUrl(value: unknown, options: ParseEnterpriseMcpOptions): string {
  if (typeof value !== "string") {
    throw invalidImport("MCP 服务器 URL 必须是完整的 HTTP 或 HTTPS 地址");
  }
  if (hasForbiddenRawUrlDelimiter(value)) {
    throw invalidImport("MCP 服务器 URL 必须是完整的 HTTP 或 HTTPS 地址");
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch (cause) {
    throw invalidImport("MCP 服务器 URL 必须是完整的 HTTP 或 HTTPS 地址", cause);
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password
  ) {
    throw invalidImport("MCP 服务器 URL 必须是完整的 HTTP 或 HTTPS 地址");
  }

  const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
  if (
    url.protocol === "http:" &&
    !options.allowInsecureHttp &&
    !localHosts.has(url.hostname)
  ) {
    throw invalidImport("远程 MCP 服务器 URL 必须使用 HTTPS");
  }
  return url.toString();
}

export function parseEnterpriseMcpHeaders(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw invalidImport("MCP 服务器配置必须包含 Authorization 请求头");
  }

  const entries = Object.entries(value as Record<string, unknown>);
  let authorizationCount = 0;
  for (const [name, headerValue] of entries) {
    if (typeof headerValue !== "string") {
      throw invalidImport("MCP 服务器请求头的值必须是字符串");
    }
    try {
      new Headers({ [name]: headerValue });
    } catch {
      throw invalidImport("MCP 服务器请求头无效");
    }
    if (name.toLowerCase() === "authorization") {
      authorizationCount += 1;
      if (!headerValue.trim().startsWith("Bearer ")) {
        throw invalidImport("MCP Authorization 请求头必须使用 Bearer Token");
      }
    }
  }
  if (authorizationCount !== 1) {
    throw invalidImport("MCP 服务器配置必须包含且只能包含一个 Authorization 请求头");
  }
  return Object.fromEntries(entries) as Record<string, string>;
}

function parseServer(
  serverKey: string,
  raw: unknown,
  options: ParseEnterpriseMcpOptions,
): ParsedEnterpriseServer {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw invalidImport("MCP 服务器配置必须是对象");
  }
  const server = raw as RawServer;
  if (server.type !== undefined && server.type !== "http") {
    throw invalidImport("MCP 服务器 type 必须是 http");
  }
  if (
    server.transport !== undefined &&
    server.transport !== "streamable_http" &&
    server.transport !== "streamable-http"
  ) {
    throw invalidImport("MCP 服务器 transport 必须是 streamable_http");
  }

  const connection: HttpMcpConnectionSpec = {
    transport: "streamable-http",
    url: parseUrl(server.url, options),
    headers: parseEnterpriseMcpHeaders(server.headers),
  };
  return { serverKey, preferredId: serverKey, connection };
}

export function parseEnterpriseMcpDocument(
  raw: string,
  options: ParseEnterpriseMcpOptions,
): ParsedEnterpriseServer[] {
  return parseEnterpriseMcpCandidates(raw).map((candidate) =>
    validateEnterpriseMcpServer(candidate, options),
  );
}

export function parseEnterpriseMcpCandidates(
  raw: string,
): EnterpriseMcpServerCandidate[] {
  return Object.entries(parseDocument(raw)).map(([serverKey, server]) => ({
    serverKey,
    raw: server,
  }));
}

export function validateEnterpriseMcpServer(
  candidate: EnterpriseMcpServerCandidate,
  options: ParseEnterpriseMcpOptions,
): ParsedEnterpriseServer {
  return parseServer(candidate.serverKey, candidate.raw, options);
}

function selectByServerKey<T extends { serverKey: string }>(
  servers: readonly T[],
  requested: readonly string[] = [],
): T[] {
  if (!requested.length) return [...servers];

  const serversByKey = new Map(servers.map((server) => [server.serverKey, server]));
  return requested.map((serverKey) => {
    const server = serversByKey.get(serverKey);
    if (!server) {
      throw invalidImport(`找不到 MCP 服务器：${serverKey}`);
    }
    return server;
  });
}

export function selectEnterpriseMcpCandidates(
  servers: readonly EnterpriseMcpServerCandidate[],
  requested: readonly string[] = [],
): EnterpriseMcpServerCandidate[] {
  return selectByServerKey(servers, requested);
}

export function selectEnterpriseServers(
  servers: readonly ParsedEnterpriseServer[],
  requested: readonly string[] = [],
): ParsedEnterpriseServer[] {
  return selectByServerKey(servers, requested);
}

export function connectionIdForCollision(serverKey: string, url: string): string {
  return `${serverKey}-${createHash("sha256").update(new URL(url).toString()).digest("hex").slice(0, 8)}`;
}
