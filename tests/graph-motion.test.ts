import assert from "node:assert/strict";
import test from "node:test";
import { centerOn, closestInDirection, glide, homeView, recoil, zoomAt } from "../publisher/site/graph-motion";

test("zoom retains the world point under the pointer throughout the camera transition", () => {
  const before = { x: 37, y: -12, scale: 1.7 };
  const cursor = { x: -152, y: 84 };
  const after = zoomAt(before, 3.2, cursor);
  const world = { x: (cursor.x - before.x) / before.scale, y: (cursor.y - before.y) / before.scale };

  for (const t of [0, glide(24, 125), glide(90, 125), 1]) {
    const scale = before.scale + (after.scale - before.scale) * t;
    const x = before.x + (after.x - before.x) * t + world.x * scale;
    const y = before.y + (after.y - before.y) * t + world.y * scale;
    assert.ok(Math.abs(x - cursor.x) < 1e-9);
    assert.ok(Math.abs(y - cursor.y) < 1e-9);
  }
});

test("pinch follows the moving midpoint, including at both zoom limits", () => {
  const from = { x: -30, y: 10 };
  const to = { x: 40, y: -15 };
  const max = zoomAt(homeView, 50, from, to);
  const min = zoomAt(homeView, 0.01, from, to);
  assert.deepEqual(max, { x: 190, y: -65, scale: 5 });
  assert.deepEqual(min, { x: 55, y: -20, scale: 0.5 });
  assert.deepEqual(zoomAt(max, 50, from), max);
});

test("search centers the world point and reset returns to the overview", () => {
  assert.deepEqual(centerOn({ x: 60, y: -23 }, 2), { x: -120, y: 46, scale: 2 });
  assert.deepEqual(homeView, { x: 0, y: 0, scale: 1 });
});

test("camera easing and node recoil have finite bounds and settle exactly", () => {
  assert.equal(glide(-1, 260), 0);
  assert.equal(glide(410, 260), 1);
  assert.equal(recoil(0, 360), 1);
  assert.equal(recoil(720, 360), 0);
  assert.ok(recoil(180, 360) < 0, "The node briefly passes its rest position");
  for (let elapsed = 0; elapsed <= 360; elapsed += 5) {
    const offset = recoil(elapsed, 360);
    assert.ok(offset <= 1 && offset > -0.17, "Overshoot stays below 17% of the drag distance");
  }
});

test("arrow keys prefer nearby aligned nodes and stay put at an edge", () => {
  const origin = { x: 0, y: 0 };
  const upper = { x: -3, y: -20 };
  const right = { x: 40, y: 3 };
  const diagonal = { x: 24, y: 36 };
  const points = [origin, upper, right, diagonal];
  assert.equal(closestInDirection(points, origin, { x: 1, y: 0 }), right);
  assert.equal(closestInDirection(points, origin, { x: 0, y: -1 }), upper);
  assert.equal(closestInDirection(points, right, { x: 1, y: 0 }), right);
});
