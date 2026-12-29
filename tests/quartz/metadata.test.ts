import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { preview } from "../../publisher/v2/plans";
import { loadBundle } from "../../publisher/snapshot";
import { publicMetadata } from "../helpers/public-metadata";

test("v2 公开标签与摘要原位更新后进入 Quartz 搜索、标签、详情和 RSS，撤去后仅用公开正文", async t => {
  const { page, untouched, unlisted, submit, env, state } = await publicMetadata(t);
  const candidates = ["确认公开的灯具", "未选中的候选标签"];
  const approved = { tags: [candidates[0]], description: "甲的公开摘要" };
  for (const selected of [approved, {}]) {
    const plan = await submit(selected);
    const { built } = await preview(env, env.journal.draft(plan.planId));
    const candidate = await loadBundle(path.join(state, plan.planId, "content"));
    const [updated, kept, hidden] = candidate.snapshot.pages;
    assert.equal(updated.permalink, page.permalink);
    assert.deepEqual(kept, untouched);
    assert.deepEqual(hidden, unlisted);
    const text = (ref: string) => readFile(path.join(built.output, ref), "utf8");
    const [article, tags, rss, raw, legacy] = await Promise.all([
      text("n/a/index.html"), text("tags/index.html"), text("rss.xml"), text("static/contentIndex.json"),
      text("notes/paper-lamp/index.html"),
    ]);
    const index = JSON.parse(raw);
    const item = index["n/a/index"];
    assert.equal(item.href, "/demo/n/a/");
    assert.equal(index["n/c/index"], undefined);
    assert.deepEqual(index["n/b/index"].tags, []);
    assert.match(index["n/b/index"].description, /保留乙的公开旧版/u);
    assert.match(legacy, /location\.replace\("\/demo\/n\/a\//u);
    for (const output of [article, tags, rss, raw]) {
      assert.doesNotMatch(output, /旧标签|旧版作者摘要|未选中的候选标签|仅试读标签|未列出页的摘要|sourceVaultPath|test-only-local-auth/u);
    }
    if ("tags" in selected) {
      assert.deepEqual(item.tags, approved.tags);
      assert.equal(item.description, approved.description);
      assert.ok(tags.includes(candidates[0]) && article.includes(candidates[0]));
      assert.ok(rss.includes(approved.description) && article.includes(approved.description));
    } else {
      assert.deepEqual(item.tags, []);
      assert.match(item.description, /先对折纸张/u);
      assert.doesNotMatch([article, tags, raw, rss].join("\n"), /确认公开的灯具|甲的公开摘要/u);
    }
  }
});
