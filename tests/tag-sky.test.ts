import assert from "node:assert/strict";
import test from "node:test";
import { layoutTagSky } from "../publisher/site/tag-sky";

const tags = Array.from({ length: 59 }, (_, index) => ({
  width: 48 + (index * 23) % 90,
  height: index % 4 === 0 ? 36 : 32,
  count: index % 11 + 1,
}));

function checkPositions(width: number, items: typeof tags) {
  const layout = layoutTagSky(width, items);
  assert.ok(layout, `Expected a star cluster at ${width}px for ${items.length} labels`);
  assert.equal(layout.positions.length, items.length);
  assert.ok(layout.height <= 640);
  const boxes = layout.positions.map((point, index) => ({ ...point, ...items[index] }));
  for (const [index, box] of boxes.entries()) {
    assert.ok(box.x >= 12 && box.y >= 12);
    assert.ok(box.x + box.width <= width - 12);
    assert.ok(box.y + box.height <= layout.height - 12);
    for (const other of boxes.slice(0, index)) {
      assert.ok(box.x + box.width + 10 <= other.x || other.x + other.width + 10 <= box.x ||
        box.y + box.height + 10 <= other.y || other.y + other.height + 10 <= box.y);
    }
  }
  return layout;
}

test("tag sky fits 59 measured labels with breathing room at wide and compact widths", () => {
  for (const width of [620, 740, 900, 1160]) checkPositions(width, tags);
});

test("tag sky accepts up to 80 visible labels and keeps multiline measurements bounded", () => {
  const labels = Array.from({ length: 80 }, (_, index) => ({
    width: 58 + (index * 17) % 42,
    height: index % 5 === 0 ? 52 : 32,
    count: index % 9 + 1,
  }));
  checkPositions(900, labels);
});

test("tag sky deterministically puts a higher-count label at the main center", () => {
  const labels = Array.from({ length: 22 }, () => ({ width: 86, height: 32, count: 1 }));
  labels[18].count = 12;
  const layout = checkPositions(900, labels);
  assert.deepEqual(layoutTagSky(900, labels), layout);
  const first = layout.positions[18];
  assert.ok(Math.abs(first.x + labels[18].width / 2 - 900 * 0.49) <= 1);
  const coveredWidth = Math.max(...layout.positions.map(({ x }) => x)) - Math.min(...layout.positions.map(({ x }) => x));
  assert.ok(coveredWidth > 900 / 2);
});

test("tag sky declines narrow containers, excessive counts, and unplaceable labels", () => {
  assert.equal(layoutTagSky(619, tags), null);
  assert.equal(layoutTagSky(900, []), null);
  assert.equal(layoutTagSky(900, Array.from({ length: 81 }, () => tags[0])), null);
  assert.equal(layoutTagSky(900, [{ width: 880, height: 32, count: 1 }]), null);
  assert.equal(layoutTagSky(620, Array.from({ length: 48 }, () => ({ width: 400, height: 40, count: 1 }))), null);
});
