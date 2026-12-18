import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { parse, stringify } from "yaml";
import { normalizeApiBasePath } from "@zleap-ai/sag-sdk/personal";

import { CliError, exitCodes } from "../../../shared/cli/errors.js";
import { parseConnectionUrl, validateProfileName } from "./resolve.js";
import {
  cliConfigSchema,
  emptyConfig,
  type CliConfig,
  type Profile,
} from "./schema.js";

export interface ProfileSummary extends Profile {
  name: string;
  current: boolean;
}

export class ConfigStore {
  constructor(readonly filePath: string) {}

  async load(): Promise<CliConfig> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return emptyConfig();
      }
      throw error;
    }

    try {
      const loaded = parse(raw) as CliConfig;
      if (loaded.version !== 1 && loaded.version !== 2)
        throw new Error("Unsupported profile schema version");
      return cliConfigSchema.parse({
        ...loaded,
        version: 2,
        profiles: Object.fromEntries(
          Object.entries(loaded.profiles).map(([name, profile]) => [
            name,
            normalizeProfile(profile),
          ]),
        ),
      });
    } catch (cause) {
      throw new CliError("CONFIG_CONFLICT", "CLI config is invalid", {
        exitCode: exitCodes.configConflict,
        cause,
        hint: `Review or restore ${this.filePath}.`,
      });
    }
  }

  async save(config: CliConfig): Promise<void> {
    const validated = cliConfigSchema.parse({
      ...config,
      version: 2,
      profiles: Object.fromEntries(
        Object.entries(config.profiles).map(([name, profile]) => [
          name,
          normalizeProfile(profile),
        ]),
      ),
    });
    const directory = path.dirname(this.filePath);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporaryPath = path.join(
      directory,
      `.${path.basename(this.filePath)}.${process.pid}.${Date.now()}.tmp`,
    );
    try {
      await writeFile(temporaryPath, stringify(validated), {
        encoding: "utf8",
        mode: 0o600,
      });
      await rename(temporaryPath, this.filePath);
    } catch (error) {
      await unlink(temporaryPath).catch(() => undefined);
      throw error;
    }
  }

  async addProfile(
    name: string,
    url: string,
    options: Partial<Omit<Profile, "url" | "credentialRef">> = {},
  ): Promise<ProfileSummary> {
    validateProfileName(name);
    const endpoint = parseConnectionUrl(url);
    const parsedUrl = new URL(url);
    const apiBasePath =
      options.apiBasePath ??
      endpoint.apiBasePath ??
      (parsedUrl.pathname.replace(/\/$/u, "").endsWith("/client/v1/api")
        ? parsedUrl.pathname.replace(/\/$/u, "")
        : options.authMode === "device" || options.deployment === "fnos"
          ? "/client/v1/api"
          : "/api/v1");
    const normalizedUrl = endpoint.url;
    const config = await this.load();
    const existing = config.profiles[name];
    if (existing && existing.url !== normalizedUrl) {
      throw new CliError(
        "CONFIG_CONFLICT",
        `Profile already points to a different SAG origin: ${name}`,
        {
          exitCode: exitCodes.configConflict,
          hint: "Remove the profile first or choose another name.",
        },
      );
    }
    const profile: Profile = normalizeProfile(
      existing ?? {
        url: normalizedUrl,
        ...options,
        // Separate re-created profiles and same-name profiles in other configs.
        credentialRef: `sag-cli/${name}/${randomUUID()}`,
        apiBasePath,
      },
    );
    if (
      existing &&
      JSON.stringify(normalizeProfile({ ...existing, ...options, apiBasePath })) !==
        JSON.stringify(profile)
    )
      throw new CliError(
        "CONFIG_CONFLICT",
        "Profile already has different connection settings; use a new profile name",
        { exitCode: exitCodes.configConflict },
      );
    config.profiles[name] = profile;
    config.currentProfile ??= name;
    await this.save(config);
    return {
      name,
      current: config.currentProfile === name,
      ...profile,
    };
  }

  async listProfiles(): Promise<ProfileSummary[]> {
    const config = await this.load();
    return Object.entries(config.profiles)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, profile]) => ({
        name,
        current: config.currentProfile === name,
        ...profile,
      }));
  }

  async getProfile(name?: string): Promise<ProfileSummary> {
    const config = await this.load();
    const selectedName = name ?? config.currentProfile;
    if (!selectedName || !config.profiles[selectedName]) {
      throw new CliError("RESOURCE_NOT_FOUND", "Profile not found", {
        exitCode: exitCodes.resourceNotFound,
        hint: "Run `sag profile add <name> <url>` first.",
      });
    }
    return {
      name: selectedName,
      current: config.currentProfile === selectedName,
      ...config.profiles[selectedName],
    };
  }

  async useProfile(name: string): Promise<ProfileSummary> {
    const config = await this.load();
    validateProfileName(name);
    const profile = config.profiles[name];
    if (!profile) {
      throw new CliError("RESOURCE_NOT_FOUND", `Profile not found: ${name}`, {
        exitCode: exitCodes.resourceNotFound,
      });
    }
    config.currentProfile = name;
    await this.save(config);
    return { name, current: true, ...profile };
  }

  async removeProfile(name: string): Promise<void> {
    const config = await this.load();
    validateProfileName(name);
    if (!config.profiles[name]) {
      throw new CliError("RESOURCE_NOT_FOUND", `Profile not found: ${name}`, {
        exitCode: exitCodes.resourceNotFound,
      });
    }
    delete config.profiles[name];
    if (config.currentProfile === name) {
      config.currentProfile = Object.keys(config.profiles).sort()[0];
      if (!config.currentProfile) {
        delete config.currentProfile;
      }
    }
    await this.save(config);
  }
}

export function normalizeProfile(profile: Profile): Profile {
  const endpoint = parseConnectionUrl(profile.url);
  const apiBasePath = normalizeApiBasePath(
    profile.apiBasePath ?? endpoint.apiBasePath ?? "/api/v1",
  );
  const authMode =
    profile.authMode ?? (apiBasePath.endsWith("/client/v1/api") ? "device" : "legacy");
  if ((authMode === "device") !== apiBasePath.endsWith("/client/v1/api"))
    throw new Error("Profile authentication mode and API prefix disagree");
  const url = endpoint.url;
  if (profile.credentialStore === "file" && authMode !== "device")
    throw new CliError(
      "INVALID_ARGUMENT",
      "File session stores require device authentication",
      { exitCode: exitCodes.invalidArgument },
    );
  if (
    profile.credentialStore === "file" &&
    (!profile.sessionFile || !path.isAbsolute(profile.sessionFile))
  )
    throw new Error("File sessions require an explicit absolute sessionFile");
  if (profile.webUrl) {
    const web = new URL(profile.webUrl);
    if (
      !["http:", "https:"].includes(web.protocol) ||
      web.username ||
      web.password ||
      web.hash
    )
      throw new Error("Unsafe profile Web URL");
  }
  return {
    ...profile,
    url,
    apiBasePath,
    deployment: profile.deployment ?? "standard",
    authMode,
    credentialStore: profile.credentialStore ?? "keychain",
    timeouts: profile.timeouts ?? {
      connectionMs: 15000,
      retrievalMs: 60000,
      uploadMs: 120000,
      jobWaitMs: 300000,
    },
  };
}
