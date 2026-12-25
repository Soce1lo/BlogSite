import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { buildPreview } from "../../publisher/preview";
import { loadBundle, saveBundle } from "../../publisher/snapshot";
import { engagement, productionTarget } from "../../publisher/site/engagement";
import { resolveEngagementConfig } from "../../src/lib/engagement";
import { initialize, plan } from "../../publisher/workspace";
import { fixture, hash } from "../helpers/publishing";

test("统计和留言分别启用，只有正式目标的公开页有互动上下文", async (t) => {
  const f = await fixture(t);
  const { snapshot } = await loadBundle(f.source.dir);
  const page = snapshot.pages[0];
  const comments = resolveEngagementConfig({
    PUBLIC_GISCUS_REPO: "example/demo",
    PUBLIC_GISCUS_REPO_ID: "R_demo",
    PUBLIC_GISCUS_CATEGORY: "Comments",
    PUBLIC_GISCUS_CATEGORY_ID: "C_demo",
  });
  const stats = resolveEngagementConfig({ PUBLIC_GOATCOUNTER_CODE: "demo" });
  const onlyComments = engagement(productionTarget, page.permalink, page, comments);
  assert.match(onlyComments.footer, /data-site-context/);
  assert.match(onlyComments.footer, /data-github-comments/);
  assert.doesNotMatch(onlyComments.footer, /data-visitor-|goatcounter/);
  const onlyStats = engagement(productionTarget, page.permalink, page, stats);
  assert.match(onlyStats.footer, /data-visitor-analytics/);
  assert.doesNotMatch(onlyStats.footer, /data-github-comments/);
  for (const target of [snapshot.target, { ...productionTarget, repository: "example/other" }]) {
    assert.equal(engagement(target, page.permalink, page).footer, "");
  }
});

test("正式子路径保留原评论身份、访问计数和订阅，未列出页及 404 不含互动入口", async (t) => {
  const f = await fixture(t);
  const source = await loadBundle(f.source.dir);
  source.snapshot.target = productionTarget;
  const approved = path.join(f.dir, "approved");
  await saveBundle(approved, source);
  await initialize(f.state, {
    dir: approved,
    sha256: hash(await readFile(path.join(approved, "snapshot.json"))),
  });
  const p = await plan(f.state);
  const { output } = await buildPreview(f.state, p.planId, p.inputDigest);
  const read = (filename: string) => readFile(path.join(output, filename), "utf8");
  const page = await read("n/a/index.html");
  assert.match(page, /name="generator" content="Quartz"/);
  assert.match(page, /data-term="notes\/paper-lamp"/);
  assert.match(page, /data-path="\/BlogSite\/n\/a\/"/);
  assert.match(
    page,
    /data-visitor-count="https:\/\/soce1lo\.goatcounter\.com\/counter\/%2FBlogSite%2Fn%2Fa%2F.json"/,
  );
  assert.match(page, /name="giscus:backlink" content="https:\/\/soce1lo\.github\.io\/BlogSite\/n\/a\/"/);
  assert.match(page, /data-theme-dark="https:\/\/soce1lo\.github\.io\/BlogSite\/giscus\/dark.css"/);
  assert.doesNotMatch(page, /src="https:\/\/giscus\.app\/client\.js"/);
  const home = await read("index.html");
  assert.match(home, /id="selected-heading"/);
  assert.match(home, /data-visitor-analytics/);
  assert.doesNotMatch(home, /data-github-comments/);
  for (const name of ["n/c/index.html", "404.html", "notes/paper-lamp/index.html"]) {
    assert.doesNotMatch(
      await read(name),
      /data-github-comments|giscus:backlink|goatcounter\.com|data-visitor-/,
    );
  }
  for (const name of ["light", "dark"]) {
    assert.ok((await read(`giscus/${name}.css`)).includes(`color-scheme: ${name};`));
  }
  assert.equal(await read(".nojekyll"), "");
  assert.match(
    await read("rss.xml"),
    /<guid isPermaLink="true">https:\/\/soce1lo\.github\.io\/BlogSite\/notes\/paper-lamp\//,
  );
});
