import type { CollectionEntry } from "astro:content";

export type SiteEntry =
  | CollectionEntry<"blog">
  | CollectionEntry<"notes">
  | CollectionEntry<"projects">;

export function hasDraftProvenanceMismatch(data: {
  draft?: unknown;
  managedBy?: unknown;
  sourcePublishStatus?: unknown;
}): boolean {
  return data.draft !== true &&
    data.managedBy === "vault-sync" &&
    data.sourcePublishStatus !== "published";
}

export function isPublicEntry(entry: SiteEntry): boolean {
  return isGeneratedEntry(entry) && entry.data.visibility === "public";
}

export function isGeneratedEntry(entry: SiteEntry): boolean {
  return !entry.data.draft && !hasDraftProvenanceMismatch(entry.data);
}

export function getPublishedDate(entry: SiteEntry): Date {
  return entry.data.pubDate;
}

export function sortNewestFirst(a: SiteEntry, b: SiteEntry): number {
  return getPublishedDate(b).valueOf() - getPublishedDate(a).valueOf();
}
