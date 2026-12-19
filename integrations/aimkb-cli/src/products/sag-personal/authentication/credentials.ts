import {
  createCredentialStore as selectCredentialStore,
  createKeychainCredentialStore as createSharedKeychainCredentialStore,
  type CredentialStoreSelection,
} from "../../../shared/credentials/keychain.js";
import type { CredentialStore } from "../../../shared/credentials/store.js";

// Existing OS keychain entries use this service name, independently of the npm package.
export const PERSONAL_SERVICE_NAME = "@zleap-ai/sag-cli";

export async function createKeychainCredentialStore(): Promise<CredentialStore> {
  return createSharedKeychainCredentialStore(PERSONAL_SERVICE_NAME);
}

export async function createCredentialStore(
  loadKeychain: () => Promise<CredentialStore> = createKeychainCredentialStore,
): Promise<CredentialStoreSelection> {
  return selectCredentialStore(loadKeychain);
}
