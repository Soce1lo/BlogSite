import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { archiveReviewedRun, claimDesktop, desktopStatus, offlineBrowserEvidence, withDesktopPush } from "../publisher/v2/desktop-state.mjs";

const unsafe = { code: "DESKTOP_STATE_UNSAFE" };
const blocked = { code: "DESKTOP_BLOCKED" };
const busy = { code: "DESKTOP_BUSY" };
const reviewRequired = { code: "DESKTOP_REVIEW_REQUIRED" };

async function state(t) {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), "blogsite-test-state-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const read = async filename => JSON.parse(await readFile(filename, "utf8"));
const write = (filename, value) => writeFile(filename, JSON.stringify(value) + "\n", { mode: 0o600 });
const name = (root, lease, kind) => path.join(root, lease.runId + "." + kind + ".json");
const row = (pid, parent) => ({
  pid, parent, group: 800001, birth: "synthetic", identity: pid.toString(16).padStart(64, "0"),
});
const rows = count => Array.from({ length: count }, (_, index) => row(800001 + index, index ? 800001 : process.pid));
const success = { cleaned: true, treeExited: true, controlReleased: true, peakRssKiB: 1000, peakCpu: 9 };

test("离线验收报告绑定本轮进程和退出树，第三方事件或不完整证据不能通过", async t => {
  const root = await state(t);
  const lease = await claimDesktop("blogsite", root);
  const table = new Map([[1, { pid: 1, parent: 0, group: 1 }]]);
  const check = () => offlineBrowserEvidence(lease.runId, process.pid, table, root);
  await assert.rejects(check, busy);
  await lease.launched(rows(1));
  await lease.finish({ reason: "DESKTOP_OK", processes: rows(2), ...success });
  await assert.rejects(check, unsafe);
  const services = { runId: lease.runId, events: [], truncated: false, warnings: [] };
  const file = name(root, lease, "services");
  for (const changed of [{ runId: "other" }, { truncated: true }, { events: [{}] }, { warnings: ["error"] }]) {
    await write(file, { ...services, ...changed });
    await assert.rejects(check, unsafe);
  }
  await write(file, services);
  await assert.rejects(offlineBrowserEvidence(lease.runId, process.pid + 1, table, root), unsafe);
  for (const live of [{ pid: 800002 }, { parent: 800001 }, { group: 800001 }, { pid: process.pid }]) {
    table.set(2, live);
    await assert.rejects(check, unsafe);
  }
  table.delete(2);
  assert.equal((await check()).processes, 2);
  await write(name(root, lease, "exit-tree"), { runId: lease.runId, processes: rows(1) });
  await assert.rejects(check, unsafe);
  assert.equal((await desktopStatus(root)).state, "idle");
});

test("只有记录确实不存在才空闲，其他权限或格式错误都会拦截", async t => {
  const root = await state(t);
  assert.deepEqual(await desktopStatus(path.join(root, "absent")), { state: "idle" });
  assert.deepEqual(await desktopStatus(root), { state: "idle" });
  const lock = path.join(root, "active.json");
  for (const value of [null, false, [], {}, { runId: "has-no-owner" }]) {
    await write(lock, value);
    await assert.rejects(desktopStatus(root), unsafe);
    await assert.rejects(withDesktopPush(() => assert.fail("push must stay blocked"), root), unsafe);
  }
  await rm(lock);
  await symlink(path.join(root, "absent"), lock);
  await assert.rejects(desktopStatus(root), unsafe);
  await rm(lock);
  const lease = await claimDesktop("blogsite", root);
  await chmod(lock, 0o644);
  await assert.rejects(desktopStatus(root), unsafe);
  await chmod(lock, 0o600);
  assert.equal((await desktopStatus(root)).runId, lease.runId);
  const publicDirectory = path.join(root, "public");
  await mkdir(publicDirectory);
  await chmod(publicDirectory, 0o755);
  await assert.rejects(desktopStatus(publicDirectory), unsafe);
});

test("首次停止记录和不完整清理永久阻塞，无法伪造可归档的停止记录", async t => {
  const root = await state(t);
  const lease = await claimDesktop("plugin-fixture", root);
  await lease.stopped("DESKTOP_FATAL", "checking");
  const stopFile = name(root, lease, "stop");
  const original = await read(stopFile);
  await write(stopFile, { ...original, cleaned: true });
  await assert.rejects(archiveReviewedRun(lease.runId, root), unsafe);
  await write(stopFile, original);
  await assert.rejects(archiveReviewedRun(lease.runId, root), reviewRequired);
  await lease.finish({ reason: "DESKTOP_FATAL", cleaned: false });
  assert.deepEqual(await desktopStatus(root), {
    state: "blocked", project: "plugin-fixture", runId: lease.runId, pid: process.pid,
    reason: "DESKTOP_FATAL", cleaned: false,
  });
  await assert.rejects(archiveReviewedRun(lease.runId, root), reviewRequired);
  await assert.rejects(withDesktopPush(() => assert.fail("push must stay blocked"), root), blocked);
});

test("结束摘要受限且完整进程证据能由独立读取者复核", async t => {
  const root = await state(t);
  const lease = await claimDesktop("blogsite", root);
  const processes = rows(240);
  await lease.launched(processes.slice(0, 33));
  await lease.stopped("DESKTOP_RESOURCE_LIMIT", "connecting");
  await lease.finish({ reason: "DESKTOP_RESOURCE_LIMIT", processes, ...success });

  const status = await desktopStatus(root);
  assert.equal(status.cleaned, true);
  const resultFile = name(root, lease, "result");
  const result = await read(resultFile);
  assert.ok((await stat(resultFile)).size <= 4096);
  assert.equal(result.launchEvidence.count, 33);
  assert.equal(result.exitEvidence.count, processes.length);
  assert.ok((await stat(name(root, lease, "exit-tree"))).size > 4096);
  assert.deepEqual((await read(name(root, lease, "exit-tree"))).processes, processes);

  const moduleUrl = new URL("../publisher/v2/desktop-state.mjs", import.meta.url).href;
  const source = "import {desktopStatus} from " + JSON.stringify(moduleUrl) + ";" +
    "console.log(JSON.stringify(await desktopStatus(process.argv[1])));";
  const independent = execFileSync(process.execPath, ["--input-type=module", "-e", source, root], {
    cwd: root, encoding: "utf8",
  });
  assert.deepEqual(JSON.parse(independent), status);

  const treeFile = name(root, lease, "exit-tree");
  await write(treeFile, { runId: lease.runId, processes: processes.slice(0, -1) });
  await assert.rejects(archiveReviewedRun(lease.runId, root), unsafe);
  await write(treeFile, { runId: lease.runId, processes });
  const reviews = await Promise.allSettled([
    archiveReviewedRun(lease.runId, root), archiveReviewedRun(lease.runId, root),
  ]);
  assert.equal(reviews.filter(review => review.status === "fulfilled").length, 1);
  assert.deepEqual(await desktopStatus(root), { state: "idle" });
  assert.ok((await readdir(root)).includes(lease.runId + ".archived.json"));
});

test("结束记录分别校验 owner、原因、时间和退出证据", async t => {
  const root = await state(t);
  const lease = await claimDesktop("blogsite", root);
  const processes = rows(2);
  await lease.launched(processes);
  await lease.stopped("DESKTOP_FATAL", "cleanup");
  await lease.finish({ reason: "DESKTOP_FATAL", processes, ...success });
  const resultFile = name(root, lease, "result");
  const result = await read(resultFile);
  for (const corrupt of [
    null,
    { ...result, pid: result.pid + 1 },
    { ...result, reason: "DESKTOP_TIMEOUT" },
    { ...result, endedAt: "2025-01-01T00:00:00.000Z" },
    { ...result, controlReleased: false },
    { ...result, treeExited: false },
    { ...result, exitEvidence: null },
  ]) {
    await write(resultFile, corrupt);
    await assert.rejects(desktopStatus(root), unsafe);
    await assert.rejects(archiveReviewedRun(lease.runId, root), unsafe);
  }
  await write(resultFile, result);
  const stopFile = name(root, lease, "stop");
  const stop = await read(stopFile);
  await write(stopFile, null);
  await assert.rejects(desktopStatus(root), unsafe);
  await write(stopFile, { ...stop, reason: "DESKTOP_TIMEOUT" });
  await assert.rejects(archiveReviewedRun(lease.runId, root), unsafe);
  await write(stopFile, stop);
  await rm(name(root, lease, "tree"));
  await assert.rejects(archiveReviewedRun(lease.runId, root), unsafe);
});

test("缺少任一退出证明或启动进程身份时，finish 保留当轮阻塞", async t => {
  for (const overrides of [{ treeExited: false }, { controlReleased: false }, { processes: [] }]) {
    const root = await state(t);
    const lease = await claimDesktop("blogsite", root);
    const processes = rows(2);
    await lease.launched(processes);
    await lease.stopped("DESKTOP_FATAL", "cleanup");
    await lease.finish({ reason: "DESKTOP_FATAL", ...success, processes, ...overrides });
    assert.equal((await desktopStatus(root)).cleaned, false);
    await assert.rejects(archiveReviewedRun(lease.runId, root), reviewRequired);
  }
  const root = await state(t);
  const lease = await claimDesktop("blogsite", root);
  await lease.finish({ reason: "DESKTOP_OK", ...success, processes: rows(2) });
  assert.equal((await desktopStatus(root)).cleaned, false);
  await assert.rejects(claimDesktop("plugin-fixture", root), blocked);
});

test("push 与两个桌面项目占用同一把锁，完成和普通错误均释放", async t => {
  const root = await state(t);
  let started;
  let continuePush;
  const entered = new Promise(resolve => { started = resolve; });
  const finish = new Promise(resolve => { continuePush = resolve; });
  const pending = withDesktopPush(async () => { started(); return finish; }, root);
  await entered;
  for (const project of ["blogsite", "plugin-fixture"]) {
    await assert.rejects(claimDesktop(project, root), busy);
  }
  await assert.rejects(withDesktopPush(() => assert.fail("second push must stay blocked"), root), busy);
  continuePush("published");
  assert.equal(await pending, "published");
  const failure = new Error("synthetic failure");
  await assert.rejects(withDesktopPush(() => { throw failure; }, root), error => error === failure);
  assert.deepEqual(await desktopStatus(root), { state: "idle" });

  const desktop = await claimDesktop("plugin-fixture", root);
  await assert.rejects(withDesktopPush(() => assert.fail("push must stay blocked"), root), busy);
  const processes = rows(2);
  await desktop.launched(processes);
  await desktop.finish({ reason: "DESKTOP_OK", processes, ...success });
  assert.equal(await withDesktopPush(() => "published", root), "published");
});

test("push owner 失联保留记录，释放期间发现 owner 改动会失败关闭", async t => {
  const root = await state(t);
  const lock = path.join(root, "active.json");
  let replacement;
  await assert.rejects(withDesktopPush(async () => {
    replacement = { ...await read(lock), pid: 2147483647 };
    await write(lock, replacement);
  }, root), unsafe);
  assert.deepEqual(await read(lock), replacement);
  assert.equal((await desktopStatus(root)).reason, "DESKTOP_OWNER_LOST");
  await assert.rejects(withDesktopPush(() => assert.fail("push must stay blocked"), root), blocked);
  await assert.rejects(claimDesktop("blogsite", root), blocked);
  await assert.rejects(archiveReviewedRun(replacement.runId, root), reviewRequired);
});

test("同时申请只有一个执行者", async t => {
  const root = await state(t);
  const desktopAttempts = Promise.allSettled([
    claimDesktop("blogsite", root),
    claimDesktop("plugin-fixture", root),
  ]);
  const [pushAttempt] = await Promise.allSettled([withDesktopPush(() => desktopAttempts, root)]);
  const attempts = [pushAttempt, ...await desktopAttempts];
  assert.equal(attempts.filter(attempt => attempt.status === "fulfilled").length, 1);
});
