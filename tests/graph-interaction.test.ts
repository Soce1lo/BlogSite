import assert from "node:assert/strict";
import test from "node:test";
import { graph } from "../publisher/site/graph";
import type { Article } from "../publisher/site/catalog";

// A minimal local SVG event surface. Only the graph itself owns the animation
// clock, relationship highlighting, pointer capture and navigation policy.
class Surface extends EventTarget {
  readonly style = { setProperty: (key: string, value: string) => this.attrs.set(key, value) };
  readonly children: Surface[] = [];
  readonly attrs = new Map<string, string>();
  readonly capture = new Set<number>();
  readonly classes = new Set<string>();
  readonly classList = {
    add: (name: string) => this.classes.add(name),
    remove: (name: string) => this.classes.delete(name),
    toggle: (name: string, value: boolean) => value ? this.classes.add(name) : this.classes.delete(name),
  };
  textContent = "";
  isConnected = true;
  parent?: Surface;
  constructor(readonly tag: string) { super(); }
  append(...nodes: Surface[]) {
    for (const node of nodes) { node.parent = this; this.children.push(node); }
  }
  replaceChildren(...nodes: Surface[]) { this.children.length = 0; this.append(...nodes); }
  closest(selector: string): Surface | undefined { return this.tag === selector ? this : this.parent?.closest(selector); }
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  getScreenCTM() { return { inverse: () => ({}) }; }
  setPointerCapture(id: number) { this.capture.add(id); }
  hasPointerCapture(id: number) { return this.capture.has(id); }
  releasePointerCapture(id: number) { this.capture.delete(id); }
  emit(type: string, target: Surface, init: Record<string, number | string> = {}) {
    const event = Object.assign(new Event(type, { cancelable: true }), init);
    Object.defineProperty(event, "target", { value: target });
    this.dispatchEvent(event);
    return event;
  }
}

function fixture(t: test.TestContext) {
  const frames = new Map<number, FrameRequestCallback>();
  let next = 0;
  const tick = (delta: number) => {
    const batch = [...frames.values()];
    frames.clear();
    for (const callback of batch) callback(performance.now() + delta);
  };
  const visits: string[] = [];
  const media = Object.assign(new EventTarget(), { matches: false });
  const view = Object.assign(new Surface("window"), {
    matchMedia: () => media,
    spaNavigate: (url: URL) => visits.push(url.pathname),
  });
  const doc = Object.assign(new EventTarget(), {
    body: { dataset: { root: "/demo/" } },
    createElement: (tag: string) => new Surface(tag),
    createElementNS: (_ns: string, tag: string) => new Surface(tag),
  });
  const globals = {
    document: doc, window: view, location: { origin: "https://example.test" }, Element: Surface,
    DOMPoint: class {
      constructor(readonly x: number, readonly y: number) {}
      matrixTransform() { return this; }
    },
    requestAnimationFrame: (cb: FrameRequestCallback) => { frames.set(++next, cb); return next; },
    cancelAnimationFrame: (id: number) => frames.delete(id),
  };
  for (const [key, value] of Object.entries(globals)) {
    const prev = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (prev) Object.defineProperty(globalThis, key, prev);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const host = new Surface("div");
  const items: Article[] = ["纸灯", "支架", "其他"].map((title, i) => ({
    title, href: "/demo/n/" + i + "/", links: i ? [] : ["/demo/n/1/"], tags: [],
    directory: [], topic: "", series: "", date: "2026-01-01", content: "", description: "",
  }));
  const life = new AbortController();
  const controls = graph(host as unknown as HTMLElement, items, null, true, undefined, undefined, life.signal);
  const [svg, caption] = host.children;
  const layer = svg.children[0];
  const anchors = layer.children.filter(node => node.tag === "a");
  const point = anchors[0].children[0];
  const touch = (pointerId: number, clientX: number) => ({ pointerId, clientX, clientY: 10, button: 0, pointerType: "touch" });
  return { frames, tick, visits, view, life, media, controls, svg, layer, caption, anchors, point, touch };
}

test("星轨图交互只高亮关联节点，定位可中断，缩放复位后停止请求帧", t => {
  const { controls, svg, anchors, layer, frames, tick, caption, media, life } = fixture(t);
  const home = layer.attrs.get("transform");
  assert.equal(controls.locate("纸灯"), true);
  assert.equal(caption.textContent, "纸灯");
  assert.ok(anchors[1].classes.has("is-related") && anchors[2].classes.has("is-dimmed"));
  tick(100);
  assert.notEqual(layer.attrs.get("transform"), home);
  controls.reset();
  tick(500);
  assert.equal(layer.attrs.get("transform"), home);
  assert.equal(frames.size, 0);
  media.matches = true;
  media.dispatchEvent(new Event("change"));
  svg.emit("keydown", svg, { key: "+" });
  assert.match(layer.attrs.get("transform")!, /scale\(1\.3\)/u);
  assert.equal(frames.size, 0);
  svg.emit("keydown", svg, { key: "Home" });
  assert.equal(layer.attrs.get("transform"), home);
  life.abort();
  svg.emit("keydown", svg, { key: "+" });
  assert.equal(layer.attrs.get("transform"), home);
});

test("触控转移捕获不打断拖动，松手回弹，拖后点击被抑制但下一次正常跳转", t => {
  const { svg, view, point, touch, anchors, visits, frames, tick } = fixture(t);
  const home = anchors[0].attrs.get("transform");
  svg.emit("pointerdown", point, touch(1, 5));
  svg.emit("pointermove", point, touch(1, 25));
  const moved = anchors[0].attrs.get("transform");
  assert.notEqual(moved, home);
  svg.emit("lostpointercapture", point, touch(1, 25));
  svg.emit("pointermove", svg, touch(1, 40));
  assert.notEqual(anchors[0].attrs.get("transform"), moved);
  view.emit("pointerup", svg, touch(1, 40));
  assert.ok(svg.emit("click", point, { detail: 1 }).defaultPrevented);
  assert.equal(visits.length, 0);
  tick(500);
  assert.equal(anchors[0].attrs.get("transform"), home);
  assert.equal(frames.size, 0);
  svg.emit("pointerdown", point, touch(2, 5));
  view.emit("pointerup", point, touch(2, 5));
  svg.emit("click", point, { detail: 1 });
  assert.deepEqual(visits, ["/demo/n/0/"]);
});

test("双指捏合围绕手势中点，关闭时停止运动并释放捕获", t => {
  const { controls, svg, point, touch, layer, frames } = fixture(t);
  svg.emit("pointerdown", point, touch(1, 20));
  svg.emit("pointerdown", svg, touch(2, 60));
  svg.emit("lostpointercapture", point, touch(1, 20));
  svg.emit("pointermove", svg, touch(2, 100));
  assert.equal(layer.attrs.get("transform"), "translate(-20 -10) scale(2)");
  controls.dispose();
  assert.equal(frames.size, 0);
  assert.equal(svg.capture.size, 0);
});
