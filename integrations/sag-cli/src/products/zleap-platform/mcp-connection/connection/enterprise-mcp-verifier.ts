import { CliError, exitCodes } from "../../../../shared/cli/errors.js";
import type { McpConnectionSpec } from "../../../../shared/mcp/connection.js";
import {
  NodeMcpProtocolClient,
  type McpProtocolClient,
  type McpVerifyOptions,
} from "../../../../shared/mcp/protocol-client.js";
import {
  toMcpToolSummary,
  type McpToolSummary,
  type ToolRiskSummary,
} from "./model.js";
import { classifyTools } from "./risk.js";

export interface EnterpriseMcpVerificationReport {
  transport: "streamable-http";
  url: string;
  era: "modern" | "legacy";
  protocolVersion: string;
  server?: {
    name: string;
    version: string;
  };
  tools: McpToolSummary[];
  toolCount: number;
  risk: ToolRiskSummary;
}

export type EnterpriseMcpProtocolClientFactory = (
  options: McpVerifyOptions,
) => McpProtocolClient;

export class EnterpriseMcpVerifier {
  constructor(
    private readonly cliVersion: string,
    private readonly createProtocolClient: EnterpriseMcpProtocolClientFactory = (
      options,
    ) =>
      new NodeMcpProtocolClient(cliVersion, {
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      }),
  ) {}

  async verify(
    spec: McpConnectionSpec,
    options: McpVerifyOptions,
  ): Promise<EnterpriseMcpVerificationReport> {
    if (spec.transport !== "streamable-http") {
      throw new CliError("MCP_FAILED", "无法验证企业版 HTTP MCP", {
        exitCode: exitCodes.mcpFailed,
        hint: "请检查 MCP 地址和 AccessKey 后重试。",
      });
    }

    try {
      const catalog = await this.createProtocolClient(options).verify(spec, options);
      const tools = catalog.tools.map(toMcpToolSummary);
      return {
        transport: "streamable-http",
        url: spec.url,
        era: catalog.era,
        protocolVersion: catalog.protocolVersion,
        ...(catalog.server ? { server: catalog.server } : {}),
        tools,
        toolCount: tools.length,
        risk: classifyTools(tools),
      };
    } catch {
      throw new CliError("MCP_FAILED", "无法验证企业版 HTTP MCP", {
        exitCode: exitCodes.mcpFailed,
        hint: "请检查 MCP 地址和 AccessKey 后重试。",
      });
    }
  }
}
