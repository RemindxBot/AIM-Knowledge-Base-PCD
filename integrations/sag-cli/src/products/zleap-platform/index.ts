import type { CliCommandTopology } from "../../shared/cli/topology.js";
import {
  registerKnowledgeSkillInstallationCommands,
  registerKnowledgeSkillPreparationCommand,
  registerKnowledgeSkillRuntimeCommands,
  type InstallableKnowledgeSkillRuntime,
} from "./knowledge-skill/index.js";
import { ensureKnowledgeSkillCommand } from "./knowledge-skill/runtime-commands/register-runtime.js";
import { registerEnterpriseMcpCommands } from "./mcp-connection/commands/register.js";
import type { EnterpriseMcpRuntime } from "./mcp-connection/runtime.js";

export interface ZleapPlatformRuntime {
  readonly mcp: EnterpriseMcpRuntime;
  readonly knowledgeSkill: InstallableKnowledgeSkillRuntime;
}

export function registerZleapPlatformCommands(
  topology: CliCommandTopology,
  runtime: ZleapPlatformRuntime,
): void {
  registerEnterpriseMcpCommands(topology, runtime.mcp);
  registerKnowledgeSkillRuntimeCommands(topology.program, runtime.knowledgeSkill, {
    browserAuthorization: "enabled",
  });
  if (runtime.knowledgeSkill.preparation) {
    registerKnowledgeSkillPreparationCommand(
      ensureKnowledgeSkillCommand(topology.program),
      runtime.knowledgeSkill.preparation,
    );
  }
  if (runtime.knowledgeSkill.installation) {
    registerKnowledgeSkillInstallationCommands(
      ensureKnowledgeSkillCommand(topology.program),
      runtime.knowledgeSkill.installation,
    );
  }
}

export {
  commandOutputIsNdjson,
  KnowledgeSkillInstallationPresenter,
  KnowledgeSkillPresenter,
  normalizeSkillOrigin,
  ReportedSkillOutcome,
  ReportedSkillTargetFailure,
  registerKnowledgeSkillInstallationCommands,
  registerKnowledgeSkillPreparationCommand,
  registerKnowledgeSkillRuntimeCommands,
  skillData,
  skillEvent,
  SkillAccountConfigStore,
  SkillError,
  SkillStateStore,
  createWorkBuddySkillTarget,
  isWorkBuddySkillInstallationAvailable,
} from "./knowledge-skill/index.js";
export type {
  KnowledgeSkillRuntime,
  InstallableKnowledgeSkillRuntime,
  SkillAccountAuthRuntime,
  SkillAccountKnowledgeRuntime,
  SkillAccountUploadRuntime,
  SkillInstallerRuntime,
  SkillPackagePreparationRuntime,
  SkillKnowledgeClient,
  SkillKnowledgeClientOptions,
  SkillRecentDocument,
  SkillRecentDocumentDirectory,
  SkillRecentDocumentQuery,
  SkillTargetsReport,
} from "./knowledge-skill/index.js";
export {
  defaultSkillAccountConfigPath,
  defaultSkillStatePath,
} from "./knowledge-skill/paths.js";
export { toSkillErrorCode } from "./knowledge-skill/errors.js";

export {
  parseEnterpriseAgent,
  registerEnterpriseMcpCommands,
} from "./mcp-connection/commands/register.js";
export { readInteractiveMcpJson } from "./mcp-connection/commands/interactive-input.js";
export { EnterpriseMcpManagedStateStore } from "./mcp-connection/agent-integration/managed-state.js";
export { EnterpriseMcpConnectionStore } from "./mcp-connection/connection/store.js";
export {
  defaultEnterpriseMcpConnectionsPath,
  defaultEnterpriseMcpCredentialsPath,
  defaultEnterpriseMcpManagedStatePath,
} from "./mcp-connection/connection/paths.js";
export { FileCredentialStore } from "./mcp-connection/connection/file-credential-store.js";
export { createEnterpriseKeychainCredentialStore } from "./mcp-connection/connection/keychain-credential-store.js";
export { EnterpriseMcpVerifier } from "./mcp-connection/connection/enterprise-mcp-verifier.js";
export type { EnterpriseMcpRuntime } from "./mcp-connection/runtime.js";
export type {
  EnterpriseMcpCollisionAction,
  EnterpriseMcpCollisionChoice,
  EnterpriseMcpConnectRuntime,
  EnterpriseMcpServerChoice,
} from "./mcp-connection/service.js";
