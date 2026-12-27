import assert from "node:assert/strict";
import test from "node:test";
import { isPublicGiscusRead } from "../publisher/v2/browser";
import { analytics, commentBudget, counterResult, discussionResult, giscusResource, isCounterRead, isDiscussionRead, matchesWidget, PendingReads } from "../publisher/v2/engagement-reads";
import { counterReadUrl } from "../src/lib/engagement";
import { services } from "../publisher/site/engagement";

const origin = "https://giscus.app";
const config = services.giscus!;
const topic = { page: "https://soce1lo.github.io/BlogSite/notes/example/", term: "blog/original" };

test("验收只放行目标计数和本站生成的时间范围，保留跨时段在途读取，始终拒绝上报", () => {
  const allowed = new Set(["/counter/TOTAL.json", "/counter/%2FBlogSite%2Fn%2Fa%2F.json"]);
  const now = Date.parse("2027-01-01T00:00:00Z");
  for (const path of allowed) {
    const base = analytics + path;
    const target = counterReadUrl(base, now);
    assert.ok(isCounterRead(new URL(base), "GET", allowed, now)); // 兼容冻结旧版本
    assert.ok(isCounterRead(new URL(target), "GET", allowed, now));
    assert.ok(isCounterRead(new URL(counterReadUrl(base, now - 1)), "GET", allowed, now));
    assert.equal(isCounterRead(new URL(counterReadUrl(base, now - 1)), "GET", allowed, now + 60001), false);
    assert.equal(isCounterRead(new URL(target), "POST", allowed, now), false);
    for (const other of [target + "&start=1970-01-01", target + "&x=1", target + "#fragment",
      target.replace(analytics, "https://other.test"), target.replace("1970", "2026"),
      analytics + "/counter/%2Fhidden.json", analytics + "/count"]) {
      assert.equal(isCounterRead(new URL(other), "GET", allowed, now), false);
    }
  }
  assert.equal(isCounterRead(new URL(analytics + "/count"), "GET", new Set(["/count"]), now), false);
});

test("组件诊断只返回固定的资源类别，路径、查询和文章标识不进入日志", () => {
  for (const [path, expected] of [
    ["/client.js", "client"], ["/zh-CN/widget?term=private", "widget"],
    ["/api/discussions?term=private", "discussion"], ["/default.css", "default-style"],
    ["/_next/static/css/private.css", "widget-style"], ["/_next/static/chunks/webpack-123.js", "bootstrap"],
    ["/_next/static/chunks/pages/widget-123.js", "widget-script"],
    ["/_next/static/chunks/123-private.js", "chunk"], ["/_next/static/build/_ssgManifest.js", "manifest"],
    ["/api/oauth?private", "widget-resource"], ["/", "widget-resource"],
  ]) assert.equal(giscusResource(new URL(path, origin)), expected);
});

test("评论框验收共用 15 秒预算，后续请求只用剩余时间且不会无限等待", () => {
  assert.equal(commentBudget(16_000, 1000), 15_000);
  assert.equal(commentBudget(16_000, 9300), 6700);
  assert.equal(commentBudget(16_000, 15_999.8), 1);
  assert.throws(() => commentBudget(16_000, 16_000), /timeout/u);
  assert.throws(() => commentBudget(NaN), /timeout/u);
});

test("关闭浏览环境前要等最后一次计数读取及由响应触发的后续请求，不吞掉错误", async () => {
  const pending = new PendingReads();
  const events: string[] = [];
  const first = pending.track(Promise.resolve().then(() => {
    events.push("counter");
    void pending.track(new Promise(resolve => setImmediate(() => {
      events.push("response");
      resolve();
    })));
  }));
  await pending.settle();
  events.push("close");
  await first;
  assert.deepEqual(events, ["counter", "response", "close"]);
  const failure = pending.track(Promise.reject(new Error("read failed")));
  await Promise.all([assert.rejects(failure, /read failed/u), assert.rejects(pending.settle(), /read failed/u)]);
  await pending.settle();
});

test("讨论读取仅限当前公开篇章的匿名组件和首次分页，改址保留原身份", () => {
  const frame = new URL("/zh-CN/widget", origin);
  frame.search = new URLSearchParams({ ...config, origin: topic.page + "#article-discussion",
    backLink: topic.page, term: topic.term, strict: "1", session: "" }).toString();
  const resource = new URL("/api/discussions", origin);
  resource.search = new URLSearchParams({ repo: config.repo, term: topic.term, category: config.category,
    strict: "true", number: "0", first: "15" }).toString();
  const permits = (url: URL, context = frame) => isDiscussionRead(url, "GET", "fetch", context, topic);
  assert.ok(permits(resource));
  assert.equal(isPublicGiscusRead(resource, "GET", "fetch"), false);
  for (const key of ["term", "first", "category", "repo", "session", "after", "number", "strict"]) {
    const altered = new URL(resource);
    altered.searchParams.set(key, "other");
    assert.equal(permits(altered), false);
  }
  for (const key of ["origin", "session", "term", "backLink", "repoId", "categoryId", "repo"]) {
    const altered = new URL(frame);
    altered.searchParams.append(key, "other");
    assert.equal(permits(resource, altered), false);
  }
  for (const url of ["https://example.org/zh-CN/widget", "https://giscus.app/any"]) {
    assert.equal(matchesWidget(new URL(url), topic), false);
  }
  for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
    assert.equal(isDiscussionRead(resource, method, "fetch", frame, topic), false);
  }
  assert.equal(permits(new URL("/api/oauth" + resource.search, origin)), false);
  resource.searchParams.delete("first");
  resource.searchParams.set("last", "15");
  assert.ok(permits(resource));
});

test("空讨论与新文章的无记录响应只按明确格式接受，其他失败不能伪装为零", () => {
  assert.equal(discussionResult(404, { error: "Discussion not found" }), "empty");
  assert.equal(discussionResult(200, { discussion: { id: "example" } }), "thread");
  for (const status of [401, 403, 410, 429, 500]) {
    assert.equal(discussionResult(status, { error: "Discussion not found" }), "unavailable");
    assert.equal(counterResult(status, { count: "0" }, false).kind, "unavailable");
  }
  assert.equal(discussionResult(404, { error: "Repository not found" }), "unavailable");
  assert.equal(discussionResult(200, {}), "unavailable");
  assert.deepEqual(counterResult(200, { count: "1,024" }, true), { kind: "count", count: "1,024" });
  assert.equal(counterResult(404, { count: "0", count_unique: "0" }, false).kind, "empty");
  assert.equal(counterResult(404, { count: "0" }, true).kind, "unavailable");
  assert.equal(counterResult(404, { count: "0", error: true }, false).kind, "unavailable");
  assert.equal(counterResult(404, { count: "23" }, false).kind, "unavailable");
  assert.equal(counterResult(200, "bad-response", false).kind, "unavailable");
});

test("评论浏览器放行 giscus 小组件的公共静态 GET 资源", () => {
  const resources = [
    ["/client.js", "script"],
    ["/zh-CN/widget?theme=noborder_light", "document"],
    ["/default.css", "stylesheet"],
    ["/_next/static/css/1ba63f4f1b975b30.css", "stylesheet"],
    ["/_next/static/chunks/webpack-6b2584c51f2fda40.js", "script"],
    ["/_next/static/chunks/1907.6b4720d15826e514.js", "script"],
    ["/_next/static/chunks/pages/widget-20a96669d847c90c.js", "script"],
    ["/_next/static/GqWWgLl6veNV_vhow6sKY/_buildManifest.js", "script"],
    ["/_next/static/GqWWgLl6veNV_vhow6sKY/_ssgManifest.js", "script"],
    ["/themes/noborder_light.css", "stylesheet"],
    ["/themes/noborder_dark.css", "stylesheet"],
  ];
  for (const [path, type] of resources) {
    assert.equal(isPublicGiscusRead(new URL(path, origin), "GET", type), true, path);
    for (const method of ["POST", "PUT", "DELETE"]) {
      assert.equal(isPublicGiscusRead(new URL(path, origin), method, type), false, `${method} ${path}`);
    }
  }
});

test("评论浏览器拦截 API、登录、域名伪装及错误资源类型", () => {
  const resources = [
    ["/api/discussions", "fetch"],
    ["/api/oauth", "document"],
    ["/client.js?arbitrary=1", "script"],
    ["/client.js", "fetch"],
    ["/zh-CN/widget", "script"],
    ["/_next/static/chunks/widget.js", "document"],
    ["/_next/static/private.js", "script"],
    ["/_next/static/css/theme.css", "script"],
    ["/unrelated.css", "stylesheet"],
    ["https://github.githubassets.com/images/mona-loading-default.gif", "image"],
    ["https://giscus.app.example.com/_next/static/chunks/widget.js", "script"],
    ["https://visitor:placeholder@giscus.app/client.js", "script"],
  ];
  for (const [path, type] of resources) {
    assert.equal(isPublicGiscusRead(new URL(path, origin), "GET", type), false, path);
  }
});
