import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { request } from "node:http";
import path from "node:path";
import test from "node:test";
import { buildPreview, serve } from "../../publisher/preview";
import { baseline, initialize, plan } from "../../publisher/workspace";
import { conform, fixture, hash } from "../helpers/publishing";

test("标准 Quartz 全站预演，实际提供的文件与冻结产物逐项一致", async (t) => {
  const f = await fixture(t);
  const initial = await initialize(f.state, f.source);
  const image = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="20" height="20"/></svg>';
  const ref = "assets/diagram.svg";
  await mkdir(path.join(f.handoff, "assets"));
  await writeFile(path.join(f.handoff, ref), image);
  await writeFile(
    path.join(f.handoff, "pages/a.md"),
    [
      "# 纸灯的折法",
      "",
      "## 下面是支架",
      "",
      "参见[支架说明](/n/b/#选材)。",
      "",
      "![折叠图](/images/Paper-Map.svg)",
      "",
      "参见[原图](/images/Paper-Map.svg)和[试读](/n/c/)。",
      "",
      "> [!note]",
      "> 保留提示",
      "",
      "```js",
      "[[示例]]",
      "```",
    ].join("\n"),
  );
  const a = f.request.changes[0];
  a.assets.push({
    ref,
    publicPath: "/images/Paper-Map.svg",
    mediaType: "image/svg+xml",
    bytes: image.length,
    sha256: hash(image),
  });
  f.request.changes.push({
    operation: "create",
    permalink: "/n/d/",
    title: "目录外的文章",
    directory: ["不应显示的目录"],
    visibility: "public",
    showInDirectory: false,
    firstPublished: "2026-01-07",
    tags: ["sky", "empty", "switch", "filter"],
    markdown: "可检索的正文",
    assets: [],
  });
  await f.save();
  const intended = await plan(f.state, f.handoff);
  conform(intended);
  const build = () => buildPreview(f.state, intended.planId, intended.inputDigest);
  const built = await build();
  conform(built.result);
  assert.equal(built.result.checks.pages, 4);
  assert.equal(built.result.checks.public, 3);
  assert.equal(built.result.checks.unlisted, 1);
  assert.equal(built.result.checks.assets, 1);
  const { server, response } = await serve(built);
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  conform(response);
  assert.match(response.previewUrl, /^http:\/\/127\.0\.0\.1:\d+\/demo\/$/u);
  assert.equal((await build()).result.artifactDigest, response.artifactDigest);
  const get = (route: string, init?: RequestInit) => fetch(new URL(route, response.previewUrl), init);
  const html = await (await get("n/a/")).text();
  assert.match(html, /name="generator" content="Quartz"/u);
  assert.doesNotMatch(html, /data-github-comments|giscus:backlink|goatcounter\.com|data-visitor-/u);
  assert.match(html, /<h2 id="下面是支架"/u);
  assert.match(html, /class="callout note"/u);
  assert.equal(html.match(/<h1[ >]/gu)?.length, 1);
  assert.equal(html.match(/id="toc-button"/gu)?.length, 1);
  const tools = html.split('<div class="tools">')[1].split("</div>")[0];
  assert.match(tools, /id="toc-button" data-open="toc-dialog"/u);
  const theme = await (await get("static/blogsite.css")).text();
  assert.match(theme, /@media \(max-width: 800px\)/u);
  assert.doesNotMatch(theme, /@media\s+\(--/u);
  assert.match(html, /href="\/demo\/n\/b\/#/u);
  assert.match(html, /<img [^>]*src="\/demo\/images\/Paper-Map\.svg"/u);
  assert.match(html, /href="\/demo\/images\/Paper-Map\.svg"/u);
  assert.match(html, /<a [^>]*href="\/demo\/n\/c\/"[^>]*data-no-popover="true"/u);
  const unlistedLink = html.match(/<a [^>]*href="\/demo\/n\/c\/"[^>]*>/u)![0];
  assert.match(unlistedLink, /data-no-prefetch/u);
  assert.doesNotMatch(unlistedLink, /data-article-preview/u);
  assert.match(html, /<a [^>]*href="\/demo\/n\/b\/#.*?"[^>]*data-article-preview[^>]*data-no-popover="true"/u);
  assert.match(html, /<link[^>]*rel="icon"[^>]*data-persist="true"/u);
  assert.equal(html.match(/data-directory-group=/gu)?.length, 3);
  assert.equal(html.match(/data-graph-action=/gu)?.length, 3);
  assert.equal(await (await get("images/Paper-Map.svg")).text(), image);
  assert.match(html, /href="https:\/\/example.test\/demo\/n\/a\/" rel="canonical"/u);
  assert.doesNotMatch(html, /cdn\.jsdelivr|\/demo\/demo\/|不应显示的目录|灯罩试读|sourceVaultPath/u);
  assert.match(await (await get("notes/paper-lamp/")).text(), /location.replace\("\/demo\/n\/a\/"/u);
  assert.match(await (await get("n/b/")).text(), /乙的公开旧版/u);
  assert.match(await (await get("n/c/")).text(), /noindex,nofollow/u);
  const discovery = await Promise.all(
    [
      "",
      "rss.xml",
      "sitemap.xml",
      "static/contentIndex.json",
      "tags/",
      "d/crafts/",
      "reading/",
      "explore/",
    ].map(async (route) => (await get(route)).text()),
  );
  for (const text of discovery) {
    assert.doesNotMatch(
      text,
      /灯罩试读|仅试读标签|不应显示的目录|\/n\/c\/|sourceVaultPath|markdownRef|filePath/iu,
    );
  }
  assert.match(discovery[1], /https:\/\/example.test\/demo\/notes\/paper-lamp\//u);
  assert.match(discovery[3], /可检索的正文/u);
  assert.match(discovery[0], /class="sky-chart"[^>]*aria-hidden="true"/u);
  assert.match(discovery[0], /href="\/demo\/reading\/"[^>]*>全部篇章/u);
  assert.match(discovery[0], /<b>3<\/b> 篇章/u);
  const calendar = discovery[0].split('<section class="calendar">')[1].split("</section>")[0];
  assert.equal(calendar.match(/<li>/gu)?.length, 3);
  assert.ok(calendar.includes("目录外的文章"));
  assert.doesNotMatch(calendar, /\/n\/c\/|灯罩试读/u);
  assert.match(discovery[6], /class="index-head"[^]*?<span>3 篇记录<\/span>/u);
  assert.equal(discovery[6].match(/class="story-foot"/gu)?.length, 3);
  assert.equal(discovery[4].match(/class="tag-group"/gu)?.length ?? 0,
    discovery[4].match(/data-count="\d+" href="#tag-/gu)?.length ?? 0);
  for (const tag of ["sky", "empty", "switch", "filter"]) {
    assert.equal(discovery[4].split(`id="tag-${tag}"`).length, 2);
    assert.ok(discovery[4].includes(`<section id="tag-${tag}" class="tag-group">`));
  }
  for (const [route, markup] of [["tags", discovery[4]], ["reading", discovery[6]], ["explore", discovery[7]]]) {
    assert.ok(markup.includes(`href="/demo/${route}/" data-no-popover="true" aria-current="page"`));
    assert.equal(markup.match(/class="graph-box"/gu)?.length, 1);
    assert.equal(markup.match(/id="picks"/gu)?.length, 1);
  }
  assert.deepEqual(JSON.parse(discovery[3])["n/a/index"].links, ["/demo/n/b/"]);
  const rail = discovery[0].split('id="directory"')[1].split("</nav>")[0];
  assert.doesNotMatch(rail.split("<summary>星垣")[0], /目录外的文章/u);
  assert.match(rail.split("<summary>流新")[1], /目录外的文章/u);
  for (const [name, expected] of Object.entries(built.hashes)) {
    if (name === ".nojekyll") continue;
    const file = await get(name);
    assert.equal(file.status, 200, name);
    assert.equal(hash(Buffer.from(await file.arrayBuffer())), expected, name);
  }
  assert.equal((await get("n/a/", { method: "HEAD" })).status, 200);
  assert.equal((await get("n/a/", { method: "POST" })).status, 405);
  assert.equal((await get("n/a/", { headers: { Origin: "https://example.org" } })).status, 403);
  for (const ref of ["../plan.json", "snapshot.json", "../demo/%2e%2e/manifest.json", "/n/a/", ".nojekyll"]) {
    assert.equal((await get(ref)).status, 404);
  }
  const wrongHost = request(response.previewUrl, { headers: { Host: "example.org" } });
  wrongHost.end();
  assert.equal((await once(wrongHost, "response"))[0].statusCode, 403);
  const buildDir = path.dirname(built.output);
  const manifest = path.join(buildDir, "manifest.json");
  const original = await readFile(manifest);
  const changed = JSON.parse(original.toString());
  changed.checks.pages++;
  await writeFile(manifest, JSON.stringify(changed));
  await assert.rejects(build(), { code: "SOURCE_CHANGED" });
  await writeFile(manifest, original);
  await rename(buildDir, buildDir + "-saved");
  await assert.rejects(build(), { code: "SOURCE_CHANGED" });
  await rename(buildDir + "-saved", buildDir);
  assert.equal((await build()).result.artifactDigest, response.artifactDigest);
  const tampered = path.join(built.output, "n/a/index.html");
  const before = await readFile(tampered);
  await writeFile(tampered, Buffer.concat([before, Buffer.from("change")]));
  assert.equal((await get("n/a/")).status, 409);
  await assert.rejects(build(), { code: "SOURCE_CHANGED" });
  assert.deepEqual(await baseline(f.state), initial);
});
