import { createHash } from "node:crypto";

import type { McpConnectionSpec } from "../mcp/connection.js";
import type { McpVerifyOptions } from "../mcp/protocol-client.js";

export type AgentId = "codex" | "claude-code" | "workbuddy";
export type AgentScope = "user";

export interface AgentCapabilities {
  transports: ReadonlyArray<McpConnectionSpec["transport"]>;
  scopes: ReadonlyArray<AgentScope>;
  structuredRead: boolean;
  projectApproval: boolean;
}

export interface AgentInstallation {
  id: AgentId;
  version: string;
}

export interface AgentConnection {
  agent: AgentId;
  name: string;
  scope: AgentScope;
  spec: McpConnectionSpec;
  fingerprint: string;
}

export interface AgentAdapter {
  readonly id: AgentId;
  readonly capabilities: AgentCapabilities;
  detect(): Promise<AgentInstallation>;
  read(name: string, scope: AgentScope): Promise<AgentConnection | null>;
  add(name: string, scope: AgentScope, spec: McpConnectionSpec): Promise<void>;
  remove(name: string, scope: AgentScope): Promise<void>;
}

export interface AgentMcpVerifier<TReport> {
  verify(spec: McpConnectionSpec, options: McpVerifyOptions): Promise<TReport>;
}

/**
 * Host detection is deliberately best-effort: a missing Agent is not an
 * installation failure for the other user-level Skill targets.
 */
export async function isAgentInstalled(adapter: AgentAdapter): Promise<boolean> {
  try {
    await adapter.detect();
    return true;
  } catch {
    return false;
  }
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, nested]) => [key, canonicalize(nested)]),
    );
  }
  return value;
}

export function fingerprintValue(value: unknown): string {
  const canonical = JSON.stringify(canonicalize(value));
  return `sha256:${createHash("sha256").update(canonical).digest("hex")}`;
}

export function fingerprintConnection(spec: McpConnectionSpec): string {
  return fingerprintValue(spec);
}

export function connectionKey(
  agent: AgentId,
  scope: AgentScope,
  serverName: string,
): string {
  return `${agent}:${scope}:${serverName}`;
}
