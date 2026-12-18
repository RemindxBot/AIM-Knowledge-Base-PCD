import { CliError, exitCodes } from "../../../../shared/cli/errors.js";
import type { HttpMcpConnectionSpec } from "../../../../shared/mcp/connection.js";
import {
  credentialStoreForEnterpriseMcpConnection,
  type EnterpriseMcpCredentialStores,
} from "./credentials.js";
import { parseEnterpriseMcpHeaders } from "./import.js";
import type { EnterpriseMcpConnection } from "./model.js";

function credentialFailure(): CliError {
  return new CliError("MCP_FAILED", "企业 MCP 凭据不可用或无效", {
    exitCode: exitCodes.mcpFailed,
    hint: "请检查企业 MCP 凭据存储，必要时重新连接。",
  });
}

export async function resolveEnterpriseMcpSpec(
  connection: EnterpriseMcpConnection,
  stores: EnterpriseMcpCredentialStores,
): Promise<HttpMcpConnectionSpec> {
  const store = credentialStoreForEnterpriseMcpConnection(connection, stores);
  let encodedCredential: string | null;
  try {
    encodedCredential = await store.get(connection.credentialRef);
  } catch {
    throw credentialFailure();
  }
  if (!encodedCredential) {
    throw credentialFailure();
  }

  try {
    return {
      transport: connection.transport,
      url: connection.url,
      headers: parseEnterpriseMcpHeaders(JSON.parse(encodedCredential)),
    };
  } catch {
    throw credentialFailure();
  }
}
