import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { chmod, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { hostDiagnostics, supervise, withChromium } from "../publisher/v2/desktop-guard.mjs";
import { claimDesktop, desktopStatus, requireIdleDesktop, withDesktopPush } from "../publisher/v2/desktop-state.mjs";
import { processTree, processSnapshot } from "../publisher/v2/desktop-processes.mjs";

async function state(t) {
  const dir = await mkdtemp(path.join(await realpath(tmpdir()), "blogsite-test-guard-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const never = () => new Promise(() => {});
const tick = { retry: false, pollMs: 8, runMs: 700, connectMs: 250, closeMs: 10 };
const row = (pid, parent, group, identity = "owned-" + pid) =>
  ({ pid, parent, group, identity: createHash("sha256").update(identity).digest("hex"), birth: "Mon Dec 21 12:00:00 2026", rss: 40, cpu: 1 });

function fixture() {
  const owner = 700001, child = owner + 1, stranger = owner + 2;
  const table = new Map([row(owner, process.pid, owner), row(child, owner, owner),
    row(stranger, process.pid, stranger)].map(v => [v.pid, v]));
  const sent = [];
  const host = {
    pid: owner,
    onExit(notify) { this.exit = notify; },
    onDiagnostic(notify) { this.log = notify; },
    async connect() { return this; },
    controlReleased: async () => true,
    async close() { table.delete(owner); table.get(child).parent = 1; },
  };
  const driver = {
    launches: 0,
    async launch() { this.launches++; return host; },
    snapshot: async () => new Map(table),
    signal(pid, signal) {
      assert.equal(pid, child);
      sent.push([pid, signal]);
      if (signal === "SIGKILL") table.delete(pid);
    },
  };
  return { host, driver, owner, child, stranger, sent, table };
}

async function results(root) {
  const files = (await readdir(root)).filter(name => name.endsWith(".result.json"));
  return Promise.all(files.map(async file => JSON.parse(await readFile(path.join(root, file)))));
}

async function result(root) {
  const records = await results(root);
  assert.equal(records.length, 1);
  return records[0];
}

test("跨项目互斥，首次故障如实保留，另一进程可继续验收，日志不存诊断原文", async t => {
  const root = await state(t);
  const f = fixture();
  const before = process.listenerCount("SIGTERM");
  const run = supervise("blogsite", f.driver, async host => {
    assert.equal((await desktopStatus(root)).state, "active");
    await assert.rejects(claimDesktop("plugin-fixture", root), { code: "DESKTOP_BUSY" });
    host.log("untrusted path and payload. [pid:FA");
    host.log("TAL:synthetic] private-data");
    host.log("SIGABRT");
    return never();
  }, { testRoot: root, ...tick });
  await assert.rejects(run, { code: "DESKTOP_FATAL" });
  const stateAfter = await result(root);
  assert.equal(stateAfter.cleaned, true);
  assert.equal(stateAfter.project, "blogsite");
  assert.equal(stateAfter.reason, "DESKTOP_FATAL");
  assert.equal(f.driver.launches, 1);
  assert.equal(f.table.size, 1);
  assert.ok(f.table.has(f.stranger));
  assert.deepEqual(f.sent, [[f.child, "SIGTERM"], [f.child, "SIGKILL"]]);
  assert.equal(process.listenerCount("SIGTERM"), before);
  const other = execFileSync(process.execPath, ["--input-type=module", "-e", [
    'import { claimDesktop } from "./publisher/v2/desktop-state.mjs";',
    'const lease = await claimDesktop("plugin-fixture", process.argv[1]);',
    'await lease.stopped("DESKTOP_START_FAILED", "startup");',
    'await lease.finish({reason:"DESKTOP_START_FAILED",cleaned:false});',
    'console.log(lease.runId);',
  ].join("\n"), root], { encoding: "utf8" });
  assert.notEqual(other.trim(), stateAfter.runId);
  await requireIdleDesktop(root);
  assert.equal((await results(root)).length, 2);
  assert.ok((await readdir(root)).includes(stateAfter.runId + ".stop.json"));
  for (const name of await readdir(root)) {
    const log = await readFile(path.join(root, name), "utf8");
    assert.doesNotMatch(log, /untrusted|private-data|127\.0\.0\.1/u);
  }
});

test("目标仅支持两个受控用途，从未授予真实桌面宿主启动能力", async t => {
  const root = await state(t);
  const f = fixture();
  await assert.rejects(supervise("obsidian", f.driver, never, { testRoot: root }),
    { code: "DESKTOP_HOST_PROHIBITED" });
  await assert.rejects(withChromium({ name: () => "electron" }, "plugin-fixture", never),
    { code: "DESKTOP_HOST_PROHIBITED" });
  assert.equal(f.driver.launches, 0);
  assert.deepEqual(await readdir(root), []);
});

test("安全退出后下一项目可运行，两个验收记录分别保留", async t => {
  const root = await state(t);
  for (const project of ["blogsite", "plugin-fixture"]) {
    const f = fixture();
    f.host.close = async () => { f.table.delete(f.owner); f.table.delete(f.child); };
    assert.equal(await supervise(project, f.driver, async () => 42, { testRoot: root, ...tick }), 42);
    assert.equal((await desktopStatus(root)).state, "idle");
    assert.deepEqual(f.sent, []);
  }
  assert.equal((await readdir(root)).filter(n => n.endsWith(".result.json")).length, 2);
});

test("关闭重试时，异常退出、授权阻塞、超时和资源异常均保留单次失败", async t => {
  for (const [name, prepare, exercise] of [
    ["DESKTOP_EARLY_EXIT", () => {}, host => host.exit()],
    ["DESKTOP_AUTH_WAIT", () => {}, host => host.log("AuthorizationCopyRights")],
    ["DESKTOP_SANDBOX_FAILED", () => {}, host => host.log("sandbox initialization failed")],
    ["DESKTOP_HELPER_CRASH", () => {}, host => host.log("Helper crashed\nHelper crashed\n")],
    ["DESKTOP_RESOURCE_LIMIT", f => { f.table.get(f.child).rss = 3 * 1024 * 1024; }],
    ["DESKTOP_RESOURCE_LIMIT", f => { f.table.get(f.child).cpu = 500; }],
    ["DESKTOP_TIMEOUT", () => {}],
    ["DESKTOP_CONNECT_TIMEOUT", f => { f.host.connect = never; }],
    ["DESKTOP_START_FAILED", f => { f.driver.launch = async () => { f.driver.launches++; throw Error("private"); }; }],
    ["DESKTOP_CONTROL_BUSY", f => { f.host.controlReleased = async () => false; }, () => 1],
    ["DESKTOP_CLOSE_FAILED", f => { f.host.close = async () => { f.table.clear(); throw Error("close"); }; }, () => 1],
  ]) {
    const root = await state(t);
    const f = fixture();
    prepare(f);
    await assert.rejects(supervise("plugin-fixture", f.driver, exercise ?? never,
      { ...tick, testRoot: root, connectMs: 30, runMs: 110 }), { code: name });
    assert.equal(f.driver.launches, 1);
    assert.equal((await result(root)).reason, name);
    await requireIdleDesktop(root);
  }
  const errors = [];
  hostDiagnostics(v => errors.push(v))("SIGTRAP");
  assert.deepEqual(errors, ["DESKTOP_FATAL"]);
});

test("同 PID 不同启动身份和同组未知成员均不被误伤，也不签发退出证明", async () => {
  for (const reuse of [true, false]) {
    const f = fixture();
    const owned = processTree(f.owner, f.driver.snapshot, f.driver.signal);
    await owned.sample();
    f.table.delete(f.owner);
    f.table.delete(f.child);
    const stranger = reuse ? row(f.child, 1, f.owner, "reused") : row(f.stranger, 1, f.owner);
    f.table.set(stranger.pid, stranger);
    assert.equal(await owned.reap(1), false);
    assert.deepEqual(f.sent, []);
  }
});

test("多进程争抢只有一个所有者，身份不一致及损坏记录不可抢占", async t => {
  const root = await state(t);
  const attempt = await Promise.allSettled(["blogsite", "plugin-fixture"].map(p => claimDesktop(p, root)));
  assert.equal(attempt.filter(x => x.status === "fulfilled").length, 1);
  const lock = path.join(root, "active.json");
  const first = JSON.parse(await readFile(lock, "utf8"));
  await writeFile(lock, JSON.stringify({ ...first, pid: 2147483647 }));
  await assert.rejects(desktopStatus(root), { code: "DESKTOP_STATE_UNSAFE" });
  await assert.rejects(claimDesktop("plugin-fixture", root), { code: "DESKTOP_STATE_UNSAFE" });
  await writeFile(lock, "{");
  await assert.rejects(claimDesktop("plugin-fixture", root), { code: "DESKTOP_STATE_UNSAFE" });
  await chmod(root, 0o755);
  await assert.rejects(desktopStatus(root), { code: "DESKTOP_STATE_UNSAFE" });
  const other = await state(t);
  const link = path.join(other, "link");
  await symlink(root, link);
  await assert.rejects(desktopStatus(link), { code: "DESKTOP_STATE_UNSAFE" });
});

test("可控的合成 Node 子树验证真实进程回收，不运行任何桌面宿主", {
  skip: process.env.BLOGSITE_TEST_PROCESS_TREE !== "1", timeout: 15000,
}, async t => {
  const root = await state(t);
  let child;
  const driver = {
    async launch() {
      child = spawn(process.execPath, ["-e",
        'const p=require("node:child_process").spawn(process.execPath,["-e","setTimeout(()=>{},5000)"],{stdio:"ignore"});' +
        'process.stdin.once("data",()=>process.exit(0));' +
        'process.stdout.write(String(p.pid)+"\\n");setTimeout(()=>process.exit(0),6000);',
      ], { cwd: root, detached: true, env: { PATH: "/usr/bin:/bin" }, stdio: ["pipe", "pipe", "ignore"] });
      const [line] = await once(child.stdout, "data");
      return { pid: child.pid, onExit: cb => child.once("exit", cb), onDiagnostic() {},
        connect: async () => Number(line.toString().trim()),
        controlReleased: async () => true,
        close: async () => {
          const done = once(child, "exit");
          child.stdin.end("close");
          await done;
        } };
    },
  };
  const second = await supervise("blogsite", driver, async id => {
    assert.ok((await processSnapshot()).has(id));
    return id;
  }, { testRoot: root, closeMs: 300, runMs: 3500 });
  await sleep(70);
  assert.equal((await processSnapshot()).has(second), false);
  assert.equal((await desktopStatus(root)).state, "idle");
});

test("监护进程收到中断时先传递停止原因，关闭失败也不重试", async t => {
  const root = await state(t);
  const f = fixture();
  const lifecycle = new EventEmitter();
  let during;
  f.host.close = async () => {
    f.table.clear();
    for (let i = 0; i < 25; i++) {
      await sleep(5);
      during = await desktopStatus(root).catch(() => undefined);
      if (during?.state === "active") return;
    }
  };
  await assert.rejects(supervise("plugin-fixture", f.driver, () => {
    lifecycle.emit("SIGTERM");
    return never();
  }, { testRoot: root, ...tick, closeMs: 700, lifecycle }), { code: "DESKTOP_INTERRUPTED" });
  assert.equal(during.state, "active");
  const record = await result(root);
  assert.equal(record.reason, "DESKTOP_INTERRUPTED");
  assert.equal(record.cleaned, true);
  await requireIdleDesktop(root);
  assert.equal(lifecycle.listenerCount("SIGTERM"), 0);
});

test("启动完成前的致命输出、检查阶段页面崩溃、断开及关闭期间异常信号均会失败并释放占用", async t => {
  for (const fault of ["startup", "page", "connection", "close"]) {
    const root = await state(t);
    const f = fixture();
    const browser = new EventEmitter();
    const context = Object.assign(new EventEmitter(), { pages: () => [] });
    let exercised = false;
    f.driver.launch = async events => {
      if (fault === "startup") events.diagnostic("[FATAL:synthetic] at startup");
      f.host.connect = async () => browser;
      f.host.close = async () => {
        f.table.clear();
        if (fault === "close") events.exit(null, "SIGABRT");
      };
      return f.host;
    };
    await assert.rejects(supervise("blogsite", f.driver, (client, watch) => {
      exercised = true;
      watch(context);
      const page = new EventEmitter();
      context.emit("page", page);
      if (fault === "page") page.emit("crash");
      if (fault === "connection") client.emit("disconnected");
      throw new Error("ordinary wrapped check error");
    }, { testRoot: root, ...tick }), {
      code: { startup: "DESKTOP_FATAL", page: "DESKTOP_RENDERER_CRASH",
        connection: "DESKTOP_CONNECTION_LOST", close: "DESKTOP_EARLY_EXIT" }[fault],
    });
    assert.equal(exercised, fault !== "startup");
    await requireIdleDesktop(root);
  }
});

test("页面断言失败和浏览器崩溃都在证明退出后清理独立资料", async t => {
  for (const simulatedCrash of [false, true]) {
    const root = await state(t);
    const f = fixture();
    let disposed = 0;
    f.driver.dispose = async () => {
      assert.equal(f.table.size, 1);
      disposed++;
    };
    await assert.rejects(supervise("blogsite", f.driver, async host => {
      if (simulatedCrash) host.log("SIGTRAP");
      throw Error("assertion");
    }, { testRoot: root, ...tick }), simulatedCrash ? { code: "DESKTOP_FATAL" } : /assertion/);
    assert.equal(disposed, 1);
    assert.equal((await result(root)).reason, simulatedCrash ? "DESKTOP_FATAL" : "DESKTOP_CHECK_FAILED");
    await requireIdleDesktop(root);
  }
});

test("关闭请求之前仍监测退出、断管、失联与资源超限", async t => {
  for (const [phenomenon, reason] of [
    ["exit", "DESKTOP_EARLY_EXIT"], ["pipe", "DESKTOP_CONNECTION_LOST"],
    ["lost", "DESKTOP_OWNER_LOST"], ["rss", "DESKTOP_RESOURCE_LIMIT"],
  ]) {
    const f = fixture(), root = await state(t);
    let events, sampled = 0;
    f.driver.launch = async callbacks => { events = callbacks; return f.host; };
    f.driver.snapshot = async () => {
      if (++sampled === 2) {
        if (phenomenon === "exit") events.exit(0, null);
        if (phenomenon === "pipe") events.disconnected();
        if (phenomenon === "lost") f.table.delete(f.owner);
        if (phenomenon === "rss") f.table.get(f.child).rss = 3 * 1024 * 1024;
      }
      return new Map(f.table);
    };
    f.host.close = async () => { f.table.clear(); events.exit(0, null); events.disconnected(); };
    await assert.rejects(supervise("plugin-fixture", f.driver, async () => true,
      { ...tick, pollMs: 1000, testRoot: root }), { code: reason });
    assert.equal((await result(root)).reason, reason);
  }
});

test("子树回收期间新出现的后代也先收到 TERM 并拥有独立宽限", async () => {
  const f = fixture(), late = f.child + 10;
  const timeline = [];
  const tree = processTree(f.owner, f.driver.snapshot, (pid, signal) => {
    timeline.push({ pid, signal, time: performance.now() });
    if (pid === f.child && signal === "SIGTERM") f.table.set(late, row(late, f.child, f.owner));
    if (signal === "SIGKILL") f.table.delete(pid);
  });
  await tree.sample();
  f.table.delete(f.owner);
  f.table.get(f.child).parent = 1;
  assert.equal(await tree.reap(15), true);
  for (const pid of [f.child, late]) {
    const events = timeline.filter(event => event.pid === pid);
    assert.deepEqual(events.map(e => e.signal), ["SIGTERM", "SIGKILL"]);
    assert.ok(events[1].time - events[0].time >= 14);
  }
});

test("单次 Helper 致命信号跨块到达也会立即停止", () => {
  for (const message of ["signal SIGSEGV", "SIGBUS", "Received signal 11 SEGV_MAPERR", "Received signal 6"]) {
    const codes = [];
    const read = hostDiagnostics(code => codes.push(code));
    const mid = Math.floor(message.length / 2);
    read(message.slice(0, mid));
    read(message.slice(mid) + "\n");
    assert.deepEqual(codes, ["DESKTOP_FATAL"]);
  }
});

test("总核验截止时间终止浏览器检查，退出证据写好后才返回", async t => {
  const f = fixture(), root = await state(t);
  const controller = new AbortController();
  let controlChecked = false;
  f.host.close = async () => { await sleep(10); f.table.clear(); };
  f.host.controlReleased = async () => { controlChecked = true; return true; };
  await assert.rejects(supervise("blogsite", f.driver, async () => {
    controller.abort();
    return true;
  }, { ...tick, testRoot: root, signal: controller.signal }), { code: "DESKTOP_TIMEOUT" });
  const record = await result(root);
  assert.equal(controlChecked, true);
  assert.equal(record.cleaned, true);
  assert.equal(record.reason, "DESKTOP_TIMEOUT");
});

test("最后一次采样中已退出待收割的 Helper 丢失命令名，必须等到 PID 消失才签发退出证明", async t => {
  const root = await state(t);
  const f = fixture();
  let samples = 0;
  f.driver.snapshot = async () => {
    const current = new Map(f.table);
    if (++samples === 2 || samples === 3) {
      current.set(f.child, { ...row(f.child, f.owner, f.owner, "defunct"), state: "Z" });
    }
    return current;
  };
  f.host.close = async () => f.table.clear();
  await supervise("blogsite", f.driver, async () => 54, { ...tick, testRoot: root, pollMs: 1000 });
  assert.ok(samples >= 4);
  assert.deepEqual(f.sent, []);
  assert.equal((await desktopStatus(root)).state, "idle");
});

test("复现短命 Helper 的 ps 回退名，只有完整路径可登记，关闭前恢复真实命令不误报失联", async t => {
  const f = fixture(), root = await state(t);
  const full = f.table.get(f.child);
  f.table.set(f.child, { ...row(f.child, f.owner, f.owner, "(Test Helper)"), incomplete: true });
  let n = 0;
  f.driver.snapshot = async () => {
    if (++n === 2) f.table.set(f.child, full);
    return new Map(f.table);
  };
  f.host.close = async () => f.table.clear();
  assert.equal(await supervise("blogsite", f.driver, async () => 54,
    { ...tick, testRoot: root, pollMs: 1000 }), 54);
  const end = (await readdir(root)).find(file => file.endsWith(".exit-tree.json"));
  const { processes } = JSON.parse(await readFile(path.join(root, end)));
  assert.equal(processes.find(proc => proc.pid === f.child).identity, full.identity);
  assert.deepEqual(f.sent, []);
  assert.equal((await desktopStatus(root)).state, "idle");
});

test("完整身份不能被临时短名替换，复用 PID、错误组与未知成员均不接管", async t => {
  for (const mode of ["reuse", "group", "path", "unknown", "missing"]) {
    const root = await state(t), f = fixture();
    f.host.close = async () => f.table.clear();
    let n = 0;
    f.driver.snapshot = async () => {
      const snapshot = new Map(f.table);
      if (++n < 2 || !snapshot.has(f.owner)) return snapshot;
      if (mode === "unknown") snapshot.set(f.stranger, row(f.stranger, 1, f.owner));
      else {
        const next = row(f.child, f.owner, f.owner, "other");
        if (mode === "reuse") next.birth = "Mon Dec 21 12:00:01 2026";
        if (mode === "group") next.group++;
        if (mode !== "path") next.incomplete = true;
        snapshot.set(f.child, next);
      }
      return snapshot;
    };
    await assert.rejects(supervise("blogsite", f.driver, async () => 54,
      { ...tick, testRoot: root, pollMs: 1000 }), { code: "DESKTOP_OWNER_LOST" });
    const status = await result(root);
    assert.equal(status.cleaned, false);
    await requireIdleDesktop(root);
    assert.deepEqual(f.sent, []);
    const detail = JSON.parse(await readFile(path.join(root, status.runId + ".observation.json")));
    assert.equal(detail.pid, mode === "unknown" ? f.stranger : f.child);
    assert.equal(detail.kind, mode === "unknown" ? "unknown-group" : mode === "missing" ? "unresolved" : "identity-changed");
  }
});

test("短名父进程的独立组后代即使随后改挂也不能漏记放行", async () => {
  const f = fixture();
  const orphan = row(f.child + 10, f.child, f.child + 10);
  f.table.set(orphan.pid, orphan);
  f.table.get(f.child).incomplete = true;
  let probes = 0;
  f.driver.snapshot = async () => {
    if (++probes >= 2) {
      f.table.delete(f.child);
      orphan.parent = 1;
    }
    return new Map(f.table);
  };
  const tree = processTree(f.owner, f.driver.snapshot, f.driver.signal);
  await tree.sample();
  f.table.delete(f.owner);
  assert.equal(await tree.reap(5), false);
  assert.deepEqual(tree.stats().observation, { kind: "unresolved", pid: orphan.pid });
  assert.deepEqual(f.sent, []);
});

test("补采前的进程数量超限不能因第二次采样减少而放行", async t => {
  const root = await state(t), f = fixture();
  let n = 0;
  f.driver.snapshot = async () => {
    const table = new Map(f.table);
    if (++n === 1) table.set(f.child + 10, { ...row(f.child + 10, f.owner, f.owner), incomplete: true });
    return table;
  };
  f.host.close = async () => f.table.clear();
  await assert.rejects(supervise("blogsite", f.driver, async () => 54,
    { ...tick, maxProcesses: 2, testRoot: root }), { code: "DESKTOP_RESOURCE_LIMIT" });
  assert.equal(f.driver.launches, 1);
  assert.deepEqual(f.sent, []);
});

test("待收割子进程一直存在时保持阻塞，不能向它发送回收信号", async () => {
  const f = fixture(), tree = processTree(f.owner, f.driver.snapshot, f.driver.signal);
  await tree.sample();
  f.table.delete(f.owner);
  Object.assign(f.table.get(f.child), { state: "Z+", incomplete: true, parent: 1 });
  assert.equal(await tree.reap(5), false);
  assert.deepEqual(f.sent, []);
});

test("浏览器正常退出后已登记 Helper 的回退名也必须补采，确认消失后才可结束", async () => {
  const f = fixture();
  let n = 0;
  const tree = processTree(f.owner, async () => {
    const table = new Map(f.table);
    if (++n === 2) table.set(f.child, { ...row(f.child, 1, f.owner, "(Test Helper)"), incomplete: true });
    return table;
  }, f.driver.signal);
  await tree.sample();
  f.table.clear();
  assert.equal(await tree.reap(100), true);
  assert.ok(n >= 3);
  assert.deepEqual(f.sent, []);
});

test("曾经消失的进程再次出现，哪怕秒级身份字段一样也拒绝接管", async () => {
  const f = fixture(), tree = processTree(f.owner, f.driver.snapshot, f.driver.signal);
  await tree.sample();
  const child = f.table.get(f.child);
  f.table.delete(f.child);
  await tree.sample();
  f.table.set(f.child, child);
  assert.equal((await tree.sample()).uncertain, true);
  f.table.clear();
  assert.equal(await tree.reap(10), false);
  assert.deepEqual(f.sent, []);
});

test("根进程在回收时状态不确定，即使执行路径相同也不能发信号或释放锁", async t => {
  const f = fixture(), root = await state(t);
  const signals = [];
  f.host.close = async () => {
    f.table.delete(f.child);
    Object.assign(f.table.get(f.owner), { state: "?N", incomplete: true });
  };
  f.driver.signal = pid => { signals.push(pid); f.table.delete(pid); };
  await assert.rejects(supervise("blogsite", f.driver, async () => true,
    { ...tick, testRoot: root, pollMs: 1000 }), { code: "DESKTOP_CLEANUP_UNVERIFIED" });
  assert.deepEqual(signals, []);
  assert.equal((await result(root)).cleaned, false);
  assert.equal((await desktopStatus(root, f.driver.snapshot)).state, "active");
  f.table.clear();
  assert.equal((await desktopStatus(root, f.driver.snapshot)).state, "idle");
});

// A fresh, isolated process table per attempt. No real browser or OS signals.
function scenario(setup = () => {}) {
  const attempts = [], order = [];
  let current;
  const driver = {
    async launch(events) {
      const attempt = attempts.length + 1;
      order.push("launch-" + attempt);
      current = fixture();
      attempts.push(current);
      const f = current;
      f.host.close = async () => {
        order.push("close-" + attempt);
        f.table.delete(f.owner);
        f.table.delete(f.child);
      };
      f.host.controlReleased = async () => { order.push("released-" + attempt); return true; };
      setup(f, events, attempt);
      return f.host;
    },
    async snapshot() { return new Map(current.table); },
    signal(pid, signal) { return current.driver.signal(pid, signal); },
    async dispose() { order.push("disposed-" + attempts.length); },
  };
  return { driver, attempts, order };
}

test("插件和站点共用一次重试，首次失败及回收结果独立保存，清理完成后才开下一轮", async t => {
  for (const project of ["plugin-fixture", "blogsite"]) {
    const root = await state(t);
    const f = scenario();
    const ids = [];
    const value = await supervise(project, f.driver, async (host, _watch, info) => {
      assert.equal(info.runId, (await desktopStatus(root)).runId);
      assert.equal(info.attempt, ids.length);
      assert.equal(info, ids.at(-1));
      if (info.attempt === 1) host.log("FATAL");
      return info.attempt;
    }, { testRoot: root, onAttempt: info => ids.push(info) });
    assert.equal(value, 2);
    assert.deepEqual(f.order, ["launch-1", "close-1", "released-1", "disposed-1",
      "launch-2", "close-2", "released-2", "disposed-2"]);
    assert.notEqual(ids[0].runId, ids[1].runId);
    const history = await results(root);
    assert.equal(history.length, 2);
    const ordered = ids.map(i => history.find(r => r.runId === i.runId));
    assert.deepEqual(ordered.map(r => r.reason), ["DESKTOP_FATAL", "DESKTOP_OK"]);
    assert.ok(ordered.every(r => r.cleaned && r.treeExited && r.controlReleased));
    await requireIdleDesktop(root);
    assert.ok(f.attempts.every(a => a.sent.length === 0 && a.table.has(a.stranger)));
  }
});

test("连续断管最多两次，第二次仍失败就抛出，独立任务可以立即接续", async t => {
  const root = await state(t);
  const f = scenario();
  const ids = [];
  await assert.rejects(supervise("plugin-fixture", f.driver, async (_host, _observe, info) => {
    ids.push(info.runId);
    throw new Error("Target page, context or browser has been closed");
  }, { testRoot: root }), error => error.code === "DESKTOP_CONNECTION_LOST" && error.runId === ids[1]);
  assert.equal(ids.length, 2);
  assert.ok((await results(root)).every(record => record.reason === "DESKTOP_CONNECTION_LOST"));
  let writes = 0;
  await assert.rejects(withDesktopPush(() => { writes++; throw Error("write failed"); }, root), /write failed/u);
  assert.equal(writes, 1);
  assert.equal(await supervise("blogsite", scenario().driver, async () => 123, { testRoot: root }), 123);
});

test("启动失败、连接超时与渲染崩溃仅重放验收，超时时没有遗留控制权", async t => {
  for (const failure of ["start", "connect", "crash", "timeout"]) {
    const root = await state(t);
    const f = scenario((run, _events, attempt) => {
      if (attempt !== 1) return;
      if (failure === "start") throw new Error("failed before spawn");
      if (failure === "connect") run.host.connect = never;
      if (failure === "timeout") {
        const deferred = Promise.withResolvers();
        const close = run.host.close;
        run.host.pending = deferred.promise;
        run.host.close = async () => { await close(); deferred.resolve(); };
      }
    });
    const outcome = await supervise("plugin-fixture", f.driver, async (host, watch, { attempt }) => {
      if (failure === "crash" && attempt === 1) {
        const page = new EventEmitter();
        watch(Object.assign(new EventEmitter(), { pages: () => [page] }));
        page.emit("crash");
      }
      await host.pending;
      return attempt;
    }, { testRoot: root, runMs: 60, connectMs: 25, pollMs: 1000, closeMs: 30 });
    assert.equal(outcome, 2);
    assert.equal(f.attempts.length, 2);
    assert.equal((await results(root)).filter(r => r.reason === "DESKTOP_OK").length, 1);
    await requireIdleDesktop(root);
  }
});

test("断言、资源保护、授权、外部中止、未结束回调和显式关闭重试都不会重放", async t => {
  for (const fault of ["assert", "mixed", "resource", "auth", "sandbox", "aborted", "signal", "pipe", "pending", "disabled"]) {
    const root = await state(t), controller = new AbortController(), lifecycle = new EventEmitter();
    const f = scenario(run => {
      if (fault === "pipe") run.host.controlReleased = async () => false;
      if (fault === "resource") run.table.get(run.owner).rss = 3 * 1024 * 1024;
    });
    const failed = supervise("blogsite", f.driver, async host => {
      if (fault === "assert") assert.fail("page crashed");
      if (fault === "mixed") { host.log("FATAL"); assert.fail("article mismatch"); }
      if (fault === "auth") host.log("AuthorizationCopyRights");
      if (fault === "sandbox") host.log("sandbox initialization failed");
      if (fault === "aborted") controller.abort();
      if (fault === "signal") lifecycle.emit("SIGTERM");
      if (["pipe", "pending", "disabled"].includes(fault)) host.exit(1);
      if (fault === "pending") return never();
    }, { testRoot: root, lifecycle, closeMs: 15, signal: controller.signal, ...(fault === "disabled" && { retry: false }) });
    await assert.rejects(failed, fault === "assert" ? { code: "ERR_ASSERTION" } : { code: {
      mixed: "DESKTOP_FATAL", resource: "DESKTOP_RESOURCE_LIMIT", auth: "DESKTOP_AUTH_WAIT",
      sandbox: "DESKTOP_SANDBOX_FAILED", aborted: "DESKTOP_TIMEOUT", signal: "DESKTOP_INTERRUPTED",
      pipe: "DESKTOP_EARLY_EXIT", pending: "DESKTOP_EARLY_EXIT", disabled: "DESKTOP_EARLY_EXIT",
    }[fault] });
    assert.equal(f.attempts.length, 1, fault);
    await requireIdleDesktop(root);
  }
});

test("已确认身份的根和子进程仍可回收，跳过身份变化的同组成员和先行退出者", async () => {
  const f = fixture(), events = [];
  const changed = f.owner + 11;
  f.table.set(changed, row(changed, f.owner, f.owner));
  const tree = processTree(f.owner, f.driver.snapshot, (pid, sig) => {
    events.push([pid, sig]);
    assert.ok([f.owner, f.child].includes(pid));
    if (pid === f.child || sig === "SIGKILL") f.table.delete(pid);
  });
  await tree.sample();
  f.table.set(changed, row(changed, f.owner, f.owner, "replacement"));
  assert.equal(await tree.reap(5), false);
  assert.deepEqual(events, [[f.child, "SIGTERM"], [f.owner, "SIGTERM"], [f.owner, "SIGKILL"]]);
  assert.ok(f.table.has(changed) && f.table.has(f.stranger));
});

test("互斥冲突不能触发重试或抢占，已取消请求不创建运行记录", async t => {
  const root = await state(t);
  const f = scenario();
  const owner = await claimDesktop("plugin-fixture", root);
  await assert.rejects(supervise("blogsite", f.driver, never, { testRoot: root }), { code: "DESKTOP_BUSY" });
  await assert.rejects(supervise("blogsite", f.driver, never,
    { testRoot: root, signal: AbortSignal.abort() }), { code: "DESKTOP_TIMEOUT" });
  assert.equal(f.attempts.length, 0);
  assert.equal((await desktopStatus(root)).runId, owner.runId);
});

test("第一次采样未取得完整身份时，仍运行的受管根只保留互斥，不获发信号或自动重试", async t => {
  const root = await state(t), f = fixture();
  f.table.get(f.owner).incomplete = true;
  f.host.close = async () => {};
  f.host.controlReleased = async () => false;
  await assert.rejects(supervise("plugin-fixture", f.driver, never, { testRoot: root, closeMs: 10 }),
    { code: "DESKTOP_OWNER_UNKNOWN" });
  assert.deepEqual(f.sent, []);
  assert.equal(f.driver.launches, 1);
  await assert.rejects(claimDesktop("blogsite", root, f.driver.snapshot), { code: "DESKTOP_BUSY" });
  f.table.delete(f.owner);
  await assert.rejects(claimDesktop("blogsite", root, f.driver.snapshot), { code: "DESKTOP_BUSY" });
  f.table.delete(f.child);
  await claimDesktop("blogsite", root, f.driver.snapshot);
  assert.deepEqual(f.sent, []);
});

test("身份暂时缺失时不终止该成员，子树消失并断管后才允许独立的第二轮", async t => {
  const root = await state(t);
  const f = scenario();
  const value = await supervise("plugin-fixture", f.driver, async (_host, _observe, { attempt }) => {
    if (attempt === 1) f.attempts[0].table.get(f.attempts[0].child).incomplete = true;
    return attempt;
  }, { testRoot: root, pollMs: 1000, closeMs: 10 });
  assert.equal(value, 2);
  assert.deepEqual(f.attempts.flatMap(a => a.sent), []);
  const history = await results(root);
  const failed = history.find(r => r.reason === "DESKTOP_OWNER_LOST");
  assert.equal(failed.cleaned, false);
  assert.equal(failed.controlReleased, true);
  assert.ok(history.some(r => r.reason === "DESKTOP_OK" && r.cleaned));
});

test("短名父进程的独立组后代尚存时不重试、不抢占、不向它发信号，退出后下个项目可运行", async t => {
  const root = await state(t), f = fixture();
  const orphan = row(f.child + 10, f.child, f.child + 10);
  const nested = row(orphan.pid + 1, orphan.pid, orphan.pid + 1);
  f.table.set(nested.pid, nested);
  f.table.set(orphan.pid, orphan);
  f.table.get(f.child).incomplete = true;
  f.host.close = async () => {
    f.table.delete(f.owner);
    f.table.delete(f.child);
    orphan.parent = 1;
  };
  await assert.rejects(supervise("plugin-fixture", f.driver, async () => assert.fail("must not enter"),
    { testRoot: root, closeMs: 10 }), { code: "DESKTOP_OWNER_LOST" });
  assert.equal(f.driver.launches, 1);
  assert.deepEqual(f.sent, []);
  assert.equal((await desktopStatus(root, f.driver.snapshot)).state, "active");
  await assert.rejects(claimDesktop("blogsite", root, f.driver.snapshot), { code: "DESKTOP_BUSY" });
  let writes = 0;
  await assert.rejects(withDesktopPush(() => { writes++; }, root, f.driver.snapshot), { code: "DESKTOP_BUSY" });
  assert.equal(writes, 0);
  f.table.delete(orphan.pid);
  nested.parent = 1;
  await assert.rejects(claimDesktop("blogsite", root, f.driver.snapshot), { code: "DESKTOP_BUSY" });
  f.table.set(nested.pid, { ...nested, birth: "replacement" });
  assert.equal((await desktopStatus(root, f.driver.snapshot)).state, "idle");
  await claimDesktop("blogsite", root, f.driver.snapshot);
  assert.deepEqual(f.sent, []);
});
