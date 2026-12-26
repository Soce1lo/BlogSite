import assert from "node:assert/strict";
import test from "node:test";
import type { Article } from "../publisher/site/catalog";
import { previewPosition, previewText } from "../publisher/site/reading-preview";

const page: Article = {
  href: "/demo/n/paper/", title: "纸灯", description: "一盏纸灯的结构。",
  content: "纸灯\n说明\n选材\n纸和竹条\n组装步骤\n先扎支架",
  topic: "", directory: [], series: "", tags: [], links: [], date: "2026-07-01",
};

test("目录预览向内侧展开，窄位置避开屏幕边缘", () => {
  const screen = { width: 1280, height: 800 };
  const card = { width: 376, height: 256 };
  const left = { left: 38, right: 249, top: 340, bottom: 370 };
  const right = { left: 1040, right: 1240, top: 340, bottom: 380 };
  assert.ok(previewPosition(left, card, screen, "left").x > left.right);
  assert.ok(previewPosition(right, card, screen, "right").x + card.width < right.left);
  for (const width of [801, 834, 1440]) {
    for (const x of [0, width / 2, width - 100]) {
      for (const y of [0, 180, 400, 768]) {
        const point = previewPosition({ left: x, right: x + 100, top: y, bottom: y + 32 }, card, { ...screen, width });
        assert.ok(point.x >= 12 && point.x + card.width <= width - 12);
        assert.ok(point.y >= 12 && point.y + card.height <= 788);
      }
    }
  }
});

test("不同章节切换不沿用上次内容，缺失片段与错误编码回退到公开摘要", () => {
  assert.equal(previewText(page, "#" + encodeURIComponent("组装步骤")), "组装步骤\n先扎支架");
  assert.match(previewText(page, "#选材"), /^选材/u);
  for (const hash of ["", "#404", "#%FF"]) assert.equal(previewText(page, hash), page.description);
  assert.match(previewText({ ...page, description: "" }, ""), /^说明/u);
  assert.match(previewText(page, "", true), /^说明/u);
});
