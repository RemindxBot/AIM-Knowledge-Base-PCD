import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os, { tmpdir } from "node:os";
import path from "node:path";

import { checkbox, confirm, input, select } from "@inquirer/prompts";
import { Command } from "commander";

import packageJson from "../../../package.json" with { type: "json" };
import { isAgentInstalled, type AgentId } from "../../shared/agents/adapter.js";
import { ClaudeCodeAdapter } from "../../shared/agents/claude-code.js";
import { CodexAdapter } from "../../shared/agents/codex.js";
import { WorkBuddyAdapter } from "../../shared/agents/workbuddy.js";
import { CliError, exitCodes } from "../../shared/cli/errors.js";
import type { CredentialStore } from "../../shared/credentials/store.js";
import { NodeProcessRunner } from "../../shared/process/index.js";
import {
  ConfigStore,
  createCredentialStore,
  defaultConfigPath,
  defaultManagedConnectionsPath,
  DockerClient,
  ManagedConnectionStore,
  PersonalMcpVerifier,
  SagClient,
  type CliSagClient,
  type PersonalLocalMcpRuntime,
  type PersonalSagRuntime,
  type SagClientOptions,
} from "../../products/sag-personal/index.js";
import {
  createEnterpriseKeychainCredentialStore,
  defaultEnterpriseMcpConnectionsPath,
  defaultEnterpriseMcpCredentialsPath,
  defaultEnterpriseMcpManagedStatePath,
  defaultSkillAccountConfigPath,
  defaultSkillStatePath,
  EnterpriseMcpConnectionStore,
  EnterpriseMcpManagedStateStore,
  EnterpriseMcpVerifier,
  FileCredentialStore,
  readInteractiveMcpJson,
  KnowledgeSkillInstallationPresenter,
  SkillAccountConfigStore,
  SkillStateStore,
  type InstallableKnowledgeSkillRuntime,
  type SkillAccountAuthRuntime,
  type SkillAccountKnowledgeRuntime,
  type SkillAccountUploadRuntime,
  type SkillInstallerRuntime,
  type SkillPackagePreparationRuntime,
  type SkillKnowledgeClient,
  type SkillKnowledgeClientOptions,
  type SkillTargetsReport,
  type ZleapPlatformRuntime,
  type EnterpriseMcpCollisionAction,
  type EnterpriseMcpCollisionChoice,
  type EnterpriseMcpConnectRuntime,
  type EnterpriseMcpServerChoice,
  normalizeSkillOrigin,
  SkillError,
  createWorkBuddySkillTarget,
} from "../../products/zleap-platform/index.js";
import { executeFullCli, type FullCliRuntime } from "./create-program.js";

export type {
  CliSagClient,
  PersonalLocalMcpRuntime,
} from "../../products/sag-personal/index.js";

export interface FullCliDependencies {
  version: string;
  environment: NodeJS.ProcessEnv;
  configStore: ConfigStore;
  credentialStore: CredentialStore;
  createClient(options: SagClientOptions): CliSagClient;
  openBrowser?(url: string): Promise<void>;
  promptName(): Promise<string>;
  confirm(message: string): Promise<boolean>;
  readStdin(): Promise<string>;
  stdinIsTty?: boolean;
  promptMcpJson?(): Promise<string>;
  selectMcpServers?(
    servers: readonly EnterpriseMcpServerChoice[],
  ): Promise<readonly string[]>;
  selectAgents?(agents: readonly AgentId[]): Promise<readonly AgentId[]>;
  selectCollisionAction?(
    collision: EnterpriseMcpCollisionChoice,
  ): Promise<EnterpriseMcpCollisionAction>;
  writeStdout(value: string): void;
  writeStderr(value: string): void;
  localMcp?: PersonalLocalMcpRuntime;
  enterpriseMcp?: EnterpriseMcpConnectRuntime;
  skill?: SkillInstallerRuntime;
  skillPreparation?: SkillPackagePreparationRuntime;
  skillAccount?: Readonly<{
    config: SkillAccountConfigStore;
    openBrowser: (url: string) => Promise<void>;
  }>;
  promptSkillOrigin?(): Promise<string>;
  createSkillKnowledgeClient?(
    options: SkillKnowledgeClientOptions,
  ): SkillKnowledgeClient;
}

interface GlobalOptions {
  yes?: boolean;
}

function localMcpRuntime(dependencies: FullCliDependencies): PersonalLocalMcpRuntime {
  if (!dependencies.localMcp) {
    throw new CliError("DEPENDENCY_MISSING", "Local MCP runtime is unavailable", {
      exitCode: exitCodes.dependencyMissing,
    });
  }
  return dependencies.localMcp;
}

function skillInstallerRuntime(
  dependencies: FullCliDependencies,
): SkillInstallerRuntime {
  if (!dependencies.skill) {
    throw new CliError(
      "DEPENDENCY_MISSING",
      "SAG Knowledge Skill runtime is unavailable",
      { exitCode: exitCodes.dependencyMissing },
    );
  }
  return dependencies.skill;
}

function skillPreparationRuntime(
  dependencies: FullCliDependencies,
): SkillPackagePreparationRuntime {
  if (!dependencies.skillPreparation) {
    throw new CliError(
      "DEPENDENCY_MISSING",
      "SAG Knowledge Skill package runtime is unavailable",
      { exitCode: exitCodes.dependencyMissing },
    );
  }
  return dependencies.skillPreparation;
}

function skillAccountRuntime(
  dependencies: FullCliDependencies,
): NonNullable<FullCliDependencies["skillAccount"]> {
  if (!dependencies.skillAccount) {
    throw new CliError(
      "DEPENDENCY_MISSING",
      "SAG account authorization runtime is unavailable",
      { exitCode: exitCodes.dependencyMissing },
    );
  }
  return dependencies.skillAccount;
}

function skillAccountConfigRuntime(
  dependencies: FullCliDependencies,
): SkillAccountConfigStore {
  return skillAccountRuntime(dependencies).config;
}

function skillAccountAuthRuntime(
  dependencies: FullCliDependencies,
): SkillAccountAuthRuntime {
  return {
    ...skillAccountRuntime(dependencies),
    ...(dependencies.createSkillKnowledgeClient
      ? { createClient: dependencies.createSkillKnowledgeClient }
      : {}),
  };
}

function skillAccountKnowledgeRuntime(
  dependencies: FullCliDependencies,
): SkillAccountKnowledgeRuntime {
  const account = skillAccountRuntime(dependencies);
  return {
    createId: randomUUID,
    config: account.config,
    ...(dependencies.createSkillKnowledgeClient
      ? { createClient: dependencies.createSkillKnowledgeClient }
      : {}),
  };
}

function skillAccountUploadRuntime(
  dependencies: FullCliDependencies,
): SkillAccountUploadRuntime {
  return {
    ...skillAccountKnowledgeRuntime(dependencies),
  };
}

async function resolveSkillOrigin(
  dependencies: FullCliDependencies,
  explicitOrigin?: string,
  promptWhenMissing = false,
): Promise<string> {
  if (explicitOrigin) return normalizeSkillOrigin(explicitOrigin);
  const current = (await skillAccountRuntime(dependencies).config.load()).currentOrigin;
  if (current) return normalizeSkillOrigin(current);
  if (promptWhenMissing && dependencies.promptSkillOrigin) {
    return normalizeSkillOrigin(await dependencies.promptSkillOrigin());
  }
  throw new SkillError("AUTH_REQUIRED", "SAG address is required", {
    exitCode: exitCodes.authRequired,
    details: { required_option: "--origin" },
  });
}

function createKnowledgeRuntime(
  program: Command,
  dependencies: FullCliDependencies,
  presenter: KnowledgeSkillInstallationPresenter,
): InstallableKnowledgeSkillRuntime {
  const installation = new Proxy(
    {
      commands: {
        get config() {
          return skillAccountConfigRuntime(dependencies);
        },
        yes: () => program.opts<GlobalOptions>().yes ?? false,
        emitTargets: (report: SkillTargetsReport) => presenter.emitTargets(report),
        executeTargets: (report: Promise<SkillTargetsReport>) =>
          presenter.executeTargets(report),
      },
    },
    {
      get(target, property, receiver) {
        if (Reflect.has(target, property)) {
          return Reflect.get(target, property, receiver);
        }
        return Reflect.get(skillInstallerRuntime(dependencies), property);
      },
    },
  ) as unknown as SkillInstallerRuntime;
  return {
    account: {
      get auth() {
        return skillAccountAuthRuntime(dependencies);
      },
      get config() {
        return skillAccountConfigRuntime(dependencies);
      },
      presenter,
      resolveOrigin: (explicitOrigin?: string, promptWhenMissing?: boolean) =>
        resolveSkillOrigin(dependencies, explicitOrigin, promptWhenMissing),
    },
    get knowledge() {
      return skillAccountKnowledgeRuntime(dependencies);
    },
    get upload() {
      return skillAccountUploadRuntime(dependencies);
    },
    installation,
    preparation: {
      get package() {
        return skillPreparationRuntime(dependencies);
      },
      get config() {
        return skillAccountConfigRuntime(dependencies);
      },
      presenter,
    },
  };
}

export function createFullCliRuntime(
  dependencies: FullCliDependencies,
): FullCliRuntime {
  const program = new Command();
  const presenter = new KnowledgeSkillInstallationPresenter(
    program,
    dependencies.writeStdout,
  );
  const personal: PersonalSagRuntime = {
    environment: dependencies.environment,
    configStore: dependencies.configStore,
    credentialStore: dependencies.credentialStore,
    createClient: dependencies.createClient,
    get localMcp() {
      return localMcpRuntime(dependencies);
    },
    localMcpAvailable: Boolean(dependencies.localMcp),
    promptName: dependencies.promptName,
    ...(dependencies.openBrowser ? { openBrowser: dependencies.openBrowser } : {}),
    writeStderr: dependencies.writeStderr,
    confirm: dependencies.confirm,
    writeStdout: dependencies.writeStdout,
    writeNdjson: (data) => presenter.writeNdjson(data),
  };
  const enterprise: ZleapPlatformRuntime = {
    mcp: {
      version: dependencies.version,
      connection: dependencies.enterpriseMcp,
      confirm: dependencies.confirm,
      readStdin: dependencies.readStdin,
      ...(dependencies.stdinIsTty === undefined
        ? {}
        : { stdinIsTty: dependencies.stdinIsTty }),
      ...(dependencies.promptMcpJson
        ? { promptMcpJson: dependencies.promptMcpJson }
        : {}),
      ...(dependencies.selectMcpServers
        ? { selectMcpServers: dependencies.selectMcpServers }
        : {}),
      ...(dependencies.selectAgents ? { selectAgents: dependencies.selectAgents } : {}),
      ...(dependencies.selectCollisionAction
        ? { selectCollisionAction: dependencies.selectCollisionAction }
        : {}),
      writeStdout: dependencies.writeStdout,
      writeNdjson: (data) => presenter.writeNdjson(data),
    },
    knowledgeSkill: createKnowledgeRuntime(program, dependencies, presenter),
  };
  return {
    shared: {
      program,
      presenter,
      version: dependencies.version,
      environment: dependencies.environment,
      writeStdout: dependencies.writeStdout,
      writeStderr: dependencies.writeStderr,
    },
    personal,
    enterprise,
  };
}

export function runFullCli(
  arguments_: string[],
  dependencies: FullCliDependencies,
): Promise<number> {
  return executeFullCli(arguments_, createFullCliRuntime(dependencies));
}

export const defaultClientFactory = (options: SagClientOptions): CliSagClient =>
  new SagClient(options);

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let value = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => {
      value += chunk;
    });
    process.stdin.once("end", () => resolve(value));
    process.stdin.once("error", reject);
  });
}

async function resolveLatestSkillBundle(
  processRunner: NodeProcessRunner,
): Promise<{ bundlePath: string; cleanup(): Promise<void> }> {
  const directory = await mkdtemp(path.join(tmpdir(), "sag-skill-latest-"));
  const cleanup = () => rm(directory, { recursive: true, force: true });
  try {
    const packed = await processRunner.run({
      command: "npm",
      args: [
        "pack",
        "@zleap-ai/sag-cli@latest",
        "--ignore-scripts",
        "--json",
        "--pack-destination",
        directory,
        "--cache",
        path.join(directory, "npm-cache"),
        "--prefer-online",
      ],
      timeoutMs: 60_000,
    });
    if (packed.exitCode !== 0) throw new Error("npm pack failed");
    const result: unknown = JSON.parse(packed.stdout);
    const filename =
      Array.isArray(result) &&
      typeof result[0] === "object" &&
      result[0] !== null &&
      typeof (result[0] as { filename?: unknown }).filename === "string"
        ? (result[0] as { filename: string }).filename
        : null;
    if (!filename || path.basename(filename) !== filename) {
      throw new Error("npm pack returned an invalid filename");
    }
    const extracted = await processRunner.run({
      command: "tar",
      args: ["-xzf", path.join(directory, filename), "-C", directory],
      timeoutMs: 30_000,
    });
    if (extracted.exitCode !== 0) throw new Error("tar extraction failed");
    return { bundlePath: path.join(directory, "package", "skill"), cleanup };
  } catch (cause) {
    await cleanup();
    throw new CliError(
      "NETWORK_UNREACHABLE",
      "Unable to resolve @latest Skill package",
      {
        exitCode: exitCodes.networkUnreachable,
        cause,
        hint: "Check npm network access and retry; the installed Skill was not changed.",
      },
    );
  }
}

async function openSkillAuthorizationBrowser(
  processRunner: NodeProcessRunner,
  verificationUrl: string,
): Promise<void> {
  const command =
    process.platform === "darwin"
      ? { command: "open", args: [verificationUrl] }
      : process.platform === "win32"
        ? { command: "cmd", args: ["/c", "start", "", verificationUrl] }
        : { command: "xdg-open", args: [verificationUrl] };
  const result = await processRunner.run({ ...command, timeoutMs: 10_000 });
  if (result.exitCode !== 0) throw new Error("browser opener failed");
}

function unavailableEnterpriseKeychain(): CredentialStore {
  const unavailable = () => {
    throw new CliError("DEPENDENCY_MISSING", "系统凭据库不可用", {
      exitCode: exitCodes.dependencyMissing,
      hint: "请恢复系统凭据库，或明确使用 --credential-store file。",
    });
  };
  return {
    kind: "keychain",
    get: async () => unavailable(),
    set: async () => unavailable(),
    delete: async () => unavailable(),
  };
}

export async function createDefaultFullCliRuntime(): Promise<FullCliRuntime> {
  const credentialSelection = await createCredentialStore();
  if (credentialSelection.warning) {
    process.stderr.write(`Warning: ${credentialSelection.warning}\n`);
  }
  const processRunner = new NodeProcessRunner();
  const verifier = new EnterpriseMcpVerifier(packageJson.version);
  const personalVerifier = new PersonalMcpVerifier(packageJson.version);
  const adapters = {
    codex: new CodexAdapter(processRunner),
    "claude-code": new ClaudeCodeAdapter(processRunner),
    workbuddy: new WorkBuddyAdapter(),
  } as const;
  const enterpriseManaged = new EnterpriseMcpManagedStateStore(
    defaultEnterpriseMcpManagedStatePath(),
  );
  const skillState = new SkillStateStore(defaultSkillStatePath());
  const skillAccountConfig = new SkillAccountConfigStore(
    defaultSkillAccountConfigPath(),
  );
  const enterpriseKeychain = await createEnterpriseKeychainCredentialStore().catch(() =>
    unavailableEnterpriseKeychain(),
  );

  return createFullCliRuntime({
    version: packageJson.version,
    environment: process.env,
    configStore: new ConfigStore(defaultConfigPath()),
    credentialStore: credentialSelection.store,
    createClient: defaultClientFactory,
    promptName: () => input({ message: "SAG user name" }),
    openBrowser: (url) => openSkillAuthorizationBrowser(processRunner, url),
    promptSkillOrigin: () => input({ message: "SAG address" }),
    confirm: (message) => confirm({ message, default: false }),
    readStdin,
    stdinIsTty: Boolean(process.stdin.isTTY),
    promptMcpJson: () =>
      readInteractiveMcpJson({
        input: process.stdin,
        writeStderr: (value) => process.stderr.write(value),
      }),
    selectMcpServers: (servers) =>
      checkbox({
        message: "请选择要连接的 MCP Server（默认不选择）",
        choices: servers.map((server) => ({
          name: server.serverKey,
          value: server.serverKey,
          checked: false,
        })),
      }),
    selectAgents: async (installed) => {
      const selected = await checkbox({
        message: "请选择要接入的 Agent（默认不选择）",
        choices: [
          { name: "全选已安装 Agent", value: "all" as const, checked: false },
          ...installed.map((agent) => ({
            name: agent,
            value: agent,
            checked: false,
          })),
        ],
      });
      return selected.includes("all")
        ? installed
        : selected.filter((agent) => agent !== "all");
    },
    selectCollisionAction: (collision) =>
      select({
        message: `MCP Server ${collision.serverKey} 已指向其他地址，请选择处理方式`,
        choices: [
          { name: "替换原连接", value: "replace" as const },
          { name: "保留两个连接", value: "keep-both" as const },
        ],
      }),
    writeStdout: (value) => process.stdout.write(value),
    writeStderr: (value) => process.stderr.write(value),
    localMcp: {
      docker: new DockerClient(processRunner),
      verifier: personalVerifier,
      state: new ManagedConnectionStore(defaultManagedConnectionsPath()),
      adapters,
      interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
      selectContainer: (candidates) =>
        select({
          message: "Select the SAG API container",
          choices: candidates.map((candidate) => ({
            name: `${candidate.name} (${candidate.composeProject ?? "no Compose project"})`,
            value: candidate.id,
          })),
        }),
    },
    enterpriseMcp: {
      store: new EnterpriseMcpConnectionStore(defaultEnterpriseMcpConnectionsPath()),
      credentials: {
        keychain: enterpriseKeychain,
        file: new FileCredentialStore(defaultEnterpriseMcpCredentialsPath()),
      },
      verifier,
      agents: {
        adapters,
        managed: enterpriseManaged,
        verifier,
        confirm: (message) => confirm({ message, default: false }),
        now: () => new Date(),
      },
      skill: {
        home: os.homedir(),
        environment: { CODEX_HOME: process.env.CODEX_HOME },
        managed: enterpriseManaged,
        now: () => new Date(),
      },
      now: () => new Date(),
    },
    skill: {
      home: os.homedir(),
      environment: { CODEX_HOME: process.env.CODEX_HOME },
      state: skillState,
      agents: {
        codex: { id: "codex", installed: () => isAgentInstalled(adapters.codex) },
        "claude-code": {
          id: "claude-code",
          installed: () => isAgentInstalled(adapters["claude-code"]),
        },
        workbuddy: createWorkBuddySkillTarget(os.homedir()),
      },
      now: () => new Date(),
      confirm: (message) => confirm({ message, default: false }),
      resolveLatestBundle: () => resolveLatestSkillBundle(processRunner),
    },
    skillPreparation: {
      home: os.homedir(),
      packageVersion: packageJson.version,
    },
    skillAccount: {
      config: skillAccountConfig,
      openBrowser: (verificationUrl) =>
        openSkillAuthorizationBrowser(processRunner, verificationUrl),
    },
  });
}
