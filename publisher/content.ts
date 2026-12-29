import { parse, postprocess, preprocess } from "micromark";
import { gfm } from "micromark-extension-gfm";
import { decodeString } from "micromark-util-decode-string";
import { rewriteMarkdownDestinations } from "../scripts/utils/markdown-destinations";
import { decode } from "./files";
import { ensure, sha256, type Asset, type Page } from "./protocol";

const privateMarker = /kv2-private|sourceVaultPath|(?:file|obsidian):\/\//iu;
// A CJK punctuation mark or a Markdown backtick also separates a path from surrounding prose.
// A /users/ segment in an ordinary URL or a relative documentation path is not an absolute path.
const localPath = /(?<![a-z0-9_./-])(?:~[\\/]|[a-z]:[\\/](?!\/)|\/(?:users|home|private|volumes|tmp)\/)/iu;
const privatePath =
  /(?<![a-z0-9_-])(?:90-support[\\/]sites(?:[\\/]|$)|(?:\.obsidian|private|knowledgevault)[\\/]|01-daily[\\/](?=[^\s`]))/iu;

function readableText(value: string) {
  return decodeString(value).replace(/%([0-9a-f]{2})/giu, (_, hex) =>
    String.fromCharCode(parseInt(hex, 16)),
  );
}

export function publicText(value: string) {
  const readable = readableText(value);
  ensure(
    !privateMarker.test(readable) &&
      !localPath.test(readable) &&
      !privatePath.test(readable) &&
      !value.includes("\0"),
    "UNSAFE_INPUT",
  );
  return readable;
}

function checkExternal(value: string, base: URL) {
  ensure(URL.canParse(value), "UNSAFE_INPUT");
  const url = new URL(value);
  ensure(
    ["http:", "https:", "mailto:"].includes(url.protocol) && !url.username && !url.password,
    "UNSAFE_INPUT",
  );
  // In-site links must be supplied as logical addresses so the plan can account for every dependency.
  ensure(url.host !== base.host || !url.pathname.startsWith(base.pathname), "UNSAFE_INPUT");
}

// Check Markdown tokens, not rendered DOM or regexes that treat fenced examples as live content.
export function checkMarkdown(text: string, base?: URL) {
  publicText(text);
  ensure(text.trim() && !/^\s*(?:---|\+\+\+)\s*(?:\n|$)/u.test(text), "UNSAFE_INPUT");
  const tokens = postprocess(
    parse({ extensions: [gfm()] })
      .document()
      .write(preprocess()(text, undefined, true)),
  );
  const checkProse = (value: string) => {
    ensure(!/\[\[|<%/u.test(value), "UNSAFE_INPUT");
    if (/[&%\\]/u.test(value)) ensure(!/\[\[/u.test(readableText(value)), "UNSAFE_INPUT");
  };
  let cursor = 0;
  for (const [event, token, context] of tokens) {
    if (event !== "enter") continue;
    ensure(!["htmlFlow", "htmlText"].includes(token.type), "UNSAFE_INPUT");
    // The GFM extension contributes literal autolink kinds beyond micromark's core token union.
    const kind: string = token.type;
    if (base && ["autolinkProtocol", "literalAutolinkHttp", "literalAutolinkWww"].includes(kind)) {
      const value = context.sliceSerialize(token);
      checkExternal(kind === "literalAutolinkWww" ? "https://" + value : value, base);
    }
    if (token.type === "codeFencedFenceInfo") {
      ensure(
        !/^(?:dataview(?:js)?|tasks|base|query|templater)(?:\s|$)/iu.test(context.sliceSerialize(token)),
        "UNSAFE_INPUT",
      );
    }
    // URL parameters may contain encoded arrays such as [[1,2]]. Keep URL
    // scheme/path validation separate from checking author-visible prose.
    const destination = ["resourceDestination", "definitionDestination", "autolinkProtocol",
      "literalAutolinkHttp", "literalAutolinkWww"].includes(kind);
    if (destination || ["codeFenced", "codeIndented", "codeText"].includes(token.type)) {
      checkProse(text.slice(cursor, token.start.offset));
      if (destination) ensure(!/\[\[|<%/u.test(context.sliceSerialize(token)), "UNSAFE_INPUT");
      cursor = token.end.offset;
    }
  }
  checkProse(text.slice(cursor));
}

export const media: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
};

export function checkAsset(asset: Asset, data: Buffer) {
  const ext = asset.publicPath.split(".").at(-1)!;
  ensure(
    data.length === asset.bytes &&
      sha256(data) === asset.sha256 &&
      media[ext] === asset.mediaType &&
      asset.ref.endsWith("." + ext),
    "ASSET_MISMATCH",
  );
  const signature = data.subarray(0, 12).toString("hex");
  const valid = {
    png: signature.startsWith("89504e470d0a1a0a"),
    jpg: signature.startsWith("ffd8ff"),
    jpeg: signature.startsWith("ffd8ff"),
    gif: /^47494638(37|39)61/u.test(signature),
    webp: /^52494646.{8}57454250/u.test(signature),
    svg: ext === "svg",
  };
  ensure(valid[ext as keyof typeof valid], "ASSET_MISMATCH");
  if (ext === "svg") {
    const svg = decode(data);
    publicText(svg);
    // Accept static diagrams only. External resources, events, animation and active XML are out of scope.
    ensure(
      /^\s*<svg[\s>]/iu.test(svg) &&
        /<\/svg>\s*$/iu.test(svg) &&
        !/<[!?]|(?:^|\s)(?:on\w+|[\w-]*:?href|src)\s*=|@import|url\s*\(\s*(?!#)|\\|&(?:#\d+|#x[\da-f]+);/iu.test(
          svg,
        ),
      "UNSAFE_INPUT",
    );
    for (const match of svg.matchAll(/<\/?([^\s/>]+)/gu)) {
      ensure(
        /^(?:svg|g|rect|path|text|tspan|title|desc|defs|marker|circle|line|ellipse|polyline|polygon|style|linearGradient|stop|clipPath)$/u.test(
          match[1],
        ),
        "UNSAFE_INPUT",
      );
    }
  }
}

export function inspectMetadata(page: Page) {
  const { firstPublished, updatedAt, title, directory } = page;
  for (const route of [page.permalink, ...page.aliases, ...page.assets.map((asset) => asset.publicPath)]) {
    publicText(route);
  }
  for (const day of [firstPublished, updatedAt ?? firstPublished]) {
    const date = new Date(day);
    ensure(Number.isFinite(+date) && date.toISOString().slice(0, 10) === day, "INVALID_REQUEST");
  }
  ensure(!updatedAt || updatedAt >= firstPublished, "INVALID_REQUEST");
  publicText(directory.join("/") + "/");
  for (const segment of directory) {
    ensure(
      segment === segment.trim() &&
        segment === segment.normalize("NFC") &&
        ![".", "..", ".obsidian"].includes(segment),
      "UNSAFE_INPUT",
    );
  }
  for (const item of [
    title,
    ...directory,
    ...(page.tags ?? []),
    page.category,
    page.topic,
    page.description,
    page.series,
  ]) {
    if (item !== undefined) {
      const readable = publicText(item);
      ensure(item.trim() && !/\[\[/u.test(readable) && !/[<>]/u.test(item), "UNSAFE_INPUT");
    }
  }
  ensure(page.visibility === "public" || !page.showInDirectory, "INVALID_REQUEST");
}

export interface References {
  links: string[];
  images: string[];
}

export function references(page: Page, markdown: string, base: URL): References {
  const links = new Set<string>();
  const images = new Set<string>();
  rewriteMarkdownDestinations(markdown, (url, image) => {
    publicText(url);
    if (/^(?:https?:\/\/|mailto:)/iu.test(url)) {
      ensure(!image, "UNSAFE_INPUT");
      checkExternal(url, base);
      return url;
    }
    const route = url.split("#", 1)[0];
    if (!route && !image && url.startsWith("#")) return url;
    ensure(
      /^\/(?!\/)/u.test(route) && !/[\\%?\s]/u.test(route) && !route.split("/").includes(".."),
      "UNSAFE_INPUT",
    );
    if (route.startsWith("/images/")) images.add(route);
    else {
      ensure(!image && /^\/(?:[a-z0-9-]+\/)+$/u.test(route), "UNSAFE_INPUT");
      links.add(route);
    }
    return url;
  });
  const declared = new Set(page.assets.map((asset) => asset.publicPath));
  ensure(
    page.assets.length === declared.size &&
      images.size === declared.size &&
      [...images].every((item) => declared.has(item)),
    "ASSET_MISMATCH",
    [page.permalink],
  );
  return { links: [...links], images: [...images] };
}
