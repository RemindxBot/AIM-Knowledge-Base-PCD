import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, rename, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const packageName = "@zleap-ai/sag-cli";

export interface SkillPackagePreparationRuntime {
  readonly archivePath?: string;
  readonly home: string;
  readonly packageVersion: string;
}

export interface PreparedSkillPackage {
  readonly package: typeof packageName;
  readonly version: string;
  readonly bundle: {
    readonly format: "zip";
    readonly path: string;
    readonly digest: string;
  };
  readonly nextAction: {
    readonly type: "install_skill_bundle";
    readonly entrypoint: "scripts/sag-knowledge.cjs";
  };
}

function packagedSkillArchivePath(): string {
  const directory = path.dirname(fileURLToPath(import.meta.url));
  const packageRoot =
    path.basename(directory) === "dist"
      ? path.dirname(directory)
      : path.resolve(directory, "../../../../..");
  return path.join(packageRoot, "dist", "sag-knowledge.zip");
}

function digest(value: Buffer): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

export async function prepareSkillPackage(
  runtime: SkillPackagePreparationRuntime,
): Promise<PreparedSkillPackage> {
  const sourcePath = runtime.archivePath ?? packagedSkillArchivePath();
  const source = await readFile(sourcePath);
  if (source.length === 0) throw new Error("SAG Knowledge Skill archive is empty");
  const sourceDigest = digest(source);
  const directory = path.join(
    path.resolve(runtime.home),
    ".sag",
    "skill-packages",
    "sag-knowledge",
  );
  const targetPath = path.join(directory, "sag-knowledge.zip");
  const temporaryPath = path.join(directory, `.sag-knowledge.${randomUUID()}.tmp`);
  await mkdir(directory, { recursive: true });
  try {
    await copyFile(sourcePath, temporaryPath);
    if (digest(await readFile(temporaryPath)) !== sourceDigest) {
      throw new Error("SAG Knowledge Skill archive changed while preparing");
    }
    await rename(temporaryPath, targetPath);
    if (digest(await readFile(targetPath)) !== sourceDigest) {
      throw new Error("Prepared SAG Knowledge Skill archive failed verification");
    }
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    throw error;
  }
  return {
    package: packageName,
    version: runtime.packageVersion,
    bundle: { format: "zip", path: targetPath, digest: sourceDigest },
    nextAction: {
      type: "install_skill_bundle",
      entrypoint: "scripts/sag-knowledge.cjs",
    },
  };
}
