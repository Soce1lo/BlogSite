import matter from "gray-matter";
import { siteProfile } from "../src/data/site-profile";
import { aboutRoute, type AboutContent } from "../src/lib/about";
import type { SiteEntry } from "../src/lib/content";
import { buildExploreItems, filterExploreItems, readExploreFilters } from "../src/lib/explore";
import { resolveThreads } from "../src/lib/output";

function navigationPage(title: string, description: string, body: string): string {
  return matter.stringify(body, { title, description, publish: true, navigation: true });
}

function aboutText(value: string): string {
  // Encode ASCII punctuation and line breaks so copy stays literal in every Markdown context.
  return value.replace(/[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e\r\n]/gu,
    (character) => `&#${character.charCodeAt(0)};`);
}

function aboutPage(source: string): string {
  const about: AboutContent = JSON.parse(source);
  const { title, description, intro, lead, paragraphs, trace, writing, boundaries, start } = about;
  if (typeof title !== "string" || !title || typeof description !== "string" || !description) {
    throw new Error("关于页缺少标题或描述");
  }
  const body = [
    aboutText(intro),
    aboutText(lead),
    ...paragraphs.map(aboutText),
    `## ${aboutText(trace.title)}`,
    trace.steps.map((step) =>
      `- ${aboutText(step.label)} **${aboutText(step.title)}**\n  ${aboutText(step.description)}`,
    ).join("\n"),
    `## ${aboutText(writing.title)}`,
    aboutText(writing.description),
    writing.steps.map((step, index) =>
      `${index + 1}. **${aboutText(step.title)}**${aboutText(step.description)}`,
    ).join("\n"),
    `## ${aboutText(boundaries.title)}`,
    ...[boundaries.public, boundaries.private].flatMap((section) => [
      aboutText(section.label),
      `### ${aboutText(section.title)}`,
      section.items.map((item) => `- ${aboutText(item)}`).join("\n"),
    ]),
    `## ${aboutText(start.title)}`,
    start.parts.map((part) =>
      typeof part === "string"
        ? aboutText(part)
        : `[${aboutText(part.label)}](${aboutRoute(part.link).microlight})`,
    ).join(""),
  ];
  return navigationPage(title, description, body.join("\n\n"));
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
