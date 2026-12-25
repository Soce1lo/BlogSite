import type { Article } from "./catalog";
import { graph } from "./graph";
import { initializeComments } from "../../src/scripts/comments";
import { initializeVisitors } from "../../src/scripts/visitors";
import { shouldTrackVisit } from "../../src/lib/engagement";

declare global {
  interface Window {
    spaNavigate: (url: URL) => void;
    addCleanup: (fn: () => void) => void;
  }
}

const one = <T extends HTMLElement = HTMLElement>(query: string) => document.querySelector<T>(query);
const all = <T extends HTMLElement = HTMLElement>(query: string) => [...document.querySelectorAll<T>(query)];
const dialog = (id: string) => one<HTMLDialogElement>("#" + id)!;
const root = document.documentElement;
const compact = matchMedia("(max-width: 800px)");
const themeKey = "blogsite-theme";
const mode =
  localStorage.getItem(themeKey) ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
root.setAttribute("saved-theme", mode);

function updateHistory(state: Record<string, unknown>) {
  history.replaceState({ ...history.state, ...state }, "");
}

function directory(signal: AbortSignal) {
  const nav = one("#directory")!;
  const menu = one("#menu")!;
  const scope = document.body.dataset.root;
  const key = "tree:" + scope;
  const reset = (open: boolean) => {
    menu.setAttribute("aria-expanded", String(open));
    document.body.classList.toggle("browse", open);
    if (open) nav.querySelector("button")?.focus();
  };
  menu.onclick = () => reset(!document.body.classList.contains("browse"));
  document.addEventListener(
    "click",
    (e) => {
      const item = e.target as Element;
      if (item.closest("a") || !item.closest(".sidebar.left")) reset(false);
    },
    { signal },
  );
  compact.addEventListener("change", () => reset(false), { signal });
  let start = 0;
  nav.ontouchstart = (e) => {
    start = e.touches[0].clientX;
  };
  nav.ontouchend = (e) => {
    if (start - e.changedTouches[0].clientX > 75) reset(false);
  };
  for (const toggle of all<HTMLButtonElement>(".branch > div > button")) {
    const id = toggle.getAttribute("aria-controls")!;
    const container = document.getElementById(id)!;
    const set = (open: boolean) => {
      toggle.setAttribute("aria-expanded", String(open));
      container.hidden = !open;
    };
    set(
      toggle.closest<HTMLElement>(".branch")!.dataset.active === "true" ||
        localStorage.getItem(key + id) === "1",
    );
    toggle.onclick = () => {
      const open = Boolean(container.hidden);
      set(open);
      localStorage.setItem(key + id, open ? "1" : "0");
    };
  }
  nav.scrollTop = Number(sessionStorage.getItem(key));
  nav.onscroll = () => sessionStorage.setItem(key, String(nav.scrollTop));
  const active = one("#directory [aria-current]");
  if (active) {
    const box = active.getBoundingClientRect();
    const area = nav.getBoundingClientRect();
    if (box.bottom > area.bottom || box.top < area.top) nav.scrollTop += box.top - area.top - area.height / 2;
  }
  // The previous homepage linked to its recent records directly. On phones the matching
  // section now lives in the directory drawer, so a fragment alone cannot reveal it.
  function revealRecent() {
    if (location.hash !== "#output-heading" || document.body.dataset.route !== "/") return;
    const recent = one<HTMLDetailsElement>("#output-heading")!;
    if (compact.matches) reset(true);
    recent.open = true;
    nav.scrollTop += recent.getBoundingClientRect().top - nav.getBoundingClientRect().top;
  }
  revealRecent();
  window.addEventListener("hashchange", revealRecent, { signal });
}

function reader(signal: AbortSignal) {
  const button = one("#focus");
  if (button)
    button.onclick = () => {
      const anchor = document.elementFromPoint(innerWidth / 2, innerHeight / 3);
      const top = anchor?.getBoundingClientRect().top;
      const on = document.body.classList.toggle("focused");
      button.setAttribute("aria-pressed", String(on));
      button.textContent = on ? "退出专注" : "专注阅读";
      if (anchor && top !== undefined) scrollBy(0, anchor.getBoundingClientRect().top - top);
    };
  const copy = one("#copy");
  if (copy)
    copy.onclick = async () => {
      try {
        const link = one<HTMLLinkElement>('link[rel="canonical"]')!.href + location.hash;
        await navigator.clipboard.writeText(link);
        copy.textContent = "已复制正式地址";
      } catch {
        copy.textContent = "请手动复制地址";
      }
    };
  const picture = dialog("picture");
  const image = picture.querySelector("img")!;
  image.onclick = () => image.classList.toggle("zoom");
  for (const img of all<HTMLImageElement>("article img")) {
    img.onclick = () => {
      image.className = "";
      image.src = img.src;
      image.alt = img.alt;
      picture.showModal();
    };
  }
  const trigger = one("#toc-button");
  if (trigger) {
    const saved = localStorage.getItem("toc-side") === "left";
    trigger.classList.toggle("dock-left", saved);
    let dragged = false;
    trigger.onpointerdown = (e) => {
      dragged = false;
      trigger.setPointerCapture(e.pointerId);
      trigger.onpointermove = (next) => {
        if (Math.abs(next.clientX - e.clientX) < 20) return;
        dragged = true;
        const left = next.clientX < innerWidth / 2;
        trigger.classList.toggle("dock-left", left);
        localStorage.setItem("toc-side", left ? "left" : "right");
      };
      trigger.onpointerup = trigger.onpointercancel = () => {
        trigger.onpointermove = null;
      };
    };
    trigger.onclick = () => {
      if (dragged) {
        dragged = false;
        return;
      }
      dialog("toc-dialog").showModal();
      one("#toc-dialog [aria-current]")?.scrollIntoView({ block: "center" });
    };
  }
  const toc = all<HTMLAnchorElement>(".outline a");
  const headings = all("article :is(h1,h2,h3,h4,h5,h6)[id]");
  const progress = one("#progress")!;
  let active = "";
  const update = () => {
    progress.style.transform = `scaleX(${Math.min(1, scrollY / Math.max(1, root.scrollHeight - innerHeight))})`;
    const id =
      headings.filter((el) => el.getBoundingClientRect().top <= innerHeight * 0.23).at(-1)?.id ??
      headings[0]?.id;
    if (!id || id === active) return;
    active = id;
    for (const a of toc) {
      if (decodeURIComponent(a.hash.slice(1)) !== id) {
        a.removeAttribute("aria-current");
        continue;
      }
      a.setAttribute("aria-current", "location");
      const box = a.parentElement!;
      if (!a.closest("dialog") && box.clientHeight)
        box.scrollTop +=
          a.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight / 2;
    }
  };
  update();
  window.addEventListener("scroll", update, { passive: true, signal });
}

function explore(signal: AbortSignal) {
  const input = one<HTMLInputElement>("#tag-filter");
  if (input) {
    input.oninput = () => {
      for (const tag of all(".nebula a, .tag-group")) {
        tag.hidden = !(tag.querySelector("h2") ?? tag)
          .textContent!.toLowerCase()
          .includes(input.value.trim().toLowerCase());
      }
    };
    one("#tag-switch")!.onclick = (e) => {
      const list = one(".nebula")!.toggleAttribute("hidden");
      (e.currentTarget as HTMLElement).textContent = list ? "星团视图" : "列表视图";
    };
  }
  for (const button of all(".folder button")) {
    const column = Number(button.dataset.sort);
    const tbody = one<HTMLTableSectionElement>(".folder tbody")!;
    let sign = column === 1 ? 1 : -1;
    button.onclick = () => {
      tbody.append(
        ...[...tbody.rows].sort(
          (a, b) =>
            Number(b.hasAttribute("data-folder")) - Number(a.hasAttribute("data-folder")) ||
            sign *
              a.cells[column].textContent!.localeCompare(b.cells[column].textContent!, "zh-CN", {
                numeric: true,
              }),
        ),
      );
      sign *= -1;
    };
  }
  const timeline = one("#timeline");
  if (!timeline) return;
  const params = new URLSearchParams(location.search);
  const rows = all("#timeline li");
  const controls = { q: "filter", collection: "collection", sort: "sort", topic: "topic", year: "year" };
  const months = all("#timeline [data-month]");
  const activeMonth = () => {
    const available = rows.filter((row) => !row.hidden);
    const current =
      available.filter((row) => row.getBoundingClientRect().top < innerHeight * 0.4).at(-1) ?? available[0];
    for (const m of months) {
      if (current?.dataset.date!.startsWith(m.dataset.month!)) m.setAttribute("aria-current", "true");
      else m.removeAttribute("aria-current");
    }
  };
  window.addEventListener("scroll", activeMonth, { signal, passive: true });
  for (const month of months)
    month.onclick = () => {
      rows
        .find((row) => !row.hidden && row.dataset.date!.startsWith(month.dataset.month!))
        ?.scrollIntoView({ block: "start" });
    };
  const render = () => {
    for (const row of rows) {
      row.hidden =
        !(row.textContent! + row.dataset.topic)
          .toLowerCase()
          .includes((params.get("q") ?? "").toLowerCase()) ||
        (!!params.get("collection") && row.dataset.collection !== params.get("collection")) ||
        (!!params.get("year") && !row.dataset.date!.startsWith(params.get("year")!)) ||
        (!!params.get("topic") && row.dataset.topic !== params.get("topic"));
    }
    for (const month of months)
      month.hidden = !rows.some((row) => !row.hidden && row.dataset.date!.startsWith(month.dataset.month!));
    const sort = params.get("sort");
    rows.sort((a, b) =>
      sort === "updated"
        ? b.dataset.updated!.localeCompare(a.dataset.updated!)
        : (sort === "oldest" ? 1 : -1) * a.dataset.date!.localeCompare(b.dataset.date!),
    );
    one("#timeline ol")!.append(...rows);
    one("#empty")!.hidden = rows.some((row) => !row.hidden);
    activeMonth();
  };
  for (const [name, id] of Object.entries(controls)) {
    const control = one<HTMLInputElement>("#" + id)!;
    control.value = params.get(name) ?? control.value;
    control.oninput = () => {
      if (control.value) params.set(name, control.value);
      else params.delete(name);
      history.replaceState(history.state, "", location.pathname + "?" + params);
      render();
    };
  }
  render();
}

function search(items: Article[]) {
  const panel = dialog("search-dialog");
  const input = panel.querySelector("input")!;
  const list = one("#results")!;
  const excerpt = one("#excerpt")!;
  const state = history.state?.readerSearch;
  let selection = 0;
  let matches: Article[] = [];
  const select = (n: number) => {
    if (!matches.length) return;
    selection = (n + matches.length) % matches.length;
    const p = matches[selection];
    for (const [index, a] of [...list.children].entries())
      a.classList.toggle("selected", index === selection);
    const title = document.createElement("h2");
    title.textContent = p.title;
    const body = document.createElement("p");
    const query = input.value.trim().toLowerCase();
    const intro = p.content.startsWith(p.title + "\n") ? p.content.slice(p.title.length + 1) : p.content;
    const start = Math.max(0, intro.toLowerCase().indexOf(query) - 80);
    const text = intro.slice(start, start + 620);
    const hit = text.toLowerCase().indexOf(query);
    if (query && hit !== -1) {
      const mark = document.createElement("mark");
      mark.textContent = text.slice(hit, hit + query.length);
      body.append(text.slice(0, hit), mark, text.slice(hit + query.length));
    } else body.textContent = text;
    excerpt.replaceChildren(title, body);
  };
  const show = () => {
    const term = input.value.trim().toLowerCase();
    matches = items.filter((p) =>
      term.startsWith("#")
        ? p.tags.some((t) => t.toLowerCase().includes(term.slice(1)))
        : term
            .split(/\s+/)
            .every((part) =>
              [p.title, p.content, p.topic, p.series, p.description, ...p.tags, ...p.directory].some(
                (field) => field.toLowerCase().includes(part),
              ),
            ),
    );
    matches.sort(
      (a, b) =>
        Number(b.title.toLowerCase().includes(term)) - Number(a.title.toLowerCase().includes(term)) ||
        b.date.localeCompare(a.date),
    );
    list.replaceChildren();
    excerpt.replaceChildren();
    if (!matches.length) list.textContent = "没有找到相关内容，试试其他关键词。";
    for (const [i, item] of matches.entries()) {
      const a = document.createElement("a");
      a.href = item.href;
      a.textContent = item.title;
      const small = document.createElement("small");
      small.textContent = item.directory.join(" / ") || item.description.slice(0, 70);
      a.append(small);
      a.onmouseenter = a.onfocus = () => select(i);
      a.onclick = () =>
        updateHistory({ readerSearch: { term: input.value, selection: i, scroll: list.scrollTop } });
      list.append(a);
    }
    select(0);
  };
  input.oninput = show;
  input.onkeydown = (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      (list.children[selection] as HTMLAnchorElement)?.click();
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      select(selection + (event.key === "ArrowDown" ? 1 : -1));
      list.children[selection]?.scrollIntoView({ block: "nearest" });
    }
  };
  function open(term = "") {
    input.value = term;
    panel.showModal();
    input.focus();
    show();
  }
  one("#search")!.onclick = () => open();
  if (state) {
    updateHistory({ readerSearch: null });
    open(state.term);
    select(state.selection);
    list.scrollTop = state.scroll;
  }
  return open;
}

function picks(items: Article[]) {
  const list = one("#picks");
  if (!list) return;
  const previous: string[] = history.state?.picks ?? [];
  const fill = (batch: Article[]) => {
    list.replaceChildren();
    previous.length = 0;
    for (const item of batch) {
      previous.push(item.href);
      const li = document.createElement("li"),
        a = document.createElement("a"),
        p = document.createElement("p");
      a.href = item.href;
      a.textContent = item.title;
      p.textContent = item.description;
      li.append(a, p);
      list.append(li);
    }
    updateHistory({ picks: previous });
  };
  const next = () => {
    const pool = items.filter((p) => !previous.includes(p.href));
    const batch: Article[] = [];
    while (batch.length < 3 && pool.length)
      batch.push(...pool.splice(Math.floor(Math.random() * pool.length), 1));
    fill([...batch, ...items.filter((p) => previous.includes(p.href))].slice(0, 3));
  };
  if (previous.length) fill(previous.flatMap((href) => items.filter((p) => p.href === href)));
  else next();
  one("#shuffle")!.onclick = next;
}

let catalog: Promise<Article[]> | undefined;
document.addEventListener("nav", async () => {
  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  window.addCleanup(() => lifecycle.abort());
  // No third-party request from the local preview, mirrors, unlisted pages or 404.
  const settings = one("[data-site-context]");
  if (
    settings &&
    settings.dataset.path === location.pathname &&
    shouldTrackVisit(location.href, settings.dataset.site ?? "", settings.dataset.production === "true")
  ) {
    const section = one("[data-github-comments]");
    if (section) {
      section.hidden = false;
      initializeComments(signal);
    }
    if (settings.hasAttribute("data-visitor-analytics")) initializeVisitors(signal);
  }
  directory(signal);
  reader(signal);
  explore(signal);
  one("#theme")!.onclick = () => {
    const mode = root.getAttribute("saved-theme") === "dark" ? "light" : "dark";
    localStorage.setItem(themeKey, mode);
    root.setAttribute("saved-theme", mode);
  };
  for (const el of all("[data-open]:not(#toc-button)"))
    el.onclick = () => dialog(el.dataset.open!).showModal();
  for (const panel of all<HTMLDialogElement>("dialog")) {
    panel.onclick = (event) => {
      const hit = event.target as Element;
      if (hit.closest("a, [data-close]") || hit === panel) panel.close();
    };
  }
  catalog ??= fetch(document.body.dataset.root + "static/contentIndex.json")
    .then((r) => r.json())
    .then((value) => Object.values(value) as Article[]);
  const items = await catalog;
  if (signal.aborted) return;
  picks(items);
  const openSearch = search(items);
  const mini = one(".graph-box .map");
  if (mini) graph(mini, items, document.body.dataset.route === "/" ? null : location.pathname, true);
  const wide = dialog("graph-dialog");
  const box = wide.querySelector<HTMLInputElement>("input[type=checkbox]")!;
  const query = wide.querySelector<HTMLInputElement>("input[type=search]")!;
  let restore = history.state?.graphView;
  const redraw = () => {
    const locate = graph(
      wide.querySelector(".map")!,
      items,
      null,
      box.checked,
      (position) => {
        updateHistory({ graphView: { position, tags: box.checked, query: query.value } });
        wide.close();
      },
      restore?.position,
    );
    query.oninput = () => locate(query.value);
    if (!restore) locate(query.value);
    restore = null;
  };
  box.onchange = redraw;
  wide.ontoggle = () => {
    if (wide.open && !signal.aborted) redraw();
  };
  if (restore) {
    query.value = restore.query;
    box.checked = restore.tags;
    updateHistory({ graphView: null });
    wide.showModal();
  }
  if (!("ontoggle" in HTMLDialogElement.prototype)) redraw();
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape" && document.body.classList.contains("browse")) one("#menu")!.click();
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = event.key.toLowerCase();
      if (key !== "k" && key !== "g") return;
      event.preventDefault();
      const open = one<HTMLDialogElement>("dialog[open]");
      open?.close();
      if (key === "k" && open?.id !== "search-dialog") openSearch(event.shiftKey ? "#" : "");
      if (key === "g" && open !== wide) wide.showModal();
    },
    { signal },
  );
});
