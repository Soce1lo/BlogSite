import { file, json, limit, missingAs, outsideLibrary } from "./files";
import { checkAsset, publicText } from "./content";
import { ensure, validateRequest, type Asset, type Bundle, type Change, type Page } from "./protocol";
import { directoriesFor, listed, materialize, navigable, pageInfo, validateBundle } from "./snapshot";

export async function readRequest(dir: string) {
  await outsideLibrary(dir);
  const request = json(await file(dir, "request.json"));
  validateRequest(request);
  // Reject private identifiers before an unsuccessful lookup could echo the requested route.
  for (const route of request.withdrawals) publicText(route);
  for (const change of request.changes) {
    publicText(change.permalink);
    if (change.previousPermalink) publicText(change.previousPermalink);
  }
  return request;
}

async function replacement(
  dir: string,
  files: Map<string, Buffer>,
  change: Change,
  old?: Page,
): Promise<Page> {
  const { operation, previousPermalink, markdownRef, markdown, aliases, ...fields } = change;
  const route = fields.permalink;
  ensure(!old || old.firstPublished === fields.firstPublished, "SOURCE_CHANGED", [route]);
  // Old exports materialized an empty list. Keep the baseline representation
  // when both sides mean “no public tags”, without inheriting a nonempty list.
  if (old && !old.tags?.length && !fields.tags?.length) {
    if (old.tags) fields.tags = [];
    else delete fields.tags;
  }
  // The old routes are append-only, including when an older client sends aliases: [].
  const history = new Set([...(old?.aliases ?? []), ...(aliases ?? [])]);
  if (old && old.permalink !== route) history.add(old.permalink);
  const body = markdownRef
    ? await file(dir, markdownRef).catch(missingAs("INVALID_REQUEST"))
    : Buffer.from(markdown!);
  const images = new Map<string, Buffer>();
  for (const asset of fields.assets) {
    const bytes = await file(dir, asset.ref, 5 * limit).catch(missingAs("ASSET_MISMATCH"));
    checkAsset(asset, bytes);
    images.set(asset.publicPath, bytes);
  }
  return {
    ...fields,
    originalPermalink: old?.originalPermalink ?? route,
    aliases: [...history].sort(),
    ...materialize(files, body, fields.assets, images),
  };
}

interface ReviewItem {
  reason: string;
  permalink: string;
  related?: string;
  asset?: string;
}

function assetChanges(before: Asset[], after: Asset[], permalink: string): ReviewItem[] {
  const earlier = new Map(before.map((a) => [a.publicPath, a.sha256]));
  const later = new Map(after.map((a) => [a.publicPath, a.sha256]));
  return [...new Set([...earlier.keys(), ...later.keys()])]
    .filter((path) => earlier.get(path) !== later.get(path))
    .map((asset) => ({ reason: "ASSET_CHANGE", permalink, asset }));
}

type Index = ReturnType<typeof validateBundle>;

// An alias may appear in the Markdown long after the page has moved. Resolve each side in its
// own snapshot, then compare by the stable original address, including inbound links.
function dependencies(initial: Index, resolved: Index, changed: Set<string>, review: ReviewItem[]) {
  const affected = new Set<string>();
  for (const index of [initial, resolved]) {
    const topics = new Set<string>();
    const series = new Set<string>();
    for (const [route, refs] of index.referencesByPage) {
      const source = index.byRoute.get(route)!;
      const modified = changed.has(source.originalPermalink);
      if (modified && listed(source)) {
        if (source.topic) topics.add(source.topic);
        if (source.series) series.add(source.series);
      }
      const targets = new Set(refs.links.map((link) => index.byRoute.get(link)!));
      for (const target of targets) {
        const targetChanged = changed.has(target.originalPermalink);
        if (modified && !targetChanged) affected.add(target.permalink);
        if (targetChanged && !modified) affected.add(source.permalink);
        if (index === resolved && (modified || targetChanged) && listed(source) && !listed(target)) {
          review.push({ reason: "UNLISTED_LINK", permalink: route, related: target.permalink });
        }
      }
    }
    for (const route of index.referencesByPage.keys()) {
      const page = index.byRoute.get(route)!;
      if (
        listed(page) &&
        !changed.has(page.originalPermalink) &&
        ((page.series && series.has(page.series)) || (page.topic && topics.has(page.topic)))
      ) {
        affected.add(route);
      }
    }
  }
  return [...affected].sort();
}

export async function merge(base: Bundle, dir?: string) {
  const { snapshot } = base;
  const request = dir ? await readRequest(dir) : undefined;
  ensure(
    !request || (request.siteId === snapshot.siteId && request.baseRelease === snapshot.baseRelease),
    "BASE_MISMATCH",
  );
  const initial = validateBundle(base);
  const previous = new Map(snapshot.pages.map((page) => [page.permalink, page]));
  const files = new Map(base.files);
  const pages = structuredClone(previous);
  const retired = new Set(snapshot.retiredRoutes);
  const touched = new Set<string>();
  const reviewRequired: ReviewItem[] = [];
  type Info = ReturnType<typeof pageInfo>;
  const effects = {
    details: [] as { before: Info | null; after: Info | null }[],
    created: [] as string[],
    updated: [] as string[],
    withdrawn: request?.withdrawals ?? [],
    moved: [] as { from: string; to: string }[],
    changedAssets: [] as string[],
    removedAssets: [] as string[],
    affected: [] as string[],
  };

  for (const route of effects.withdrawn) {
    const page = previous.get(route);
    ensure(page, "BASE_MISMATCH", [route]);
    touched.add(route);
    pages.delete(route);
    effects.details.push({ before: pageInfo(page), after: null });
    for (const item of [route, ...page.aliases]) retired.add(item);
    reviewRequired.push({ reason: "WITHDRAWAL", permalink: route });
    reviewRequired.push(...assetChanges(page.assets, [], route));
  }
  for (const change of request?.changes ?? []) {
    const route = change.permalink;
    const id = change.previousPermalink ?? route;
    const old = previous.get(id);
    ensure(!touched.has(id), "ROUTE_CONFLICT", [id]);
    touched.add(id);
    if (change.operation === "create") ensure(!old && !pages.has(route), "ROUTE_CONFLICT", [route]);
    else ensure(old, "BASE_MISMATCH", [id]);
    ensure(
      (route === id || !pages.has(route)) && (!initial.byRoute.has(route) || old?.permalink === route),
      "ROUTE_CONFLICT",
      [route],
    );

    const page = await replacement(dir!, files, change, old);
    if (old) {
      if (id !== route) {
        effects.moved.push({ from: id, to: route });
        reviewRequired.push({ reason: "ADDRESS_CHANGE", permalink: route, related: id });
      }
      if (!listed(old) && listed(page)) reviewRequired.push({ reason: "NOW_PUBLIC", permalink: route });
      if (!navigable(old) && navigable(page)) reviewRequired.push({ reason: "NOW_LISTED", permalink: route });
      pages.delete(id);
      // Compare semantic values, not packaging details such as "pages/001.md".
      if (pageInfo(old).pageDigest !== pageInfo(page).pageDigest) effects.updated.push(route);
    } else effects.created.push(route);
    for (const alias of page.aliases) {
      if (alias !== old?.permalink && !old?.aliases.includes(alias)) {
        reviewRequired.push({ reason: "NEW_ALIAS", permalink: route, related: alias });
      }
    }
    reviewRequired.push(...assetChanges(old?.assets ?? [], page.assets, route));
    if (!old || effects.updated.includes(route)) {
      effects.details.push({ before: old ? pageInfo(old) : null, after: pageInfo(page) });
      pages.set(route, page);
    } else {
      // Repackaging an unchanged page must not replace its stored file references.
      pages.set(route, old);
    }
  }

  const next = [...pages.values()].sort((a, b) => a.permalink.localeCompare(b.permalink, "en"));
  const directories = directoriesFor(next, snapshot.directories, request?.directoryMoves);
  for (const { permalink } of snapshot.directories) {
    if (!directories.some((d) => d.permalink === permalink)) retired.add(permalink);
  }
  const candidate: Bundle = {
    files,
    snapshot: { ...snapshot, pages: next, directories, retiredRoutes: [...retired].sort() },
  };
  const resolved = validateBundle(candidate);
  for (const [name, sha] of resolved.assets) {
    if (sha !== initial.assets.get(name)) effects.changedAssets.push(name);
  }
  effects.removedAssets = [...initial.assets.keys()].filter((name) => !resolved.assets.has(name));

  const changed = new Set(effects.details.map(({ before, after }) => (after ?? before!).originalPermalink));
  effects.affected = dependencies(initial, resolved, changed, reviewRequired);
  return { candidate, effects, reviewRequired, changes: request ?? null };
}
