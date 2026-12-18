import { registerFolderCommands } from "./register-folders.js";
import { registerFileCommands } from "./register-files.js";
import type { Command } from "commander";

import { CliError, exitCodes } from "../../../../shared/cli/errors.js";
import {
  authorizeSkillAccount,
  logoutSkillAccount,
} from "../authentication/account-auth.js";
import { normalizeSkillOrigin } from "../authentication/account-config.js";
import {
  askSkillAccountKnowledge,
  createSkillAccountDocumentPreviewLink,
  deleteSkillAccountDocument,
  listSkillAccountDocuments,
  listSkillAccountKnowledgeBases,
  listSkillAccountRecentDocuments,
  renameSkillAccountDocument,
} from "../knowledge/account-knowledge.js";
import type { KnowledgeSkillRuntime } from "../runtime.js";
import {
  inspectSkillAccountUpload,
  uploadSkillAccountPaths,
} from "../upload/account-upload.js";

function parsePositiveInteger(value: string): number {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new CliError("INVALID_ARGUMENT", "参数必须是正整数", {
      exitCode: exitCodes.invalidArgument,
    });
  }
  return parsed;
}

function parseNonNegativeInteger(value: string): number {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new CliError("INVALID_ARGUMENT", "参数必须是非负整数", {
      exitCode: exitCodes.invalidArgument,
    });
  }
  return parsed;
}

function parseBoundedInteger(
  value: string,
  option: string,
  minimum: number,
  maximum: number,
): number {
  if (!/^\d+$/u.test(value)) {
    throw new CliError("INVALID_ARGUMENT", `${option} 必须是整数`, {
      exitCode: exitCodes.invalidArgument,
    });
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new CliError(
      "INVALID_ARGUMENT",
      `${option} 必须在 ${minimum} 到 ${maximum} 之间`,
      { exitCode: exitCodes.invalidArgument },
    );
  }
  return parsed;
}

function parseRecentActivity(value: string): "new" | "changed" {
  if (value === "new" || value === "changed") return value;
  throw new CliError("INVALID_ARGUMENT", "activity 必须是 new 或 changed", {
    exitCode: exitCodes.invalidArgument,
  });
}

export function ensureKnowledgeSkillCommand(program: Command): Command {
  const existing = program.commands.find((command) => command.name() === "skill");
  return (
    existing ??
    program.command("skill").description("Install and manage the SAG Knowledge Skill")
  );
}

export function registerKnowledgeSkillRuntimeCommands(
  program: Command,
  runtime: KnowledgeSkillRuntime,
  options: Readonly<{ browserAuthorization: "enabled" | "disabled" }>,
): void {
  const skill = ensureKnowledgeSkillCommand(program);
  registerFileCommands(skill, runtime);
  const auth = skill.command("auth").description("Authorize one SAG account Origin");
  auth
    .command("paste-token")
    .description("Save an Open Link token for one SAG Origin")
    .requiredOption("--origin <origin>", "Full SAG HTTP or HTTPS Origin")
    .requiredOption("--token <token>", "Open Link token provided by an administrator")
    .action(async (options: { origin: string; token: string }) => {
      await runtime.account.config.saveLinkToken(options.origin, options.token);
      runtime.account.presenter.emit({
        origin: normalizeSkillOrigin(options.origin),
        authorized: true,
        method: "open_link",
      });
    });

  if (options.browserAuthorization === "enabled") {
    auth
      .command("login")
      .description("Open browser approval and authorize the current SAG account")
      .option("--origin <origin>", "Full SAG HTTP or HTTPS Origin")
      .action(async (commandOptions: { origin?: string }) => {
        const origin = await runtime.account.resolveOrigin(commandOptions.origin, true);
        runtime.account.presenter.emit(
          await authorizeSkillAccount(runtime.account.auth, origin),
        );
      });
  }

  auth
    .command("status")
    .description("Inspect the saved SAG account authorization")
    .option("--origin <origin>", "Full SAG HTTP or HTTPS Origin")
    .action(async (options: { origin?: string }) => {
      const origin = await runtime.account.resolveOrigin(options.origin);
      const authorization = await runtime.account.config.getAuthorization(origin);
      runtime.account.presenter.emit({
        authenticated: Boolean(authorization),
        origin,
        ...(authorization && "kind" in authorization
          ? { method: "open_link" }
          : authorization
            ? { method: "browser", user: authorization.user }
            : {}),
      });
    });

  auth
    .command("logout")
    .description("Revoke and remove the saved SAG account authorization")
    .option("--origin <origin>", "Full SAG HTTP or HTTPS Origin")
    .action(async (options: { origin?: string }) => {
      const origin = await runtime.account.resolveOrigin(options.origin);
      const removed = await logoutSkillAccount(runtime.account.auth, origin);
      runtime.account.presenter.emit({ origin, removed });
    });

  const knowledge = skill
    .command("knowledge")
    .description("Use Knowledge Bases available to the authorized SAG account");
  knowledge
    .command("list")
    .description("List Knowledge Bases available to the current SAG account")
    .option("--origin <origin>", "Full SAG HTTP or HTTPS Origin")
    .action(async (options: { origin?: string }) => {
      const origin = await runtime.account.resolveOrigin(options.origin);
      runtime.account.presenter.emit(
        await listSkillAccountKnowledgeBases(runtime.knowledge, origin),
      );
    });
  knowledge
    .command("documents")
    .description("List documents in one exact Knowledge Base")
    .requiredOption(
      "--knowledge-base <id-or-alias-or-name>",
      "Exact Knowledge Base ID, alias, or unique name",
    )
    .option("--origin <origin>", "Full SAG HTTP or HTTPS Origin")
    .action(async (options: { origin?: string; knowledgeBase: string }) => {
      const origin = await runtime.account.resolveOrigin(options.origin);
      runtime.account.presenter.emit(
        await listSkillAccountDocuments(
          runtime.knowledge,
          origin,
          options.knowledgeBase,
        ),
      );
    });
  knowledge
    .command("recent-documents")
    .description("List recently published documents in one exact Knowledge Base")
    .requiredOption(
      "--knowledge-base <id-or-alias-or-name>",
      "Exact Knowledge Base ID, alias, or unique name",
    )
    .option("--origin <origin>", "Full SAG HTTP or HTTPS Origin")
    .option(
      "--days <days>",
      "Rolling UTC window in days (1..365)",
      (value) => parseBoundedInteger(value, "days", 1, 365),
      7,
    )
    .option(
      "--activity <activity>",
      "Recent activity: new or changed",
      parseRecentActivity,
      "new",
    )
    .option(
      "--limit <limit>",
      "Maximum documents to return (1..100)",
      (value) => parseBoundedInteger(value, "limit", 1, 100),
      10,
    )
    .action(
      async (options: {
        origin?: string;
        knowledgeBase: string;
        days: number;
        activity: "new" | "changed";
        limit: number;
      }) => {
        const origin = await runtime.account.resolveOrigin(options.origin);
        runtime.account.presenter.emit(
          await listSkillAccountRecentDocuments(
            runtime.knowledge,
            origin,
            options.knowledgeBase,
            {
              days: options.days,
              activity: options.activity,
              limit: options.limit,
            },
          ),
        );
      },
    );
  knowledge
    .command("preview-link")
    .description("Create a 30-minute link for one published document version")
    .argument("<document-id>", "Exact document ID")
    .requiredOption(
      "--knowledge-base <id-or-alias-or-name>",
      "Exact Knowledge Base ID, alias, or unique name",
    )
    .requiredOption("--document-version-id <id>", "Exact published document version ID")
    .option("--origin <origin>", "Full SAG HTTP or HTTPS Origin")
    .action(
      async (
        documentId: string,
        commandOptions: {
          origin?: string;
          knowledgeBase: string;
          documentVersionId: string;
        },
      ) => {
        const origin = await runtime.account.resolveOrigin(commandOptions.origin);
        runtime.account.presenter.emit(
          await createSkillAccountDocumentPreviewLink(runtime.knowledge, origin, {
            knowledgeBase: commandOptions.knowledgeBase,
            documentId,
            documentVersionId: commandOptions.documentVersionId,
          }),
        );
      },
    );
  knowledge
    .command("ask")
    .description("Ask SAG and relay its answer and citations")
    .argument("<question>", "Question for SAG")
    .option("--origin <origin>", "Full SAG HTTP or HTTPS Origin")
    .option(
      "--knowledge-base <id-or-alias-or-name>",
      "Optional exact Knowledge Base scope; omit for SAG global search",
    )
    .action(
      async (
        question: string,
        options: { origin?: string; knowledgeBase?: string },
      ) => {
        const origin = await runtime.account.resolveOrigin(options.origin);
        runtime.account.presenter.emit(
          await askSkillAccountKnowledge(
            runtime.knowledge,
            origin,
            question,
            options.knowledgeBase,
          ),
        );
      },
    );
  knowledge
    .command("upload")
    .description("Upload regular files or first-level directory documents")
    .argument("<paths...>", "Regular files or directories")
    .requiredOption(
      "--knowledge-base <id-or-alias-or-name>",
      "Confirmed Knowledge Base ID, alias, or unique name",
    )
    .option("--origin <origin>", "Full SAG HTTP or HTTPS Origin")
    .option(
      "--wait <milliseconds>",
      "Use 0 to detach after acceptance",
      parseNonNegativeInteger,
    )
    .option(
      "--overwrite-document-id <document-id>",
      "Existing document ID returned by a duplicate upload conflict",
    )
    .option("--folder-id <folder-id>", "Confirmed destination folder ID")
    .option("--root", "Upload to the Knowledge Base root")
    .option("--yes", "Confirm a multi-file or directory upload")
    .option("--dry-run", "Plan the upload without changing SAG")
    .option("--idempotency-key <key>", "Stable caller-owned batch request key")
    .action(
      async (
        paths: string[],
        options: {
          origin?: string;
          knowledgeBase: string;
          wait?: number;
          overwriteDocumentId?: string;
          folderId?: string;
          root?: boolean;
          yes?: boolean;
          dryRun?: boolean;
          idempotencyKey?: string;
        },
      ) => {
        await uploadSkillAccountPaths(
          runtime.upload,
          () => runtime.account.resolveOrigin(options.origin),
          {
            paths,
            knowledgeBase: options.knowledgeBase,
            confirmed:
              options.yes === true || program.opts<{ yes?: boolean }>().yes === true,
            ...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }),
            ...(options.wait === undefined ? {} : { waitMs: options.wait }),
            ...(options.overwriteDocumentId === undefined
              ? {}
              : { overwriteDocumentId: options.overwriteDocumentId }),
            ...(options.folderId === undefined ? {} : { folderId: options.folderId }),
            ...(options.root === undefined ? {} : { root: options.root }),
            ...(options.idempotencyKey === undefined
              ? {}
              : { idempotencyKey: options.idempotencyKey }),
          },
          runtime.account.presenter,
        );
      },
    );
  knowledge
    .command("upload-status")
    .description("Read upload progress using the returned import ID")
    .argument("<import-id>", "Import ID returned by upload")
    .requiredOption(
      "--knowledge-base <id-or-alias-or-name>",
      "Exact Knowledge Base ID, alias, or unique name",
    )
    .option("--origin <origin>", "Full SAG HTTP or HTTPS Origin")
    .action(
      async (importId: string, options: { origin?: string; knowledgeBase: string }) => {
        const origin = await runtime.account.resolveOrigin(options.origin);
        runtime.account.presenter.emitUploadStatus(
          await inspectSkillAccountUpload(
            runtime.upload,
            origin,
            importId,
            options.knowledgeBase,
          ),
        );
      },
    );
  knowledge
    .command("rename")
    .description("Rename one exact document version")
    .argument("<document-id>", "Exact document ID")
    .requiredOption("--title <title>", "New document title")
    .requiredOption(
      "--expected-version <version>",
      "Current document version",
      parsePositiveInteger,
    )
    .requiredOption(
      "--knowledge-base <id-or-alias-or-name>",
      "Confirmed Knowledge Base ID, alias, or unique name",
    )
    .option("--origin <origin>", "Full SAG HTTP or HTTPS Origin")
    .action(
      async (
        documentId: string,
        options: {
          origin?: string;
          knowledgeBase: string;
          expectedVersion: number;
          title: string;
        },
      ) => {
        const origin = await runtime.account.resolveOrigin(options.origin);
        runtime.account.presenter.emit(
          await renameSkillAccountDocument(runtime.knowledge, origin, {
            knowledgeBase: options.knowledgeBase,
            documentId,
            expectedVersion: options.expectedVersion,
            title: options.title,
          }),
        );
      },
    );
  knowledge
    .command("delete")
    .description("Move one exact document version to the recoverable recycle bin")
    .argument("<document-id>", "Exact document ID")
    .requiredOption(
      "--expected-version <version>",
      "Current document version",
      parsePositiveInteger,
    )
    .requiredOption(
      "--knowledge-base <id-or-alias-or-name>",
      "Confirmed Knowledge Base ID, alias, or unique name",
    )
    .option("--origin <origin>", "Full SAG HTTP or HTTPS Origin")
    .action(
      async (
        documentId: string,
        options: {
          origin?: string;
          knowledgeBase: string;
          expectedVersion: number;
        },
      ) => {
        const origin = await runtime.account.resolveOrigin(options.origin);
        runtime.account.presenter.emit(
          await deleteSkillAccountDocument(runtime.knowledge, origin, {
            knowledgeBase: options.knowledgeBase,
            documentId,
            expectedVersion: options.expectedVersion,
          }),
        );
      },
    );
  registerFolderCommands(knowledge, runtime);
}
