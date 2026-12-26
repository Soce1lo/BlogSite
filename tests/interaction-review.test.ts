import test from "node:test";
import assert from "node:assert/strict";
import type { Page } from "playwright-core";
import { installNavigationMotion } from "../publisher/site/navigation";
import { returnToHome, settleReader } from "../scripts/utils/interaction-review";

function stub(t: test.TestContext, key: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, key, previous);
    else Reflect.deleteProperty(globalThis, key);
  });
}

// Exercise the same callbacks as the managed check with no renderer or timers.
test("导航等待只检查当前目录和页面标记，排除无关的动画与暂停项", async t => {
  const nav = { getAnimations: () => [
    { pending: false, playState: "paused", effect: { getComputedTiming: () => ({ endTime: 250 }) } },
    { pending: false, playState: "running", effect: { getComputedTiming: () => ({ endTime: Infinity }) } },
  ] };
  const root = { matches: () => false };
  const doc = { documentElement: root, getElementById: (id: string) => id === "directory" ? nav : null };
  const page = {
    async waitForFunction(fn: () => boolean, _value: undefined, options: { polling: number; timeout: number }) {
      assert.ok(options.polling > 0 && options.timeout < 5000);
      assert.equal(fn(), true);
      nav.getAnimations = () => [{ pending: false, playState: "running", effect: { getComputedTiming: () => ({ endTime: 240 }) } }];
      assert.equal(fn(), false);
      nav.getAnimations = () => [];
      root.matches = () => true;
      assert.equal(fn(), false);
    },
  };
  stub(t, "document", doc);
  await settleReader(page as unknown as Page);
});

test("历史回退先等提交再等页面就绪，最后读取滚动位置，失败不重复导航", async t => {
  let arriving = true;
  const doc = {
    body: { dataset: { view: "article" } },
    querySelector: (selector: string) => selector === "#directory[data-motion-ready]",
    getElementById: (id: string) => id === "search" ? { onclick: () => {} } : null,
    documentElement: { matches: () => arriving },
  };
  stub(t, "document", doc);
  stub(t, "location", { href: "https://example.test/demo/" });
  stub(t, "scrollY", 360);
  const events: string[] = [];
  const page = {
    async goBack(options: { waitUntil: string; timeout: number }) {
      assert.equal(options.waitUntil, "commit");
      assert.ok(options.timeout > 0 && options.timeout < 5000);
      events.push("back");
      return null;
    },
    async waitForFunction(ready: (url: string) => boolean, url: string, options: { polling: number; timeout: number }) {
      assert.equal(url, "https://example.test/demo/");
      assert.ok(options.polling > 0 && options.timeout < 5000);
      assert.equal(ready(url), false);
      doc.body.dataset.view = "home";
      assert.equal(ready(url), false);
      arriving = false;
      assert.equal(ready(url + "#other"), false);
      assert.equal(ready(url), true);
      events.push("ready");
    },
    locator() { return { evaluate: async (read: () => number) => { events.push("scroll"); return read(); } }; },
  };
  const trace: string[] = [];
  const back = () => returnToHome(page as unknown as Page, "https://example.test/demo/", name => trace.push(name));
  assert.equal(await back(), 360);
  assert.deepEqual(events, ["back", "ready", "scroll"]);
  assert.equal(trace.length, 3);
  events.length = 0;
  page.waitForFunction = async () => { throw new Error("synthetic state changed"); };
  await assert.rejects(back, /synthetic state changed/u);
  assert.deepEqual(events, ["back"]);
});

test("首屏不重播，连续切页取消旧入场，减弱动效保留键盘聚焦且不移动滚动条", t => {
  const media = Object.assign(new EventTarget(), { matches: false });
  const dataset: Record<string, string> = {};
  const actions: string[] = [];
  const main = {
    focus(options: FocusOptions) {
      assert.equal(options.preventScroll, true);
      actions.push("focus");
    },
    animate() {
      actions.push("enter");
      return { cancel: () => actions.push("cancel") };
    },
  };
  const doc = Object.assign(new EventTarget(), {
    documentElement: { dataset },
    activeElement: { matches: (query: string) => query === ":focus-visible" },
    getElementById: (id: string) => id === "main-content" ? main : null,
    querySelector: () => null,
  });
  stub(t, "document", doc);
  stub(t, "matchMedia", () => media);
  stub(t, "window", Object.assign(new EventTarget(), { setTimeout: () => 0 }));
  installNavigationMotion();
  const emit = (name: string) => doc.dispatchEvent(new Event(name));
  emit("nav");
  assert.deepEqual(actions, []);
  emit("prenav");
  assert.deepEqual(dataset, { navigating: "" });
  emit("nav");
  assert.deepEqual(dataset, { arriving: "" });
  emit("prenav");
  assert.deepEqual(actions, ["focus", "enter", "cancel"]);
  emit("nav");
  media.matches = true;
  media.dispatchEvent(new Event("change"));
  assert.deepEqual(dataset, {});
  emit("prenav");
  emit("nav");
  assert.deepEqual(dataset, {});
  assert.deepEqual(actions.slice(3), ["focus", "enter", "cancel", "focus"]);
});
