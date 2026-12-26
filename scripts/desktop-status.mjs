import { createInterface } from "node:readline/promises";
import { archiveReviewedRun, desktopStatus } from "../publisher/v2/desktop-state.mjs";

try {
  const status = await desktopStatus();
  console.log(JSON.stringify({ ...status, obsidian: "prohibited" }));
  if (process.argv.length === 3 && process.argv[2] === "--review" && process.stdin.isTTY &&
      status.state === "blocked" && status.cleaned) {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = await prompt.question("仅在用户同意、已复核故障和进程退出后输入本轮完整运行号，回车取消。\n");
      if (answer === status.runId) {
        await archiveReviewedRun(answer);
        console.log("已归档该轮停止记录。真实 Obsidian 仍禁止启动。");
      } else process.exitCode = 1;
    } finally {
      prompt.close();
    }
  } else if (status.state !== "idle" || process.argv.length !== 2) process.exitCode = 1;
} catch {
  console.error("无法确认桌面验收状态，禁止启动。");
  process.exitCode = 1;
}
