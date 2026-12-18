import { registerFileShareCommands } from "./register-file-shares.js";
import { writeFile } from "node:fs/promises";
import { InvalidArgumentError, type Command } from "commander";
import { SkillError } from "../knowledge/model.js";
import { withSkillAccountKnowledgeClient } from "../knowledge/account-knowledge.js";
import type { KnowledgeSkillRuntime } from "../runtime.js";

const READ_ONLY = new Set([
  "list_drive_spaces",
  "list_file_items",
  "search_files",
  "get_file_metadata",
  "get_file_download",
  "get_file_preview_metadata",
  "get_file_upload",
  "list_file_trash",
  "get_file_knowledge_import",
]);
const FILE_TOOLS = new Set([
  ...READ_ONLY,
  "create_file_folder",
  "create_file_upload",
  "complete_file_upload",
  "retry_file_upload",
  "cancel_file_upload",
  "rename_file_item",
  "move_file_items",
  "trash_file_items",
  "restore_file_items",
  "import_file_to_knowledge",
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
type Options = {
  origin?: string;
  space?: string;
  outputPath?: string;
  args?: string;
  yes?: boolean;
};

function space(value: string): string {
  if (!UUID.test(value))
    throw new InvalidArgumentError("Drive Space ID must be a UUID");
  return value;
}
function file(value: string): string {
  if (!UUID.test(value)) throw new InvalidArgumentError("File ID must be a UUID");
  return value;
}
function reject(message: string): never {
  throw new SkillError("INVALID_ARGUMENT", message, {
    exitCode: 2,
  });
}

export function registerFileCommands(
  skill: Command,
  runtime: KnowledgeSkillRuntime,
): void {
  const files = skill
    .command("files")
    .description("Use Drive Spaces granted by this Open Link");
  const command = (name: string, description: string) =>
    files
      .command(name)
      .description(description)
      .option("--origin <origin>", "SAG Origin");
  const confirmed = (options: Options): boolean =>
    options.yes === true || skill.optsWithGlobals<{ yes?: boolean }>().yes === true;
  const operate = async (
    options: Options,
    tool: string,
    args: Record<string, unknown>,
  ) => {
    if (!FILE_TOOLS.has(tool)) reject("Only published Drive file tools are accepted");
    if (!READ_ONLY.has(tool) && !confirmed(options))
      reject("A write operation requires --yes");
    const origin = await runtime.account.resolveOrigin(options.origin);
    const result = await withSkillAccountKnowledgeClient(
      runtime.knowledge,
      origin,
      async (client) => {
        const catalog = await client.listPublishedTools();
        if (!catalog.some((entry) => entry.name === tool))
          reject(`${tool} is not granted by this Open Link`);
        return client.callPublishedTool({ name: tool, arguments: args });
      },
    );
    runtime.account.presenter.emit(result);
  };
  command("list", "List Drive Spaces granted to this link").action((options: Options) =>
    operate(options, "list_drive_spaces", {}),
  );
  command("tools", "List file tools currently granted by this Open Link").action(
    async (options: Options) => {
      const origin = await runtime.account.resolveOrigin(options.origin);
      const catalog = await withSkillAccountKnowledgeClient(
        runtime.knowledge,
        origin,
        (client) => client.listPublishedTools(),
      );
      runtime.account.presenter.emit({
        tools: catalog.filter((entry) => FILE_TOOLS.has(entry.name)),
      });
    },
  );
  command("items", "List the first level or one folder")
    .requiredOption("--space <uuid>", "Drive Space ID", space)
    .option("--parent-id <uuid>", "Parent folder ID", file)
    .action((options: Options & { parentId?: string }) =>
      operate(options, "list_file_items", {
        drive_space_id: options.space,
        ...(options.parentId ? { parent_id: options.parentId } : {}),
      }),
    );
  command("search", "Search file and folder names")
    .argument("<query>", "Name fragment")
    .requiredOption("--space <uuid>", "Drive Space ID", space)
    .action((query: string, options: Options) =>
      operate(options, "search_files", { drive_space_id: options.space, query }),
    );
  command("metadata", "Read file metadata")
    .argument("<file-id>", "File ID", file)
    .requiredOption("--space <uuid>", "Drive Space ID", space)
    .action((fileId: string, options: Options) =>
      operate(options, "get_file_metadata", {
        drive_space_id: options.space,
        file_id: fileId,
      }),
    );
  command("read", "Read at most 64 KiB of a UTF-8 text file")
    .argument("<file-id>", "File ID", file)
    .requiredOption("--space <uuid>", "Drive Space ID", space)
    .option(
      "--offset <bytes>",
      "Next byte offset from a previous read",
      (value) => {
        const number = Number(value);
        if (!/^\d+$/u.test(value) || !Number.isSafeInteger(number))
          throw new InvalidArgumentError("Offset must be a nonnegative integer");
        return number;
      },
      0,
    )
    .action(async (fileId: string, options: Options & { offset: number }) => {
      const origin = await runtime.account.resolveOrigin(options.origin);
      const result = await withSkillAccountKnowledgeClient(
        runtime.knowledge,
        origin,
        async (client) => {
          const catalog = await client.listPublishedTools();
          if (!catalog.some((entry) => entry.name === "get_file_download"))
            reject("read_files is not granted by this Open Link");
          return client.readPublishedFile({
            driveSpaceId: options.space!,
            fileId,
            offset: options.offset,
          });
        },
      );
      runtime.account.presenter.emit(result);
    });
  command("download", "Download one authorized file")
    .argument("<file-id>", "File ID", file)
    .requiredOption("--space <uuid>", "Drive Space ID", space)
    .requiredOption("--output-path <path>", "Local output path")
    .action(async (fileId: string, options: Options) => {
      const origin = await runtime.account.resolveOrigin(options.origin);
      const bytes = await withSkillAccountKnowledgeClient(
        runtime.knowledge,
        origin,
        async (client) => {
          const catalog = await client.listPublishedTools();
          if (!catalog.some((entry) => entry.name === "get_file_download"))
            reject("read_files is not granted by this Open Link");
          const response = await client.downloadPublishedFile({
            driveSpaceId: options.space!,
            fileId,
          });
          const data = await response.arrayBuffer();
          if (data.byteLength > 104857600)
            reject("File exceeds the 100 MiB download limit");
          return Buffer.from(data);
        },
      );
      await writeFile(options.outputPath!, bytes, { flag: "wx", mode: 0o600 });
      runtime.account.presenter.emit({
        file_id: fileId,
        output_path: options.outputPath,
        size_bytes: bytes.length,
      });
    });
  command("upload", "Upload one local file to an authorized Drive Space")
    .argument("<path>", "Local file path")
    .requiredOption("--space <uuid>", "Drive Space ID", space)
    .option("--folder-id <uuid>", "Target folder ID", file)
    .option("--media-type <type>", "Declared media type", "application/octet-stream")
    .option("--yes", "Confirm upload")
    .action(
      async (
        path: string,
        options: Options & { folderId?: string; mediaType: string },
      ) => {
        if (!confirmed(options)) reject("Upload requires --yes");
        const origin = await runtime.account.resolveOrigin(options.origin);
        const result = await withSkillAccountKnowledgeClient(
          runtime.knowledge,
          origin,
          (client) =>
            client.uploadPublishedFile({
              path,
              driveSpaceId: options.space!,
              mediaType: options.mediaType,
              ...(options.folderId ? { folderId: options.folderId } : {}),
            }),
        );
        runtime.account.presenter.emit(result);
      },
    );
  command("call", "Call a published Drive file tool with JSON arguments")
    .argument("<tool>", "Drive file tool name")
    .requiredOption("--args <json>", "JSON object of tool arguments")
    .option("--yes", "Confirm a write operation")
    .action((tool: string, options: Options) => {
      let args: unknown;
      try {
        args = JSON.parse(options.args!);
      } catch {
        reject("--args must be a JSON object");
      }
      if (!args || typeof args !== "object" || Array.isArray(args))
        reject("--args must be a JSON object");
      return operate(options, tool, args as Record<string, unknown>);
    });
  registerFileShareCommands(files, runtime);
}
