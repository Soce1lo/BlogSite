import assert from "node:assert/strict";
import test from "node:test";
import type { Browser, BrowserContext, BrowserContextOptions } from "playwright-core";
import { checkViewports } from "../publisher/v2/browser";

// Exercise the production sequence without launching Chrome or loading a site.
function profiles(afterClose?: () => void) {
  const events: string[] = [];
  const live = new Set<BrowserContext>();
  const opened: BrowserContextOptions[] = [];
  const browser: Pick<Browser, "newContext"> = {
    async newContext(options = {}) {
      assert.equal(live.size, 0, "Previous renderer must have finished closing");
      opened.push(options);
      const width = options.viewport?.width;
      events.push("open " + width);
      const context = {
        setDefaultTimeout(ms: number) { assert.equal(ms, 7000); },
        async close() {
          events.push("closing " + width);
          await new Promise(resolve => setImmediate(resolve));
          assert.ok(live.delete(context));
          events.push("closed " + width);
          afterClose?.();
        },
      } as BrowserContext;
      live.add(context);
      return context;
    },
  };
  const inspect = (name: string) => async (context: BrowserContext) => {
    assert.ok(live.has(context));
    events.push(name);
  };
  const checks = { desktop: inspect("desktop"), mobile: inspect("mobile") };
  return { browser, checks, opened, live, events };
}

test("线上验证只持有一个浏览环境，桌面释放后再创建独立的移动触控环境", async () => {
  const f = profiles();
  await checkViewports(f.browser, f.checks);
  assert.deepEqual(f.events, [
    "open 1440", "desktop", "closing 1440", "closed 1440",
    "open 390", "mobile", "closing 390", "closed 390",
  ]);
  assert.equal(f.live.size, 0);
  assert.deepEqual(f.opened.map(o => o.viewport), [{ width: 1440, height: 920 }, { width: 390, height: 844 }]);
  assert.ok(f.opened.every(o => o.serviceWorkers === "block" && o.colorScheme === "light" && o.forcedColors === "none"));
  assert.equal(f.opened[1].hasTouch, true);
  assert.equal(f.opened[1].isMobile, true);
});

test("视口内断言或清理失败会结束本次检查，视口层不重复创建环境", async () => {
  for (const device of ["desktop", "mobile"] as const) {
    const f = profiles();
    f.checks[device] = async () => { throw new Error("invalid layout"); };
    await assert.rejects(checkViewports(f.browser, f.checks), /invalid layout/u);
    assert.equal(f.live.size, 0);
    assert.equal(f.opened.length, device === "desktop" ? 1 : 2);
  }
  const broken = profiles(() => { throw new Error("failed to close"); });
  await assert.rejects(checkViewports(broken.browser, broken.checks), /failed to close/u);
  assert.equal(broken.opened.length, 1);
  const controller = new AbortController();
  const cancelled = profiles(() => controller.abort());
  await assert.rejects(checkViewports(cancelled.browser, cancelled.checks, controller.signal), { name: "AbortError" });
  assert.equal(cancelled.opened.length, 1);
  assert.equal(cancelled.live.size, 0);
});

test("内容检查和关闭同时失败时保留原断言，不把断言改判成可重试的断管", async () => {
  for (const device of ["desktop", "mobile"] as const) {
    let closed = 0;
    const f = profiles(() => {
      if (++closed === (device === "desktop" ? 1 : 2)) {
        throw Object.assign(new Error("Target page, context or browser has been closed"), { name: "TargetClosedError" });
      }
    });
    const assertion = new assert.AssertionError({ message: "article mismatch" });
    f.checks[device] = async () => { throw assertion; };
    await assert.rejects(checkViewports(f.browser, f.checks), error => error === assertion);
    assert.equal(f.live.size, 0);
    assert.equal(f.opened.length, closed);
  }
});
