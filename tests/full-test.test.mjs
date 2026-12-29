import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { collectResults, markdown, testFiles } from "../scripts/full-test-report.mjs";

const root = "/fixture";
const first = "11111111-1111-1111-1111-111111111111", second = "22222222-2222-2222-2222-222222222222";
const run = (attempt, id) => ({ type: "test:diagnostic", data: { file: path.join(root, files[3]),
  message: "blogsite-browser-run " + attempt + " " + id } });
const cases = [
  ["tests/desktop-guard.test.mjs", "可控的合成 Node 子树"],
  ["tests/publisher-device-install.test.ts", "macOS 离线安装"],
  ["tests/publisher-backup.test.ts", "真实本机 restic"],
  ["tests/quartz/delivery.test.ts", "真实 Chromium"],
  ["tests/quartz/delivery.test.ts", "嵌套项"],
];
const files = [...new Set(cases.map(([file]) => file))];
const counts = tests => ({ tests, passed: tests, failed: 0, cancelled: 0, skipped: 0, todo: 0 });

function sample(change = () => {}) {
  const events = cases.map(([file, name]) => ({ type: "test:pass",
    data: { file: path.join(root, file), name, details: { type: "test" } } }));
  events.push({ type: "test:diagnostic", data: { file: path.join(root, files[3]), message: "blogsite-browser-owner 123" } });
  events.push(run(1, first));
  for (const file of files) events.push({ type: "test:summary", data: {
    file: path.join(root, file), success: true, counts: counts(file === files[3] ? 2 : 1), duration_ms: 10,
  } });
  events.push({ type: "test:summary", data: { success: true, counts: counts(cases.length), duration_ms: 60 } });
  change(events);
  const stream = collectResults(root, files);
  events.forEach(stream.observe);
  return stream.finish();
}

test("完整测试从 tests 递归发现新用例，排除非测试文件，不依赖固定数量", async t => {
  const folder = await mkdtemp(path.join(tmpdir(), "blogsite-test-list-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await mkdir(path.join(folder, "tests/quartz/new"), { recursive: true });
  for (const name of ["tests/a.test.mjs", "tests/quartz/new/b.test.ts", "tests/helper.ts", "outside.test.ts"]) {
    await writeFile(path.join(folder, name), "");
  }
  assert.deepEqual(await testFiles(folder), ["tests/a.test.mjs", "tests/quartz/new/b.test.ts"]);
});

test("单次原生事件流按逐文件和全局统计核对嵌套项，报告包含必要用例", () => {
  const result = sample();
  assert.deepEqual(result.issues, []);
  assert.equal(result.owner, 123);
  assert.equal(result.counts.tests, 5);
  assert.deepEqual(result.results.map(r => r.file), files);
  assert.ok(result.checks.every(c => c.passed));
  const report = markdown({ ...result, passed: true, files, tapSha256: "a".repeat(64) });
  assert.match(report, /\| 5 \| 5 \| 0 \| 0 \| 0 \| 0 \|/u);
  assert.match(report, /complete\.tap/u);
});

test("退出成功仍拒绝跳过、待办、取消、失败和缺失的必要用例", () => {
  for (const key of ["failed", "skipped", "cancelled", "todo"]) {
    assert.ok(sample(e => { e.at(-1).data.counts[key] = 1; }).issues.length);
    assert.ok(sample(e => { e.at(-2).data.counts[key] = 1; }).issues.length);
  }
  for (const key of ["skip", "todo"]) {
    assert.ok(sample(e => { e[4].data[key] = true; }).issues.length);
  }
  assert.ok(sample(e => { e[4].type = "test:fail"; }).issues.length);
  assert.ok(sample(e => { e[2].data.name = "另一个成功用例"; }).issues.length);
});

test("丢失或重复的摘要、文件遗漏、计数冲突及浏览器归属不清均失败", () => {
  for (const change of [
    e => e.pop(), e => e.push(e.at(-1)), e => e.splice(-2, 1), e => e.push(e.at(-2)),
    e => e.splice(4, 1), e => { e.at(-1).data.counts = counts(4); },
    e => { e.at(-2).data.counts = counts(0); }, e => { e.at(-1).data.success = false; },
    e => { e.at(-2).data.file = "/fixture/tests/other.test.ts"; },
    e => e.splice(5, 1), e => e.push(e[5]), e => { e[5].data.file = "/fixture/tests/unrelated.test.ts"; },
  ]) assert.ok(sample(change).issues.length);
});

test("预检未通过时报告明确写明没有统计，不引用不存在的 TAP 日志", () => {
  const report = markdown({ passed: false, files: [], issues: ["缺少运行条件"] });
  assert.match(report, /未通过/u);
  assert.match(report, /缺少运行条件/u);
  assert.match(report, /未取得完整测试统计/u);
  assert.doesNotMatch(report, /complete\.tap|undefined|NaN/u);
});

test("完整验收只接收本次浏览器用例上报的一至两个不同运行号", () => {
  assert.deepEqual(sample().browserRuns, [first]);
  const retried = sample(events => events.splice(7, 0, run(2, second)));
  assert.deepEqual(retried.browserRuns, [first, second]);
  assert.deepEqual(retried.issues, []);
  for (const update of [
    events => events.splice(6, 1), events => events.splice(6, 1, run(2, second)),
    events => events.splice(7, 0, run(2, first)), events => events.splice(7, 0, run(1, second)),
    events => events.splice(7, 0, run(2, second), run(2, first)),
    events => { events[6].data.file = "/fixture/tests/other.test.ts"; },
  ]) assert.ok(sample(update).issues.length);
});
