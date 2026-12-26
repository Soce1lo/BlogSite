import type { Article } from "./catalog";
import { mediaQuery } from "./breakpoints";

type Rect = Pick<DOMRect, "left" | "top" | "right" | "bottom">;
type Size = { width: number; height: number };

// 侧栏向正文侧展开，行内链接优先在当前行下方展示。面板使用视口坐标。
export function previewPosition(anchor: Rect, card: Size, screen: Size, rail?: "left" | "right") {
  const inset = 12, gap = 10;
  const xMax = screen.width - card.width - inset;
  const yMax = screen.height - card.height - inset;
  const clamp = (value: number, max: number) => Math.max(inset, Math.min(value, max));
  const right = anchor.right + gap;
  const left = anchor.left - card.width - gap;
  const above = anchor.top - card.height - gap;
  const below = anchor.bottom + gap;
  if ((rail === "left" && right <= xMax) || (rail === "right" && left >= inset)) {
    return { x: rail === "left" ? right : left, y: clamp(anchor.top - 24, yMax) };
  }
  const x = clamp(anchor.left, xMax);
  if (below <= yMax) return { x, y: below };
  if (above >= inset) return { x, y: above };
  if (right <= xMax || left >= inset) return { x: right <= xMax ? right : left, y: clamp(anchor.top - 24, yMax) };
  return { x, y: clamp(screen.height - anchor.bottom >= anchor.top ? below : above, yMax) };
}

export function previewText(item: Article, hash: string, excerpt = false) {
  const content = item.content.trim();
  const start = content.startsWith(item.title + "\n") ? content.slice(item.title.length + 1) : content;
  if (hash) {
    try {
      const heading = decodeURIComponent(hash.slice(1)).replace(/[-_]+/gu, " ").trim();
      const offset = heading ? start.toLowerCase().indexOf(heading.toLowerCase()) : -1;
      if (offset >= 0) return start.slice(offset, offset + 420);
    } catch { /* 片段编码无效时沿用篇章摘要。 */ }
  }
  // 推荐列表已经展示摘要，悬停时让读者直接试读文章开头。
  if (excerpt && start) return start.slice(0, 420);
  return item.description.trim() || start.slice(0, 420);
}

export function readingPreviews(items: Article[], signal: AbortSignal) {
  const catalog = new Map(items.map(item => [item.href, item]));
  const compact = matchMedia(mediaQuery("compact"));
  const pointer = matchMedia("(any-hover: hover) and (any-pointer: fine)");
  const panel = document.createElement("aside");
  panel.id = "article-preview";
  panel.setAttribute("aria-label", "篇章预览");
  let active: HTMLAnchorElement | undefined;
  let pending: HTMLAnchorElement | undefined;
  let keyboardIntent = false;
  let opening = 0, closing = 0;
  const events = { signal };

  function clearPending() {
    clearTimeout(opening);
    pending = undefined;
    keyboardIntent = false;
  }
  // A closing card and the next link's dwell timer have separate owners.
  // Crossing a gap must not cancel a later request on the next row.
  function detach() {
    clearTimeout(closing);
    if (active) {
      active.removeAttribute("data-preview-open");
      active.removeAttribute("aria-details");
    }
    active = undefined;
    panel.remove();
  }
  function hide() {
    clearPending();
    detach();
  }
  function dismiss() {
    clearTimeout(closing);
    closing = window.setTimeout(() => {
      if (!panel.matches(":hover") && !panel.contains(document.activeElement)) detach();
    }, 350);
  }
  function open(link: HTMLAnchorElement, item: Article, anchor: Rect) {
    hide();
    const text = (tag: string, value: string) => {
      const element = document.createElement(tag);
      element.textContent = value;
      return element;
    };
    const meta = text("div", item.directory.join(" / ") || item.topic || "篇章");
    meta.className = "preview-meta";
    meta.append(text("time", item.date));
    const title = text("strong", item.title);
    const summary = text("p", previewText(item, link.hash, !!link.closest(".records, #picks")));
    const footer = document.createElement("footer");
    const tags = text("span", item.tags.slice(0, 2).map(t => "#" + t).join("   "));
    const read = document.createElement("a");
    read.href = link.href;
    read.textContent = "阅读全文 →";
    read.tabIndex = -1; // 键盘直接在原链接按 Enter。
    footer.append(tags, read);
    panel.replaceChildren(meta, title, summary, footer);
    document.body.append(panel);
    const rail = link.closest(".sidebar.left") ? "left" : link.closest(".sidebar.right") ? "right" : undefined;
    const { x, y } = previewPosition(anchor, { width: panel.offsetWidth, height: panel.offsetHeight },
      { width: document.documentElement.clientWidth, height: innerHeight }, rail);
    panel.style.left = Math.round(x) + "px";
    panel.style.top = Math.round(y) + "px";
    panel.dataset.side = x >= anchor.right ? "right" : x + panel.offsetWidth <= anchor.left ? "left" :
      y >= anchor.bottom ? "below" : "above";
    link.setAttribute("data-preview-open", "");
    link.setAttribute("aria-details", panel.id);
    active = link;
  }
  function candidate(target: EventTarget | null) {
    return target instanceof Element ? target.closest<HTMLAnchorElement>("a[data-article-preview]") : null;
  }
  function schedule(link: HTMLAnchorElement, point?: { x: number; y: number }) {
    if (compact.matches || link.origin !== location.origin || link.pathname === location.pathname ||
        link.closest("dialog, [hidden], [inert]") || link.hasAttribute("download")) return;
    const item = catalog.get(link.pathname);
    if (!item) return;
    if (active === link) {
      clearPending();
      clearTimeout(closing);
      return;
    }
    clearPending();
    pending = link;
    keyboardIntent = !point;
    opening = window.setTimeout(() => {
      clearPending();
      if (!link.isConnected || document.querySelector("dialog[open]") || signal.aborted ||
          link.closest("[inert], [hidden]") || (point ? !link.matches(":hover") : document.activeElement !== link)) return;
      const rects = Array.from(link.getClientRects()).filter(r => r.bottom > 0 && r.top < innerHeight);
      const anchor = point && rects.find(r => r.left <= point.x && point.x <= r.right && r.top <= point.y && point.y <= r.bottom);
      if (rects.length) open(link, item, anchor || rects[0]);
    }, 240);
  }
  document.addEventListener("pointerover", event => {
    if (event.pointerType === "touch" || !pointer.matches) return;
    const link = candidate(event.target);
    if (link && !(event.relatedTarget instanceof Node && link.contains(event.relatedTarget))) {
      schedule(link, { x: event.clientX, y: event.clientY });
    }
  }, events);
  document.addEventListener("pointerout", event => {
    const link = candidate(event.target);
    if (!link || (event.relatedTarget instanceof Node && link.contains(event.relatedTarget))) return;
    if (link === pending) clearPending();
    if (link === active && document.activeElement !== active) dismiss();
  }, events);
  panel.addEventListener("pointerenter", () => { clearPending(); clearTimeout(closing); }, events);
  panel.addEventListener("pointerleave", event => {
    if (!(event.relatedTarget instanceof Node && active?.contains(event.relatedTarget))) dismiss();
  }, events);
  document.addEventListener("focusin", event => {
    const link = candidate(event.target);
    if (link?.matches(":focus-visible")) schedule(link);
  }, events);
  document.addEventListener("focusout", event => {
    if (candidate(event.target) && !(event.relatedTarget instanceof Node && panel.contains(event.relatedTarget))) hide();
  }, events);
  document.addEventListener("keydown", event => {
    if (event.key === "Escape" || event.ctrlKey || event.metaKey) hide();
  }, events);
  document.addEventListener("click", hide, events);
  document.addEventListener("scroll", event => {
    if (event.target !== panel && !keyboardIntent) hide();
  }, { signal, passive: true, capture: true });
  window.addEventListener("resize", hide, events);
  window.addEventListener("blur", hide, events);
  window.addEventListener("pagehide", hide, events);
  signal.addEventListener("abort", hide, { once: true });
}
