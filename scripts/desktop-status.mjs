import { desktopMessage, desktopStatus } from "../publisher/v2/desktop-state.mjs";

try {
  if (process.argv.length !== 2) {
    console.error("此命令只读当前占用，不接受参数。");
    process.exitCode = 1;
  } else {
    const status = await desktopStatus();
    console.log(JSON.stringify(status));
    if (status.state !== "idle") {
      console.error(desktopMessage(status.state === "active" ? "DESKTOP_BUSY" : "DESKTOP_BLOCKED", status.project));
      process.exitCode = 1;
    }
  }
} catch {
  console.error(desktopMessage("DESKTOP_STATE_UNSAFE"));
  process.exitCode = 1;
}
