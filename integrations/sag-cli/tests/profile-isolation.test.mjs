import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

// Exercise the actual profile modules in memory without opening an OS keyring.
const { outputFiles } = await build({
  stdin: {
    contents: 'export * from "./store.ts"; export * from "./resolve.ts";' +
      'export { FileSessionStore } from "../authentication/session-store.ts";' +
      'export { login } from "../authentication/auth.ts";',
    resolveDir: fileURLToPath(new URL("../src/products/sag-personal/profile/", import.meta.url)),
  },
  bundle: true, write: false, platform: "node", format: "esm", target: "node20.19",
  plugins: [{
    name: "resolve-installed-dependencies",
    setup(builder) {
      builder.onResolve({ filter: /^[@a-zA-Z]/ },
        ({ path }) => ({ path: import.meta.resolve(path), external: true }));
    },
  }],
});
const { ConfigStore, FileSessionStore, isProfileCredentialRef, resolveConnection, login } = await import(
  "data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64"));
const url = "http://127.0.0.1:9180";
const legacy = { url, credentialRef: "sag-cli/team" };
const config = { version: 1, currentProfile: "team", profiles: { team: legacy } };

test("device authorization can reopen an existing private session without resetting its Windows ACL", async t => {
  const home = await mkdtemp(join(tmpdir(), "sag-session-"));
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 3 }));
  const file = join(home, "private", "session.json");
  const pending = { endpoint: url, pendingDevice: {
    deviceCode: "synthetic", codeVerifier: "synthetic", userCode: "example",
    verificationUri: url, expiresAt: "2099-01-01T00:00:00Z", interval: 5,
  } };
  await new FileSessionStore(file).save(pending);
  const reopened = new FileSessionStore(file);
  assert.deepEqual(await reopened.read(), pending);
  await assert.rejects(reopened.save({ endpoint: "http://localhost:9190" }), { code: "CONFIG_CONFLICT" });
  await reopened.save({ endpoint: url });
  assert.deepEqual(await reopened.read(), { endpoint: url });
});

async function isolatedStore(t) {
  const home = await mkdtemp(join(tmpdir(), "sag-profile-"));
  const file = join(home, "config.yaml");
  t.after(async () => {
    await unlink(file);
    await rmdir(home);
  });
  return new ConfigStore(file);
}

test("existing authorizations survive reload, new and re-created profiles use distinct keys", async t => {
  const store = await isolatedStore(t);
  await writeFile(store.filePath, JSON.stringify(config));
  assert.equal((await store.getProfile()).credentialRef, legacy.credentialRef);
  assert.equal(await readFile(store.filePath, "utf8"), JSON.stringify(config));
  assert.equal((await store.addProfile("team", url)).credentialRef, legacy.credentialRef);

  await store.removeProfile("team");
  const first = await store.addProfile("team", url);
  assert.equal((await store.addProfile("team", url)).credentialRef, first.credentialRef);
  const other = await (await isolatedStore(t)).addProfile("team", url);
  await store.removeProfile("team");
  const next = await store.addProfile("team", "http://localhost:9190", { authMode: "device" });
  const refs = [legacy, first, other, next].map(p => p.credentialRef);
  assert.equal(new Set(refs).size, refs.length);
  for (const ref of refs) {
    assert.equal(isProfileCredentialRef("team", ref), true);
    assert.equal(isProfileCredentialRef("tea", ref), false);
    assert.equal(isProfileCredentialRef("Team", ref), false);
  }
});

test("credential references must match the entire profile name and authorized key format", () => {
  for (const ref of [undefined, "sag-cli/team/", "sag-cli/team/fake", "sag-cli/team/../work",
    "sag-cli/team/00000000-0000-0000-0000-000000000000", "sag-cli/team\n", "other/team"]) {
    assert.equal(isProfileCredentialRef("team", ref), false);
  }
  assert.equal(isProfileCredentialRef("team/work", "sag-cli/team/work"), false);
  assert.equal(isProfileCredentialRef(undefined, "sag-cli/undefined"), false);
});

test("missing agent arguments and inherited tokens cannot silently sign in to another account", async () => {
  for (const [options, environment] of [[{ profile: "" }, {}], [{ url: "" }, {}], [{}, { SAG_PROFILE: "" }]]) {
    assert.throws(() => resolveConnection(options, environment, config), { code: "INVALID_ARGUMENT" });
  }
  await assert.rejects(login({ name: "test-user", environmentToken: "other-user-token" }), { code: "CONFIG_CONFLICT" });
});

test("profile selectors reject inherited static credentials and ambiguous environment endpoints", () => {
  const token = { SAG_TOKEN: "synthetic-static-token" };
  for (const [options, environment] of [
    [{ profile: "team" }, token], [{ profile: "team", url }, token],
    [{}, { ...token, SAG_PROFILE: "team" }], [{}, { SAG_PROFILE: "team", SAG_URL: url }],
  ]) {
    assert.throws(() => resolveConnection(options, environment, config), error => {
      assert.equal(error.code, "CONFIG_CONFLICT");
      assert.ok(!JSON.stringify(error.toShape()).includes(token.SAG_TOKEN));
      return true;
    });
  }
  assert.equal(resolveConnection({}, token, config).environmentToken, token.SAG_TOKEN);
  assert.equal(resolveConnection({}, { ...token, SAG_URL: url }, config).environmentToken, token.SAG_TOKEN);
  assert.equal(resolveConnection({}, { SAG_PROFILE: "team" }, config).source, "environment-profile");
  const selected = resolveConnection({ profile: "team" },
    { SAG_PROFILE: "other", SAG_URL: "http://localhost:9910", SAG_TOKEN: " " }, config);
  assert.equal(selected.credentialRef, legacy.credentialRef);
  assert.equal(selected.url, url);
  assert.equal(selected.environmentToken, undefined);
});
