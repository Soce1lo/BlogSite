export interface Point {
  x: number;
  y: number;
}

export interface Viewport extends Point {
  scale: number;
}

export const homeView: Viewport = { x: 0, y: 0, scale: 1 };

export function zoomAt(view: Viewport, scale: number, from: Point, to = from): Viewport {
  const next = Math.min(5, Math.max(0.5, scale));
  const ratio = next / view.scale;
  return { x: to.x - (from.x - view.x) * ratio, y: to.y - (from.y - view.y) * ratio, scale: next };
}

export function centerOn(point: Point, scale: number): Viewport {
  return { x: -point.x * scale, y: -point.y * scale, scale };
}

export function glide(elapsed: number, duration: number): number {
  const progress = Math.min(1, Math.max(0, elapsed / duration));
  return 1 - (1 - progress) ** 3;
}

export function recoil(elapsed: number, duration: number): number {
  if (elapsed >= duration) return 0;
  const progress = Math.max(0, elapsed / duration);
  return (1 - progress) ** 2 * Math.cos(progress * Math.PI * 1.35);
}

export function closestInDirection<T extends Point>(points: T[], current: T, direction: Point): T {
  let best = current;
  let bestDistance = Infinity;
  for (const point of points) {
    const dx = point.x - current.x;
    const dy = point.y - current.y;
    const forward = dx * direction.x + dy * direction.y;
    if (forward <= 0) continue;
    const across = dx * direction.y - dy * direction.x;
    const distance = Math.hypot(forward, across * 2);
    if (distance < bestDistance) {
      best = point;
      bestDistance = distance;
    }
  }
  return best;
}
