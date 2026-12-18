import assert from "node:assert/strict";
import test from "node:test";
import { version } from "./support/entry.mjs";
import { mockSag } from "./support/mock-sag.mjs";

test("the personal executable only exposes direct CLI commands", async t => {
  const { run, requests } = await mockSag(t, () => ({ status: 500 }));
  const help = await run("--help");
  assert.equal(help.code, 0);
  assert.match(help.stdout, /read-chunk/);
  assert.doesNotMatch(help.stdout, /\b(?:agent|mcp|skill)\b/i);
  for (const command of ["agent", "mcp", "skill"]) {
    const result = await run("--json", command, "list");
    assert.equal(result.code, 2);
    assert.equal(JSON.parse(result.stdout).error.code, "INVALID_ARGUMENT");
  }
  assert.deepEqual(requests, []);
});

test("NDJSON keeps a single terminal record for version, list and argument failures", async t => {
  const { run } = await mockSag(t, () => ({ body: [] }));
  const release = await run("--output", "ndjson", "version");
  assert.equal(release.code, 0);
  const record = JSON.parse(release.stdout);
  assert.equal(record.schema, "sag.skill.ndjson.v1");
  assert.equal(record.event, "completed");
  assert.deepEqual(record.data, { name: "sag", version });
  const list = await run("source", "list", "--output=ndjson");
  assert.deepEqual(JSON.parse(list.stdout).data, { items: [] });
  const invalid = await run("search", "--output=ndjson");
  assert.equal(invalid.code, 2);
  const failure = JSON.parse(invalid.stdout);
  assert.equal(failure.event, "failed");
  assert.equal(failure.error.code, "INVALID_ARGUMENT");
  assert.equal(failure.error.retryable, false);
});

test("a static token uses the selected desktop port without probing the login mode", async t => {
  const preload = [
    "const endpoint = new URL(process.env.SAG_URL);",
    "process.env.SAG_DESKTOP_PORT = endpoint.port; delete process.env.SAG_URL;",
    "const send = globalThis.fetch;",
    "globalThis.fetch = (url, init) => {",
    "  if (new URL(url).origin !== endpoint.origin) throw new Error('wrong target');",
    "  return send(url, init);",
    "};",
  ].join("\n");
  const { run, requests } = await mockSag(t, (_, authenticated) =>
    authenticated ? { body: [] } : { status: 401 },
    { nodeArgs: ["--import", "data:text/javascript," + encodeURIComponent(preload)] });
  const result = await run("--json", "source", "list");
  assert.equal(result.code, 0, result.stdout);
  assert.deepEqual(JSON.parse(result.stdout), { schema: "sag.cli.v1", ok: true, data: [] });
  assert.deepEqual(requests.map(r => r.path), ["/api/v1/sources"]);
});
