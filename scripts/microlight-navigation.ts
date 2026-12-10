import matter from "gray-matter";
import { siteProfile } from "../src/data/site-profile";
import type { SiteEntry } from "../src/lib/content";
import { buildExploreItems, filterExploreItems, readExploreFilters } from "../src/lib/explore";
import { resolveThreads } from "../src/lib/output";

function navigationPage(title: string, description: string, body: string): string {
  return matter.stringify(body, { title, description, publish: true, navigation: true });
}

function aboutPage(source: string): string {
  const title = source.match(/<BaseLayout\s+title="([^"]+)"/u)?.[1];
  const description = source.match(/<BaseLayout[^>]+\bdescription="([^"]+)"/u)?.[1];
  const intro = source.match(/<\/h1>\s*<p>([^<]+)<\/p>/u)?.[1];
  const article = source.match(/<article\b[^>]*>([\s\S]+)<\/article>/u)?.[1];
  if (!title || !description || !intro || !article) {
    throw new Error("关于页布局已变化，请核对公开正文的提取范围");
  }

  const links: Record<string, string> = {
    "blog/": "/blog/",
    "notes/": "/notes/",
    "projects/": "/projects/",
    "rss.xml": "/index.xml",
  };
  const body = article.trim().replace(/^ {4}/gmu, "").replace(
    /href=\{withBase\("([^"]+)"\)\}/gu,
    (_, target: string) => {
      if (!Object.hasOwn(links, target)) throw new Error(`关于页新增链接需核对: ${target}`);
      return `href="${links[target]}"`;
    },
  );
  if (/[{}]/u.test(body)) throw new Error("关于页包含需要转换的 Astro 表达式");
  return navigationPage(title, description, `${intro}\n\n${body}\n`);
}

function text(value: string): string {
  return value.replace(/[\\[\]*_<>]/gu, "\\$&");
}

function link(title: string, route: string): string {
  return `[${text(title)}](/${route})`;
}

function entryLink(entry: SiteEntry): string {
  return link(entry.data.title, `${entry.collection}/${entry.id}`);
}

export function buildMicrolightNavigation(about: string, entries: readonly SiteEntry[]) {
  const threads = resolveThreads(entries, siteProfile.threads);
  const articles = filterExploreItems(
    buildExploreItems(entries),
    readExploreFilters(new URLSearchParams()),
  );
  const threadLinks = threads.map((thread) =>
    `- ${link(thread.label, `explore/${thread.id}`)} · ${thread.description}`,
  );
  const articleLinks = articles.map((article) =>
    `- ${link(article.title, article.path.replace(/\/$/u, ""))}`,
  );
  const pages = new Map<string, string>([
    ["about.md", aboutPage(about)],
    ["explore/index.md", navigationPage("探索档案", "搜索和筛选 Soce1lo 的思考、学习笔记与项目记录。", [
      "按主题查找思考、学习笔记和项目记录。",
      "## 主题",
      threadLinks.join("\n"),
      "## 公开档案",
      articleLinks.join("\n"),
    ].join("\n\n"))],
  ]);
  for (const thread of threads) {
    const body = [
      link("返回探索档案", "explore/"),
      thread.description,
      ...(thread.readingOrder.length ? [
        "## 初读顺序",
        thread.readingOrder.map(({ label, entry }, index) =>
          `${index + 1}. ${text(label)} · ${entryLink(entry)}`,
        ).join("\n"),
      ] : []),
      "## 全部文章",
      thread.entries.map((entry) => `- ${entryLink(entry)} · ${text(entry.data.description)}`).join("\n"),
    ];
    pages.set(`explore/${thread.id}.md`, navigationPage(thread.label, thread.description, body.join("\n\n")));
  }
  return pages;
}
