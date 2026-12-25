import { extname } from "node:path";
import {
  checkAsset,
  checkMarkdown,
  inspectMetadata,
  publicText,
  references,
  type References,
} from "./content";
import { decode, file, json, limit, missingAs, outsideLibrary, write, writeJson } from "./files";
import {
  digest,
  ensure,
  sha256,
  validateSnapshot,
  type Asset,
  type Bundle,
  type Directory,
  type Handoff,
  type Page,
} from "./protocol";

export const collections = { blog: "文章", notes: "笔记", projects: "项目" };

export function materialize(
  files: Map<string, Buffer>,
  body: Buffer,
  assets: Asset[],
  images: Map<string, Buffer>,
) {
  ensure(body.length <= limit, "UNSAFE_INPUT");
  const markdownSha256 = sha256(body);
  const markdownRef = `pages/${markdownSha256}.md`;
  files.set(markdownRef, body);
  return {
    markdownRef,
    markdownSha256,
    assets: assets.map((asset) => {
      const data = images.get(asset.publicPath)!;
      checkAsset(asset, data);
      const ref = `assets/${asset.sha256}${extname(asset.publicPath)}`;
      files.set(ref, data);
      return { ...asset, ref };
    }),
  };
}

export const key = (segments: string[]) => JSON.stringify(segments);
export const listed = (page: Page) => page.visibility === "public";
export const navigable = (page: Page) => listed(page) && page.showInDirectory;
export const bodyOf = (bundle: Bundle, page: Page) => decode(bundle.files.get(page.markdownRef)!);

function directoryPaths(pages: Page[]) {
  const paths = new Map<string, string[]>();
  for (const page of pages.filter(navigable)) {
    for (let n = 1; n <= page.directory.length; n++) {
      const segments = page.directory.slice(0, n);
      paths.set(key(segments), segments);
    }
  }
  return paths;
}

// Only an explicit old → new association may carry a directory address across a rename.
export function directoriesFor(pages: Page[], previous: Directory[], moves: Handoff["directoryMoves"] = []) {
  const paths = directoryPaths(pages);
  const addresses = new Map(previous.map((item) => [key(item.path), item.permalink]));
  const retained = new Set<string>();
  for (const move of moves) {
    const from = key(move.from);
    const to = key(move.to);
    const address = addresses.get(from);
    ensure(
      address && !paths.has(from) && paths.has(to) && !addresses.has(to) && !retained.has(address),
      "ROUTE_CONFLICT",
    );
    addresses.set(to, address);
    retained.add(address);
  }
  return [...paths].map(([id, path]) => ({
    path,
    permalink: addresses.get(id) ?? `/d/${sha256(id).slice(0, 12)}/`,
  }));
}

export function validateBundle(bundle: Bundle) {
  const { snapshot, files } = bundle;
  validateSnapshot(snapshot);
  const base = new URL(snapshot.target.baseUrl);
  ensure(base.href === snapshot.target.baseUrl && !base.hostname.endsWith("."), "INVALID_REQUEST");
  const occupied = new Set(snapshot.retiredRoutes);
  for (const route of occupied) publicText(route);
  const byRoute = new Map<string, Page>();
  const assets = new Map<string, string>();
  const assetNames = new Map<string, string>();
  const referencesByPage = new Map<string, References>();
  const paths = directoryPaths(snapshot.pages);
  for (const dir of snapshot.directories) {
    ensure(paths.delete(key(dir.path)) && !occupied.has(dir.permalink), "ROUTE_CONFLICT");
    occupied.add(dir.permalink);
  }
  ensure(!paths.size, "ROUTE_CONFLICT");
  for (const page of snapshot.pages) {
    inspectMetadata(page);
    const routes = [page.permalink, ...page.aliases];
    ensure(routes.includes(page.originalPermalink), "ROUTE_CONFLICT");
    for (const route of routes) {
      ensure(
        !occupied.has(route) &&
          !/^\/(?:d|about|tags|reading|static|images|explore|404|giscus)(?:\/|$)/u.test(route) &&
          !/^\/(?:blog|notes|projects)\/$/u.test(route) &&
          !route.includes("/index/") &&
          (base.pathname === "/" || !route.toLowerCase().startsWith(base.pathname.toLowerCase())),
        "ROUTE_CONFLICT",
        [route],
      );
      occupied.add(route);
      byRoute.set(route, page);
    }
    const bytes = files.get(page.markdownRef);
    ensure(bytes && sha256(bytes) === page.markdownSha256, "BASE_MISMATCH");
    const body = decode(bytes);
    checkMarkdown(body, base);
    referencesByPage.set(page.permalink, references(page, body, base));
    for (const asset of page.assets) {
      const file = files.get(asset.ref);
      ensure(file, "ASSET_MISMATCH");
      checkAsset(asset, file);
      // Quartz folds file slugs to lower case. Two spellings must not resolve to one local file.
      const name = asset.publicPath.toLowerCase();
      ensure(!assetNames.has(name) || assetNames.get(name) === asset.publicPath, "ROUTE_CONFLICT", [
        page.permalink,
      ]);
      assetNames.set(name, asset.publicPath);
      const existing = assets.get(asset.publicPath);
      ensure(!existing || existing === asset.sha256, "ASSET_MISMATCH", [page.permalink]);
      assets.set(asset.publicPath, asset.sha256);
    }
  }
  for (const [route, refs] of referencesByPage) {
    for (const link of refs.links) {
      ensure(byRoute.has(link), "DEPENDENCY_CONFLICT", [route]);
    }
  }
  return { byRoute, referencesByPage, assets };
}

export async function loadBundle(dir: string, expected?: string): Promise<Bundle> {
  await outsideLibrary(dir).catch(missingAs("BASE_MISSING"));
  const bytes = await file(dir, "snapshot.json", 16 * limit).catch(missingAs("BASE_MISSING"));
  ensure(!expected || sha256(bytes) === expected, "BASE_MISMATCH");
  const snapshot = json(bytes);
  validateSnapshot(snapshot);
  const files = new Map<string, Buffer>();
  for (const page of snapshot.pages) {
    for (const ref of [page.markdownRef, ...page.assets.map((a) => a.ref)]) {
      if (files.has(ref)) continue;
      const asset = ref.startsWith("assets/");
      files.set(
        ref,
        await file(dir, ref, asset ? 5 * limit : limit).catch(
          missingAs(asset ? "ASSET_MISMATCH" : "BASE_MISMATCH"),
        ),
      );
    }
  }
  const bundle = { snapshot, files };
  validateBundle(bundle);
  return bundle;
}

export async function saveBundle(dir: string, bundle: Bundle) {
  validateBundle(bundle);
  // Do not copy unreferenced bytes, including removed or replaced versions.
  const used = new Set(bundle.snapshot.pages.flatMap((p) => [p.markdownRef, ...p.assets.map((a) => a.ref)]));
  for (const ref of used) await write(dir, ref, bundle.files.get(ref)!);
  await writeJson(dir, "snapshot.json", bundle.snapshot);
}

export function pageInfo(page: Page) {
  const { markdownRef, assets, ...metadata } = page;
  const data = { ...metadata, assets: assets.map(({ ref, ...asset }) => asset) };
  return { ...data, pageDigest: digest(data) };
}
