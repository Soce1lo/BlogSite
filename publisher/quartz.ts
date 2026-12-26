import { copyFile, cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";
import { renderQuartz } from "./engine";
import { compileTheme } from "./site/breakpoints";
import { inventory, write } from "./files";
import { canonical, ensure, root, type Bundle } from "./protocol";
import { catalog, slug, type Catalog } from "./site/catalog";
import { decorate } from "./site/decorate";
import { escape } from "./site/layout";
import { listed } from "./snapshot";
import { readInstalledBuildIdentity } from "./v2/install-identity";

async function theme(output: string) {
  const dist = path.join(output, "static");
  const katex = path.join(root, "node_modules/katex/dist");
  await mkdir(path.join(dist, "katex"));
  await cp(path.join(katex, "fonts"), path.join(dist, "katex/fonts"), { recursive: true, dereference: true });
  await copyFile(path.join(katex, "katex.min.css"), path.join(dist, "katex/katex.min.css"));
  await copyFile(path.join(katex, "contrib/copy-tex.min.js"), path.join(dist, "katex/copy-tex.min.js"));
  await copyFile(path.join(root, "node_modules/katex/LICENSE"), path.join(dist, "katex/LICENSE"));
  await copyFile(path.join(root, "public/favicon.svg"), path.join(output, "favicon.svg"));
  const tokens = await readFile(path.join(root, "src/styles/tokens.css"), "utf8");
  const comments = await readFile(path.join(root, "src/styles/giscus.css"), "utf8");
  for (const name of ["light", "dark"]) {
    await write(
      output,
      `giscus/${name}.css`,
      [
        `@import url("https://giscus.app/themes/noborder_${name}.css");`,
        tokens,
        `:root { color-scheme: ${name}; }`,
        comments,
      ].join("\n"),
    );
  }
  for (const [from, to] of [
    ["site-mark.png", "icon.png"],
    ["site-og.png", "og-image.png"],
  ]) {
    await copyFile(path.join(root, "deploy/microlight/site", from), path.join(dist, to));
  }
  const themeSource = await readFile(path.join(root, "publisher/site/theme.css"), "utf8");
  await write(output, "static/blogsite.css", compileTheme(themeSource));
  const client = path.join(dist, "blogsite.js");
  if (await readInstalledBuildIdentity(root)) {
    // The signed-off distribution already bundled this script. Re-minifying
    // it would produce a different artifact for the same approved snapshot.
    await copyFile(path.join(root, "publisher/site/client.js"), client);
  } else {
    await build({
      entryPoints: [path.join(root, "publisher/site/client.ts")],
      outfile: client,
      target: "es2022",
      bundle: true,
      minify: true,
      logLevel: "silent",
    });
  }
}

async function feeds(output: string, site: Catalog, bundle: Bundle) {
  const { baseUrl } = bundle.snapshot.target;
  const url = (route: string) => escape(new URL(route.slice(1), baseUrl).href);
  const items = site.visible.map(
    (p) =>
      `<item><title>${escape(p.title)}</title><link>${url(p.permalink)}</link>` +
      `<guid isPermaLink="true">${url(p.originalPermalink)}</guid><description>${escape(p.description ?? "")}</description>` +
      `<pubDate>${new Date(p.firstPublished).toUTCString()}</pubDate>` +
      (p.tags ?? []).map((t) => `<category>${escape(t)}</category>`).join("") +
      "</item>",
  );
  const xml = '<?xml version="1.0" encoding="UTF-8"?>';
  await write(
    output,
    "rss.xml",
    xml +
      `<rss version="2.0"><channel><title>Soce1lo</title><link>${baseUrl}</link>` +
      `<description>个人实验室</description><language>zh-CN</language>${items.join("")}</channel></rss>`,
  );
  const urls = [...site.routes.keys()].filter((r) => !site.current.has(r) || listed(site.current.get(r)!));
  await write(
    output,
    "sitemap.xml",
    xml +
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      urls.map((r) => `<url><loc>${url(r)}</loc></url>`).join("") +
      "</urlset>",
  );
}

export async function generate(bundle: Bundle, output: string) {
  const site = catalog(bundle);
  const { target, pages } = bundle.snapshot;
  await renderQuartz(bundle, site, output);
  await theme(output);
  await write(output, ".nojekyll", "");
  const indexPath = path.join(output, "static/contentIndex.json");
  const index = site.index(JSON.parse(await readFile(indexPath, "utf8")));
  await writeFile(indexPath, canonical(index));
  await feeds(output, site, bundle);
  const assets = new Set<string>();
  for (const page of pages) {
    for (const asset of page.assets) {
      if (assets.has(asset.publicPath)) continue;
      assets.add(asset.publicPath);
      await write(output, asset.publicPath.slice(1), bundle.files.get(asset.ref)!);
    }
    for (const old of page.aliases) {
      const destination = site.href(page.permalink);
      await write(
        output,
        slug(old) + ".html",
        `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>页面已迁移</title>` +
          `<meta name="robots" content="noindex"><link rel="canonical" href="${destination}">` +
          `<script>location.replace("${destination}"+location.search+location.hash)</script>` +
          `<meta http-equiv="refresh" content="0;url=${destination}"><a href="${destination}">访问新地址</a></html>`,
      );
    }
  }
  await writeFile(
    path.join(output, "404.html"),
    `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>页面未找到</title>
    <main id="main-content"><h1>页面未找到</h1><a href="${site.href("/")}">返回 Soce1lo 个人实验室</a></main></html>`,
  );
  const resources = new Set<string>();
  const mathLoaders = new Set<string>();
  for (const name of await readdir(path.join(output, "static"))) {
    if (!/^resource-after-.*\.js$/u.test(name)) continue;
    const source = await readFile(path.join(output, "static", name), "utf8");
    if (source.includes("https://cdn.jsdelivr.net/npm/katex@")) mathLoaders.add(name);
  }
  for (const route of site.routes.keys()) {
    const dest = path.join(output, slug(route) + ".html");
    const rendered = decorate(await readFile(dest, "utf8"), route, site, target.baseUrl, mathLoaders);
    for (const ref of rendered.resources) resources.add(ref);
    await writeFile(dest, rendered.text);
  }

  const manifest = await inventory(output);
  for (const ref of resources) ensure(Object.hasOwn(manifest.hashes, ref), "BUILD_FAILED");
  return {
    ...manifest,
    checks: {
      pages: pages.length,
      public: site.visible.length,
      unlisted: pages.length - site.visible.length,
      routes: site.routes.size,
      assets: assets.size,
      resources: resources.size,
    },
  };
}
