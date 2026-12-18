import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { PersonalSessionClient, SagClient } from "@zleap-ai/sag-sdk/personal";
import { mockSag } from "./support/mock-sag.mjs";

const client = "/demo/client/v1";
const profile = { apiBasePath: client + "/api", authMode: "device" };
const create = ["source", "create", "Synthetic source", "--json"];
const expires = "2099-01-01T00:00:00Z";
const session = {
  session_id: "simulation-session", generation: 1, scope: "test",
  access_expires_at: expires, refresh_expires_at: expires, absolute_expires_at: expires,
  user: { id: "synthetic-user", name: "Test" },
};
const info = {
  protocol: "client-v1", deployment: "standard", server_id: "synthetic-server",
  api_base_path: profile.apiBasePath, auth_methods: ["device_code"], verification_uri: null,
};

function check(result, exitCode = 0, errorCode) {
  assert.doesNotMatch(result.stdout + result.stderr, /mock-sag-only|simulation-session|authorization:|bearer /i);
  const response = JSON.parse(result.stdout);
  assert.equal(response.schema, "sag.cli.v1");
  assert.equal(result.code, exitCode);
  assert.equal(response.ok, exitCode === 0);
  assert.equal(response.error?.code, errorCode);
  return response.data;
}

// The mock runner supplies a synthetic token for an already authorized device.
// Check the public and authenticated routes without touching a real session store.
test("client-v1 uses the active session and original SDK operation and business paths", async t => {
  const operation = { operation_id: "test-op", status: "pending", http_status: null, response: null };
  const calls = [];
  const { run } = await mockSag(t, ({ method, path }, authenticated) => {
    calls.push([method, path, authenticated]);
    if (path === client + "/session") return { body: session };
    if (path === client + "/operations/test-operation-01") return { body: operation };
    if (path === profile.apiBasePath + "/sources") return { body: [] };
    // A server not speaking client-v1 must fail SDK validation before a write
    // can be journaled or attempted, even when the session itself was valid.
    if (path === client + "/info") return { body: { ...info, protocol: "legacy" } };
    return { status: 404 };
  }, { profile });
  const auth = check(await run("auth", "status", "--json"));
  assert.equal(auth.authenticated, true);
  assert.equal(auth.user.id, session.user.id);
  assert.deepEqual(check(await run("operation", "get", "test-operation-01", "--json")), operation);
  assert.deepEqual(check(await run("source", "list", "--json")), []);
  check(await run(...create), 70, "INVALID_RESPONSE");
  assert.deepEqual(calls, [
    ["GET", client + "/session", true],
    ["GET", client + "/operations/test-operation-01", true],
    ["GET", profile.apiBasePath + "/sources", true],
    ["GET", client + "/session", true],
    ["GET", client + "/info", false],
  ]);
});

// Exercise the actual SDK device exchange and mutation separately from the
// CLI's platform-specific session files, keychain and operation journal.
test("SDK device authorization, strict client-v1 write and local expiry stay in memory", async () => {
  const origin = "http://127.0.0.1:1";
  const calls = [];
  let state = null;
  const store = {
    async read() { return structuredClone(state); },
    async save(value) { state = structuredClone(value); },
    async remove() { state = null; },
    exclusive(operation) { return operation(); },
  };
  const source = {
    id: "example", name: "Synthetic", source_type: "document", connector_kind: "file_upload",
    description: "", status: "active", document_count: 0, chunk_count: 0, event_count: 0,
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
  };
  const input = { name: source.name };
  const write = { idempotencyKey: "test-operation-01" };
  let challenge;
  async function fetchImplementation(url, init) {
    const { method, headers } = init;
    const body = init.body ? JSON.parse(init.body) : {};
    const authenticated = headers.get("authorization") === "Bearer device-access-only";
    calls.push([method, url.href, authenticated]);
    if (url.pathname === profile.apiBasePath + "/sources") {
      assert.equal(headers.get("idempotency-key"), write.idempotencyKey);
      assert.deepEqual(body, input);
      return Response.json(source, { status: 201 });
    }
    assert.equal(headers.has("authorization"), false);
    if (url.pathname === client + "/info") return Response.json(info);
    if (url.pathname === client + "/device/code") {
      assert.equal(body.code_challenge_method, "S256");
      challenge = body.code_challenge;
      return Response.json({ device_code: "test-device", user_code: "TEST",
        verification_uri: origin + "/approve", expires_in: 120, interval: 0 });
    }
    if (body.grant_type === "urn:ietf:params:oauth:grant-type:device_code" && body.device_code === "test-device")
      return Response.json({ exchange_ticket: "test-ticket", expires_in: 120 });
    assert.equal(body.grant_type, "urn:sag:params:oauth:grant-type:device-ticket");
    assert.equal(body.exchange_ticket, "test-ticket");
    assert.equal(createHash("sha256").update(body.code_verifier).digest("base64url"), challenge);
    return Response.json({ ...session, token_type: "Bearer",
      access_token: "device-access-only", refresh_token: "device-refresh-only" });
  }
  const options = { origin, apiBasePath: profile.apiBasePath, fetchImplementation };
  const device = new PersonalSessionClient({ ...options, store });
  const result = await device.completeAuthorization(await device.beginAuthorization());
  assert.equal(result.authenticated, true);
  assert.doesNotMatch(JSON.stringify(result), /device-access-only|device-refresh-only|test-ticket/);
  const sdk = new SagClient({ ...options, token: () => device.accessToken() });
  const invalid = { code: "INVALID_ARGUMENT" };
  const legacy = new SagClient({ origin, apiBasePath: "/api/v1", fetchImplementation, token: "test-legacy" });
  await assert.rejects(legacy.createSource(input, write), invalid);
  await assert.rejects(sdk.createSource({ ...input, extra: true }, write), invalid);
  await assert.rejects(sdk.createSource(input, {}), invalid);
  assert.deepEqual(await sdk.createSource(input, write), source);
  const past = "2001-01-01T00:00:00Z";
  Object.assign(state.token, { access_expires_at: past, refresh_expires_at: past, absolute_expires_at: past });
  await assert.rejects(sdk.createSource(input, write), { code: "AUTH_EXPIRED" });
  assert.deepEqual(calls, [
    ["GET", origin + client + "/info", false],
    ["POST", origin + client + "/device/code", false],
    ["POST", origin + client + "/token", false],
    ["POST", origin + client + "/token", false],
    ["POST", origin + profile.apiBasePath + "/sources", true],
  ]);
});

test("an expired device session stops before discovery or any legacy fallback", async t => {
  const { run, requests } = await mockSag(t, () => ({
    status: 401, body: { error: { code: "expired_token", message: "Expired mock-sag-only" } },
  }), { profile });
  check(await run(...create), 20, "AUTH_EXPIRED");
  assert.deepEqual(requests, [{ method: "GET", path: client + "/session", body: null }]);
});

test("existing legacy write commands still reject an authenticated loopback profile", async t => {
  const { run, requests, home } = await mockSag(t, () => ({ status: 500 }),
    { profile: { authMode: "legacy", apiBasePath: "/api/v1" } });
  const file = join(home, "synthetic.txt");
  await writeFile(file, "Synthetic sample");
  try {
    for (const args of [
      create,
      ["document", "ingest", "--source", "A", "--text", "sample", "--json"],
      ["document", "upload", file, "--source", "A", "--json"],
      ["document", "reprocess", "D", "--source", "A", "--json"],
      ["document", "delete", "D", "--source", "A", "--yes", "--json"],
    ]) {
      const result = await run(...args);
      check(result, 2, "INVALID_ARGUMENT");
      assert.match(JSON.parse(result.stdout).error.message, /client-v1/);
    }
  } finally {
    await unlink(file);
  }
  assert.deepEqual(requests, []);
});
