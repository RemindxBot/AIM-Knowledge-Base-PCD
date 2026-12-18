import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { link, lstat, unlink } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import {
  parseFileShareUrl,
  type FileShareReference,
} from "@zleap-ai/sag-sdk/enterprise";
import { SkillError } from "../knowledge/model.js";

export interface ShareInputOptions {
  shareUrl?: string;
  shareUrlFile?: string;
  shareUrlStdin?: boolean;
}
export async function readShareInput(
  options: ShareInputOptions,
  signal?: AbortSignal,
): Promise<FileShareReference> {
  if (
    [
      options.shareUrl !== undefined,
      options.shareUrlFile !== undefined,
      options.shareUrlStdin === true,
    ].filter(Boolean).length !== 1
  )
    throw new SkillError(
      "INVALID_ARGUMENT",
      "Choose exactly one of --share-url, --share-url-file or --share-url-stdin",
      { exitCode: 2 },
    );
  signal?.throwIfAborted();
  if (options.shareUrl !== undefined) return parseFileShareUrl(options.shareUrl);
  const stream = options.shareUrlFile
    ? createReadStream(options.shareUrlFile, { encoding: "utf8" })
    : process.stdin;
  const interrupt = () => stream.destroy(new Error("Share URL input interrupted"));
  signal?.addEventListener("abort", interrupt, { once: true });
  let text = "";
  try {
    for await (const piece of stream) {
      text += String(piece);
      if (Buffer.byteLength(text) > 8192)
        throw new SkillError("INVALID_ARGUMENT", "Share URL input exceeds 8 KiB", {
          exitCode: 2,
        });
    }
  } catch (error) {
    if (error instanceof SkillError) throw error;
    throw new SkillError("FILE_NOT_FOUND", "Cannot read the share URL input", {
      exitCode: 2,
    });
  } finally {
    signal?.removeEventListener("abort", interrupt);
  }
  return parseFileShareUrl(text);
}
export async function downloadShareFile(
  outputPath: string,
  fetchFile: () => Promise<Response>,
  signal: AbortSignal,
): Promise<{ output_path: string; bytes_written: number }> {
  const destination = path.resolve(outputPath);
  try {
    await lstat(destination);
    throw new SkillError(
      "CONFIG_CONFLICT",
      "The output file already exists; choose another path",
      { exitCode: 50 },
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const temporary = path.join(
    path.dirname(destination),
    `.${path.basename(destination)}.${randomUUID()}.part`,
  );
  let ownsTemporary = false;
  try {
    const response = await fetchFile();
    if (!response.body)
      throw new SkillError("INVALID_RESPONSE", "The share returned no file stream", {
        exitCode: 70,
      });
    const output = createWriteStream(temporary, { flags: "wx", mode: 0o600 });
    output.once("open", () => {
      ownsTemporary = true;
    });
    await pipeline(
      Readable.fromWeb(response.body as ReadableStream<Uint8Array>),
      output,
      { signal },
    );
    const stat = await lstat(temporary);
    const expected = response.headers.get("content-length");
    if (
      expected !== null &&
      (!/^\d+$/u.test(expected) || Number(expected) !== stat.size)
    )
      throw new SkillError("INVALID_RESPONSE", "The file download was incomplete", {
        exitCode: 70,
      });
    await link(temporary, destination); // Atomic no-replace publication; rename could overwrite.
    return { output_path: destination, bytes_written: stat.size };
  } catch (error) {
    if (error instanceof SkillError) throw error;
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new SkillError(
        "CONFIG_CONFLICT",
        "The output file already exists; choose another path",
        { exitCode: 50 },
      );
    throw error;
  } finally {
    if (ownsTemporary) await unlink(temporary).catch(() => undefined);
  }
}
