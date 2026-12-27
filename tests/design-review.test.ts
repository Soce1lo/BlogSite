import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, writeFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { transformSync } from "esbuild";
import { breakpoints, compileTheme, mediaQuery } from "../publisher/site/breakpoints";
import { boundaries, layoutIssues, reviewPath, screens, type Geometry } from "../scripts/utils/design-checks";
import { frozenSitePreview } from "../scripts/frozen-design-preview";
import { digest, sha256 } from "../publisher/protocol";
import { productionTarget } from "../publisher/site/engagement";

const source = readFileSync("publisher/site/theme.css", "utf8");

test("冻结验收只读目标站的未过期纯站点计划，拒绝错版、越界和静态字节变化", async t => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "frozen-site-test-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const base = "b".repeat(40), id = "p-10101010-1111-2222-3333-444444444444";
  const dir = path.join(root, base, id);
  const output = path.join(dir, "build/public");
  await mkdir(output, { recursive: true });
  const hashes = { "index.html": sha256(Buffer.from("home")) };
  const artifact = digest(hashes);
  const prepare = async (options = {}) => {
    const fields = { planId: id, siteId: "blogsite", baseRelease: base, expiresAt: new Date(Date.now() + 60000).toISOString(),
      baseDigest: "f".repeat(64), candidateDigest: "f".repeat(64), intent: "site", target: productionTarget,
      blockers: [], reviewRequired: [], ...options };
    const inputDigest = digest(fields);
    const manifest = { hashes, inputDigest, artifactDigest: artifact, checks: {} };
    await writeFile(path.join(dir, "plan.json"), JSON.stringify({ ...fields, inputDigest }));
    await writeFile(path.join(dir, "build/manifest.json"), JSON.stringify(manifest));
    await writeFile(path.join(dir, "build.sha256"), digest(manifest));
  };
  const read = () => frozenSitePreview(base, id, artifact, root);
  await writeFile(path.join(output, "index.html"), "home");
  await prepare();
  assert.equal((await read()).output, output);
  await assert.rejects(frozenSitePreview("../", id, artifact, root));
  await assert.rejects(frozenSitePreview(base, id, "0".repeat(64), root));
  for (const change of [{ intent: "content" }, { expiresAt: "2000-01-01" },
    { target: { ...productionTarget, baseUrl: "https://example.test/" } }, { candidateDigest: "0".repeat(64) }]) {
    await prepare(change);
    await assert.rejects(read());
  }
  await prepare();
  await writeFile(path.join(output, "index.html"), "changed");
  await assert.rejects(read());
});

test("正式样式和客户端共用断点，命名查询均能展开，所有令牌均有定义", () => {
  const css = compileTheme(source);
  assert.doesNotMatch(css, /@media\s+\(--/u);
  assert.throws(() => compileTheme("@media (--typo) {}"));
  for (const name of Object.keys(breakpoints) as (keyof typeof breakpoints)[]) {
    assert.ok(css.includes("@media " + mediaQuery(name)));
    assert.ok(boundaries.includes(breakpoints[name]) && boundaries.includes(breakpoints[name] + 1));
  }
  const tokens = new Set([...css.matchAll(/(--[\w-]+):/gu)].map(match => match[1]));
  for (const [, name] of css.matchAll(/var\((--[\w-]+)/gu)) assert.ok(tokens.has(name), name);
  assert.deepEqual(transformSync(css, { loader: "css", logLevel: "silent" }).warnings, []);
});

function luminance(value: string) {
  assert.match(value, /^#[0-9a-f]{6}$/iu);
  const channels = [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16) / 255)
    .map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}

test("浅色和深色主题的正文、日期、链接和当前章节均满足普通文字对比度", () => {
  for (const selector of [":root", ':root[saved-theme="dark"]']) {
    const declarations = source.split(selector + " {")[1].split("}")[0];
    const colors = Object.fromEntries([...declarations.matchAll(/--(\w+): (#[a-f\d]+);/giu)]
      .map(([, role, value]) => [role, value]));
    for (const foreground of ["ink", "copy", "muted", "blue", "teal", "iris"]) {
      for (const background of ["paper", "card", "wash", "tint"]) {
        const a = luminance(colors[foreground]), b = luminance(colors[background]);
        const contrast = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        assert.ok(contrast >= 4.5, `${selector} ${foreground}/${background} ${contrast}`);
      }
    }
  }
});

test("验收仅允许站点地图中的本地永久地址，保留 Pages 子路径", () => {
  const base = "https://example.test/demo/";
  const sitemap = "<loc>https://example.test/demo/</loc><loc>https://example.test/demo/n/a/</loc>";
  assert.equal(reviewPath("/", base, sitemap), "/demo/");
  assert.equal(reviewPath("/n/a/", base, sitemap), "/demo/n/a/");
  for (const path of ["/n/hidden/", "https://example.test/demo/", "//example.test/", "/../", "/%2e%2e/", "/n/a/?q=x", "/n/a/#id"]) {
    assert.throws(() => reviewPath(path, base, sitemap));
  }
});

test("三档及边界分栏符合预期，错位、热区、裁切与层级回归都会报错", () => {
  const good: Geometry = {
    width: 1440, columns: 3, menu: false, focused: false, scrollY: 0, overflow: 0, inset: 20, headings: 1, titleSize: 32,
    textSize: 17, readingWidth: 680, collisions: [], clipped: [], targets: [],
  };
  assert.deepEqual(screens.map(({ width }) => width), [1440, 834, 390]);
  const placeholder = { text: "rgb(117, 117, 117)", surface: "rgb(30, 34, 40)", opacity: 1 };
  assert.equal(layoutIssues({ ...good, placeholder }).length, 1);
  assert.deepEqual(layoutIssues({ ...good, placeholder: { ...placeholder, text: "rgb(156, 170, 181)" } }), []);
  assert.equal(layoutIssues({ ...good, focused: true, columns: 2, scrollY: 64 }).length, 1);
  const phone = { ...good, width: 320, columns: 1, menu: true, readingWidth: 265 };
  assert.equal(layoutIssues({ ...phone, monthStrip: { visible: 4, overflow: 4 } }).length, 1);
  assert.deepEqual(layoutIssues({ ...phone, monthStrip: { visible: 5, overflow: 60 } }), []);
  for (const width of [...screens.map(s => s.width), ...boundaries]) {
    const columns = width >= 1200 ? 3 : width > 800 ? 2 : 1;
    const home = { intro: width <= 950 ? 1 : 2, domains: width <= 950 ? 2 : 3, domainCount: 4, subtitle: width > 400 };
    const normal = { ...good, width, columns, menu: columns === 1, home };
    assert.deepEqual(layoutIssues(normal), []);
    assert.deepEqual(layoutIssues({ ...normal, home: { ...home, domainCount: 3, domains: 3 } }), []);
    assert.equal(layoutIssues({ ...normal, home: { ...home, domainCount: 3, domains: 2 } }).length, 1);
    assert.equal(layoutIssues({ ...normal, home: { ...home, subtitle: !home.subtitle } }).length, 1);
    assert.equal(layoutIssues({ ...normal, home: { ...home, intro: 3 - home.intro } }).length, 1);
    assert.equal(layoutIssues({ ...normal, outline: width >= 1200 }).length, 1);
    assert.deepEqual(layoutIssues({ ...good, width, focused: true, columns: width >= 1200 ? 2 : 1, outline: width < 1200 }), []);
  }
  for (const regression of [
    { columns: 2 }, { menu: true }, { overflow: 20 }, { inset: 0 }, { headings: 2 },
    { titleSize: 16 }, { readingWidth: 818 }, { collisions: [".meta"] },
    { clipped: [".filters"] }, { targets: ["#search"] },
  ]) assert.equal(layoutIssues({ ...good, ...regression }).length, 1);
});
