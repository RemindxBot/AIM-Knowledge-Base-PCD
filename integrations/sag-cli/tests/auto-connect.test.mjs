import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { cli } from "./support/entry.mjs";

const exec = promisify(execFile);
const moduleUrl = code => "data:text/javascript," + encodeURIComponent(code);

// Imported only by the isolated CLI child. Its keychain persists between
// commands but cannot reach the machine's credential service.
class Entry {
  constructor(service, key) { this.key = JSON.stringify([service, key]); }
  read() { return fs.existsSync("keys.json") ? JSON.parse(fs.readFileSync("keys.json", "utf8")) : {}; }
  getPassword() { return this.read()[this.key] ?? null; }
  setPassword(value) {
    if (value.includes("sag_local_unused")) process.exit(91);
    fs.writeFileSync("keys.json", JSON.stringify({ ...this.read(), [this.key]: value }));
  }
  deletePassword() {
    const entries = this.read();
    const removed = delete entries[this.key];
    fs.writeFileSync("keys.json", JSON.stringify(entries));
    return removed;
  }
}

// No listener or live fetch. Reject any other endpoint, credential or route.
async function fakeFetch(url, init = {}) {
  const { MOCK_ORIGIN, MOCK_USER, MOCK_OFFLINE } = process.env;
  const { origin, pathname } = new URL(url);
  if (origin !== MOCK_ORIGIN) process.exit(92);
  const request = (init.method ?? "GET") + " " + pathname;
  fs.appendFileSync("requests.txt", request + "\n");
  const user = { id: MOCK_USER, name: MOCK_USER, email: "", created_at: "2026-01-01T00:00:00Z" };
  const token = "fake-personal-" + new URL(url).port + "-" + user.id;
  const anonymous = ["GET /", "GET /api/v1/auth/status", "POST /api/v1/auth/login"].includes(request);
  if (new Headers(init.headers).get("authorization") !== (anonymous ? null : "Bearer " + token)) process.exit(93);
  if (MOCK_OFFLINE) throw new TypeError("simulated connection failure");
  if (request === "GET /") return Response.json({ name: "SAG" });
  if (request === "GET /api/v1/auth/status") return Response.json({ mode: "local" });
  if (request === "POST /api/v1/auth/login") {
    if (JSON.parse(init.body).name !== user.name) process.exit(94);
    return Response.json({ access_token: token, user });
  }
  if (request === "GET /api/v1/auth/me") {
    if (process.env.MOCK_EXPIRED)
      return Response.json({ error: { code: "expired_token" } }, { status: 401 });
    return Response.json(user);
  }
  if (request === "GET /api/v1/sources") return Response.json([]);
  const source = {
    id: "auto_source", name: "示例资料", description: "", source_type: "document",
    connector_kind: "file_upload", status: "active", document_count: 0, chunk_count: 0, event_count: 0,
    created_at: user.created_at, updated_at: user.created_at,
  };
  if (request === "POST /api/v1/sources") return Response.json(source, { status: 201 });
  if (request === "GET /api/v1/sources/auto_source") return Response.json(source);
  process.exit(95);
}

const keyring = moduleUrl("import fs from 'node:fs'; export " + Entry.toString());
const loader = moduleUrl("export async function resolve(s,c,n){return s==='@napi-rs/keyring'?" +
  "{shortCircuit:true,url:" + JSON.stringify(keyring) + "}:n(s,c)}");
const preload = moduleUrl("import {register,syncBuiltinESMExports} from 'node:module';" +
  "import fs from 'node:fs';import os from 'node:os';import net from 'node:net';" +
  "os.homedir=()=>process.cwd();os.userInfo=()=>({homedir:process.cwd(),username:'mock-agent'});" +
  "net.Socket.prototype.connect=()=>process.exit(96);syncBuiltinESMExports();" +
  "register(" + JSON.stringify(loader) + ");globalThis.fetch=" + fakeFetch.toString() + ";");

async function fixture(t) {
  const parent = resolve(tmpdir());
  const home = await mkdtemp(join(parent, "sag-auto-connect-"));
  t.after(async () => {
    assert.equal(dirname(resolve(home)), parent);
    assert.ok(basename(home).startsWith("sag-auto-connect-"));
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
  });
  const file = process.platform === "win32" ? join(home, "AIM-KB", "connection.json")
    : process.platform === "darwin" ? join(home, "Library", "Application Support", "SAG", "dsh-connection.json")
    : join(home, "sag", "dsh-connection.json");
  await mkdir(dirname(file), { recursive: true });
  const env = {
    HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: home,
    PATH: home, TMPDIR: home, TEMP: home, TMP: home, NO_COLOR: "1", MOCK_USER: "Alice",
    ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
    ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {}),
  };
  async function select(port) {
    env.MOCK_ORIGIN = "http://localhost:" + port;
    await writeFile(file, JSON.stringify({
      schemaVersion: 1, apiUrl: env.MOCK_ORIGIN + "/api/v1", accessToken: "sag_local_unused",
    }));
  }
  const trace = join(home, "requests.txt");
  const requests = async () => (await readFile(trace, "utf8")).split("\n").filter(Boolean);
  async function run(args, expectedError) {
    await writeFile(trace, "");
    const result = await exec(process.execPath, ["--import", preload, cli, ...args,
      ...(args.includes("--json") ? [] : ["--json"])], { cwd: home, env, windowsHide: true, timeout: 15000 })
      .catch(async error => {
        if (error.killed || !Number.isInteger(error.code) || error.code >= 90)
          assert.fail(args.join(" ") + " failed (" + (error.signal ?? error.code) +
            "). Requests: " + (await requests()).join(", "));
        return error;
      });
    assert.doesNotMatch(result.stdout + result.stderr, /sag_local_unused|fake-personal-/);
    const output = JSON.parse(result.stdout);
    assert.equal(output.error?.code, expectedError, result.stdout);
    assert.equal(output.ok, !expectedError);
    assert.equal(Boolean(result.code), Boolean(expectedError));
    return expectedError ? output.error : output.data;
  }
  await select(18171);
  return { env, select, run, requests };
}

test("no profile: discover the local API, authorize once and reuse that SAG user's own session", async t => {
  const { env, select, run, requests } = await fixture(t);
  const status = ["auth", "status"];
  const login = () => run(["auth", "login", "--name", env.MOCK_USER]);
  const list = ["source", "list"];
  const create = ["source", "create", "示例资料"];
  assert.equal((await run(status)).authenticated, false);
  for (const args of [list, create]) {
    const error = await run(args, "AUTH_REQUIRED");
    assert.match([error.message, error.hint].join(" "), /sag auth login/);
    assert.ok((await requests()).every(r => r === "GET /" || r === "GET /api/v1/auth/status"));
  }
  assert.equal((await login()).user.name, "Alice");
  assert.deepEqual(await requests(), [
    "GET /", "GET /api/v1/auth/status", "POST /api/v1/auth/login", "GET /api/v1/auth/me",
  ]);
  assert.equal((await run(status)).user.name, "Alice");
  assert.deepEqual(await run(list), []);
  const saved = await run(create);
  assert.equal(saved.outcome, "confirmed");
  assert.equal(saved.sourceId, "auto_source");
  assert.equal((await requests()).filter(r => r === "POST /api/v1/sources").length, 1);
  const original = env.MOCK_ORIGIN;
  const check = saved.checks[0];
  assert.equal(check, "sag --url " + original + " operation get " + saved.operationKey + " --json");

  await select(18172);
  assert.equal((await run(status)).authenticated, false);
  await run(list, "AUTH_REQUIRED");
  // The printed command must stay on the first port even after rediscovery.
  env.MOCK_ORIGIN = original;
  assert.equal((await run(check.split(" ").slice(1))).sourceId, saved.sourceId);
  await select(18171);
  assert.equal((await run(status)).user.name, "Alice");
  env.MOCK_USER = "Bob";
  assert.equal((await login()).user.name, "Bob");
  assert.equal((await run(status)).user.name, "Bob");
  await run(["operation", "get", saved.operationKey], "RESOURCE_NOT_FOUND");
});

test("no profile: failed discovery does not fall back to another service or credential", async t => {
  const { env, run, requests } = await fixture(t);
  env.MOCK_OFFLINE = "1";
  await run(["auth", "login", "--name", env.MOCK_USER], "NETWORK_UNREACHABLE");
  assert.deepEqual(await requests(), ["GET /"]);
});

test("no profile: expired credentials require a fresh login without automatic retry", async t => {
  const { env, run, requests } = await fixture(t);
  await run(["auth", "login", "--name", env.MOCK_USER]);
  env.MOCK_EXPIRED = "1";
  const error = await run(["source", "create", "示例资料"], "AUTH_EXPIRED");
  assert.equal(error.status, 401);
  assert.match(error.hint, /sag auth login/);
  assert.deepEqual(await requests(), ["GET /", "GET /api/v1/auth/status", "GET /api/v1/auth/me"]);
});
