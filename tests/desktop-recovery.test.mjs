import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { browserExecutable } from "../publisher/v2/desktop-pipe.mjs";
import { browserStillRunning, withDesktopTransition } from "../publisher/v2/desktop-recovery.mjs";
import { parseProcessSnapshot } from "../publisher/v2/desktop-processes.mjs";
import { claimDesktop, desktopStatus, reconcileDesktop } from "../publisher/v2/desktop-state.mjs";

const helper = browserExecutable.split("/MacOS/")[0] + "/Frameworks/Google Chrome Framework.framework/" +
  "Versions/123.4/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper";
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

const first = { pid: 810001, parent: process.pid, group: 810001, birth: "start", identity: "a".repeat(64) };
const other = { ...first, pid: 810002, parent: first.pid, group: 810002, identity: "b".repeat(64) };
const table = (...rows) => new Map(rows.map(row => [row.pid, row]));
const empty = async () => table();

async function legacy(t, project = "plugin-fixture") {
  const dir = await mkdtemp(path.join(await realpath(tmpdir()), "desktop-old-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const lease = await claimDesktop(project, dir, empty);
  const file = key => path.join(dir, key === "active" ? "active.json" : lease.runId + "." + key + ".json");
  const read = key => readFile(file(key));
  const pointer = await read("active");
  await lease.launched([first]);
  await lease.stopped("DESKTOP_OWNER_LOST", "checking");
  await lease.finish({ reason: "DESKTOP_OWNER_LOST", cleaned: false, treeExited: false, controlReleased: true,
    processes: [first, other], observation: { kind: "unresolved", pid: other.pid } });
  await writeFile(file("active"), pointer, { mode: 0o600, flag: "wx" });
  return { dir, lease, file, read, pointer };
}

test("当前身份或专属进程组仍占用时不放行，其他人复用 PID 不算原实例", () => {
  const ids = table(first, other);
  for (const entry of [first, { ...other, parent: 1 }, { ...other, incomplete: true, identity: "short" },
    { ...other, state: "Z", identity: "defunct" }, { ...first, pid: 810004, parent: 1 }]) {
    assert.equal(browserStillRunning(ids, table(entry)), true);
  }
  for (const entry of [{ ...first, birth: "later" }, { ...other, group: 3 }, { ...other, birth: "later" }]) {
    assert.equal(browserStillRunning(ids, table(entry)), false);
  }
  assert.equal(browserStillRunning(ids, table()), false);
});

test("两项目的旧失败只读显示空闲，正常申请移交指针，原始日志逐字节保留", async t => {
  for (const project of ["plugin-fixture", "blogsite"]) {
    const { dir, lease, read, pointer } = await legacy(t, project);
    const names = ["start", "tree", "stop", "exit-tree", "result", "observation"];
    const before = await Promise.all(names.map(read));
    const files = await readdir(dir);
    assert.deepEqual(await desktopStatus(dir, empty), { state: "idle" });
    assert.deepEqual(await readdir(dir), files);
    assert.deepEqual(await read("active"), pointer);
    const next = await claimDesktop(project === "plugin-fixture" ? "blogsite" : "plugin-fixture", dir, empty);
    assert.notEqual(next.runId, lease.runId);
    assert.deepEqual(await read("inactive"), pointer);
    assert.deepEqual(await Promise.all(names.map(read)), before);
    assert.equal(JSON.parse(await read("result")).cleaned, false);
    assert.equal(JSON.parse(await read("active")).runId, next.runId);
  }
});

test("旧占用并发移交只允许一个新执行者，不会覆盖新租约", async t => {
  const { dir, read, pointer } = await legacy(t);
  const attempts = await Promise.allSettled(Array.from({ length: 16 }, (_, i) =>
    claimDesktop(i % 2 ? "blogsite" : "plugin-fixture", dir, empty)));
  const accepted = attempts.filter(x => x.status === "fulfilled");
  assert.equal(accepted.length, 1);
  assert.deepEqual(await read("inactive"), pointer);
  assert.equal(JSON.parse(await read("active")).runId, accepted[0].value.runId);
  await assert.rejects(reconcileDesktop(dir, empty), { code: "DESKTOP_BUSY" });
});

test("移交复查时仍有活动实例或现有目标时保留原占用", async t => {
  const { dir, read, pointer, file } = await legacy(t);
  let calls = 0;
  await assert.rejects(reconcileDesktop(dir, async () => ++calls === 1 ? table() : table(other)),
    { code: "DESKTOP_BUSY" });
  assert.deepEqual(await read("active"), pointer);
  await symlink(file("start"), file("inactive"));
  await assert.rejects(reconcileDesktop(dir, empty), { code: "DESKTOP_STATE_UNSAFE" });
  assert.deepEqual(await read("active"), pointer);
  assert.deepEqual(await read("start"), pointer);
});

test("迁移互斥不会因工作抛错遗留持有者，非私有文件和符号链接不能作为互斥文件", async t => {
  const { dir, file } = await legacy(t);
  await assert.rejects(withDesktopTransition(dir, () => { throw new Error("synthetic"); }), /synthetic/u);
  await withDesktopTransition(dir, async () => {
    await assert.rejects(withDesktopTransition(dir, () => assert.fail()), { code: "DESKTOP_BUSY" });
  });
  const lock = path.join(dir, "transition.lock");
  await rm(lock);
  await symlink(file("start"), lock);
  await assert.rejects(reconcileDesktop(dir, empty));
});

test("未写完结果的旧 Chromium 运行随监督进程退出而释放，仍在运行的子树不能抢占", async t => {
  const { dir, file, read } = await legacy(t);
  const dead = 2147483647;
  for (const key of ["active", "start"]) {
    await writeFile(file(key), JSON.stringify({ ...JSON.parse(await read(key)), pid: dead }));
  }
  for (const key of ["tree", "exit-tree"]) {
    const tree = JSON.parse(await read(key));
    tree.processes[0].parent = dead;
    await writeFile(file(key), JSON.stringify(tree));
  }
  await rm(file("result"));
  await assert.rejects(claimDesktop("blogsite", dir, async () => table(other)), { code: "DESKTOP_BUSY" });
  assert.equal((await desktopStatus(dir, empty)).state, "idle");
  await assert.rejects(reconcileDesktop(dir, empty, "other"), { code: "DESKTOP_BUSY" });
  await rm(file("stop"));
  await claimDesktop("blogsite", dir, empty);
});

test("原监督进程被终止后，系统释放移交互斥，旧运行号不用人工维护", async t => {
  const { dir, lease } = await legacy(t);
  const { execFileSync } = await import("node:child_process");
  const moduleUrl = new URL("../publisher/v2/desktop-recovery.mjs", import.meta.url).href;
  const code = 'import { withDesktopTransition } from ' + JSON.stringify(moduleUrl) +
    ';await withDesktopTransition(process.argv[1], async () => process.exit(0))';
  execFileSync(process.execPath, ["--input-type=module", "-e", code, dir], { cwd: dir, stdio: "pipe", timeout: 6000 });
  assert.equal(await reconcileDesktop(dir, empty), lease.runId);
  assert.deepEqual(await desktopStatus(dir, empty), { state: "idle" });
});
