// Exercise the archive outside the checkout so undeclared dependencies cannot resolve here.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { name, version } from "./support/entry.mjs";

const archive = resolve("artifacts", name.slice(1).replace("/", "-") + "-" + version + ".tgz");
const project = mkdtempSync(join(tmpdir(), "sag cli "));
const options = { cwd: project, windowsHide: true, stdio: "inherit" };
try {
  execFileSync(process.execPath, [
    process.env.npm_execpath, "install", "--prefix", project, "--no-audit", "--no-fund",
    "--no-package-lock", "--ignore-scripts", archive,
  ], options);
  const dist = join(project, "node_modules", name, "dist");
  assert.deepEqual(
    readFileSync(join(dist, "skills/sag-cli/SKILL.md")),
    readFileSync("../../skills/sag-cli/SKILL.md"),
  );
  const windows = process.platform === "win32";
  const output = execFileSync(windows ? "cmd.exe" : "./node_modules/.bin/sag",
    windows ? ["/d", "/c", "node_modules\\.bin\\sag.cmd --json version"] : ["--json", "version"],
    { ...options, stdio: "pipe", encoding: "utf8", env: { ...process.env, SAG_CLI_CONFIG: join(project, "config.yaml") } });
  assert.deepEqual(JSON.parse(output), { schema: "sag.cli.v1", ok: true, data: { name: "sag", version } });
  execFileSync(process.execPath, [resolve("tests/chain.mjs"), join(dist, "cli.js")], options);
} finally {
  rmSync(project, { recursive: true, force: true, maxRetries: 3 });
}
