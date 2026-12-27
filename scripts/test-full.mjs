import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, createWriteStream } from "node:fs";
import { access, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { run } from "node:test";
import { tap } from "node:test/reporters";
import { fileURLToPath } from "node:url";
import quartz from "../publisher/quartz-version.json" with { type: "json" };
import { browserExecutable } from "../publisher/v2/desktop-pipe.mjs";
import { desktopRoot, DesktopStop, offlineBrowserEvidence, requireIdleDesktop } from "../publisher/v2/desktop-state.mjs";
import { processSnapshot } from "../publisher/v2/desktop-processes.mjs";
import { nodeVersion } from "../publisher/v2/install-integrity.mjs";
import { collectResults, markdown, testFiles } from "./full-test-report.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
process.chdir(root);
process.umask(0o077);
for (const key of ["GH_TOKEN", "GITHUB_TOKEN", "SSH_ASKPASS", "GIT_ASKPASS", "SSH_AUTH_SOCK", "BLOGSITE_TEST_ENTRY", "NODE_OPTIONS"]) {
  delete process.env[key];
}
Object.assign(process.env, {
  GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0",
  BLOGSITE_TEST_INSTALL: "1", BLOGSITE_TEST_BROWSER: "1", BLOGSITE_TEST_PROCESS_TREE: "1",
  BLOGSITE_TEST_RESTIC: process.env.BLOGSITE_TEST_RESTIC || "restic",
});

async function checkpoint() {
  await requireIdleDesktop();
  const names = new Set(await readdir(desktopRoot()).catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  }));
  const starts = new Set();
  for (const name of names) {
    if (name.endsWith(".start.json")) {
      const id = name.slice(0, -".start.json".length);
      if (!names.has(id + ".result.json")) throw new DesktopStop("DESKTOP_REVIEW_REQUIRED", id);
      starts.add(id);
    }
    if (name.endsWith(".stop.json") && !names.has(name.replace(".stop.json", ".archived.json"))) {
      throw new DesktopStop("DESKTOP_REVIEW_REQUIRED", name.slice(0, -".stop.json".length));
    }
  }
  return starts;
}

function revision() {
  const git = (...args) => execFileSync("git", ["--no-optional-locks", ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  return { head: git("rev-parse", "--verify", "HEAD"), dirty: !!git("status", "--porcelain") };
}

async function main() {
  const parent = path.resolve("output/test-full");
  for (const dir of [path.dirname(parent), parent]) {
    await mkdir(dir, { recursive: true });
    if (await realpath(dir) !== dir) throw new Error("UNSAFE_OUTPUT");
  }
  const startedAt = new Date().toISOString();
  const dest = await mkdtemp(path.join(parent, startedAt.replaceAll(":", "-") + "-"));
  const logfile = path.join(dest, "complete.tap");
  const report = { startedAt, platform: process.platform + "/" + process.arch, node: process.versions.node,
    quartz: quartz.version, files: [], issues: [], passed: false };
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const signal of signals) process.once(signal, cancel);
  let step = "读取 Git 版本和测试清单";
  console.log("本轮报告目录", path.relative(root, dest));
  try {
    report.git = revision();
    report.files = await testFiles(root);
    if (!report.files.length || process.argv.length !== 2) {
      step = "请直接运行 pnpm test:full，不能筛选测试或使用空清单";
      throw new Error();
    }
    step = "需要 macOS arm64 或 x64 及 Node " + nodeVersion;
    if (process.platform !== "darwin" || !["arm64", "x64"].includes(process.arch) || process.versions.node !== nodeVersion) throw new Error();
    step = "检查受管桌面状态与进程采样权限";
    const before = await checkpoint();
    await processSnapshot();
    step = "需要系统 Google Chrome";
    await access(browserExecutable, constants.X_OK);
    step = "需要 Xcode Command Line Tools 和可移植的 Node 运行时";
    execFileSync("/usr/bin/otool", ["-L", process.execPath], { stdio: "pipe" });
    step = "需要可执行的 restic，可用 BLOGSITE_TEST_RESTIC 指定";
    execFileSync(process.env.BLOGSITE_TEST_RESTIC, ["version"], { stdio: "pipe", timeout: 10_000 });
    step = "准备锁定的 Quartz 环境";
    execFileSync(process.execPath, ["publisher/setup.mjs"], { stdio: "inherit" });
    controller.signal.throwIfAborted();

    step = "运行 Node 测试并写入 TAP 日志";
    const results = collectResults(root, report.files);
    let done = 0;
    const stream = run({ files: report.files.map(file => path.resolve(file)), concurrency: 1,
      execArgv: ["--import", "tsx"], signal: controller.signal });
    await pipeline(stream, async function* observe(events) {
      for await (const event of events) {
        results.observe(event);
        if (event.type === "test:summary" && event.data.file) {
          console.log("[" + ++done + "/" + report.files.length + "]", path.relative(root, event.data.file),
            event.data.counts.passed + "/" + event.data.counts.tests);
        }
        yield event;
      }
    }, tap, createWriteStream(logfile, { flags: "wx", mode: 0o600 }));
    const { owner, ...result } = results.finish();
    Object.assign(report, result);
    step = "核对本轮浏览器归属、第三方事件和完整退出";
    const created = [...await checkpoint()].filter(id => !before.has(id));
    if (created.length !== 1 || !owner) throw new Error();
    report.desktop = await offlineBrowserEvidence(created[0], owner, await processSnapshot());
    step = "复核执行期间的代码版本和测试清单";
    const after = revision();
    if (report.git.head !== after.head || report.git.dirty !== after.dirty ||
        JSON.stringify(report.files) !== JSON.stringify(await testFiles(root))) throw new Error();
  } catch (error) {
    const reason = error instanceof DesktopStop ? " " + error.code + (error.runId ? " " + error.runId : "") : "";
    report.issues.push(step + reason);
  } finally {
    for (const signal of signals) process.off(signal, cancel);
    if (controller.signal.aborted) report.issues.push("执行中断");
    const bytes = await readFile(logfile).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    if (bytes) report.tapSha256 = createHash("sha256").update(bytes).digest("hex");
    report.endedAt = new Date().toISOString();
    report.passed = !!report.tapSha256 && !!report.desktop && !report.issues.length;
    if (!report.passed) process.exitCode = 1;
    await writeFile(path.join(dest, "summary.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
    await writeFile(path.join(dest, "REPORT.md"), markdown(report), { flag: "wx" });
    if (report.counts) console.log(report.counts);
    for (const issue of report.issues) console.error(issue);
    console.log(report.passed ? "完整验收通过" : "完整验收未通过", path.relative(root, path.join(dest, "REPORT.md")));
  }
}

main().catch(() => {
  console.error("无法完成完整验收，请检查报告目录和权限。");
  process.exitCode = 1;
});
