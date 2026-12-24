import type { Article } from "./catalog";
import { tagId } from "../../src/lib/tags";

const ns = "http://www.w3.org/2000/svg";
function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) {
  const el = document.createElementNS(ns, tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, String(value));
  return el;
}

// A local map is the current page, its direct neighbours and its own tags.
// On the full map inactive tags can be switched off without changing the underlying links.
export interface Viewport {
  x: number;
  y: number;
  scale: number;
}
export function graph(
  host: HTMLElement,
  articles: Article[],
  current: string | null,
  tags: boolean,
  onFollow?: (position: Viewport) => void,
  view?: Viewport,
) {
  const article = articles.find((p) => p.href === current);
  const selected = article
    ? articles.filter(
        (p) => p === article || article.links.includes(p.href) || p.links.includes(article.href),
      )
    : articles;
  const items = new Map(selected.map((p) => [p.href, p.title]));
  const edges: [string, string][] = [];
  const root = document.body.dataset.root!;
  for (const p of selected) {
    for (const other of p.links) if (items.has(other) && p.href !== other) edges.push([p.href, other]);
    if (!tags) continue;
    for (const tag of p.tags) {
      if (article && !article.tags.includes(tag)) continue;
      const url = root + "tags/#" + tagId(tag);
      items.set(url, "#" + tag);
      edges.push([p.href, url]);
    }
  }
  const nodes = [...items].map(([href, name], i) => {
    const r = 110 * Math.sqrt((i + 1) / items.size);
    return { href, name, x: r * Math.cos(i * 2.4) * 1.65, y: r * Math.sin(i * 2.4), dx: 0, dy: 0, degree: 0 };
  });
  const lookup = new Map(nodes.map((node) => [node.href, node]));
  const lines = edges.map(([a, b]) => {
    const start = lookup.get(a)!;
    const end = lookup.get(b)!;
    start.degree++;
    end.degree++;
    return { start, end, el: svg("line", {}) };
  });
  // Bound the force-layout cost. Large maps start in the deterministic spiral above.
  if (nodes.length <= 350) {
    for (let round = 0; round < 65; round++) {
      for (const n of nodes) {
        n.dx = -0.02 * n.x;
        n.dy = -0.06 * n.y;
        for (const other of nodes) {
          const x = n.x - other.x;
          const y = n.y - other.y;
          const f = 13 / (x * x + y * y + 0.1);
          n.dx += x * f;
          n.dy += y * f;
        }
      }
      for (const { start: a, end: b } of lines) {
        const dx = (a.x - b.x) * 0.045;
        const dy = (a.y - b.y) * 0.045;
        a.dx -= dx;
        a.dy -= dy;
        b.dx += dx;
        b.dy += dy;
      }
      for (const n of nodes) {
        n.x = n.href === current ? 0 : n.x + n.dx;
        n.y = n.href === current ? 0 : n.y + n.dy;
      }
    }
  }
  const factor = Math.min(
    215 / Math.max(1, ...nodes.map((p) => Math.abs(p.x))),
    112 / Math.max(1, ...nodes.map((p) => Math.abs(p.y))),
  );
  const chart = svg("svg", {
    viewBox: "-250 -145 500 290",
    role: "group",
    "aria-label": "知识图谱，可拖动或缩放",
  });
  const g = svg("g", {});
  chart.append(g);
  g.append(...lines.map((l) => l.el));
  function paint() {
    for (const { start: a, end: b, el } of lines) {
      el.setAttribute("x1", String(a.x));
      el.setAttribute("y1", String(a.y));
      el.setAttribute("x2", String(b.x));
      el.setAttribute("y2", String(b.y));
    }
  }
  const anchors = nodes.map((n) => {
    n.x *= factor;
    n.y *= factor;
    const isTag = n.href.startsWith(root + "tags/#");
    const a = svg("a", {
      href: n.href,
      "aria-label": n.name,
      "data-router-ignore": "",
      class: n.href === current ? "self" : isTag ? "tag" : "node",
    });
    const label = svg("text", { x: 0, y: -13, "text-anchor": "middle" });
    label.textContent = n.name;
    const title = svg("title", {});
    title.textContent = n.name;
    a.append(
      svg("circle", { r: n.href === current ? 10 : isTag ? 3.5 : Math.min(9, 5 + n.degree * 0.48) }),
      label,
      title,
    );
    a.setAttribute("transform", `translate(${n.x} ${n.y})`);
    function glow(active: boolean) {
      for (const line of lines)
        line.el.classList.toggle("lit", active && (line.start === n || line.end === n));
      // Moving a focused SVG anchor to the foreground can cancel a click between pointerdown and up.
      if (active) caption.textContent = n.name;
      else caption.textContent = "";
    }
    a.onpointerenter = () => glow(true);
    a.onpointerleave = () => glow(false);
    a.onclick = (event) => {
      if (moved) event.preventDefault();
      else if (!event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        onFollow?.({ x, y, scale });
        window.spaNavigate(new URL(n.href, location.origin));
      }
    };
    g.append(a);
    return a;
  });
  paint();
  let { x, y, scale } = view ?? { x: 0, y: 0, scale: 1 };
  let moved = false;
  function transform() {
    g.setAttribute("transform", `translate(${x} ${y}) scale(${scale})`);
  }
  chart.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      scale = Math.min(5, Math.max(0.5, scale * Math.exp(-event.deltaY * 0.002)));
      transform();
    },
    { passive: false },
  );
  chart.onpointerdown = (event) => {
    const hit = (event.target as Element).closest("a");
    const index = anchors.indexOf(hit as unknown as SVGAElement);
    let u = event.clientX,
      v = event.clientY;
    moved = false;
    chart.onpointermove = (e) => {
      if (Math.hypot(e.clientX - u, e.clientY - v) < 4 && !moved) return;
      chart.setPointerCapture(e.pointerId);
      moved = true;
      const ratio = 1 / (chart.getScreenCTM()?.a ?? 1);
      const dx = (e.clientX - u) * ratio,
        dy = (e.clientY - v) * ratio;
      u = e.clientX;
      v = e.clientY;
      if (index < 0) {
        x += dx;
        y += dy;
        transform();
      } else {
        const n = nodes[index];
        n.x += dx / scale;
        n.y += dy / scale;
        anchors[index].setAttribute("transform", `translate(${n.x} ${n.y})`);
        paint();
      }
    };
    chart.onpointerup = chart.onpointercancel = () => {
      chart.onpointermove = null;
    };
  };
  const caption = document.createElement("span");
  caption.className = "graph-caption";
  host.replaceChildren(chart, caption);
  transform();
  return (query: string) => {
    const term = query.trim().toLowerCase();
    const i = nodes.findIndex((n) => term && n.name.toLowerCase().includes(term));
    anchors.forEach((a, j) => a.classList.toggle("found", i === j));
    x = i < 0 ? 0 : -nodes[i].x * 2;
    y = i < 0 ? 0 : -nodes[i].y * 2;
    scale = i < 0 ? 1 : 2;
    transform();
  };
}
