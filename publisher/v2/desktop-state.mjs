// One Chromium instance per OS account. Recognize old push records without taking them over.
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rename, unlink } from "node:fs/promises";
import { userInfo } from "node:os";
import path from "node:path";
import { processSnapshot } from "./desktop-processes.mjs";
import { browserStillRunning, retryableBrowserFailure, withDesktopTransition } from "./desktop-recovery.mjs";

const recordName = "active.json";
const recordLimit = 4096;
const treeLimit = 16 * 1024 * 1024;
const validId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const birthPattern = /^[A-Za-z0-9 :_-]{1,64}$/u;
const profiles = new Set(["blogsite", "plugin-fixture"]);
const phases = new Set(["startup", "connecting", "checking", "cleanup"]);
const normalReasons = new Set(["DESKTOP_OK", "DESKTOP_CHECK_FAILED"]);
const reasonPattern = /^DESKTOP_[A-Z_]{2,42}$/u;
export const desktopRoot = () => path.join(userInfo().homedir, ".local", "state", "kv2-desktop-acceptance");

export function desktopMessage(code, project) {
  const guide = " 见 docs/desktop-acceptance.md#查看当前占用。";
  if (code === "DESKTOP_BUSY") {
    const owner = project === "plugin-fixture" ? "插件截图" : project === "push" ? "旧版推送" : "浏览器验收";
    return owner + "正在运行或回收。为避免抢占，等该次结束再验收。开发和构建可继续。" + guide;
  }
  if (code === "DESKTOP_BLOCKED") return "无法确认旧版推送进程是否仍在运行。请核对进程权限和原请求，勿删除记录或重推。" + guide;
  if (code === "DESKTOP_STATE_UNSAFE") return "无法核实当前占用。请检查状态目录权限和进程可见性，避免接管其他会话。" + guide;
  if (code === "DESKTOP_RESOURCE_LIMIT") return "本次浏览器验收达到资源上限。请减少同时打开的页面后再验收。" + guide;
  if (code === "DESKTOP_AUTH_WAIT") return "浏览器等待系统授权，本次已停止。请先核对授权来源。" + guide;
  if (code === "DESKTOP_HOST_PROHIBITED") return "该入口只支持网站和插件的受管 Chromium 验收。" + guide;
  if (code === "DESKTOP_BROWSER_UNAVAILABLE" || code === "DESKTOP_SANDBOX_FAILED") {
    return "受管浏览器或沙盒不可用。请检查本机浏览器安装和权限。" + guide;
  }
  if (code.includes("TIMEOUT")) return "本次浏览器验收超时。请查看本次结果及回收状态。" + guide;
  return "本次浏览器验收未完成。请按运行号查看失败阶段及回收结果。" + guide;
}

export class DesktopStop extends Error {
  constructor(code, runId, project) {
    super([code, runId, desktopMessage(code, project)].filter(Boolean).join(" · "));
    this.code = code;
    this.runId = runId;
  }
}

const invalid = () => new DesktopStop("DESKTOP_STATE_UNSAFE");
const missing = error => error.code === "ENOENT";
const matches = (pattern, value) => typeof value === "string" && pattern.test(value);
const positiveInteger = value => Number.isSafeInteger(value) && value > 0;
const finiteNonnegative = value => Number.isFinite(value) && value >= 0;
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const hasFields = (value, fields) => isRecord(value) && Object.keys(value).length === fields.length &&
  fields.every(field => Object.hasOwn(value, field));
const validTime = value => typeof value === "string" && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const ownerFields = ["version", "runId", "project", "pid", "startedAt"];
const sameOwner = (actual, expected) => ownerFields.every(field => actual[field] === expected[field]);

async function stateDirectory(root, create) {
  if (create) await mkdir(root, { mode: 0o700, recursive: true }).catch(() => { throw invalid(); });
  const stat = await lstat(root).catch(error => {
    if (!missing(error)) throw invalid();
  });
  if (!stat && !create) return false;
  if (!stat?.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o7777) !== 0o700 ||
      await realpath(root).catch(() => "") !== root) throw invalid();
  return true;
}

async function read(filename, limit = recordLimit) {
  const handle = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch(error => {
      if (!missing(error)) throw invalid();
    });
  if (!handle) return;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() ||
        (stat.mode & 0o7777) !== 0o600 || stat.size > limit) throw invalid();
    const bytes = await handle.readFile();
    if (bytes.length !== stat.size) throw invalid();
    return { value: JSON.parse(bytes.toString("utf8")), bytes };
  } catch {
    throw invalid();
  } finally {
    await handle.close();
  }
}

async function save(filename, value, limit = recordLimit) {
  const bytes = Buffer.from(JSON.stringify(value) + "\n");
  if (bytes.length > limit) throw invalid();
  const handle = await open(filename, "wx", 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  return bytes;
}

async function readOwner(filename) {
  const record = await read(filename);
  if (!record) return;
  const owner = record.value;
  if (!hasFields(owner, ownerFields) || owner.version !== 1 || !matches(validId, owner.runId) ||
      (!profiles.has(owner.project) && owner.project !== "push") || !positiveInteger(owner.pid) ||
      !validTime(owner.startedAt)) throw invalid();
  return owner;
}

function ledger(root, id) {
  return {
    start: path.join(root, id + ".start.json"),
    stop: path.join(root, id + ".stop.json"),
    observation: path.join(root, id + ".observation.json"),
    launch: path.join(root, id + ".tree.json"),
    end: path.join(root, id + ".exit-tree.json"),
    result: path.join(root, id + ".result.json"),
    inactive: path.join(root, id + ".inactive.json"),
  };
}

async function readStop(filename, owner) {
  const record = await read(filename);
  if (!record) return;
  const stop = record.value;
  if (owner.project === "push" || !hasFields(stop, ["runId", "reason", "phase", "stoppedAt"]) ||
      stop.runId !== owner.runId || !matches(reasonPattern, stop.reason) || normalReasons.has(stop.reason) ||
      !phases.has(stop.phase) || !validTime(stop.stoppedAt) || stop.stoppedAt < owner.startedAt) throw invalid();
  return stop;
}

function treeIdentities(processes, owner) {
  if (!Array.isArray(processes) || !processes.length) throw invalid();
  const identities = new Map();
  for (const proc of processes) {
    if (!hasFields(proc, ["pid", "parent", "group", "birth", "identity"]) ||
        !positiveInteger(proc.pid) || proc.pid === 1 || proc.pid === owner.pid ||
        !positiveInteger(proc.group) || !matches(birthPattern, proc.birth) ||
        !matches(digestPattern, proc.identity) || identities.has(proc.pid) ||
        (identities.size === 0 ? proc.parent !== owner.pid : !identities.has(proc.parent))) throw invalid();
    identities.set(proc.pid, proc);
  }
  return identities;
}

function treeSummary(bytes, count) {
  return { sha256: createHash("sha256").update(bytes).digest("hex"), count };
}

async function readTree(filename, owner) {
  const record = await read(filename, treeLimit);
  if (!record) return;
  const tree = record.value;
  if (!hasFields(tree, ["runId", "processes"]) || tree.runId !== owner.runId) throw invalid();
  const identities = treeIdentities(tree.processes, owner);
  return { identities, summary: treeSummary(record.bytes, identities.size) };
}

function matchesTree(summary, tree) {
  if (!tree) return summary === null;
  return hasFields(summary, ["sha256", "count"]) &&
    summary.sha256 === tree.summary.sha256 && summary.count === tree.summary.count;
}

function sameTree(launch, end) {
  if (!launch || !end) return false;
  for (const [pid, proc] of launch.identities) {
    const later = end.identities.get(pid);
    if (!later || proc.identity !== later.identity || proc.birth !== later.birth ||
        proc.group !== later.group || proc.parent !== later.parent) return false;
  }
  return true;
}

async function readResult(files, owner, stop) {
  const record = await read(files.result);
  if (!record) return;
  const result = record.value;
  if (owner.project === "push" || !hasFields(result, [...ownerFields, "reason", "cleaned",
    "treeExited", "controlReleased", "launchEvidence", "exitEvidence", "peakRssKiB", "peakCpu", "endedAt"]) ||
      !sameOwner(result, owner) || !matches(reasonPattern, result.reason) ||
      (stop ? result.reason !== stop.reason : !normalReasons.has(result.reason)) ||
      !validTime(result.endedAt) || result.endedAt < (stop?.stoppedAt ?? owner.startedAt) ||
      typeof result.cleaned !== "boolean" || typeof result.treeExited !== "boolean" ||
      typeof result.controlReleased !== "boolean" ||
      (result.peakRssKiB !== null && !finiteNonnegative(result.peakRssKiB)) ||
      (result.peakCpu !== null && !finiteNonnegative(result.peakCpu))) throw invalid();

  const [start, launch, end] = await Promise.all([
    readOwner(files.start), readTree(files.launch, owner), readTree(files.end, owner),
  ]);
  if (!start || !sameOwner(start, owner) || !matchesTree(result.launchEvidence, launch) ||
      !matchesTree(result.exitEvidence, end) ||
      (result.cleaned && (!result.treeExited || !result.controlReleased || !sameTree(launch, end)))) throw invalid();
  return result;
}

function ownerExited(pid) {
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error.code === "ESRCH") return true;
    throw invalid();
  }
  return false;
}

function validObservations(entries, owner) {
  return Array.isArray(entries) && entries.every(entry =>
    hasFields(entry, ["pid", "birth", "group"]) && positiveInteger(entry.pid) && entry.pid !== 1 &&
    entry.pid !== owner.pid && positiveInteger(entry.group) && matches(birthPattern, entry.birth));
}

async function hasOccupant(files, owner, result, snapshot) {
  const end = await readTree(files.end, owner);
  const launch = await readTree(files.launch, owner);
  const hint = (await read(files.observation, treeLimit))?.value;
  if (hint && (hint.runId !== owner.runId || !positiveInteger(hint.pid) || hint.pid === 1 || hint.pid === owner.pid ||
      (hint.unverified !== undefined && !validObservations(hint.unverified, owner)))) throw invalid();
  if (!end && !launch && !hint) return false;
  const table = await snapshot();
  if (hint?.unverified?.some(({ pid, birth, group }) => {
    const current = table.get(pid);
    return current?.birth === birth && current.group === group;
  })) return true;
  if (end || launch) {
    return browserStillRunning(end?.identities, table) || browserStillRunning(launch?.identities, table);
  }
  // If the first sample failed, we may only have the root returned by spawn.
  // Its dedicated group can exclude a second launch but never justify a kill.
  if (hint.kind !== "unresolved") throw invalid();
  const root = table.get(hint.pid);
  if (root && result && Date.parse(root.birth) > Date.parse(result.endedAt)) return false;
  return root?.parent === owner.pid || [...table.values()].some(proc => proc.group === hint.pid);
}

async function readStatus(root, snapshot) {
  const idle = { status: { state: "idle" } };
  if (!await stateDirectory(root, false)) return idle;
  const owner = await readOwner(path.join(root, recordName));
  if (!owner) return idle;
  const files = ledger(root, owner.runId);
  const stop = await readStop(files.stop, owner);
  const result = await readResult(files, owner, stop);
  const state = { runId: owner.runId, project: owner.project, pid: owner.pid };
  const active = { status: { ...state, state: "active" } };
  if (owner.project === "push") {
    // A v1.3.6 pointer is not the authority for whether a write took
    // effect. Only retire the Chromium reservation of a departed owner.
    // The shared Journal still holds unknown/confirmed writes for verify.
    try {
      if (!ownerExited(owner.pid)) return active;
    } catch {
      return { status: { ...state, state: "blocked", reason: "DESKTOP_OWNER_LOST", cleaned: false } };
    }
    if (await readOwner(files.start)) throw invalid();
    return { ...idle, stale: owner };
  }

  // A stop is written *before* cleanup. The supervisor still owns the
  // browser until it finishes, even if the first error has already arrived.
  let table;
  if ((!result || (result.cleaned && normalReasons.has(result.reason))) && !ownerExited(owner.pid)) {
    if (owner.pid === process.pid) {
      if (Date.now() - process.uptime() * 1000 <= Date.parse(owner.startedAt) + 1000) return active;
    } else {
      try { table = await snapshot(); } catch { return active; }
      const supervisor = table.get(owner.pid);
      if (!supervisor || !(Date.parse(supervisor.birth) > Date.parse(owner.startedAt))) return active;
    }
  }
  const start = await readOwner(files.start);
  if (start && !sameOwner(start, owner)) throw invalid();
  if (await hasOccupant(files, owner, result, () => table ?? snapshot())) return active;
  return { ...idle, stale: owner };
}

export async function desktopStatus(root = desktopRoot(), snapshot = processSnapshot) {
  return (await readStatus(root, snapshot)).status;
}

function checkIdle(state) {
  if (state.state !== "idle") {
    throw new DesktopStop(state.state === "active" ? "DESKTOP_BUSY" : "DESKTOP_BLOCKED", state.runId, state.project);
  }
}

export async function requireIdleDesktop(root = desktopRoot()) {
  checkIdle(await desktopStatus(root));
}

// Migrate v1 pointers left by older tools on the next claim. Preserve the
// pointer byte for byte alongside the original, immutable failure records.
export async function reconcileDesktop(root = desktopRoot(), snapshot = processSnapshot, expectedRunId) {
  const { status, stale } = await readStatus(root, snapshot);
  checkIdle(status);
  if (!stale) return;
  if (expectedRunId !== undefined && stale.runId !== expectedRunId) throw new DesktopStop("DESKTOP_BUSY");
  return withDesktopTransition(root, async () => {
    const current = await readStatus(root, snapshot);
    checkIdle(current.status);
    if (!current.stale) return;
    if (!sameOwner(current.stale, stale)) throw new DesktopStop("DESKTOP_BUSY");
    const target = ledger(root, stale.runId).inactive;
    if (await lstat(target).catch(error => { if (!missing(error)) throw invalid(); })) throw invalid();
    const lock = path.join(root, recordName);
    await verifyOwner(lock, stale);
    await rename(lock, target);
    return stale.runId;
  });
}

// Read-only evidence for a specific offline test worker. Use the same owner,
// tree hashes and release checks as the supervisor, never the latest log by date.
export async function offlineBrowserEvidence(runs, pid, table, root = desktopRoot()) {
  // Another project may already own the next session. Only this worker's
  // immutable records and its actual remaining processes are relevant here.
  if (!await stateDirectory(root, false)) throw invalid();
  const ids = Array.isArray(runs) ? runs : [runs];
  if (!positiveInteger(pid) || !table?.size || table.has(pid) || ids.length < 1 || ids.length > 2 ||
      new Set(ids).size !== ids.length || !ids.every(id => matches(validId, id))) throw invalid();
  let previous;
  for (const runId of ids) {
    const files = ledger(root, runId);
    const owner = await readOwner(files.start);
    if (!owner || owner.project !== "blogsite" || owner.runId !== runId || owner.pid !== pid ||
        (previous && previous.endedAt > owner.startedAt)) throw invalid();
    const stop = await readStop(files.stop, owner);
    const result = await readResult(files, owner, stop);
    const end = await readTree(files.end, owner);
    const services = (await read(path.join(root, runId + ".services.json")))?.value;
    const last = runId === ids.at(-1);
    if (!result || !result.cleaned || !end || !matchesTree(result.exitEvidence, end) ||
        (last ? result.reason !== "DESKTOP_OK" : !retryableBrowserFailure(result.reason)) ||
        (last && (!services || services.partial === true)) || (!services && stop?.phase === "checking") ||
        (services !== undefined && (services?.runId !== runId || services.truncated !== false ||
          !Array.isArray(services.events) || services.events.length ||
          !Array.isArray(services.warnings) || services.warnings.length))) throw invalid();
    const browser = end.identities.keys().next().value;
    if ([...table.values()].some(p => p.pid === pid || end.identities.has(p.pid) ||
        end.identities.has(p.parent) || p.group === browser)) throw invalid();
    const { reason, startedAt, endedAt, treeExited, controlReleased, cleaned, exitEvidence } = result;
    const run = { runId, reason, startedAt, endedAt, treeExited, controlReleased, cleaned,
      processes: exitEvidence.count, remaining: 0, thirdPartyEvents: services?.events.length ?? null,
      warnings: services?.warnings.length ?? null, servicesComplete: !!services && !services.partial };
    if (last) return previous ? { ...run, previous } : run;
    previous = run;
  }
}

async function acquire(project, root, snapshot) {
  await stateDirectory(root, true);
  await reconcileDesktop(root, snapshot);
  const runId = randomUUID();
  const owner = { version: 1, runId, project, pid: process.pid, startedAt: new Date().toISOString() };
  const lock = path.join(root, recordName);
  try {
    await save(lock, owner);
  } catch (error) {
    if (error.code === "EEXIST") throw new DesktopStop("DESKTOP_BUSY");
    throw invalid();
  }
  return { owner, lock };
}

async function verifyOwner(lock, owner) {
  if (!await stateDirectory(path.dirname(lock), false)) throw invalid();
  const current = await readOwner(lock);
  if (!current || !sameOwner(current, owner)) throw invalid();
}

async function release(lock, owner) {
  await verifyOwner(lock, owner);
  await unlink(lock).catch(() => { throw invalid(); });
}

export async function claimDesktop(project, root = desktopRoot(), snapshot = processSnapshot) {
  if (!profiles.has(project)) throw new DesktopStop("DESKTOP_HOST_PROHIBITED");
  const { owner, lock } = await acquire(project, root, snapshot);
  const { runId } = owner;
  const files = ledger(root, runId);
  try {
    await save(files.start, owner);
  } catch (error) {
    await release(lock, owner);
    throw error;
  }
  return {
    runId,
    async stopped(reason, phase) {
      if (!matches(reasonPattern, reason) || normalReasons.has(reason) || !phases.has(phase)) throw invalid();
      await verifyOwner(lock, owner);
      const stoppedAt = new Date().toISOString();
      if (stoppedAt < owner.startedAt) throw invalid();
      await save(files.stop, { runId, reason, phase, stoppedAt });
    },
    async launched(processes) {
      await verifyOwner(lock, owner);
      if (Array.isArray(processes) && !processes.length) return;
      treeIdentities(processes, owner);
      await save(files.launch, { runId, processes }, treeLimit);
    },
    async finish({ reason, cleaned, processes, observation, unverified = [], peakRssKiB = null, peakCpu = null,
      treeExited = false, controlReleased = false }) {
      if (!matches(reasonPattern, reason) || typeof cleaned !== "boolean" || typeof treeExited !== "boolean" ||
          typeof controlReleased !== "boolean" || (peakRssKiB !== null && !finiteNonnegative(peakRssKiB)) ||
          (peakCpu !== null && !finiteNonnegative(peakCpu))) throw invalid();
      await verifyOwner(lock, owner);
      const [start, stop, launch] = await Promise.all([
        readOwner(files.start), readStop(files.stop, owner), readTree(files.launch, owner),
      ]);
      if (!start || !sameOwner(start, owner) ||
          (stop ? reason !== stop.reason : !normalReasons.has(reason))) throw invalid();
      let end;
      if (processes !== undefined && (!Array.isArray(processes) || processes.length)) {
        const identities = treeIdentities(processes, owner);
        const bytes = await save(files.end, { runId, processes }, treeLimit);
        end = { identities, summary: treeSummary(bytes, identities.size) };
      }
      if (!validObservations(unverified, owner)) throw invalid();
      if (observation || unverified.length) {
        observation ??= { kind: "unresolved", pid: unverified[0].pid };
        if (!positiveInteger(observation.pid) || !["identity-changed", "unknown-group", "unresolved",
          "root-missing", "signal-failed"].includes(observation.kind)) throw invalid();
        await save(files.observation, { runId, kind: observation.kind, pid: observation.pid,
          ...(unverified.length ? { unverified } : {}) }, treeLimit);
      }
      const endedAt = new Date().toISOString();
      if (endedAt < (stop?.stoppedAt ?? owner.startedAt)) throw invalid();
      const verified = cleaned && treeExited && controlReleased && sameTree(launch, end);
      const complete = async () => {
        await save(files.result, { ...owner, reason, cleaned: verified, treeExited, controlReleased,
          launchEvidence: launch?.summary ?? null, exitEvidence: end?.summary ?? null, peakRssKiB, peakCpu, endedAt });
        const result = await readResult(files, owner, stop);
        if (!verified && await hasOccupant(files, owner, result, snapshot)) return false;
        await release(lock, owner);
        return true;
      };
      // Old clients also release successful runs themselves. Only a failed
      // run can race a newer client's automatic migration while finishing.
      return verified && normalReasons.has(reason) ? complete() : withDesktopTransition(root, complete);
    },
  };
}
