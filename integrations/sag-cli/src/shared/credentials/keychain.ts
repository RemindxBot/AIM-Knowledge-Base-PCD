import type { CredentialStore } from "./store.js";
import { MemoryCredentialStore } from "./memory.js";

export interface KeyringEntry {
  getPassword(): string | null;
  setPassword(value: string): void;
  deletePassword(): boolean;
}

export type KeyringEntryFactory = (service: string, account: string) => KeyringEntry;

export class KeychainCredentialStore implements CredentialStore {
  readonly kind = "keychain" as const;

  constructor(
    private readonly entryFactory: KeyringEntryFactory,
    readonly serviceName: string,
  ) {}

  async get(reference: string): Promise<string | null> {
    return this.entryFactory(this.serviceName, reference).getPassword();
  }

  async set(reference: string, value: string): Promise<void> {
    this.entryFactory(this.serviceName, reference).setPassword(value);
  }

  async delete(reference: string): Promise<boolean> {
    return this.entryFactory(this.serviceName, reference).deletePassword();
  }
}

export async function createKeychainCredentialStore(
  serviceName: string,
): Promise<KeychainCredentialStore> {
  const { Entry } = await import("@napi-rs/keyring");
  return new KeychainCredentialStore(
    (service, account) => new Entry(service, account),
    serviceName,
  );
}

export interface CredentialStoreSelection {
  store: CredentialStore;
  warning?: string;
}

export async function createCredentialStore(
  loadKeychain: () => Promise<CredentialStore>,
): Promise<CredentialStoreSelection> {
  try {
    return { store: await loadKeychain() };
  } catch {
    return {
      store: new MemoryCredentialStore(),
      warning:
        "System Keychain is unavailable; credentials will remain in memory only and must be provided again next time.",
    };
  }
}
