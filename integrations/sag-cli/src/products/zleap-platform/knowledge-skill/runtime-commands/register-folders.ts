import { type Command, InvalidArgumentError } from "commander";
import { exitCodes } from "../../../../shared/cli/errors.js";
import { SkillError } from "../knowledge/model.js";
import {
  runSkillFolderOperation,
  type SkillFolderOperation,
} from "../knowledge/account-folders.js";
import type { KnowledgeSkillRuntime } from "../runtime.js";

function nonempty(value: string): string {
  if (!value.trim()) throw new InvalidArgumentError("Value must not be empty");
  return value;
}
interface Options {
  knowledgeBase: string;
  origin?: string;
  parentId?: string;
  cursor?: string;
  limit?: number;
  name?: string;
  etag?: string;
  impactToken?: string;
  yes?: boolean;
}
// Commander lets an ancestor consume a repeated option. Recover only a flag
// written after this command's path; a leading global --yes is not consent.
function commandLocalConfirmation(command: Command): boolean {
  if (command.opts<Options>().yes === true) return true;
  const ancestors: Command[] = [];
  let root = command;
  while (root.parent) {
    ancestors.unshift(root);
    root = root.parent;
  }
  const names = ancestors.map((item) => item.name());
  const options = [root, ...ancestors].flatMap((item) => item.options);
  const raw: string[] =
    "rawArgs" in root && Array.isArray(root.rawArgs)
      ? root.rawArgs.filter((value): value is string => typeof value === "string")
      : [];
  let matchedNames = 0;
  for (let index = 0; index < raw.length; index += 1) {
    const argument = raw[index]!;
    if (argument === "--") return false;
    if (argument === "--yes" && matchedNames === names.length) return true;
    const flag = argument.split("=", 1)[0];
    const option = options.find((item) => item.long === flag || item.short === flag);
    if (option) {
      // Use the registered arity: values such as "knowledge", "delete" or
      // "--yes" are data and must never advance the command path or consent.
      if (
        !argument.includes("=") &&
        (option.required ||
          (option.optional &&
            raw[index + 1] !== undefined &&
            !raw[index + 1]!.startsWith("-")))
      ) {
        index += 1;
      }
      continue;
    }
    if (argument === names[matchedNames]) matchedNames += 1;
  }
  return false;
}

export function registerFolderCommands(
  knowledge: Command,
  runtime: KnowledgeSkillRuntime,
): void {
  const folders = knowledge
    .command("folders")
    .description("Browse and manage Knowledge Base folders");
  const command = (name: string, description: string) =>
    folders
      .command(name)
      .description(description)
      .requiredOption(
        "--knowledge-base <id-or-alias-or-name>",
        "Exact Knowledge Base",
        nonempty,
      )
      .option("--origin <origin>", "Full SAG HTTP or HTTPS Origin");
  const execute = async (options: Options, operation: SkillFolderOperation) => {
    if (operation.action === "delete" && !operation.confirmed) {
      throw new SkillError(
        "CONFIRMATION_REQUIRED",
        "Show delete-preview and obtain explicit user confirmation before using --yes.",
        { exitCode: exitCodes.invalidArgument },
      );
    }
    const origin = await runtime.account.resolveOrigin(options.origin);
    runtime.account.presenter.emit(
      await runSkillFolderOperation(
        runtime.knowledge,
        origin,
        options.knowledgeBase,
        operation,
      ),
    );
  };
  command("list", "List one folder level; omit parent for root")
    .option("--parent-id <folder-id>", "Parent folder ID", nonempty)
    .option("--cursor <cursor>", "Next cursor returned by this same level", nonempty)
    .option("--limit <count>", "Page size (1..100)", (value) => {
      const number = Number(value);
      if (!/^\d+$/.test(value) || number < 1 || number > 100)
        throw new InvalidArgumentError("Limit must be 1..100");
      return number;
    })
    .action((options: Options) =>
      execute(options, {
        action: "list",
        query: {
          ...(options.parentId === undefined ? {} : { parentId: options.parentId }),
          ...(options.cursor === undefined ? {} : { cursor: options.cursor }),
          ...(options.limit === undefined ? {} : { limit: options.limit }),
        },
      }),
    );
  command("path", "Read the folder breadcrumb")
    .argument("<folder-id>", "Exact folder ID", nonempty)
    .action((folderId: string, options: Options) =>
      execute(options, { action: "path", folderId }),
    );
  command("create", "Create a folder at root or under a parent")
    .requiredOption("--name <name>", "Folder name", nonempty)
    .option("--parent-id <folder-id>", "Parent folder ID", nonempty)
    .action((options: Options & { name: string }) =>
      execute(options, {
        action: "create",
        name: options.name,
        ...(options.parentId === undefined ? {} : { parentId: options.parentId }),
      }),
    );
  command("rename", "Rename one folder version")
    .argument("<folder-id>", "Exact folder ID", nonempty)
    .requiredOption("--name <name>", "New folder name", nonempty)
    .requiredOption("--etag <etag>", "ETag returned by list or path", nonempty)
    .action((folderId: string, options: Options & { name: string; etag: string }) =>
      execute(options, {
        action: "rename",
        folderId,
        name: options.name,
        etag: options.etag,
      }),
    );
  command(
    "delete-preview",
    "Preview recursive deletion and affected sync plans without deleting",
  )
    .argument("<folder-id>", "Exact folder ID", nonempty)
    .action((folderId: string, options: Options) =>
      execute(options, { action: "delete-preview", folderId }),
    );
  command(
    "delete",
    "Delete the confirmed subtree; recycle documents and stop affected sync plans",
  )
    .argument("<folder-id>", "Exact folder ID", nonempty)
    .requiredOption(
      "--etag <etag>",
      "ETag from the confirmed deletion preview",
      nonempty,
    )
    .requiredOption(
      "--impact-token <token>",
      "Impact token from the confirmed preview",
      nonempty,
    )
    .option("--yes", "Confirm deletion after explaining the preview to the user")
    .action(
      (
        folderId: string,
        options: Options & { etag: string; impactToken: string },
        command: Command,
      ) =>
        execute(options, {
          action: "delete",
          folderId,
          etag: options.etag,
          impactToken: options.impactToken,
          confirmed: commandLocalConfirmation(command),
        }),
    );
}
