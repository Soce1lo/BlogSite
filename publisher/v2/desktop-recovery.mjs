// Offline operator review for Darwin exit records. No browser launch,
// process control, or mutation of the original ledger belongs in this module.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { browserExecutable } from "./desktop-pipe.mjs";
import { processSnapshot } from "./desktop-processes.mjs";
import { DesktopStop } from "./desktop-state.mjs";

const exec = promisify(execFile);
const options = { timeout: 8000, maxBuffer: 16 << 20, encoding: "utf8",
  env: { PATH: "/usr/bin:/bin:/usr/sbin", LC_ALL: "C", LANG: "C" } };
const requireEvidence = valid => {
  if (!valid) throw new DesktopStop("DESKTOP_REVIEW_REQUIRED");
};
const digest = value => createHash("sha256").update(value).digest("hex");
const utc = ms => new Date(ms).toISOString().slice(0, 19).replace("T", " ") + "+0000";
const helpers = browserExecutable.split("/MacOS/")[0] + "/Frameworks/Google Chrome Framework.framework/Versions/";
const packagedUpdater = /^[\d.]+\/Helpers\/GoogleUpdater\.app\/Contents\/MacOS\/GoogleUpdater$/u;
const unpackedUpdater = /^\/private\/var\/folders\/[\w-]+\/[\w-]+\/T\/com\.google\.GoogleUpdater\.GoogleUpdater_chrome_Unpacker_BeginUnzipping\.\w+\/GoogleUpdater\.app\/Contents\/MacOS\/GoogleUpdater$/u;
const chromeHelper = /^[\d.]+\/Helpers\/(Google Chrome Helper(?: \([\w ]+\))?)\.app\/Contents\/MacOS\/\1$/u;

function birthTime(ms) {
  const [weekday, month, day, year, time] = new Date(ms).toString().split(" ");
  return [weekday, month, Number(day), time, year].join(" ");
}

// Authenticate the coarse ps observations against another source from the same
// boot. Never accept a short label by itself or use it to authorize a signal.
export function corroborateHistory({ owner, stop, result, processes }, boot, events) {
  const start = Date.parse(owner.startedAt), end = Date.parse(result.endedAt);
  const root = processes[0];
  requireEvidence(root.group === root.pid && root.parent === owner.pid && processes.length > 1 &&
    processes.every(p => p.group === root.pid) && end - start <= 180_000);
  const observed = new Map(), witnesses = new Set();
  for (const event of events) {
    const ms = Date.parse(event.timestamp);
    if (!Number.isFinite(ms) || ms < start || ms > end) continue;
    const proc = processes.find(p => p.pid === event.processID);
    const image = event.processImagePath;
    if (!proc) {
      if (ms < Date.parse(stop.stoppedAt) || event.bootUUID !== boot) continue;
      const message = event.eventMessage ?? "";
      if (image === "/usr/libexec/runningboardd" && message.includes(":" + root.pid + "] termination reported by proc_exit")) {
        witnesses.add("proc_exit");
      }
      if (image === "/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/Resources/WindowServer" &&
          /Process death:.*\(Google Chrome\)/u.test(message) && message.includes("pid: " + root.pid + " ")) {
        witnesses.add("WindowServer");
      }
      continue;
    }
    requireEvidence(event.bootUUID === boot && typeof image === "string");
    if (observed.has(proc.pid)) {
      requireEvidence(observed.get(proc.pid) === image);
      continue;
    }
    requireEvidence(birthTime(ms) === proc.birth);
    if (proc === root) requireEvidence(image === browserExecutable);
    else requireEvidence(image.startsWith(helpers) && chromeHelper.test(image.slice(helpers.length)));
    observed.set(proc.pid, image);
  }
  requireEvidence(observed.size === processes.length && witnesses.size === 2);
  const fallback = [];
  for (const proc of processes) {
    const image = observed.get(proc.pid);
    const identity = command => digest(JSON.stringify([proc.pid, proc.birth, proc.group, command]));
    if (identity(image) === proc.identity) continue;
    const label = "(" + image.split("/").pop().slice(0, 16) + ")";
    requireEvidence(proc !== root && identity(label) === proc.identity);
    fallback.push(proc.pid);
  }
  requireEvidence(fallback.length > 0);
  return { matched: observed.size, fallback, exitWitnesses: [...witnesses].sort(), bootDigest: digest(boot) };
}

export function requireAbsent({ owner, processes }, table, cwd, listeners) {
  const pids = new Set([owner.pid, ...processes.map(proc => proc.pid)]);
  const group = processes[0].pid;
  requireEvidence(table.size > 0 && [...table.values()].every(proc =>
    !pids.has(proc.pid) && !pids.has(proc.parent) && proc.group !== group));
  requireEvidence(/^p\d+$/mu.test(cwd) && /^n\//mu.test(cwd) &&
    !/\/blogsite-(?:browser|design)-[^/\n]+(?:\/|$)/mu.test(cwd));
  requireEvidence(/^p\d+$/mu.test(listeners));
  for (const line of listeners.trim().split("\n")) {
    if (/^f\d+$/u.test(line)) continue;
    requireEvidence(/^p\d+$/u.test(line) && !pids.has(Number(line.slice(1))));
  }
}

async function survey(input) {
  const user = String(process.getuid());
  const probe = async filters => {
    const { stdout, stderr } = await exec("/usr/sbin/lsof", ["-nP", "-a", "-u", user, ...filters], options);
    requireEvidence(!stderr);
    return stdout;
  };
  const cwd = await probe(["-d", "cwd", "-Fpn"]);
  const listeners = await probe(["-iTCP", "-sTCP:LISTEN", "-Fp"]);
  requireAbsent(input, await processSnapshot(), cwd, listeners);
  for (const { pid } of [input.owner, ...input.processes]) {
    try { process.kill(pid, 0); } catch (error) {
      if (error.code === "ESRCH") continue;
      throw error;
    }
    throw new DesktopStop("DESKTOP_REVIEW_REQUIRED");
  }
  return new Date().toISOString();
}

export async function verifyDarwinExit(input) {
  const { owner, result, processes } = input;
  requireEvidence(process.platform === "darwin" && processes.length <= 128 &&
    Date.parse(result.endedAt) - Date.parse(owner.startedAt) <= 180_000);
  const group = processes[0].pid;
  const { stdout: boot } = await exec("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], options);
  requireEvidence(/^[0-9a-f-]{36}$/iu.test(boot.trim()));
  const predicate = "processIdentifier IN {" + processes.map(p => p.pid).join(",") +
    '} OR ((process == "WindowServer" OR process == "runningboardd") AND eventMessage CONTAINS "' +
    group + '" AND (eventMessage CONTAINS "Process death:" OR eventMessage CONTAINS "proc_exit"))';
  const { stdout, stderr } = await exec("/usr/bin/log", ["show", "--style", "ndjson", "--info",
    "--start", utc(Date.parse(owner.startedAt)), "--end", utc(Date.parse(result.endedAt) + 1000),
    "--predicate", predicate], options);
  requireEvidence(!stderr);
  const events = stdout.trim().split("\n").map(line => JSON.parse(line));
  const history = corroborateHistory(input, boot.trim(), events);
  const first = await survey(input);
  await sleep(1000);
  const second = await survey(input);
  return { ...history, surveys: [first, second], pidsAbsent: true, groupAbsent: true,
    managedCwdAbsent: true, listenersAbsent: true, controlReleased: result.controlReleased };
}

// This distinct case is an unregistered, short-lived updater child at the
// checking boundary. Never use the system log to acquire or signal a process.
export function corroborateUpdaterHistory(input, boot, events, table, prior) {
  const { owner, stop, result, processes, observation } = input;
  const root = processes[0], start = Date.parse(owner.startedAt);
  const stopped = Date.parse(stop.stoppedAt), end = Date.parse(result.endedAt);
  const id = observation?.pid;
  requireEvidence(observation?.kind === "unresolved" && stop.phase === "checking" &&
    stop.reason === "DESKTOP_OWNER_LOST" && Number.isSafeInteger(id) && id > 1 && id !== owner.pid &&
    !processes.some(p => p.pid === id) && root.group === root.pid && root.parent === owner.pid &&
    processes.every(p => p.group === root.pid) && result.controlReleased && !result.treeExited && !result.cleaned &&
    start <= stopped && stopped <= end && end - start <= 180_000);
  const window = events.filter(e => Date.parse(e.timestamp) >= start && Date.parse(e.timestamp) <= end);
  const images = new Map(), recorded = new Set(processes.map(p => p.pid));
  const updaters = new Set(), exit = new Map(), related = new Set();
  const deaths = new Set(), terminations = new Set();
  for (const e of window) {
    const pid = e.processID, image = e.processImagePath, msg = e.eventMessage ?? "";
    const time = Date.parse(e.timestamp);
    requireEvidence(boot === e.bootUUID && Number.isSafeInteger(pid) && typeof image === "string");
    if (image === "/usr/libexec/opendirectoryd") {
      const match = /^PID: (\d+), Client: 'GoogleUpdater', exited with 0 session\(s\), 0 node\(s\) and 0 active request\(s\)$/u.exec(msg);
      if (match) exit.set(Number(match[1]), time);
    }
    if (image === "/usr/libexec/runningboardd") {
      const match = /:(\d+)\] termination reported by proc_exit/u.exec(msg);
      if (match) terminations.add(Number(match[1]));
      if (time >= stopped && msg.includes(":" + root.pid + "] termination reported by proc_exit")) deaths.add("proc_exit");
    }
    if (time >= stopped && image === "/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/Resources/WindowServer" &&
        /Process death:.*\(Google Chrome\)/u.test(msg) && msg.includes("pid: " + root.pid + " ")) deaths.add("WindowServer");
    const packaged = image.startsWith(helpers) && packagedUpdater.test(image.slice(helpers.length));
    const unpacked = unpackedUpdater.test(image);
    if (pid !== id && !recorded.has(pid) && !image.startsWith(helpers) && image !== browserExecutable &&
        !image.endsWith("/GoogleUpdater")) continue;
    const helper = image.startsWith(helpers) && (chromeHelper.test(image.slice(helpers.length)) ||
      /^[\d.]+\/Helpers\/chrome_crashpad_handler$/u.test(image.slice(helpers.length)));
    requireEvidence(pid > 1 && pid !== owner.pid && (image === browserExecutable || helper || packaged || unpacked) &&
      /^[a-f\d-]{36}$/iu.test(e.processImageUUID ?? ""));
    const entry = images.get(pid) ?? { image, uuid: e.processImageUUID, first: time, packaged, unpacked };
    requireEvidence(entry.image === image && entry.uuid === e.processImageUUID && entry.first <= time);
    images.set(pid, entry);
    if (packaged || unpacked) {
      updaters.add(pid);
      if (msg.endsWith("Emitted a UPDATER_PROCESS START event to the history log")) {
        requireEvidence(entry.begin === undefined);
        entry.begin = time;
      }
      if (msg.endsWith("Emitted a UPDATER_PROCESS END event to the history log")) {
        requireEvidence(entry.finish === undefined);
        entry.finish = time;
      }
    }
  }
  requireEvidence(images.size <= 128 && deaths.size === 2 && images.get(root.pid)?.image === browserExecutable);
  for (const p of processes) {
    const observed = images.get(p.pid);
    requireEvidence(observed && !observed.unpacked && birthTime(observed.first) === p.birth &&
      digest(JSON.stringify([p.pid, p.birth, p.group, observed.image])) === p.identity);
  }
  const primary = processes.find(p => images.get(p.pid).packaged && p.parent === root.pid);
  const suspect = images.get(id);
  const updaterPids = [...updaters].sort((a, b) => a - b);
  // The OS can discard the info-level opendirectoryd rows before an operator
  // authorizes review. Only a previously completed, digest-bound live survey
  // can supply that witness. Recheck all durable identity and process events.
  if (prior) {
    const v = prior.verification;
    requireEvidence(v && !v.priorProof && prior.runId === owner.runId && v.bootDigest === digest(boot) &&
      v.matched === processes.length && v.observedPid === id && suspect?.unpacked &&
      v.imageDigest === digest(suspect.image) && v.controlReleased === true &&
      v.pidsAbsent === true && v.groupAbsent === true && v.managedCwdAbsent === true && v.listenersAbsent === true &&
      JSON.stringify(v.exitWitnesses) === JSON.stringify([...deaths].sort()) &&
      JSON.stringify(v.updaterPids) === JSON.stringify(updaterPids) &&
      Array.isArray(v.surveys) && v.surveys.length === 2 && end < Date.parse(v.surveys[0]) &&
      Date.parse(v.surveys[1]) - Date.parse(v.surveys[0]) >= 1000 &&
      Date.parse(v.surveys[1]) <= Date.parse(prior.reviewedAt) &&
      Array.isArray(v.surveyedPids) && v.surveyedPids.length <= 128 &&
      v.surveyedPids.every(pid => Number.isSafeInteger(pid) && pid > 1) &&
      [...recorded, ...updaters].every(pid => v.surveyedPids.includes(pid)));
    const witnessed = Date.parse(v.updaterExit);
    requireEvidence(suspect.finish <= witnessed && witnessed <= stopped &&
      (!exit.has(id) || exit.get(id) === witnessed));
    exit.set(id, witnessed);
    for (const pid of v.surveyedPids) related.add(pid);
  }
  requireEvidence(primary && terminations.has(primary.pid) && suspect?.unpacked &&
    images.get(primary.pid).first < suspect.first && suspect.first >= stopped - 1000 &&
    exit.get(id) <= stopped && updaters.size >= 2);
  for (const pid of updaters) {
    const e = images.get(pid);
    requireEvidence(e.first <= e.begin && e.begin <= e.finish &&
      (exit.has(pid) ? e.finish <= exit.get(pid) : prior && prior.verification.updaterPids.includes(pid)) &&
      (!e.unpacked || e.image === suspect.image && e.uuid === suspect.uuid));
  }
  for (const [pid, e] of images) {
    const live = table.get(pid);
    // Exclude an unrelated, already-running GUI only on a verified older
    // birth, a different group and a matching complete process identity.
    if (live && !recorded.has(pid) && e.image === browserExecutable &&
        Date.parse(live.birth) < start - 1000 && live.group !== root.pid && !live.incomplete &&
        live.identity === digest(JSON.stringify([pid, live.birth, live.group, e.image]))) continue;
    related.add(pid);
  }
  requireEvidence([...exit.keys()].every(pid => updaters.has(pid)));
  return {
    matched: recorded.size, exitWitnesses: [...deaths].sort(), bootDigest: digest(boot),
    updaterPids, observedPid: id, updaterExit: new Date(exit.get(id)).toISOString(),
    imageDigest: digest(suspect.image), surveyedPids: [...related].sort((a, b) => a - b),
  };
}

export async function verifyUpdaterExit(input, prior) {
  requireEvidence(process.platform === "darwin" && input.processes.length <= 128);
  const { stdout: boot } = await exec("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], options);
  requireEvidence(/^[0-9a-f-]{36}$/iu.test(boot.trim()));
  const ids = [...input.processes.map(p => p.pid), input.observation.pid];
  const predicate = "processIdentifier IN {" + ids.join(",") + "} OR " +
    'processImagePath CONTAINS "/GoogleUpdater.app/" OR processImagePath CONTAINS "/Google Chrome.app/Contents/" OR ' +
    '(process == "opendirectoryd" AND eventMessage CONTAINS "GoogleUpdater") OR ' +
    '((process == "WindowServer" OR process == "runningboardd") AND ' +
    '(eventMessage CONTAINS "Process death:" OR eventMessage CONTAINS "proc_exit"))';
  const { stdout, stderr } = await exec("/usr/bin/log", ["show", "--style", "ndjson", "--info",
    "--start", utc(Date.parse(input.owner.startedAt)), "--end", utc(Date.parse(input.result.endedAt) + 1000),
    "--predicate", predicate], options);
  requireEvidence(!stderr);
  const events = stdout.trim().split("\n").map(line => JSON.parse(line));
  const history = corroborateUpdaterHistory(input, boot.trim(), events, await processSnapshot(), prior);
  const all = { owner: input.owner, processes: [...input.processes, ...history.surveyedPids
    .filter(pid => !input.processes.some(p => p.pid === pid)).map(pid => ({ pid }))] };
  const first = await survey(all);
  await sleep(1000);
  const second = await survey(all);
  return { ...history, surveys: [first, second], pidsAbsent: true, groupAbsent: true,
    managedCwdAbsent: true, listenersAbsent: true, controlReleased: input.result.controlReleased };
}
