import { randomUUID } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { tmpdir } from "node:os";
import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { inventory } from "../../publisher/files";
import { createRehearsalFixture } from "../support/v2-rehearsal";
import { adopt, importedTarget } from "../../publisher/v2/adopt";
import { recoveryCommand } from "../../publisher/v2/backup-commands";
import { createRecoveryPackage, verifyRecoveryPackage } from "../../publisher/v2/recovery";
import { openHome, runtime } from "../../publisher/v2/runtime";
import { getBaseline, makePlan, packagePath, preview } from "../../publisher/v2/plans";
import { accept, getJob, runJob } from "../../publisher/v2/jobs";
import { Fault } from "../../publisher/v2/journal";
import type { Confirmation, Delivery } from "../../publisher/v2/ports";
import { parseRequest, type Frame } from "../../publisher/v2/wire";

test("实推送后核验失败，恢复按实际父项保留新稿、逐项撤下，换机后能继续计划", { timeout: 160000 }, async t => {
  const f = await createRehearsalFixture();
  const home = await openHome(f.home, true);
  const other = await mkdtemp(path.join(tmpdir(), "blogsite-test-"));
  const fresh = await openHome(other, true);
  t.after(async () => {
    fresh.journal.close();
    home.journal.close();
    await rm(other, { force: true, recursive: true });
    await f.cleanup();
  });
  const site = { ...await importedTarget(f), mode: "rehearsal" as const, remote: f.remote, enabled: true,
    sourceCommit: f.sourceCommit };
  const env = runtime(home, site);
  const base = await adopt(env, f);
  const port = await env.delivery();
  const dir = path.resolve("contracts/publishing/protocol/v2/examples/selection");
  const doc = JSON.parse(await readFile(path.join(dir, "request.json"), "utf8"));
  const auth = { clientId: "operator", token: "synthetic-test-auth" };
  const { previousPermalink: _, ...change } = doc.changes[0];
  const file = await readFile(path.join(dir, "pages/a.md"));
  const route = "/n/new-page/";
  const info = { ...doc, baseRelease: base.releaseId, auth };
  const added = {
    request: parseRequest({ ...info, changes: [{ ...change, operation: "create", permalink: route }] }),
    files: new Map([["pages/a.md", file]]),
  };
  async function decide(frame?: Frame, recovery = false) {
    const p = await makePlan(env, "operator", frame, recovery);
    const { result } = await preview(env, env.journal.draft(p.planId));
    const approval: Confirmation = {
      siteId: site.siteId, target: site.target, planId: p.planId, baseRelease: base.releaseId,
      inputDigest: p.inputDigest, artifactDigest: result.artifactDigest, requestId: "req-" + randomUUID(),
      confirmedAt: new Date().toISOString(), confirmedWithdrawals: p.effects.withdrawn,
      confirmedReviewIds: p.reviewRequired.map(item => item.id),
    };
    return { p, approval };
  }
  await assert.rejects(makePlan(env, "operator", added, true), { code: "RECOVERY_SCOPE_CHANGED" });
  const b = await decide(added);
  const priorNow = Date.now;
  let delay = 0;
  t.mock.method(Date, "now", () => priorNow() + delay);
  const slow = { ...env, delivery: async () => ({ ...port, head: async () => {
    delay = 301000;
    return base.releaseId;
  } }) };
  const expired = { ...b.approval, requestId: "delayed-confirmation" };
  await assert.rejects(accept(slow, "operator", expired), { code: "CONFIRMATION_EXPIRED" });
  delay = 0;
  t.mock.restoreAll();
  assert.equal(env.journal.find(expired), undefined);
  await assert.rejects(accept(env, "operator", expired), { code: "CONFIRMATION_EXPIRED" });
  const { job } = await accept(env, "operator", b.approval);
  await assert.rejects(runJob(env, job.view.requestId, "verify"), { code: "TARGET_BUSY" });
  const failing: Delivery = { ...port, verify: async () => { throw new Fault("ONLINE_CONTENT_MISMATCH"); } };
  const stuck = await runJob({ ...env, delivery: async () => failing }, b.approval.requestId, "release");
  assert.equal(stuck.pushState, "confirmed");
  assert.equal(stuck.outcome, "needsAttention");
  assert.equal((await getBaseline(env)).state, "diverged");
  const liveB = await port.head();
  assert.notEqual(liveB, base.releaseId);
  assert.equal(env.journal.base().releaseId, base.releaseId);
  await assert.rejects(makePlan(env, "operator", added), { code: "BASE_MISMATCH" });
  const unchanged = await decide(undefined, true);
  assert.equal(unchanged.p.expectedHead, liveB);
  assert.deepEqual(unchanged.p.effects.withdrawn, []);
  assert.equal(unchanged.approval.artifactDigest, b.approval.artifactDigest);
  await assert.rejects(accept(env, "operator", unchanged.approval), { code: "NO_ARTIFACT_CHANGE" });

  const withdrawal = { request: parseRequest({ ...info, changes: [], files: [], withdrawals: [route] }), files: new Map() };
  const c = await decide(withdrawal, true);
  assert.deepEqual(c.approval.confirmedWithdrawals, [route]);
  await assert.rejects(accept(env, "operator", { ...c.approval, requestId: "bad-withdrawal", confirmedWithdrawals: [] }),
    { code: "REVIEW_REQUIRED" });
  await accept(env, "operator", c.approval);
  const failed = await runJob({ ...env, delivery: async () => ({
    ...port, push: async () => { throw new Fault("PAGES_CONFIG_MISMATCH"); },
  }) }, c.approval.requestId, "release");
  assert.equal(failed.pushState, "notApplied");
  assert.equal(env.journal.held()?.commit, liveB);
  assert.equal(await port.head(), liveB);

  const d = await decide(withdrawal, true);
  await accept(env, "operator", d.approval);
  const unknown = await runJob({ ...env, delivery: async () => ({
    ...port, push: async (commit, parent, before) => {
      await port.push(commit, parent, before);
      throw new Fault("DELIVERY_PUSH_UNKNOWN");
    },
  }) }, d.approval.requestId, "release");
  assert.equal(unknown.pushState, "unknown");
  const remote = await port.head();
  assert.notEqual(remote, liveB);
  assert.equal(env.journal.base().releaseId, base.releaseId);
  const retry = (verify: Delivery["verify"]) =>
    runJob({ ...env, delivery: async () => ({ ...port, verify }) }, d.approval.requestId, "verify");
  const first = await retry(async (_commit, _input, mark) => {
    mark();
    throw new Fault("ONLINE_CONTENT_MISMATCH");
  });
  assert.equal(first.stage, "verifying");
  const second = await retry(async () => { throw new Fault("PAGES_DEPLOYMENT_TIMEOUT"); });
  assert.equal(second.stage, first.stage);
  assert.equal(second.pushState, "confirmed");
  assert.equal(second.outcome, "needsAttention");
  assert.equal(second.problem?.code, "PAGES_DEPLOYMENT_TIMEOUT");
  assert.ok(second.revision > first.revision && second.allowedActions.includes("verify"));
  assert.equal(await port.head(), remote);
  const verified = await runJob({ ...env, delivery: async () => ({
    ...port, verify: async (commit, input, mark) => {
      assert.deepEqual(input.earlierParents, [base.releaseId]);
      return port.verify(commit, input, mark);
    },
  }) }, d.approval.requestId, "verify");
  assert.equal(verified.stage, "verified", JSON.stringify(verified.problem));
  assert.ok(verified.revision > second.revision);
  assert.equal(verified.receipt!.releaseId, remote);
  assert.equal(verified.receipt!.pages[0].previousPermalink, route);
  assert.equal(verified.receipt!.artifactDigest, f.artifactDigest);
  assert.equal(await port.head(), remote);
  assert.equal(getJob(env, b.approval).superseded, true);
  const next = await getBaseline(env);
  assert.ok(next.retiredRoutes.includes(route));
  assert.equal(next.pages.length, 3);
  const restored = runtime(fresh, site);
  const source = { archive: packagePath(f.home, remote), recoveryDigest: env.journal.base().recoveryDigest! };
  await adopt(restored, source);
  assert.deepEqual((await getBaseline(restored)).retiredRoutes, next.retiredRoutes);
  const plan = await makePlan(restored, "operator", {
    request: parseRequest({ ...doc, baseRelease: remote, auth }), files: added.files,
  });
  assert.deepEqual(plan.effects.updated, ["/n/a/"]);
  assert.equal(await port.head(), remote);
});

test("旧构建产物可以完整恢复，但程序升级重建有差异时不通过演练", { timeout: 90000 }, async t => {
  const f = await createRehearsalFixture();
  const home = await openHome(f.home, true);
  t.after(async () => {
    home.journal.close();
    await f.cleanup();
  });
  const env = runtime(home, { ...await importedTarget(f), mode: "rehearsal", remote: f.remote,
    enabled: true, sourceCommit: f.sourceCommit });
  const base = await adopt(env, f);
  const original = await verifyRecoveryPackage(packagePath(f.home, base.releaseId), base.recoveryDigest);

  // Represent an earlier theme using the same pages and addresses.
  await appendFile(path.join(f.publicDir, "index.html"), "<!-- previous theme -->");
  const { hashes, artifactDigest } = await inventory(f.publicDir);
  const from = path.join(f.home, "previous-theme");
  const prior = await createRecoveryPackage({
    contentDir: f.snapshot, publicDir: f.publicDir, output: from, artifactDigest, hashes,
    receipt: { ...original.receipt, artifactDigest }, build: { ...original.build, artifactDigest },
    ...original.evidence,
    online: original.evidence.online.map(probe => probe.route === "/" ? { ...probe, sha256: hashes["index.html"] } : probe),
  });
  const digest = prior.recoveryDigest;
  await recoveryCommand("verify", { from, digest });
  await assert.rejects(recoveryCommand("rehearse", { from, digest, release: base.releaseId }), { code: "SOURCE_CHANGED" });
  assert.equal(home.journal.base().artifactDigest, base.artifactDigest);
  assert.equal((await verifyRecoveryPackage(from, digest)).artifact.artifactDigest, artifactDigest);
});
