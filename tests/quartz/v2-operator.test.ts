import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstat, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { Snapshot } from "../../publisher/protocol";
import type { DeviceAuth, DevicePairing } from "../../publisher/v2/device";
import type { FrozenPlan, JobView } from "../../publisher/v2/ports";
import type { Request } from "../../publisher/v2/wire";
import { createRehearsalFixture } from "../support/v2-rehearsal";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const selection = fileURLToPath(new URL("../../contracts/publishing/protocol/v2/examples/selection/", import.meta.url));

type RpcResponse<T> = {
  protocolVersion: 2;
  operation: string;
} & (({ ok: true; rehearsal: true } & T) | { ok: false; code: string; routes: string[] });

test("v2 CLI 用配对管道在本机合成 gh-pages 交付，跨进程重载同一已核验回执", { timeout: 120_000 }, async (t) => {
  const f = await createRehearsalFixture();
  const canonicalHome = await realpath(f.home);
  const executable = process.env.BLOGSITE_TEST_ENTRY ?? process.execPath;
  const prefix = process.env.BLOGSITE_TEST_ENTRY ? [] : ["--import", "tsx", path.join(repo, "publisher/cli.ts")];
  const cwd = process.env.BLOGSITE_TEST_ENTRY ? f.home : repo;
  let previewPlanId: string | undefined;
  t.after(async () => {
    try {
      if (previewPlanId) {
        command(["v2", "preview", "close", "--plan", previewPlanId, "--home", f.home]);
      }
    } finally {
      await f.cleanup();
    }
  });

  function command(args: string[], input?: Buffer) {
    const result = spawnSync(executable, [...prefix, ...args], {
      cwd, input, encoding: "utf8", timeout: 45_000, maxBuffer: 4 * 1024 * 1024,
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.match(result.stdout, /^[^\r\n]+\n$/u);
    assert.equal(result.stdout.includes(f.home), false, "响应不得携带本机目录");
    assert.equal(result.stdout.includes(canonicalHome), false, "响应不得携带本机真实目录");
    return result;
  }

  function rpc<T>(request: Request, files: Buffer[] = []): RpcResponse<T> {
    const input = Buffer.concat([Buffer.from(JSON.stringify(request) + "\n"), ...files]);
    const { stdout } = command(["rpc", "--home", f.home], input);
    if ("auth" in request && request.auth) assert.equal(stdout.includes(request.auth.token), false, "响应不得回显令牌");
    const response = JSON.parse(stdout) as RpcResponse<T>;
    assert.equal(response.protocolVersion, 2);
    assert.equal(response.operation, request.operation);
    return response;
  }

  function accepted<T>(response: RpcResponse<T>) {
    if (!response.ok) assert.fail(response.code);
    const { protocolVersion: _protocol, operation: _operation, ok: _ok, rehearsal, ...result } = response;
    assert.equal(rehearsal, true);
    return result as T;
  }

  const unused = path.join(f.home, "unused");
  for (const options of [["--mode", "unsupported"], ["--mode=unsupported", "--mode", "rehearsal"],
    ["--home", f.home]]) {
    const invalid = command(["v2", "describe", ...options, "--home", unused]);
    assert.equal(invalid.status, 1);
    assert.equal(JSON.parse(invalid.stdout).code, "INVALID_REQUEST");
    await assert.rejects(lstat(unused), { code: "ENOENT" });
  }
  const initial = JSON.parse(await readFile(path.join(f.snapshot, "snapshot.json"), "utf8")) as Snapshot;
  const tip = () => readFile(path.join(f.remote, "refs", "heads", "gh-pages"), "utf8").then((raw) => raw.trim());
  const siteId = initial.siteId;
  assert.equal(await tip(), initial.baseRelease);
  const init = command([
    "v2", "init", "--home", f.home, "--mode", "rehearsal", "--remote", f.remote,
    "--snapshot", f.snapshot, "--sha256", f.sha256, "--public", f.publicDir,
    "--artifact-digest", f.artifactDigest, "--source", f.sourceCommit,
  ]);
  assert.equal(init.status, 0);
  const anon = accepted(rpc<{ capabilities: string[]; sites?: unknown[] }>({ protocolVersion: 2, operation: "describe" }));
  assert.ok(anon.capabilities.includes("release"));
  assert.ok(anon.capabilities.includes("retryBackup"));
  assert.equal(JSON.stringify(anon).includes(initial.target.baseUrl), false);

  const unknown: DeviceAuth = { clientId: "client-" + "0".repeat(32), token: "x".repeat(43) };
  const unauthorized = rpc({ protocolVersion: 2, operation: "baseline", siteId, auth: unknown });
  assert.equal(unauthorized.ok, false);
  assert.equal(unauthorized.code, "UNAUTHORIZED");
  assert.equal(await tip(), initial.baseRelease);

  // A pre-existing backup target becomes unreachable, and the tool is absent.
  // A local-only publication and offline rebuild must not depend on either.
  const destination = path.join(f.home, "offline-repository");
  const config = path.join(f.home, "backup-config.json");
  const targetArgs = ["--repository", initial.target.repository, "--base-url", initial.target.baseUrl];
  const backup = (op: string, ...args: string[]) =>
    JSON.parse(command(["v2", "backup", op, "--home", f.home, ...args]).stdout);
  assert.equal(backup("policy").policy, "local-only");
  await mkdir(destination);
  await writeFile(config, JSON.stringify({ location: { kind: "local", path: destination },
    executable: path.join(f.home, "restic-not-installed") }), { mode: 0o600 });
  assert.equal(backup("configure", "--config", config).state, "configured");
  assert.equal(backup("policy").policy, "automatic");
  assert.equal(backup("disable", "--repository", "example/another", "--base-url", initial.target.baseUrl).code,
    "TARGET_MISMATCH");
  await rm(destination, { recursive: true });
  assert.equal(backup("disable", ...targetArgs).policy, "local-only");
  assert.equal(backup("policy").deliveryEnabled, true);
  assert.equal(backup("disable", ...targetArgs).configured, true);

  const invite = command(["v2", "pair", "invite", "--home", f.home]);
  assert.equal(invite.status, 0);
  const { code } = JSON.parse(invite.stdout) as { code: string };
  const pair = { protocolVersion: 2, operation: "pair", code } as const;
  const device = accepted(rpc<DevicePairing>(pair));
  assert.deepEqual(Object.keys(device).sort(), ["clientId", "siteId", "target", "token"]);
  assert.equal(device.siteId, siteId);
  assert.deepEqual(device.target, initial.target);
  const used = rpc(pair);
  assert.equal(used.ok, false);
  assert.equal(used.code, "UNAUTHORIZED");

  const auth = { clientId: device.clientId, token: device.token };
  const scope = { protocolVersion: 2, siteId, auth } as const;
  const base = accepted(rpc<{ baseRelease: string; state: string }>({ ...scope, operation: "baseline" }));
  assert.equal(base.baseRelease, initial.baseRelease);
  assert.equal(base.state, "verified");
  const outside = rpc({ ...scope, siteId: "another-site", operation: "baseline" });
  assert.equal(outside.ok, false);
  assert.equal(outside.code, "UNAUTHORIZED");

  const content = JSON.parse(await readFile(path.join(selection, "request.json"), "utf8"));
  const files = await Promise.all((content.files as { ref: string }[]).map(({ ref }) => readFile(path.join(selection, ref))));
  const badBytes = rpc({ ...content, ...scope, baseRelease: initial.baseRelease }, [Buffer.from(files[0]).reverse()]);
  assert.equal(badBytes.ok, false);
  assert.equal(badBytes.code, "ASSET_MISMATCH");
  const plan = accepted(rpc<FrozenPlan>({
    ...content, ...scope, baseRelease: base.baseRelease,
  }, files));
  assert.equal(plan.baseRelease, initial.baseRelease);
  assert.equal(plan.effects.updated.length, 1);
  assert.equal(await tip(), initial.baseRelease);

  const exact = { ...scope, planId: plan.planId, inputDigest: plan.inputDigest };
  previewPlanId = plan.planId;
  const preview = accepted(rpc<{ previewUrl: string; artifactDigest: string }>({ ...exact, operation: "preview" }));
  const address = new URL(preview.previewUrl);
  assert.equal(address.protocol, "http:");
  assert.equal(address.hostname, "127.0.0.1");
  assert.match(preview.artifactDigest, /^[a-f0-9]{64}$/u);
  assert.equal(await tip(), initial.baseRelease);
  const page = await fetch(new URL("n/a/", address), { signal: AbortSignal.timeout(3000) });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /折好灯面后/u);

  const decision = {
    ...exact, operation: "release", target: device.target, baseRelease: plan.baseRelease,
    requestId: "fixture-release", artifactDigest: preview.artifactDigest, confirmedAt: new Date().toISOString(),
    confirmedReviewIds: plan.reviewRequired.map(({ id }) => id), confirmedWithdrawals: content.withdrawals,
  } as const;
  const wrong = rpc({ ...decision, requestId: "wrong", artifactDigest: "0".repeat(64) });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.code, "PREVIEW_REQUIRED");
  assert.deepEqual((wrong as {rejection?: unknown}).rejection, { requestId: "wrong", planId: decision.planId,
    inputDigest: decision.inputDigest, artifactDigest: "0".repeat(64), accepted: false });
  const conflictAfterRefusal = rpc({ ...decision, requestId: "wrong" });
  assert.equal(conflictAfterRefusal.ok, false);
  assert.equal(conflictAfterRefusal.code, "REQUEST_CONFLICT");
  assert.ok(!Object.hasOwn(conflictAfterRefusal, "rejection"));
  const approval = path.join(f.home, "operator-approval.json");
  const { auth: _auth, ...withoutAuth } = decision;
  for (const [contents, expected] of [
    [decision, "INVALID_REQUEST"], [{ ...withoutAuth, protocolVersion: 1 }, "INCOMPATIBLE_VERSION"],
    [{ ...withoutAuth, operation: "preview" }, "INVALID_REQUEST"],
  ] as const) {
    await writeFile(approval, JSON.stringify(contents));
    const denied = command(["v2", "release", "--home", f.home, "--confirmation", approval,
      "--confirm", decision.artifactDigest, "--input-digest", decision.inputDigest]);
    assert.equal(denied.status, 1);
    assert.equal(JSON.parse(denied.stdout).code, expected);
    assert.equal(denied.stdout.includes(device.token), false);
  }
  assert.equal(await tip(), initial.baseRelease);

  const submitted = accepted(rpc<JobView>(decision));
  assert.equal(submitted.requestId, decision.requestId);
  const status = { ...scope, operation: "status", requestId: decision.requestId } as const;
  let job = accepted(rpc<JobView>(status));
  for (let attempt = 0; job.outcome === "running" && attempt < 40; attempt++) {
    await delay(250);
    job = accepted(rpc<JobView>(status));
  }
  assert.equal(job.jobId, submitted.jobId);
  assert.equal(job.outcome, "completed", job.problem?.code ?? "仿真任务未完成");
  assert.equal(job.stage, "verified");
  assert.equal(job.pushState, "confirmed");
  assert.equal(job.onlineVerified, true);
  const receipt = job.receipt;
  assert.ok(receipt);
  assert.deepEqual(receipt.backup, { local: "saved", ecs: "notConfigured" });
  assert.deepEqual(job.allowedActions, ["status", "verify"]);
  assert.equal(backup("status", "--release", receipt.releaseId).transfer, null);
  await assert.rejects(lstat(path.join(f.home, "backup-state")), { code: "ENOENT" });
  assert.equal(receipt.baseRelease, initial.baseRelease);
  assert.equal(receipt.artifactDigest, preview.artifactDigest);
  assert.equal(receipt.inputDigest, plan.inputDigest);
  assert.equal(receipt.releaseId, receipt.commit);
  assert.notEqual(receipt.releaseId, initial.baseRelease);
  assert.equal(await tip(), receipt.releaseId);
  // Rehearse the newly published content, with neither a local account nor a checkout baseline.
  const archive = path.join(f.home, "releases", receipt.releaseId);
  const fresh = path.join(f.home, "other-account");
  const { recoveryDigest } = JSON.parse(await readFile(path.join(archive, "recovery.json"), "utf8"));
  const drill = command(["v2", "restore", "rehearse", "--from", archive, "--release", receipt.releaseId,
    "--digest", recoveryDigest, "--home", fresh]);
  assert.equal(drill.status, 0, drill.stdout);
  const report = JSON.parse(drill.stdout);
  assert.equal(report.artifactDigest, receipt.artifactDigest);
  assert.equal(report.snapshotDigest, receipt.snapshotDigest);
  assert.equal(report.releaseId, receipt.releaseId);
  assert.equal(report.onlineVerified, false);
  assert.equal(report.externalEffects, false);
  assert.equal(report.pages, initial.pages.length);
  assert.ok(report.staticFiles > report.pages);
  assert.ok(report.rebuilt);
  await assert.rejects(lstat(fresh), { code: "ENOENT" });
  assert.equal(await tip(), receipt.releaseId);
  const ancestry = spawnSync("/usr/bin/git", ["--git-dir", f.remote, "rev-parse", receipt.releaseId + "^"], {
    cwd: f.home, encoding: "utf8", env: { GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_GLOBAL: "/dev/null" },
  });
  assert.equal(ancestry.status, 0);
  assert.equal(ancestry.stdout.trim(), initial.baseRelease);
  const byJob = accepted(rpc<JobView>({ ...scope, operation: "status", jobId: job.jobId }));
  assert.deepEqual(byJob.receipt, receipt);
  const replay = accepted(rpc<JobView>(decision));
  assert.equal(replay.jobId, submitted.jobId);
  assert.deepEqual(replay.receipt, receipt);
  const verified = accepted(rpc<JobView>({ ...scope, operation: "verify", releaseId: receipt.releaseId }));
  assert.equal(verified.jobId, submitted.jobId);
  assert.ok(verified.receipt);
  const { revision: originalRevision, ...originalFacts } = receipt;
  const { revision: verifiedRevision, ...verifiedFacts } = verified.receipt;
  assert.ok(verifiedRevision >= originalRevision);
  assert.deepEqual(verifiedFacts, originalFacts);
  const conflict = rpc({ ...decision, confirmedAt: new Date(Date.parse(decision.confirmedAt) + 1).toISOString() });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, "REQUEST_CONFLICT");
  const retry = rpc({ ...scope, operation: "retryBackup", releaseId: receipt.releaseId, requestId: "fixture-backup" });
  assert.equal(retry.ok, false);
  assert.equal(retry.code, "BACKUP_DISABLED");
  assert.equal(backup("retry", "--release", receipt.releaseId, "--request-id", "backup-test").code, "BACKUP_DISABLED");
  assert.equal(backup("enable", ...targetArgs).policy, "automatic");
  assert.equal(backup("policy").deliveryEnabled, true);
  assert.equal(backup("retry", "--release", receipt.releaseId, "--request-id", "bad.id").code, "BACKUP_CONFLICT");
  const resumed = accepted(rpc<JobView>(status));
  assert.deepEqual(resumed.receipt, verified.receipt);
  assert.deepEqual(resumed.allowedActions, ["status", "verify"]);
  const late = rpc({ ...scope, operation: "retryBackup", releaseId: receipt.releaseId, requestId: "late" });
  assert.equal(late.ok, false);
  assert.equal(late.code, "BACKUP_NOT_ALLOWED");
  await assert.rejects(lstat(path.join(f.home, "backup-state")), { code: "ENOENT" });
  assert.equal(backup("disable", ...targetArgs).policy, "local-only");
  assert.equal(await tip(), receipt.releaseId);
  const updated = accepted(rpc<{ baseRelease: string; state: string }>({ ...scope, operation: "baseline" }));
  assert.equal(updated.baseRelease, receipt.releaseId);
  assert.equal(updated.state, "verified");

  // A new pairing may reconcile an existing site receipt. It does not inherit
  // the original device's permission to submit its frozen plan.
  const revoke = command(["v2", "pair", "revoke", "--client-id", auth.clientId, "--home", f.home]);
  assert.equal(JSON.parse(revoke.stdout).revoked, true);
  const expired = rpc(status);
  assert.ok(!expired.ok && expired.code === "UNAUTHORIZED");
  const replacement = command(["v2", "pair", "invite", "--home", f.home]);
  const rebound = accepted(rpc<DevicePairing>({ ...pair, code: JSON.parse(replacement.stdout).code }));
  const newAuth = { clientId: rebound.clientId, token: rebound.token };
  const recovered = accepted(rpc<JobView>({ ...status, auth: newAuth }));
  assert.equal(recovered.receipt?.releaseId, receipt.releaseId);
  assert.equal(recovered.jobId, submitted.jobId);
  const refused = rpc({ ...decision, auth: newAuth });
  assert.ok(!refused.ok && refused.code === "REQUEST_CONFLICT");
  assert.equal(await tip(), receipt.releaseId);
});
