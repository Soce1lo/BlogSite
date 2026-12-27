import assert from "node:assert/strict";
import test from "node:test";
import { initializeComments } from "../src/scripts/comments";
import { initializeVisitors } from "../src/scripts/visitors";

function stub(t: test.TestContext, name: string, value: unknown) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, value });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, name, original);
    else Reflect.deleteProperty(globalThis, name);
  });
}

test("评论读取先返回高度再失败时可重试，旧 iframe 和过期脚本不能覆盖新状态", t => {
  const button = Object.assign(new EventTarget(), { hidden: true, disabled: false, textContent: "" });
  const status = { hidden: true, textContent: "" };
  const scripts: EventTarget[] = [];
  const posted: unknown[] = [];
  const clientWindow = () => ({ postMessage: (message: unknown) => posted.push(message) });
  let frame: { contentWindow: ReturnType<typeof clientWindow> } | null = null;
  let interacting = false;
  const container = {
    hidden: false,
    contains: () => interacting,
    querySelector: () => frame,
    replaceChildren() { frame = null; },
    scrollIntoView() {},
  };
  const controls = new Map<string, unknown>([
    ["[data-comments-load]", button], ["[data-comments-status]", status], ["[data-comments-container]", container],
  ]);
  const section = {
    dataset: { term: "notes/example" },
    append(script: EventTarget) { scripts.push(script); frame = { contentWindow: clientWindow() }; },
    querySelector: (key: string) => controls.get(key), setAttribute() {}, removeAttribute() {},
  };
  const view = Object.assign(new EventTarget(), {
    location: new URL("https://example.test/"), matchMedia: () => Object.assign(new EventTarget(), { matches: false }),
  });
  stub(t, "window", view);
  stub(t, "document", {
    querySelector: () => section,
    createElement: () => Object.assign(new EventTarget(), { dataset: {}, remove() {} }),
    documentElement: { dataset: {}, getAttribute: () => "light" },
  });
  stub(t, "MutationObserver", class { observe() {} disconnect() {} });
  const message = (giscus: unknown, source = frame?.contentWindow, origin = "https://giscus.app") => {
    view.dispatchEvent(Object.assign(new Event("message"), { origin, source, data: { giscus } }));
  };
  const life = new AbortController();
  t.after(() => life.abort());
  initializeComments(life.signal);
  initializeComments(life.signal);
  assert.equal(scripts.length, 0);
  const click = () => button.dispatchEvent(new Event("click"));
  click();
  click();
  assert.equal(scripts.length, 1);
  const first = container.querySelector()!.contentWindow;
  message({ resizeHeight: 150 });
  message({ error: "Discussion not found" });
  message({ error: "Failed to fetch" }, first, "https://other.test");
  assert.ok(status.hidden && button.hidden);
  message({ error: "Failed to fetch" });
  message({ resizeHeight: 20 });
  assert.ok(!status.hidden && !button.disabled && !button.hidden);
  assert.ok(container.hidden);
  assert.equal(container.querySelector()?.contentWindow, first);
  assert.equal(button.textContent, "重试加载");
  click();
  assert.equal(container.hidden, false);
  assert.equal(scripts.length, 2);
  message({ error: "Failed to fetch" }, first);
  scripts[0].dispatchEvent(new Event("error"));
  assert.ok(button.disabled);
  message({ resizeHeight: 284 });
  assert.ok(status.hidden && button.hidden);
  assert.equal(posted.length, 2);
  interacting = true;
  message({ error: "NetworkError when attempting to fetch resource." });
  assert.equal(container.hidden, false);
  assert.equal(button.hidden, false);
  life.abort();
  click();
  assert.equal(scripts.length, 2);
  assert.equal(container.querySelector(), null);
});

test("访问像素仅在顶层真实阅读可见时生成一次，切换路由后不补报旧页，全程不联网", t => {
  const self = {};
  const view = { self, top: self };
  const browser = { webdriver: false };
  const target = {
    dataset: { initialized: "", path: "/BlogSite/notes/example/", production: "true",
      endpoint: "https://fixture.invalid/count", site: "https://example.test/BlogSite/" },
    removeAttribute() { this.dataset.initialized = ""; },
  };
  const pixels: URL[] = [];
  const document = Object.assign(new EventTarget(), {
    querySelector: () => target, querySelectorAll: () => [], visibilityState: "hidden",
    title: "公开文章", referrer: "https://example.org/private?x=1", createElement: () => new EventTarget(),
    body: { append(image: { src: string }) { pixels.push(new URL(image.src)); } },
  });
  stub(t, "document", document);
  stub(t, "navigator", browser);
  stub(t, "window", view);
  stub(t, "location", new URL("https://example.test/BlogSite/notes/example/?private#frag"));
  const first = new AbortController();
  initializeVisitors(first.signal);
  first.abort();
  document.visibilityState = "visible";
  document.dispatchEvent(new Event("visibilitychange"));
  assert.equal(pixels.length, 0);
  for (const mode of ["bot", "frame", "reader"]) {
    const life = new AbortController();
    browser.webdriver = mode === "bot";
    view.top = mode === "frame" ? {} : self;
    initializeVisitors(life.signal);
    initializeVisitors(life.signal);
    document.dispatchEvent(new Event("visibilitychange"));
    assert.equal(pixels.length, mode === "reader" ? 1 : 0);
    life.abort();
  }
  const [pixel] = pixels;
  assert.equal(pixel.pathname, "/count");
  assert.equal(pixel.searchParams.get("p"), target.dataset.path);
  assert.equal(pixel.searchParams.get("r"), "https://example.org");
  assert.deepEqual([...pixel.searchParams.keys()].sort(), ["p", "r", "rnd", "t"]);
  assert.doesNotMatch(pixel.href, /private|frag/u);
});
