import { constants } from "node:fs";
import { copyFile, lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import matter from "gray-matter";
import type { SiteEntry } from "../src/lib/content";
import { isFileUrl, isLocalAbsolutePathLeak, isPrivateVaultPathLeak } from "./check-publish-content";
import { buildMicrolightNavigation } from "./microlight-navigation";
import { splitFencedCodeSegments } from "./utils/markdown";
import { isPathInside, toPosixPath, walkFiles } from "./utils/path";

const collections = ["blog", "notes", "projects"] as const;
const repoRoot = fileURLToPath(new URL("../", import.meta.url));
const siteOrigin = "https://soce1lo.github.io";
const siteBase = "/BlogSite";
const routeSegment = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const assetSegment = /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u;

interface Entry {
  route: string;
  filename: string;
  markdown: string;
  visibility: "public" | "unlisted";
  frontmatter: Record<string, unknown>;
}

function dateField(value: unknown, label: string): string {
  const date = value instanceof Date ? value : new Date(typeof value === "string" ? value : NaN);
  if (!Number.isFinite(date.valueOf())) throw new Error(`${label} 不是有效日期`);
  const iso = date.toISOString();
  return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso;
}

function quartzFrontmatter(data: Record<string, unknown>, filename: string) {
  const published = dateField(data.pubDate, `${filename} 的 pubDate`);
  const frontmatter: Record<string, unknown> = {
    publish: true,
    title: data.title,
    description: data.description,
    created: published,
    published,
    modified: data.updatedDate === undefined
      ? published
      : dateField(data.updatedDate, `${filename} 的 updatedDate`),
  };
  if (data.visibility === "public") frontmatter.comment = true;
  for (const key of ["title", "description", "category"] as const) {
    if (typeof data[key] !== "string" || !data[key].trim()) {
      throw new Error(`${filename} 缺少有效的 ${key}`);
    }
  }
  frontmatter.category = data.category;
  for (const key of ["topic", "series", "outputKind"] as const) {
    if (typeof data[key] === "string") frontmatter[key] = data[key];
  }
  if (typeof data.seriesOrder === "number") frontmatter.seriesOrder = data.seriesOrder;
  if (Array.isArray(data.tags)) {
    frontmatter.tags = data.tags.filter((tag): tag is string => typeof tag === "string");
  }
  return frontmatter;
}

async function readEntries(root: string) {
  const entries = new Map<string, Entry>();
  const publicEntries: SiteEntry[] = [];
  let drafts = 0;
  for (const collection of collections) {
    const directory = path.join(root, "src", "content", collection);
    if (await realpath(directory) !== directory) {
      throw new Error(`内容目录不可使用符号链接: ${collection}`);
    }
    for (const file of await walkFiles(directory, { extensions: [".md", ".mdx"] })) {
      const original = toPosixPath(path.relative(directory, file));
      const { data, content } = matter(await readFile(file, "utf8"), {});
      if (data.draft === true || data.sourcePublishStatus === "draft" || data.publish_status === "private") {
        drafts++;
        continue;
      }

      const route = `${collection}/${original.replace(/\.mdx?$/iu, "")}`;
      const filename = `${route}.md`;
      if (data.draft !== undefined && data.draft !== false) throw new Error(`${filename} 的 draft 必须为布尔值`);
      if (data.managedBy === "vault-sync" && data.sourcePublishStatus !== "published") {
        throw new Error(`${filename} 缺少已发布来源状态`);
      }
      if (data.visibility !== "public" && data.visibility !== "unlisted") {
        throw new Error(`${filename} 缺少有效的 visibility`);
      }
      if (
        !original.endsWith(".md") || route.endsWith("/index") ||
        !route.split("/").every((part) => routeSegment.test(part))
      ) {
        throw new Error(`Quartz 无法保留此 Markdown 路由: ${collection}/${original}`);
      }
      const frontmatter = quartzFrontmatter(data, filename);
      entries.set(route, {
        route,
        filename,
        markdown: content,
        visibility: data.visibility,
        frontmatter,
      });
      if (data.visibility === "public") {
        publicEntries.push({
          collection,
          id: route.slice(collection.length + 1),
          data: {
            ...data,
            pubDate: new Date(frontmatter.published as string),
            draft: false,
            visibility: "public",
            tags: frontmatter.tags ?? [],
          },
        } as SiteEntry);
      }
    }
  }
  return { entries, drafts, publicEntries };
}

function rewriteLinks(entry: Entry, entries: ReadonlyMap<string, Entry>, assets: Set<string>) {
  const sourceUrl = new URL(`${siteBase}/${entry.route}/`, siteOrigin);
  let links = 0;

  function rewrite(destination: string, image: boolean): string {
    if (destination.startsWith("#")) return destination;
    const url = new URL(destination, sourceUrl);
    const withinBase = url.pathname.startsWith(`${siteBase}/`);
    const external = /^(?:[a-z][a-z\d+.-]*:|\/\/)/iu.test(destination);
    if (url.origin !== sourceUrl.origin || (external && !withinBase)) return destination;
    const pathname = decodeURIComponent(withinBase ? url.pathname.slice(siteBase.length) : url.pathname);
    const target = pathname.replace(/^\/|\/$/gu, "");
    if (url.search) throw new Error(`${entry.filename} 的本地链接包含 Quartz 不支持的查询参数`);
    if (!image && entries.has(target)) {
      links++;
      return `/${target}${url.hash}`;
    }
    if (
      /\.[a-z\d]+$/iu.test(target) && !/\.html?$|\.mdx?$/iu.test(target) &&
      target.split("/").every((part) => assetSegment.test(part))
    ) {
      assets.add(target);
      return `${url.pathname.slice(withinBase ? siteBase.length : 0)}${url.hash}`;
    }
    throw new Error(`${entry.filename} 中的本地引用没有可导出的目标: ${destination}`);
  }

  // The reviewed copies use inline Markdown links and images. Preserve code spans and fences.
  const pattern = /(?<![\\`])(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|(?<!\\)(!?\[[^\]\r\n]*\]\([ \t]*)(?:<([^<>\r\n]+)>|([^()\s<>]+))(?=(?:[ \t]+(?:"[^"\r\n]*"|'[^'\r\n]*'|\([^()\r\n]*\)))?[ \t]*\))/gu;
  const markdown = splitFencedCodeSegments(entry.markdown).map((segment) =>
    segment.fencedCode ? segment.content : segment.content.replace(
      pattern,
      (match, code: string | undefined, start: string, angle: string | undefined, bare: string) => {
        if (code) return match;
        const target = rewrite(angle ?? bare, start.startsWith("!"));
        return angle === undefined ? `${start}${target}` : `${start}<${target}>`;
      },
    ),
  ).join("");
  return { markdown, links };
}

export async function exportMicrolight(outputPath: string, sourceRoot = repoRoot, withNavigation = false) {
  const root = await realpath(sourceRoot);
  const requested = path.resolve(outputPath);
  const output = path.join(await realpath(path.dirname(requested)), path.basename(requested));
  if (isPathInside(root, output)) {
    throw new Error("导出目录必须位于 BlogSite 仓库外");
  }
  const { entries, drafts, publicEntries } = await readEntries(root);
  const unlisted = [...entries.values()]
    .filter((entry) => entry.visibility === "unlisted")
    .map((entry) => entry.filename)
    .sort();
  const aboutPath = path.join(root, "src", "pages", "about.astro");
  if (withNavigation && await realpath(aboutPath) !== aboutPath) {
    throw new Error("关于页不可使用符号链接");
  }
  const navigation = withNavigation
    ? buildMicrolightNavigation(await readFile(aboutPath, "utf8"), publicEntries)
    : new Map<string, string>();
  // Quartz's discovery emitters use the same path filter for link-only notes and navigation pages.
  const omitFromDiscovery = [...unlisted, ...navigation.keys()];
  const unlistedPatterns = omitFromDiscovery.join("\n");
  if (omitFromDiscovery.length > 100 || unlistedPatterns.length > 16_000 || omitFromDiscovery.some((rule) => rule.length > 500)) {
    throw new Error("未列出的页面规则超出 Quartz 内容规则限制");
  }

  const assets = new Set<string>();
  let links = 0;
  const files = new Map<string, string>();
  for (const entry of entries.values()) {
    const rewritten = rewriteLinks(entry, entries, assets);
    const text = matter.stringify(rewritten.markdown, entry.frontmatter);
    if (isFileUrl(text) || isLocalAbsolutePathLeak(text) || isPrivateVaultPathLeak(text)) {
      throw new Error(`${entry.filename} 包含本机路径或私有来源路径`);
    }
    links += rewritten.links;
    files.set(entry.filename, text);
  }
  for (const [name, markdown] of navigation) files.set(name, markdown);
  const publicPath = path.join(root, "public");
  for (const asset of assets) {
    const source = path.join(publicPath, asset);
    const resolved = await realpath(source).catch(() => undefined);
    if (resolved !== source || !(await lstat(source)).isFile()) {
      throw new Error(`公开资源不存在、是符号链接或超出 public 目录: ${asset}`);
    }
  }

  // The exclusive mkdir refuses to overwrite an existing export or source directory.
  await mkdir(output);
  const contentPath = path.join(output, "content");
  await mkdir(contentPath);
  for (const [name, text] of files) {
    const destination = path.join(contentPath, name);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, text, { flag: "wx" });
  }
  for (const name of assets) {
    const destination = path.join(contentPath, name);
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(path.join(publicPath, name), destination, constants.COPYFILE_EXCL);
  }
  const policy = {
    ignorePatterns: "",
    unlistedPatterns,
    directoryHiddenPatterns: "",
  };
  await writeFile(path.join(output, "content-policy.json"), `${JSON.stringify(policy, null, 2)}\n`, { flag: "wx" });
  return {
    public: publicEntries.length,
    unlisted: unlisted.length,
    drafts,
    assets: assets.size,
    links,
    ...(withNavigation ? { navigation: navigation.size } : {}),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const [option, output, navigation, extra] = process.argv.slice(2);
    if (option !== "--output" || !output || (navigation && navigation !== "--with-navigation") || extra) {
      throw new Error("用法: pnpm exec tsx scripts/export-microlight.ts --output <仓库外的全新目录> [--with-navigation]");
    }
    const result = await exportMicrolight(output, repoRoot, navigation === "--with-navigation");
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
