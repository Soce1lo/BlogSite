import type { Article } from "./catalog";
import { tagId } from "../../src/lib/tags";
import { centerOn, closestInDirection, glide, homeView, recoil, zoomAt, type Point, type Viewport } from "./graph-motion";
import { fitConstellation, focusNeighbourhood, placeMapLabels, shortLabel, type MapLabel } from "./graph-layout";

export type { Viewport } from "./graph-motion";

const ns = "http://www.w3.org/2000/svg";
function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) {
  const el = document.createElementNS(ns, tag);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, String(value));
  return el;
}

// A local map is the current page, its direct neighbours and its own tags.
// On the full map inactive tags can be switched off without changing the underlying links.
interface GraphControls {
  locate(query: string, options?: { recenter?: boolean }): boolean;
  zoom(direction: 1 | -1): void;
  reset(): void;
  dispose(): void;
}
export function graph(
  host: HTMLElement,
  articles: Article[],
  current: string | null,
  tags: boolean,
  onFollow?: (position: Viewport) => void,
  view?: Viewport,
  signal?: AbortSignal,
): GraphControls {
  const mini = Boolean(host.closest(".graph-box"));
  const article = articles.find((p) => p.href === current);
  const selected = article
    ? articles.filter(
        (p) => p === article || article.links.includes(p.href) || p.links.includes(article.href),
      )
    : articles;
  const items = new Map(selected.map((p) => [p.href, p.title]));
  const edges: [string, string][] = [];
  const tagRoot = document.body.dataset.root! + "tags/#";
  for (const p of selected) {
    for (const other of p.links) if (items.has(other) && p.href !== other) edges.push([p.href, other]);
    if (!tags) continue;
    for (const tag of p.tags) {
      if (article && !article.tags.includes(tag)) continue;
      const url = tagRoot + tagId(tag);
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
  if (mini) {
    const neighbours = nodes.filter((n) => n.href !== current && !n.href.startsWith(tagRoot));
    const center = current ? lookup.get(current) : undefined;
    if (center) center.x = center.y = 0;
    // Leave the outer rings to tags so they don't crowd the article nodes.
    neighbours.forEach((n, i) => {
      const angle = article ? (i + 0.5) * 2 * Math.PI / neighbours.length - Math.PI : i * 2.4;
      const radius = article
        ? 70 + (neighbours.length > 12 ? 18 * (i % 2) : 0)
        : 94 * Math.sqrt((i + 0.5) / neighbours.length);
      n.x = radius * Math.cos(angle) * 1.8;
      n.y = radius * Math.sin(angle);
    });
    const satellites = nodes.filter((n) => n.href.startsWith(tagRoot));
    for (const { start, end } of lines) {
      if (!end.href.startsWith(tagRoot)) continue;
      end.dx += start.x / 1.8;
      end.dy += start.y;
    }
    const bearings = satellites.map((n, i) => {
      const fallback = (i + 0.5) * 2 * Math.PI / satellites.length - Math.PI;
      const angle = Math.hypot(n.dx, n.dy) > 1 ? Math.atan2(n.dy, n.dx) : fallback;
      return { n, angle };
    }).sort((a, b) => a.angle - b.angle);
    bearings.forEach(({ n, angle }, i) => {
      const slot = (i + 0.5) * 2 * Math.PI / bearings.length - Math.PI;
      const bearing = (2 * slot + angle) / 3;
      const radius = bearings.length > 28 ? 104 + 15 * (i % 2) : 116;
      n.x = radius * Math.cos(bearing) * 1.8;
      n.y = radius * Math.sin(bearing);
    });
  } else if (nodes.length <= 350) {
    // Bound the force-layout cost. Larger maps retain the deterministic spiral above.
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
  const simulation = nodes.map(({ x, y }) => ({ x, y }));
  let size = { width: 500, height: 290 };
  const chart = svg("svg", {
    viewBox: "-250 -145 500 290",
    role: "group",
    tabindex: 0,
    "aria-label": "星轨图，方向键平移，Tab 进入节点，加减键缩放，Home 复位",
  });
  const g = svg("g", {});
  const edgeLayer = svg("g", { "aria-hidden": "true" });
  const halo = svg("g", { "aria-hidden": "true", "pointer-events": "none", visibility: "hidden" });
  function ring(className: string, width: number) {
    const el = svg("circle", { class: className, "stroke-width": width, "vector-effect": "non-scaling-stroke" });
    el.style.fill = "none";
    el.style.stroke = "var(--teal)";
    return el;
  }
  const focusRing = ring("graph-halo", 1);
  const pulseRing = ring("graph-ring", 1);
  halo.append(focusRing, pulseRing);
  chart.append(g);
  g.append(edgeLayer, halo);

  const caption = document.createElement("span");
  caption.className = mini && article ? "graph-caption is-local" : "graph-caption";
  const currentCaption = mini ? article?.title ?? "" : "";
  caption.textContent = currentCaption;
  const lifetime = new AbortController();
  const listen = { signal: lifetime.signal };
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const panel = host.closest("dialog");
  type GraphNode = (typeof nodes)[number];
  type Line = (typeof lines)[number];
  const incident = new Map<GraphNode, Line[]>();
  for (const line of lines) {
    for (const node of [line.start, line.end]) {
      const connected = incident.get(node);
      if (connected) connected.push(line);
      else incident.set(node, [line]);
    }
    edgeLayer.append(line.el);
  }
  const homes = new Map<GraphNode, Point>();
  const anchors = new Map<GraphNode, SVGAElement>();
  const targets = new Map<Element, GraphNode>();
  const radii = new Map<GraphNode, number>();
  const labels = new Map<GraphNode, { text: SVGTextElement; point: MapLabel }>();
  let neighbours = new Set<GraphNode>();
  let keyboardNode = nodes.find((node) => node.href === current) ?? nodes[0];
  let hovered: GraphNode | undefined;
  let focused: GraphNode | undefined;
  let found: GraphNode | undefined;
  let highlighted: GraphNode | undefined;
  let position = view && [view.x, view.y, view.scale].every(Number.isFinite) && view.scale >= 0.5 && view.scale <= 5
    ? { ...view }
    : homeView;
  let motionFrame = 0;
  let camera: { from: Viewport; to: Viewport; start: number; duration: number } | undefined;
  let settling: { node: GraphNode; from: Point; start: number } | undefined;
  let pulse: { node: GraphNode; start: number } | undefined;
  let suppressClick = false;
  const pointers = new Map<number, Point>();
  let drag: { id: number; pointerType: string; start: Point; origin: Point; node?: GraphNode; moved: boolean } | undefined;
  let pinch: { center: Point; distance: number; view: Viewport } | undefined;

  function paintView(next: Viewport) {
    position = next;
    g.setAttribute("transform", `translate(${next.x} ${next.y}) scale(${next.scale})`);
    if (!mini) {
      // Keep type at the reader's font size, even at five times magnification.
      g.style.setProperty("--label-scale", String(1 / next.scale));
      g.style.setProperty("--point-scale", String(1 / Math.sqrt(next.scale)));
      paintLabels();
      paintHalo();
    }
  }

  function paintLabels() {
    if (!labels.size) return;
    const { width, height } = size;
    const compact = width < 560;
    const obstacles = [compact
      ? { x: width - 156, y: 0, width: 156, height: 66 }
      : { x: width - 72, y: 0, width: 72, height: 158 }];
    if (highlighted) obstacles.push({ x: width * .1, y: height - 76, width: width * .8, height: 76 });
    const visible: MapLabel[] = [];
    for (const [node, { point }] of labels) {
      point.x = width / 2 + position.x + node.x * position.scale;
      point.y = height / 2 + position.y + node.y * position.scale;
      point.radius = radii.get(node)! * Math.sqrt(position.scale) + (node === highlighted ? 6 : 0);
      point.priority = node === highlighted ? Infinity : highlighted && !neighbours.has(node) ? 0 :
        1 + node.degree + (node.href.startsWith(tagRoot) ? 3 : 0);
      visible.push(point);
    }
    const placed = placeMapLabels(visible, size, obstacles, Math.ceil((compact ? 5 : 13) * Math.min(2, position.scale)));
    for (const { text, point } of labels.values()) {
      const label = placed.get(point);
      text.classList.toggle("shown", !!label);
      if (!label) continue;
      text.setAttribute("x", String(label.x));
      text.setAttribute("y", String(label.y));
    }
  }

  function paintLine({ start, end, el }: Line) {
    el.setAttribute("x1", String(start.x));
    el.setAttribute("y1", String(start.y));
    el.setAttribute("x2", String(end.x));
    el.setAttribute("y2", String(end.y));
  }

  function paintNode(node: GraphNode, point: Point) {
    node.x = point.x;
    node.y = point.y;
    anchors.get(node)!.setAttribute("transform", `translate(${node.x} ${node.y})`);
    for (const line of incident.get(node) ?? []) paintLine(line);
    if (node === highlighted) paintHalo();
  }

  function paintHalo(elapsed?: number) {
    if (!highlighted) {
      halo.setAttribute("visibility", "hidden");
      return;
    }
    const { x, y } = highlighted;
    const radius = mini ? radii.get(highlighted)! + 4
      : radii.get(highlighted)! / Math.sqrt(position.scale) + 5 / position.scale;
    halo.setAttribute("visibility", "visible");
    halo.setAttribute("transform", `translate(${x} ${y})`);
    focusRing.setAttribute("r", String(radius));
    focusRing.setAttribute("opacity", drag?.moved ? "0.95" : "0.55");
    if (elapsed === undefined || pulse?.node !== highlighted) {
      pulseRing.setAttribute("opacity", "0");
      return;
    }
    const progress = glide(elapsed, 320);
    pulseRing.setAttribute("r", String(radius + 12 * progress / position.scale));
    pulseRing.setAttribute("opacity", String(0.56 * (1 - progress)));
  }

  function highlight() {
    const active = drag?.moved ? drag.node : hovered ?? focused ?? found;
    if (active === highlighted) return;
    highlighted = active;
    const lit = new Set(active ? incident.get(active) : []);
    neighbours = new Set(active ? [active] : []);
    for (const { start, end } of lit) {
      neighbours.add(start);
      neighbours.add(end);
    }
    for (const line of lines) {
      const isLit = lit.has(line);
      line.el.classList.toggle("lit", isLit);
      line.el.classList.toggle("is-dimmed", Boolean(active) && !isLit);
    }
    for (const [node, anchor] of anchors) {
      anchor.classList.toggle("is-active", node === active);
      anchor.classList.toggle("is-related", neighbours.has(node));
      anchor.classList.toggle("is-dimmed", Boolean(active) && !neighbours.has(node));
    }
    caption.textContent = active?.name ?? currentCaption;
    paintLabels();
    pulse = active && canAnimate() ? { node: active, start: performance.now() } : undefined;
    paintHalo(pulse ? 0 : undefined);
    schedule();
  }

  function canAnimate() {
    return !lifetime.signal.aborted && !reducedMotion.matches && !document.hidden && (!panel || panel.open)
      && chart.isConnected;
  }

  function schedule() {
    if (!motionFrame && (camera || settling || pulse) && canAnimate())
      motionFrame = requestAnimationFrame(advance);
  }

  function advance(now: number) {
    motionFrame = 0;
    if (!canAnimate()) {
      finishMotion();
      return;
    }
    if (camera) {
      const { from, to, start, duration } = camera;
      const t = glide(now - start, duration);
      paintView({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, scale: from.scale + (to.scale - from.scale) * t });
      if (t === 1) camera = undefined;
    }
    if (settling) {
      const { node, from, start } = settling;
      const home = homes.get(node)!;
      const elapsed = now - start;
      const remaining = recoil(elapsed, 360);
      paintNode(node, { x: home.x + (from.x - home.x) * remaining, y: home.y + (from.y - home.y) * remaining });
      if (elapsed >= 360) {
        settling = undefined;
        paintLabels();
      }
    }
    if (pulse) {
      const elapsed = now - pulse.start;
      paintHalo(elapsed);
      if (elapsed >= 320) pulse = undefined;
    }
    schedule();
  }

  function finishMotion() {
    if (motionFrame) cancelAnimationFrame(motionFrame);
    motionFrame = 0;
    if (camera) paintView(camera.to);
    if (settling) paintNode(settling.node, homes.get(settling.node)!);
    camera = settling = pulse = undefined;
    paintHalo();
    paintLabels();
  }

  function travel(to: Viewport, duration: number) {
    camera = undefined;
    if (!canAnimate()) paintView(to);
    else if (position.x !== to.x || position.y !== to.y || position.scale !== to.scale) {
      camera = { from: position, to, start: performance.now(), duration };
      schedule();
    }
  }

  function graphPoint(point: Point): Point | undefined {
    const matrix = chart.getScreenCTM();
    if (!matrix) return;
    const local = new DOMPoint(point.x, point.y).matrixTransform(matrix.inverse());
    if (Number.isFinite(local.x) && Number.isFinite(local.y)) return local;
  }

  function holdNode(node: GraphNode) {
    if (keyboardNode === node) return;
    if (keyboardNode) anchors.get(keyboardNode)?.setAttribute("tabindex", "-1");
    keyboardNode = node;
    anchors.get(node)!.setAttribute("tabindex", "0");
  }

  function reveal(node: GraphNode) {
    const x = position.x + node.x * position.scale;
    const y = position.y + node.y * position.scale;
    if (Math.abs(x) > size.width / 2 - 30 || Math.abs(y) > size.height / 2 - 30)
      travel(centerOn(node, position.scale), 220);
  }

  for (const node of nodes) {
    homes.set(node, { x: node.x, y: node.y });
    const isTag = node.href.startsWith(tagRoot);
    const current = node.href === article?.href;
    const radius = current ? 10 : isTag ? 3.5 : Math.min(9, 5 + node.degree * 0.48);
    radii.set(node, radius);
    const anchor = svg("a", {
      href: node.href,
      tabindex: node === keyboardNode ? 0 : -1,
      "aria-label": node.name,
      "data-router-ignore": "",
      class: current ? "self" : isTag ? "tag" : "node",
      transform: `translate(${node.x} ${node.y})`,
    });
    if (current) anchor.setAttribute("aria-current", "page");
    anchor.append(svg("circle", { r: radius }));
    if (!mini) {
      const label = svg("text", { "text-anchor": "middle", "dominant-baseline": "central", "aria-hidden": "true" });
      labels.set(node, { text: label, point: { x: 0, y: 0, priority: 0, width: 0, radius } });
      anchor.append(svg("path", { d: "M-12 0a12 12 0 1 0 24 0a12 12 0 1 0 -24 0", fill: "transparent" }));
      anchor.append(label);
    }
    anchors.set(node, anchor);
    targets.set(anchor, node);
    g.append(anchor);
  }
  for (const line of lines) paintLine(line);
  host.replaceChildren(chart, caption);
  function resizeChart(initial = false) {
    const width = chart.clientWidth, height = chart.clientHeight;
    if (!width || !height || lifetime.signal.aborted) return;
    const previous = size;
    size = { width, height };
    chart.setAttribute("viewBox", `${-width / 2} ${-height / 2} ${width} ${height}`);
    const fitted = fitConstellation(simulation, size);
    for (const [index, node] of nodes.entries()) {
      homes.set(node, fitted[index]);
      paintNode(node, fitted[index]);
      labels.get(node)!.text.textContent = shortLabel(node.name, width < 560 ? 14 : 24);
    }
    for (const { text, point } of labels.values()) point.width = text.getComputedTextLength();
    paintView(initial ? position : {
      x: position.x * width / previous.width, y: position.y * height / previous.height, scale: position.scale,
    });
  }
  if (!mini) {
    resizeChart(true);
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(() => {
        if (size.width === chart.clientWidth && size.height === chart.clientHeight) return;
        pause();
        resizeChart();
      });
      observer.observe(chart);
      lifetime.signal.addEventListener("abort", () => observer.disconnect(), { once: true });
    }
  }
  paintView(position);

  function nodeAt(target: EventTarget | null) {
    const link = target instanceof Element ? target.closest("a") : null;
    return link ? targets.get(link) : undefined;
  }

  chart.addEventListener("pointerover", (event) => {
    if (drag?.moved || pinch || event.pointerType === "touch") return;
    hovered = nodeAt(event.target);
    highlight();
  }, listen);
  chart.addEventListener("pointerout", (event) => {
    if (drag?.moved || pinch || event.pointerType === "touch") return;
    hovered = nodeAt(event.relatedTarget);
    highlight();
  }, listen);
  chart.addEventListener("focusin", (event) => {
    const node = nodeAt(event.target);
    if (!node || !anchors.get(node)!.matches(":focus-visible")) return;
    hovered = undefined;
    focused = node;
    holdNode(node);
    highlight();
    reveal(node);
  }, listen);
  chart.addEventListener("focusout", () => {
    focused = undefined;
    highlight();
  }, listen);
  chart.addEventListener("dragstart", (event) => event.preventDefault(), listen);
  chart.addEventListener("click", (event) => {
    if (suppressClick && event.detail > 0) {
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const node = nodeAt(event.target);
    if (!node || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onFollow?.({ ...position });
    window.spaNavigate(new URL(node.href, location.origin));
  }, listen);

  chart.addEventListener("wheel", (event) => {
    if ((mini && !event.ctrlKey) || pointers.size || event.deltaY === 0) return;
    const pivot = graphPoint({ x: event.clientX, y: event.clientY });
    if (!pivot) return;
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? chart.clientHeight : 1;
    const delta = Math.min(110, Math.max(-110, event.deltaY * unit));
    const scale = (camera?.to.scale ?? position.scale) * Math.exp(-delta * 0.0025);
    travel(zoomAt(position, scale, pivot), 125);
  }, { ...listen, passive: false });

  function pointerCenter(): Point {
    const [a, b] = pointers.values();
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  function pointerDistance(): number {
    const [a, b] = pointers.values();
    return Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
  }

  function settle(node: GraphNode | undefined, animate: boolean) {
    if (!node) return;
    const home = homes.get(node)!;
    if (node.x === home.x && node.y === home.y) return;
    if (settling) paintNode(settling.node, homes.get(settling.node)!);
    settling = undefined;
    if (animate && canAnimate()) {
      settling = { node, from: { x: node.x, y: node.y }, start: performance.now() };
      schedule();
    } else paintNode(node, home);
  }

  chart.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    if (pointers.size && (event.pointerType !== "touch" || drag?.pointerType !== "touch" || mini)) return;
    camera = undefined;
    const point = { x: event.clientX, y: event.clientY };
    pointers.set(event.pointerId, point);
    if (pointers.size === 2) {
      const center = graphPoint(pointerCenter());
      if (!center) {
        pointers.delete(event.pointerId);
        return;
      }
      settle(drag?.moved ? drag.node : undefined, true);
      drag = undefined;
      pinch = { center, distance: pointerDistance(), view: position };
      suppressClick = true;
      for (const id of pointers.keys()) chart.setPointerCapture(id);
      chart.classList.add("is-dragging");
      hovered = undefined;
      highlight();
      return;
    }
    suppressClick = false;
    const node = nodeAt(event.target);
    if (settling && settling.node === node) settling = undefined;
    drag = {
      id: event.pointerId,
      pointerType: event.pointerType,
      start: point,
      origin: node ? { x: node.x, y: node.y } : position,
      node,
      moved: false,
    };
  }, listen);

  chart.addEventListener("pointermove", (event) => {
    if (!pointers.has(event.pointerId)) return;
    const point = { x: event.clientX, y: event.clientY };
    pointers.set(event.pointerId, point);
    if (pinch) {
      if (pointers.size !== 2) return;
      const center = graphPoint(pointerCenter());
      if (center) paintView(zoomAt(pinch.view, pinch.view.scale * pointerDistance() / pinch.distance, pinch.center, center));
      return;
    }
    if (!drag || drag.id !== event.pointerId) return;
    if (!drag.moved && Math.hypot(point.x - drag.start.x, point.y - drag.start.y) < 6) return;
    const from = graphPoint(drag.start);
    const to = graphPoint(point);
    if (!from || !to) return;
    if (!drag.moved) {
      chart.setPointerCapture(event.pointerId);
      chart.classList.add("is-dragging");
      drag.moved = true;
      suppressClick = true;
      hovered = undefined;
      highlight();
    }
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const { origin, node } = drag;
    if (node) paintNode(node, { x: origin.x + dx / position.scale, y: origin.y + dy / position.scale });
    else paintView({ x: origin.x + dx, y: origin.y + dy, scale: position.scale });
  }, listen);

  function endPointer(event: PointerEvent) {
    if (!pointers.delete(event.pointerId)) return;
    if (pinch && pointers.size) return;
    const released = drag?.node;
    drag = pinch = undefined;
    chart.classList.remove("is-dragging");
    settle(released, event.type === "pointerup");
    highlight();
  }

  window.addEventListener("pointerup", endPointer, listen);
  window.addEventListener("pointercancel", endPointer, listen);
  chart.addEventListener("lostpointercapture", event => {
    // A touch can transfer implicit capture from a child circle to the chart.
    if (event.target === chart) endPointer(event);
  }, listen);

  function reset() {
    if (found) anchors.get(found)!.classList.remove("found");
    found = undefined;
    highlight();
    travel(homeView, 260);
    chart.dispatchEvent(new Event("graph-reset", { bubbles: true }));
  }

  function zoom(direction: 1 | -1) {
    if (pointers.size) return;
    const scale = (camera?.to.scale ?? position.scale) * 1.3 ** direction;
    travel(zoomAt(position, scale, homeView), 180);
  }

  const directions: Record<string, Point> = {
    ArrowLeft: { x: -1, y: 0 },
    ArrowRight: { x: 1, y: 0 },
    ArrowUp: { x: 0, y: -1 },
    ArrowDown: { x: 0, y: 1 },
  };
  chart.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || pointers.size) return;
    const direction = directions[event.key];
    if (direction) {
      const node = nodeAt(event.target);
      if (node) {
        const next = closestInDirection(nodes, node, direction);
        anchors.get(next)!.focus({ preventScroll: true });
      } else {
        const target = camera?.to ?? position;
        travel({ x: target.x - 36 * direction.x, y: target.y - 36 * direction.y, scale: target.scale }, 140);
      }
    } else if (event.key === "+" || event.key === "=") zoom(1);
    else if (event.key === "-") zoom(-1);
    else if (event.key === "Home" || event.key === "0") reset();
    else return;
    event.preventDefault();
  }, listen);

  function pause() {
    const picked = drag?.node;
    drag = pinch = undefined;
    for (const id of pointers.keys()) {
      if (chart.hasPointerCapture(id)) chart.releasePointerCapture(id);
    }
    pointers.clear();
    chart.classList.remove("is-dragging");
    settle(picked, false);
    hovered = focused = undefined;
    highlight();
    finishMotion();
  }

  reducedMotion.addEventListener("change", () => {
    if (reducedMotion.matches) finishMotion();
  }, listen);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) pause();
  }, listen);
  panel?.addEventListener("close", pause, listen);

  function dispose() {
    lifetime.abort();
    pause();
  }
  signal?.addEventListener("abort", dispose, listen);
  if (signal?.aborted) dispose();

  return {
    locate(query, options) {
      const term = query.trim().toLowerCase();
      const next = term ? nodes.find((node) => node.name.toLowerCase().includes(term)) : undefined;
      if (found) anchors.get(found)!.classList.remove("found");
      found = next;
      if (found) {
        anchors.get(found)!.classList.add("found");
        holdNode(found);
      }
      highlight();
      if (options?.recenter !== false) {
        const related = found ? (incident.get(found) ?? []).map(line =>
          homes.get(line.start === found ? line.end : line.start)!) : [];
        travel(found ? focusNeighbourhood(homes.get(found)!, related, size) : homeView, 300);
      }
      return Boolean(found);
    },
    zoom,
    reset,
    dispose,
  };
}
