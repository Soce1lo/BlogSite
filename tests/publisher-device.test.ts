import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createDeviceStore } from "../publisher/v2/device";
import { createIsolatedTestCredentialStore, createKeychainStore } from "../publisher/v2/keychain";

const target = { repository: "fixture/fictional", branch: "gh-pages", baseUrl: "https://example.invalid/fictional/" } as const;

test("设备配对限期、单次使用、站点绑定和独立撤销", async (t) => {
  const temp = await realpath(tmpdir());
  const state = await mkdtemp(path.join(temp, "blogsite-devices-"));
  const secret = await mkdtemp(path.join(temp, "blogsite-test-credentials-"));
  t.after(() => Promise.all([state, secret].map((dir) => rm(dir, { force: true, recursive: true }))));
  let clock = Date.UTC(2026, 0, 1);
  const store = () => createDeviceStore({
    directory: state,
    credentials: createIsolatedTestCredentialStore(secret),
    now: () => clock,
  });

  const old = await store().issue("expired", target);
  clock = Date.parse(old.expiresAt);
  await assert.rejects(store().pair(old.code), { code: "UNAUTHORIZED" });
  const invitation = await store().issue("fixture", target);
  const attempt = await Promise.allSettled([store().pair(invitation.code), store().pair(invitation.code)]);
  const successes = attempt.flatMap((r) => r.status === "fulfilled" ? [r.value] : []);
  assert.equal(successes.length, 1);
  const [paired] = successes;
  assert.deepEqual(Object.keys(paired).sort(), ["clientId", "siteId", "target", "token"]);
  assert.equal(paired.token.length, 43);
  await assert.rejects(store().pair(invitation.code), { code: "UNAUTHORIZED" });
  await assert.rejects(store().authenticate(paired, "expired"), { code: "UNAUTHORIZED" });
  await assert.rejects(store().authenticate({ ...paired, token: "z".repeat(43) }), { code: "UNAUTHORIZED" });
  await assert.rejects(store().authenticate({ ...paired, clientId: "../clients" }), { code: "UNAUTHORIZED" });

  const second = await store().pair((await store().issue("different", target)).code);
  const folder = path.join(state, "devices-v2");
  assert.equal((await lstat(folder)).mode & 0o777, 0o700);
  assert.deepEqual(await readdir(path.join(folder, "invitations")), []);
  const clientFile = path.join(folder, "clients", paired.clientId);
  assert.equal((await lstat(clientFile)).mode & 0o777, 0o600);
  assert.equal((await readFile(clientFile, "utf8")).includes(paired.token), false);
  const credential = await readFile(path.join(secret, paired.clientId), "utf8");
  assert.match(credential, /^[a-f0-9]{64}$/u);
  assert.equal(credential.includes(paired.token), false);

  const response = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { createDeviceStore } from "./publisher/v2/device.ts";
    import { createIsolatedTestCredentialStore } from "./publisher/v2/keychain.ts";
    import { readFileSync } from "node:fs";
    const { state, secret, auth } = JSON.parse(readFileSync(0, "utf8"));
    const credentials = createIsolatedTestCredentialStore(secret);
    process.stdout.write(JSON.stringify(await createDeviceStore({ directory: state, credentials }).authenticate(auth)));
  `], { input: JSON.stringify({ state, secret, auth: { clientId: paired.clientId, token: paired.token } }), encoding: "utf8" });
  assert.deepEqual(JSON.parse(response), { clientId: paired.clientId, siteId: "fixture", target });

  assert.equal(await store().isActive(paired.clientId, "fixture", target), true);
  assert.equal(await store().isActive(paired.clientId, "different", target), false);
  assert.equal(await store().isActive(paired.clientId, "fixture", { ...target, repository: "fixture/other" }), false);
  const revoked = await Promise.all([store().revoke(paired.clientId), store().revoke(paired.clientId)]);
  assert.deepEqual(revoked.sort(), [false, true]);
  assert.equal(await store().isActive(paired.clientId, "fixture", target), false);
  await assert.rejects(store().authenticate(paired), { code: "UNAUTHORIZED" });
  assert.equal(await store().revoke(paired.clientId), false);
  assert.equal((await store().authenticate(second)).siteId, "different");
});

test("设备存储拒绝开放权限，凭证助手只通过标准输入收取数据", { skip: process.platform !== "darwin" }, async (t) => {
  const temp = await mkdtemp(path.join(tmpdir(), "blogsite-device-helper-"));
  t.after(() => rm(temp, { force: true, recursive: true }));
  const helper = path.join(temp, "helper");
  await writeFile(helper, `#!${process.execPath}
const fs = require("node:fs");
if (process.argv.length !== 2) process.exit(1);
const request = JSON.parse(fs.readFileSync(0, "utf8"));
if (request.account !== "synthetic:test") process.exit(1);
if (request.operation === "set" && request.value === "synthetic-password") process.exit(0);
if (request.operation === "delete") process.exit(0);
if (request.operation === "get") { process.stdout.write("synthetic-password"); process.exit(0); }
process.exit(1);
`, { mode: 0o700 });
  const credentials = createKeychainStore(helper);
  await credentials.set("synthetic:test", "synthetic-password");
  assert.equal(await credentials.get("synthetic:test"), "synthetic-password");
  await credentials.delete("synthetic:test");
  const open = path.join(temp, "open");
  await mkdir(open, { mode: 0o755 });
  const devices = createDeviceStore({ directory: open, credentials });
  await assert.rejects(devices.issue("fixture", target), { code: "IO_ERROR" });
});
