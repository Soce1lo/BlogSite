import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

const baseline = "409b47a113fa5acbc4c3259c2992aa5cced0a15d";
const siteName = "Soce1lo 个人实验室";
const owner = "Soce1lo";
const description = "从具体的问题出发，追问事物背后的原理，在实践中检验自己的判断。这里记录我的学习、实践与思考。";
const avatar = "/static/site-mark.png";
const collections = [
  { label: "文章", description: "观点、经验与实践总结", href: "/blog/", shape: "Memo" },
  { label: "笔记", description: "学习笔记与知识整理", href: "/notes/", shape: "Study" },
  { label: "项目", description: "实验、实现与项目记录", href: "/projects/", shape: "Work" },
];
const [checkout, originArg] = process.argv.slice(2);
if (!checkout || !originArg || process.argv.length !== 4) {
  throw new Error("Usage: node deploy/microlight/site/customize.mjs UPSTREAM_DIR SITE_ORIGIN");
}

function parseOrigin(value) {
  const url = new URL(value);
  if (!/^https?:$/.test(url.protocol) || value !== url.origin && value !== `${url.origin}/`) {
    throw new Error(`SITE_ORIGIN must be an HTTP(S) origin without credentials or a path: ${value}`);
  }
  return url;
}

const origin = parseOrigin(originArg);
const root = resolve(checkout);
const git = (...args) => execFileSync("git", ["-C", root, ...args], { maxBuffer: 16 * 1024 * 1024 });
if (git("rev-parse", "HEAD").toString().trim() !== baseline) {
  throw new Error(`Expected the upstream checkout at ${baseline}`);
}

const readFile = (file) => {
  try {
    return readFileSync(resolve(root, file));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
};
const stateFile = ".blogsite-site-origin";
const previous = readFile(stateFile);
const previousOrigin = previous && parseOrigin(previous.toString().trim());
const originals = new Map();
const outputs = new Map();
const previousOutputs = new Map();

function original(file) {
  if (!originals.has(file)) originals.set(file, git("show", `${baseline}:${file}`));
  return originals.get(file);
}

function edit(file, change, ...revisions) {
  const source = original(file).toString();
  function versions(url) {
    const all = [change(source, url)];
    for (const revise of revisions) all.push(revise(all.at(-1)));
    return all.map((version) => Buffer.from(version));
  }
  outputs.set(file, versions(origin).at(-1));
  if (previousOrigin) {
    // Accept each previously shipped customization, preserving the conflict check for local edits.
    previousOutputs.set(file, versions(previousOrigin));
  }
}

function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw new Error(`Expected one upstream occurrence of ${before}`);
  return source.replace(before, after);
}

const quartz = (file, change, ...revisions) => edit(`quartz/quartz/${file}`, change, ...revisions);

const uuidCallers = {
  visitorRecording: 2,
  drivePreview: 2,
  driveDriverPicker: 1,
  driveHtmlField: 1,
  mediaOverview: 1,
  starbudUnlocked: 1,
  agentChatConversation: 1,
};
for (const [name, count] of Object.entries(uuidCallers)) {
  quartz(`components/scripts/${name}.ts`, (source) => {
    const call = "crypto.randomUUID()";
    if (source.split(call).length !== count + 1) {
      throw new Error(`Unexpected upstream UUID calls in ${name}.ts`);
    }
    return 'import { browserUUID } from "./browserUUID"\n' + source.replaceAll(call, "browserUUID()");
  });
}
outputs.set("quartz/quartz/components/scripts/browserUUID.ts", readFileSync(new URL("./browser-uuid.ts", import.meta.url)));

// Project the shared catalog at public reading surfaces so service and admin
// callers continue to receive the complete catalog.
quartz("components/scripts/contentCatalog.ts", (source) => source + `
export function includeInReadingNavigation(item: { type: string }): boolean {
  return item.type !== "share" && item.type !== "video"
}

export function isHiddenReadingDestination(href: string): boolean {
  try {
    const url = new URL(href, location.href)
    return url.origin === location.origin && /^\\/(?:Share|Video)(?:\\/|$)/.test(decodeURIComponent(url.pathname))
  } catch {
    return false
  }
}
`);

quartz("components/Explorer.tsx", (source) => {
  source = replaceOnce(source, 'import { toolPages } from "../tools/config"\n', '');
  source = replaceOnce(source, '"directory-layout-v21-horizon-realm"', '"directory-layout-v22-reading"');
  source = replaceOnce(source, 'opts.mapFn.toString(), toolPages, cfg.locale,', 'opts.mapFn.toString(), cfg.locale,');
  const driveDirectory = source.slice(source.indexOf('    const driveDirectory ='), source.indexOf('    const realmDirectory ='));
  source = replaceOnce(source, driveDirectory, '');
  source = replaceOnce(source, '{Array.from({length:toolPages.length+2},(_,index)=><li class="directory-tools is-loaded">', '<li class="directory-tools is-loaded">');
  source = replaceOnce(source, 'style={`width:${[46,52,50][index%3]}%`}', 'style="width:46%"');
  source = replaceOnce(source, '                  </li>)}\n                  <li class="overflow-end"/>', '                  </li>\n                  <li class="overflow-end"/>');
  source = replaceOnce(source, '{driveDirectory()}', '');
  const videoDirectory = source.slice(source.indexOf('<li class="directory-tools directory-video">'), source.indexOf('</OverflowList>'));
  return replaceOnce(source, videoDirectory, '');
});
quartz("components/scripts/explorer.inline.ts", (source) => {
  source = replaceOnce(source, 'import { setupDriveDirectories } from "./driveNavigation"\n', '');
  source = replaceOnce(source, 'import { setupVideoDirectories } from "./videoNavigation"\n', '');
  source = replaceOnce(source, '  setupVideoDirectories(currentSlug === "index")\n  setupDriveDirectories(currentSlug === "index")\n', '');
  return replaceOnce(source,
    'nearestExplorer.querySelector<HTMLElement>(document.body.dataset.slug?.startsWith("Share/") && this.dataset.mobile === "true" ? ".directory-drive" : ".explorer-ul")',
    'nearestExplorer.querySelector<HTMLElement>(".explorer-ul")');
});

quartz("components/scripts/search.inline.ts", (source) =>
  'import { includeInReadingNavigation } from "./contentCatalog"\n' + replaceOnce(
    replaceOnce(source, 'const value:{results:(ContentDetails&{href:string})[]}', 'const value:{results:(ContentDetails&{href:string;type:string})[]}'),
    '        for(const record of value.results)data[record.slug]=record\n        await displayResults(value.results.map',
    '        const visibleResults=value.results.filter(includeInReadingNavigation)\n        for(const record of visibleResults)data[record.slug]=record\n        await displayResults(visibleResults.map',
  ));
quartz("components/scripts/recentNotes.inline.ts", (source) => replaceOnce(
  replaceOnce(source, '{readContentCatalog,peekContentCatalog,type ContentCatalog}', '{readContentCatalog,peekContentCatalog,includeInReadingNavigation,type ContentCatalog}'),
  'Object.values(pages).sort(', 'Object.values(pages).filter(includeInReadingNavigation).sort(',
));
quartz("components/scripts/encounter.inline.ts", (source) => replaceOnce(
  replaceOnce(source, '{readContentCatalog}', '{readContentCatalog,includeInReadingNavigation}'),
  'encounterItemsFromIndex(Object.values(catalog.pages),', 'encounterItemsFromIndex(Object.values(catalog.pages).filter(includeInReadingNavigation),',
));
quartz("components/scripts/tagContent.inline.ts", (source) => replaceOnce(
  replaceOnce(source, '{readContentCatalog}', '{readContentCatalog,includeInReadingNavigation}'),
  'const indexed=Object.values(catalog.pages)', 'const indexed=Object.values(catalog.pages).filter(includeInReadingNavigation)',
));
quartz("components/scripts/reading.inline.ts", (source) => {
  source = replaceOnce(source, '{readContentCatalog}', '{readContentCatalog,includeInReadingNavigation}');
  source = replaceOnce(source, 'for(const item of Object.values(catalog.pages))', 'for(const item of Object.values(catalog.pages).filter(includeInReadingNavigation))');
  source = replaceOnce(source, '   const excerpts=await Promise.all(data.items.map', '   const items=data.items.filter(includeInReadingNavigation)\n   const excerpts=await Promise.all(items.map');
  return replaceOnce(source, 'of data.items.entries()', 'of items.entries()');
});
quartz("components/scripts/backlinks.inline.ts", (source) => replaceOnce(
  replaceOnce(source, '{ readContentCatalog }', '{ includeInReadingNavigation, readContentCatalog }'),
  'const pages=target?contentBacklinks(catalog,target.slug):[]',
  'const pages=target?contentBacklinks(catalog,target.slug).filter(page=>includeInReadingNavigation(page)||page.type===target.type):[]',
));
quartz("components/Graph.tsx", (source) => replaceOnce(source,
  "[['article','文章'],['share','分享'],['repo','仓库'],['video','视频']] as const).map",
  "[['article','文章'],['share','分享'],['repo','仓库'],['video','视频']] as const).filter(([kind])=>kind==='share'?fileData.slug?.startsWith('Share/'):kind==='video'?fileData.slug?.startsWith('Video/'):true).map",
));

const brand = (source) => source.replaceAll("GoblinCwl 的微光集", siteName).replaceAll("微光集", siteName);
const author = (source) => source.replaceAll("GoblinCwl", owner).replaceAll("goblincwl", owner.toLowerCase());
const avatars = (source) => source.replaceAll(/\/static\/(?:avatars\/goblincwl-profile-transparent-v1\.webp|Profile(?:_compressed)?\.png|Starbud_transparent\.webp)/g, avatar);

edit("quartz/quartz.config.ts", (source, url) => brand(source)
  .replace('baseUrl: "goblincwl.site"', `baseUrl: ${JSON.stringify(url.host)}`)
  // Use the branded static image without downloading fonts during the build.
  .replace("      // Comment out CustomOgImages to speed up build time\n      Plugin.CustomOgImages(),\n", ""));
edit("quartz/quartz.layout.ts", (source) => brand(source)
  .replace('    "Private": 2,\n    "Memo": 3,\n    "Study": 4,', '    "blog": 2,\n    "notes": 3,\n    "projects": 4,')
  .replace("server: 'https://goblincwl.site/artalk'", "server: '/artalk'")
  .replace(/      \/\/ "湘ICP备[^\n]+\n(?:      \/\/[^\n]+\n)+/, '      "微光集上游源码": "https://github.com/GoblinCwl/mirco-light",\n'),
  (source) => replaceOnce(source, '    { Component: Component.AgentChat() },\n', ''));

quartz("home/config.ts", (source) => author(avatars(brand(source)))
  .replace("零散的梦，汇聚成未尽的星河。", description)
  .replaceAll(/(?:goblincwl|soce1lo)@qq\.com|2395025802|https:\/\/qm\.qq\.com\/q\/VH63remw4S|\/static\/qq-add\.svg/g, "")
  .replace(/    \{\n      label: "Private"[\s\S]+?(?=    \{ label: "Share")/, collections.map((item) => `    ${JSON.stringify(item)},\n`).join(""))
  .replaceAll(/(href: "\/(?:Share|Repo|Video)\/")/g, "$1, shape: undefined"),
  (source) => replaceOnce(replaceOnce(source,
    '    { label: "Share", description: "文件分享与资料访问", href: "/Share/", shape: undefined },\n', ''),
    '    { label: "Video", description: "视频创作与系列记录", href: "/Video/", shape: undefined },\n', ''));
quartz("home/template.ts", (source) => source
  .replace('<span class="home-profile-contacts">', '<span class="home-profile-contacts" hidden>')
  .replace('<a class="home-profile-email"', '<p class="home-profile-description" data-site-description>${escape(homeConfig.description)}</p>\n      <a hidden class="home-profile-email"')
  .replace("domainConstellation(item.label)", "domainConstellation(item.shape ?? item.label)"),
  (source) => {
    const section = source.match(/^<section class="home-attendance" [^>]*>[\s\S]*?^<\/section>\n/m);
    if (!section) throw new Error("Expected the upstream home attendance section");
    return replaceOnce(source, section[0], "");
  });
quartz("components/scripts/siteSettings.ts", (source) => source.replace(
  "  if(typeof values['site.description']==='string'){",
  "  if(typeof values['site.description']==='string'){\n    for(const text of document.querySelectorAll<HTMLElement>('[data-site-description]'))text.textContent=values['site.description']",
).replace('element.textContent = values[\'profile.email\'];', 'element.hidden = !values[\'profile.email\']; element.textContent = values[\'profile.email\'];')
  .replace("if (typeof values['profile.qqLink'] === 'string') element.href = values['profile.qqLink']", "if (typeof values['profile.qqLink'] === 'string') element.href = values['profile.qqLink']\n    const contacts = element.closest<HTMLElement>('.home-profile-contacts')\n    if (contacts) contacts.hidden = !element.dataset.qq || !values['profile.qqLink']"),
  (source) => {
    source = 'import { isHiddenReadingDestination } from "./contentCatalog"\n' + source;
    source = replaceOnce(source, "aboutRoute.startsWith('/') && !aboutRoute.startsWith('//')", "aboutRoute.startsWith('/') && !aboutRoute.startsWith('//') && !isHiddenReadingDestination(aboutRoute)");
    source = replaceOnce(source, 'links.filter(link=>!/^\\/(friends|observatory)\\/?(?:[?#].*)?$/.test(link.href))', 'links.filter(link=>!/^\\/(friends|observatory)\\/?(?:[?#].*)?$/.test(link.href) && !isHiddenReadingDestination(link.href))');
    return replaceOnce(source,
      "const registrations: {label:string;href:string;icon:string;order:number}[]=JSON.parse(String(values['icp.items']||'[]'))",
      "const registrations=(JSON.parse(String(values['icp.items']||'[]')) as {label:string;href:string;icon:string;order:number}[]).filter(link=>!isHiddenReadingDestination(link.href))");
  });

const customizeHead = (source, url) => source
  .replace('new URL(`https://${cfg.baseUrl ?? "example.com"}`)', `new URL(${JSON.stringify(url.origin)})`)
  .replace('`https://${cfg.baseUrl}/static/og-image.png`', '`${url.origin}/static/og-image.png`')
  .replace("/favicon.ico?v=profile-20261111", "/favicon.ico")
  .replace('        <meta charSet="utf-8" />', `        <meta charSet="utf-8" />
        {fileData.blogsiteSourceRevision && (
          <meta name="blogsite-source-revision" content={fileData.blogsiteSourceRevision} />
        )}`);
quartz("components/Head.tsx", (source, url) => {
  source = customizeHead(source, url);
  source = replaceOnce(source,
    'import { FullSlug, getFileExtension, joinSegments, pathToRoot } from "../util/path"',
    'import { getFileExtension, joinSegments } from "../util/path"',
  );
  source = replaceOnce(source, `    const path = url.pathname as FullSlug
    const baseDir = ["403", "404"].includes(fileData.slug ?? "") ? path : pathToRoot(fileData.slug!)\n`, "");
  return replaceOnce(source, 'href={joinSegments(baseDir, "static/fonts/site", font)}', 'href={joinSegments("/static/fonts/site", font)}');
});
quartz("components/renderPage.tsx", (source) => {
  source = replaceOnce(source, '{FullSlug, RelativeURL, joinSegments, normalizeHastElement, pathToRoot}', '{FullSlug, RelativeURL, normalizeHastElement}');
  source = replaceOnce(source, "    baseDir: FullSlug | RelativeURL,", "    _baseDir: FullSlug | RelativeURL,");
  for (const asset of ["index.css", "prescript.js", "postscript.js"]) {
    source = replaceOnce(source, `joinSegments(baseDir, "${asset}")`, `"/${asset}"`);
  }
  return replaceOnce(source,
    'joinSegments(pathToRoot(slug), `${componentData.encryptedPayloadSlug}.json`)',
    '`/${componentData.encryptedPayloadSlug}.json`',
  );
});
quartz("processors/parse.ts", (source) => {
  source = replaceOnce(source, 'import { read } from "to-vfile"', `import { createHash } from "node:crypto"
import { readFile, realpath } from "node:fs/promises"
import { VFile } from "vfile"`);
  source = replaceOnce(source, "    const res: MarkdownContent[] = []", `    const inputRoot = await realpath(argv.directory)
    const res: MarkdownContent[] = []`);
  source = replaceOnce(source, "        const file = await read(fp)", `        const input = await realpath(fp)
        const relative = path.relative(inputRoot, input)
        if (path.extname(input) !== ".md" || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
          throw new Error("Markdown input must stay inside the build directory")
        }
        const bytes = await readFile(input)
        const file = new VFile({ path: fp, value: bytes })
        file.data.blogsiteSourceRevision = createHash("sha256").update(bytes).digest("hex")`);
  return source + `
declare module "vfile" {
  interface DataMap {
    blogsiteSourceRevision?: string
  }
}
`;
});
for (const name of ["ContentMeta", "CustomContentMeta"]) {
  quartz(`components/${name}.tsx`, (source) => replaceOnce(
    source,
    "    const text = fileData.text",
    "    if (fileData.frontmatter?.navigation === true) return null\n    const text = fileData.text",
  ));
}
quartz("components/scripts/stellarAdmin.inline.ts", (source) => replaceOnce(
  replaceOnce(source, "控制构建排除与隐藏展示，保存后手动重载生效。", "按公开内容导出的规则重建站点。发布可见性由导出契约控制。"),
  "const entries=grouped.get(name);if(!entries?.length)continue",
  "const entries=grouped.get(name)??[];if(!entries.length&&name!=='内容发布')continue",
));
quartz("components/scripts/contentPublishing.ts", (source) => replaceOnce(
  replaceOnce(source, "应用配置", "重建站点"),
  "先保存规则，再重载站点。重载会重新生成页面与公开索引，期间请稍候。",
  "按当前导出规则重新生成页面与公开索引，期间请稍候。",
).replaceAll("重载", "重建"));
quartz("plugins/emitters/siteMap.tsx", (source, url) => source.replaceAll("https://${", `${url.protocol}//\${`));
quartz("plugins/transformers/links.ts", (source, url) => {
  source = replaceOnce(source, 'const siteBase = ctx.cfg.configuration.baseUrl || "goblincwl.site"', `const siteBase = ${JSON.stringify(url.origin)}`);
  source = replaceOnce(source, "contentLinkKind(dest, ctx.cfg.configuration.baseUrl)", "contentLinkKind(dest, siteBase)");
  source = replaceOnce(source, 'import { Root,Element } from "hast"\n', `import { Root,Element } from "hast"

// The browser may visit a page with or without a trailing slash. Resolve Quartz's
// file-relative output against the build slug before exposing it as a web URL.
function resolveBodyURL(target: string, slug: FullSlug, base: URL, options: TransformOptions): URL {
  const authored = new URL(target, base)
  const [pathname] = target.split(/[?#]/, 1)
  const markdown = /\\.md$/i.test(pathname)
  if (authored.origin !== base.origin || (target.startsWith("/") && !markdown)) return authored
  const resolved = new URL(transformLink(slug, pathname + (markdown ? authored.hash : ""), options), base)
  resolved.search = authored.search
  if (!markdown) resolved.hash = authored.hash
  return resolved
}
`);
  source = replaceOnce(source, "            const curSlug = simplifySlug(file.data.slug!)", `            const siteOrigin = new URL(${JSON.stringify(url.origin)})
            const pageURL = new URL(file.data.slug!, siteOrigin)`);
  source = replaceOnce(source, `                const siteBase = ${JSON.stringify(url.origin)}
                const siteOrigin = new URL(siteBase.includes("://") ? siteBase : \`https://\${siteBase}\`)
                const navigationLink = isNavigationLink(dest, new URL(file.data.slug!, siteOrigin.origin + "/").href)`,
  `                const navigationLink = isNavigationLink(dest, pageURL.href)`);
  source = replaceOnce(source, "contentLinkKind(dest, siteBase)", "contentLinkKind(dest, siteOrigin.origin)");
  source = replaceOnce(source, '                  isAbsoluteUrl(dest, { httpOnly: false }) || dest.startsWith("//") || dest.startsWith("#")', '                  isAbsoluteUrl(dest, { httpOnly: false }) || /^(?:\\/\\/|[?#])/.test(dest)');
  source = replaceOnce(source, `                  dest = node.properties.href = transformLink(
                    file.data.slug!,
                    dest,
                    transformOptions,
                  )

                  // url.resolve is considered legacy
                  // WHATWG equivalent https://nodejs.dev/en/api/v18/url/#urlresolvefrom-to
                  const url = new URL(dest, "https://base.com/" + stripSlashes(curSlug, true))
                  const canonicalDest = url.pathname`, `                  const url = resolveBodyURL(dest, file.data.slug!, pageURL, transformOptions)
                  if (url.origin !== siteOrigin.origin) return
                  node.properties.href = url.pathname + url.search + url.hash
                  const canonicalDest = url.pathname`);
  return replaceOnce(source, `                if (!isAbsoluteUrl(node.properties.src, { httpOnly: false })) {
                  let dest = node.properties.src as RelativeURL
                  dest = node.properties.src = transformLink(
                    file.data.slug!,
                    dest,
                    transformOptions,
                  )
                  node.properties.src = dest
                }`, `                const src = node.properties.src
                if (!isAbsoluteUrl(src, { httpOnly: false }) && !/^(?:\\/\\/|[?#])/.test(src)) {
                  const url = resolveBodyURL(src, file.data.slug!, pageURL, transformOptions)
                  if (url.origin === siteOrigin.origin) node.properties.src = url.pathname + url.search + url.hash
                }`);
});
quartz("components/pages/FolderContent.tsx", (source) => replaceOnce(source,
  "    const { tree, fileData, cfg } = props",
  `    const { tree, fileData, cfg } = props
    if (fileData.frontmatter?.navigation === true) {
      const classes = (fileData.frontmatter.cssclasses ?? []).join(" ")
      return <div class="popover-hint directory-page"><article class={classes}>{htmlToJsx(fileData.filePath!, tree)}</article></div>
    }`,
));
quartz("plugins/transformers/gfm.ts", (source) => {
  source = replaceOnce(source, 'import rehypeAutolinkHeadings from "rehype-autolink-headings"', `import rehypeAutolinkHeadings from "rehype-autolink-headings"
import { toString } from "hast-util-to-string"
import type { Root } from "hast"
import type { VFile } from "vfile"
import { visit } from "unist-util-visit"

function preserveLeadTitleAnchor() {
  const normalize = (text: string) => text.normalize("NFC").replace(/\\s+/g, " ").trim()
  return (tree: Root, file: VFile) => {
    const title = file.data.frontmatter?.title
    const lead = tree.children.find((node) => node.type !== "comment" && (node.type !== "text" || node.value.trim()))
    if (!title || lead?.type !== "element" || lead.tagName !== "h1" || normalize(toString(lead)) !== normalize(title)) return
    const id = lead.properties.id
    if (typeof id !== "string" || !id) return
    let containsLinkOrMedia = false
    visit(lead, "element", (node) => {
      if (node.tagName === "a" || node.tagName === "img") containsLinkOrMedia = true
    })
    if (containsLinkOrMedia) return

    // rehype-slug has already assigned IDs. Keep the original target and let
    // later headings retain their original IDs, even when they share this text.
    lead.tagName = "div"
    lead.properties = { ...lead.properties, ariaHidden: "true" }
    lead.children = []

    const entries = file.data.toc?.filter((entry) => entry.slug !== id)
    if (entries?.length) {
      const depth = Math.min(...entries.map((entry) => entry.depth))
      file.data.toc = entries.map((entry) => ({ ...entry, depth: entry.depth - depth }))
    } else {
      delete file.data.toc
    }
  }
}
`);
  return replaceOnce(source, "          rehypeSlug,", "          rehypeSlug,\n          preserveLeadTitleAnchor,");
});
quartz("plugins/transformers/frontmatter.ts", (source) => source.replace(
  '            const tags = coerceToArray(coalesceAliases(data, ["tags", "tag"]))',
  `            const tags = coerceToArray(coalesceAliases(data, ["tags", "tag"])) ?? []
            if (typeof data.topic === "string" && data.topic.trim()) tags.push(\`主题/\${data.topic}\`)
            if (typeof data.series === "string" && data.series.trim()) tags.push(\`系列/\${data.series}\`)`,
));
quartz("util/linkPolicy.ts", (source, url) => source.replaceAll('"https://goblincwl.site/"', `(typeof location === "undefined" ? ${JSON.stringify(url.origin)} : location.origin)`));
quartz("components/pages/Friends.tsx", (source, url) => avatars(source)
  .replace("`https://${cfg.baseUrl || 'goblincwl.site'}`", JSON.stringify(url.origin))
  .replace("{cfg.baseUrl || 'goblincwl.site'}", "{cfg.baseUrl}"));

// Rebrand the browser-side source while preserving the existing integrations.
for (const file of ["identicon", "repoList", "repoSidebar"]) {
  quartz(`components/scripts/${file}.ts`, (source) => author(avatars(source)));
}
quartz("components/AgentChat.tsx", (source) => avatars(brand(source))
  .replace(/你好，旅人。我是星芽[^<]+/, "你好，可以在这里提问或查找站内公开记录。")
  .replaceAll("星芽", "实验室助手"));
quartz("components/scripts/qqContact.ts", (source) => source
  .replace('  image.src = link.dataset.qqQrCode ?? "/static/qq-add.svg"', '  if (link.dataset.qqQrCode) image.src = link.dataset.qqQrCode\n  else image.hidden = true'));
quartz("components/scripts/homeDashboard.inline.ts", (source) => source
  .replace('  const badge = document.querySelector<HTMLElement>("[data-home-qq-status]")', '  const badge = document.querySelector<HTMLElement>("[data-home-qq-status]")\n  const contact = badge?.closest<HTMLAnchorElement>("[data-home-qq-contact]")')
  .replace('    if (document.hidden) return\n    try {\n      const response = await fetch("/api/qq-status"', '    if (document.hidden || !contact?.dataset.qq || contact.closest("[hidden]")) return\n    try {\n      const response = await fetch("/api/qq-status"')
  .replace('${result.label} · 2395025802', '${result.label} · ${contact.dataset.qq}')
  .replace('"QQ 状态未知 · 2395025802"', '`QQ 状态未知 · ${contact.dataset.qq}`'),
  (source) => replaceOnce(
    replaceOnce(source, '{readContentCatalog}', '{readContentCatalog,includeInReadingNavigation}'),
    'const pages=Object.values(catalog.pages)', 'const pages=Object.values(catalog.pages).filter(includeInReadingNavigation)',
  ),
  (source) => replaceOnce(
    replaceOnce(source, 'import { setupAttendanceCalendar } from "./attendance"\n', ''),
    '  setupAttendanceCalendar()\n', '',
  ));
quartz("components/scripts/graph.inline.ts", brand, (source) => {
  source = replaceOnce(source, '{peekContentCatalog, readContentCatalog}', '{includeInReadingNavigation, peekContentCatalog, readContentCatalog}');
  return replaceOnce(source,
    '  const data: Map<SimpleSlug, ContentDetails> = new Map(\n    Object.entries<ContentDetails>(catalog.pages).map',
    `  const integration = fullSlug.startsWith("Share/") ? "share" : fullSlug.startsWith("Video/") ? "video" : undefined
  const visiblePages = Object.entries(catalog.pages).filter(([, page]) => includeInReadingNavigation(page) || page.type === integration)
  const data: Map<SimpleSlug, ContentDetails> = new Map(
    visiblePages.map`);
});
for (const file of ["repoHeading.ts", "video.inline.ts", "externalLinks.inline.ts", "stellarLogin.ts", "openlist.inline.ts"]) {
  quartz(`components/scripts/${file}`, brand);
}
quartz("components/styles/homeDashboard.scss", (source) => source + `\n.home-profile-description { font-size: .875rem; margin: .4rem 0 .8rem; }\n.home-profile-contacts[hidden], .home-profile-email[hidden] { display: none; }\n`,
  (source) => replaceOnce(source,
    '  .home-observatory {\n    display: grid;\n    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);',
    '  .home-observatory {\n    display: grid;\n    grid-template-columns: minmax(0, 1fr);'));
quartz("styles/base.scss", (source) => source.replace(/@font-face\s*\{[^}]*drive\.goblincwl\.site[^}]*\}\s*/g, ""));
quartz("i18n/locales/zh-CN.ts", (source) => brand(source).replace("迷失星海", "页面未找到"));
for (const file of ["components/pages/StellarObservatory.tsx", "components/scripts/stellarObservatory.inline.ts"]) {
  quartz(file, (source) => brand(source).replaceAll("Cwl-Server", "Soce1lo-Server"));
}
quartz("components/scripts/openlistShared.ts", (source) => replaceOnce(source, `export let DRIVE_ORIGIN = "https://drive.goblincwl.site"
export let MEDIA_ORIGIN = "https://media.goblincwl.site"
const applyOrigins=()=>{const values=siteSettings();DRIVE_ORIGIN=String(values['api.openlist.publicUrl']||'https://drive.goblincwl.site').replace(/\\/+$/,'');MEDIA_ORIGIN=String(values['api.jellyfin.publicUrl']||'https://media.goblincwl.site').replace(/\\/+$/,'')}`, `const browserOrigin = typeof location === "undefined" ? "" : location.origin
export let DRIVE_ORIGIN = browserOrigin
export let MEDIA_ORIGIN = browserOrigin
const externalURL = (key: string) => String(siteSettings()[key] ?? "").trim().replace(/\\/+$/, "")
const provider = (route: string) => route.startsWith("public/quartz/jellyfin/") ? "api.jellyfin.publicUrl" : "api.openlist.publicUrl"
export const driveConfigured = (route = "") => Boolean(externalURL(provider(route)))
const applyOrigins = () => {
  DRIVE_ORIGIN = externalURL("api.openlist.publicUrl") || browserOrigin
  MEDIA_ORIGIN = externalURL("api.jellyfin.publicUrl") || browserOrigin
}`).replace(
  'export const driveApiUrl = (route: string) => `${route.startsWith("public/quartz/jellyfin/") ? MEDIA_ORIGIN : DRIVE_ORIGIN}/api/${route}`',
  `export const driveApiUrl = (route: string) => {
  const service = externalURL(provider(route))
  if (!service) throw new Error("文件服务暂未配置")
  return \`\${service}/api/\${route}\`
}`,
));
quartz("components/scripts/driveClient.ts", (source) => replaceOnce(
  replaceOnce(source, 'import { driveApiUrl } from "./openlistShared"', 'import { driveApiUrl, driveConfigured } from "./openlistShared"'),
  "  await readSiteSettings()\n  const token",
  '  await readSiteSettings()\n  if (!driveConfigured(route)) throw new DriveError("暂无可浏览的文件", 404)\n  const token',
));
quartz("components/scripts/driveEntries.ts", (source) => replaceOnce(source,
  '      await readSiteSettings()\n      const response = await fetch(driveApiUrl("public/quartz/entries"), {',
  '      await readSiteSettings()\n      if (!driveConfigured()) return []\n      const response = await fetch(driveApiUrl("public/quartz/entries"), {',
).replace(/(import \{[^\n]*\bdriveApiUrl)([^\n]+from ["']\.\/openlistShared["'])/, "$1, driveConfigured$2"));
quartz("components/scripts/driveMetadata.ts", (source) => replaceOnce(source,
  'import {applyContentLinkPolicy} from "../../util/linkPolicy"',
  'import {applyContentLinkPolicy} from "../../util/linkPolicy"\nimport { DRIVE_ORIGIN } from "./openlistShared"',
).replace('"https://drive.goblincwl.site/"', 'DRIVE_ORIGIN'));
quartz("components/scripts/driveStorageManager.ts", (source) => replaceOnce(source,
  'import { showPasswordToast } from "./passwordFeedback"',
  'import { showPasswordToast } from "./passwordFeedback"\nimport { DRIVE_ORIGIN } from "./openlistShared"',
).replace('"https://drive.goblincwl.site/@manage/messenger"', 'new URL("/@manage/messenger", DRIVE_ORIGIN).href'));
quartz("components/scripts/drivePreviewSandbox.ts", (source) => source.replaceAll(/"https:\/\/drive\.goblincwl\.site\/static\/([^"]+)"/g, '`${config.staticBase}$1`'));
quartz("components/scripts/preview/videoRenderer.ts", (source) => replaceOnce(source,
  `            availableFonts: embeddedFont
              ? {}
              : {
                  "times new roman":
                    "https://media.goblincwl.site/static/fonts/TimesNewRoman.ttf?v=preview-1",
                },`,
  "            availableFonts: {},",
));

// Go defaults are applied by runtime-config/customize-server.py during the image build.
edit("artalk/templates/reply.html", (source, url) => brand(source)
  .replaceAll(/https:\/\/goblincwl\.site\/static\/mail\/[^" ]+/g, url.origin + avatar));

const png = readFileSync(new URL("./site-mark.png", import.meta.url));
// ICO directory entry wrapping the same 64 × 64 PNG for Quartz's favicon emitter.
const icoHeader = Buffer.from([0, 0, 1, 0, 1, 0, 64, 64, 0, 0, 1, 0, 32, 0, 0, 0, 0, 0, 22, 0, 0, 0]);
icoHeader.writeUInt32LE(png.length, 14);
const staticPath = "quartz/quartz/static/";
for (const file of ["rss-default.png", "Profile.png", "Profile_compressed.png"]) {
  original(staticPath + file);
  outputs.set(staticPath + file, png);
}
original(staticPath + "og-image.png");
outputs.set(staticPath + "og-image.png", readFileSync(new URL("./site-og.png", import.meta.url)));
original(staticPath + "icon.ico");
outputs.set(staticPath + "icon.ico", Buffer.concat([icoHeader, png]));
outputs.set(staticPath + "site-mark.png", png);
for (const file of git("ls-files", `${staticPath}mail/*`).toString().split("\n").filter((file) => file.endsWith(".png"))) {
  original(file);
  outputs.set(file, png);
}
for (const file of ["avatars/goblincwl-profile-transparent-v1.webp", "Starbud_compressed.png", "Starbud_transparent.webp", "micro-light.png", "qq-add.svg"]) {
  original(staticPath + file);
  outputs.set(staticPath + file, null);
}
quartz("util/friends.mjs", avatars);

const equivalent = (first, second) => first === second || first !== null && second != null && first.equals(second);
for (const [file, output] of outputs) {
  const current = readFile(file);
  if (![originals.get(file) ?? null, ...(previousOutputs.get(file) ?? []), output].some((expected) => equivalent(current, expected))) {
    throw new Error(`Local modifications conflict with customization: ${file}`);
  }
}
for (const [file, output] of outputs) {
  const destination = resolve(root, file);
  if (equivalent(readFile(file), output)) continue;
  if (output === null) rmSync(destination, { force: true });
  else {
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, output);
  }
}
writeFileSync(resolve(root, stateFile), `${origin.origin}\n`);
console.log(`Customized ${siteName} for ${origin.origin}`);
