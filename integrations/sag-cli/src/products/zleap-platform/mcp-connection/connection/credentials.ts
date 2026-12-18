import type { CredentialStore } from "../../../../shared/credentials/store.js";
import type { EnterpriseMcpConnection } from "./model.js";

export type EnterpriseMcpCredentialStores = Readonly<
  Record<EnterpriseMcpConnection["credentialStore"], CredentialStore>
>;

export function credentialStoreForEnterpriseMcpConnection(
  connection: EnterpriseMcpConnection,
  stores: EnterpriseMcpCredentialStores,
): CredentialStore {
  return stores[connection.credentialStore];
}
