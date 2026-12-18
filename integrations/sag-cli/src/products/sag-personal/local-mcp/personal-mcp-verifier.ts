import type { StdioMcpConnectionSpec } from "../../../shared/mcp/connection.js";
import {
  McpProtocolFailure,
  NodeMcpProtocolClient,
  type McpProtocolClient,
  type McpVerifyOptions,
} from "../../../shared/mcp/protocol-client.js";
import { localMcpFailure } from "./failure.js";

export type PersonalMcpVerifyOptions = McpVerifyOptions;

export const REQUIRED_SAG_TOOLS = [
  "list_sources",
  "list_documents",
  "outline",
  "search",
  "grep",
  "get_chunk",
  "read",
  "get_entity",
] as const;

export interface PersonalMcpVerificationReport {
  transport: "stdio";
  era: "modern" | "legacy";
  protocolVersion: string;
  server?: {
    name: string;
    version: string;
  };
  tools: string[];
  missingTools: string[];
  listSourcesCallable: boolean;
}

type ProtocolClientFactory = (timeoutMs?: number) => McpProtocolClient;

export class PersonalMcpVerifier {
  private readonly createProtocolClient: ProtocolClientFactory;

  constructor(
    cliVersion: string,
    createProtocolClient: ProtocolClientFactory = (timeoutMs) =>
      new NodeMcpProtocolClient(cliVersion, {
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      }),
  ) {
    this.createProtocolClient = createProtocolClient;
  }

  async verify(
    spec: StdioMcpConnectionSpec,
    options: PersonalMcpVerifyOptions = {},
  ): Promise<PersonalMcpVerificationReport> {
    const client = this.createProtocolClient(options.timeoutMs);
    let catalog;
    try {
      catalog = await client.verify(spec, options);
    } catch (cause) {
      if (cause instanceof McpProtocolFailure && cause.stage === "tools") {
        throw localMcpFailure("tools", "Unable to list SAG MCP tools", {
          cause: cause.cause,
        });
      }
      throw localMcpFailure("protocol", "Unable to verify SAG MCP", { cause });
    }

    const tools = catalog.tools.map((tool) => tool.name);
    const missingTools = REQUIRED_SAG_TOOLS.filter(
      (required) => !tools.includes(required),
    );
    if (missingTools.length) {
      throw localMcpFailure(
        "tools",
        `SAG MCP is missing required tools: ${missingTools.join(", ")}`,
      );
    }

    let listSources;
    try {
      listSources = await client.callTool(spec, "list_sources", {});
    } catch (cause) {
      throw localMcpFailure("knowledge", "Unable to call SAG MCP list_sources", {
        cause,
      });
    }
    if (listSources.isError) {
      throw localMcpFailure("knowledge", "SAG MCP list_sources returned an error");
    }

    return {
      transport: "stdio",
      era: catalog.era,
      protocolVersion: catalog.protocolVersion,
      ...(catalog.server ? { server: catalog.server } : {}),
      tools,
      missingTools,
      listSourcesCallable: true,
    };
  }
}
