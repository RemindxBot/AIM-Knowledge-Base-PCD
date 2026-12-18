import assert from "node:assert/strict";
import { readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { mockSag } from "./support/mock-sag.mjs";

const client = "/demo/client/v1";
const api = client + "/api";
const source = "test_15";
const target = api + "/sources/" + source + "/documents/ingest";
const key = "synthetic-ingest-015";
const expires = "2099-01-01T00:00:00Z";
const session = {
  session_id: "synthetic-session", generation: 1, scope: "test", user: { id: "test-user", name: "Test" },
  access_expires_at: expires, refresh_expires_at: expires, absolute_expires_at: expires,
};
const info = {
  protocol: "client-v1", deployment: "standard", server_id: "test-server", api_base_path: api,
  auth_methods: ["device_code"], verification_uri: null,
};
const sensitive = /private-|模拟 输入|mock-sag-only|synthetic-session|authorization:|bearer /i;

// Only make Windows PowerShell available to the CLI's journal ACL verifier.
const nodeArgs = process.platform !== "win32" ? [] : ["--import", "data:text/javascript," +
  encodeURIComponent("import {join} from 'node:path'; process.env.PATH = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0');")];

for (const [flag, filename, input, denied] of [
  ["--text-file", "模拟 输入.md", {
    title: "private-title 中文",
    text: "\uFEFF\r\n# private-heading 🧪  \r\n\r\n    private-code\n\n- 多行 **private-body**  \n",
  }],
  ["--messages-file", "模拟 输入.json", { messages: [
    { text: "private-first 一\n第二行", author: "private-author", role: "user",
      ts: "2026-12-15T01:00:00Z", thread: "private-thread" },
    { text: "private-second 二 🧪", role: "assistant" },
  ] }],
  ["--text-file", "拒绝.md", { text: "private-denied" }, true],
]) {
  test("device ingest " + flag + (denied ? " withholds a server echo on rejection"
    : " preserves the SDK payload, operation key and original receipt"), async t => {
    const content = input.text ?? JSON.stringify(input.messages);
    const receipt = {
      id: "doc_15", source_id: source, operation_id: "op_15", job_id: "job_15",
      filename: "text.txt", content_type: "text/plain", size_bytes: Buffer.byteLength(content),
      status: "pending", chunk_count: 0, event_count: 0, progress: 0, token_usage: 0, error: null,
      created_at: expires, updated_at: expires,
    };
    const calls = [], keys = [];
    let home;
    t.after(async () => {
      if (!home) return;
      for (const file of [filename, "personal-operations.json"]) await rm(join(home, file), { force: true });
      for (const dir of [".personal-locks", "AppData/Roaming", "AppData"]) {
        await rmdir(join(home, dir)).catch(error => { if (error.code !== "ENOENT") throw error; });
      }
    });
    const mock = await mockSag(t, ({ method, path }, authenticated) => {
      calls.push([method, path, authenticated]);
      if (path === client + "/session") return { body: session };
      if (path === client + "/info") return { body: info };
      if (method === "POST" && path === target) return {
        status: denied ? 403 : 201,
        stream(res) {
          keys.push(res.req.headers["idempotency-key"]);
          res.end(JSON.stringify(denied ? { error: { message: content, code: content } } : receipt));
        },
      };
      return { status: 404 };
    }, { profile: { apiBasePath: api, authMode: "device" }, nodeArgs });
    home = mock.home;
    const file = join(home, filename);
    await writeFile(file, content, "utf8");
    const result = await mock.run("document", "ingest", "--source", source, flag, file,
      ...(input.title ? ["--title", input.title] : []), "--operation-key", key, "--json");
    assert.doesNotMatch(result.stdout + result.stderr, sensitive);
    const output = JSON.parse(result.stdout);
    assert.equal(result.code, denied ? 21 : 0, output.error?.message);
    assert.equal(output.schema, "sag.cli.v1");
    assert.equal(output.ok, !denied);
    if (denied) {
      assert.equal(output.error.code, "PERMISSION_DENIED");
      assert.equal(output.error.details.operationKey, key);
      assert.equal(output.error.details.outcome, "failed");
    } else assert.deepEqual(output.data, { ...receipt, operationKey: key });
    assert.deepEqual(calls, [
      ["GET", client + "/session", true], ["GET", client + "/info", false], ["POST", target, true],
    ]);
    assert.deepEqual(mock.requests[2].body, input);
    assert.deepEqual(keys, [key]);

    const journal = await readFile(join(home, "personal-operations.json"), "utf8");
    assert.doesNotMatch(journal, sensitive);
    const { entries } = JSON.parse(journal);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].operation, "document.ingest");
    assert.equal(entries[0].key, key);
    assert.equal(entries[0].completed, !denied);
  });
}
