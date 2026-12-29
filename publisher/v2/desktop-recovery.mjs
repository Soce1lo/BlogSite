// Only the current process table can make a finished Chromium run busy.
// A historical PID never gives us authority to signal a process.
import { withFileLock } from "./file-lock.mjs";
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

// Serialize the old Chromium pointer handoff only. A Git write does not
// use the Chromium directory or register itself as a browser.
export function withDesktopTransition(root, work) {
  return withFileLock(path.join(root, "transition.lock"), work,
    busy => new DesktopStop(busy ? "DESKTOP_BUSY" : "DESKTOP_STATE_UNSAFE"));
}
