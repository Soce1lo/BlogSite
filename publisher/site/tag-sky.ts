interface TagSize {
  width: number;
  height: number;
  count: number;
}

interface TagPosition extends TagSize {
  x: number;
  y: number;
}

const minWidth = 620;
const maxTags = 80;
const edge = 12;
const gap = 10;
const angleStep = Math.PI * (3 - Math.sqrt(5));

function placeTags(width: number, height: number, tags: readonly TagSize[], order: readonly number[]) {
  const positions: TagPosition[] = [];
  const placed: TagPosition[] = [];
  const clusters = tags.length < 15 ? [[0.5, 0.5]] : [[0.49, 0.43], [0.22, 0.57], [0.77, 0.48]];

  for (const [rank, index] of order.entries()) {
    const tag = tags[index];
    const [originX, originY] = clusters[rank % clusters.length];
    const angle = rank * angleStep;
    const radius = rank < clusters.length ? 0 : 13 * Math.sqrt(rank);
    const targetX = Math.round(width * originX - tag.width / 2 + Math.cos(angle) * radius * 1.4);
    const targetY = Math.round(height * originY - tag.height / 2 + Math.sin(angle) * radius);
    const maxX = width - edge - tag.width;
    const maxY = height - edge - tag.height;
    let position: TagPosition | undefined;
    let bestDistance = Infinity;

    // Between these rows the same labels block the same horizontal intervals.
    const rows = new Set([targetY, edge, maxY, ...placed.flatMap((other) => [
      other.y - gap - tag.height, other.y + other.height + gap,
    ])]);
    for (const y of rows) {
      if (y < edge || y > maxY || (y - targetY) ** 2 >= bestDistance) continue;
      let start = edge;
      const tryGap = (end: number) => {
        if (end < start) return;
        const x = Math.min(end, Math.max(start, targetX));
        const distance = ((x - targetX) / 1.4) ** 2 + (y - targetY) ** 2;
        if (distance >= bestDistance) return;
        bestDistance = distance;
        position = { ...tag, x, y };
      };

      for (const other of placed) {
        if (y >= other.y + other.height + gap || y + tag.height + gap <= other.y) continue;
        tryGap(Math.min(maxX, other.x - tag.width - gap));
        start = Math.max(start, other.x + other.width + gap);
        if (start > maxX) break;
      }
      tryGap(maxX);
    }

    if (!position) return null;
    positions[index] = position;
    placed.push(position);
    placed.sort((a, b) => a.x - b.x);
  }

  const top = Math.min(...placed.map((tag) => tag.y)) - edge;
  return {
    height: Math.max(...placed.map((tag) => tag.y + tag.height)) + edge - top,
    positions: positions.map(({ x, y }) => ({ x, y: y - top })),
  };
}

export function layoutTagSky(width: number, tags: readonly TagSize[]) {
  if (!Number.isFinite(width) || width < minWidth || tags.length < 1 || tags.length > maxTags) return null;
  const maxHeight = Math.round(Math.min(640, width * 0.75 + 145));
  if (tags.some((tag) => !Number.isFinite(tag.width) || !Number.isFinite(tag.height) ||
    tag.width <= 0 || tag.height <= 0 || tag.width > width - 2 * edge || tag.height > maxHeight - 2 * edge)) return null;

  const order = tags.map((_, index) => index).sort((a, b) => tags[b].count - tags[a].count || a - b);
  const area = tags.reduce((total, tag) => total + (tag.width + gap) * (tag.height + gap), 0);
  if (area > (width - 2 * edge + gap) * (maxHeight - 2 * edge + gap)) return null;
  const startHeight = Math.min(maxHeight, Math.max(220, Math.ceil(area / (0.65 * width))));

  for (let height = startHeight; ; height = Math.min(maxHeight, height + 64)) {
    const layout = placeTags(width, height, tags, order);
    if (layout || height === maxHeight) return layout;
  }
}

function drawChart(chart: SVGSVGElement, width: number, height: number) {
  const doc = chart.ownerDocument;
  const ns = "http://www.w3.org/2000/svg";
  chart.setAttribute("viewBox", `0 0 ${width} ${height}`);
  const lines = doc.createElementNS(ns, "path");
  const strokes = [
    [[0.06, 0.63], [0.17, 0.31], [0.30, 0.44], [0.39, 0.22]],
    [[0.39, 0.74], [0.51, 0.55], [0.63, 0.75], [0.72, 0.50]],
    [[0.70, 0.23], [0.80, 0.33], [0.91, 0.27], [0.95, 0.59]],
  ];
  const point = ([x, y]: number[]) => [Math.round(x * width), Math.round(y * height)];
  lines.setAttribute("d", strokes.map((stroke) => `M ${stroke.map((xy) => point(xy).join(" ")).join(" L ")}`).join(" "));
  lines.setAttribute("stroke", "currentColor");
  lines.setAttribute("stroke-opacity", "0.40");
  lines.setAttribute("fill", "none");
  const dots = [...strokes.flat(), ...Array.from({ length: 25 }, (_, i) => [
    0.05 + 0.90 * ((0.17 + i * 0.618) % 1),
    0.08 + 0.84 * ((0.31 + i * 0.377) % 1),
  ])].map((xy, i) => {
    const circle = doc.createElementNS(ns, "circle");
    const [x, y] = point(xy);
    circle.setAttribute("cx", String(x));
    circle.setAttribute("cy", String(y));
    circle.setAttribute("r", i % 5 === 0 ? "1.7" : "1");
    circle.setAttribute("fill", "currentColor");
    circle.setAttribute("opacity", i % 3 === 0 ? "0.85" : "0.5");
    return circle;
  });
  chart.replaceChildren(lines, ...dots);
}

export function attachTagSky(host: HTMLElement, signal: AbortSignal): void {
  const view = host.ownerDocument.defaultView;
  if (!view || signal.aborted || typeof ResizeObserver !== "function") return;

  const chart = host.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "svg");
  chart.classList.add("nebula-chart");
  chart.setAttribute("aria-hidden", "true");
  chart.setAttribute("focusable", "false");
  Object.assign(chart.style, {
    position: "absolute", inset: "0", width: "100%", height: "100%", pointerEvents: "none", opacity: "0.28",
  });
  let frame: number | undefined;
  let positioned: HTMLAnchorElement[] = [];
  let measuredWidth = 0;
  let measuredTags: Array<TagSize & { link: HTMLAnchorElement }> = [];
  const observedLinks = new Set<HTMLAnchorElement>();

  function clear() {
    for (const link of positioned) {
      link.style.removeProperty("--nebula-x");
      link.style.removeProperty("--nebula-y");
    }
    positioned = [];
    host.classList.remove("nebula-laid-out");
    host.style.removeProperty("--nebula-height");
    chart.remove();
  }

  function update() {
    frame = undefined;
    const width = host.clientWidth;
    const eligible = width >= minWidth && !host.hidden && !host.classList.contains("filtering");
    const links = eligible ? Array.from(host.querySelectorAll<HTMLAnchorElement>(":scope > a:not([hidden])")) : [];
    const visibleLinks = links.length <= maxTags ? links : [];
    const nextLinks = new Set(visibleLinks);
    for (const link of observedLinks) {
      if (nextLinks.has(link)) continue;
      observer.unobserve(link);
      observedLinks.delete(link);
    }
    const tags = visibleLinks.flatMap((link) => {
      if (!observedLinks.has(link)) {
        observedLinks.add(link);
        observer.observe(link, { box: "border-box" });
      }
      const box = link.getBoundingClientRect();
      if (!box.width || !box.height) return [];
      return [{ link, width: Math.ceil(box.width), height: Math.ceil(box.height), count: Number(link.dataset.count) || 1 }];
    });
    if (width === measuredWidth && tags.length === measuredTags.length && tags.every((tag, i) =>
      tag.link === measuredTags[i].link && tag.width === measuredTags[i].width &&
      tag.height === measuredTags[i].height && tag.count === measuredTags[i].count)) return;
    measuredWidth = width;
    measuredTags = tags;

    const layout = layoutTagSky(width, tags);
    clear();
    if (!layout) return;
    positioned = tags.map(({ link }, i) => {
      const { x, y } = layout.positions[i];
      link.style.setProperty("--nebula-x", `${x}px`);
      link.style.setProperty("--nebula-y", `${y}px`);
      return link;
    });
    host.style.setProperty("--nebula-height", `${layout.height}px`);
    drawChart(chart, width, layout.height);
    host.append(chart);
    host.classList.add("nebula-laid-out");
  }

  const schedule = () => {
    if (frame === undefined && !signal.aborted) frame = view.requestAnimationFrame(update);
  };
  const observer = new ResizeObserver(schedule);
  observer.observe(host);
  host.addEventListener("taglayout", schedule, { signal });
  host.ownerDocument.fonts?.addEventListener("loadingdone", schedule, { signal });
  signal.addEventListener("abort", () => {
    observer.disconnect();
    if (frame !== undefined) view.cancelAnimationFrame(frame);
    clear();
  }, { once: true });
  schedule();
}
