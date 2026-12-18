import { CliError, exitCodes } from "../../../shared/cli/errors.js";
import type { CredentialStore } from "../../../shared/credentials/store.js";

export interface AuthUser {
  id: string;
  name: string;
  email: string;
}

export interface AuthStatus {
  authenticated: boolean;
  credentialRef: string;
  credentialStore?: CredentialStore["kind"];
  user?: AuthUser;
}

interface LoginInput {
  credentialRef: string;
  environmentToken?: string;
  name?: string;
  promptName(): Promise<string>;
  authenticate(name: string): Promise<{ accessToken: string; user: AuthUser }>;
  validate(token: string): Promise<AuthUser>;
  store: CredentialStore;
}

interface StatusInput {
  credentialRef: string;
  environmentToken?: string;
  validate(token: string): Promise<AuthUser>;
  store: CredentialStore;
}

interface LogoutInput {
  credentialRef: string;
  store: CredentialStore;
}

export async function login(input: LoginInput): Promise<AuthStatus> {
  const environmentToken = input.environmentToken?.trim();
  if (environmentToken) {
    if (input.name !== undefined)
      throw new CliError("CONFIG_CONFLICT", "Unset SAG_TOKEN before signing in by name", {
        exitCode: exitCodes.configConflict,
      });
    const user = await input.validate(environmentToken);
    return {
      authenticated: true,
      credentialRef: input.credentialRef,
      credentialStore: input.store.kind,
      user,
    };
  }
  const name = (input.name ?? (await input.promptName())).trim();
  if (!name) {
    throw new CliError("INVALID_ARGUMENT", "A SAG user name is required", {
      exitCode: exitCodes.invalidArgument,
      hint: "Pass `--name <name>` or enter a name when prompted.",
    });
  }
  const { accessToken, user } = await input.authenticate(name);
  await input.store.set(input.credentialRef, accessToken);
  return {
    authenticated: true,
    credentialRef: input.credentialRef,
    credentialStore: input.store.kind,
    user,
  };
}

export async function status(input: StatusInput): Promise<AuthStatus> {
  const token =
    input.environmentToken?.trim() || (await input.store.get(input.credentialRef));
  if (!token) {
    return {
      authenticated: false,
      credentialRef: input.credentialRef,
      credentialStore: input.store.kind,
    };
  }
  const user = await input.validate(token);
  return {
    authenticated: true,
    credentialRef: input.credentialRef,
    credentialStore: input.store.kind,
    user,
  };
}

export async function logout(input: LogoutInput): Promise<AuthStatus> {
  await input.store.delete(input.credentialRef);
  return {
    authenticated: false,
    credentialRef: input.credentialRef,
  };
}
