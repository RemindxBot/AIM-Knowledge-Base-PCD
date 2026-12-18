import assert from "node:assert/strict";
import { readFile, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { mockSag } from "./support/mock-sag.mjs";

const client = "/demo/client/v1";
const api = client + "/api";
const key = "synthetic-device-source-key";
const expiry = "2099-01-01T00:00:00Z";
const session = {
  session_id: "synthetic-session", generation: 1, scope: "test", user: { id: "test-user", name: "Test" },
  access_expires_at: expiry, refresh_expires_at: expiry, absolute_expires_at: expiry,
};
const info = {
  protocol: "client-v1", deployment: "standard", server_id: "synthetic-server", api_base_path: api,
  auth_methods: ["device_code"], verification_uri: null,
};
// The file-only restriction for local writes must not change the SDK's device connector options.
const input = {
  name: "Synthetic device source", description: "Mock description",
  connector_kind: "web", config: { urls: ["https://synthetic.invalid/sample"] },
};
const source = {
  id: "synthetic-source-id", operation_id: "test-create", name: input.name, description: input.description,
  source_type: "web", connector_kind: input.connector_kind, status: "active",
  document_count: 0, chunk_count: 0, event_count: 0, created_at: expiry, updated_at: expiry,
};
const sensitive = /synthetic\.invalid|mock-sag-only|synthetic-session|authorization:|bearer /i;

// Restore only the Windows PowerShell path required by the journal ACL check in the temporary home.
const nodeArgs = process.platform !== "win32" ? [] : ["--import", "data:text/javascript," +
  encodeURIComponent("import {join} from 'node:path'; process.env.PATH = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0');")];

test("device source create keeps SDK options and JSON, then recovers by operation key without a second POST", async t => {
  const calls = [], writes = [];
  let home;
  t.after(async () => {
    if (!home) return;
    await rm(join(home, "personal-operations.json"), { force: true });
    for (const dir of [".personal-locks", "AppData/Roaming", "AppData"]) {
      await rmdir(join(home, dir)).catch(error => { if (error.code !== "ENOENT") throw error; });
    }
  });
  const lookup = client + "/operations/" + key;
  const mock = await mockSag(t, ({ method, path, body }, authenticated) => {
    calls.push([method, path, authenticated]);
    if (path === client + "/session") return { body: session };
    if (path === client + "/info") return { body: info };
    if (path === lookup) return { body: {
      operation_id: source.operation_id, status: "completed", http_status: 201, response: source,
    } };
    if (method === "POST" && path === api + "/sources") return { status: 201, stream(res) {
      writes.push({ key: res.req.headers["idempotency-key"], body });
      res.end(JSON.stringify(source));
    } };
    return { status: 404 };
  }, { profile: { apiBasePath: api, authMode: "device" }, nodeArgs });
  home = mock.home;

  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await mock.run("source", "create", input.name, "--description", input.description,
      "--connector", input.connector_kind, "--config", JSON.stringify(input.config), "--operation-key", key, "--json");
    assert.doesNotMatch(result.stdout + result.stderr, sensitive);
    const output = JSON.parse(result.stdout);
    assert.equal(result.code, 0, output.error?.message);
    assert.equal(output.schema, "sag.cli.v1");
    assert.equal(output.ok, true);
    assert.deepEqual(output.data, { ...source, operationKey: key });
  }
  const discovery = [["GET", client + "/session", true], ["GET", client + "/info", false]];
  assert.deepEqual(calls, [...discovery, ["POST", api + "/sources", true], ...discovery, ["GET", lookup, true]]);
  assert.deepEqual(writes, [{ key, body: input }]);
  const raw = await readFile(join(home, "personal-operations.json"), "utf8");
  assert.doesNotMatch(raw, sensitive);
  assert.ok(!raw.includes(input.name) && !raw.includes(input.description));
  const { entries } = JSON.parse(raw);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].operation, "source.create");
  assert.equal(entries[0].key, key);
  assert.equal(entries[0].completed, true);
});
