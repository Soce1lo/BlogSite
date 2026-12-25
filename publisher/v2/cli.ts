import { parseArgs } from "node:util";
import path from "node:path";
import { once } from "node:events";
import { ensure, digest, PublishingError, type Target } from "../protocol";
import { file, json, outsideLibrary } from "../files";
import pin from "../quartz-version.json" with { type: "json" };
import { backupCommand, recoveryCommand } from "./backup-commands";
import { lockedBackup } from "./backup-lock";
import { adopt, importedTarget, type ImportSource } from "./adopt";
import { accept, backupRelease, getJob, reconcile, runJob, status, type Runtime } from "./jobs";
import { alive, Fault, Refused, requireState, safeCode, type Site } from "./journal";
import { acceptBuilder, getBaseline, lookup, makePlan } from "./plans";
import { readInstalledBuildIdentity } from "./install-identity";
import { startChild, stopPreview, worker, type Work } from "./process";
import { boundHome, defaultHome, openHome, requireTargetHome, runtime, trialHome, type Home } from "./runtime";
import { productionTarget, trialTarget } from "../site/engagement";
import { createLoginDelivery } from "./login";
import { capabilities, directoryFrame, encodeResponse, limits, parseRequest, publisherVersion, readFrame, type Frame } from "./wire";
import type { Confirmation } from "./ports";
import { githubTarget } from "./delivery-artifact";

type Options = Record<string, string | undefined>;
const fields = [
  "home", "mode", "remote", "snapshot", "sha256", "public", "artifact-digest", "source", "target", "plan",
  "request-id", "input-digest", "package", "intent", "confirmation", "confirm", "release", "client-id", "page",
  "from", "digest", "out", "config", "important", "site", "repository", "base-url", "parent", "candidate",
];
const messages: Record<string, string> = {
  UNAUTHORIZED: "请先将本机客户端绑定至指定站点。",
  TARGET_MISMATCH: "本机配置与当前目标不一致，请检查绑定。",
  REQUEST_CONFLICT: "请求编号已被其他确认使用。",
  PLAN_ALREADY_ACCEPTED: "该计划已受理，请按原请求查询。",
  REQUEST_NOT_FOUND: "未找到原请求。请核对工作区和交付记录，禁止自动重发。",
  TARGET_BUSY: "已有任务仍在处理或待核验，请先查看该任务。",
  PREVIEW_REQUIRED: "请核对同一计划的冻结预览和产物摘要。",
  SITE_UPDATE_REQUIRED: "构建程序已改变，请先单独审阅站点更新。",
  REVIEW_REQUIRED: "请逐项确认全部待核对变化及撤稿。",
  NO_ARTIFACT_CHANGE: "访客网站没有变化，未产生新提交。",
  NO_PUBLIC_CHANGE: "没有待发布的公开变化。",
  CONFIRMATION_EXPIRED: "确认已失效，请重新核对本批。",
  DELIVERY_DISABLED: "仅可预演，尚未启用正式交付。",
  BACKUP_CONFIG: "尚未配置可用的独立备份仓库。",
  WORKER_INTERRUPTED: "未收到进程的完整响应。请按原请求查证。",
  MAINTENANCE_BUSY: "本站正在修改配置或核对写入身份，请稍后重试。",
};

function needed(values: Options, name: string) {
  const value = values[name];
  ensure(value, "INVALID_REQUEST");
  return value;
}

async function issue(env: Runtime, clientId: string, confirmation: Confirmation) {
  const { job, fresh } = await accept(env, clientId, confirmation);
  if (fresh) await startChild(env.directory, { action: "release", requestId: job.view.requestId });
  return status(getJob(env, job.view));
}
async function description(site?: Site) {
  const version = (await readInstalledBuildIdentity())?.publisherVersion ?? publisherVersion;
  return { supportedProtocols: [1, 2], publisherVersion: version, snapshotVersion: 1, quartzVersion: pin.version,
    capabilities, limits, paired: !!site, deliveryEnabled: !!site?.enabled,
    sites: site ? [{ siteId: site.siteId, target: site.target }] : [] };
}

async function dispatch(home: Home, frame: Frame) {
  const { request: req } = frame;
  if (req.operation === "describe" && !req.auth) return description();
  const env = runtime(home);
  if (req.operation === "pair") return home.devices.pair(req.code);
  requireState(req.auth, "UNAUTHORIZED");
  const bound = await home.devices.authenticate(req.auth, env.site.siteId);
  requireState(digest(bound.target) === digest(env.site.target), "TARGET_MISMATCH");
  if (req.operation === "describe") return description(env.site);
  requireState(req.siteId === bound.siteId, "UNAUTHORIZED");
  switch (req.operation) {
    case "baseline":
      return getBaseline(env, req.page, req.baseRelease);
    case "plan":
      return makePlan(env, bound.clientId, frame);
    case "preview": {
      const { planId, inputDigest } = req;
      lookup(env, bound.clientId, planId, inputDigest);
      return startChild(env.directory, { action: "preview", clientId: bound.clientId, planId, inputDigest });
    }
    case "release": {
      const { protocolVersion: _version, operation: _op, auth: _auth, ...approval } = req;
      return issue(env, bound.clientId, approval);
    }
    case "status": return status(getJob(env, req));
    case "verify": return runJob(env, getJob(env, req).view.requestId, "verify");
    case "retryBackup": return backupRelease(env, req.releaseId, req.requestId);
  }
}

async function init(home: Home, values: Options, restore: boolean) {
  const source: ImportSource = restore
    ? { archive: needed(values, "from"), recoveryDigest: needed(values, "digest") }
    : { snapshot: needed(values, "snapshot"), sha256: needed(values, "sha256"),
      publicDir: needed(values, "public"), artifactDigest: needed(values, "artifact-digest") };
  const { siteId, target } = await importedTarget(source);
  const mode = needed(values, "mode");
  ensure(mode === "rehearsal" || mode === "trial" || mode === "production", "INVALID_REQUEST");
  const sourceCommit = needed(values, "source");
  ensure(/^[a-f0-9]{40}$/u.test(sourceCommit), "INVALID_REQUEST");
  if (mode !== "rehearsal") {
    githubTarget(target);
    requireState(!values.remote && values.repository === target.repository && values["base-url"] === target.baseUrl,
      "TARGET_MISMATCH");
  }
  const site = { mode, sourceCommit, siteId, target, enabled: mode === "rehearsal",
    ...(mode === "rehearsal" ? { remote: needed(values, "remote") } : {}) } satisfies Site;
  return adopt(runtime(home, site), source);
}

export function validateMaintenanceTarget(site: Site, values: Options) {
  const { mode, ...options } = values;
  requireState((mode === undefined || site.mode === mode) &&
    (values.repository === undefined || site.target.repository === values.repository) &&
    (values["base-url"] === undefined || site.target.baseUrl === values["base-url"]), "TARGET_MISMATCH");
  return options;
}

async function credential(home: Home, which: string, v: Options) {
  const site = home.journal.site();
  if (site) validateMaintenanceTarget(site, v);
  if (which === "github-cli") {
    requireState(site && !site.enabled && site.mode === "production" && !home.synthetic &&
      !home.journal.held() && v.confirm === "use-existing-login" &&
      v.repository === productionTarget.repository && v["base-url"] === productionTarget.baseUrl &&
      v.mode === "production", "UNAUTHORIZED");
    const env = runtime(home, site);
    const port = await createLoginDelivery({ directory: path.join(env.directory, "delivery"), target: site.target },
      "approvedProduction");
    requireState(port.checkWriter, "DELIVERY_AUTH_REQUIRED");
    await port.checkWriter(home.journal.base().releaseId);
    home.journal.configure({ ...site, githubIdentity: "github-cli" });
    return { githubIdentity: "github-cli", deliveryEnabled: false, target: site.target };
  }
  const target: Target = site?.target ?? { repository: needed(v, "repository"), branch: "gh-pages",
    baseUrl: needed(v, "base-url") };
  ensure(which === "github" || which === "backup" && !!site, "INVALID_REQUEST");
  if (which === "github") {
    requireState(!home.synthetic, "UNAUTHORIZED");
    const waiting = home.journal.held();
    requireState(!site?.enabled && (!waiting || !site?.githubIdentity &&
      !alive(waiting.worker ?? waiting.launcher, waiting.ownerStarted)), "TARGET_BUSY");
    const mode = v.mode ?? site?.mode ?? "production";
    requireState(mode === "trial" || mode === "production", "TARGET_MISMATCH");
    requireTargetHome(home.directory, mode);
    requireState(digest(target) === digest(mode === "trial" ? trialTarget : productionTarget), "TARGET_MISMATCH");
    githubTarget(target);
  } else if (site) {
    requireTargetHome(home.directory, site.mode);
  }
  const input: Buffer[] = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    ensure(length <= 8192, "INVALID_REQUEST");
    input.push(chunk);
  }
  const value = Buffer.concat(input).toString("utf8").replace(/\r?\n$/u, "");
  ensure(value.length >= 12 && !/[\0\r\n]/u.test(value), "INVALID_REQUEST");
  await home.credentials.set(which === "github" ? "github:" + digest(target) : "backup:" + site!.mode + ":" + site!.siteId, value);
  if (which === "github" && site?.githubIdentity) {
    home.journal.configure({ ...site, githubIdentity: undefined });
  }
  return { stored: true };
}

// Only the known, already-pushed head may supersede a prior verified
// baseline, and only after the maintainer explicitly names that commit.
export async function authorizeWriter(env: Runtime, v: Options) {
  const { site, journal } = env;
  const base = journal.base();
  const pending = journal.held();
  let expected = base.releaseId;
  if (pending) {
    requireState(v.confirm === "continue-recovery" && pending.commit && v.parent === pending.commit &&
      pending.view.baseRelease === base.releaseId && pending.view.pushState === "confirmed" &&
      pending.view.outcome === "needsAttention" && !alive(pending.worker ?? pending.launcher, pending.ownerStarted),
      "TARGET_BUSY");
    expected = pending.commit;
  } else {
    requireState(!v.parent && !v.confirm, "BASE_MISMATCH");
  }
  const port = await env.delivery();
  if (site.mode !== "rehearsal") {
    requireState(port.checkWriter, "DELIVERY_AUTH_REQUIRED");
    await port.checkWriter(expected);
  }
  requireState(await port.head() === expected && journal.base().releaseId === base.releaseId &&
    journal.held()?.view.requestId === pending?.view.requestId, "BASE_MISMATCH");
  if (!pending) ensure((await getBaseline(env)).onlineVerified, "BASE_MISMATCH");
}

export async function maintenance(home: Home, name: string, sub: string, v: Options) {
  // Keep credential rotation, provider selection and the complete write
  // permission check mutually exclusive. Open the current site under the lock.
  if (["init", "credential", "enable", "disable"].includes(name) ||
    (name === "restore" && sub === "adopt") || (name === "backup" && sub === "configure")) {
    try {
      return await lockedBackup(path.join(home.directory, "maintenance.lock"), () => operate(home, name, sub, v));
    } catch (error) {
      if (safeCode(error) === "BACKUP_BUSY") throw new Fault("MAINTENANCE_BUSY");
      throw error;
    }
  }
  return operate(home, name, sub, v);
}

async function operate(home: Home, name: string, sub: string, v: Options) {
  if (name === "init" || name === "restore" && sub === "adopt") return init(home, v, name === "restore");
  if (name === "credential") return credential(home, sub, v);
  const env = runtime(home);
  const { site, directory, journal } = env;
  const routed = validateMaintenanceTarget(site, v);
  if (name === "pair" && sub === "invite") return home.devices.issue(site.siteId, site.target);
  if (name === "pair" && sub === "revoke") return { revoked: await home.devices.revoke(needed(v, "client-id")) };
  if (name === "enable" || name === "disable") {
    requireState(v.repository === site.target.repository && v["base-url"] === site.target.baseUrl,
      "TARGET_MISMATCH");
    if (name === "enable") await authorizeWriter(env, v);
    journal.configure({ ...site, enabled: name === "enable" });
    return { deliveryEnabled: name === "enable" };
  }
  if (name === "describe") return {
    ...await description(site), githubIdentity: site.mode === "rehearsal" ? "local" : site.githubIdentity ?? "keychain",
  };
  if (name === "approve-builder") return acceptBuilder(env, needed(v, "plan"), needed(v, "input-digest"),
    needed(v, "artifact-digest"));
  if (name === "baseline") return getBaseline(env, v.page, v.release);
  if (name === "plan") {
    const mode = needed(v, "intent");
    ensure(["site", "content", "recovery"].includes(mode) &&
      (mode === "recovery" || (mode === "content") === !!v.package), "INVALID_REQUEST");
    const frame = v.package ? await directoryFrame(v.package, { clientId: "operator", token: "local-operator-only" })
      : undefined;
    return makePlan(env, "operator", frame, mode === "recovery");
  }
  if (name === "preview") {
    const planId = needed(v, "plan");
    if (sub === "close") return { stopped: await stopPreview(directory, planId) };
    const inputDigest = needed(v, "input-digest");
    lookup(env, "operator", planId, inputDigest);
    return startChild(directory, { action: "preview", clientId: "operator", planId, inputDigest });
  }
  if (name === "release") {
    const input = path.resolve(needed(v, "confirmation"));
    await outsideLibrary(path.dirname(input));
    const object = json(await file(path.dirname(input), path.basename(input))) as Record<string, unknown>;
    ensure(object && typeof object === "object" && !Array.isArray(object) && !Object.hasOwn(object, "auth") &&
      (!Object.hasOwn(object, "operation") || object.operation === "release"), "INVALID_REQUEST");
    ensure(!Object.hasOwn(object, "protocolVersion") || object.protocolVersion === 2, "INCOMPATIBLE_VERSION");
    const approval = parseRequest({ ...object, operation: "release", protocolVersion: 2,
      auth: { clientId: "operator", token: "local-operator-only" } });
    ensure(approval.operation === "release" && v.confirm === approval.artifactDigest &&
      v["input-digest"] === approval.inputDigest, "INVALID_REQUEST");
    const { auth: _auth, protocolVersion: _v, operation: _op, ...confirmation } = approval;
    return issue(env, "operator", confirmation);
  }
  if (name === "status" || name === "verify") {
    const task = getJob(env, { requestId: v["request-id"], releaseId: v.release });
    return name === "status" ? { ...status(task), expectedHead: task.expectedHead,
      candidate: task.commit } : runJob(env, task.view.requestId, "verify");
  }
  if (name === "reconcile") {
    requireState(v.confirm === "no-push-in-flight" && v.repository === site.target.repository,
      "REVIEW_REQUIRED");
    return reconcile(env, needed(v, "request-id"), needed(v, "parent"), needed(v, "candidate"));
  }
  if (name === "backup") {
    if (sub === "retry") return backupRelease(env, needed(v, "release"), needed(v, "request-id"));
    return backupCommand(sub, routed, env);
  }
  ensure(false, "INVALID_REQUEST");
}

export async function runCLI(command: string, args: string[]) {
  process.umask(0o077);
  let operation = command;
  let home: Home | undefined;
  try {
    const options = Object.fromEntries(fields.map(key => [key, { type: "string" as const }]));
    const { values, positionals } = parseArgs({ args, options, allowPositionals: true });
    const { home: input = values.mode === "trial" ? trialHome() : defaultHome(), ...v } = values;
    ensure(positionals.length <= 2 && (command === "v2" || !positionals.length && !Object.keys(v).length),
      "INVALID_REQUEST");
    const [name, sub = ""] = positionals;
    if (name) operation = name;
    const internal = command === "_publisher-task";
    if (internal) requireState(process.send, "UNAUTHORIZED");
    const message = internal ? once(process, "message") : null;
    const frame = command === "rpc" ? await readFrame(process.stdin, name => { operation = name; }) : undefined;
    if (frame) operation = frame.request.operation;
    if (name === "restore" && sub !== "adopt") {
      const result = await recoveryCommand(sub, v);
      console.log(JSON.stringify({ protocolVersion: 2, operation, ok: true, ...result }));
      return;
    }
    let selected = input;
    if (frame && !values.home) {
      const req = frame.request;
      if (req.operation === "describe" && !req.auth) {
        console.log(encodeResponse({ protocolVersion: 2, operation, ok: true, ...await description() }));
        return;
      }
      selected = req.operation === "pair" ? await boundHome(req) : await boundHome(req.auth!);
    }
    home = await openHome(selected, name === "init" || name === "credential" ||
      (name === "restore" && sub === "adopt") || operation === "describe");
    if (message) {
      await worker(runtime(home), (await message)[0] as Work);
      return;
    }
    const result = frame ? await dispatch(home, frame) : await maintenance(home, name, sub, v);
    const mode = home.journal.site()?.mode;
    const reply = { protocolVersion: 2, operation, ok: true,
      ...(mode && mode !== "production" ? { rehearsal: true } : {}), ...result };
    console.log(frame ? encodeResponse(reply) : JSON.stringify(reply));
  } catch (error) {
    const code = error instanceof TypeError ? "INVALID_REQUEST" : safeCode(error);
    const message = error instanceof PublishingError ? error.message :
      messages[code] ?? "操作未完成，请核对目标、任务及可恢复状态。";
    const routes = error instanceof PublishingError ? error.routes : [];
    const known = ["rpc", "v2", ...capabilities, "pair", "init", "credential", "enable", "disable", "backup", "restore"];
    console.log(JSON.stringify({ protocolVersion: 2, operation: known.includes(operation) ? operation : "invalid",
      ok: false, code, message, routes,
      ...(operation === "release" && error instanceof Refused ? { rejection: error.rejection } : {}) }));
    process.exitCode = 1;
  } finally {
    home?.journal.close();
  }
}
