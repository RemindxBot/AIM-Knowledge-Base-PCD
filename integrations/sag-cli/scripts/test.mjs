import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

// npm test [-- <absolute path to an isolated install's dist/cli.js>]
if (process.argv.length > 3) throw new Error("Expected at most one CLI entry path");
process.env.SAG_CLI_TEST_ENTRY = process.argv[2] ?? "";
const { cli } = await import("../tests/support/entry.mjs");
const root = fileURLToPath(new URL("../", import.meta.url));
const tests = readdirSync(new URL("../tests/", import.meta.url))
  .filter(name => name.endsWith(".test.mjs")).sort();
// Only the device tests requiring serialized access to Windows ACLs belong here.
// device-write-regression.test.mjs deliberately runs in the regular group.
const serial = [
  "profile-isolation",
  "device-operation-regression", "device-job-wait", "device-source-create",
  "device-upload", "device-ingest", "device-reprocess", "device-delete",
].map(name => name + ".test.mjs");
const regular = tests.filter(name => !serial.includes(name));

function run(args) {
  const result = spawnSync(process.execPath, args, {
    cwd: root, stdio: "inherit", windowsHide: true,
    env: { ...process.env, SAG_CLI_TEST_ENTRY: cli },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

console.log("Testing CLI:", cli);
for (const [files, limit] of [[regular, 2], [serial, 1]]) {
  console.log("Test files:", files.length, "concurrency:", limit);
  run(["--test", "--test-reporter=spec", "--test-concurrency=" + limit,
    ...files.map(name => "tests/" + name)]);
}
run(["tests/chain.mjs", cli]);
