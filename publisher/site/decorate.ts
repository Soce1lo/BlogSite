import { parse, parseFragment, serialize, type DefaultTreeAdapterMap as Dom } from "parse5";
import { ensure } from "../protocol";
import { listed } from "../snapshot";
import { type Catalog } from "./catalog";
import { layout, type Heading } from "./layout";
import { engagement } from "./engagement";

type Element = Dom["element"];
function elements(parent: Dom["parentNode"], found: Element[] = []) {
  for (const child of parent.childNodes) {
    if ("tagName" in child) {
      found.push(child);
      elements(child, found);
    }
  }
  return found;
}
function get(el: Element, name: string) {
  return el.attrs.find((attr) => attr.name === name)?.value;
}
function set(el: Element, name: string, value: string) {
  el.attrs = el.attrs.filter((attr) => attr.name !== name);
  el.attrs.push({ name, value });
}
function insert(el: Element, markup: string, replace = false) {
  const nodes = parseFragment(markup).childNodes;
  for (const node of nodes) node.parentNode = el;
  if (replace) el.childNodes = nodes;
  else el.childNodes.push(...nodes);
}

function headingList(article: Element, title: string) {
  const headings: Heading[] = [];
  for (const element of elements(article)) {
    // Quartz's highlighter pads empty lines with one space. Use CSS for height so copied code stays exact.
    const [only] = element.childNodes;
    if (
      get(element, "data-line") !== undefined &&
      element.childNodes.length === 1 &&
      only.nodeName === "#text" &&
      "value" in only &&
      only.value === " "
    ) {
      element.childNodes = [];
    }
    ensure(
      !["script", "iframe", "object", "embed", "form", "style", "link", "base"].includes(element.tagName) &&
        !element.attrs.some((attr) => /^on/iu.test(attr.name)),
      "UNSAFE_INPUT",
    );
    if (!/^h[1-6]$/u.test(element.tagName)) continue;
    const id = get(element, "id");
    const text = get(element, "data-heading");
    if (!id || !text) continue;
    if (element.tagName === "h1" && !headings.length && text.trim() === title.trim()) {
      // Keep deep links (and the original numbering of duplicate headings) while removing a double H1.
      element.tagName = element.nodeName = "span";
      element.childNodes = [];
      continue;
    }
    headings.push({ id, title: text, depth: Number(element.tagName[1]) });
  }
  return headings;
}

// Retain Quartz's document, native SPA, popovers, heading anchors, callouts and syntax highlighting.
// Decorate the standard DefaultFrame only after all public navigation has been computed.
export function decorate(
  html: string,
  route: string,
  site: Catalog,
  baseUrl: string,
  mathLoaders: Set<string>,
) {
  const doc = parse(html);
  const nodes = elements(doc);
  const find = (name: string, cls?: string) => {
    const node = nodes.find(
      (el) => el.tagName === name && (!cls || get(el, "class")?.split(" ").includes(cls)),
    );
    ensure(node, "BUILD_FAILED", [route]);
    return node;
  };
  const head = find("head");
  const body = find("body");
  set(find("main"), "id", "main-content");
  set(find("main"), "tabindex", "-1");
  const base = site.href("/");
  head.childNodes = head.childNodes.filter(
    (child) =>
      !("tagName" in child) ||
      !((child.tagName === "link" && get(child, "rel") === "preload") || child.tagName === "noscript"),
  );
  insert(head, `<link rel="stylesheet" href="${base}static/katex/katex.min.css" data-persist="true">`);
  const absolute = new URL(route.slice(1), baseUrl);
  const page = site.current.get(route);
  const assets = new Map(page?.assets.map((a) => [a.publicPath.toLowerCase(), site.href(a.publicPath)]));
  const article = find("article");
  const headings = headingList(article, site.routes.get(route)!);
  const slots = layout(site, route, headings);
  const services = engagement(site.target, route, page);
  insert(head, services.head);
  insert(find("aside", "left"), slots.left);
  insert(find("aside", "right"), slots.right);
  insert(find("div", "popover-hint"), slots.before);
  if (services.pageCount) {
    const meta = elements(body).find((el) => get(el, "class") === "meta");
    ensure(meta, "BUILD_FAILED");
    insert(meta, services.pageCount);
  }
  insert(find("div", "page-footer"), slots.after + services.footer);
  if (slots.section !== undefined) insert(article, slots.section, true);
  insert(body, slots.dialogs);
  set(body, "data-route", route);
  set(body, "data-view", page ? "article" : route === "/" ? "home" : "section");
  set(body, "data-root", base);
  set(find("html"), "lang", "zh-CN");
  if (page && !listed(page)) insert(head, '<meta name="robots" content="noindex,nofollow">');
  insert(
    head,
    `<link rel="alternate" type="application/rss+xml" href="${base}rss.xml" title="Soce1lo">
    <link rel="stylesheet" href="${base}static/blogsite.css" data-persist="true">
    <script src="${base}static/blogsite.js" data-persist="true"></script>`,
  );

  let canonical = false;
  const resources: string[] = [];
  for (const el of elements(doc)) {
    if (el.tagName === "link" && get(el, "rel") === "icon") set(el, "data-persist", "true");
    if (el.tagName === "a" && (get(el, "download") !== undefined || get(el, "target") === "_blank")) {
      set(el, "data-router-ignore", "");
    }
    // The LaTeX plugin injects a remote fallback at runtime. Local CSS above is always available.
    if (el.tagName === "script" && mathLoaders.has(get(el, "src")?.split("/").at(-1) ?? "")) {
      const parent = el.parentNode!;
      parent.childNodes = parent.childNodes.filter((n) => n !== el);
      continue;
    }
    if (el.tagName === "link" && get(el, "rel") === "canonical") {
      // Quartz detects redirect documents by the literal rel-then-href form without a self-closing slash.
      set(el, "href", absolute.href);
      set(el, "rel", "canonical");
      canonical = true;
      continue;
    }
    for (const attr of el.attrs) {
      if (attr.name !== "href" && attr.name !== "src") continue;
      if (attr.value.startsWith("#")) continue;
      if (
        (el.tagName === "link" || el.tagName === "script") &&
        attr.value.startsWith("https://cdn.jsdelivr.net/npm/katex@")
      ) {
        attr.value = base + "static/katex/" + (attr.name === "src" ? "copy-tex.min.js" : "katex.min.css");
      }
      const target = new URL(attr.value, absolute);
      if (target.origin !== absolute.origin) {
        ensure(
          el.tagName === "a" && ["https:", "http:", "mailto:"].includes(target.protocol),
          "UNSAFE_INPUT",
          [route],
        );
        continue;
      }
      // OFM leaves the original logical path on its wrapper, while Quartz lowercases the
      // relative <img> and attachment links. Restore the single approved spelling on all three.
      const logical = target.pathname.startsWith(base)
        ? "/" + target.pathname.slice(base.length)
        : target.pathname;
      const assetPath = assets.get(logical.toLowerCase());
      if (assetPath) target.pathname = assetPath;
      ensure(target.pathname.startsWith(base), "BUILD_FAILED", [route]);
      const linked = site.byRoute.get("/" + target.pathname.slice(base.length));
      if (el.tagName === "a" && linked) {
        // Keep Quartz popovers for other resources. Only listed articles get
        // an index-backed reader preview, never a second popover with page HTML.
        if (!listed(linked)) set(el, "data-no-prefetch", "");
        else if (get(el, "data-no-popover") !== "true" && get(el, "data-router-ignore") === undefined) {
          set(el, "data-article-preview", "");
        }
        set(el, "data-no-popover", "true");
      }
      if (el.tagName === "a" && target.pathname.endsWith(".xml")) set(el, "data-router-ignore", "");
      attr.value = target.pathname + target.search + target.hash;
      resources.push(
        target.pathname.slice(base.length) + (target.pathname.endsWith("/") ? "index.html" : ""),
      );
    }
  }
  ensure(canonical, "BUILD_FAILED", [route]);
  return { text: serialize(doc), resources };
}
