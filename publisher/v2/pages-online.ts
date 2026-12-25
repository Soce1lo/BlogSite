import { setTimeout as sleep } from "node:timers/promises";
import { parse, type DefaultTreeAdapterMap as Dom } from "parse5";
import { sha256 } from "../protocol";
import { artifactEntries, DeliveryError, requireDelivery } from "./delivery-artifact";
import type { DeliveryInput, Evidence } from "./ports";

type Node = Dom["element"];
type Parent = Dom["parentNode"];
type Html = { node: Node; inArticle: boolean };
type PublicEvidence = Evidence["online"][number];

const routePattern = /^\/(?:[a-z\d]+(?:-[a-z\d]+)*\/)*$/u;
const refPattern = /^[A-Za-z\d_][A-Za-z\d_.-]*(?:\/[A-Za-z\d_][A-Za-z\d_.-]*)*$/u;
const assetPattern = /^\/images\/(?:[A-Za-z\d_-]+\/)*[A-Za-z\d_-]+\.(?:png|jpe?g|gif|webp|svg)$/u;
const mime: Record<string, RegExp> = {
  html: /^text\/html$/iu,
  css: /^text\/css$/iu,
  js: /^(?:text\/javascript|application\/(?:x-)?javascript)$/iu,
  json: /^(?:text|application)\/json$/iu,
  xml: /^(?:text\/xml|application\/(?:rss\+)?xml)$/iu,
  png: /^image\/png$/iu,
  jpg: /^image\/jpeg$/iu,
  jpeg: /^image\/jpeg$/iu,
  gif: /^image\/gif$/iu,
  webp: /^image\/webp$/iu,
  svg: /^image\/svg\+xml$/iu,
};
const fatalUtf8 = new TextDecoder("utf-8", { fatal: true });

interface Probe {
  route: string;
  file?: string;
  hash?: string;
  equivalent?: string;
  code: string;
}

function walk(parent: Parent, inArticle = false, result: Html[] = []) {
  for (const node of parent.childNodes) {
    if ("tagName" in node) {
      result.push({ node, inArticle });
      walk(node, inArticle || node.tagName === "article", result);
    }
  }
  return result;
}

const attrs = (node: Node, name: string) => node.attrs.find((attr) => attr.name === name)?.value;

async function bodyBytes(response: Response) {
  const stream = response.body?.getReader();
  if (!stream) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await stream.read();
      if (done) break;
      size += value.byteLength;
      requireDelivery(size <= 64 * 1024 * 1024, "ONLINE_CONTENT_MISMATCH");
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  } finally {
    await stream.cancel().catch(() => {});
  }
}

const logicalOfIndex = (name: string) => name === "index.html" ? "/" : "/" + name.slice(0, -"index.html".length);

function planProbes(input: DeliveryInput, removedFiles: readonly string[]) {
  const probes = new Map<string, Probe>();
  const routes = new Map<string, string>();
  const aliases = new Map<string, string>();
  const entries = artifactEntries(input);
  const byFile = new Map(entries);
  const available = (route: string, file: string, code: string, equivalent?: string) => {
    const hash = byFile.get(file);
    requireDelivery(hash, code);
    probes.set(route, { route, file, hash, equivalent, code });
  };
  const absent = (route: string, code: string) => {
    requireDelivery(!probes.get(route)?.hash, code);
    probes.set(route, { route, code });
  };
  for (const [name] of entries) {
    if (name === ".nojekyll") continue;
    const code = name.startsWith("images/") ? "ONLINE_ASSET_MISMATCH" : "ONLINE_CONTENT_MISMATCH";
    const index = name === "index.html" || name.endsWith("/index.html");
    const route = index ? logicalOfIndex(name) : undefined;
    available("/" + name, name, code, route);
    if (route) {
      routes.set(route, name);
      available(route, name, "ONLINE_ROUTE_MISMATCH");
    }
  }
  const current = new Map(input.candidate.pages.map((page) => [page.permalink, page]));
  for (const page of input.candidate.pages) {
    requireDelivery(routePattern.test(page.permalink) && routes.has(page.permalink), "ONLINE_ROUTE_MISMATCH");
    for (const alias of page.aliases) {
      requireDelivery(routePattern.test(alias) && routes.has(alias) && !current.has(alias), "ONLINE_ROUTE_MISMATCH");
      aliases.set(alias, page.permalink);
    }
  }
  for (const directory of input.candidate.directories) {
    requireDelivery(routePattern.test(directory.permalink) && routes.has(directory.permalink), "ONLINE_ROUTE_MISMATCH");
  }
  const retired = new Set([...input.previous.retiredRoutes, ...input.candidate.retiredRoutes]);
  for (const page of input.previous.pages) {
    for (const was of [page.permalink, ...page.aliases]) {
      if (!current.has(was) && !aliases.has(was)) retired.add(was);
    }
  }
  const remainingDirectories = new Set(input.candidate.directories.map((directory) => directory.permalink));
  for (const directory of input.previous.directories) {
    if (!remainingDirectories.has(directory.permalink)) retired.add(directory.permalink);
  }
  for (const gone of retired) {
    requireDelivery(routePattern.test(gone) && gone !== "/", "ONLINE_ROUTE_MISMATCH");
    absent(gone, "ONLINE_ROUTE_MISMATCH");
    absent(gone.slice(0, -1), "ONLINE_ROUTE_MISMATCH");
    absent(gone + "index.html", "ONLINE_ROUTE_MISMATCH");
    absent(gone.slice(0, -1) + ".html", "ONLINE_ROUTE_MISMATCH");
  }
  const liveAssets = new Map(input.candidate.pages.flatMap((page) => page.assets.map((asset) => [asset.publicPath, asset.sha256])));
  for (const [asset, hash] of liveAssets) {
    requireDelivery(assetPattern.test(asset) && probes.get(asset)?.hash === hash, "ONLINE_ASSET_MISMATCH");
  }
  for (const page of input.previous.pages) {
    for (const { publicPath } of page.assets) {
      if (!liveAssets.has(publicPath)) {
        requireDelivery(assetPattern.test(publicPath), "ONLINE_ASSET_MISMATCH");
        absent(publicPath, "ONLINE_ASSET_MISMATCH");
      }
    }
  }
  for (const name of removedFiles) {
    requireDelivery(refPattern.test(name) || assetPattern.test("/" + name), "ONLINE_CONTENT_MISMATCH");
    absent("/" + name, name.startsWith("images/") ? "ONLINE_ASSET_MISMATCH" : "ONLINE_CONTENT_MISMATCH");
    if (name === "index.html" || name.endsWith("/index.html")) {
      const logical = logicalOfIndex(name);
      if (!routes.has(logical)) absent(logical, "ONLINE_ROUTE_MISMATCH");
    }
  }
  for (const route of input.absentRoutes ?? []) {
    requireDelivery(/^\/(?!\/)/u.test(route) &&
      (routePattern.test(route) || refPattern.test(route.slice(1)) || assetPattern.test(route)), "ONLINE_ROUTE_MISMATCH");
    absent(route, route.startsWith("/images/") ? "ONLINE_ASSET_MISMATCH" : "ONLINE_ROUTE_MISMATCH");
  }
  return { probes, routes, aliases, retired, current };
}

type ProbePlan = ReturnType<typeof planProbes>;

function checkPage(
  text: string,
  route: string,
  base: URL,
  plan: ProbePlan,
  hidden: Set<string>,
  hiddenDirectory: Set<string>,
) {
  const elements = walk(parse(text));
  const meta = (attribute: string, value: string) => elements.find(({ node }) =>
    node.tagName === "meta" && attrs(node, attribute)?.toLowerCase() === value,
  )?.node;
  const canonical = elements.filter(({ node }) => node.tagName === "link" && attrs(node, "rel") === "canonical");
  const alias = plan.aliases.get(route);
  const target = new URL((alias ?? route).slice(1), base);
  const document = new URL(route.slice(1), base);
  const resolve = (value: string, relative = document) => {
    try {
      return new URL(value, relative);
    } catch {
      throw new DeliveryError("ONLINE_ROUTE_MISMATCH");
    }
  };
  requireDelivery(
    canonical.length === 1 && resolve(attrs(canonical[0].node, "href") ?? "").href === target.href,
    "ONLINE_ROUTE_MISMATCH",
  );
  const robots = meta("name", "robots");
  const flags = new Set(robots && attrs(robots, "content")?.toLowerCase().split(/[\s,]+/u));
  if (alias) {
    const refresh = meta("http-equiv", "refresh");
    const next = refresh && /^0;\s*url=(.*)$/iu.exec(attrs(refresh, "content") ?? "")?.[1];
    requireDelivery(next && resolve(next).href === target.href && flags.has("noindex"), "ONLINE_ROUTE_MISMATCH");
    return;
  }
  const generator = meta("name", "generator");
  const body = elements.find(({ node }) => node.tagName === "body")?.node;
  requireDelivery(
    generator && /^Quartz(?:\s|$)/u.test(attrs(generator, "content") ?? "") &&
    body && attrs(body, "data-route") === route && attrs(body, "data-root") === base.pathname,
    "ONLINE_ROUTE_MISMATCH",
  );
  const page = plan.current.get(route);
  requireDelivery(
    page?.visibility === "unlisted" ? flags.has("noindex") && flags.has("nofollow") : !flags.has("noindex"),
    "ONLINE_VISIBILITY_MISMATCH",
  );
  const directoryNav = elements.find(({ node }) => node.tagName === "nav" && attrs(node, "id") === "directory")?.node;
  const directoryLinks = new Set(directoryNav && walk(directoryNav).filter(({ node }) => node.tagName === "a").map(({ node }) => node));
  for (const { node, inArticle } of elements) {
    if (node.tagName !== "a") continue;
    const href = attrs(node, "href");
    if (!href || href.startsWith("#")) continue;
    const linked = resolve(href);
    if (linked.origin !== base.origin) continue;
    requireDelivery(linked.pathname.startsWith(base.pathname), "ONLINE_ROUTE_MISMATCH");
    const logical = "/" + linked.pathname.slice(base.pathname.length);
    const normalized = logical.endsWith("/index.html") ? logical.slice(0, -"index.html".length)
      : logical.endsWith(".html") ? logical.slice(0, -".html".length) + "/"
      : logical.endsWith("/") ? logical : logical + "/";
    requireDelivery(!plan.retired.has(normalized), "ONLINE_VISIBILITY_MISMATCH");
    if (hidden.has(normalized)) {
      requireDelivery(
        Boolean(page && inArticle && attrs(node, "data-no-popover") === "true"),
        "ONLINE_VISIBILITY_MISMATCH",
      );
    }
    const parentClass = node.parentNode && "tagName" in node.parentNode ? attrs(node.parentNode, "class") : undefined;
    if (directoryLinks.has(node) && parentClass?.split(/\s+/u).includes("leaf")) {
      requireDelivery(!hiddenDirectory.has(normalized), "ONLINE_VISIBILITY_MISMATCH");
    }
  }
}

function checkDiscovery(files: Map<string, Buffer>, input: DeliveryInput, base: URL, plan: ProbePlan) {
  const decode = (file: string) => fatalUtf8.decode(files.get(file) ?? Buffer.alloc(0));
  const absolute = (route: string) => new URL(route.slice(1), base).href;
  const visible = input.candidate.pages.filter((page) => page.visibility === "public");
  const visibleByHref = new Map(visible.map((page) => [absolute(page.permalink), page]));
  const siteMapRoutes = new Set([...plan.routes.keys()].filter((route) =>
    !plan.aliases.has(route) && plan.current.get(route)?.visibility !== "unlisted",
  ).map(absolute));

  const index = JSON.parse(decode("static/contentIndex.json")) as unknown;
  requireDelivery(index && typeof index === "object" && !Array.isArray(index), "ONLINE_VISIBILITY_MISMATCH");
  const entries = Object.entries(index);
  requireDelivery(entries.length === visible.length, "ONLINE_VISIBILITY_MISMATCH");
  const expectedByPath = new Map(visible.map((page) => [page.permalink.slice(1) + "index", page]));
  for (const [key, row] of entries) {
    const page = expectedByPath.get(key);
    requireDelivery(page && row && typeof row === "object" && !Array.isArray(row), "ONLINE_VISIBILITY_MISMATCH");
    requireDelivery(
      row.href === new URL(page.permalink.slice(1), base).pathname && row.title === page.title &&
      JSON.stringify(row.directory) === JSON.stringify(page.showInDirectory ? page.directory : []) &&
      Array.isArray(row.links) && row.links.every((link: unknown) => typeof link === "string" &&
        link.startsWith(base.pathname) && visibleByHref.has(new URL(link, base).href)),
      "ONLINE_VISIBILITY_MISMATCH",
    );
  }
  const rss = decode("rss.xml");
  const sitemap = decode("sitemap.xml");
  requireDelivery(
    /<rss\s+version="2\.0">/u.test(rss) && /<urlset\s+xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/u.test(sitemap),
    "ONLINE_VISIBILITY_MISMATCH",
  );
  const items = [...rss.matchAll(/<item>([\s\S]*?)<\/item>/gu)];
  const visited = new Set<string>();
  for (const [, item] of items) {
    const links = [...item.matchAll(/<link>([^<]*)<\/link>/gu)];
    const guids = [...item.matchAll(/<guid isPermaLink="true">([^<]*)<\/guid>/gu)];
    const href = links[0]?.[1];
    const page = visibleByHref.get(href);
    requireDelivery(
      links.length === 1 && guids.length === 1 && page && !visited.has(href) &&
      guids[0][1] === absolute(page.originalPermalink),
      "ONLINE_VISIBILITY_MISMATCH",
    );
    visited.add(href);
  }
  requireDelivery(visited.size === visible.length, "ONLINE_VISIBILITY_MISMATCH");
  const locs = [...sitemap.matchAll(/<loc>([^<]*)<\/loc>/gu)].map((match) => match[1]);
  requireDelivery(
    locs.length === siteMapRoutes.size && new Set(locs).size === locs.length &&
    locs.every((loc) => siteMapRoutes.has(loc)),
    "ONLINE_VISIBILITY_MISMATCH",
  );
}

interface OnlineOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
  wait?: (ms: number) => Promise<void>;
}

export async function verifyOnline(input: DeliveryInput, removedFiles: readonly string[], options: OnlineOptions = {}) {
  const base = new URL(input.target.baseUrl);
  const manifest = planProbes(input, removedFiles);
  const verifyBytes = new Map<string, Buffer>();
  const hidden = new Set(input.candidate.pages.filter((page) => page.visibility === "unlisted")
    .flatMap((page) => [page.permalink, ...page.aliases]));
  const hiddenDirectory = new Set(input.candidate.pages.filter((page) => !page.showInDirectory)
    .map((page) => page.permalink));
  const ordered = Array.from(manifest.probes.values());
  const overall = AbortSignal.timeout(options.timeoutMs ?? 180_000);
  const fetcher = options.fetch ?? globalThis.fetch;
  async function get(url: URL) {
    return fetcher(url, {
      method: "GET",
      headers: { "Cache-Control": "no-cache, no-store, max-age=0", Pragma: "no-cache" },
      redirect: "manual",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: AbortSignal.any([overall, AbortSignal.timeout(15_000)]),
    });
  }
  async function check(probe: Probe): Promise<PublicEvidence> {
    const url = new URL(probe.route.slice(1), base);
    requireDelivery(url.origin === base.origin && url.pathname.startsWith(base.pathname), probe.code);
    let response = await get(url);
    if (probe.equivalent && [301, 302, 307, 308].includes(response.status)) {
      const next = new URL(response.headers.get("location") ?? "", url);
      const expected = new URL(probe.equivalent.slice(1), base);
      await response.body?.cancel();
      requireDelivery(next.href === expected.href, probe.code);
      response = await get(next);
    }
    if (!probe.hash) {
      if (![404, 410].includes(response.status)) {
        await response.body?.cancel();
        throw new DeliveryError(probe.code);
      }
    } else if (response.status !== 200) {
      await response.body?.cancel();
      throw new DeliveryError(probe.code);
    }
    const hash = await bodyBytes(response).then(async (bytes) => {
      const actual = sha256(bytes);
      if (!probe.hash) return actual;
      requireDelivery(actual === probe.hash, probe.code);
      const ext = probe.file?.split(".").at(-1) ?? "";
      requireDelivery(!mime[ext] || mime[ext].test(response.headers.get("content-type")?.split(";")[0].trim() ?? ""), probe.code);
      if (manifest.routes.has(probe.route)) {
        checkPage(fatalUtf8.decode(bytes), probe.route, base, manifest, hidden, hiddenDirectory);
      }
      if (probe.file && ["rss.xml", "sitemap.xml", "static/contentIndex.json"].includes(probe.file)) {
        verifyBytes.set(probe.file, bytes);
      }
      return actual;
    });
    return { route: probe.route, status: response.status, sha256: hash };
  }

  // Cache edges may briefly serve older bytes or a 404 even after GitHub has marked the
  // deployment live. Each URL is independently retried within one bounded verification.
  const results: PublicEvidence[] = new Array(ordered.length);
  let cursor = 0;
  let failure: DeliveryError | undefined;
  const wait = options.wait ?? sleep;
  const retryDelays = [0, 1_000, 5_000, 15_000, 25_000, 30_000, 30_000, 30_000, 30_000];
  await Promise.all(Array.from({ length: Math.min(4, ordered.length) }, async () => {
    while (!failure && cursor < ordered.length && !overall.aborted) {
      const index = cursor++;
      const probe = ordered[index];
      for (const [attempt, delay] of retryDelays.entries()) {
        if (failure || overall.aborted) break;
        if (delay) await wait(delay);
        try {
          results[index] = await check(probe);
          break;
        } catch (error) {
          if (attempt === retryDelays.length - 1 || overall.aborted) {
            failure ??= error instanceof DeliveryError ? error : new DeliveryError(probe.code);
            break;
          }
        }
      }
    }
  }));
  if (failure) throw failure;
  requireDelivery(!overall.aborted && cursor === ordered.length, "ONLINE_CONTENT_MISMATCH");
  try {
    checkDiscovery(verifyBytes, input, base, manifest);
  } catch (error) {
    if (error instanceof DeliveryError) throw error;
    throw new DeliveryError("ONLINE_VISIBILITY_MISMATCH");
  }
  return results;
}
