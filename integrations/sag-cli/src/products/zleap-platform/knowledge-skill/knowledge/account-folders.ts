import { exitCodes } from "../../../../shared/cli/errors.js";
import {
  withSkillAccountKnowledgeClient,
  type SkillAccountKnowledgeRuntime,
} from "./account-knowledge.js";
import type { EnterpriseFolderQuery as SkillFolderQuery } from "@zleap-ai/sag-sdk/enterprise";
import { SkillError } from "./model.js";

export type SkillFolderOperation =
  | { action: "list"; query: SkillFolderQuery }
  | { action: "path" | "delete-preview"; folderId: string }
  | { action: "create"; name: string; parentId?: string }
  | { action: "rename"; folderId: string; name: string; etag: string }
  | {
      action: "delete";
      folderId: string;
      etag: string;
      impactToken: string;
      confirmed: boolean;
    };

export async function runSkillFolderOperation(
  runtime: SkillAccountKnowledgeRuntime,
  origin: string,
  selector: string,
  operation: SkillFolderOperation,
) {
  if (operation.action === "delete" && !operation.confirmed) {
    throw new SkillError(
      "CONFIRMATION_REQUIRED",
      "Show deletion impact and obtain explicit user confirmation before using --yes.",
      { exitCode: exitCodes.invalidArgument },
    );
  }
  return withSkillAccountKnowledgeClient(runtime, origin, async (client) => {
    const folders = client.folders;
    const common = { knowledgeBase: selector };
    switch (operation.action) {
      case "list":
        return folders.list({ ...common, ...operation.query });
      case "path":
        return folders.path({ ...common, folderId: operation.folderId });
      case "create":
        return folders.create({
          ...common,
          name: operation.name,
          ...(operation.parentId === undefined ? {} : { parentId: operation.parentId }),
          idempotencyKey: runtime.createId(),
        });
      case "rename":
        return folders.rename({
          ...common,
          folderId: operation.folderId,
          name: operation.name,
          etag: operation.etag,
          idempotencyKey: runtime.createId(),
        });
      case "delete-preview":
        return folders.previewDelete({ ...common, folderId: operation.folderId });
      case "delete":
        return folders.delete({
          ...common,
          folderId: operation.folderId,
          etag: operation.etag,
          impactToken: operation.impactToken,
          idempotencyKey: runtime.createId(),
        });
    }
  });
}
