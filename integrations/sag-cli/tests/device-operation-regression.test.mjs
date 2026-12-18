import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { mockDevice, api, client, expires, identity, info, session } from "./support/device.mjs";

const key = "synthetic-device-key-01";
const operationPath = client + "/operations/" + key;
const writePath = api + "/sources/A/documents/ingest";
const content = "private-synthetic-document-body";
const sensitive = /mock-sag-only|private-synthetic-document-body|synthetic-session|authorization:|bearer /i;
const document = {
  id: "D", source_id: "A", operation_id: "O", job_id: "J", filename: "demo.txt",
  content_type: "text/plain", size_bytes: content.length, status: "pending", chunk_count: 0,
  event_count: 0, progress: 0, token_usage: 0, error: null, created_at: expires, updated_at: expires,
};
const completed = { operation_id: "O", status: "completed", http_status: 201, response: document };
const lookup = ["GET", operationPath, true];
const submit = ["POST", writePath, true];

function check(result, exit = 0, code) {
  assert.doesNotMatch(result.stdout + result.stderr, sensitive);
  const output = JSON.parse(result.stdout);
  assert.equal(output.schema, "sag.cli.v1");
  assert.equal(result.code, exit, output.error?.message);
  assert.equal(output.ok, exit === 0);
  assert.equal(output.error?.code, code);
  return output.ok ? output.data : output.error;
}

async function fixture(t) {
  const state = { operation: { body: completed }, loseResponse: false };
  const writes = [];
  const mock = await mockDevice(t, ({ method, path, body, operationKey }) => {
    if (path === operationPath) return state.operation;
    if (path === writePath) {
      writes.push({ key: operationKey, valid: body?.text === content });
      return state.loseResponse ? { stream: res => res.destroy() } : { status: 201, body: document };
    }
    return { status: 404 };
  });
  const { home, calls } = mock;
  const ingest = (text = content, operationKey = key) => mock.run("document", "ingest", "--source", "A",
    "--text", text, "--operation-key", operationKey, "--json");
  const get = () => mock.run("operation", "get", key, "--json");
  async function journal() {
    const raw = await readFile(join(home, "personal-operations.json"), "utf8");
    assert.doesNotMatch(raw, sensitive);
    const log = JSON.parse(raw);
    assert.equal(log.version, 1);
    assert.equal(log.entries.length, 1);
    const [entry] = log.entries;
    assert.equal(entry.key, key);
    assert.equal(entry.endpoint, mock.origin + api);
    assert.equal(entry.subject, session.user.id);
    assert.equal(entry.serverId, info.server_id);
    assert.equal(entry.operation, "document.ingest");
    assert.equal(entry.digest, createHash("sha256")
      .update(JSON.stringify({ input: { text: content }, source: "A" })).digest("hex"));
    assert.equal(entry.attempted, true);
    return entry;
  }
  return { state, calls, writes, ingest, get, journal };
}

test("operation get uses the device endpoint and enforces the SDK operation schema", async t => {
  const { get, calls, state, writes } = await fixture(t);
  assert.deepEqual(check(await get()), completed);
  state.operation = { body: { ...completed, status: "made-up" } };
  check(await get(), 70, "INVALID_RESPONSE");
  assert.deepEqual(calls, [lookup, lookup]);
  assert.deepEqual(writes, []);
});

test("device ingest persists only a digest, recovers by key and rejects changed input", async t => {
  const { ingest, calls, writes, journal } = await fixture(t);
  const accepted = { ...document, operationKey: key };
  assert.deepEqual(check(await ingest()), accepted);
  assert.equal((await journal()).completed, true);
  assert.deepEqual(check(await ingest()), accepted);
  check(await ingest(content + "-changed"), 50, "CONFIG_CONFLICT");
  assert.deepEqual(calls, [...identity, submit, ...identity, lookup, ...identity]);
  assert.deepEqual(writes, [{ key, valid: true }]);
  assert.equal((await journal()).completed, true);
});

test("a lost device response and a missing receipt never authorize a second POST", async t => {
  const { ingest, calls, writes, journal, state } = await fixture(t);
  state.loseResponse = true;
  const lost = check(await ingest(), 10, "NETWORK_UNREACHABLE");
  assert.equal(lost.details.operationKey, key);
  assert.equal(lost.details.outcome, "unknown");
  assert.equal((await journal()).completed, false);
  state.loseResponse = false;
  state.operation = { status: 404 };
  const missing = check(await ingest(), 30, "RESOURCE_NOT_FOUND");
  assert.equal(missing.details.outcome, "unknown");
  assert.equal(missing.details.operationKey, key);
  assert.equal((await journal()).completed, false);
  state.operation = { body: completed };
  assert.deepEqual(check(await ingest()), { ...document, operationKey: key });
  assert.equal((await journal()).completed, true);
  assert.deepEqual(calls, [...identity, submit, ...identity, lookup, ...identity, lookup]);
  assert.deepEqual(writes, [{ key, valid: true }]);
});

test("concurrent device processes sharing a key submit exactly one simulated write", async t => {
  const { ingest, calls, writes, journal, state } = await fixture(t);
  // Initialize the private directory through the real CLI before racing the
  // first claim. Windows ACL initialization itself is not an operation claim.
  check(await ingest(content, "short"), 2, "INVALID_ARGUMENT");
  assert.deepEqual(calls.splice(0), identity);
  assert.deepEqual(writes, []);
  // The second process cannot assume the server has published its receipt yet.
  state.operation = { status: 404 };
  const results = await Promise.all([ingest(), ingest()]);
  assert.deepEqual(writes, [{ key, valid: true }]);
  assert.deepEqual(calls.sort(), [...identity, ...identity, submit, lookup].sort());
  const [accepted, uncertain] = results.sort((a, b) => a.code - b.code);
  assert.deepEqual(check(accepted), { ...document, operationKey: key });
  assert.equal(check(uncertain, 30, "RESOURCE_NOT_FOUND").details.outcome, "unknown");
  assert.equal((await journal()).completed, true);
});
