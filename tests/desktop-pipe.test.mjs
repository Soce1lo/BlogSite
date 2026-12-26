import { chromium } from "playwright-core";
import { PassThrough } from "node:stream";
import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import test from "node:test";
import { browserExecutable, browserPipe, launchChrome } from "../publisher/v2/desktop-pipe.mjs";

test("控制管道按零字节分帧，跨块 UTF-8 保持完整，超长和畸形响应关闭连接", () => {
  for (const broken of [Buffer.from("null\0"), Buffer.of(255, 0), Buffer.alloc(16 * 1024 * 1024 + 1, 65)]) {
    const write = new PassThrough(), read = new PassThrough();
    const seen = [];
    let closed = 0;
    const pipe = browserPipe(write, read, () => closed++);
    pipe.onmessage = m => seen.push(m);
    const good = Buffer.from('{"a":"甲"}\0{"b":3}\0');
    read.write(good.subarray(0, 7));
    read.write(good.subarray(7));
    assert.deepEqual(seen, [{ a: "甲" }, { b: 3 }]);
    read.write(broken);
    assert.equal(closed, 1);
    assert.ok(write.destroyed && read.destroyed);
    pipe.close();
    assert.equal(closed, 1);
  }
});

test("锁定的 Playwright 客户端只与内存替身握手，启动、退出和管道由同一监督者掌握", async () => {
  const child = Object.assign(new EventEmitter(), {
    pid: 940001, stderr: new PassThrough(), exitCode: null, signalCode: null,
    stdio: [null, null, null, new PassThrough(), new PassThrough()],
  });
  const messages = [], diagnostics = [], exits = [];
  let launches = 0, lost = 0;
  const spawnFake = (file, args, options) => {
    launches++;
    assert.equal(file, browserExecutable);
    assert.equal(options.shell, false);
    assert.equal(options.detached, true);
    assert.deepEqual(Object.keys(options.env).sort(), ["HOME", "LANG", "PATH", "TMPDIR"]);
    assert.equal(args.includes("--remote-debugging-pipe"), true);
    assert.equal(args.includes("--use-mock-keychain"), true);
    assert.equal(args.includes("--password-store=basic"), true);
    assert.equal(args.filter(arg => arg === "--disable-updater-scheduler").length, 1);
    assert.ok(args.includes("--disable-component-update") && args.includes("--disable-background-networking"));
    assert.ok(!args.some(arg => /remote-debugging-port|--no-sandbox|--disable-gpu|obsidian/iu.test(arg)));
    return child;
  };
  child.stdio[3].on("data", bytes => {
    const request = JSON.parse(bytes.subarray(0, -1));
    messages.push(request.method);
    if (request.method === "Browser.close") {
      child.stdio[4].write(JSON.stringify({ id: request.id, result: {} }) + "\0");
      child.exitCode = 0;
      child.emit("exit", 0, null);
      child.stdio[4].end();
      child.emit("close", 0, null);
      return;
    }
    const results = {
      "Browser.getVersion": { product: "Chrome/150.0.0.0", userAgent: "Synthetic" },
      "Target.getTargetInfo": { targetInfo: { type: "browser", targetId: "synthetic" } },
      "Target.getTargets": { targetInfos: [] },
    };
    const reply = { id: request.id, result: results[request.method] ?? {} };
    setImmediate(() => child.stdio[4].write(JSON.stringify(reply) + "\0"));
  });
  const host = launchChrome(chromium, "/synthetic", {
    diagnostic: x => diagnostics.push(x.toString()), exit: (code, signal) => exits.push([code, signal]),
    disconnected: () => lost++, stop: reason => assert.fail(reason),
  }, spawnFake);
  child.stderr.write("saw startup");
  assert.deepEqual(diagnostics, ["saw startup"]);
  const browser = await host.connect(5000);
  assert.ok(browser.isConnected());
  assert.ok(messages.includes("Browser.getVersion"));
  await host.close();
  assert.deepEqual(exits, [[0, null]]);
  assert.equal(launches, 1);
  assert.equal(await host.controlReleased(), true);
  assert.equal(lost, 1);
  assert.equal(messages.at(-1), "Browser.close");
});

test("进程先退出且控制管道暂未发出 close 时不签发关闭证明", async () => {
  const child = Object.assign(new EventEmitter(), {
    pid: 940002, stderr: new PassThrough(), exitCode: null, signalCode: null,
    stdio: [null, null, null, new PassThrough({ emitClose: false }), new PassThrough({ emitClose: false })],
  });
  const host = launchChrome({}, "/synthetic", {
    diagnostic() {}, exit() {}, disconnected() {}, stop: reason => assert.fail(reason),
  }, () => child);
  child.exitCode = 0;
  child.emit("exit", 0, null);
  let verified = false;
  const checked = host.controlReleased().then(ok => { verified = ok; });
  for (const source of [child, child.stdio[3]]) {
    source.emit("close");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(verified, false);
  }
  assert.equal(child.stdio[4].destroyed, true);
  child.stdio[4].emit("close");
  await checked;
  assert.equal(verified, true);
});

test("请求正常关闭时已经退出或不再能写入管道，必须报告提前中断", async () => {
  for (const code of ["DESKTOP_EARLY_EXIT", "DESKTOP_CONNECTION_LOST"]) {
    const child = Object.assign(new EventEmitter(), {
      pid: 940003, stderr: new PassThrough(), exitCode: null, signalCode: null,
      stdio: [null, null, null, new PassThrough(), new PassThrough()],
    });
    const events = [];
    const host = launchChrome({}, "/synthetic", {
      diagnostic() {}, exit() {}, disconnected() {}, stop: reason => events.push(reason),
    }, () => child);
    if (code === "DESKTOP_EARLY_EXIT") child.exitCode = 0;
    else child.stdio[3].destroy();
    const closing = host.close();
    child.exitCode = 0;
    child.emit("close", 0, null);
    await closing;
    assert.equal(await host.controlReleased(), true);
    assert.deepEqual(events, [code]);
  }
});
