import assert from "node:assert/strict";
import { readFile, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { mockSag } from "./support/mock-sag.mjs";

const client = "/demo/client/v1";
const api = client + "/api";
const docs = api + "/sources/A/documents";
const jobPath = api + "/jobs/J";
const key = "synthetic-wait-key";
const content = "private-synthetic-body";
const sensitive = /private-synthetic-body|mock-sag-only|synthetic-session|authorization:|bearer /i;
const expires = "2099-01-01T00:00:00Z";
const session = {
  session_id: "synthetic-session", generation: 1, scope: "test", user: { id: "test-user", name: "Test" },
  access_expires_at: expires, refresh_expires_at: expires, absolute_expires_at: expires,
};
const info = {
  protocol: "client-v1", deployment: "standard", server_id: "test-server", api_base_path: api,
  auth_methods: ["device_code"], verification_uri: null,
};
const document = {
  id: "D", source_id: "A", operation_id: "O", filename: "text.txt", content_type: "text/plain",
  size_bytes: content.length, status: "pending", chunk_count: 0, event_count: 0, progress: 0,
  token_usage: 0, error: null, created_at: expires, updated_at: expires,
};
const job = {
  id: "J", type: "process_document", status: "running", source_id: "A", document_id: "D",
  progress: 0.5, attempts: 1, error: null, created_at: expires, started_at: expires, finished_at: null,
};
const lookupJob = ["GET", jobPath, true];

// Only make Windows PowerShell available to the CLI's journal ACL verifier.
const nodeArgs = process.platform !== "win32" ? [] : ["--import", "data:text/javascript," +
  encodeURIComponent("import {join} from 'node:path'; process.env.PATH = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0');")];

async function ingest(t, receipt, reads, respond, exit = 0) {
  const calls = [];
  let home;
  t.after(async () => {
    if (!home) return;
    await rm(join(home, "personal-operations.json"), { force: true });
    for (const dir of [".personal-locks", "AppData/Roaming", "AppData"]) {
      await rmdir(join(home, dir)).catch(error => { if (error.code !== "ENOENT") throw error; });
    }
  });
  const mock = await mockSag(t, ({ method, path, body }, authenticated) => {
    calls.push([method, path, authenticated]);
    if (path === client + "/session") return { body: session };
    if (path === client + "/info") return { body: info };
    if (method === "POST" && path === docs + "/ingest" && body?.text === content) {
      return { status: 201, body: receipt };
    }
    return respond(path) ?? { status: 404 };
  }, { profile: { apiBasePath: api, authMode: "device" }, nodeArgs });
  home = mock.home;
  const result = await mock.run("document", "ingest", "--source", "A", "--text", content,
    "--operation-key", key, "--wait", "--timeout", "5000", "--json");
  assert.doesNotMatch(result.stdout + result.stderr, sensitive);
  const output = JSON.parse(result.stdout);
  assert.equal(output.schema, "sag.cli.v1");
  assert.equal(result.code, exit, output.error?.message);
  assert.equal(output.ok, exit === 0);
  assert.deepEqual(calls, [
    ["GET", client + "/session", true], ["GET", client + "/info", false],
    ["POST", docs + "/ingest", true], ...reads,
  ]);
  // A failed follow-up read must not reopen a confirmed submission.
  const journal = await readFile(join(home, "personal-operations.json"), "utf8");
  assert.doesNotMatch(journal, sensitive);
  const { entries } = JSON.parse(journal);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].key, key);
  assert.equal(entries[0].completed, true);
  if (exit !== 0) return output.error;
  const data = output.data;
  assert.equal(data.accepted, true);
  assert.equal(data.operationKey, key);
  for (const [field, original] of Object.entries(receipt)) assert.equal(data[field], original);
  return data;
}

test("device ingest --wait polls the accepted job, preserving the original document receipt", async t => {
  let count = 0;
  const result = await ingest(t, { ...document, job_id: "J" }, [lookupJob, lookupJob], path => {
    if (path === jobPath) return { body: ++count === 1 ? job
      : { ...job, status: "succeeded", progress: 1, finished_at: expires } };
  });
  assert.equal(result.job.id, "J");
  assert.equal(result.job.status, "succeeded");
  assert.equal(result.knowledgeAvailable, null);
});

test("device ingest --wait without a job ID consults only the original document", async t => {
  const target = docs + "/D";
  const result = await ingest(t, document, [["GET", target, true]], path => {
    if (path === target) return { body: {
      ...document, status: "ready", has_publication: true, progress: 100, chunk_count: 1, event_count: 1,
    } };
  });
  assert.equal(result.document.status, "ready");
  assert.equal(result.knowledgeAvailable, true);
  assert.equal(result.job ?? result.job_id ?? result.jobId ?? null, null);
});

test("device ingest --wait preserves acceptance and suggests a document check on job 403", async t => {
  const error = await ingest(t, { ...document, job_id: "J" }, [lookupJob], path => {
    if (path === jobPath) return { status: 403, body: { error: { code: "forbidden", message: "No job access" } } };
  }, 21);
  assert.equal(error.code, "PERMISSION_DENIED");
  assert.equal(error.details.accepted, true);
  assert.equal(error.details.operationKey, key);
  assert.match(JSON.stringify(error), /document (?:get|status) D --source A/);
});
