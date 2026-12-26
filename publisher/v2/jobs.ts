import { randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { stage, writeJson } from "../files";
import { digest, ensure } from "../protocol";
import { loadBundle, saveBundle } from "../snapshot";
import { alive, type Base, type Job, checkTime, Fault, Refused, requireState, safeCode, visibleRevision } from "./journal";
import { deliveryInput, type Environment, lookup, packagePath, statePath } from "./plans";
import type { Confirmation, DeliveryInput, Evidence, FrozenPlan, JobView, Receipt, ReceiptPage } from "./ports";
import { createRecoveryPackage, verifyRecoveryPackage } from "./recovery";
import { backupForSite } from "./backup-commands";
import { validateBackupId } from "./backup";
import type { CredentialStore } from "./private-store";
import { parseRequest, rejectionCodes } from "./wire";

export interface Runtime extends Environment {
  credentials: CredentialStore;
  stillAuthorized(clientId: string): Promise<boolean>;
}
type JobQuery = { requestId?: string; jobId?: string; releaseId?: string };

export function getJob(env: Environment, query: JobQuery) {
  const job = env.journal.find(query);
  requireState(job && job.view.siteId === env.site.siteId, "REQUEST_NOT_FOUND");
  return job;
}
export function readJobStatus(env: Environment, query: JobQuery): Job {
  let job = getJob(env, query);
  while (job.view.outcome === "running") {
    const revision = visibleRevision(job);
    if (revision === job.view.revision) return job;
    // The worker can finish between the SELECT and the liveness check.
    // A newer row has its own owner and must be evaluated on its own terms.
    const current = getJob(env, { jobId: job.view.jobId });
    if (current.view.revision === job.view.revision) {
      return { ...current, view: { ...current.view, revision, outcome: "needsAttention",
        problem: { code: "WORKER_INTERRUPTED" }, allowedActions: ["status", "verify"] } };
    }
    job = current;
  }
  return job;
}

// Maintenance only. Absence from one read is never interpreted as a failed
// push. Require a deliberate reconciliation against the same prepared commit,
// the expected parent and the saved request, with no execution still active.
export async function reconcile(env: Runtime, requestId: string, expected: string, candidate: string) {
  const job = getJob(env, { requestId });
  const v = job.view;
  requireState(job.commit === candidate && job.expectedHead === expected && v.pushState === "unknown" &&
    env.journal.held()?.view.requestId === requestId && !alive(job.worker ?? job.launcher, job.ownerStarted), "TASK_CHANGED");
  const head = await (await env.delivery()).head();
  if (head === candidate) return runJob(env, requestId, "verify");
  requireState(head === expected, "BASE_MISMATCH");
  delete job.worker;
  v.problem = { code: "RECONCILED_NOT_APPLIED" };
  v.outcome = "failed";
  v.pushState = "notApplied";
  v.allowedActions = ["status"];
  env.journal.update(job, false);
  return v;
}

const sameSet = (left: string[], right: string[]) => digest([...left].sort()) === digest([...right].sort());

export async function accept(env: Runtime, clientId: string, confirmation: Confirmation) {
  parseRequest({ ...confirmation, protocolVersion: 2, operation: "release",
    auth: { clientId, token: "local-validation-only" } });
  try {
    return await preflight(env, clientId, confirmation);
  } catch (error) {
    // A concurrent identical request may have been accepted while checking
    // the remote head, even when this caller now sees a different baseline.
    const code = safeCode(error);
    const known = rejectionCodes.includes(code);
    const duplicate = known ? env.journal.refuse(confirmation, clientId, code)
      : env.journal.duplicate(confirmation, clientId);
    if (duplicate) return { job: duplicate, fresh: false };
    if (known) throw new Refused(code, confirmation);
    throw error;
  }
}

async function preflight(env: Runtime, clientId: string, confirmation: Confirmation) {
  const { journal, site } = env;
  const duplicate = journal.duplicate(confirmation, clientId);
  if (duplicate) return { job: duplicate, fresh: false };
  requireState(site.enabled, "DELIVERY_DISABLED");
  const { requestId, target, baseRelease, planId, siteId, inputDigest, artifactDigest } = confirmation;
  const draft = lookup(env, clientId, planId, inputDigest);
  const p = draft.plan;
  ensure(siteId === p.siteId && digest(target) === digest(p.target) && baseRelease === p.baseRelease,
    "BASE_MISMATCH");
  requireState(artifactDigest === draft.artifactDigest, "PREVIEW_REQUIRED");
  checkTime(confirmation, p.expiresAt);
  requireState(!p.blockers.length && sameSet(p.reviewRequired.map(i => i.id), confirmation.confirmedReviewIds) &&
    sameSet(p.effects.withdrawn, confirmation.confirmedWithdrawals), "REVIEW_REQUIRED");
  const { input } = await deliveryInput(env, draft, draft.builder.sourceCommit, true);
  requireState(await (await env.delivery()).head() === input.expectedHead, "BASE_MISMATCH");
  const view: Omit<JobView, "backup"> = {
    requestId, target, baseRelease, planId, siteId, inputDigest, artifactDigest,
    jobId: "j-" + randomUUID(), stage: "accepted", outcome: "running", pushState: "notStarted",
    onlineVerified: false, revision: 1,
    allowedActions: ["status"],
  };
  return journal.accept({ clientId, view, confirmation, launcher: process.pid, expectedHead: input.expectedHead,
    sourceCommit: draft.builder.sourceCommit }, p.expiresAt);
}

export function receiptPages(plan: FrozenPlan): ReceiptPage[] {
  return plan.effects.details.map(({ before, after }) => {
    const page = (after ?? before)!;
    return {
      result: !before ? "created" : !after ? "withdrawn" : "updated",
      permalink: page.permalink,
      ...(before ? { previousPermalink: before.permalink } : {}),
      firstPublished: page.firstPublished,
      aliases: page.aliases,
      url: new URL(page.permalink.slice(1), plan.target.baseUrl).href,
    };
  });
}

export function verifiedReceipt(
  confirmation: Confirmation, jobId: string, commit: string, revision: number,
  snapshotDigest: string, pages: ReceiptPage[], pending: boolean,
): Receipt {
  return {
    ...confirmation, protocolVersion: 2, jobId, releaseId: commit, commit, stage: "verified",
    verifiedAt: new Date().toISOString(), snapshotDigest, revision, pages,
    checks: { deployment: "passed", content: "passed", discovery: "passed", assets: "passed" },
    backup: { local: "saved", ecs: pending ? "pending" : "notConfigured" },
  };
}

function verifiedActions(receipt: Receipt) {
  return receipt.backup.ecs === "notConfigured" ? ["status", "verify"] : ["status", "verify", "retryBackup"];
}

export function recoveredJob(receipt: Receipt, base: Base, sourceCommit: string): Job {
  const { requestId, siteId, jobId, target, baseRelease, planId, inputDigest, artifactDigest,
    confirmedAt, confirmedWithdrawals, confirmedReviewIds, revision, backup, commit } = receipt;
  const identity = { requestId, siteId, target, baseRelease, planId, inputDigest, artifactDigest };
  return {
    view: { ...identity, jobId, receipt, stage: "verified", outcome: "completed", pushState: "confirmed",
      onlineVerified: true, revision, allowedActions: verifiedActions(receipt), backup },
    confirmation: { ...identity, confirmedAt, confirmedWithdrawals, confirmedReviewIds },
    clientId: "restored", sourceCommit, commit, expectedHead: baseRelease, recoveryDigest: base.recoveryDigest,
  };
}

export async function attachWorkspace(env: Environment, base: Base) {
  const dir = statePath(env.directory, base.releaseId);
  const source = path.join(packagePath(env.directory, base.releaseId), "content");
  if (!await lstat(dir).catch(() => null)) {
    const bundle = await loadBundle(source);
    ensure(digest(bundle.snapshot) === base.snapshotDigest, "BASE_MISMATCH");
    await stage(path.dirname(dir), path.basename(dir), async tmp => {
      await saveBundle(path.join(tmp, "baseline", "content"), bundle);
      await writeJson(path.join(tmp, "baseline"), "reference.json", {
        origin: "import", snapshotDigest: base.snapshotDigest,
      });
    });
  }
  const saved = await loadBundle(path.join(dir, "baseline", "content"));
  ensure(digest(saved.snapshot) === base.snapshotDigest, "BASE_MISMATCH");
}

async function promote(env: Runtime, job: Job, input: DeliveryInput, contentDir: string, evidence: Evidence) {
  const commit = job.commit!;
  const { plan, builder } = env.journal.draft(job.view.planId);
  const candidate = { ...input.candidate, baseRelease: commit };
  const snapshotDigest = digest(candidate);
  const output = packagePath(env.directory, commit);
  let receipt = verifiedReceipt(job.confirmation, job.view.jobId, commit, job.view.revision + 1,
    snapshotDigest, receiptPages(plan), job.view.backup.ecs === "pending");
  const build = {
    ...builder, builderDigest: plan.builderDigest, candidateDigest: plan.candidateDigest,
    inputDigest: plan.inputDigest, artifactDigest: input.artifactDigest,
  };
  // If the worker died between the atomic directory rename and the SQL commit,
  // preserve the first verification timestamp and validate the immutable copy.
  if (await lstat(output).catch(() => null)) {
    const original = await verifyRecoveryPackage(output);
    ensure(original.receipt.jobId === job.view.jobId && digest(original.build) === digest(build) &&
      original.receipt.snapshotDigest === snapshotDigest && original.receipt.releaseId === commit, "BASE_MISMATCH");
    receipt = { ...original.receipt, revision: receipt.revision };
  } else {
    await createRecoveryPackage({ ...input, ...evidence, receipt, build, output, contentDir });
  }
  const { recoveryDigest } = await verifyRecoveryPackage(output);
  const base = { releaseId: commit, artifactDigest: input.artifactDigest,
    builderDigest: plan.builderDigest, snapshotDigest, recoveryDigest };
  await attachWorkspace(env, base);
  requireState(await (await env.delivery()).head() === commit, "DELIVERY_HEAD_CHANGED");
  job.recoveryDigest = recoveryDigest;
  const view = job.view;
  view.receipt = receipt;
  view.backup = receipt.backup;
  view.stage = "verified";
  view.onlineVerified = true;
  view.outcome = "completed";
  view.allowedActions = verifiedActions(receipt);
  delete view.problem;
  delete job.worker;
  env.journal.update(job, false, base);
}

export async function backupRelease(
  env: Runtime, releaseId: string, requestId: string, source: "rpc" | "automatic" | "operator",
) {
  validateBackupId(requestId);
  return env.journal.useBackup(site => {
    const job = getJob(env, { releaseId });
    requireState(job.view.receipt && job.recoveryDigest && job.view.onlineVerified, "BACKUP_MISSING");
    // A client can only retry an approved transfer. Only an explicit maintenance
    // command may add a backup to a release that was accepted as local-only.
    if (source !== "operator") requireState(job.view.backup.ecs !== "notConfigured" &&
      job.view.allowedActions.includes("retryBackup"), "BACKUP_NOT_ALLOWED");
    return transferRelease({ ...env, site }, releaseId, requestId, job.recoveryDigest);
  });
}

async function transferRelease(env: Runtime, releaseId: string, requestId: string, recoveryDigest: string) {
  env.journal.bindBackup(requestId, releaseId);
  const backup = backupForSite(env);
  const recoveryDir = packagePath(env.directory, releaseId);
  const result = await backup.retryBackup({ siteId: env.site.siteId, releaseId, requestId, recoveryDir,
    recoveryDigest }).then(() => undefined, safeCode);
  const latest = getJob(env, { releaseId });
  // A subsequent read error belongs to the transfer record, not the
  // already verified receipt. Report it to the caller without rewriting history.
  if (latest.view.backup.ecs === "saved") {
    if (result) throw new Fault(result);
    return latest.view;
  }
  if (result === "BACKUP_BUSY") return latest.view;
  const view = latest.view;
  view.backup.ecs = result ? "failed" : "saved";
  view.receipt!.backup = view.backup;
  view.allowedActions = verifiedActions(view.receipt!);
  if (result) view.problem = { code: result };
  else delete view.problem;
  env.journal.update(latest, false);
  return view;
}

export async function runJob(env: Runtime, req: string, action: "release" | "verify") {
  const { journal } = env;
  const job = journal.claim(req, action);
  const v = job.view;
  try {
    const port = await env.delivery();
    if (v.receipt) {
      // Rechecking history must never roll the active pointer back.
      const dir = packagePath(env.directory, v.receipt.releaseId);
      const archive = await verifyRecoveryPackage(dir, job.recoveryDigest);
      const { snapshot } = await loadBundle(path.join(dir, "content"));
      const input: DeliveryInput = { ...archive.artifact, publicDir: path.join(dir, "artifact", "public"),
        target: v.target, previous: snapshot, candidate: snapshot, expectedHead: v.receipt.releaseId,
        absentRoutes: archive.evidence.online.filter(probe => probe.status !== 200).map(probe => probe.route),
        sourceCommit: archive.build.sourceCommit, intent: "site" };
      await port.verify(v.receipt.releaseId, input, () => {});
      delete job.worker;
      if (v.backup.ecs !== "failed") delete v.problem;
      journal.update(job, false);
      return v;
    }
    requireState(v.outcome !== "failed" && journal.held()?.view.jobId === v.jobId, "TASK_CLOSED");
    const draft = journal.draft(v.planId);
    const issuing = action === "release";
    if (!issuing && v.pushState === "notStarted") {
      // No commit was prepared. A crashed pre-push task is closed, never reissued.
      v.outcome = "failed";
      v.pushState = "notApplied";
      v.problem = { code: "INTERRUPTED_BEFORE_PUSH" };
      v.allowedActions = ["status"];
      delete job.worker;
      journal.update(job, false);
      return v;
    }
    const { input, contentDir } = await deliveryInput(env, draft, job.sourceCommit, issuing);
    if (issuing) {
      v.stage = "preparing";
      journal.update(job, true);
      job.commit = await port.prepare(input);
      journal.update(job, true);
      ensure(Date.parse(draft.plan.expiresAt) > Date.now(), "PLAN_EXPIRED");
      requireState(await env.stillAuthorized(job.clientId), "UNAUTHORIZED");
      requireState(journal.site()?.enabled && await port.head() === job.expectedHead, "BASE_MISMATCH");
      await port.push(job.commit, job.expectedHead, () => {
        ensure(Date.parse(draft.plan.expiresAt) > Date.now(), "PLAN_EXPIRED");
        requireState(journal.site()?.enabled, "DELIVERY_DISABLED");
        v.stage = "pushing";
        v.pushState = "unknown";
        journal.update(job, true);
      });
    }
    requireState(job.commit && await port.head() === job.commit, "DELIVERY_PUSH_UNKNOWN");
    v.pushState = "confirmed";
    v.outcome = "running";
    delete v.problem;
    // Recheck deployment on each attempt without moving the recorded stage
    // backwards if a previous check already reached visitor verification.
    if (v.stage !== "deploying" && v.stage !== "verifying") {
      v.stage = "pushed";
      journal.update(job, true);
      v.stage = "deploying";
    }
    journal.update(job, true);
    const proof = await port.verify(job.commit, input, () => {
      v.stage = "verifying";
      journal.update(job, true);
    });
    await promote(env, job, input, contentDir, proof);
  } catch (error) {
    delete job.worker;
    v.problem = { code: safeCode(error) };
    if (v.receipt) {
      journal.update(job, false);
      throw error;
    }
    const held = v.pushState === "unknown" || v.pushState === "confirmed";
    if (!held) v.pushState = "notApplied";
    v.outcome = held ? "needsAttention" : "failed";
    v.allowedActions = held ? ["status", "verify"] : ["status"];
    journal.update(job, held);
    return v;
  }
  if (v.backup.ecs === "pending") return backupRelease(env, job.commit!, "backup-" + randomUUID(), "automatic");
  return v;
}
