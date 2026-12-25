import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { digest, type Snapshot } from "../publisher/protocol";
import { Journal, type Job, type Site } from "../publisher/v2/journal";
import { getJob, reconcile, status, type Runtime } from "../publisher/v2/jobs";
import { ensureRecoveryBoundary } from "../publisher/v2/plans";
import { directoryFrame, readFrame } from "../publisher/v2/wire";
import { boundHome, defaultHome, requireTargetHome, trialHome } from "../publisher/v2/runtime";
import { createDeviceStore } from "../publisher/v2/device";
import { createIsolatedTestCredentialStore } from "../publisher/v2/keychain";

test("同一真实仓库只允许一个活动任务库，不能用 --home 绕过未知任务", () => {
  const old = process.env.HOME;
  const fixed = defaultHome();
  try {
    process.env.HOME = tmpdir();
    assert.equal(defaultHome(), fixed);
  } finally {
    if (old === undefined) delete process.env.HOME;
    else process.env.HOME = old;
  }
  requireTargetHome(defaultHome(), "production");
  requireTargetHome(trialHome(), "trial");
  for (const wrong of [trialHome(), defaultHome() + "-other", path.join(tmpdir(), "fresh")]) {
    assert.throws(() => requireTargetHome(wrong, "production"), { code: "TARGET_MISMATCH" });
  }
  assert.throws(() => requireTargetHome(defaultHome(), "trial"));
});

test("固定 RPC 入口只选择有唯一匹配的站点，试验邀请不会回落到生产", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "blogsite-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const roots = [path.join(dir, "primary"), path.join(dir, "trial")];
  const devices = createDeviceStore({ directory: roots[1], credentials: createIsolatedTestCredentialStore(dir) });
  const invitation = await devices.issue("demo", {
    repository: "demo/site", branch: "gh-pages", baseUrl: "https://example.test/site/",
  });
  assert.equal(await boundHome(invitation, roots), roots[1]);
  const device = await devices.pair(invitation.code);
  await assert.rejects(boundHome(invitation, roots), { code: "UNAUTHORIZED" });
  assert.equal(await boundHome(device, roots), roots[1]);
  await cp(roots[1], roots[0], { recursive: true });
  await assert.rejects(boundHome(device, roots), { code: "UNAUTHORIZED" });
});

const root = path.join(process.cwd(), "contracts/publishing/protocol");
const fixture = path.join(root, "v2/examples/selection");
const auth = { clientId: "synthetic", token: "a".repeat(43) };
const request = JSON.parse(await readFile(path.join(fixture, "request.json"), "utf8"));
const source: Snapshot = JSON.parse(await readFile(path.join(root, "v1/examples/r42/snapshot.json"), "utf8"));
const bytes = await readFile(path.join(fixture, request.files[0].ref));
const frame = (meta: object, ...parts: Buffer[]) => {
  const head = Buffer.from(JSON.stringify({ ...meta, auth }) + "\n");
  return readFrame(Readable.from([head.subarray(0, 30), head.subarray(30), ...parts]));
};

test("短进程帧与授权目录交接一致，截断、额外数据和错序字节均拒绝", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "blogsite-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await cp(fixture, dir, { recursive: true });
  const body = await frame(request, bytes.subarray(0, 5), bytes.subarray(5));
  assert.deepEqual(body, await directoryFrame(dir, auth));
  for (const payload of [bytes.subarray(1), Buffer.concat([bytes, Buffer.from("x")]), Buffer.from(bytes).reverse()]) {
    await assert.rejects(frame(request, payload));
  }
  await assert.rejects(frame({ ...request, files: request.files.concat(request.files) }, bytes, bytes));
  await assert.rejects(frame({ ...request, command: "extra" }, bytes));
  await writeFile(path.join(dir, "extra.md"), "unexpected");
  await assert.rejects(directoryFrame(dir, auth));
  await rm(path.join(dir, "extra.md"));
  await symlink("a.md", path.join(dir, "pages", "link.md"));
  await assert.rejects(directoryFrame(dir, auth));
  await writeFile(path.join(dir, "request.json"), JSON.stringify({ ...request, auth }));
  await assert.rejects(directoryFrame(dir, auth));
});

const parent = "a".repeat(40);
const next = "b".repeat(40);
const site: Site = { siteId: "demo", target: source.target, mode: "rehearsal", sourceCommit: parent, enabled: true };
function job(requestId = "req-" + randomUUID()): Job {
  const identity = { requestId, siteId: site.siteId, target: site.target, baseRelease: parent,
    inputDigest: digest("input"), artifactDigest: digest("artifact"), planId: "p-" + randomUUID() };
  return { expectedHead: parent, sourceCommit: parent, clientId: "test",
    confirmation: { ...identity, confirmedAt: new Date().toISOString(), confirmedReviewIds: [], confirmedWithdrawals: [] },
    view: { ...identity, jobId: "j-" + randomUUID(), revision: 1, stage: "accepted", outcome: "running",
      pushState: "notStarted", onlineVerified: false, allowedActions: ["status"],
      backup: { local: "pending", ecs: "notConfigured" } } };
}
function seeded(name = ":memory:") {
  const journal = new Journal(name);
  journal.adopt({ releaseId: parent, builderDigest: digest("builder"), artifactDigest: digest("original"),
    snapshotDigest: digest(source) }, undefined, site);
  return journal;
}

test("两条 SQLite 连接只受理同请求一次，发起进程交接期间禁止核验抢占", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "blogsite-test-"));
  const db = path.join(dir, "test.sqlite");
  const a = seeded(db);
  const b = new Journal(db);
  t.after(async () => { a.close(); b.close(); await rm(dir, { recursive: true, force: true }); });
  const first = job();
  first.launcher = process.pid;
  assert.equal(a.accept(first).fresh, true);
  assert.equal(b.accept(first).fresh, false);
  assert.throws(() => b.claim(first.view.requestId, "verify"), { code: "TARGET_BUSY" });
  const worker = a.claim(first.view.requestId, "release");
  assert.throws(() => b.claim(first.view.requestId, "release"), { code: "TARGET_BUSY" });
  assert.equal(b.find(first.view)?.worker, process.pid);
  assert.throws(() => b.duplicate({ ...worker.confirmation, artifactDigest: digest("new") }, "test"),
    { code: "REQUEST_CONFLICT" });
  assert.throws(() => b.duplicate({ ...worker.confirmation, requestId: "req-next" }, "test"),
    { code: "PLAN_ALREADY_ACCEPTED" });
  assert.throws(() => b.bindBackup(first.view.requestId, next), { code: "REQUEST_CONFLICT" });
});

test("状态查询不重发，推送结果未知须按原父和候选提交显式对账", async t => {
  const journal = seeded();
  t.after(() => journal.close());
  const current = job();
  journal.accept(current);
  assert.equal(status(getJob({ journal, site } as Runtime, current.view)).outcome, "needsAttention");
  current.commit = next;
  current.view.pushState = "unknown";
  current.view.stage = "pushing";
  journal.update(current, true);
  let head = "c".repeat(40);
  const env = { journal, site, delivery: async () => ({ head: async () => head }) } as Runtime;
  await assert.rejects(reconcile(env, current.view.requestId, parent, next), { code: "BASE_MISMATCH" });
  assert.ok(journal.held());
  head = parent;
  await assert.rejects(reconcile(env, current.view.requestId, parent, "d".repeat(40)), { code: "TASK_CHANGED" });
  const result = await reconcile(env, current.view.requestId, parent, next);
  assert.equal(result.pushState, "notApplied");
  assert.equal(journal.held(), undefined);
  assert.equal(journal.base().releaseId, parent);
  assert.equal(journal.accept(current).fresh, false);
});

test("撤稿、旧址、未列出和附件不能因程序恢复而扩大许可", () => {
  const narrowed = structuredClone(source);
  narrowed.retiredRoutes = [narrowed.pages.pop()!.permalink];
  assert.throws(() => ensureRecoveryBoundary(narrowed, source), { code: "RECOVERY_SCOPE_CHANGED" });
  const missing = structuredClone(narrowed);
  missing.retiredRoutes = [];
  assert.throws(() => ensureRecoveryBoundary(narrowed, missing));
  const opened = structuredClone(source);
  opened.pages[2].visibility = "public";
  assert.throws(() => ensureRecoveryBoundary(source, opened));
  ensureRecoveryBoundary(source, structuredClone(source));
});
