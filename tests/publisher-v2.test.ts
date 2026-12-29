import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { cp, mkdtemp, rename, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import test, { type TestContext } from "node:test";
import { digest, type Snapshot } from "../publisher/protocol";
import { Journal, type Job, type Site } from "../publisher/v2/journal";
import { readJobStatus, reconcile, verifiedReceipt, type Runtime } from "../publisher/v2/jobs";
import { ensureRecoveryBoundary } from "../publisher/v2/plans";
import { directoryFrame, readFrame } from "../publisher/v2/wire";
import { boundHome, defaultHome, openHome, requireTargetHome, runtime } from "../publisher/v2/runtime";
import { createDeviceStore } from "../publisher/v2/device";
import { createFileCredentialStore } from "../publisher/v2/private-store";
import { authorizeWriter, maintenance, validateMaintenanceTarget } from "../publisher/v2/cli";
import { lockedBackup } from "../publisher/v2/backup-lock";
import type { Home } from "../publisher/v2/runtime";
import { productionTarget } from "../publisher/site/engagement";
import { failureMessage, jobMessage } from "../publisher/v2/guidance";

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
  for (const wrong of [defaultHome() + "-other", path.join(tmpdir(), "fresh")]) {
    assert.throws(() => requireTargetHome(wrong, "production"), { code: "TARGET_MISMATCH" });
  }
  assert.throws(() => requireTargetHome(defaultHome(), "rehearsal"), { code: "TARGET_MISMATCH" });
});

test("固定 RPC 入口只在指定任务库查找邀请和设备，不搜索相邻目录", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "blogsite-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, "primary");
  const other = path.join(dir, "other");
  const devices = createDeviceStore({ directory: root, credentials: createFileCredentialStore(dir) });
  const invitation = await devices.issue("demo", {
    repository: "demo/site", branch: "gh-pages", baseUrl: "https://example.test/site/",
  });
  await assert.rejects(boundHome(invitation, other), { code: "UNAUTHORIZED" });
  assert.equal(await boundHome(invitation, root), root);
  const device = await devices.pair(invitation.code);
  await assert.rejects(boundHome(invitation, root), { code: "UNAUTHORIZED" });
  assert.equal(await boundHome(device, root), root);
  await assert.rejects(boundHome(device, other), { code: "UNAUTHORIZED" });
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
const expires = () => new Date(Date.now() + 7100000).toISOString();
const site: Site = { siteId: "demo", target: source.target, mode: "rehearsal", sourceCommit: parent, enabled: true };
test("升级保留已发布基准及既有任务，旧的显式或默认身份都不能继承写入", t => {
  for (const legacy of [{}, { githubIdentity: "github-cli" }]) {
    const db = new Journal(":memory:");
    t.after(() => db.close());
    const old = { ...site, target: productionTarget, mode: "production" as const, enabled: true, ...legacy };
    const history = job();
    db.adopt({ releaseId: parent, builderDigest: digest("builder"), artifactDigest: digest("original"),
      snapshotDigest: digest(source) }, history, old);
    assert.equal(db.base().releaseId, parent);
    assert.equal(db.find({ requestId: history.view.requestId })?.view.jobId, history.view.jobId);
    const paused = db.site()!;
    assert.equal(paused.enabled, false);
    assert.equal(paused.credentialFormat, 1);
    assert.equal(Object.hasOwn(paused, "githubIdentity"), false);
    assert.throws(() => db.configure(old), { code: "UNAUTHORIZED" });
    db.configure({ ...paused, enabled: true });
    assert.equal(db.site()?.enabled, true);
  }
});

test("已退役的维护身份无法激活，旧设备和邀请码不进入新命名空间", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "blogsite-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const db = seeded();
  t.after(() => db.close());
  const home = { directory, journal: db, synthetic: true } as Home;
  await assert.rejects(maintenance(home, "credential", "github-cli", {}), { code: "INVALID_REQUEST" });
  const device = createDeviceStore({ directory, credentials: createFileCredentialStore(directory) });
  const invite = await device.issue("demo", source.target);
  const active = await device.pair(invite.code);
  const other = await device.issue("demo", source.target);
  await rename(path.join(directory, "devices-local-v1"), path.join(directory, "devices-v2"));
  await assert.rejects(boundHome(active, directory), { code: "UNAUTHORIZED" });
  await assert.rejects(boundHome(other, directory), { code: "UNAUTHORIZED" });
  await assert.rejects(device.authenticate(active), { code: "UNAUTHORIZED" });
  await assert.rejects(device.pair(other.code), { code: "UNAUTHORIZED" });
});
test("维护指令先检查设备、站点和显式目标，再把纯备份参数交给处理器", () => {
  const production = { ...site, mode: "production" as const, target: productionTarget };
  for (const wrong of [{ mode: "rehearsal" }, { repository: site.target.repository },
    { "base-url": site.target.baseUrl }]) {
    assert.throws(() => validateMaintenanceTarget(production, wrong), { code: "TARGET_MISMATCH" });
  }
  assert.deepEqual(validateMaintenanceTarget(site, { mode: "rehearsal", config: "test-config" }), { config: "test-config" });
  assert.deepEqual(validateMaintenanceTarget(production, { mode: "production" }), {});
});

test("读取既有任务库时拒绝未知模式，演练不接受 GitHub 站点或正式仓库", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "blogsite-test-"));
  const home = await openHome(directory, true);
  t.after(async () => {
    home.journal.close();
    await rm(directory, { recursive: true, force: true });
  });
  const db = new DatabaseSync(path.join(directory, "publisher.sqlite"));
  try {
    db.prepare("INSERT INTO settings VALUES ('site', ?)").run(JSON.stringify({ ...site, mode: "unsupported" }));
  } finally {
    db.close();
  }
  assert.throws(() => home.journal.site(), { code: "TARGET_MISMATCH" });
  for (const target of [{ ...site.target, baseUrl: "https://example.github.io/demo/" },
    { ...site.target, repository: productionTarget.repository.toLowerCase() }]) {
    assert.throws(() => runtime(home, { ...site, target }), { code: "TARGET_MISMATCH" });
  }
});

test("令牌轮换和站点启用使用同一跨进程互斥，不能在权限检查中间更换身份", async t => {
  const directory = await mkdtemp(path.join(tmpdir(), "blogsite-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await lockedBackup(path.join(directory, "maintenance.lock"), async () => {
    for (const [name, sub] of [["credential", "github"], ["credential", "github-cli"], ["enable", ""],
      ["disable", ""], ["backup", "configure"], ["backup", "enable"], ["backup", "disable"]]) {
      await assert.rejects(maintenance({ directory } as Home, name, sub, {}), { code: "MAINTENANCE_BUSY" });
    }
  });
});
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

async function sharedJournals(t: TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "blogsite-test-"));
  const db = path.join(dir, "test.sqlite");
  const first = seeded(db);
  const other = new Journal(db);
  t.after(async () => { first.close(); other.close(); await rm(dir, { recursive: true, force: true }); });
  return { first, other, dir };
}

test("两条 SQLite 连接只受理同请求一次，发起进程交接期间禁止核验抢占", async t => {
  const { first: a, other: b } = await sharedJournals(t);
  const first = job();
  first.launcher = process.pid;
  assert.equal(a.accept(first, expires()).fresh, true);
  assert.equal(b.accept(first, expires()).fresh, false);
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
  journal.accept(current, expires());
  assert.equal(readJobStatus({ journal, site } as Runtime, current.view).view.outcome, "needsAttention");
  current.commit = next;
  current.view.pushState = "unknown";
  current.view.stage = "pushing";
  journal.update(current, true);
  let head = "c".repeat(40);
  const env = { journal, site, delivery: async () => ({ head: async () => head }) } as Runtime;
  const interrupted = readJobStatus(env, current.view).view;
  assert.equal(interrupted.problem?.code, "WORKER_INTERRUPTED");
  assert.equal(readJobStatus(env, current.view).view.revision, interrupted.revision);
  await assert.rejects(reconcile(env, current.view.requestId, parent, next), { code: "BASE_MISMATCH" });
  assert.ok(journal.held());
  head = parent;
  await assert.rejects(reconcile(env, current.view.requestId, parent, "d".repeat(40)), { code: "TASK_CHANGED" });
  const result = await reconcile(env, current.view.requestId, parent, next);
  assert.equal(result.pushState, "notApplied");
  assert.ok(result.revision > interrupted.revision);
  assert.equal(readJobStatus(env, current.view).view.revision, result.revision);
  assert.equal(journal.held(), undefined);
  assert.equal(journal.base().releaseId, parent);
  assert.equal(journal.accept(current, expires()).fresh, false);
});

test("查询过程中核验进程刚写完回执并退出时，不用过期读取伪造同修订中断", t => {
  const journal = seeded();
  t.after(() => journal.close());
  const worker = job();
  worker.worker = process.pid;
  worker.ownerStarted = Date.now();
  worker.view.stage = "verifying";
  worker.view.pushState = "confirmed";
  worker.commit = next;
  journal.accept(worker, expires());
  const observed = journal.find(worker.view)!;
  const proof = verifiedReceipt(worker.confirmation, worker.view.jobId, next, worker.view.revision + 1,
    digest("verified"), [], false);
  delete worker.worker;
  Object.assign(worker.view, { stage: "verified", outcome: "completed", receipt: proof, onlineVerified: true,
    backup: proof.backup });
  journal.update(worker, false);
  // Simulate a reader resuming after the observed owner has exited.
  observed.ownerStarted = Date.now() - process.uptime() * 1000 - 86400000;
  t.mock.method(journal, "find", () => observed, { times: 1 });
  const latest = readJobStatus({ journal, site } as Runtime, worker.view).view;
  assert.deepEqual(latest, worker.view);
});

test("重启后复用旧进程号只能接管核验，不能重新交付", t => {
  const journal = seeded();
  t.after(() => journal.close());
  const current = job();
  current.worker = process.pid;
  current.ownerStarted = Date.now() - process.uptime() * 1000 - 86400000;
  journal.accept(current, expires());
  const interrupted = readJobStatus({ journal, site } as Runtime, current.view).view;
  assert.equal(interrupted.outcome, "needsAttention");
  assert.throws(() => journal.claim(current.view.requestId, "release"), { code: "PLAN_ALREADY_ACCEPTED" });
  const claimed = journal.claim(current.view.requestId, "verify");
  assert.equal(claimed.worker, process.pid);
  assert.ok(claimed.view.revision > interrupted.revision);
});

test("待纠正的 B 在暂停后只能点名 B 重新启用，不能推进 A 或清除原请求", async t => {
  const journal = seeded();
  t.after(() => journal.close());
  const waiting = job();
  waiting.view.pushState = "confirmed";
  waiting.view.outcome = "needsAttention";
  waiting.commit = next;
  journal.accept(waiting, expires());
  const checked: string[] = [];
  const runtime = { journal, site: { ...site, mode: "production", enabled: false },
    delivery: async () => ({ head: async () => next, checkWriter: async (sha: string) => { checked.push(sha); } }) } as Runtime;
  await assert.rejects(authorizeWriter(runtime, {}), { code: "TARGET_BUSY" });
  await assert.rejects(authorizeWriter(runtime, { confirm: "continue-recovery", parent }), { code: "TARGET_BUSY" });
  await authorizeWriter(runtime, { confirm: "continue-recovery", parent: next });
  assert.deepEqual(checked, [next]);
  assert.equal(journal.held()?.commit, next);
  assert.equal(journal.base().releaseId, parent);
});

test("进入受理事务时复验时效，已受理请求和拒绝记录独立去重", t => {
  const db = seeded();
  t.after(() => db.close());
  const accepted = job();
  const expired = job();
  const valid = expires();
  db.accept(accepted, valid);
  const now = Date.now() + 300001;
  t.mock.method(Date, "now", () => now);
  assert.equal(db.accept(accepted, valid).fresh, false);
  assert.throws(() => db.accept(expired, valid), { code: "CONFIRMATION_EXPIRED" });
  assert.equal(db.find(expired.view), undefined);
  db.refuse(expired.confirmation, expired.clientId, "CONFIRMATION_EXPIRED");
  assert.throws(() => db.accept(expired, valid), { code: "CONFIRMATION_EXPIRED" });
  assert.throws(() => db.duplicate({ ...expired.confirmation, inputDigest: digest("not the same") }, "test"),
    { code: "REQUEST_CONFLICT" });
  assert.throws(() => db.bindBackup(expired.view.requestId, next), { code: "REQUEST_CONFLICT" });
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

test("切换策略拒绝在途交付、跨进程构建和备份，受理时读取最新策略", async t => {
  const { first, other, dir } = await sharedJournals(t);
  const location = { kind: "local" as const, path: dir };
  const configured = { ...site, backup: { location } };
  await first.build("before-configure", async () => {
    assert.throws(() => other.configure(configured), { code: "TARGET_BUSY" });
    assert.equal(other.site()?.backup, undefined);
  });
  first.configure(configured);
  await first.build("first-build", async () => {
    await assert.rejects(other.setBackupEnabled(false, async () => {}), { code: "TARGET_BUSY" });
  });
  await assert.rejects(first.useBackup(async () => {
    await assert.rejects(other.setBackupEnabled(false, async () => {}), { code: "BACKUP_BUSY" });
    throw new Error("mock transfer error");
  }), /mock transfer/);
  const request = job();
  request.view.backup.ecs = "pending";
  await other.setBackupEnabled(false, async () => {});
  assert.equal(first.site()?.enabled, true);
  const { job: accepted } = first.accept(request, expires());
  assert.equal(accepted.view.backup.ecs, "notConfigured");
  await assert.rejects(other.setBackupEnabled(true, async () => {}), { code: "TARGET_BUSY" });
  assert.equal(first.site()?.backup, undefined);
});

test("扫描过的版本若在切换前重新传输，不能用旧的检查结果停用", async t => {
  const { first, other, dir } = await sharedJournals(t);
  first.configure({ ...site, backup: { location: { kind: "local", path: dir } } });
  const transfer = path.join(dir, "synthetic-transfer.json");
  await writeFile(transfer, "saved");
  await assert.rejects(first.setBackupEnabled(false, async () => {
    assert.equal(await readFile(transfer, "utf8"), "saved");
    // The metadata changed on another connection, but no lease remains at commit.
    await other.useBackup(async () => writeFile(transfer, "pending"));
  }), { code: "BACKUP_BUSY" });
  assert.equal(await readFile(transfer, "utf8"), "pending");
  assert.ok(first.site()?.backup);
  assert.equal(first.site()?.enabled, true);
});

test("首次配置不能改变在途发布的备份策略", () => {
  const journal = seeded();
  try {
    journal.accept(job(), expires());
    assert.throws(() => journal.configure({ ...site, backup: { location: { kind: "local", path: "sample" } } }),
      { code: "TARGET_BUSY" });
    assert.equal(journal.site()?.backup, undefined);
  } finally { journal.close(); }
});

test("未配置和暂停备份均不可创建远程传输，新站点不得凭空启用", async t => {
  const journal = seeded();
  t.after(() => journal.close());
  await assert.rejects(journal.useBackup(async () => assert.fail("unconfigured")), { code: "BACKUP_CONFIG" });
  await assert.rejects(journal.setBackupEnabled(true, async () => {}), { code: "BACKUP_CONFIG" });
  assert.equal((await journal.setBackupEnabled(false, async () => {})).enabled, true);
  const active = { ...site, backup: { location: { kind: "local" as const, path: "sample" } } };
  journal.configure(active);
  const pending = job();
  assert.equal(journal.accept(pending, expires()).job.view.backup.ecs, "pending");
  await assert.rejects(journal.setBackupEnabled(false, async () => {}), { code: "TARGET_BUSY" });
});

test("同站新旧程序连接共享受理和推送占用，未知结果不重复写入", async t => {
  const { first, other } = await sharedJournals(t);
  const accepted = job();
  first.accept(accepted, expires());
  const current = first.claim(accepted.view.requestId, "release");
  const pending = job();
  const fields = { planId: pending.view.planId, intent: "content" };
  other.add({ plan: { ...fields, inputDigest: digest(fields) } } as Parameters<Journal["add"]>[0]);
  for (const state of ["preparing", "pushing"] as const) {
    current.view.stage = state;
    if (state === "pushing") {
      current.commit = next;
      current.view.pushState = "unknown";
      current.view.outcome = "needsAttention";
      current.view.allowedActions = ["status", "verify"];
      delete current.worker;
    }
    first.update(current, true);
    assert.throws(() => other.accept(pending, expires()), { code: "TARGET_BUSY" });
    assert.equal(other.accept(accepted, expires()).fresh, false);
    assert.throws(() => other.claim(accepted.view.requestId, "release"),
      { code: state === "preparing" ? "TARGET_BUSY" : "PLAN_ALREADY_ACCEPTED" });
    assert.equal(other.held()?.view.requestId, accepted.view.requestId);
  }
});

test("用户说明区分写入中、未知、已推待查、未推送与备份失败，未知错误不回显私人输入", () => {
  const view = job().view;
  const status = () => jobMessage(view) ?? "";
  assert.match(status(), /已受理.*原请求.*docs\/publisher-v2.md#发布等待与处理/u);
  Object.assign(view, { stage: "pushing", pushState: "unknown" });
  assert.match(status(), /正在写入远端/u);
  view.outcome = "needsAttention";
  assert.match(status(), /结果未知.*候选提交.*不要换号重发/u);
  Object.assign(view, { stage: "verifying", pushState: "confirmed", allowedActions: ["status", "verify"],
    problem: { code: "DESKTOP_BUSY" } });
  assert.match(status(), /已确认推送.*浏览器验收.*继续核验原任务/u);
  Object.assign(view, { pushState: "notApplied", outcome: "failed", problem: { code: "INTERRUPTED_BEFORE_PUSH" } });
  assert.match(status(), /未写入远端/u);
  Object.assign(view, { onlineVerified: true, outcome: "completed", backup: { local: "saved", ecs: "failed" } });
  assert.match(status(), /已核验.*仅补传/u);
  view.backup.ecs = "notConfigured";
  delete view.problem;
  assert.equal(status(), "");
  for (const code of ["TARGET_BUSY", "BUILD_BUSY", "MAINTENANCE_BUSY", "BACKUP_BUSY",
    "DELIVERY_PUSH_UNKNOWN", "PAGES_DEPLOYMENT_TIMEOUT", "SITE_UPDATE_REQUIRED"]) {
    assert.match(failureMessage(code), /docs\/publisher-v2.md#发布等待与处理/u);
  }
  assert.doesNotMatch(failureMessage("synthetic-private-note"), /synthetic-private-note/u);
});

test("CLI 查看原任务只在 stderr 给出等待原因和操作，stdout 仍是单行 JSON，状态查询不改修订", async t => {
  const dir = await mkdtemp(path.join(tmpdir(), "blogsite-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const journal = seeded(path.join(dir, "publisher.sqlite"));
  const original = job();
  journal.accept(original, expires());
  original.commit = next;
  Object.assign(original.view, { stage: "pushing", outcome: "needsAttention", pushState: "unknown",
    allowedActions: ["status", "verify"], problem: { code: "DELIVERY_PUSH_UNKNOWN" } });
  journal.update(original, true);
  journal.close();
  const read = spawnSync(process.execPath, ["--import", "tsx", "publisher/cli.ts", "v2", "status",
    "--home", dir, "--request-id", original.view.requestId], { encoding: "utf8", timeout: 8000 });
  assert.equal(read.status, 0, read.stderr);
  assert.match(read.stdout, /^[^\n]+\n$/u);
  const status = JSON.parse(read.stdout);
  assert.equal(status.pushState, "unknown");
  assert.equal(status.revision, original.view.revision);
  assert.deepEqual(status.problem, { code: "DELIVERY_PUSH_UNKNOWN" });
  assert.match(read.stderr, /推送结果未知.*候选提交.*发布等待与处理/u);
  assert.ok(!read.stderr.includes(dir) && !read.stderr.includes(original.view.requestId));
});
