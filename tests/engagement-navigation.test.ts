import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { Page } from "playwright-core";
import { openArticle, type NavigationAttempt } from "../scripts/engagement-navigation";
import { productionTarget } from "../publisher/site/engagement";
import { DesktopStop } from "../publisher/v2/desktop-state.mjs";

const target = new URL("blog/fixture/", productionTarget.baseUrl);
const reset = "ERR_CONNECTION_RESET";

type Step = {
  code?: string; event?: string; status?: number; time?: number; closed?: boolean;
  redirected?: boolean; error?: Error; subresource?: boolean; missing?: boolean; child?: boolean;
  noFrame?: boolean; method?: string; differentUrl?: boolean;
};

function fixture(...steps: Step[]) {
  let now = 0, closed = false;
  const records: NavigationAttempt[] = [], budgets: number[] = [], waits: number[] = [];
  const frame = {};
  const events = new EventEmitter();
  const page = Object.assign(events, {
    isClosed: () => closed, mainFrame: () => frame, url: () => target.href,
    async goto(address: string, options: { timeout: number; waitUntil: string }) {
      assert.equal(address, target.href);
      assert.equal(options.waitUntil, "commit");
      budgets.push(options.timeout);
      const step = steps.shift();
      assert.ok(step);
      now += step.time ?? 20;
      closed = !!step.closed;
      const request = {
        method: () => step.method ?? "GET", url: () => step.differentUrl ? target.origin : target.href,
        frame: () => {
          if (step.noFrame) throw new Error("No frame");
          return step.child ? {} : frame;
        },
        isNavigationRequest: () => !step.subresource, redirectedFrom: () => step.redirected ? {} : null,
        failure: () => ({ errorText: "net::" + (step.event ?? step.code) }) };
      const response = { status: () => step.status ?? 200, url: () => target.href, request: () => request };
      if (step.status) events.emit("response", response);
      if (step.error) throw step.error;
      if (step.code) {
        if (step.event !== "absent") events.emit("requestfailed", request);
        throw new Error("page.goto: net::" + step.code + " at https://example.invalid/private?token=ignored");
      }
      return step.missing ? null : response;
    },
  });
  const clock = { now: () => now, wait: async (ms: number) => { waits.push(ms); now += ms; } };
  const run = () => openArticle(page as unknown as Page, target, "blocked", records, clock);
  return { page, budgets, waits, records, clock, run, close: () => { closed = true; } };
}

test("第四例主文档提交前连接重置，只补一次原 GET，保留首次错误与共用预算", async () => {
  const s = fixture({ code: reset, time: 400 }, { status: 200 });
  await s.run();
  assert.deepEqual(s.budgets, [14000, 12850]);
  assert.deepEqual(s.waits, [750]);
  assert.deepEqual(s.records, [
    { key: "blocked", attempt: 1, durationMs: 400, outcome: "network", code: reset },
    { key: "blocked", attempt: 2, durationMs: 20, outcome: "committed", status: 200 },
  ]);
  assert.equal(s.page.listenerCount("response"), 0);
  assert.equal(s.page.listenerCount("requestfailed"), 0);
});

test("连接连续失败或耗尽剩余预算时终止，不泄漏地址、凭据及异常原文", async () => {
  for (const time of [100, 13_250, 13_999]) {
    const s = fixture({ code: "ERR_CONNECTION_CLOSED", time }, { code: "ERR_NETWORK_CHANGED" });
    await assert.rejects(s.run);
    assert.equal(s.budgets.length, time === 100 ? 2 : 1);
    assert.equal(s.records.length, s.budgets.length);
    assert.ok(s.budgets.every(t => t > 0 && t <= 14000));
    assert.doesNotMatch(JSON.stringify(s.records), /https|fixture|private|token|ignored/iu);
    assert.equal(s.page.listenerCount("requestfailed"), 0);
  }
});

test("重定向、空响应与 HTTP 错误直接失败，保留状态，不能进入评论加载", async () => {
  for (const step of [{ status: 404 }, { status: 429 }, { status: 503 }, { status: 200, redirected: true }, { missing: true }]) {
    const s = fixture(step);
    await assert.rejects(s.run);
    assert.equal(s.records[0].status, step.status);
    assert.notEqual(s.records[0].outcome, "committed");
    assert.deepEqual(s.waits, []);
  }
});

test("无匹配主文档证据、已收到响应、认证、证书、取消与超时均不得补发", async () => {
  for (const step of [
    { code: reset, event: "absent" }, { code: reset, event: "ERR_ABORTED" },
    { code: reset, child: true }, { code: reset, noFrame: true }, { code: reset, method: "POST" },
    { code: reset, differentUrl: true },
    { code: reset, subresource: true }, { code: reset, status: 200 }, { code: reset, redirected: true },
    { code: reset, closed: true }, { code: "ERR_ABORTED" }, { code: "ERR_CERT_AUTHORITY_INVALID" },
    { code: "ERR_NAME_NOT_RESOLVED" }, { code: "ERR_TIMED_OUT" }, { code: "ERR_PROXY_AUTH_REQUESTED" },
    { code: "ERR_CONNECTION_RESET_PRIVATE" }, { error: Object.assign(new Error("private"), { name: "TimeoutError" }) },
    { error: new Error("page.goto: invalid url https://example.invalid/net::ERR_CONNECTION_RESET") },
  ]) {
    const s = fixture(step);
    await assert.rejects(s.run);
    assert.equal(s.records.length, 1);
    assert.equal(s.budgets.length, 1);
    assert.deepEqual(s.waits, []);
    assert.doesNotMatch(JSON.stringify(s.records), /private|example|https/iu);
  }
  const stop = new DesktopStop("DESKTOP_OWNER_LOST");
  const s = fixture({ error: stop });
  await assert.rejects(s.run, err => err === stop);
  assert.deepEqual(s.waits, []);
});

test("等待期间页面关闭或时间耗尽，不再发起导航并移除事件监听器", async () => {
  for (const condition of ["closed", "expired"]) {
    const s = fixture({ code: reset }, { status: 200 });
    const wait = s.clock.wait;
    s.clock.wait = async ms => {
      if (condition === "closed") s.close();
      await wait(condition === "expired" ? 14_000 : ms);
    };
    await assert.rejects(s.run);
    assert.deepEqual(s.budgets, [14_000]);
    assert.equal(s.page.listenerCount("response"), 0);
    assert.equal(s.page.listenerCount("requestfailed"), 0);
  }
});

test("独立检查拒绝非本站地址、凭据、查询参数、锚点及非文章路径", async () => {
  for (const href of ["https://example.invalid/blog/example/", "https://user@soce1lo.github.io/BlogSite/blog/example/",
    target.href + "?private=1", target.href + "#section", "/blog/example/", "static/index.html", "tags/"]) {
    const s = fixture({ status: 200 });
    await assert.rejects(openArticle(s.page as unknown as Page, new URL(href, productionTarget.baseUrl), "blog", s.records));
    assert.equal(s.budgets.length, 0);
    assert.deepEqual(s.records, []);
  }
});
