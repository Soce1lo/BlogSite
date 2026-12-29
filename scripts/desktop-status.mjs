import { desktopStatus } from "../publisher/v2/desktop-state.mjs";

try {
  if (process.argv.length !== 2) {
    console.error("此命令只读当前占用，不接受参数。");
    process.exitCode = 1;
  } else {
    const status = await desktopStatus();
    console.log(JSON.stringify({ ...status, obsidian: "prohibited" }));
    if (status.state !== "idle") process.exitCode = 1;
  }
} catch {
  console.error("无法确认当前桌面任务的占用状态。");
  process.exitCode = 1;
}
