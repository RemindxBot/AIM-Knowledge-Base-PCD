import { createHash } from "node:crypto";
import { cp, lstat, mkdir, readFile, readdir, rename, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

import type { AgentId } from "../../../../shared/agents/adapter.js";
import { CliError, exitCodes } from "../../../../shared/cli/errors.js";
import type { StageResult } from "../connection/model.js";

const skillName = "sag-mcp";
const skillDescription =
  "Use connected enterprise SAG MCP servers to search, read, and manage authorized knowledge.";
const requiredReferences = [
  "references/cli-reference.md",
  "references/tool-safety.md",
] as const;

export interface SkillPathOptions {
  home: string;
  CODEX_HOME?: string | undefined;
}

export interface EnterpriseMcpSkillManagedState {
  id: string;
  fingerprint: string;
  backupPath: string;
  updatedAt: string;
}

export interface EnterpriseMcpSkillManagedStateStore {
  getSkill(id: string): Promise<EnterpriseMcpSkillManagedState | null>;
  setSkill(skill: EnterpriseMcpSkillManagedState): Promise<unknown>;
  deleteSkill(id: string): Promise<unknown>;
}

export interface EnterpriseMcpSkillRuntime {
  home: string;
  environment: { CODEX_HOME?: string | undefined };
  managed: EnterpriseMcpSkillManagedStateStore;
  now: () => Date;
  bundlePath?: string | undefined;
}

export interface EnterpriseMcpSkillInput extends EnterpriseMcpSkillRuntime {
  agent: AgentId;
}

export interface UninstallEnterpriseSkillInput extends EnterpriseMcpSkillInput {
  force: boolean;
}

export interface EnterpriseMcpSkillInspection {
  agent: AgentId;
  target: string;
  managed: boolean;
  installed: boolean;
  drifted: boolean;
}

export function skillTarget(agent: AgentId, options: SkillPathOptions): string {
  switch (agent) {
    case "codex":
      return path.join(
        options.CODEX_HOME || path.join(options.home, ".codex"),
        "skills",
        skillName,
      );
    case "claude-code":
      return path.join(options.home, ".claude", "skills", skillName);
    case "workbuddy":
      return path.join(options.home, ".workbuddy-ai", "skills", skillName);
  }
}

function managedSkillId(agent: AgentId): string {
  return `${agent === "workbuddy" ? "workbuddy-ai" : agent}:${skillName}`;
}

function bundledSkillPath(): string {
  const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
  const packageRoot =
    path.basename(moduleDirectory) === "dist"
      ? path.dirname(moduleDirectory)
      : path.resolve(moduleDirectory, "../../../../..");
  return path.join(packageRoot, "skills", skillName);
}

function timestamp(now: Date): string {
  return now.toISOString().replace(/[-:.]/gu, "");
}

function siblingPath(
  target: string,
  prefix: "tmp" | "backup" | "remove",
  now: Date,
): string {
  return path.join(
    path.dirname(target),
    `${path.basename(target)}.${prefix}-${timestamp(now)}-${process.pid}`,
  );
}

async function exists(target: string): Promise<boolean> {
  try {
    await lstat(target);
    return true;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw cause;
  }
}

async function validateSkillBundle(bundlePath: string): Promise<void> {
  const skill = await readFile(path.join(bundlePath, "SKILL.md"), "utf8");
  const lines = skill.split(/\r?\n/u);
  const lineCount = skill.endsWith("\n") ? lines.length - 1 : lines.length;
  if (
    lineCount >= 100 ||
    lines[0] !== "---" ||
    lines[1] !== `name: ${skillName}` ||
    lines[2] !== `description: ${skillDescription}` ||
    lines[3] !== "---"
  ) {
    throw new Error("随包发布的 SAG MCP Skill frontmatter 无效。");
  }
  for (const reference of requiredReferences) {
    await readFile(path.join(bundlePath, reference), "utf8");
    if (!skill.includes(`(${reference})`)) {
      throw new Error(`随包发布的 SAG MCP Skill 未引用 ${reference}。`);
    }
  }
}

async function updateDirectoryFingerprint(
  hash: ReturnType<typeof createHash>,
  root: string,
  relative = "",
): Promise<void> {
  const current = path.join(root, relative);
  const entries = await readdir(current, { withFileTypes: true });
  for (const entry of entries.sort((left, right) =>
    left.name.localeCompare(right.name),
  )) {
    const entryRelative = path.join(relative, entry.name);
    if (entry.isDirectory()) {
      hash.update(`directory:${entryRelative}\n`);
      await updateDirectoryFingerprint(hash, root, entryRelative);
      continue;
    }
    if (!entry.isFile()) {
      throw new Error("SAG MCP Skill 包含不支持的文件。");
    }
    hash.update(`file:${entryRelative}\n`);
    hash.update(await readFile(path.join(root, entryRelative)));
  }
}

async function fingerprintSkillBundle(bundlePath: string): Promise<string> {
  await validateSkillBundle(bundlePath);
  const hash = createHash("sha256");
  await updateDirectoryFingerprint(hash, bundlePath);
  return `sha256:${hash.digest("hex")}`;
}

function success(
  target: AgentId,
  status: Extract<StageResult["status"], "created" | "updated">,
): StageResult {
  return {
    stage: "skill",
    target,
    ok: true,
    status,
    message: "企业 SAG MCP Skill 已安装。",
  };
}

function failed(target: AgentId): StageResult {
  return {
    stage: "skill",
    target,
    ok: false,
    status: "failed",
    code: "INTERNAL_ERROR",
    message: "企业 SAG MCP Skill 安装失败，已恢复原有 Skill。",
  };
}

function conflict(message: string): CliError {
  return new CliError("CONFIG_CONFLICT", message, {
    exitCode: exitCodes.configConflict,
    hint: "请检查 SAG MCP Skill 后重试。",
  });
}

async function restoreTarget(input: {
  target: string;
  hadTarget: boolean;
  targetMutated: boolean;
  backupPath: string | null;
  temporaryPath: string;
}): Promise<void> {
  await rm(input.temporaryPath, { recursive: true, force: true }).catch(
    () => undefined,
  );
  if (!input.targetMutated) return;
  if (input.hadTarget && input.backupPath && (await exists(input.backupPath))) {
    await rm(input.target, { recursive: true, force: true });
    await rename(input.backupPath, input.target);
    return;
  }
  if (!input.hadTarget) {
    await rm(input.target, { recursive: true, force: true });
  }
}

export async function installEnterpriseSkill(
  input: EnterpriseMcpSkillInput,
): Promise<StageResult> {
  const target = skillTarget(input.agent, {
    home: input.home,
    CODEX_HOME: input.environment.CODEX_HOME,
  });
  const bundlePath = input.bundlePath ?? bundledSkillPath();
  const temporaryPath = siblingPath(target, "tmp", input.now());
  let backupPath: string | null = null;
  let hadTarget = false;
  let targetMutated = false;

  try {
    hadTarget = await exists(target);
    await validateSkillBundle(bundlePath);
    await mkdir(path.dirname(target), { recursive: true });
    await cp(bundlePath, temporaryPath, {
      recursive: true,
      errorOnExist: true,
      force: false,
    });
    await validateSkillBundle(temporaryPath);
    if (hadTarget) {
      backupPath = siblingPath(target, "backup", input.now());
      await rename(target, backupPath);
      targetMutated = true;
    }
    await rename(temporaryPath, target);
    targetMutated = true;
    const fingerprint = await fingerprintSkillBundle(target);
    await input.managed.setSkill({
      id: managedSkillId(input.agent),
      fingerprint,
      backupPath: backupPath ?? siblingPath(target, "backup", input.now()),
      updatedAt: input.now().toISOString(),
    });
    return success(input.agent, hadTarget ? "updated" : "created");
  } catch {
    await restoreTarget({
      target,
      hadTarget,
      targetMutated,
      backupPath,
      temporaryPath,
    }).catch(() => undefined);
    return failed(input.agent);
  }
}

export async function inspectEnterpriseSkill(
  input: EnterpriseMcpSkillInput,
): Promise<EnterpriseMcpSkillInspection> {
  const target = skillTarget(input.agent, {
    home: input.home,
    CODEX_HOME: input.environment.CODEX_HOME,
  });
  const [managed, installed] = await Promise.all([
    input.managed.getSkill(managedSkillId(input.agent)),
    exists(target),
  ]);
  let fingerprint: string | null = null;
  if (installed) {
    fingerprint = await fingerprintSkillBundle(target).catch(() => null);
  }
  return {
    agent: input.agent,
    target,
    managed: Boolean(managed),
    installed,
    drifted: Boolean(managed && (!fingerprint || managed.fingerprint !== fingerprint)),
  };
}

export async function uninstallEnterpriseSkill(
  input: UninstallEnterpriseSkillInput,
): Promise<StageResult> {
  const target = skillTarget(input.agent, {
    home: input.home,
    CODEX_HOME: input.environment.CODEX_HOME,
  });
  const state = await input.managed.getSkill(managedSkillId(input.agent));
  const installed = await exists(target);
  const fingerprint = installed
    ? await fingerprintSkillBundle(target).catch(() => null)
    : null;

  if (!input.force) {
    if (!state || !fingerprint || state.fingerprint !== fingerprint) {
      throw conflict("受 SAG CLI 管理的 SAG MCP Skill 已被外部修改。");
    }
    const removedPath = siblingPath(target, "remove", input.now());
    await rename(target, removedPath);
    try {
      await input.managed.deleteSkill(state.id);
    } catch (cause) {
      await rename(removedPath, target);
      throw cause;
    }
    await rm(removedPath, { recursive: true, force: true }).catch(() => undefined);
    return {
      stage: "skill",
      target: input.agent,
      ok: true,
      status: "updated",
      message: "企业 SAG MCP Skill 已移除。",
    };
  }

  if (!installed) {
    throw conflict("没有可移除的 SAG MCP Skill。");
  }
  const backupPath = siblingPath(target, "backup", input.now());
  await rename(target, backupPath);
  try {
    await input.managed.deleteSkill(managedSkillId(input.agent));
  } catch (cause) {
    await rename(backupPath, target).catch(() => undefined);
    throw cause;
  }
  return {
    stage: "skill",
    target: input.agent,
    ok: true,
    status: "updated",
    message: "企业 SAG MCP Skill 已备份后强制移除。",
  };
}
