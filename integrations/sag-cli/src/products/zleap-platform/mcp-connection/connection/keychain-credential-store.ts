import { createKeychainCredentialStore as createSharedKeychainCredentialStore } from "../../../../shared/credentials/keychain.js";
import type { CredentialStore } from "../../../../shared/credentials/store.js";
import { ENTERPRISE_MCP_SERVICE_NAME } from "./namespaces.js";

export async function createEnterpriseKeychainCredentialStore(): Promise<CredentialStore> {
  return createSharedKeychainCredentialStore(ENTERPRISE_MCP_SERVICE_NAME);
}
