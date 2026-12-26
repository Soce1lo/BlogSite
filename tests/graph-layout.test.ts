import assert from "node:assert/strict";
import test from "node:test";
import { fitConstellation, focusNeighbourhood, placeMapLabels, shortLabel } from "../publisher/site/graph-layout";

test("手机搜索会给相邻节点留出工具栏和标题边距，桌面可放大到两倍", () => {
  const target = { x: -20, y: 16 };
  const neighbours = [{ x: 60, y: -90 }, { x: -50, y: 54 }];
  const phone = focusNeighbourhood(target, neighbours, { width: 324, height: 480 });
  assert.ok(phone.scale > 1 && phone.scale < 2);
  assert.equal(phone.x + target.x * phone.scale, 0);
  assert.equal(phone.y + target.y * phone.scale, 0);
  for (const n of neighbours) {
    assert.ok(Math.abs(phone.x + n.x * phone.scale) <= 136);
    assert.ok(Math.abs(phone.y + n.y * phone.scale) <= 160);
  }
  assert.equal(focusNeighbourhood(target, neighbours, { width: 1156, height: 586 }).scale, 2);
});

test("星轨图按容器长宽布点，避开原本叠放的节点，重复打开仍可定位", () => {
  const source = [{ x: -45, y: -70 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 45, y: 70 }];
  for (const size of [{ width: 1120, height: 580 }, { width: 696, height: 700 }, { width: 336, height: 482 }]) {
    const points = fitConstellation(source, size);
    assert.deepEqual(points, fitConstellation(source, size));
    assert.ok(points[2].x - points[1].x > 24);
    assert.ok(points[3].x - points[0].x > size.width * .8);
    assert.ok(points[3].y - points[0].y > size.height * .7);
    assert.ok(points.every(p => Math.abs(p.x) < size.width / 2 && Math.abs(p.y) < size.height / 2));
  }
  assert.deepEqual(source[1], source[2]);
});

test("名称按优先级留出星点和按钮的位置，超出视口的星点不贴标签", () => {
  const point = (x: number, y: number, priority: number) => ({ x, y, priority, radius: 5, width: 62 });
  const first = point(160, 80, 4), second = point(157, 119, 3), offscreen = point(-4, 100, 10);
  const buttons = { x: 110, y: 0, width: 100, height: 60 };
  const labels = placeMapLabels([second, first, offscreen], { width: 320, height: 230 }, [buttons], 1);
  assert.equal(labels.size, 1);
  assert.deepEqual(labels.get(first), { x: 46, y: 0 });
});

test("图中短标题保留中英文并按字符边界截取，原名供无障碍和全文提示", () => {
  assert.equal(shortLabel("  星轨   图谱 ", 10), "星轨 图谱");
  assert.equal(shortLabel("A🚀星图", 3), "A🚀…");
  assert.equal(shortLabel("STM32 外设调试", 9), "STM32 外…");
});

test("密集手机图中背景星点不挤掉已选节点的名字，工具栏仍须避让", () => {
  const target = { x: 120, y: 80, width: 98, radius: 10, priority: 100 };
  const faint = Array.from({ length: 40 }, (_, i) => ({
    x: 20 + (i % 8) * 30, y: 20 + Math.floor(i / 8) * 30, width: 30, radius: 4, priority: 0,
  }));
  const labels = placeMapLabels([target, ...faint], { width: 240, height: 180 },
    [{ x: 0, y: 0, width: 240, height: 62 }], 5);
  assert.equal(labels.size, 1);
  assert.ok(labels.get(target)!.y > 0);
});
