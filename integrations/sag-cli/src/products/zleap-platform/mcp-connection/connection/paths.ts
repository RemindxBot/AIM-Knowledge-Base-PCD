import path from "node:path";

import {
  defaultAppConfigDirectory,
  type ConfigPathOptions,
} from "../../../../shared/cli/config-path.js";

export type EnterpriseMcpPathOptions = ConfigPathOptions;

function enterpriseConfigDirectory(options: EnterpriseMcpPathOptions = {}): string {
  return defaultAppConfigDirectory("sag-cli", options);
}

export const defaultEnterpriseMcpConnectionsPath = (
  options: EnterpriseMcpPathOptions = {},
): string => path.join(enterpriseConfigDirectory(options), "mcp-connections.yaml");

export const defaultEnterpriseMcpManagedStatePath = (
  options: EnterpriseMcpPathOptions = {},
): string => path.join(enterpriseConfigDirectory(options), "mcp-managed-state.yaml");

export const defaultEnterpriseMcpCredentialsPath = (
  options: EnterpriseMcpPathOptions = {},
): string => path.join(enterpriseConfigDirectory(options), "mcp-credentials.json");
