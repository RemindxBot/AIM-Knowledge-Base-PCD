import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  cp,
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { lock } from "proper-lockfile";

import type { AgentId } from "../../../../shared/agents/adapter.js";
import { CliError, exitCodes } from "../../../../shared/cli/errors.js";
import type { ManagedSkill, SkillStateStore } from "./state-store.js";

const skillName = "sag-knowledge";
const packageName = "@zleap-ai/sag-cli";
const agents: readonly AgentId[] = ["codex", "claude-code", "workbuddy"];
const requiredFiles = [
  "SKILL.md",
  "references/cli-reference.md",
  "references/ndjson-contract.md",
  "references/safety.md",
  "scripts/sag-knowledge.cjs",
] as const;

export async function isWorkBuddySkillInstallationAvailable(
  home: string,
): Promise<boolean> {
  return isAgentSkillInstallationAvailable(
    path.join(path.resolve(home), ".workbuddy-ai"),
  );
}

async function isAgentSkillInstallationAvailable(agentHome: string): Promise<boolean> {
  const skillsDirectory = path.join(agentHome, "skills");
  try {
    if (!(await lstat(agentHome)).isDirectory()) return false;
    try {
      if (!(await lstat(skillsDirectory)).isDirectory()) return false;
      await access(skillsDirectory, constants.W_OK | constants.X_OK);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false;
      await access(agentHome, constants.W_OK | constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

export function createWorkBuddySkillTarget(home: string): SkillTargetAgent {
  return {
    id: "workbuddy",
    installed: () => isWorkBuddySkillInstallationAvailable(home),
  };
}

export interface SkillTargetAgent {
  readonly id: AgentId;
  installed(): Promise<boolean>;
  installSkill?(): Promise<void>;
}

export interface SkillInstallerFilesystem {
  rename(from: string, to: string): Promise<void>;
  remove(target: string): Promise<void>;
}

export interface SkillInstallerRuntime {
  readonly home: string;
  readonly environment: { CODEX_HOME?: string | undefined };
  readonly bundlePath?: string | undefined;
  readonly filesystem?: Partial<SkillInstallerFilesystem> | undefined;
  readonly acquireLease?:
    ((leasePath: string) => Promise<() => Promise<void>>) | undefined;
  resolveLatestBundle?:
    (() => Promise<{ bundlePath: string; cleanup(): Promise<void> }>) | undefined;
  state: Pick<
    SkillStateStore,
    "getManagedSkill" | "saveManagedSkill" | "deleteManagedSkill"
  > &
    Partial<Pick<SkillStateStore, "consumeWarnings">>;
  readonly agents: Record<AgentId, SkillTargetAgent>;
  readonly now: () => Date;
  readonly confirm?: (message: string) => Promise<boolean>;
  readonly commands?: SkillInstallerCommandRuntime;
}

export interface SkillInstallerCommandRuntime {
  readonly config: Readonly<{
    saveLinkToken(origin: string, token: string): Promise<void>;
    setCurrentOrigin(origin: string): Promise<void>;
  }>;
  readonly yes: () => boolean;
  readonly emitTargets: (report: SkillTargetsReport) => void;
  readonly executeTargets: (report: Promise<SkillTargetsReport>) => Promise<void>;
}

export type SkillTargetStatus =
  | "created"
  | "updated"
  | "skipped"
  | "failed"
  | "conflict"
  | "removed"
  | "missing"
  | "installed"
  | "unavailable"
  | "unmanaged"
  | "drifted";

export interface SkillTargetReport {
  readonly agent: AgentId;
  readonly target: string;
  readonly status: SkillTargetStatus;
  readonly code?: "INSTALL_TARGET_CONFLICT";
  readonly version?: string;
  readonly package?: string;
  readonly message: string;
}

export interface SkillTargetsReport {
  readonly package: string;
  readonly version: string;
  readonly targets: readonly SkillTargetReport[];
  readonly completedWithErrors: boolean;
  readonly warnings?: readonly SkillOperationWarning[];
}

export interface SkillOperationWarning {
  readonly code: "CLEANUP_FAILED";
  readonly stage:
    "target_lease_release" | "skill_state_lock_release" | "resolved_bundle_cleanup";
  readonly retryable: false;
  readonly filesystem_code?: string;
}

export interface SkillTargetSelection {
  readonly agents?: readonly AgentId[];
  readonly yes: boolean;
  readonly update?: boolean;
}

async function cleanupResolvedBundle(
  resolved: { cleanup(): Promise<void> } | undefined,
  warnings: SkillOperationWarning[],
): Promise<void> {
  await resolved?.cleanup().catch((error: unknown) => {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    warnings.push({
      code: "CLEANUP_FAILED",
      stage: "resolved_bundle_cleanup",
      retryable: false,
      ...(typeof code === "string" ? { filesystem_code: code } : {}),
    });
  });
}

interface SkillManifest {
  readonly schema: 1;
  readonly name: typeof skillName;
  readonly package: typeof packageName;
  readonly packageVersion: string;
  readonly agent: AgentId | "template";
  readonly bundleDigest: string;
}

function bundledSkillPath(): string {
  const directory = path.dirname(fileURLToPath(import.meta.url));
  const packageRoot =
    path.basename(directory) === "dist"
      ? path.dirname(directory)
      : path.basename(directory) === "scripts" &&
          path.basename(path.dirname(directory)) === "skill"
        ? path.resolve(directory, "../..")
        : path.resolve(directory, "../../../../..");
  return path.join(packageRoot, "skill");
}

function uniqueAgents(selected: readonly AgentId[] | undefined): readonly AgentId[] {
  return [...new Set(selected ?? agents)];
}

export function skillTargetPath(
  agent: AgentId,
  input: Pick<SkillInstallerRuntime, "home" | "environment">,
): string {
  const home = path.resolve(input.home);
  const codexHome = input.environment.CODEX_HOME
    ? path.resolve(input.environment.CODEX_HOME)
    : path.join(home, ".codex");
  switch (agent) {
    case "codex":
      return path.join(codexHome, "skills", skillName);
    case "claude-code":
      return path.join(home, ".claude", "skills", skillName);
    case "workbuddy":
      return path.join(home, ".workbuddy-ai", "skills", skillName);
  }
}

function sourceTargetError(): never {
  throw new Error("Skill target is outside the configured user-level Agent directory");
}

function assertUserTarget(
  target: string,
  agent: AgentId,
  runtime: SkillInstallerRuntime,
): void {
  const parent =
    agent === "codex"
      ? path.resolve(
          runtime.environment.CODEX_HOME ?? path.join(runtime.home, ".codex"),
          "skills",
        )
      : path.resolve(
          runtime.home,
          agent === "claude-code" ? ".claude/skills" : ".workbuddy-ai/skills",
        );
  if (path.dirname(target) !== parent || path.basename(target) !== skillName)
    sourceTargetError();
}

class SkillTargetLeaseError extends Error {}

async function withTargetLease<T>(
  runtime: SkillInstallerRuntime,
  target: string,
  operation: () => Promise<T>,
  warn: (warning: SkillOperationWarning) => void,
): Promise<T> {
  await mkdir(path.dirname(target), { recursive: true });
  let release: () => Promise<void>;
  try {
    const leasePath = path.join(path.dirname(target), `.${skillName}.lease`);
    release = runtime.acquireLease
      ? await runtime.acquireLease(leasePath)
      : await lock(leasePath, {
          realpath: false,
          stale: 10_000,
          update: 2_000,
          retries: { retries: 100, factor: 1, minTimeout: 10, maxTimeout: 10 },
        });
  } catch {
    throw new SkillTargetLeaseError();
  }
  try {
    return await operation();
  } finally {
    await release().catch((error: unknown) => {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      warn({
        code: "CLEANUP_FAILED",
        stage: "target_lease_release",
        retryable: false,
        ...(typeof code === "string" ? { filesystem_code: code } : {}),
      });
    });
  }
}

async function exists(location: string): Promise<boolean> {
  try {
    await lstat(location);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function moveTarget(
  runtime: SkillInstallerRuntime,
  from: string,
  to: string,
): Promise<void> {
  if (runtime.filesystem?.rename) return runtime.filesystem.rename(from, to);
  await rename(from, to);
}

async function removeTarget(
  runtime: SkillInstallerRuntime,
  target: string,
): Promise<void> {
  if (runtime.filesystem?.remove) return runtime.filesystem.remove(target);
  await rm(target, { recursive: true, force: true });
}

function sameManagedSkill(left: ManagedSkill | null, right: ManagedSkill): boolean {
  return (
    left?.agent === right.agent &&
    left.target === right.target &&
    left.fingerprint === right.fingerprint &&
    left.version === right.version &&
    left.backupPath === right.backupPath
  );
}

type UninstallRecovery = "restored" | "incomplete" | "active-unmanaged";

async function deactivateUnmanagedTarget(input: {
  runtime: SkillInstallerRuntime;
  target: string;
  removed: string;
}): Promise<Exclude<UninstallRecovery, "restored">> {
  try {
    await moveTarget(input.runtime, input.target, input.removed);
  } catch {
    return "active-unmanaged";
  }
  return (await exists(input.target)) ? "active-unmanaged" : "incomplete";
}

async function recoverUninstall(input: {
  runtime: SkillInstallerRuntime;
  agent: AgentId;
  target: string;
  removed: string;
  managed: ManagedSkill;
}): Promise<UninstallRecovery> {
  try {
    await moveTarget(input.runtime, input.removed, input.target);
  } catch {
    return "incomplete";
  }
  if (!(await exists(input.target))) return "incomplete";
  try {
    await validateBundle(input.target, input.agent);
    if ((await fingerprintDirectory(input.target)) !== input.managed.fingerprint) {
      return deactivateUnmanagedTarget(input);
    }
  } catch {
    return deactivateUnmanagedTarget(input);
  }
  try {
    const current = await input.runtime.state.getManagedSkill(
      input.agent,
      input.target,
    );
    if (sameManagedSkill(current, input.managed)) return "restored";
    await input.runtime.state.saveManagedSkill(input.managed);
    const restored = await input.runtime.state.getManagedSkill(
      input.agent,
      input.target,
    );
    if (sameManagedSkill(restored, input.managed)) return "restored";
  } catch {
    // Keep the state from pointing to an active target when persistence recovery fails.
  }
  return deactivateUnmanagedTarget(input);
}

function digest(value: Buffer): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

function parseManifest(raw: string): SkillManifest {
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("invalid manifest");
  const manifest = value as Record<string, unknown>;
  if (
    manifest.schema !== 1 ||
    manifest.name !== skillName ||
    manifest.package !== packageName ||
    typeof manifest.packageVersion !== "string" ||
    !manifest.packageVersion ||
    typeof manifest.bundleDigest !== "string" ||
    !/^sha256:[a-f0-9]{64}$/u.test(manifest.bundleDigest) ||
    (!agents.includes(manifest.agent as AgentId) && manifest.agent !== "template")
  ) {
    throw new Error("invalid manifest");
  }
  return manifest as unknown as SkillManifest;
}

async function validateBundle(
  bundle: string,
  expectedAgent: AgentId | "template",
): Promise<SkillManifest> {
  const [rawManifest, runtime] = await Promise.all([
    readFile(path.join(bundle, "manifest.json"), "utf8"),
    readFile(path.join(bundle, "scripts", "sag-knowledge.cjs")),
  ]);
  const manifest = parseManifest(rawManifest);
  if (manifest.agent !== expectedAgent || manifest.bundleDigest !== digest(runtime)) {
    throw new Error("invalid Skill bundle");
  }
  await Promise.all(requiredFiles.map((file) => readFile(path.join(bundle, file))));
  return manifest;
}

async function fingerprintDirectory(root: string, relative = ""): Promise<string> {
  const hash = createHash("sha256");
  async function visit(nested = ""): Promise<void> {
    const entries = await readdir(path.join(root, nested), { withFileTypes: true });
    for (const entry of entries.sort((left, right) =>
      left.name.localeCompare(right.name),
    )) {
      const entryPath = path.join(nested, entry.name);
      if (entry.isDirectory()) {
        hash.update(`directory:${entryPath}\n`);
        await visit(entryPath);
      } else if (entry.isFile()) {
        hash.update(`file:${entryPath}\n`);
        hash.update(await readFile(path.join(root, entryPath)));
      } else {
        throw new Error("unsupported Skill file");
      }
    }
  }
  await visit(relative);
  return `sha256:${hash.digest("hex")}`;
}

function sibling(target: string, suffix: "tmp" | "backup" | "remove"): string {
  return path.join(path.dirname(target), `.${skillName}.${suffix}-${randomUUID()}`);
}

async function restore(input: {
  readonly runtime: SkillInstallerRuntime;
  readonly target: string;
  readonly temporary: string;
  readonly backup?: string;
  readonly hadTarget: boolean;
  readonly replacementFingerprint?: string;
}): Promise<boolean> {
  let recovered = true;
  try {
    await removeTarget(input.runtime, input.temporary);
  } catch {
    recovered = false;
  }
  const targetMatchesReplacement = async (): Promise<boolean> => {
    if (!input.replacementFingerprint || !(await exists(input.target))) return false;
    try {
      return (
        (await fingerprintDirectory(input.target)) === input.replacementFingerprint
      );
    } catch {
      return false;
    }
  };
  if (input.backup && (await exists(input.backup))) {
    if (await exists(input.target)) {
      if (!(await targetMatchesReplacement())) return false;
      try {
        await removeTarget(input.runtime, input.target);
      } catch {
        return false;
      }
    }
    try {
      await moveTarget(input.runtime, input.backup, input.target);
    } catch {
      return false;
    }
  } else if (!input.hadTarget && (await exists(input.target))) {
    if (!(await targetMatchesReplacement())) return false;
    try {
      await removeTarget(input.runtime, input.target);
    } catch {
      return false;
    }
  }
  return recovered;
}

async function inspectOne(
  runtime: SkillInstallerRuntime,
  agent: AgentId,
  inspectExplicitTarget = false,
): Promise<SkillTargetReport> {
  const target = skillTargetPath(agent, runtime);
  assertUserTarget(target, agent, runtime);
  if (!inspectExplicitTarget && !(await isSkillTargetAvailable(runtime, agent))) {
    return { agent, target, status: "unavailable", message: "Agent is not installed." };
  }
  const managed = await runtime.state.getManagedSkill(agent, target);
  if (!(await exists(target))) {
    return managed
      ? {
          agent,
          target,
          status: "drifted",
          code: "INSTALL_TARGET_CONFLICT",
          message: "Managed Skill directory is missing.",
        }
      : { agent, target, status: "missing", message: "Skill is not installed." };
  }
  if (!managed) {
    return {
      agent,
      target,
      status: "unmanaged",
      code: "INSTALL_TARGET_CONFLICT",
      message: "Existing Skill directory is not managed by SAG CLI.",
    };
  }
  try {
    const manifest = await validateBundle(target, agent);
    const fingerprint = await fingerprintDirectory(target);
    if (
      managed.fingerprint !== fingerprint ||
      managed.version !== manifest.packageVersion
    ) {
      return {
        agent,
        target,
        status: "drifted",
        code: "INSTALL_TARGET_CONFLICT",
        message: "Managed Skill directory has changed outside SAG CLI.",
      };
    }
    return {
      agent,
      target,
      status: "installed",
      version: manifest.packageVersion,
      package: manifest.package,
      message: "Managed Skill is installed.",
    };
  } catch {
    return {
      agent,
      target,
      status: "drifted",
      code: "INSTALL_TARGET_CONFLICT",
      message: "Managed Skill directory has changed outside SAG CLI.",
    };
  }
}

async function isSkillTargetAvailable(
  runtime: SkillInstallerRuntime,
  agent: AgentId,
): Promise<boolean> {
  return (
    (await runtime.agents[agent].installed()) ||
    (await isAgentSkillInstallationAvailable(
      path.dirname(path.dirname(skillTargetPath(agent, runtime))),
    ))
  );
}

async function activeAgents(
  runtime: SkillInstallerRuntime,
  selected: readonly AgentId[] | undefined,
): Promise<readonly AgentId[]> {
  const choices = uniqueAgents(selected);
  if (selected) return choices;
  const installed = await Promise.all(
    choices.map(async (agent) => ({
      agent,
      installed: await isSkillTargetAvailable(runtime, agent),
    })),
  );
  return installed.filter((choice) => choice.installed).map((choice) => choice.agent);
}

async function requireConfirmation(
  runtime: SkillInstallerRuntime,
  selection: SkillTargetSelection,
  action: string,
): Promise<boolean> {
  if (selection.yes) return true;
  return (await runtime.confirm?.(`${action} SAG Knowledge Skill?`)) ?? false;
}

export async function inspectSkillTargets(
  runtime: SkillInstallerRuntime,
  input: Pick<SkillTargetSelection, "agents">,
): Promise<SkillTargetsReport> {
  const source = await validateBundle(
    runtime.bundlePath ?? bundledSkillPath(),
    "template",
  );
  const selected = input.agents ? uniqueAgents(input.agents) : agents;
  const targets = await Promise.all(
    selected.map((agent) => inspectOne(runtime, agent, input.agents !== undefined)),
  );
  return {
    package: source.package,
    version: source.packageVersion,
    targets,
    completedWithErrors: targets.some((target) => target.status === "drifted"),
  };
}

export async function installSkillTargets(
  runtime: SkillInstallerRuntime,
  input: SkillTargetSelection,
): Promise<SkillTargetsReport> {
  const warnings: SkillOperationWarning[] = [];
  if (input.update && !runtime.resolveLatestBundle) {
    throw new CliError(
      "DEPENDENCY_MISSING",
      "Unable to resolve @latest Skill package",
      {
        exitCode: exitCodes.dependencyMissing,
        hint: "Run this update through `npx @zleap-ai/sag-cli@latest` or restore npm access.",
      },
    );
  }
  const resolved = input.update ? await runtime.resolveLatestBundle?.() : undefined;
  const sourcePath = resolved?.bundlePath ?? runtime.bundlePath ?? bundledSkillPath();
  const source = await validateBundle(sourcePath, "template");
  const selected = await activeAgents(runtime, input.agents);
  if (selected.length === 0) {
    const report: SkillTargetsReport = {
      package: source.package,
      version: source.packageVersion,
      targets: agents.map((agent) => ({
        agent,
        target: skillTargetPath(agent, runtime),
        status: "unavailable" as const,
        message: "No supported Agent was detected on this device.",
      })),
      completedWithErrors: true,
      warnings,
    };
    await cleanupResolvedBundle(resolved, warnings);
    return report;
  }
  if (!(await requireConfirmation(runtime, input, "Install"))) {
    const report: SkillTargetsReport = {
      package: source.package,
      version: source.packageVersion,
      targets: selected.map((agent) => ({
        agent,
        target: skillTargetPath(agent, runtime),
        status: "skipped",
        message: "Installation was not confirmed.",
      })),
      completedWithErrors: false,
      warnings,
    };
    await cleanupResolvedBundle(resolved, warnings);
    return report;
  }

  const targets: SkillTargetReport[] = [];
  try {
    for (const agent of selected) {
      const target = skillTargetPath(agent, runtime);
      assertUserTarget(target, agent, runtime);
      try {
        targets.push(
          await withTargetLease(
            runtime,
            target,
            async () => {
              const inspection = await inspectOne(
                runtime,
                agent,
                input.agents !== undefined,
              );
              if (
                inspection.status === "installed" &&
                inspection.version === source.packageVersion
              ) {
                return {
                  ...inspection,
                  status: "skipped" as const,
                  message: "Managed Skill is already current.",
                };
              }
              if (
                inspection.status === "unmanaged" ||
                inspection.status === "drifted"
              ) {
                return { ...inspection, status: "conflict" as const };
              }
              if (inspection.status === "unavailable") return inspection;

              const temporary = sibling(target, "tmp");
              const hadTarget = inspection.status === "installed";
              let backup: string | undefined;
              let replacementFingerprint: string | undefined;
              try {
                await cp(sourcePath, temporary, {
                  recursive: true,
                  errorOnExist: true,
                  force: false,
                });
                const temporaryManifestPath = path.join(temporary, "manifest.json");
                const temporaryManifest = await validateBundle(temporary, "template");
                await writeFile(
                  temporaryManifestPath,
                  `${JSON.stringify({ ...temporaryManifest, agent }, null, 2)}\n`,
                  "utf8",
                );
                await validateBundle(temporary, agent);
                replacementFingerprint = await fingerprintDirectory(temporary);
                await runtime.agents[agent].installSkill?.();
                if (hadTarget) {
                  backup = sibling(target, "backup");
                  await moveTarget(runtime, target, backup);
                }
                await moveTarget(runtime, temporary, target);
                if ((await fingerprintDirectory(target)) !== replacementFingerprint) {
                  throw new Error("Skill target changed during installation");
                }
                const managed: ManagedSkill = {
                  agent,
                  target,
                  version: source.packageVersion,
                  fingerprint: replacementFingerprint,
                  ...(backup ? { backupPath: backup } : {}),
                };
                await runtime.state.saveManagedSkill(managed);
                return {
                  agent,
                  target,
                  status: hadTarget ? "updated" : "created",
                  version: source.packageVersion,
                  package: source.package,
                  message: "Skill installed.",
                };
              } catch {
                const restored = await restore({
                  runtime,
                  target,
                  temporary,
                  ...(backup ? { backup } : {}),
                  hadTarget,
                  ...(replacementFingerprint ? { replacementFingerprint } : {}),
                }).catch(() => false);
                return {
                  agent,
                  target,
                  status: "failed",
                  message: restored
                    ? "Skill installation failed and this target was restored."
                    : "Skill installation failed and recovery was incomplete.",
                };
              }
            },
            (warning) => warnings.push(warning),
          ),
        );
        warnings.push(...(runtime.state.consumeWarnings?.() ?? []));
      } catch (error) {
        if (!(error instanceof SkillTargetLeaseError)) throw error;
        targets.push({
          agent,
          target,
          status: "conflict",
          code: "INSTALL_TARGET_CONFLICT",
          message:
            "Skill target is busy; wait for the active SAG CLI operation and retry.",
        });
      }
    }
    return {
      package: source.package,
      version: source.packageVersion,
      targets,
      warnings,
      completedWithErrors: targets.some((target) =>
        ["failed", "conflict"].includes(target.status),
      ),
    };
  } finally {
    await cleanupResolvedBundle(resolved, warnings);
  }
}

export async function uninstallSkillTargets(
  runtime: SkillInstallerRuntime,
  input: SkillTargetSelection,
): Promise<SkillTargetsReport> {
  const warnings: SkillOperationWarning[] = [];
  const source = await validateBundle(
    runtime.bundlePath ?? bundledSkillPath(),
    "template",
  );
  const selected = await activeAgents(runtime, input.agents);
  if (!(await requireConfirmation(runtime, input, "Uninstall"))) {
    return {
      package: source.package,
      version: source.packageVersion,
      targets: selected.map((agent) => ({
        agent,
        target: skillTargetPath(agent, runtime),
        status: "skipped",
        message: "Uninstall was not confirmed.",
      })),
      completedWithErrors: false,
    };
  }
  const targets: SkillTargetReport[] = [];
  for (const agent of selected) {
    const target = skillTargetPath(agent, runtime);
    assertUserTarget(target, agent, runtime);
    try {
      targets.push(
        await withTargetLease(
          runtime,
          target,
          async () => {
            const inspection = await inspectOne(
              runtime,
              agent,
              input.agents !== undefined,
            );
            if (inspection.status === "missing") return inspection;
            if (inspection.status !== "installed") {
              return {
                ...inspection,
                status: "conflict" as const,
                code: "INSTALL_TARGET_CONFLICT" as const,
              };
            }
            const removed = sibling(inspection.target, "remove");
            const managed = await runtime.state.getManagedSkill(
              agent,
              inspection.target,
            );
            try {
              await moveTarget(runtime, inspection.target, removed);
              await runtime.state.deleteManagedSkill(agent, inspection.target);
              await removeTarget(runtime, removed);
              return {
                agent,
                target: inspection.target,
                status: "removed" as const,
                ...(inspection.version ? { version: inspection.version } : {}),
                package: source.package,
                message: "Managed Skill was removed.",
              };
            } catch {
              const recovery =
                managed && (await exists(removed))
                  ? await recoverUninstall({
                      runtime,
                      agent,
                      target: inspection.target,
                      removed,
                      managed,
                    })
                  : "incomplete";
              return {
                agent,
                target: inspection.target,
                status: "failed" as const,
                message:
                  recovery === "restored"
                    ? "Skill uninstall failed; target and managed state were restored."
                    : recovery === "active-unmanaged"
                      ? "Skill uninstall failed; recovery is incomplete and the active target is unmanaged."
                      : "Skill uninstall failed and recovery was incomplete.",
              };
            }
          },
          (warning) => warnings.push(warning),
        ),
      );
      warnings.push(...(runtime.state.consumeWarnings?.() ?? []));
    } catch (error) {
      if (!(error instanceof SkillTargetLeaseError)) throw error;
      targets.push({
        agent,
        target,
        status: "conflict",
        code: "INSTALL_TARGET_CONFLICT",
        message:
          "Skill target is busy; wait for the active SAG CLI operation and retry.",
      });
    }
  }
  return {
    package: source.package,
    version: source.packageVersion,
    targets,
    warnings,
    completedWithErrors: targets.some((target) =>
      ["failed", "conflict"].includes(target.status),
    ),
  };
}

export const skillInstallerExitCode = exitCodes.configConflict;
