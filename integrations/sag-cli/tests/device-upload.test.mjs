import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { inspectPersonalUpload } from "@zleap-ai/sag-sdk/personal";
import { cli } from "./support/entry.mjs";

const execute = promisify(execFile);
const client = "/mock/client/v1";
const api = client + "/api";
const docs = api + "/sources/test_14/documents";
const key = "synthetic-upload-014";
const expires = "2099-01-01T00:00:00Z";
const filename = "模拟 上传 14.md";
const content = Buffer.from("private-upload-content\n中文\r\n");
const sensitive = /private-upload-content|mock-sag-only|synthetic-session|authorization:|bearer /i;
const receipt = {
  id: "doc_14", source_id: "test_14", operation_id: "op_14", job_id: "job_14", filename,
  content_type: "application/octet-stream", size_bytes: content.length, status: "pending",
  chunk_count: 0, event_count: 0, progress: 0, token_usage: 0, error: null,
  created_at: expires, updated_at: expires,
};
const discovery = [["GET", client + "/session", true], ["GET", client + "/info", false]];

// The shared mock assumes JSON bodies. This fixture parses the actual wire
// multipart on a private ephemeral listener and never forwards to another host.
async function fixture(t, changeOnDiscovery = false) {
  const parent = resolve(tmpdir());
  const home = await mkdtemp(join(parent, "sag-device-upload-"));
  const file = join(home, filename);
  const calls = [], uploads = [];
  const server = createServer(async (req, res) => {
    const { url, method, headers } = req;
    calls.push([method, url, headers.authorization === "Bearer mock-sag-only"]);
    function reply(status, data) {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    }
    if (url === client + "/session") return reply(200, {
      session_id: "synthetic-session", generation: 1, scope: "test", user: { id: "test-user", name: "Test" },
      access_expires_at: expires, refresh_expires_at: expires, absolute_expires_at: expires,
    });
    if (url === client + "/info") {
      if (changeOnDiscovery) await writeFile(file, Buffer.alloc(content.length, 1));
      return reply(200, {
        protocol: "client-v1", deployment: "standard", server_id: "test-server", api_base_path: api,
        auth_methods: ["device_code"], verification_uri: null,
      });
    }
    if (url === docs && method === "POST") {
      try {
        const form = await new Response(req, { headers }).formData();
        const part = form.get("file");
        uploads.push({
          key: headers["idempotency-key"], fields: [...form.keys()], name: part.name,
          type: part.type, bytes: Buffer.from(await part.arrayBuffer()),
        });
        return reply(201, receipt);
      } catch {
        return reply(400, { error: { message: "Invalid multipart body" } });
      }
    }
    if (url === client + "/operations/" + key) return reply(200, {
      operation_id: receipt.operation_id, status: "completed", http_status: 201, response: receipt,
    });
    if (url === api + "/jobs/job_14") return reply(200, {
      id: receipt.job_id, type: "process_document", status: "succeeded",
      source_id: receipt.source_id, document_id: receipt.id, progress: 1, attempts: 1,
      error: null, created_at: expires, started_at: expires, finished_at: expires,
    });
    reply(404, {});
  });
  t.after(async () => {
    await new Promise(done => server.close(done));
    assert.equal(dirname(resolve(home)), parent);
    assert.ok(basename(home).startsWith("sag-device-upload-"));
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const config = join(home, "config.yaml");
  await writeFile(config, JSON.stringify({
    version: 2, currentProfile: "mock", profiles: { mock: {
      url: "http://127.0.0.1:" + server.address().port,
      authMode: "device", apiBasePath: api, credentialRef: "mock",
    } },
  }));
  await writeFile(file, content);
  const env = {
    ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
    PATH: home, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home,
    TEMP: home, TMP: home, TMPDIR: home, NO_COLOR: "1", SAG_CLI_CONFIG: config, SAG_TOKEN: "mock-sag-only",
  };
  if (process.platform === "win32") {
    env.SystemRoot = process.env.SystemRoot;
    env.PATH = join(env.SystemRoot, "System32", "WindowsPowerShell", "v1.0");
  }
  async function run(exit = 0, ...flags) {
    const result = await execute(process.execPath, [
      cli, "document", "upload", file, "--source", receipt.source_id,
      "--operation-key", key, "--json", ...flags,
    ], { env, cwd: home, windowsHide: true, timeout: 20000 }).catch(error => error);
    assert.doesNotMatch(result.stdout + result.stderr, sensitive);
    const parsed = JSON.parse(result.stdout);
    assert.equal(result.code ?? 0, exit, parsed.error?.message);
    assert.equal(parsed.schema, "sag.cli.v1");
    assert.equal(parsed.ok, !exit);
    return exit ? parsed.error : parsed.data;
  }
  return { file, home, run, calls, uploads };
}

test("device SDK accepts exactly 25 MiB; one extra byte fails before any CLI request", async t => {
  const { file, run, calls } = await fixture(t);
  const limit = 25 * 1024 * 1024;
  await truncate(file, limit);
  const snapshot = await inspectPersonalUpload(file);
  assert.equal(snapshot.sizeBytes, limit);
  assert.equal(snapshot.filename, filename);
  await truncate(file, limit + 1);
  await assert.rejects(inspectPersonalUpload(file), { code: "FILE_TOO_LARGE" });
  assert.equal((await run(2)).code, "FILE_TOO_LARGE");
  assert.deepEqual(calls, []);
});

test("device upload sends one multipart file, preserves receipt, and --wait recovers by key", async t => {
  const { home, run, calls, uploads } = await fixture(t);
  assert.deepEqual(await run(), { ...receipt, operationKey: key });
  assert.deepEqual(calls, [...discovery, ["POST", docs, true]]);
  const waited = await run(0, "--wait", "--timeout", "5000");
  assert.equal(waited.accepted, true);
  assert.equal(waited.status, "pending");
  assert.equal(waited.job.id, receipt.job_id);
  assert.equal(waited.job.status, "succeeded");
  assert.equal(waited.knowledgeAvailable, null);
  assert.deepEqual(calls, [
    ...discovery, ["POST", docs, true], ...discovery,
    ["GET", client + "/operations/" + key, true], ["GET", api + "/jobs/job_14", true],
  ]);
  assert.deepEqual(uploads, [
    { key, fields: ["file"], name: filename, type: "application/octet-stream", bytes: content },
  ]);
  const raw = await readFile(join(home, "personal-operations.json"), "utf8");
  assert.doesNotMatch(raw, sensitive);
  assert.ok(!raw.includes(filename));
  const { entries } = JSON.parse(raw);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].operation, "document.upload");
  assert.equal(entries[0].completed, true);
});

test("device upload rejects same-size content changes after snapshot without a POST", async t => {
  const { run, calls } = await fixture(t, true);
  assert.equal((await run(2)).code, "FILE_CHANGED");
  assert.deepEqual(calls, discovery);
});
