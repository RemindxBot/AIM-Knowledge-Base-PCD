import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/client/stdio";

import type {
  HttpMcpConnectionSpec,
  McpConnectionSpec,
  StdioMcpConnectionSpec,
} from "./connection.js";

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_VERSION_NEGOTIATION_PROBE_TIMEOUT_MS = 1_000;
const MIN_SESSION_CLEANUP_TIMEOUT_MS = 50;
const MAX_SESSION_CLEANUP_TIMEOUT_MS = 250;

export interface McpVerifyOptions {
  timeoutMs?: number;
}

export interface McpToolAnnotations {
  title?: string | undefined;
  readOnlyHint?: boolean | undefined;
  destructiveHint?: boolean | undefined;
  idempotentHint?: boolean | undefined;
  openWorldHint?: boolean | undefined;
}

export interface McpTool {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: McpToolAnnotations;
}

export interface McpToolCatalog {
  transport: McpConnectionSpec["transport"];
  era: "modern" | "legacy";
  protocolVersion: string;
  server?: {
    name: string;
    version: string;
  };
  tools: McpTool[];
}

export type McpToolResult = Awaited<ReturnType<Client["callTool"]>>;

export interface McpProtocolClient {
  verify(spec: McpConnectionSpec, options?: McpVerifyOptions): Promise<McpToolCatalog>;
  callTool(
    spec: McpConnectionSpec,
    tool: string,
    arguments_: Record<string, unknown>,
  ): Promise<McpToolResult>;
}

export type McpProtocolFailureStage = "protocol" | "tools" | "call";

export class McpProtocolFailure extends Error {
  constructor(
    readonly stage: McpProtocolFailureStage,
    override readonly cause: unknown,
  ) {
    super(`MCP ${stage} operation failed`);
    this.name = "McpProtocolFailure";
  }
}

export class McpToolNotFoundError extends Error {
  constructor(readonly tool: string) {
    super(`MCP tool not found: ${tool}`);
    this.name = "McpToolNotFoundError";
  }
}

export interface NodeMcpProtocolClientOptions {
  timeoutMs?: number;
  beforeToolCall?(tool: McpTool): void | Promise<void>;
}

function sessionCleanupTimeoutMs(operationTimeoutMs: number): number {
  return Math.min(
    Math.max(operationTimeoutMs, MIN_SESSION_CLEANUP_TIMEOUT_MS),
    MAX_SESSION_CLEANUP_TIMEOUT_MS,
  );
}

function createHttpTransport(
  spec: HttpMcpConnectionSpec,
  operationTimeoutMs: number,
): StreamableHTTPClientTransport {
  const cleanupTimeoutMs = sessionCleanupTimeoutMs(operationTimeoutMs);
  return new StreamableHTTPClientTransport(new URL(spec.url), {
    fetch: async (input, init) => {
      const headers = new Headers(input instanceof Request ? input.headers : undefined);
      new Headers(init?.headers).forEach((value, name) => headers.set(name, value));
      for (const [name, value] of Object.entries(spec.headers)) {
        headers.set(name, value);
      }
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");
      return fetch(input, {
        ...init,
        headers,
        ...(method.toUpperCase() === "DELETE"
          ? { signal: AbortSignal.timeout(cleanupTimeoutMs) }
          : {}),
      });
    },
  });
}

function createStdioTransport(spec: StdioMcpConnectionSpec): StdioClientTransport {
  const transport = new StdioClientTransport({
    command: spec.command,
    args: spec.args,
    env: {
      ...getDefaultEnvironment(),
      ...spec.env,
    },
    stderr: "pipe",
  });
  transport.stderr?.on("data", () => undefined);
  return transport;
}

function toTool(input: {
  name: string;
  description?: string | undefined;
  inputSchema: unknown;
  annotations?: McpToolAnnotations | undefined;
}): McpTool {
  return {
    name: input.name,
    ...(input.description === undefined ? {} : { description: input.description }),
    inputSchema: input.inputSchema as Record<string, unknown>,
    ...(input.annotations === undefined ? {} : { annotations: input.annotations }),
  };
}

export class NodeMcpProtocolClient implements McpProtocolClient {
  private readonly timeoutMs: number;

  constructor(
    private readonly cliVersion: string,
    private readonly options: NodeMcpProtocolClientOptions = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  async verify(
    spec: McpConnectionSpec,
    options: McpVerifyOptions = {},
  ): Promise<McpToolCatalog> {
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    return this.withClient(spec, timeoutMs, async (client) => {
      const era = client.getProtocolEra();
      const protocolVersion = client.getNegotiatedProtocolVersion();
      if (!era || !protocolVersion) {
        throw new McpProtocolFailure(
          "protocol",
          new Error("MCP protocol negotiation returned no version"),
        );
      }
      let listed: Awaited<ReturnType<Client["listTools"]>>;
      try {
        listed = await client.listTools(undefined, {
          timeout: timeoutMs,
          cacheMode: "refresh",
        });
      } catch (cause) {
        throw new McpProtocolFailure("tools", cause);
      }
      const server = client.getServerVersion();
      return {
        transport: spec.transport,
        era,
        protocolVersion,
        ...(server ? { server } : {}),
        tools: listed.tools.map(toTool),
      };
    });
  }

  async callTool(
    spec: McpConnectionSpec,
    toolName: string,
    arguments_: Record<string, unknown>,
  ): Promise<McpToolResult> {
    return this.withClient(spec, this.timeoutMs, async (client) => {
      let listed: Awaited<ReturnType<Client["listTools"]>>;
      try {
        listed = await client.listTools(undefined, {
          timeout: this.timeoutMs,
          cacheMode: "refresh",
        });
      } catch (cause) {
        throw new McpProtocolFailure("tools", cause);
      }
      const rawTool = listed.tools.find((tool) => tool.name === toolName);
      if (!rawTool) {
        throw new McpToolNotFoundError(toolName);
      }
      await this.options.beforeToolCall?.(toTool(rawTool));
      try {
        return await client.callTool(
          { name: toolName, arguments: arguments_ },
          { timeout: this.timeoutMs },
        );
      } catch (cause) {
        throw new McpProtocolFailure("call", cause);
      }
    });
  }

  private createClient(timeoutMs: number): Client {
    return new Client(
      { name: "@zleap-ai/sag-cli", version: this.cliVersion },
      {
        versionNegotiation: {
          mode: "auto",
          probe: {
            timeoutMs: Math.min(timeoutMs, MAX_VERSION_NEGOTIATION_PROBE_TIMEOUT_MS),
            maxRetries: 0,
          },
        },
      },
    );
  }

  private async withClient<T>(
    spec: McpConnectionSpec,
    timeoutMs: number,
    action: (client: Client) => Promise<T>,
  ): Promise<T> {
    const client = this.createClient(timeoutMs);
    const transport =
      spec.transport === "streamable-http"
        ? createHttpTransport(spec, timeoutMs)
        : createStdioTransport(spec);
    try {
      try {
        await client.connect(transport, { timeout: timeoutMs });
      } catch (cause) {
        throw new McpProtocolFailure("protocol", cause);
      }
      return await action(client);
    } finally {
      if (spec.transport === "streamable-http") {
        const httpTransport = transport as StreamableHTTPClientTransport;
        if (httpTransport.sessionId) {
          await httpTransport.terminateSession().catch(() => undefined);
        }
      }
      await client.close().catch(() => undefined);
    }
  }
}
