import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { unzipSync, zipSync } from "fflate";
import { list } from "tar";

const root = fileURLToPath(new URL("../", import.meta.url));
const spec = JSON.parse(readFileSync(new URL("./assets.json", import.meta.url), "utf8"));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function upstreamArchive() {
  const supplied = process.env.SAG_CLI_UPSTREAM_TGZ;
  if (supplied) return readFileSync(resolve(supplied));
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error("Use npm run build or set SAG_CLI_UPSTREAM_TGZ to the upstream .tgz");
  const dir = mkdtempSync(join(tmpdir(), "sag-cli-source-"));
  try {
    // Use the registry package, never the checkout or a globally installed CLI.
    const result = execFileSync(process.execPath, [
      npm, "pack", spec.name + "@" + spec.version, "--json", "--prefer-offline",
      "--ignore-scripts", "--registry=https://registry.npmjs.org/", "--pack-destination", dir,
    ], { cwd: dir, encoding: "utf8" });
    const [pkg] = JSON.parse(result);
    const expected = spec.name.slice(1).replace("/", "-") + "-" + spec.version + ".tgz";
    if (pkg.filename !== expected) throw new Error("Unexpected upstream package name");
    return readFileSync(join(dir, expected));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function readPinnedFiles() {
  const archive = upstreamArchive();
  const integrity = "sha512-" + createHash("sha512").update(archive).digest("base64");
  if (integrity !== spec.integrity) {
    throw new Error("SHA-512 mismatch for " + spec.name + "@" + spec.version);
  }

  // Only buffer explicitly listed regular files. Never unpack the upstream CLI.
  const selected = new Map();
  const parser = list({
    strict: true,
    onReadEntry(entry) {
      if (!entry.path.startsWith("package/")) return;
      const file = entry.path.slice("package/".length);
      if (!Object.hasOwn(spec.files, file)) return;
      if (entry.type !== "File" || selected.has(file)) {
        throw new Error("Invalid or duplicate archive entry: " + file);
      }
      const chunks = [];
      selected.set(file, chunks);
      entry.on("data", (chunk) => chunks.push(chunk));
    },
  });
  const done = once(parser, "end");
  parser.end(archive);
  await done;
  const files = new Map();
  for (const [name, hash] of Object.entries(spec.files)) {
    if (!selected.has(name)) throw new Error("Missing upstream asset: " + name);
    const bytes = Buffer.concat(selected.get(name));
    if (sha256(bytes) !== hash) throw new Error("SHA-256 mismatch: " + name);
    files.set(name, bytes);
  }
  return files;
}

function writeChanged(name, bytes) {
  const file = join(root, name);
  if (existsSync(file) && readFileSync(file).equals(bytes)) return;
  mkdirSync(dirname(file), { recursive: true });
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temp, bytes, { flag: "wx" });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

function skillZip(files) {
  const entries = {};
  for (const relative of spec.skillFiles) {
    const name = "skill/" + relative;
    entries["sag-knowledge/" + relative] = files.get(name) ?? readFileSync(join(root, name));
  }
  const manifest = JSON.parse(entries["sag-knowledge/manifest.json"].toString("utf8"));
  const digest = sha256(entries["sag-knowledge/scripts/sag-knowledge.cjs"]);
  if (manifest.name !== "sag-knowledge" || manifest.package !== spec.name ||
      manifest.packageVersion !== spec.version || manifest.bundleDigest !== "sha256:" + digest) {
    throw new Error("skill/manifest.json does not match the pinned Skill runtime and version");
  }
  // ZIP stores local date fields. A fixed local time keeps output stable across zones.
  const zip = zipSync(entries, { level: 6, mtime: new Date(2000, 0, 1, 0, 0, 0) });
  const unpacked = unzipSync(zip);
  if (Object.keys(unpacked).length !== spec.skillFiles.length) {
    throw new Error("Unexpected file count in dist/sag-knowledge.zip");
  }
  for (const [name, data] of Object.entries(entries)) {
    if (!unpacked[name] || sha256(unpacked[name]) !== sha256(data)) {
      throw new Error("Skill ZIP verification failed: " + name);
    }
  }
  return zip;
}

export async function prepareAssets() {
  let files = new Map();
  for (const [name, hash] of Object.entries(spec.files)) {
    const path = join(root, name);
    if (existsSync(path)) {
      const bytes = readFileSync(path);
      if (sha256(bytes) === hash) files.set(name, bytes);
    }
  }
  const missing = Object.keys(spec.files).filter((file) => !files.has(file));
  if (missing.length || process.env.SAG_CLI_UPSTREAM_TGZ) {
    try {
      files = await readPinnedFiles();
    } catch (error) {
      const targets = missing.length ? missing : Object.keys(spec.files);
      throw new Error("Unable to verify upstream assets for " + targets.join(", ") +
        ". Check SAG_CLI_UPSTREAM_TGZ or npm registry access.", { cause: error });
    }
  }
  const zip = skillZip(files);
  for (const [name, bytes] of files) writeChanged(name, bytes);
  writeChanged("dist/sag-knowledge.zip", zip);
  console.log("Skill ZIP verified:", spec.skillFiles.length, "files, SHA-256", sha256(zip));
}
