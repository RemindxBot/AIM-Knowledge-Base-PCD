import { CliError, exitCodes } from "../../../../shared/cli/errors.js";
import type { HttpMcpConnectionSpec } from "../../../../shared/mcp/connection.js";
import {
  McpToolNotFoundError,
  NodeMcpProtocolClient,
  type McpTool,
} from "../../../../shared/mcp/protocol-client.js";

export interface HttpMcpCommandOptions {
  cliVersion: string;
  timeoutMs: number;
}

export interface HttpMcpToolCallInput extends HttpMcpCommandOptions {
  spec: HttpMcpConnectionSpec;
  tool: string;
  arguments_: Record<string, unknown>;
  yes: boolean;
}

function mcpFailure(): CliError {
  return new CliError("MCP_FAILED", "无法与企业 HTTP MCP 通信", {
    exitCode: exitCodes.mcpFailed,
    hint: "请检查已导入的 MCP 地址和访问密钥后重试。",
  });
}

export async function listHttpMcpTools(
  spec: HttpMcpConnectionSpec,
  options: HttpMcpCommandOptions,
) {
  try {
    const catalog = await new NodeMcpProtocolClient(options.cliVersion).verify(spec, {
      timeoutMs: options.timeoutMs,
    });
    return { tools: catalog.tools };
  } catch {
    throw mcpFailure();
  }
}

export async function callHttpMcpTool(input: HttpMcpToolCallInput) {
  const client = new NodeMcpProtocolClient(input.cliVersion, {
    timeoutMs: input.timeoutMs,
    beforeToolCall(tool: McpTool) {
      if (tool.annotations?.readOnlyHint !== true && !input.yes) {
        throw new CliError(
          "INVALID_ARGUMENT",
          `MCP 工具 ${input.tool} 可能会修改数据，需使用 --yes 确认`,
          {
            exitCode: exitCodes.invalidArgument,
            hint: "请检查工具参数，并使用 --yes 重新执行以确认。",
          },
        );
      }
    },
  });
  try {
    const result = await client.callTool(input.spec, input.tool, input.arguments_);
    return { tool: input.tool, result };
  } catch (cause) {
    if (cause instanceof CliError) throw cause;
    if (cause instanceof McpToolNotFoundError) {
      throw new CliError("RESOURCE_NOT_FOUND", `找不到 MCP 工具：${input.tool}`, {
        exitCode: exitCodes.resourceNotFound,
      });
    }
    throw mcpFailure();
  }
}

export function parseMcpToolArguments(value: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new CliError("INVALID_ARGUMENT", "工具参数必须是有效的 JSON", {
      exitCode: exitCodes.invalidArgument,
    });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CliError("INVALID_ARGUMENT", "工具参数必须是 JSON 对象", {
      exitCode: exitCodes.invalidArgument,
    });
  }
  return parsed as Record<string, unknown>;
}
