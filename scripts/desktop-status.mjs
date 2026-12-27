import { createInterface } from "node:readline/promises";
import { archiveReviewedRun, desktopStatus, reviewCleanupExit, reviewUpdaterExit } from "../publisher/v2/desktop-state.mjs";

try {
  const status = await desktopStatus();
  console.log(JSON.stringify({ ...status, obsidian: "prohibited" }));
  const option = process.argv[2];
  let priorProof;
  if (process.argv.length > 3) {
    if (!["--verify-updater-exit", "--review-updater-exit"].includes(option) ||
        process.argv.length !== 6 || process.argv[3] !== "--prior-proof") throw new Error();
    priorProof = { file: process.argv[4], sha256: process.argv[5] };
  }
  const supplemental = option === "--review-exit" || option === "--verify-exit" ? reviewCleanupExit :
    option === "--review-updater-exit" || option === "--verify-updater-exit" ? reviewUpdaterExit : undefined;
  let proof;
  if (supplemental) {
    proof = await supplemental(status.runId, { priorProof });
    console.log(JSON.stringify(proof));
  }
  if ((option === "--review" && status.cleaned || option === "--review-exit" || option === "--review-updater-exit") &&
      process.stdin.isTTY && process.stdout.isTTY && status.state === "blocked") {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = await prompt.question("仅在用户同意、已复核故障和进程退出后输入本轮完整运行号，回车取消。\n");
      if (answer === status.runId) {
        if (supplemental) await supplemental(answer, { archive: true, reviewedHashes: proof.hashes, priorProof });
        else await archiveReviewedRun(answer);
        console.log("已归档该轮停止记录。真实 Obsidian 仍禁止启动。");
      } else process.exitCode = 1;
    } finally {
      prompt.close();
    }
  } else if (option !== "--verify-exit" && option !== "--verify-updater-exit" &&
      (status.state !== "idle" || process.argv.length !== 2)) process.exitCode = 1;
} catch {
  console.error("无法确认桌面验收状态，禁止启动。");
  process.exitCode = 1;
}
