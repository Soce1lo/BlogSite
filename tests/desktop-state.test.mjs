import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { claimDesktop, desktopStatus, offlineBrowserEvidence, reconcileDesktop, requireIdleDesktop, withDesktopPush } from "../publisher/v2/desktop-state.mjs";

const unsafe = { code: "DESKTOP_STATE_UNSAFE" };
const blocked = { code: "DESKTOP_BLOCKED" };
const busy = { code: "DESKTOP_BUSY" };
const empty = async () => new Map();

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

test("停止时仍在回收就互斥，结束后失败和缺少退出证明只留在本轮记录里", async t => {
  const root = await state(t);
  const lease = await claimDesktop("plugin-fixture", root);
  await lease.stopped("DESKTOP_FATAL", "checking");
  const stopFile = name(root, lease, "stop");
  const original = await read(stopFile);
  await write(stopFile, { ...original, cleaned: true });
  await assert.rejects(desktopStatus(root), unsafe);
  await write(stopFile, original);
  assert.equal((await desktopStatus(root)).state, "active");
  await assert.rejects(claimDesktop("blogsite", root), busy);
  await assert.rejects(withDesktopPush(() => assert.fail("must stay busy"), root), busy);
  await lease.finish({ reason: "DESKTOP_FATAL", cleaned: false });
  await requireIdleDesktop(root);
  const failure = await read(name(root, lease, "result"));
  assert.equal(failure.reason, "DESKTOP_FATAL");
  assert.equal(failure.cleaned, false);
  assert.deepEqual(await read(stopFile), original);
  let calls = 0;
  await withDesktopPush(() => { calls++; }, root);
  assert.equal(calls, 1);
  const next = await claimDesktop("blogsite", root);
  assert.notEqual(lease.runId, next.runId);
  assert.deepEqual(await read(name(root, lease, "result")), failure);
});

test("结束摘要受限且完整进程证据能由独立读取者复核", async t => {
  const root = await state(t);
  const lease = await claimDesktop("blogsite", root);
  const processes = rows(240);
  await lease.launched(processes.slice(0, 33));
  await lease.stopped("DESKTOP_RESOURCE_LIMIT", "connecting");
  await lease.finish({ reason: "DESKTOP_RESOURCE_LIMIT", processes, ...success });

  const status = await desktopStatus(root);
  assert.deepEqual(status, { state: "idle" });
  const resultFile = name(root, lease, "result");
  const result = await read(resultFile);
  assert.equal(result.cleaned, true);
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

  // Restore just the pointer, as a v1 client did on failure.
  await write(path.join(root, "active.json"), await read(name(root, lease, "start")));
  const treeFile = name(root, lease, "exit-tree");
  await write(treeFile, { runId: lease.runId, processes: processes.slice(0, -1) });
  await assert.rejects(reconcileDesktop(root, empty), unsafe);
  await write(treeFile, { runId: lease.runId, processes });
  assert.equal(await reconcileDesktop(root, empty), lease.runId);
  assert.deepEqual(await desktopStatus(root), { state: "idle" });
  assert.ok((await readdir(root)).includes(lease.runId + ".inactive.json"));
});

test("结束记录分别校验 owner、原因、时间和退出证据", async t => {
  const root = await state(t);
  const lease = await claimDesktop("blogsite", root);
  const processes = rows(2);
  await lease.launched(processes);
  await lease.stopped("DESKTOP_FATAL", "cleanup");
  await lease.finish({ reason: "DESKTOP_FATAL", processes, ...success });
  await write(path.join(root, "active.json"), await read(name(root, lease, "start")));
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
    await assert.rejects(reconcileDesktop(root, empty), unsafe);
  }
  await write(resultFile, result);
  const stopFile = name(root, lease, "stop");
  const stop = await read(stopFile);
  await write(stopFile, null);
  await assert.rejects(desktopStatus(root), unsafe);
  await write(stopFile, { ...stop, reason: "DESKTOP_TIMEOUT" });
  await assert.rejects(reconcileDesktop(root, empty), unsafe);
  await write(stopFile, stop);
  await rm(name(root, lease, "tree"));
  await assert.rejects(reconcileDesktop(root, empty), unsafe);
});

test("退出证明不足仍如实记为未确认，已无运行实例即可接受下一次任务", async t => {
  for (const overrides of [{ treeExited: false }, { controlReleased: false }, { processes: [] }]) {
    const root = await state(t);
    const lease = await claimDesktop("blogsite", root, empty);
    const processes = rows(2);
    await lease.launched(processes);
    await lease.stopped("DESKTOP_FATAL", "cleanup");
    await lease.finish({ reason: "DESKTOP_FATAL", ...success, processes, ...overrides });
    assert.equal((await read(name(root, lease, "result"))).cleaned, false);
    await requireIdleDesktop(root);
    await claimDesktop("plugin-fixture", root);
  }
});

test("仍存活的受管成员保持互斥，退出后无须再次确认", async t => {
  const root = await state(t);
  const processes = rows(2);
  const live = new Map([[processes[1].pid, processes[1]]]);
  const snapshot = async () => live;
  const lease = await claimDesktop("blogsite", root, snapshot);
  await lease.launched(processes);
  await lease.stopped("DESKTOP_OWNER_LOST", "checking");
  await lease.finish({ reason: "DESKTOP_OWNER_LOST", cleaned: false, processes, controlReleased: true });
  assert.equal((await desktopStatus(root, snapshot)).state, "active");
  await assert.rejects(claimDesktop("plugin-fixture", root, snapshot), busy);
  const original = await readFile(name(root, lease, "result"));
  live.clear();
  assert.equal((await desktopStatus(root, snapshot)).state, "idle");
  const next = await claimDesktop("plugin-fixture", root, snapshot);
  assert.equal((await desktopStatus(root)).runId, next.runId);
  assert.deepEqual(await readFile(name(root, lease, "result")), original);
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
  await assert.rejects(reconcileDesktop(root, empty), blocked);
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

test("完整验收只核对本轮一至两次实际记录，拒绝断言失败、错误项目、重复和残留", async t => {
  const root = await state(t);
  const table = new Map([[1, { pid: 1, parent: 0, group: 1 }]]);
  async function record(project, reason) {
    const run = await claimDesktop(project, root, empty);
    await run.launched(rows(1));
    if (!["DESKTOP_OK", "DESKTOP_CHECK_FAILED"].includes(reason)) await run.stopped(reason, "checking");
    await run.finish({ reason, ...success, processes: rows(2) });
    if (reason !== "DESKTOP_CHECK_FAILED") {
      await write(name(root, run, "services"), { runId: run.runId, events: [], warnings: [], truncated: false,
        partial: reason !== "DESKTOP_OK" });
    }
    return run.runId;
  }
  const assertion = await record("blogsite", "DESKTOP_CHECK_FAILED");
  const plugin = await record("plugin-fixture", "DESKTOP_TIMEOUT");
  const previous = await record("blogsite", "DESKTOP_RENDERER_CRASH");
  const current = await record("blogsite", "DESKTOP_OK");
  const check = ids => offlineBrowserEvidence(ids, process.pid, table, root);
  const passed = await check([previous, current]);
  assert.equal(passed.runId, current);
  assert.equal(passed.previous.reason, "DESKTOP_RENDERER_CRASH");
  assert.equal(passed.previous.runId, previous);
  assert.equal(passed.previous.servicesComplete, false);
  assert.equal(passed.servicesComplete, true);
  for (const ids of [[], [assertion, current], [plugin, current], [previous], [current, current],
    [previous, assertion, current], [current, previous]]) await assert.rejects(check(ids), unsafe);
  await write(path.join(root, previous + ".services.json"), { runId: previous, events: [{}], warnings: [], truncated: false });
  await assert.rejects(check([previous, current]), unsafe);
  assert.equal((await check([current])).runId, current);
});

test("完整验收区分连接前未观测和服务事件为零，检查阶段缺失服务记录或部分成功均不能通过", async t => {
  const root = await state(t);
  const table = new Map([[1, { pid: 1, parent: 0, group: 1 }]]);
  async function attempt(phase) {
    const run = await claimDesktop("blogsite", root, empty);
    await run.launched(rows(1));
    const reason = phase ? "DESKTOP_CONNECTION_LOST" : "DESKTOP_OK";
    if (phase) await run.stopped(reason, phase);
    await run.finish({ reason, ...success, processes: rows(1) });
    return run;
  }
  const before = await attempt("connecting"), during = await attempt("checking"), final = await attempt();
  const check = first => offlineBrowserEvidence([first.runId, final.runId], process.pid, table, root);
  const summary = { runId: final.runId, events: [], warnings: [], truncated: false };
  await write(name(root, final, "services"), summary);
  const record = await check(before);
  assert.equal(record.previous.thirdPartyEvents, null);
  assert.equal(record.previous.warnings, null);
  assert.equal(record.previous.servicesComplete, false);
  assert.equal(record.thirdPartyEvents, 0);
  await assert.rejects(check(during), unsafe);
  await write(name(root, final, "services"), { ...summary, partial: true });
  await assert.rejects(check(before), unsafe);
});
