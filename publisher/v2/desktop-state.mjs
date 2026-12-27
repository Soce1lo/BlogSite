// One lock per OS account, shared by desktop acceptance and the final push.
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, unlink } from "node:fs/promises";
import { userInfo } from "node:os";
import path from "node:path";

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

export class DesktopStop extends Error {
  constructor(code, runId) {
    super(runId ? code + " · " + runId : code);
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
    review: path.join(root, id + ".review.json"),
    archived: path.join(root, id + ".archived.json"),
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

async function readStatus(root) {
  if (!await stateDirectory(root, false)) return { status: { state: "idle" } };
  const owner = await readOwner(path.join(root, recordName));
  if (!owner) return { status: { state: "idle" } };
  const files = ledger(root, owner.runId);
  const stop = await readStop(files.stop, owner);
  const result = await readResult(files, owner, stop);
  const state = { runId: owner.runId, project: owner.project, pid: owner.pid };
  if (result || stop) {
    return {
      owner, files,
      status: { ...state, state: "blocked", reason: result?.reason ?? stop.reason, cleaned: result?.cleaned ?? false },
    };
  }
  if (ownerExited(owner.pid)) {
    return { status: { ...state, state: "blocked", reason: "DESKTOP_OWNER_LOST", cleaned: false } };
  }
  return { status: { ...state, state: "active" } };
}

export async function desktopStatus(root = desktopRoot()) {
  return (await readStatus(root)).status;
}

export async function requireIdleDesktop(root = desktopRoot()) {
  const state = await desktopStatus(root);
  if (state.state !== "idle") {
    throw new DesktopStop(state.state === "active" ? "DESKTOP_BUSY" : "DESKTOP_BLOCKED", state.runId);
  }
}

// Read-only evidence for a specific offline test worker. Use the same owner,
// tree hashes and release checks as the supervisor, never the latest log by date.
export async function offlineBrowserEvidence(runId, pid, table, root = desktopRoot()) {
  await requireIdleDesktop(root);
  if (!matches(validId, runId) || !positiveInteger(pid)) throw invalid();
  const files = ledger(root, runId);
  const owner = await readOwner(files.start);
  if (!owner || owner.project !== "blogsite" || owner.runId !== runId || owner.pid !== pid ||
      await readStop(files.stop, owner)) throw invalid();
  const result = await readResult(files, owner);
  const end = await readTree(files.end, owner);
  const services = (await read(path.join(root, runId + ".services.json")))?.value;
  if (result?.reason !== "DESKTOP_OK" || !result.cleaned || !end || !matchesTree(result.exitEvidence, end) ||
      services?.runId !== runId ||
      services.truncated !== false || !Array.isArray(services.events) || services.events.length ||
      !Array.isArray(services.warnings) || services.warnings.length) throw invalid();
  const browser = end.identities.keys().next().value;
  if (!table?.size || [...table.values()].some(p => p.pid === pid || end.identities.has(p.pid) ||
      end.identities.has(p.parent) || p.group === browser)) throw invalid();
  const { reason, startedAt, endedAt, treeExited, controlReleased, cleaned, exitEvidence } = result;
  return { runId, reason, startedAt, endedAt, treeExited, controlReleased, cleaned,
    processes: exitEvidence.count, remaining: 0, thirdPartyEvents: services.events.length, warnings: services.warnings.length };
}

// A crashed owner leaves the exclusive name in place. Neither an elapsed
// timeout, a different process nor a reboot can silently unlock it.
async function acquire(project, root) {
  await stateDirectory(root, true);
  await requireIdleDesktop(root);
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

export async function withDesktopPush(work, root = desktopRoot()) {
  if (typeof work !== "function") throw invalid();
  const { owner, lock } = await acquire("push", root);
  await verifyOwner(lock, owner);
  try {
    return await work();
  } finally {
    await release(lock, owner);
  }
}

export async function claimDesktop(project, root = desktopRoot()) {
  if (!profiles.has(project)) throw new DesktopStop("DESKTOP_HOST_PROHIBITED");
  const { owner, lock } = await acquire(project, root);
  const { runId } = owner;
  const files = ledger(root, runId);
  await save(files.start, owner);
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
    async finish({ reason, cleaned, processes, observation, peakRssKiB = null, peakCpu = null,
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
      if (observation) {
        if (!positiveInteger(observation.pid) || !["identity-changed", "unknown-group", "unresolved",
          "root-missing", "signal-failed"].includes(observation.kind)) throw invalid();
        await save(files.observation, { runId, kind: observation.kind, pid: observation.pid });
      }
      const endedAt = new Date().toISOString();
      if (endedAt < (stop?.stoppedAt ?? owner.startedAt)) throw invalid();
      const verified = cleaned && treeExited && controlReleased && sameTree(launch, end);
      await save(files.result, { ...owner, reason, cleaned: verified, treeExited, controlReleased,
        launchEvidence: launch?.summary ?? null, exitEvidence: end?.summary ?? null, peakRssKiB, peakCpu, endedAt });
      if (verified && normalReasons.has(reason)) {
        await readResult(files, owner, await readStop(files.stop, owner));
        await release(lock, owner);
      }
    },
  };
}

// Operator-only. Only one reviewer can retire this exact lock, and each
// recipient checks the full evidence against the bounded result before review.
export async function archiveReviewedRun(runId, root = desktopRoot()) {
  const { owner, files, status } = await readStatus(root);
  if (!matches(validId, runId) || status.runId !== runId || status.state !== "blocked" ||
      !status.cleaned || (normalReasons.has(status.reason) && !ownerExited(owner.pid))) {
    throw new DesktopStop("DESKTOP_REVIEW_REQUIRED");
  }
  const lock = path.join(root, recordName);
  await verifyOwner(lock, owner);
  await save(files.review, { runId, reviewedAt: new Date().toISOString() });
  await save(files.archived, owner);
  await release(lock, owner);
}

// A v1 result is immutable. Re-check the ledger for each distinct review
// procedure. An observation never qualifies for the old short-name procedure.
async function retainedEvidence(runId, root, kind) {
  const { status, owner, files } = await readStatus(root);
  const refuse = () => { throw new DesktopStop("DESKTOP_REVIEW_REQUIRED"); };
  if (status.state !== "blocked" || status.runId !== runId || status.project !== "blogsite" ||
      status.reason !== "DESKTOP_OWNER_LOST" || status.cleaned || !ownerExited(owner.pid)) refuse();
  const stop = await readStop(files.stop, owner);
  const result = await readResult(files, owner, stop);
  if (!stop || !result?.controlReleased || result.treeExited || result.cleaned ||
      (await read(files.review)) || (await read(files.archived))) refuse();
  const extra = await read(files.observation);
  const observation = extra?.value;
  if (kind === "cleanup") {
    if (stop.phase !== "cleanup" || extra) refuse();
  } else if (kind !== "updater" || stop.phase !== "checking" ||
      !hasFields(observation, ["runId", "kind", "pid"]) || observation.runId !== runId ||
      observation.kind !== "unresolved" || !positiveInteger(observation.pid) ||
      observation.pid === 1 || observation.pid === owner.pid) refuse();
  const launch = await readTree(files.launch, owner), end = await readTree(files.end, owner);
  if (!sameTree(launch, end) || !matchesTree(result.launchEvidence, launch) ||
      !matchesTree(result.exitEvidence, end)) refuse();
  const hashes = {};
  if (extra) {
    if (end.identities.has(observation.pid)) refuse();
    hashes.observation = createHash("sha256").update(extra.bytes).digest("hex");
  }
  for (const key of ["start", "stop", "result"]) {
    const record = await read(files[key]);
    const expected = { start: owner, stop, result }[key];
    if (!record || JSON.stringify(record.value) !== JSON.stringify(expected)) refuse();
    hashes[key] = createHash("sha256").update(record.bytes).digest("hex");
  }
  hashes.launch = launch.summary.sha256;
  hashes.end = end.summary.sha256;
  await verifyOwner(path.join(root, recordName), owner);
  return { owner, stop, result, processes: [...end.identities.values()], hashes, observation };
}

export function cleanupEvidence(runId, root = desktopRoot()) {
  return retainedEvidence(runId, root, "cleanup");
}

export function updaterEvidence(runId, root = desktopRoot()) {
  return retainedEvidence(runId, root, "updater");
}

async function reviewExit(runId, kind, { archive = false, reviewedHashes, priorProof } = {}) {
  const root = desktopRoot();
  const evidence = await retainedEvidence(runId, root, kind);
  const { verifyDarwinExit, verifyUpdaterExit } = await import("./desktop-recovery.mjs");
  let prior;
  if (priorProof) {
    if (kind !== "updater" || !matches(digestPattern, priorProof.sha256)) throw invalid();
    const saved = await read(priorProof.file);
    if (!saved || createHash("sha256").update(saved.bytes).digest("hex") !== priorProof.sha256 ||
        saved.value?.runId !== runId || JSON.stringify(saved.value.hashes) !== JSON.stringify(evidence.hashes) ||
        !validTime(saved.value.reviewedAt) || saved.value.reviewedAt <= evidence.result.endedAt ||
        saved.value.reviewedAt > new Date().toISOString()) throw invalid();
    const stat = await lstat(priorProof.file);
    if (Math.abs(stat.birthtimeMs - Date.parse(saved.value.reviewedAt)) > 2000 ||
        stat.mtimeMs - stat.birthtimeMs > 2000 || stat.ctimeMs - stat.birthtimeMs > 2000) throw invalid();
    prior = saved.value;
  }
  const verification = kind === "updater" ? await verifyUpdaterExit(evidence, prior) : await verifyDarwinExit(evidence);
  if (prior) verification.priorProof = { reviewedAt: prior.reviewedAt, sha256: priorProof.sha256 };
  const current = await retainedEvidence(runId, root, kind);
  if (JSON.stringify(current.hashes) !== JSON.stringify(evidence.hashes)) throw invalid();
  const review = { runId, reviewedAt: new Date().toISOString(), hashes: current.hashes, verification };
  if (archive) {
    if (!process.stdin.isTTY || !process.stdout.isTTY ||
        JSON.stringify(reviewedHashes) !== JSON.stringify(current.hashes)) throw new DesktopStop("DESKTOP_REVIEW_REQUIRED");
    const files = ledger(root, runId);
    await save(files.review, review);
    await save(files.archived, current.owner);
    await release(path.join(root, recordName), current.owner);
  }
  return review;
}

export function reviewCleanupExit(runId, options) {
  return reviewExit(runId, "cleanup", options);
}

export function reviewUpdaterExit(runId, options) {
  return reviewExit(runId, "updater", options);
}
