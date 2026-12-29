// Only the current process table can make a finished Chromium run busy.
// A historical PID never gives us authority to signal a process.
import { lstat, writeFile } from "node:fs/promises";
import path from "node:path";
import { DesktopStop } from "./desktop-state.mjs";

const transient = new Set([
  "DESKTOP_START_FAILED", "DESKTOP_START_TIMEOUT", "DESKTOP_CONNECT_TIMEOUT", "DESKTOP_TIMEOUT",
  "DESKTOP_EARLY_EXIT", "DESKTOP_FATAL", "DESKTOP_HELPER_CRASH", "DESKTOP_RENDERER_CRASH",
  "DESKTOP_CONNECTION_LOST", "DESKTOP_CLOSE_FAILED", "DESKTOP_CLOSE_TIMEOUT", "DESKTOP_OWNER_LOST",
]);
export const retryableBrowserFailure = code => transient.has(code);

export function browserStillRunning(identities, table) {
  if (!identities?.size) return false;
  const [browser] = identities.values();
  for (const proc of identities.values()) {
    const current = table.get(proc.pid);
    if (current && current.birth === proc.birth && current.group === proc.group &&
        (current.identity === proc.identity || current.incomplete || current.state?.startsWith("Z"))) return true;
  }
  // A detached browser has a dedicated group. A reused group leader belongs
  // to a different generation. An orphan in the original group can still be live.
  const leader = table.get(browser.pid);
  if (browser.group !== browser.pid || (leader && leader.birth !== browser.birth)) return false;
  return [...table.values()].some(proc => proc.group === browser.group);
}

// Serialize compare-and-rename across processes. The empty file carries only
// an OS lock, released by the kernel even if the contender dies. No table,
// review record or long-lived owner is created. Ordinary status is read-only.
export async function withDesktopTransition(root, work) {
  const filename = path.join(root, "transition.lock");
  const { DatabaseSync } = await import("node:sqlite");
  // Never reopen/close a locked file with another descriptor in this
  // process. POSIX close would drop its kernel locks.
  await writeFile(filename, "", { flag: "wx", mode: 0o600 }).catch(error => {
    if (error.code !== "EEXIST") throw new DesktopStop("DESKTOP_STATE_UNSAFE");
  });
  const stat = await lstat(filename);
  if (!stat.isFile() || stat.size || stat.nlink !== 1 || stat.uid !== process.getuid() ||
      (stat.mode & 0o7777) !== 0o600) throw new DesktopStop("DESKTOP_STATE_UNSAFE");
  const mutex = new DatabaseSync(filename);
  try {
    mutex.exec("BEGIN EXCLUSIVE");
    return await work();
  } catch (error) {
    if (error.errcode === 5) throw new DesktopStop("DESKTOP_BUSY");
    throw error;
  } finally {
    mutex.close();
  }
}
