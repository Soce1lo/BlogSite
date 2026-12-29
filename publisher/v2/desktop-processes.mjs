import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { DesktopStop } from "./desktop-state.mjs";

const exec = promisify(execFile);

// Only compare OS process identities. Do not request arguments or environments.
export async function processSnapshot() {
  const { stdout } = await exec("/bin/ps", [
    "-ww", "-axo", "pid=,ppid=,pgid=,lstart=,rss=,pcpu=,state=,comm=",
  ], { timeout: 1800, maxBuffer: 8 << 20, env: { PATH: "/usr/bin:/bin", LC_ALL: "C", LANG: "C" } });
  return parseProcessSnapshot(stdout);
}

export function parseProcessSnapshot(stdout) {
  const table = new Map();
  for (const row of stdout.trim().split("\n")) {
    const fields = row.trim().split(/\s+/u);
    if (fields.length < 12) throw new DesktopStop("DESKTOP_MONITOR_FAILED");
    const [pid, parent, group] = fields.slice(0, 3).map(Number);
    const birth = fields.slice(3, 8).join(" ");
    const rss = Number(fields[8]), cpu = Number(fields[9]);
    const state = fields[10], executable = fields.slice(11).join(" ");
    if (pid === 0) continue;
    if (![pid, parent, group].every(Number.isSafeInteger) || pid < 0 || parent < 0 || group < 0 ||
        !Number.isFinite(rss) || !Number.isFinite(cpu) || !executable || table.has(pid) ||
        !/^[A-Z?][A-Za-z<>+]*$/u.test(state) || !/^[A-Za-z]{3} [A-Za-z]{3} \d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/u.test(birth)) {
      throw new DesktopStop("DESKTOP_MONITOR_FAILED");
    }
    // Darwin ps prints (p_comm) when the executable cannot be read, e.g. during exit.
    // Neither this abbreviated label nor a zombie marker is an executable identity.
    const incomplete = state.startsWith("?") || /^\(.*\)$|^<(?:defunct|exiting)>$/u.test(executable);
    const identity = createHash("sha256").update(JSON.stringify([pid, birth, group, executable])).digest("hex");
    table.set(pid, { pid, parent, group, birth, identity, rss, cpu, state, incomplete });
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
  const known = new Map(), provisional = new Map();
  // A child of an unresolved parent may detach before the next sample.
  // Remember it solely to detect occupancy, never as a signal target.
  const unverified = new Map();
  const observeOnly = ({ pid, birth, group }) => {
    if (!known.has(pid)) unverified.set(pid, { pid, birth, group });
  };
  const zombies = new Set(), departed = new Set(), disputed = new Set();
  let first = true, observation;
  let peakRssKiB = 0, peakCpu = 0;
  const conflict = (kind, pid) => {
    observation ??= { kind, pid };
    disputed.add(pid);
  };
  const inspect = table => {
    const root = table.get(rootPid);
    if (first) {
      if (!root || root.pid <= 1 || root.parent !== process.pid || root.pid === process.pid ||
          root.incomplete || root.state?.startsWith("Z")) throw new DesktopStop("DESKTOP_OWNER_UNKNOWN");
      known.set(rootPid, publicIdentity(root));
      first = false;
    }
    const live = new Map(), waiting = new Map();
    const hold = proc => {
      if (proc.state?.startsWith("Z")) zombies.add(proc.pid);
      waiting.set(proc.pid, proc);
    };
    for (const [pid, prev] of known) {
      const now = table.get(pid);
      if (!now) { departed.add(pid); continue; }
      if (disputed.has(pid)) continue;
      if (departed.has(pid) || now.birth !== prev.birth || now.group !== prev.group ||
          (pid === rootPid && now.parent !== process.pid)) conflict("identity-changed", pid);
      else if (pid === rootPid && now.incomplete) conflict("unresolved", pid);
      else if (pid !== rootPid && (now.incomplete || now.state?.startsWith("Z"))) hold(now);
      else if (now.identity !== prev.identity || zombies.has(pid) || now.state?.startsWith("Z")) {
        conflict("identity-changed", pid);
      } else live.set(pid, now);
    }
    for (const [pid, prev] of provisional) {
      const now = table.get(pid);
      if (!now) {
        provisional.delete(pid);
        unverified.delete(pid);
      }
      else if (now.birth !== prev.birth || now.group !== prev.group || now.parent !== prev.parent ||
          (zombies.has(pid) && !now.state?.startsWith("Z"))) conflict("identity-changed", pid);
    }
    let count;
    do {
      count = live.size;
      for (const proc of table.values()) {
        if (live.has(proc.pid) || waiting.has(proc.pid) || !live.has(proc.parent) ||
            proc.pid <= 1 || proc.pid === process.pid || known.has(proc.pid) || disputed.has(proc.pid)) continue;
        const prev = provisional.get(proc.pid);
        if (prev && (prev.birth !== proc.birth || prev.group !== proc.group || prev.parent !== proc.parent ||
            (zombies.has(proc.pid) && !proc.state?.startsWith("Z")))) continue;
        if (proc.incomplete || proc.state?.startsWith("Z")) {
          provisional.set(proc.pid, proc);
          observeOnly(proc);
          hold(proc);
          continue;
        }
        provisional.delete(proc.pid);
        unverified.delete(proc.pid);
        known.set(proc.pid, publicIdentity(proc));
        live.set(proc.pid, proc);
      }
    } while (count !== live.size);
    for (const pid of provisional.keys()) if (!waiting.has(pid)) conflict("unresolved", pid);
    // An unresolved chain may contain children with their own groups.
    // Follow only current identities; the entire chain remains observation-only.
    const uncertain = new Set(waiting.keys());
    for (const [pid, prev] of unverified) {
      const now = table.get(pid);
      if (now?.birth === prev.birth && now.group === prev.group) uncertain.add(pid);
    }
    if (uncertain.size) {
      do {
        count = uncertain.size;
        for (const proc of table.values()) {
          if (!uncertain.has(proc.parent) || live.has(proc.pid) || uncertain.has(proc.pid) ||
              proc.pid <= 1 || proc.pid === process.pid) continue;
          uncertain.add(proc.pid);
          observeOnly(proc);
          conflict("unresolved", proc.pid);
        }
      } while (uncertain.size !== count);
    }
    // A dedicated group supplies an alarm, never authority to signal.
    if (known.get(rootPid).group === rootPid) {
      for (const proc of table.values()) {
        if (proc.group === rootPid && !live.has(proc.pid) && !waiting.has(proc.pid)) conflict("unknown-group", proc.pid);
      }
    }
    let rss = 0, cpu = 0;
    for (const proc of [...live.values(), ...waiting.values()]) {
      rss += proc.rss;
      cpu += proc.cpu;
    }
    peakRssKiB = Math.max(peakRssKiB, rss);
    peakCpu = Math.max(peakCpu, cpu);
    return { live, waiting, rss, cpu, count: live.size + waiting.size };
  };
  const sample = async () => {
    let current = inspect(await snapshot());
    // Only resample the process table. No relaunch, PID-only adoption, or signalling
    // from an incomplete observation. A long-lived unreadable path remains a stop.
    const unresolved = () => [...current.waiting.keys()].find(pid => !zombies.has(pid));
    if (!observation && unresolved() !== undefined) {
      await sleep(20);
      const next = inspect(await snapshot());
      next.rss = Math.max(next.rss, current.rss);
      next.cpu = Math.max(next.cpu, current.cpu);
      next.count = Math.max(next.count, current.count);
      current = next;
    }
    const pid = unresolved();
    if (pid !== undefined) conflict("unresolved", pid);
    return { ...current, uncertain: Boolean(observation) };
  };
  return {
    sample,
    missingRoot: () => conflict("root-missing", rootPid),
    stats: () => ({ processes: [...known.values()], peakRssKiB, peakCpu, observation,
      unverified: [...unverified.values()] }),
    async reap(graceMs) {
      if (first) return false;
      // Bound the whole sweep, including repeated identity checks. Never
      // continue signaling after the supervising RPC's cleanup allowance.
      const deadline = performance.now() + 14000;
      const graceEnd = performance.now() + graceMs;
      const termAt = new Map();
      const completed = new Set();
      while (performance.now() < deadline) {
        const { live, waiting } = await sample();
        if (!live.size && !waiting.size) return !observation;
        if (waiting.size && performance.now() >= graceEnd) {
          conflict("unresolved", waiting.keys().next().value);
          if (!live.size) return false;
        }
        // A suspect PID cannot confer ownership, but does not prevent us
        // from closing an independently verified root or a known sibling.
        if (live.size && [...live.values()].every(item => completed.has(item.identity))) return false;
        if (performance.now() >= graceEnd) {
          // Membership may change during cleanup. A late helper gets its own
          // TERM and full grace period, even when its parent is due for KILL.
          for (const item of [...live.values()].reverse()) {
            const id = item.identity;
            const sent = termAt.get(id);
            if (completed.has(id) || (sent !== undefined && performance.now() - sent < graceMs)) continue;
            if (performance.now() >= deadline) return false;
            const check = (await sample()).live.get(item.pid);
            if (disputed.has(item.pid) || check?.identity !== id || performance.now() >= deadline) continue;
            try {
              if (signal(item.pid, sent === undefined ? "SIGTERM" : "SIGKILL") === false) {
                completed.add(id);
                conflict("signal-failed", item.pid);
              } else if (sent === undefined) termAt.set(id, performance.now());
              else completed.add(id);
            } catch (error) {
              completed.add(id);
              if (error.code !== "ESRCH") conflict("signal-failed", item.pid);
            }
          }
        }
        await sleep(Math.min(100, Math.max(5, graceMs)));
      }
      return false;
    },
  };
}
