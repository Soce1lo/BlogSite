import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { DesktopStop } from "./desktop-state.mjs";

const exec = promisify(execFile);

// Only compare OS process identities. Do not request arguments or environments.
export async function processSnapshot() {
  const { stdout } = await exec("/bin/ps", [
    "-ww", "-axo", "pid=,ppid=,pgid=,lstart=,rss=,pcpu=,comm=",
  ], { timeout: 1800, maxBuffer: 8 << 20, env: { PATH: "/usr/bin:/bin", LC_ALL: "C", LANG: "C" } });
  const table = new Map();
  for (const row of stdout.trim().split("\n")) {
    const fields = row.trim().split(/\s+/u);
    if (fields.length < 11) continue;
    const [pid, parent, group] = fields.slice(0, 3).map(Number);
    const birth = fields.slice(3, 8).join(" ");
    const rss = Number(fields[8]), cpu = Number(fields[9]);
    const executable = fields.slice(10).join(" ");
    if (pid > 0 && group > 0 && Number.isFinite(rss) && Number.isFinite(cpu) && executable) {
      const identity = createHash("sha256").update(JSON.stringify([pid, birth, group, executable])).digest("hex");
      table.set(pid, { pid, parent, group, birth, identity, rss, cpu });
    }
  }
  if (!table.has(process.pid)) throw new DesktopStop("DESKTOP_MONITOR_FAILED");
  return table;
}

function publicIdentity({ pid, parent, group, birth, identity }) {
  return { pid, parent, group, birth, identity };
}

// Record descendants before closing the launcher, including helpers with their
// own process group. An unrelated process or a reused PID never authorizes a signal.
export function processTree(rootPid, snapshot = processSnapshot, signal = process.kill) {
  const known = new Map();
  let first = true;
  let uncertain = false;
  let peakRssKiB = 0, peakCpu = 0;
  const sample = async () => {
    const table = await snapshot();
    const root = table.get(rootPid);
    if (first) {
      if (!root || root.pid <= 1 || root.parent !== process.pid || root.pid === process.pid) {
        throw new DesktopStop("DESKTOP_OWNER_UNKNOWN");
      }
      known.set(rootPid, publicIdentity(root));
      first = false;
    }
    const live = new Map();
    for (const [pid, prev] of known) {
      const now = table.get(pid);
      if (now && now.identity === prev.identity) live.set(pid, now);
      else if (now) uncertain = true;
    }
    let count;
    do {
      count = live.size;
      for (const proc of table.values()) {
        if (live.has(proc.pid) || !live.has(proc.parent) || proc.pid <= 1 || proc.pid === process.pid) continue;
        if (known.has(proc.pid)) { uncertain = true; continue; }
        known.set(proc.pid, publicIdentity(proc));
        live.set(proc.pid, proc);
      }
    } while (count !== live.size);
    // A surviving unobserved member of a dedicated host group requires
    // operator inspection. It cannot be adopted on the strength of PGID alone.
    if (known.get(rootPid).group === rootPid) {
      for (const proc of table.values()) {
        if (proc.group === rootPid && !live.has(proc.pid)) uncertain = true;
      }
    }
    let rss = 0, cpu = 0;
    for (const proc of live.values()) {
      rss += proc.rss;
      cpu += proc.cpu;
    }
    peakRssKiB = Math.max(peakRssKiB, rss);
    peakCpu = Math.max(peakCpu, cpu);
    return { live, rss, cpu, uncertain };
  };
  return {
    sample,
    stats: () => ({ processes: [...known.values()], peakRssKiB, peakCpu }),
    async reap(graceMs) {
      if (first) return false;
      // Bound the whole sweep, including repeated identity checks. Never
      // continue signaling after the supervising RPC's cleanup allowance.
      const deadline = performance.now() + 14000;
      const graceEnd = performance.now() + graceMs;
      const termAt = new Map();
      const completed = new Set();
      while (performance.now() < deadline) {
        const { live } = await sample();
        if (!live.size) return !uncertain;
        if ([...live.values()].every(item => completed.has(item.identity))) return false;
        if (performance.now() >= graceEnd) {
          // Membership may change during cleanup. A late helper gets its own
          // TERM and full grace period, even when its parent is due for KILL.
          for (const item of [...live.values()].reverse()) {
            const id = item.identity;
            const sent = termAt.get(id);
            if (completed.has(id) || (sent !== undefined && performance.now() - sent < graceMs)) continue;
            if (performance.now() >= deadline) return false;
            const check = (await sample()).live.get(item.pid);
            if (check?.identity !== id || performance.now() >= deadline) continue;
            try {
              if (signal(item.pid, sent === undefined ? "SIGTERM" : "SIGKILL") === false) {
                completed.add(id);
                uncertain = true;
              } else if (sent === undefined) termAt.set(id, performance.now());
              else completed.add(id);
            } catch (error) {
              completed.add(id);
              if (error.code !== "ESRCH") uncertain = true;
            }
          }
        }
        await sleep(Math.min(100, Math.max(5, graceMs)));
      }
      return false;
    },
  };
}
