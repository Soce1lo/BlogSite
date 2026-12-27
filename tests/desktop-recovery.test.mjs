import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { browserExecutable } from "../publisher/v2/desktop-pipe.mjs";
import { corroborateHistory, corroborateUpdaterHistory, requireAbsent } from "../publisher/v2/desktop-recovery.mjs";
import { parseProcessSnapshot } from "../publisher/v2/desktop-processes.mjs";
import { archiveReviewedRun, claimDesktop, cleanupEvidence, desktopStatus, updaterEvidence } from "../publisher/v2/desktop-state.mjs";

const rejected = { code: "DESKTOP_REVIEW_REQUIRED" };
const boot = "test-boot";
const start = new Date(2026, 11, 21, 12, 0, 0);
const at = offset => new Date(start.getTime() + offset).toISOString();
const helper = browserExecutable.split("/MacOS/")[0] + "/Frameworks/Google Chrome Framework.framework/" +
  "Versions/123.4/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper";
const row = (pid, parent, command) => {
  const birth = "Mon Dec 21 12:00:00 2026";
  const identity = createHash("sha256").update(JSON.stringify([pid, birth, 800001, command])).digest("hex");
  return { pid, parent, birth, group: 800001, identity };
};
const owner = { pid: 2147483647, startedAt: at(0) };
const root = row(800001, owner.pid, browserExecutable);
const child = row(800002, root.pid, "(Google Chrome He)");
const input = { owner, processes: [root, child], stop: { stoppedAt: at(500) }, result: { endedAt: at(750) } };
const events = [
  { processID: root.pid, processImagePath: browserExecutable, timestamp: at(100) },
  { processID: child.pid, processImagePath: helper, timestamp: at(200) },
  { processID: 7, processImagePath: "/usr/libexec/runningboardd", timestamp: at(620),
    eventMessage: "[anon<Google Chrome>(501):800001] termination reported by proc_exit" },
  { processID: 8, processImagePath: "/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/Resources/WindowServer",
    timestamp: at(600), eventMessage: "Process death: - (Google Chrome) pid: 800001 in session 1" },
].map(event => ({ ...event, bootUUID: boot }));

test("按 macOS 进程状态区分完整路径、回退名、僵尸进程，枚举不完整时拒绝", () => {
  const line = (pid, state, command) => `${pid} 1 100 Mon Dec 21 12:00:00 2026 44 0.0 ${state} ${command}`;
  const main = line(process.pid, "Ss", browserExecutable);
  const table = parseProcessSnapshot([main, line(800002, "S", "(Google Chrome He)"),
    line(800003, "Z+", "<defunct>")].join("\n"));
  assert.equal(table.get(800002).incomplete, true);
  assert.equal(table.get(800003).state, "Z+");
  assert.equal(table.get(process.pid).incomplete, false);
  for (const state of ["?N", "?NE", "?NEs", "?Ns"]) {
    const mixed = parseProcessSnapshot(main + "\n" + line(800002, state, helper));
    assert.equal(mixed.get(800002).incomplete, true);
    assert.equal(mixed.get(process.pid).incomplete, false);
  }
  for (const broken of ["", main + "\nbroken", main + "\n" + main]) {
    assert.throws(() => parseProcessSnapshot(broken), { code: "DESKTOP_MONITOR_FAILED" });
  }
});

test("补证须匹配同一启动会话全部进程和两条独立死亡事件，断开连接或单独短名不够", () => {
  const verified = corroborateHistory(input, boot, events);
  assert.equal(verified.matched, 2);
  assert.deepEqual(verified.fallback, [child.pid]);
  for (const event of events) {
    assert.throws(() => corroborateHistory(input, boot, events.filter(item => item !== event)), rejected);
  }
  for (const [index, change] of [
    [0, { bootUUID: "other" }], [1, { processImagePath: "/tmp/Google Chrome Helper" }],
    [1, { timestamp: at(1500) }], [2, { timestamp: at(400) }],
    [2, { eventMessage: "client process (pid 800001) either cancelled the connection or exited" }],
    [3, { eventMessage: "Process death: (Google Chrome) pid: 8000012 in session 1" }],
  ]) {
    const changed = events.map((event, i) => i === index ? { ...event, ...change } : event);
    assert.throws(() => corroborateHistory(input, boot, changed), rejected);
  }
  for (const altered of [{ identity: "0".repeat(64) }, { group: 1234 }, { birth: "Mon Dec 21 12:00:01 2026" }]) {
    assert.throws(() => corroborateHistory({ ...input, processes: [root, { ...child, ...altered }] }, boot, events), rejected);
  }
});

test("补证拒绝原 PID 复用、同组或关联孤儿、残留工作目录、监听和无法验证的枚举", () => {
  const table = new Map([[1, { pid: 1, parent: 0, group: 1 }]]);
  const cwd = "p42\nn/example\n", listeners = "p42\nf12\n";
  requireAbsent(input, table, cwd, listeners);
  for (const proc of [{ pid: owner.pid }, { pid: child.pid }, { parent: child.pid }, { group: root.group }]) {
    assert.throws(() => requireAbsent(input, new Map([...table, [2, proc]]), cwd, listeners), rejected);
  }
  for (const [dir, open] of [[cwd, "p800002\nf5"], [cwd, ""], ["", listeners],
    [cwd + "p12\nn/tmp/blogsite-browser-test/profile", listeners], [cwd, "p42\nmalformed"]]) {
    assert.throws(() => requireAbsent(input, table, dir, open), rejected);
  }
});

test("检查期间更新器退出须有独立结束记录，缺证、同名替身或身份冲突均拒绝", () => {
  const bundled = helper.split("/Helpers/")[0] + "/Helpers/GoogleUpdater.app/Contents/MacOS/GoogleUpdater";
  const unpacked = "/private/var/folders/aa/example/T/com.google.GoogleUpdater.GoogleUpdater_chrome_Unpacker_BeginUnzipping.Abc123/GoogleUpdater.app/Contents/MacOS/GoogleUpdater";
  const updater = row(800004, root.pid, bundled);
  const pending = 800005;
  const sample = { owner, processes: [root, row(child.pid, root.pid, helper), updater],
    stop: { phase: "checking", reason: "DESKTOP_OWNER_LOST", stoppedAt: at(620) },
    result: { endedAt: at(930), cleaned: false, treeExited: false, controlReleased: true },
    observation: { kind: "unresolved", pid: pending } };
  const updaterLogs = (pid, image, ms) => [
    { processID: pid, processImagePath: image, timestamp: at(ms),
      eventMessage: "Emitted a UPDATER_PROCESS START event to the history log" },
    { processID: pid, processImagePath: image, timestamp: at(ms + 15),
      eventMessage: "Emitted a UPDATER_PROCESS END event to the history log" },
    { processID: 101, processImagePath: "/usr/libexec/opendirectoryd", timestamp: at(ms + 16),
      eventMessage: `PID: ${pid}, Client: 'GoogleUpdater', exited with 0 session(s), 0 node(s) and 0 active request(s)` },
  ];
  const history = [events[0], events[1], ...updaterLogs(updater.pid, bundled, 310),
    { ...events[2], timestamp: at(332), eventMessage: "[anon<GoogleUpdater>(501):800004] termination reported by proc_exit" },
    ...updaterLogs(pending, unpacked, 550), { ...events[2], timestamp: at(680) }, { ...events[3], timestamp: at(690) },
  ].map(e => ({ ...e, bootUUID: boot, processImageUUID: "01234567-0123-0123-0123-0123456789ab" }));
  const check = data => corroborateUpdaterHistory(sample, boot, data, new Map());
  assert.deepEqual(check(history).updaterPids, [updater.pid, pending]);
  assert.deepEqual(check(history).surveyedPids, [root.pid, child.pid, updater.pid, pending]);
  const saved = { reviewedAt: at(3300), verification: { ...check(history), controlReleased: true,
    pidsAbsent: true, groupAbsent: true, managedCwdAbsent: true, listenersAbsent: true,
    surveys: [at(1400), at(3000)] } };
  const persistent = history.filter(e => !e.processImagePath.endsWith("/opendirectoryd"));
  assert.throws(() => check(persistent), rejected);
  const replay = (data, receipt) => corroborateUpdaterHistory(sample, boot, data, new Map(), receipt);
  assert.deepEqual(replay(persistent, saved), check(history));
  for (const item of persistent) assert.throws(() => replay(persistent.filter(e => e !== item), saved), rejected);
  for (const change of [{ observedPid: 900001 }, { bootDigest: "other" }, { imageDigest: "unbound" },
    { groupAbsent: false }, { updaterPids: [pending] }, { surveyedPids: [root.pid] },
    { surveys: [at(1600)] }, { updaterExit: at(800) }, { priorProof: {} }]) {
    assert.throws(() => replay(persistent, { ...saved, verification: { ...saved.verification, ...change } }), rejected);
  }
  for (const item of history) assert.throws(() => check(history.filter(e => e !== item)), rejected);
  for (const change of [{ bootUUID: "other" }, { processImagePath: "/tmp/GoogleUpdater" },
    { processImageUUID: "11234567-0123-0123-0123-0123456789ab" }]) {
    assert.throws(() => check(history.map((e, i) => i === 6 ? { ...e, ...change } : e)), rejected);
  }
  for (const change of [{ observation: { kind: "unknown-group", pid: pending } },
    { observation: { kind: "unresolved", pid: updater.pid } },
    { result: { ...sample.result, controlReleased: false } },
    { stop: { ...sample.stop, phase: "cleanup" } }]) {
    assert.throws(() => corroborateUpdaterHistory({ ...sample, ...change }, boot, history, new Map()), rejected);
  }
});

test("旧版补证仅适用清理阶段短名疑点，独立复核不改结论、不释放锁，不允许覆盖缺失证明", async t => {
  const dir = await mkdtemp(path.join(await realpath(tmpdir()), "blogsite-review-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const lease = await claimDesktop("blogsite", dir);
  const name = key => path.join(dir, key === "active" ? "active.json" : lease.runId + "." + key + ".json");
  const read = async key => JSON.parse(await readFile(name(key), "utf8"));
  const write = async (key, value) => writeFile(name(key), JSON.stringify(value) + "\n");
  const first = { ...root, parent: process.pid };
  await lease.launched([first]);
  await lease.stopped("DESKTOP_OWNER_LOST", "cleanup");
  await lease.finish({ reason: "DESKTOP_OWNER_LOST", cleaned: false, treeExited: false,
    controlReleased: true, processes: [first, child] });
  await assert.rejects(cleanupEvidence(lease.runId, dir), rejected);
  for (const key of ["active", "start", "result"]) await write(key, { ...await read(key), pid: owner.pid });
  const result = await read("result");
  for (const key of ["tree", "exit-tree"]) {
    const tree = await read(key);
    tree.processes[0].parent = owner.pid;
    await write(key, tree);
    result[key === "tree" ? "launchEvidence" : "exitEvidence"].sha256 =
      createHash("sha256").update(await readFile(name(key))).digest("hex");
  }
  await write("result", result);
  const evidence = await cleanupEvidence(lease.runId, dir);
  await assert.rejects(updaterEvidence(lease.runId, dir), rejected);
  assert.equal(evidence.hashes.end, result.exitEvidence.sha256);
  assert.deepEqual(await read("result"), result);
  await assert.rejects(archiveReviewedRun(lease.runId, dir), rejected);
  await assert.rejects(cleanupEvidence("not-the-run", dir), rejected);
  const stop = await read("stop");
  for (const [key, changed] of [["stop", { ...stop, phase: "checking" }],
    ["result", { ...result, controlReleased: false }], ["result", { ...result, treeExited: true }]]) {
    const original = await read(key);
    await write(key, changed);
    await assert.rejects(cleanupEvidence(lease.runId, dir), rejected);
    await write(key, original);
  }
  await write("stop", { ...stop, phase: "checking" });
  await assert.rejects(updaterEvidence(lease.runId, dir), rejected);
  const observation = { runId: lease.runId, pid: 800005, kind: "unresolved" };
  await writeFile(name("observation"), JSON.stringify(observation), { mode: 0o600 });
  const checked = await updaterEvidence(lease.runId, dir);
  assert.deepEqual(checked.observation, observation);
  assert.ok(checked.hashes.observation);
  await assert.rejects(cleanupEvidence(lease.runId, dir), rejected);
  await assert.rejects(archiveReviewedRun(lease.runId, dir), rejected);
  for (const change of [{ kind: "unknown-group" }, { pid: child.pid }, { pid: owner.pid }, { runId: "other" }]) {
    await write("observation", { ...observation, ...change });
    await assert.rejects(updaterEvidence(lease.runId, dir), rejected);
  }
  assert.equal((await desktopStatus(dir)).state, "blocked");
  await write("exit-tree", { runId: lease.runId, processes: [root] });
  await assert.rejects(cleanupEvidence(lease.runId, dir), { code: "DESKTOP_STATE_UNSAFE" });
});
