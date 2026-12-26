import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, link, lstat, mkdir, symlink, unlink, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createDeviceStore } from "../publisher/v2/device";
import { createFileCredentialStore } from "../publisher/v2/private-store";

const target = { repository: "fixture/fictional", branch: "gh-pages", baseUrl: "https://example.invalid/fictional/" } as const;

test("设备配对限期、单次使用、站点绑定和独立撤销", async (t) => {
  const temp = await realpath(tmpdir());
  const state = await mkdtemp(path.join(temp, "blogsite-devices-"));
  const secret = await mkdtemp(path.join(temp, "blogsite-test-credentials-"));
  t.after(() => Promise.all([state, secret].map((dir) => rm(dir, { force: true, recursive: true }))));
  let clock = Date.UTC(2026, 0, 1);
  const store = () => createDeviceStore({
    directory: state,
    credentials: createFileCredentialStore(secret),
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
  const folder = path.join(state, "devices-local-v1");
  assert.equal((await lstat(folder)).mode & 0o777, 0o700);
  assert.deepEqual(await readdir(path.join(folder, "invitations")), []);
  const clientFile = path.join(folder, "clients", paired.clientId);
  assert.equal((await lstat(clientFile)).mode & 0o777, 0o600);
  assert.equal((await readFile(clientFile, "utf8")).includes(paired.token), false);
  const credential = await readFile(path.join(secret, "credentials-v1", createHash("sha256").update(paired.clientId).digest("hex")), "utf8");
  assert.match(credential, /^[a-f0-9]{64}$/u);
  assert.equal(credential.includes(paired.token), false);

  const response = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import { createDeviceStore } from "./publisher/v2/device.ts";
    import { createFileCredentialStore } from "./publisher/v2/private-store.ts";
    import { readFileSync } from "node:fs";
    const { state, secret, auth } = JSON.parse(readFileSync(0, "utf8"));
    const credentials = createFileCredentialStore(secret);
    process.stdout.write(JSON.stringify(await createDeviceStore({ directory: state, credentials }).authenticate(auth)));
  `], { input: JSON.stringify({ state, secret, auth: { clientId: paired.clientId, token: paired.token } }), encoding: "utf8" });
  assert.deepEqual(JSON.parse(response), { clientId: paired.clientId, siteId: "fixture", target });

  assert.equal(await store().isActive(paired.clientId, "fixture", target), true);
  assert.equal(await store().isActive(paired.clientId, "different", target), false);
  assert.equal(await store().isActive(paired.clientId, "fixture", { ...target, repository: "fixture/other" }), false);
  let deletes = 0;
  const credentials = createFileCredentialStore(secret);
  const revoke = createDeviceStore({ directory: state, credentials: {
    ...credentials, async delete(id) { deletes++; await credentials.delete(id); },
  } });
  const revoked = await Promise.all(Array.from({ length: 6 }, () => revoke.revoke(paired.clientId)));
  assert.equal(revoked.filter(Boolean).length, 1);
  assert.equal(deletes, 1);
  assert.equal(await credentials.get(paired.clientId), undefined);
  assert.equal(await store().isActive(paired.clientId, "fixture", target), false);
  await assert.rejects(store().authenticate(paired), { code: "UNAUTHORIZED" });
  assert.equal(await store().revoke(paired.clientId), false);
  assert.equal((await store().authenticate(second)).siteId, "different");
});

test("凭据使用独立私有目录，轮换与撤销不会泄露路径或进入快照", async (t) => {
  const temp = await mkdtemp(path.join(tmpdir(), "blogsite-credentials-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const vault = path.join(temp, "credentials-v1");
  const store = createFileCredentialStore(temp);
  const account = "backup:production:synthetic";
  assert.equal(await store.get(account), undefined);
  assert.equal((await lstat(vault)).mode & 0o777, 0o700);
  for (const value of ["", "two\nlines", "nul\0", "x".repeat(8193)]) await assert.rejects(store.set(account, value));
  for (const name of [".", "../outside", "/file", "not\na-name"]) await assert.rejects(store.get(name));
  await store.set(account, "sample-passphrase");
  const names = await readdir(vault);
  assert.equal(names.length, 1);
  assert.match(names[0], /^[0-9a-f]{64}$/u);
  const file = path.join(vault, names[0]);
  assert.equal((await lstat(file)).mode & 0o777, 0o600);
  await store.set(account, "rotated-passphrase");
  assert.equal(await createFileCredentialStore(temp).get(account), "rotated-passphrase");
  assert.deepEqual(await readdir(vault), names);
  await store.delete(account);
  assert.equal(await store.get(account), undefined);
  assert.deepEqual(await readdir(vault), []);
});

test("凭据拒绝宽权限、软硬链接、非法字节和超长数据，保留原文件", async t => {
  const temp = await mkdtemp(path.join(tmpdir(), "blogsite-private-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const store = createFileCredentialStore(temp);
  const account = "github:sample";
  const dir = path.join(temp, "credentials-v1");
  const extra = path.join(temp, "unrelated");
  await writeFile(extra, "unrelated", { mode: 0o600 });
  await symlink(extra, dir);
  await assert.rejects(store.get(account));
  await unlink(dir);
  await store.set(account, "synthetic-value");
  const file = path.join(dir, (await readdir(dir))[0]);
  const closed = async () => {
    await assert.rejects(store.get(account));
    await assert.rejects(store.set(account, "replacement"));
    await assert.rejects(store.delete(account));
  };
  await chmod(dir, 0o750);
  await closed();
  await chmod(dir, 0o700);
  await chmod(file, 0o644);
  await closed();
  await chmod(file, 0o600);
  await writeFile(file, Buffer.from([255]));
  await assert.rejects(store.get(account));
  await writeFile(file, "x".repeat(8193));
  await closed();
  await unlink(file);
  await link(extra, file);
  await closed();
  await unlink(file);
  await symlink(extra, file);
  await closed();
  assert.equal(await readFile(extra, "utf8"), "unrelated");
  const open = path.join(temp, "open");
  await mkdir(open);
  await chmod(open, 0o755);
  await assert.rejects(createDeviceStore({ directory: open, credentials: store }).issue("fixture", target), { code: "IO_ERROR" });
});
