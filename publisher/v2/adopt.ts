import path from "node:path";
import { randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import { inventory, storage } from "../files";
import { digest, ensure } from "../protocol";
import { loadBundle } from "../snapshot";
import { builderDigest } from "../workspace";
import quartz from "../quartz-version.json" with { type: "json" };
import { type Runtime, attachWorkspace, recoveredJob, verifiedReceipt } from "./jobs";
import { packagePath } from "./plans";
import { privateDirectory } from "./private-store";
import { createRecoveryPackage, prepareRecoveryPackage, verifyRecoveryPackage } from "./recovery";
import { publisherVersion } from "./wire";
import { readInstalledBuildIdentity } from "./install-identity";
import type { Confirmation, DeliveryInput } from "./ports";
import { requireState } from "./journal";

export type ImportSource =
  | { snapshot: string; sha256: string; publicDir: string; artifactDigest: string }
  | { archive: string; recoveryDigest: string };

export async function importedTarget(source: ImportSource) {
  const bundle = "archive" in source
    ? await loadBundle(path.join(await storage(source.archive), "content"))
    : await loadBundle(await storage(source.snapshot), source.sha256);
  return { siteId: bundle.snapshot.siteId, target: bundle.snapshot.target };
}

// Reconciliation is explicitly read-only on the network. Existing deployment
// evidence is required even when the operator imports a previously verified bundle.
export async function adopt(env: Runtime, source: ImportSource) {
  const { site, journal, directory } = env;
  requireState(!journal.site(), "SITE_EXISTS");
  const archive = "archive" in source ? await verifyRecoveryPackage(source.archive, source.recoveryDigest) : null;
  const contentDir = "archive" in source ? path.join(source.archive, "content") : source.snapshot;
  const publicDir = "archive" in source ? path.join(source.archive, "artifact", "public") : source.publicDir;
  const { snapshot } = await loadBundle(await storage(contentDir), "snapshot" in source ? source.sha256 : undefined);
  const commit = snapshot.baseRelease;
  const target = site.target;
  ensure(snapshot.siteId === site.siteId && /^[a-f0-9]{40}$/u.test(commit) &&
    digest(snapshot.target) === digest(target), "BASE_MISMATCH");
  const snapshotDigest = digest(snapshot);
  const files = await inventory(await storage(publicDir));
  ensure(files.artifactDigest === ("artifactDigest" in source ? source.artifactDigest : archive?.artifact.artifactDigest),
    "BASE_MISMATCH");
  const input: DeliveryInput = { ...files, publicDir, expectedHead: commit, previous: snapshot,
    absentRoutes: archive?.evidence.online.filter(probe => probe.status !== 200).map(probe => probe.route),
    candidate: snapshot, target, sourceCommit: site.sourceCommit, intent: "site" };
  const remote = await env.delivery();
  ensure(await remote.head() === commit, "BASE_MISMATCH");
  const evidence = await remote.verify(commit, input, () => {});
  await privateDirectory(path.join(directory, "workspaces"));
  await privateDirectory(path.join(directory, "releases"));
  const output = packagePath(directory, commit);
  if (!await lstat(output).catch(() => null)) {
    if ("archive" in source) {
      await prepareRecoveryPackage(source.archive, output, source.recoveryDigest);
    } else {
      // An imported artifact proves its bytes, not that our current program
      // produced them. A real site needs a separate site-only preview and
      // approval before a content batch can use this installation.
      const installed = await readInstalledBuildIdentity();
      const builder = site.mode === "rehearsal" ? await builderDigest() :
        digest({ adopted: commit, artifactDigest: files.artifactDigest, sourceCommit: site.sourceCommit });
      const confirmation: Confirmation = {
        siteId: site.siteId, baseRelease: commit, requestId: "adopt-" + commit, planId: "p-" + randomUUID(),
        artifactDigest: files.artifactDigest, target, confirmedAt: new Date().toISOString(),
        inputDigest: digest({ operation: "adopt", commit, snapshotDigest, artifactDigest: files.artifactDigest, target }),
        confirmedReviewIds: [], confirmedWithdrawals: [],
      };
      const receipt = verifiedReceipt(confirmation, "j-" + randomUUID(), commit, 1, snapshotDigest, [], false);
      await createRecoveryPackage({
        ...input, ...evidence, receipt, contentDir, output,
        build: { sourceCommit: site.sourceCommit, nodeVersion: process.versions.node,
          publisherVersion: installed?.publisherVersion ?? publisherVersion,
          quartzVersion: quartz.version, builderDigest: builder, candidateDigest: snapshotDigest,
          artifactDigest: files.artifactDigest, inputDigest: receipt.inputDigest },
      });
    }
  }
  const result = await verifyRecoveryPackage(output, archive?.recoveryDigest);
  ensure(result.receipt.snapshotDigest === snapshotDigest && result.artifact.artifactDigest === files.artifactDigest &&
    result.receipt.releaseId === commit && digest(result.receipt.target) === digest(target), "BASE_MISMATCH");
  const base = { releaseId: commit, snapshotDigest, artifactDigest: files.artifactDigest,
    builderDigest: result.build.builderDigest, recoveryDigest: result.recoveryDigest };
  await attachWorkspace(env, base);
  ensure(await remote.head() === commit, "BASE_MISMATCH");
  journal.adopt(base, recoveredJob(result.receipt, base, result.build.sourceCommit), site);
  return { ...base, siteId: site.siteId, target, onlineVerified: true, deliveryEnabled: site.enabled,
    builderReviewRequired: base.builderDigest !== await builderDigest() };
}
