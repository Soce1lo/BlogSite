import { centerOn, type Point } from "./graph-motion";

export interface MapSize { width: number; height: number }
type Box = Point & MapSize;

// Keep a search result centred without pushing the related nodes behind the
// toolbar or off the edges of a portrait viewport.
export function focusNeighbourhood(target: Point, related: Point[], { width, height }: MapSize) {
  const x = Math.max(1, width / 2 - (width < 560 ? 26 : 84));
  const y = Math.max(1, height / 2 - 80);
  let scale = 2;
  for (const point of related) {
    scale = Math.min(scale, x / Math.abs(point.x - target.x), y / Math.abs(point.y - target.y));
  }
  return centerOn(target, Math.max(.5, scale));
}

// The same topology should use a tall phone and a wide desktop equally well.
// Keep the simulation's bearings, then relax only nodes that crowd each other.
export function fitConstellation(source: readonly Point[], size: MapSize) {
  const { width, height } = size;
  const extentX = Math.max(1, ...source.map(p => Math.abs(p.x)));
  const extentY = Math.max(1, ...source.map(p => Math.abs(p.y)));
  const halfX = Math.max(1, width / 2 - Math.min(74, width * .095));
  const halfY = Math.max(1, height / 2 - Math.min(66, height * .14));
  const points = source.map(({ x, y }) => ({ x: x / extentX * halfX, y: y / extentY * halfY }));
  if (points.length > 350) return points;
  const gap = Math.min(36, Math.sqrt(width * height / Math.max(1, points.length)) * .68);
  for (let pass = 0; pass < 24; pass++) {
    let adjusted = false;
    for (const [i, a] of points.entries()) {
      for (let j = 0; j < i; j++) {
        const b = points[j];
        const x = a.x - b.x, y = a.y - b.y;
        const distance = Math.sqrt(x * x + y * y);
        if (distance >= gap - .05) continue;
        const delta = (gap - distance) / 2;
        const dx = distance ? x * delta / distance : delta;
        const dy = distance ? y * delta / distance : 0;
        a.x = Math.min(halfX, Math.max(-halfX, a.x + dx));
        a.y = Math.min(halfY, Math.max(-halfY, a.y + dy));
        b.x = Math.min(halfX, Math.max(-halfX, b.x - dx));
        b.y = Math.min(halfY, Math.max(-halfY, b.y - dy));
        adjusted = true;
      }
    }
    if (!adjusted) break;
  }
  return points;
}

export function shortLabel(name: string, limit: number) {
  let units = 0;
  let label = "";
  for (const char of name.trim().replace(/\s+/gu, " ")) {
    units += char.codePointAt(0)! > 255 ? 2 : 1;
    if (units > limit) return label.trimEnd() + "…";
    label += char;
  }
  return label;
}

export interface MapLabel extends Point {
  width: number;
  radius: number;
  priority: number;
}

// Coordinates and text widths are in screen pixels. Never let a zoomed label
// cover another name, a node, the caption, or the view controls.
export function placeMapLabels(candidates: MapLabel[], size: MapSize, reserved: Box[], limit: number) {
  const occupied: Box[] = [...reserved];
  const background: Box[] = [];
  const chosen = new Map<MapLabel, Point>();
  for (const point of candidates) {
    const r = point.radius + 3;
    const area = point.priority ? occupied : background;
    area.push({ x: point.x - r, y: point.y - r, width: r * 2, height: r * 2 });
  }
  const sorted = candidates.filter(p => p.priority > 0 && p.width > 0 &&
    p.x >= 0 && p.x <= size.width && p.y >= 0 && p.y <= size.height).sort((a, b) => b.priority - a.priority);
  for (const point of sorted.slice(0, 100)) {
    const width = point.width + 10, height = 22, gap = point.radius + 5;
    const dy = gap + height / 2, dx = gap + width / 2;
    const offset = width * .32;
    const anchors = [[0, -dy], [0, dy], [dx, 0], [-dx, 0],
      [-offset, -dy], [offset, -dy], [-offset, dy], [offset, dy]];
    let best: Point | undefined;
    let penalty = Infinity;
    for (const [x, y] of anchors) {
      const left = point.x + x - width / 2;
      const top = point.y + y - height / 2;
      if (left < 6 || top < 6 || left + width > size.width - 6 || top + height > size.height - 6) continue;
      const overlaps = (b: Box) =>
        left < b.x + b.width && left + width > b.x && top < b.y + b.height && top + height > b.y;
      if (occupied.some(overlaps)) continue;
      // During focus the faint context remains behind the text halo. Choose
      // whichever valid slot obscures the fewest of those background marks.
      let cost = 0;
      for (const b of background) if (overlaps(b)) cost++;
      if (cost < penalty) {
        penalty = cost;
        best = { x, y };
        if (!cost) break;
      }
    }
    if (!best) continue;
    occupied.push({ x: point.x + best.x - width / 2, y: point.y + best.y - height / 2, width, height });
    chosen.set(point, best);
    if (chosen.size >= limit) break;
  }
  return chosen;
}
