import { readdir } from "node:fs/promises";
import path from "node:path";

// Keep optional work visible even if a whole test is accidentally removed.
const required = [
  ["tests/desktop-guard.test.mjs", "可控的合成 Node 子树"],
  ["tests/publisher-device-install.test.ts", "macOS 离线安装"],
  ["tests/publisher-backup.test.ts", "真实本机 restic"],
  ["tests/quartz/delivery.test.ts", "真实 Chromium"],
];

export async function testFiles(root) {
  const entries = await readdir(path.join(root, "tests"), { recursive: true, withFileTypes: true });
  return entries.filter(e => e.isFile() && /\.test\.(?:[cm]?[jt]s|[jt]sx)$/u.test(e.name))
    .map(e => path.relative(root, path.join(e.parentPath, e.name))).sort();
}

const complete = ({ success, counts: c }) => success === true && c.tests > 0 && c.tests === c.passed &&
  c.failed === 0 && c.cancelled === 0 && c.skipped === 0 && c.todo === 0;

// Node also emits test:pass for skipped and TODO items. Check the native
// per-file summaries and the single final summary, including nested tests.
export function collectResults(root, files) {
  const byFile = new Map();
  const issues = new Set();
  const passed = new Set();
  const owners = [], browserRuns = [];
  let total, cases = 0;

  function observe({ type, data }) {
    const file = data.file && path.relative(root, data.file);
    if (type === "test:diagnostic" && file === "tests/quartz/delivery.test.ts") {
      const match = /^blogsite-browser-owner ([1-9]\d*)$/u.exec(data.message);
      if (match) owners.push(Number(match[1]));
      const run = /^blogsite-browser-run ([12]) ([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/u.exec(data.message);
      if (run) {
        if (Number(run[1]) !== browserRuns.length + 1 || browserRuns.includes(run[2])) issues.add("浏览器尝试次序或运行号异常");
        browserRuns.push(run[2]);
      }
    }
    if (type === "test:pass" || type === "test:fail") {
      if (data.details.type === "suite") return;
      cases++;
      if (type === "test:fail" || data.skip || data.todo) issues.add("存在失败、跳过或待办用例");
      else if (required.some(([source, name]) => source === file && data.name.startsWith(name))) passed.add(file);
    }
    if (type !== "test:summary") return;
    if (file === undefined) {
      if (total) issues.add("出现多份全局统计");
      total = data;
    } else {
      if (byFile.has(file) || !files.includes(file)) issues.add("文件统计重复或超出清单");
      byFile.set(file, data);
    }
  }

  function finish() {
    const results = files.map(file => {
      const record = byFile.get(file);
      if (!record || !complete(record)) issues.add("文件未完整通过 " + file);
      return { file, counts: record?.counts, durationMs: record?.duration_ms };
    });
    const sum = results.reduce((n, r) => n + (r.counts?.tests ?? 0), 0);
    if (!total || !complete(total) || cases !== total.counts.tests || sum !== cases) {
      issues.add("全局统计未全通过或与逐项、逐文件统计不符");
    }
    const checks = required.map(([file, name]) => ({ file, name, passed: passed.has(file) }));
    for (const check of checks) if (!check.passed) issues.add("缺少必要用例 " + check.name);
    if (owners.length !== 1) issues.add("无法确认唯一的浏览器测试进程");
    if (!browserRuns.length || browserRuns.length > 2) issues.add("无法确认本轮浏览器运行号");
    return { results, checks, browserRuns, counts: total?.counts, durationMs: total?.duration_ms,
      owner: owners.length === 1 ? owners[0] : undefined, issues: [...issues] };
  }
  return { observe, finish };
}

export function markdown(report) {
  const { counts, desktop, issues, git } = report;
  const environment = [report.platform, report.node && "Node " + report.node, report.quartz && "Quartz " + report.quartz]
    .filter(Boolean).join(" · ");
  const lines = [
    "# BlogSite 完整测试验收", "",
    "**" + (report.passed ? "通过" : "未通过") + "**", "",
    "- 开始时间 " + (report.startedAt ?? "未记录"),
    "- 结束时间 " + (report.endedAt ?? "未记录"),
    "- 源码 " + (git ? "`" + git.head + "`" + (git.dirty ? "（含本地修改）" : "（工作区干净）") : "未确认"),
    "- 环境 " + (environment || "未确认"),
    "- 测试文件 " + report.files.length + " 个",
  ];
  if (counts) lines.push("", "| 总数 | 通过 | 失败 | 跳过 | 取消 | 待办 |", "| ---: | ---: | ---: | ---: | ---: | ---: |",
    "| " + [counts.tests, counts.passed, counts.failed, counts.skipped, counts.cancelled, counts.todo].join(" | ") + " |",
    "", "单次串行执行，统计含嵌套子用例。运行耗时 " + (report.durationMs / 1000).toFixed(2) + " 秒。");
  else lines.push("", "未取得完整测试统计。");
  if (issues.length) lines.push("", "## 未通过原因", "", ...issues.map(s => "- " + s));
  if (report.checks) lines.push("", "## 必跑用例", "", ...report.checks.map(c => "- " + c.name + (c.passed ? "　通过" : "　未通过")));
  if (desktop) lines.push("", "## 隔离浏览器", "",
    "- 运行号 `" + desktop.runId + "`",
    "- 已核对 " + desktop.processes + " 个进程的退出记录及控制管道释放",
    "- 第三方事件 " + desktop.thirdPartyEvents + "，告警 " + desktop.warnings);
  if (desktop?.previous) lines.push("- 首次尝试 `" + desktop.previous.runId + "` 失败，" + desktop.previous.reason +
    "，已核对回收后重试一次");
  lines.push("", "[结构化报告](summary.json)");
  if (report.tapSha256) lines.push("", "[本次 TAP 日志](complete.tap)", "", "SHA-256 `" + report.tapSha256 + "`");
  return lines.join("\n") + "\n";
}
