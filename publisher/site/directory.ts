import { mediaQuery } from "./breakpoints";

interface Branch {
  toggle: HTMLButtonElement;
  content: HTMLElement;
}

interface Group {
  details: HTMLDetailsElement;
  summary: HTMLElement;
  content: HTMLElement;
  animation?: Animation;
}

function readStorage(type: "localStorage" | "sessionStorage", key: string) {
  try {
    return window[type].getItem(key);
  } catch {
    return null;
  }
}

function saveStorage(type: "localStorage" | "sessionStorage", key: string, value: string) {
  try {
    window[type].setItem(key, value);
  } catch {
    // The directory still works when the browser blocks storage.
  }
}

function readScroll(key: string) {
  const saved = readStorage("sessionStorage", key);
  const top = Number(saved);
  return saved !== null && Number.isFinite(top) && top >= 0 ? top : undefined;
}

export function directory(signal: AbortSignal) {
  const directoryElement = document.querySelector<HTMLElement>("#directory");
  const menuButton = document.querySelector<HTMLButtonElement>("#menu");
  if (!directoryElement || !menuButton || signal.aborted) return;

  const nav = directoryElement;
  const menu = menuButton;
  const body = document.body;
  const route = body.dataset.route;
  const treeKey = "tree:" + body.dataset.root;
  const compact = matchMedia(mediaQuery("compact"));
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const locate = nav.querySelector<HTMLButtonElement>("[data-directory-current]");
  const current = nav.querySelector<HTMLElement>(".leaf > a[aria-current], .branch > div:first-child > a[aria-current]")
    ?? nav.querySelector<HTMLElement>(".portals a[aria-current]");
  const branches = new Map<HTMLElement, Branch>();
  const groups = new Map<HTMLElement, Group>();
  const obscured = new Set<HTMLElement>();
  const events = { signal };
  let mode = compact.matches ? "compact" : "wide";
  let drawerOpen = false;
  let restored = false;
  let touch: { x: number; y: number; id: number } | undefined;

  function setBranch(branch: Branch, open: boolean) {
    const { toggle, content } = branch;
    if (!open && content.contains(document.activeElement)) toggle.focus({ preventScroll: true });
    toggle.setAttribute("aria-expanded", String(open));
    content.dataset.expanded = String(open);
    content.inert = !open;
    content.hidden = false;
  }

  function stopMotion(group: Group) {
    const animation = group.animation;
    group.animation = undefined;
    animation?.cancel();
  }

  function setGroup(group: Group, open: boolean, animate = false) {
    const { details, summary, content } = group;
    if (!open && content.contains(document.activeElement)) summary.focus({ preventScroll: true });
    summary.setAttribute("aria-expanded", String(open));
    content.inert = !open;
    if (!animate || reduced.matches || !content.animate || !nav.clientHeight) {
      stopMotion(group);
      details.open = open;
      return;
    }
    const from = details.open ? content.getBoundingClientRect().height : 0;
    stopMotion(group);
    details.open = true;
    const to = open ? content.getBoundingClientRect().height : 0;
    if (from === to) {
      details.open = open;
      return;
    }
    const animation = content.animate(
      [{ height: `${from}px`, overflow: "hidden" }, { height: `${to}px`, overflow: "hidden" }],
      { duration: 240, easing: "cubic-bezier(.2, 0, 0, 1)", fill: "both" },
    );
    group.animation = animation;
    animation.onfinish = () => {
      if (group.animation !== animation) return;
      details.open = open;
      stopMotion(group);
    };
  }

  for (const toggle of nav.querySelectorAll<HTMLButtonElement>(".branch > div > button[aria-controls]")) {
    const content = document.getElementById(toggle.getAttribute("aria-controls")!);
    if (!content || content.parentElement !== toggle.closest(".branch")) continue;
    const branch = { toggle, content };
    const storageKey = treeKey + content.id;
    branches.set(content, branch);
    setBranch(branch, content.parentElement?.dataset.active === "true" || readStorage("localStorage", storageKey) === "1");
    const apply = (open: boolean) => {
      setBranch(branch, open);
      saveStorage("localStorage", storageKey, open ? "1" : "0");
    };
    toggle.addEventListener("click", () => apply(content.inert), events);
    toggle.addEventListener("keydown", (event) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === "ArrowRight") {
        event.preventDefault();
        apply(true);
      } else if (event.key === "ArrowLeft") {
        event.preventDefault();
        if (!content.inert) apply(false);
        else {
          const parent = toggle.closest<HTMLElement>(".children");
          if (parent) branches.get(parent)?.toggle.focus({ preventScroll: true });
        }
      }
    }, events);
  }

  for (const details of nav.querySelectorAll<HTMLDetailsElement>("details[data-directory-group]")) {
    const summary = details.querySelector<HTMLElement>(":scope > summary");
    const content = details.querySelector<HTMLElement>(":scope > .directory-group-content");
    if (!summary || !content) continue;
    const key = `${treeKey}:group:${details.dataset.directoryGroup}`;
    const group = { details, summary, content };
    groups.set(details, group);
    const saved = readStorage("localStorage", key);
    setGroup(group, (current !== null && details.contains(current)) || (saved === null ? details.open : saved === "1"));
    summary.addEventListener("click", (event) => {
      event.preventDefault();
      const open = content.inert;
      setGroup(group, open, true);
      saveStorage("localStorage", key, open ? "1" : "0");
    }, events);
  }

  function scrollKeys() {
    const shared = `${treeKey}:scroll:${mode}`;
    return { shared, page: `${shared}:${route}` };
  }

  function rememberScroll() {
    if (!restored || !nav.clientHeight || compact.matches !== (mode === "compact")) return;
    const { shared, page } = scrollKeys();
    saveStorage("sessionStorage", shared, String(nav.scrollTop));
    saveStorage("sessionStorage", page, String(nav.scrollTop));
  }

  function revealCurrent(animate = false) {
    if (!current || current.closest("[inert]") || !nav.clientHeight) return;
    const bounds = current.getBoundingClientRect();
    const top = nav.getBoundingClientRect().top + nav.clientTop;
    if (bounds.top < top + 8 || bounds.bottom > top + nav.clientHeight - 8) {
      nav.scrollTo({
        top: nav.scrollTop + bounds.top - top - Math.max(8, (nav.clientHeight - bounds.height) / 2),
        behavior: animate && !reduced.matches ? "smooth" : "instant",
      });
    }
  }

  function restoreScroll() {
    if (restored || !nav.clientHeight) return;
    const { shared, page } = scrollKeys();
    const saved = readScroll(page);
    nav.scrollTop = saved ?? readScroll(shared) ?? readScroll(treeKey) ?? 0;
    if (saved === undefined) revealCurrent();
    restored = true;
  }

  function restoreBackground() {
    for (const el of obscured) el.inert = false;
    obscured.clear();
  }

  function setDrawer(open: boolean, focus = true) {
    if (drawerOpen && !open) rememberScroll();
    const returnFocus = drawerOpen && !open && nav.contains(document.activeElement);
    drawerOpen = open;
    menu.setAttribute("aria-expanded", String(open));
    menu.setAttribute("aria-label", open ? "关闭知识目录" : "知识目录");
    body.classList.toggle("browse", open);
    nav.inert = compact.matches && !open;
    if (open) {
      for (const el of document.querySelectorAll<HTMLElement>("#main-content, .sidebar.right, #toc-button")) {
        if (el.inert) continue;
        el.inert = true;
        obscured.add(el);
      }
      restoreScroll();
      if (focus) {
        const bounds = nav.getBoundingClientRect();
        const entry = Array.from(nav.querySelectorAll<HTMLElement>("summary, button, a")).find(el => {
          if (el.closest("[inert]")) return false;
          const rect = el.getBoundingClientRect();
          return rect.height && rect.top >= bounds.top && rect.bottom <= bounds.bottom;
        });
        (entry ?? menu).focus({ preventScroll: true });
      }
    } else {
      restoreBackground();
      if (compact.matches) restored = false;
      if (returnFocus && compact.matches) menu.focus({ preventScroll: true });
    }
  }

  function revealRecent() {
    if (location.hash !== "#output-heading" || route !== "/") return;
    const recent = nav.querySelector<HTMLDetailsElement>("#output-heading");
    if (!recent) return;
    const openDrawer = compact.matches && !drawerOpen;
    if (openDrawer) setDrawer(true, false);
    const group = groups.get(recent);
    if (group) setGroup(group, true);
    else recent.open = true;
    nav.scrollTop += recent.getBoundingClientRect().top - nav.getBoundingClientRect().top - nav.clientTop;
    if (openDrawer) recent.querySelector("summary")?.focus({ preventScroll: true });
    rememberScroll();
  }

  if (locate && current) {
    locate.hidden = false;
    locate.addEventListener("click", () => {
      // Apply the path before measuring so intermediate heights cannot move the target.
      nav.removeAttribute("data-motion-ready");
      const details = current.closest<HTMLElement>("details[data-directory-group]");
      const group = details && groups.get(details);
      if (group) setGroup(group, true);
      for (let node = current.parentElement; node && node !== nav; node = node.parentElement) {
        const branch = branches.get(node);
        if (branch) setBranch(branch, true);
      }
      revealCurrent(true);
      nav.dataset.motionReady = "";
      current.focus({ preventScroll: true });
      rememberScroll();
    }, events);
  }

  menu.addEventListener("click", () => { if (compact.matches) setDrawer(!drawerOpen); }, events);
  document.addEventListener("click", (event) => {
    if (!(event.target instanceof Element) || event.target.closest("#menu")) return;
    const link = event.target.closest<HTMLAnchorElement>("a");
    const followsLink = link && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
    if (drawerOpen && (!nav.contains(event.target) || followsLink)) {
      setDrawer(false);
    }
    // Quartz can update a same-page fragment with pushState, which emits no hashchange.
    if (followsLink && link.pathname === location.pathname && link.hash === "#output-heading") {
      requestAnimationFrame(() => { if (!signal.aborted) revealRecent(); });
    }
  }, events);
  document.addEventListener("keydown", (event) => {
    if (drawerOpen && event.key === "Escape" && !event.defaultPrevented && !document.querySelector("dialog[open]")) {
      event.preventDefault();
      setDrawer(false);
    }
  }, events);
  nav.addEventListener("touchstart", (event) => {
    const start = event.touches.length === 1 ? event.touches[0] : undefined;
    touch = start && { x: start.clientX, y: start.clientY, id: start.identifier };
  }, { ...events, passive: true });
  nav.addEventListener("touchmove", (event) => {
    const point = event.touches[0];
    if (!touch || !point) return;
    const dy = Math.abs(touch.y - point.clientY);
    if (event.touches.length !== 1 || point.identifier !== touch.id ||
        (dy > 12 && dy > Math.abs(touch.x - point.clientX))) touch = undefined;
  }, { ...events, passive: true });
  nav.addEventListener("touchend", (event) => {
    const end = event.changedTouches[0];
    if (drawerOpen && touch && end?.identifier === touch.id &&
        touch.x - end.clientX > 52 && touch.x - end.clientX > Math.abs(touch.y - end.clientY)) {
      if (event.cancelable) event.preventDefault();
      setDrawer(false);
    }
    touch = undefined;
  }, { ...events, passive: false });
  nav.addEventListener("touchcancel", () => { touch = undefined; }, events);

  compact.addEventListener("change", () => {
    setDrawer(false);
    mode = compact.matches ? "compact" : "wide";
    restored = false;
    restoreScroll();
  }, events);
  reduced.addEventListener("change", () => {
    if (reduced.matches) for (const group of groups.values()) setGroup(group, !group.content.inert);
  }, events);
  nav.addEventListener("scroll", rememberScroll, { ...events, passive: true });
  window.addEventListener("pagehide", rememberScroll, events);
  window.addEventListener("hashchange", revealRecent, events);
  setDrawer(false);
  restoreScroll();
  revealRecent();
  // The initial route state must be laid out before enabling the transitions.
  nav.getBoundingClientRect();
  nav.dataset.motionReady = "";
  signal.addEventListener("abort", () => {
    rememberScroll();
    restoreBackground();
    for (const group of groups.values()) setGroup(group, !group.content.inert);
  }, { once: true });
}
