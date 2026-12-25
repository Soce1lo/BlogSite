import { siteProfile } from "../../src/data/site-profile";
import { tagId } from "../../src/lib/tags";
import type { SiteEntry } from "../../src/lib/content";
import { resolveThreads } from "../../src/lib/output";
import { resolveRelatedReading } from "../../src/lib/related";
import { resolveSeriesNavigation } from "../../src/lib/series";
import { collections, key, listed, navigable, validateBundle } from "../snapshot";
import { ensure, sitePath, type Bundle, type Page } from "../protocol";

export const slug = (route: string) => route.slice(1) + "index";
export const byDate = (a: Page, b: Page) => b.firstPublished.localeCompare(a.firstPublished);
export const modified = (p: Page) => p.updatedAt ?? p.firstPublished;
export const byName = (a: string, b: string) => a.localeCompare(b, "zh-CN", { numeric: true });

export interface Article {
  title: string;
  href: string;
  links: string[];
  tags: string[];
  description: string;
  content: string;
  directory: string[];
  topic: string;
  series: string;
  date: string;
}

export function catalog(bundle: Bundle) {
  const { pages, directories, target } = bundle.snapshot;
  const { referencesByPage, byRoute } = validateBundle(bundle);
  const href = (route: string) => sitePath(target, route);
  const visible = pages.filter(listed).sort(byDate);
  const tree = visible.filter(navigable);
  const current = new Map(pages.map((p) => [p.permalink, p]));
  const address = new Map(directories.map((d) => [key(d.path), d.permalink]));
  const dir = (segments: string[]) => address.get(key(segments)) ?? "/";
  const children = (segments: string[]) =>
    directories
      .filter((d) => d.path.length === segments.length + 1 && key(d.path.slice(0, -1)) === key(segments))
      .sort((a, b) => byName(a.path.at(-1)!, b.path.at(-1)!));
  const leaves = (segments: string[]) =>
    tree.filter((p) => key(p.directory) === key(segments)).sort((a, b) => byName(a.title, b.title));
  const links = (page: Page) => [
    ...new Set(
      referencesByPage
        .get(page.permalink)!
        .links.map((route) => byRoute.get(route)!)
        .filter(listed)
        .map((p) => p.permalink),
    ),
  ];

  // Adapt only the public fields used by the site's existing reading rules.
  const entries = visible.map((p) => {
    const collection = p.collection ?? "notes";
    const prefix = "/" + collection + "/";
    return {
      id: p.originalPermalink.startsWith(prefix)
        ? p.originalPermalink.slice(prefix.length, -1)
        : p.originalPermalink,
      collection,
      data: { ...p, pubDate: new Date(p.firstPublished), draft: false, tags: p.tags ?? [] },
    } as unknown as SiteEntry;
  });
  const pageFor = (entry: SiteEntry) => visible[entries.indexOf(entry)];
  const selected = (ref: { id: string; collection: string }) => {
    const item = byRoute.get(`/${ref.collection}/${ref.id}/`);
    return item && listed(item) ? [item] : [];
  };
  const threads = resolveThreads(entries, siteProfile.threads).map((t) => ({
    ...t,
    entries: t.entries.map(pageFor),
    readingOrder: t.readingOrder.map(({ label, entry }) => ({ label, page: pageFor(entry) })),
  }));
  const featured = siteProfile.featured.flatMap(selected);
  const labels = new Map<string, string>();
  for (const label of visible.flatMap((p) => p.tags ?? [])) {
    if (!labels.has(tagId(label))) labels.set(tagId(label), label.trim());
  }
  const tags = [...labels.values()].sort(byName);

  const routes = new Map<string, string>([
    ["/", "Soce1lo 个人实验室"],
    ["/about/", "关于 Soce1lo"],
    ["/tags/", "流光"],
    ["/reading/", "视界"],
    ["/explore/", "专题与档案"],
    ...Object.entries(collections).map(([name, label]): [string, string] => [`/${name}/`, label]),
  ]);
  for (const thread of threads) routes.set(`/explore/${thread.id}/`, thread.label);
  for (const directory of directories) routes.set(directory.permalink, directory.path.at(-1)!);
  for (const page of pages) {
    ensure(!routes.has(page.permalink), "ROUTE_CONFLICT");
    routes.set(page.permalink, page.title);
  }

  function reading(page: Page) {
    const entry = entries[visible.indexOf(page)];
    const series = resolveSeriesNavigation(entry, entries);
    return {
      related: resolveRelatedReading(entry, entries).map(({ entry }) => pageFor(entry)),
      backlinks: visible.filter((p) => p !== page && links(p).includes(page.permalink)),
      previous: series?.previous && pageFor(series.previous),
      next: series?.next && pageFor(series.next),
    };
  }

  // Quartz renders the searchable text. Publish only the discovery projection, never its filePath.
  function index(raw: Record<string, { content?: string }>) {
    ensure(Object.keys(raw).length === visible.length, "BUILD_FAILED");
    return Object.fromEntries(
      visible.map((p) => {
        const id = slug(p.permalink);
        ensure(Object.hasOwn(raw, id), "BUILD_FAILED");
        const content = raw[id].content ?? "";
        const article: Article = {
          title: p.title,
          href: href(p.permalink),
          links: links(p).map(href),
          tags: (p.tags ?? []).map((t) => labels.get(tagId(t))!),
          description: p.description ?? content.slice(0, 114),
          content,
          directory: navigable(p) ? p.directory : [],
          topic: p.topic ?? "",
          series: p.series ?? "",
          date: p.firstPublished,
        };
        return [id, article];
      }),
    );
  }
  return {
    target,
    href,
    routes,
    current,
    byRoute,
    visible,
    directories,
    children,
    leaves,
    dir,
    links,
    tags,
    featured,
    threads,
    reading,
    index,
  };
}

export type Catalog = ReturnType<typeof catalog>;
