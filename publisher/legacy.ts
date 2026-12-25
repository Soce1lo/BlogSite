import { lstat, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import matter from "gray-matter";
import { hasDraftProvenanceMismatch } from "../src/lib/content";
import { rewriteMarkdownDestinations } from "../scripts/utils/markdown-destinations";
import { isDailySourcePath } from "../scripts/utils/path";
import { media, publicText } from "./content";
import { decode, file, limit, outsideLibrary } from "./files";
import {
  digest,
  ensure,
  root,
  sha256,
  snapshotVersion,
  type Asset,
  type Bundle,
  type Page,
  type Target,
} from "./protocol";
import { collections, directoriesFor, materialize, validateBundle } from "./snapshot";

const target: Target = {
  repository: "Soce1lo/BlogSite",
  branch: "gh-pages",
  baseUrl: "https://soce1lo.github.io/BlogSite/",
};

function day(raw: unknown) {
  const date = new Date(String(raw));
  ensure(Number.isFinite(+date), "INVALID_REQUEST");
  return date.toISOString().slice(0, 10);
}

// Apply the original eligibility gate before the one-way projection drops source and draft fields.
// The source name is metadata only. It must never be opened or included in an error message.
export function eligibleLegacyCopy(data: Record<string, unknown>): boolean {
  if (data.draft === true) return false;
  ensure(data.draft === undefined || data.draft === false, "INVALID_REQUEST");
  ensure(data.managedBy === undefined || data.managedBy === "vault-sync", "INVALID_REQUEST");
  ensure(
    !hasDraftProvenanceMismatch(data) &&
      (data.sourcePublishStatus === undefined || data.sourcePublishStatus === "published") &&
      (data.publish_status === undefined || data.publish_status === "published"),
    "UNSAFE_INPUT",
  );
  const source = data.sourceVaultPath;
  ensure(
    typeof source === "string" &&
      source.trim() &&
      !path.win32.isAbsolute(source) &&
      !source.includes("\\") &&
      !source.split("/").some((part) => !part || part === "." || part === "..") &&
      !isDailySourcePath(source),
    "UNSAFE_INPUT",
  );
  publicText(source);
  ensure(typeof data.description === "string" && typeof data.category === "string", "INVALID_REQUEST");
  return true;
}

// Only the three existing, flat site collections are inputs. There is no configurable source root.
export async function legacyBundle(): Promise<Bundle> {
  const pages: Page[] = [];
  const files = new Map<string, Buffer>();
  const repo = await realpath(root);
  for (const [collection, label] of Object.entries(collections)) {
    const dir = path.join(repo, "src/content", collection);
    ensure((await lstat(dir)).isDirectory() && (await realpath(dir)) === dir, "UNSAFE_INPUT");
    await outsideLibrary(dir);
    for (const name of (await readdir(dir)).sort()) {
      if (name.startsWith(".")) continue;
      ensure(/^[a-z0-9-]+\.md$/u.test(name), "INVALID_REQUEST");
      const source = decode(await file(dir, name));
      ensure(/^---\r?\n/u.test(source), "INVALID_REQUEST");
      const { data, content } = matter(source);
      if (!eligibleLegacyCopy(data)) continue;
      const permalink = `/${collection}/${name.slice(0, -3)}/`;
      const images = new Map<string, Buffer>();
      const refs = new Set<string>();
      const markdown = rewriteMarkdownDestinations(content, (url) => {
        if (url.startsWith("#")) return url;
        const resolved = new URL(url, new URL(permalink.slice(1), target.baseUrl));
        if (resolved.origin !== new URL(target.baseUrl).origin) return url;
        const route = resolved.pathname.replace(/^\/BlogSite\//u, "/");
        if (route.startsWith("/images/")) refs.add(route);
        return route + resolved.search + resolved.hash;
      });
      const assets: Asset[] = [];
      for (const publicPath of refs) {
        ensure(/^\/images\/[a-zA-Z0-9_/-]+\.[a-z]+$/u.test(publicPath), "UNSAFE_INPUT");
        const image = await file(repo, "public" + publicPath, 5 * limit);
        const ext = path.extname(publicPath);
        const sha = sha256(image);
        images.set(publicPath, image);
        assets.push({
          publicPath,
          ref: "assets/" + sha + ext,
          bytes: image.length,
          sha256: sha,
          mediaType: media[ext.slice(1)],
        });
      }
      // Explicit projection. Never spread source frontmatter or the old synchronizer's manifest.
      pages.push({
        title: data.title,
        permalink,
        originalPermalink: permalink,
        aliases: [],
        visibility: data.visibility,
        showInDirectory: data.visibility === "public",
        directory: [label],
        firstPublished: day(data.pubDate),
        updatedAt: day(data.updatedDate ?? data.pubDate),
        collection: collection as Page["collection"],
        description: data.description,
        category: data.category,
        topic: data.topic,
        outputKind: data.outputKind,
        tags: data.tags ?? [],
        series: data.series,
        seriesOrder: data.seriesOrder,
        ...materialize(files, Buffer.from(markdown), assets, images),
      });
    }
  }
  ensure(pages.length > 0, "BASE_MISSING");
  const snapshot = {
    snapshotVersion,
    siteId: "blogsite",
    target,
    baseRelease: "astro-" + digest(pages).slice(0, 20),
    pages,
    directories: directoriesFor(pages, []),
    retiredRoutes: [],
  };
  const bundle = { snapshot, files };
  validateBundle(bundle);
  return bundle;
}
