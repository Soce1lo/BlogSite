import assert from "node:assert/strict";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { buildPreview, serve } from "../../publisher/preview";
import { digest, sha256 } from "../../publisher/protocol";
import { loadBundle } from "../../publisher/snapshot";
import { verifyBrowser } from "../../publisher/v2/browser";
import { browserExecutable } from "../../publisher/v2/desktop-pipe.mjs";
import { verifyOnline } from "../../publisher/v2/pages-online";
import type { DeliveryInput } from "../../publisher/v2/ports";
import { initialize, plan, reopen } from "../../publisher/workspace";
import { fixture } from "../helpers/publishing";

async function frozenSite(t: TestContext, coldBrowser = false) {
  const f = await fixture(t);
  await initialize(f.state, f.source);
  const ref = "assets/shared.svg";
  const image = '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><rect width="1600" height="1000"/></svg>';
  await mkdir(path.join(f.handoff, "assets"));
  await writeFile(path.join(f.handoff, ref), image);
  const shared = {
    ref, mediaType: "image/svg+xml", publicPath: "/images/Shared.svg",
    sha256: sha256(image), bytes: Buffer.byteLength(image),
  };
  f.request.changes[0].assets = [shared];
  await writeFile(path.join(f.handoff, "pages/a.md"), [
    "## 纸灯支架", "",
    "参见[支架说明](/n/b/#选材)和[灯罩试读](/n/c/)。",
    "", "![共享灯](/images/Shared.svg)",
    "", "## 拉伸灯面", "", "读者可以查看纸灯折叠的过程。", "",
    ...Array.from({ length: 40 }, (_, index) => `第 ${index + 1} 个制作步骤。\n`),
  ].join("\n"));
  await f.save();
  const planned = await plan(f.state, f.handoff);
  const built = await buildPreview(f.state, planned.planId, planned.inputDigest);
  if (coldBrowser) {
    const homepage = path.join(built.output, "index.html");
    const content = await readFile(homepage, "utf8");
    // Synthetic fixture: reproduce a load event before Quartz wires the initial nav.
    const delayedNavigation = `<script>
      const dispatchOriginal = EventTarget.prototype.dispatchEvent;
      let initialNavReady = false;
      let initialNavScheduled = false;
      EventTarget.prototype.dispatchEvent = function(event) {
        if (this !== document || event.type !== "nav" || initialNavReady) return dispatchOriginal.call(this, event);
        if (!initialNavScheduled) {
          initialNavScheduled = true;
          setTimeout(() => {
            initialNavReady = true;
            dispatchOriginal.call(document, event);
          }, 450);
        }
        return true;
      };
    </script>`;
    const document = content.replace("<head>", "<head>" + delayedNavigation);
    assert.notEqual(document, content);
    await writeFile(homepage, document);
    built.hashes["index.html"] = sha256(document);
  }
  const previous = (await loadBundle(f.source.dir)).snapshot;
  previous.pages.push({
    ...previous.pages[0], permalink: "/retired/", originalPermalink: "/old-retired/", aliases: ["/old-retired/"],
    assets: [shared, { ...shared, publicPath: "/images/Exclusive.svg" }],
  });
  const { bundle } = await reopen(f.state, planned.planId, planned.inputDigest);
  bundle.snapshot.retiredRoutes.push("/retired/", "/old-retired/");
  const input: DeliveryInput = {
    publicDir: built.output, hashes: built.hashes, artifactDigest: built.result.artifactDigest,
    target: built.result.target, sourceCommit: "c".repeat(40), expectedHead: "a".repeat(40),
    previous, candidate: bundle.snapshot, intent: "site",
  };
  const { server, response } = await serve(built);
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { input, previewUrl: response.previewUrl };
}

test("真实 Quartz 通过无凭据 HTTP 校验全部公开字节、迁址、撤稿、私下分享、附件和发现入口", async (t) => {
  const f = await frozenSite(t);
  const base = new URL(f.input.target.baseUrl);
  const checked = new Set<string>();
  const localFetch: typeof fetch = async (resource, options) => {
    const url = new URL(String(resource));
    assert.equal(url.origin, base.origin);
    assert.ok(url.pathname.startsWith(base.pathname));
    assert.equal(options?.credentials, "omit");
    assert.equal(options?.redirect, "manual");
    assert.equal(new Headers(options.headers).has("Authorization"), false);
    const route = url.pathname.slice(base.pathname.length);
    checked.add(route);
    return fetch(new URL(route, f.previewUrl), options);
  };
  const settings = { fetch: localFetch, wait: async () => {} };
  const result = await verifyOnline(f.input, ["static/old-build.css", "images/_assets/-old.png"], settings);
  assert.equal(result.find(entry => entry.route === "/images/_assets/-old.png")?.status, 404);
  for (const file of Object.keys(f.input.hashes)) {
    if (file !== ".nojekyll") assert.ok(checked.has(file), file);
  }
  for (const route of ["/retired/", "/retired", "/retired/index.html", "/old-retired/", "/images/Exclusive.svg", "/static/old-build.css"]) {
    assert.equal(result.find((entry) => entry.route === route)?.status, 404, route);
  }
  for (const route of ["/", "/n/a/", "/n/c/", "/notes/paper-lamp/", "/images/Shared.svg"]) {
    assert.equal(result.find((entry) => entry.route === route)?.status, 200, route);
  }
  const withStaleAsset: typeof fetch = (resource, options) => String(resource).endsWith("/images/Exclusive.svg")
    ? Promise.resolve(new Response("removed resource still reachable", { status: 200 }))
    : localFetch(resource, options);
  await assert.rejects(verifyOnline(f.input, [], { ...settings, fetch: withStaleAsset }), { code: "ONLINE_ASSET_MISMATCH" });
  const correction = { ...f.input, previous: f.input.candidate };
  await assert.rejects(verifyOnline(correction, ["images/Exclusive.svg"], { ...settings, fetch: withStaleAsset }),
    { code: "ONLINE_ASSET_MISMATCH" });
  const absentRoutes = result.filter(item => item.status !== 200).map(item => item.route);
  await assert.rejects(verifyOnline({ ...correction, absentRoutes }, [], { ...settings, fetch: withStaleAsset }),
    { code: "ONLINE_ASSET_MISMATCH" });

  // Byte equality alone must not turn an unlisted page in the index into a successful verification.
  const indexFile = "static/contentIndex.json";
  const index = JSON.parse(await readFile(path.join(f.input.publicDir, indexFile), "utf8"));
  index["n/c/index"] = { ...index["n/a/index"], href: base.pathname + "n/c/" };
  const leak = JSON.stringify(index);
  const hashes = { ...f.input.hashes, [indexFile]: sha256(leak) };
  await assert.rejects(verifyOnline(
    { ...f.input, hashes, artifactDigest: digest(hashes) }, [],
    { ...settings, fetch: (resource, options) => String(resource).endsWith("/" + indexFile)
      ? Promise.resolve(Response.json(index)) : localFetch(resource, options) },
  ), { code: "ONLINE_VISIBILITY_MISMATCH" });

  const withOldBytes: typeof fetch = (resource, options) => String(resource).endsWith("/rss.xml")
    ? Promise.resolve(new Response("<rss/>", { headers: { "Content-Type": "application/rss+xml" } }))
    : localFetch(resource, options);
  await assert.rejects(verifyOnline(f.input, [], { ...settings, fetch: withOldBytes }), { code: "ONLINE_CONTENT_MISMATCH" });
});

test("真实 Chromium 等待冷启动后验证中文搜索、图谱、明暗、图像和移动目录，保留迁址查询与片段", async (t) => {
  if (process.env.BLOGSITE_TEST_BROWSER !== "1") return t.skip("独立浏览器验收须单独启用");
  const installed = await access(browserExecutable).then(() => true, () => false);
  if (!installed) return t.skip("此环境未安装 Publisher 使用的 Google Chrome");
  const f = await frozenSite(t, true);
  // Bind the full-run report to this test worker's supervised Chrome session.
  t.diagnostic(`blogsite-browser-owner ${process.pid}`);
  assert.deepEqual(await verifyBrowser({
    ...f.input,
    target: { ...f.input.target, baseUrl: f.previewUrl },
  }, {
    allowThirdParty: false,
    onAttempt: ({ attempt, runId }) => t.diagnostic(`blogsite-browser-run ${attempt} ${runId}`),
  }), []);
});
