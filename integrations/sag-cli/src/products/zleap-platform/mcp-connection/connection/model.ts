import type { HttpMcpConnectionSpec } from "../../../../shared/mcp/connection.js";

export interface ParsedEnterpriseServer {
  serverKey: string;
  preferredId: string;
  connection: HttpMcpConnectionSpec;
}

export interface ParseEnterpriseMcpOptions {
  allowInsecureHttp: boolean;
}

export interface McpToolAnnotations {
  title?: string | undefined;
  readOnlyHint?: boolean | undefined;
  destructiveHint?: boolean | undefined;
  idempotentHint?: boolean | undefined;
  openWorldHint?: boolean | undefined;
}

export interface McpToolSummary {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: McpToolAnnotations;
}

export function toMcpToolSummary(input: {
  name: string;
  description?: string | undefined;
  inputSchema: unknown;
  annotations?: McpToolAnnotations | undefined;
}): McpToolSummary {
  const annotations = {
    ...(input.annotations?.title === undefined
      ? {}
      : { title: input.annotations.title }),
    ...(input.annotations?.readOnlyHint === undefined
      ? {}
      : { readOnlyHint: input.annotations.readOnlyHint }),
    ...(input.annotations?.destructiveHint === undefined
      ? {}
      : { destructiveHint: input.annotations.destructiveHint }),
    ...(input.annotations?.idempotentHint === undefined
      ? {}
      : { idempotentHint: input.annotations.idempotentHint }),
    ...(input.annotations?.openWorldHint === undefined
      ? {}
      : { openWorldHint: input.annotations.openWorldHint }),
  };
  return {
    name: input.name,
    ...(input.description === undefined ? {} : { description: input.description }),
    inputSchema: input.inputSchema as Record<string, unknown>,
    ...(Object.keys(annotations).length ? { annotations } : {}),
  };
}

export interface ToolRiskSummary {
  readOnly: number;
  write: number;
  destructive: number;
  unknown: number;
  hasWarning: boolean;
}

export interface EnterpriseMcpToolSnapshot {
  count: number;
  fingerprint: string;
  risk: ToolRiskSummary;
  observedAt: string;
}

export interface EnterpriseMcpConnection {
  id: string;
  serverKey: string;
  preferredId: string;
  transport: "streamable-http";
  url: string;
  headerNames: string[];
  credentialStore: "keychain" | "file";
  credentialRef: string;
  toolSnapshot: EnterpriseMcpToolSnapshot;
  createdAt: string;
  updatedAt: string;
  lastVerifiedAt?: string;
}

export interface StageResult {
  stage: "parse" | "verify" | "persist" | "agent" | "skill" | "reverify";
  target: string;
  ok: boolean;
  status: "created" | "updated" | "skipped" | "failed";
  code?: string;
  message: string;
}
