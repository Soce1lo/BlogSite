import path from "node:path";
import { lstat } from "node:fs/promises";
import { baseline, builderDigest, plan } from "../workspace";
import { buildPreview } from "../preview";
import { file, inventory, json, stage, writeJson } from "../files";
import { digest, ensure, type Snapshot } from "../protocol";
import { loadBundle, saveBundle } from "../snapshot";
import pin from "../quartz-version.json" with { type: "json" };
import { publisherVersion } from "./wire";
import { readInstalledBuildIdentity } from "./install-identity";
import { type Base, type Draft, type Journal, requireState, type Site } from "./journal";
import type { Delivery, DeliveryInput, FrozenPlan } from "./ports";
import { withHandoff, type Frame } from "./wire";

export function statePath(directory: string, release: string) {
  ensure(/^[0-9a-f]{40}$/u.test(release), "BASE_MISSING");
  return path.join(directory, "workspaces", release);
}

export function packagePath(directory: string, release: string) {
  ensure(/^[0-9a-f]{40}$/u.test(release), "BASE_MISSING");
  return path.join(directory, "releases", release);
}

function planWorkspace(directory: string, base: string, head: string) {
  ensure(/^[0-9a-f]{40}$/u.test(head), "BASE_MISSING");
  const standard = statePath(directory, base);
  return base === head ? standard : path.join(standard, "parent-" + head);
}

// For a confirmed push B whose verification failed, use B's actual public
// projection to compute corrections. The trusted pointer stays at A until C
// passes. Rebuilding a theme must not silently delete new pages or undo edits.
async function correctiveWorkspace(env: Environment, current: Base, head: string) {
  const prior = env.journal.held();
  requireState(prior?.commit === head && prior.view.pushState === "confirmed" &&
    prior.view.outcome === "needsAttention", "BASE_MISMATCH");
  const previous = env.journal.draft(prior.view.planId).plan;
  const root = planWorkspace(env.directory, previous.baseRelease, previous.expectedHead);
  const bundle = await loadBundle(path.join(root, previous.planId, "content"));
  const snapshotDigest = digest(bundle.snapshot);
  ensure(previous.candidateDigest === snapshotDigest && bundle.snapshot.baseRelease === current.releaseId,
    "BASE_MISMATCH");
  const dir = planWorkspace(env.directory, current.releaseId, head);
  if (!await lstat(dir).catch(() => null)) {
    await stage(path.dirname(dir), path.basename(dir), async tmp => {
      await saveBundle(path.join(tmp, "baseline", "content"), bundle);
      await writeJson(path.join(tmp, "baseline"), "reference.json", { origin: "import", snapshotDigest });
    });
  }
  return snapshotDigest;
}

export interface Environment {
  directory: string;
  journal: Journal;
  site: Site;
  delivery: () => Promise<Delivery>;
}

async function checkedBase(env: Environment, base: Base, page?: string) {
  const { origin: _origin, ...data } = await baseline(statePath(env.directory, base.releaseId), page);
  ensure(data.siteId === env.site.siteId && digest(data.target) === digest(env.site.target) &&
    data.baseRelease === base.releaseId && data.snapshotDigest === base.snapshotDigest, "BASE_MISMATCH");
  return data;
}

export async function getBaseline(env: Environment, page?: string, requested?: string) {
  const base = env.journal.base();
  ensure(!requested || requested === base.releaseId, "BASE_MISMATCH");
  const data = await checkedBase(env, base, page);
  const remote = await env.delivery().then(port => port.head()).catch(() => undefined);
  const state = !remote ? "cached" : remote === base.releaseId ? "verified" : "diverged";
  return { ...data, protocolVersion: 2, empty: data.state === "empty", state, onlineVerified: state === "verified" };
}

export async function makePlan(env: Environment, clientId: string, frame?: Frame, recovery = false) {
  const current = env.journal.base();
  const { request, files } = frame ?? {};
  const base = await checkedBase(env, current);
  const head = await env.delivery().then(port => port.head()).catch(() => undefined);
  const workspace = planWorkspace(env.directory, current.releaseId, head ?? current.releaseId);
  let parentDigest: string | undefined;
  if (recovery) {
    requireState(head, "BASE_MISMATCH");
    if (head !== current.releaseId) parentDigest = await correctiveWorkspace(env, current, head);
  } else {
    ensure(!head || head === current.releaseId, "BASE_MISMATCH");
  }
  if (request) {
    ensure(request.operation === "plan" && request.siteId === base.siteId &&
      request.baseRelease === base.baseRelease && !!files, "BASE_MISMATCH");
  }
  const raw = request?.operation === "plan" && files
    ? await withHandoff(env.directory, request, files, dir => plan(workspace, dir))
    : await plan(workspace);
  ensure(raw.baseDigest === (parentDigest ?? current.snapshotDigest), "BASE_MISMATCH");
  if (request) {
    const parent = parentDigest && head ? env.journal.find({ releaseId: head }) : undefined;
    const approvedBuilder = parent ? env.journal.draft(parent.view.planId).plan.builderDigest : current.builderDigest;
    requireState(approvedBuilder === raw.builderDigest, "SITE_UPDATE_REQUIRED");
    requireState(raw.effects.details.length || (request.operation === "plan" && request.directoryMoves?.length),
      "NO_PUBLIC_CHANGE");
    if (recovery) {
      const before = await loadBundle(path.join(workspace, "baseline", "content"));
      const after = await loadBundle(path.join(workspace, raw.planId, "content"));
      ensureRecoveryBoundary(before.snapshot, after.snapshot);
    }
  }
  const { inputDigest: rawInput, reviewRequired, ...identity } = raw;
  const fields = {
    ...identity,
    baseDigest: current.snapshotDigest,
    ...(parentDigest ? { parentDigest } : {}),
    intent: recovery ? "recovery" as const : request ? "content" as const : "site" as const,
    expectedHead: head ?? base.baseRelease,
    protocolVersion: 2,
    reviewRequired: reviewRequired.map((item, index) => ({
      ...item, id: "r-" + digest([raw.planId, index, item]),
    })),
  };
  const result: FrozenPlan = { ...fields, inputDigest: digest(fields) };
  const installed = await readInstalledBuildIdentity();
  if (env.site.mode !== "rehearsal" && installed) requireState(installed.sourceCommit, "SOURCE_UNVERIFIED");
  const builder = { sourceCommit: installed?.sourceCommit ?? env.site.sourceCommit,
    publisherVersion: installed?.publisherVersion ?? publisherVersion, quartzVersion: pin.version,
    nodeVersion: process.versions.node };
  env.journal.add({ clientId, plan: result, rawInput, builder });
  return result;
}

// A maintenance release may only change the CLI. Accept the new builder
// locally after reviewing a site-only preview identical to the live tree.
export async function acceptBuilder(env: Environment, id: string, input: string, artifact: string) {
  const draft = lookup(env, "operator", id, input);
  const { plan: p } = draft;
  const base = env.journal.base();
  requireState(p.intent === "site" && draft.artifactDigest === artifact && artifact === base.artifactDigest &&
    p.candidateDigest === base.snapshotDigest && p.builderDigest === await builderDigest(), "SOURCE_CHANGED");
  const files = await frozenFiles(statePath(env.directory, base.releaseId), p, draft.rawInput);
  ensure(files.artifactDigest === artifact && (await (await env.delivery()).head()) === base.releaseId,
    "BASE_MISMATCH");
  env.journal.approveBuilder(base, p.builderDigest);
  return { baseRelease: base.releaseId, builderDigest: p.builderDigest, externalEffects: false };
}

export function lookup(env: Environment, clientId: string, planId: string, inputDigest: string) {
  const draft = env.journal.draft(planId);
  const p = draft.plan;
  requireState(draft.clientId === clientId && digest(p.target) === digest(env.site.target), "UNAUTHORIZED");
  ensure(p.inputDigest === inputDigest, "SOURCE_CHANGED");
  ensure(p.baseRelease === env.journal.base().releaseId && p.baseDigest === env.journal.base().snapshotDigest,
    "BASE_MISMATCH");
  ensure(Date.parse(p.expiresAt) > Date.now(), "PLAN_EXPIRED");
  return draft;
}

export async function preview(env: Environment, draft: Draft) {
  const { plan: p, rawInput } = draft;
  return env.journal.build(p.planId, async () => {
    const state = planWorkspace(env.directory, p.baseRelease, p.expectedHead);
    // A delivered preview must never be silently rebuilt under its old ID.
    if (env.journal.draft(p.planId).artifactDigest) await frozenFiles(state, draft.plan, draft.rawInput);
    const built = await buildPreview(state, p.planId, rawInput);
    const { checks, artifactDigest } = built.result;
    env.journal.freeze(p.planId, artifactDigest);
    return { built, result: { ...p, checks, artifactDigest } };
  });
}

async function frozenFiles(state: string, p: FrozenPlan, rawInput: string) {
  const dir = path.join(state, p.planId);
  for (const sub of [dir, path.join(dir, "build"), path.join(dir, "content")]) {
    ensure((await lstat(sub).catch(() => null))?.isDirectory(), "SOURCE_CHANGED");
  }
  const metadata = json(await file(dir, "build/manifest.json")) as { inputDigest: string; artifactDigest: string };
  ensure((await file(dir, "build.sha256", 64)).toString() === digest(metadata) &&
    metadata.inputDigest === rawInput, "SOURCE_CHANGED");
  const publicDir = path.join(dir, "build", "public");
  const checked = await inventory(publicDir);
  ensure(checked.artifactDigest === metadata.artifactDigest, "SOURCE_CHANGED");
  return { publicDir, ...checked };
}

// Verification after a power loss reads saved bytes without consulting the
// current build program, plan deadline or permission to issue a new push.
export async function deliveryInput(env: Environment, draft: Draft, sourceCommit: string, issuing: boolean) {
  const { plan: p } = draft;
  const state = planWorkspace(env.directory, p.baseRelease, p.expectedHead);
  const contentDir = path.join(state, p.planId, "content");
  const previous = (await loadBundle(path.join(state, "baseline", "content"))).snapshot;
  const candidate = (await loadBundle(contentDir)).snapshot;
  const files = await frozenFiles(state, p, draft.rawInput);
  ensure(files.artifactDigest === draft.artifactDigest && digest(candidate) === p.candidateDigest &&
    digest(previous) === (p.parentDigest ?? p.baseDigest) && p.siteId === env.site.siteId && digest(p.target) === digest(env.site.target),
    "SOURCE_CHANGED");
  const earlierParents: string[] = [];
  let cursor = p.expectedHead;
  while (cursor !== p.baseRelease) {
    const prior = env.journal.find({ releaseId: cursor });
    requireState(p.intent === "recovery" && prior?.commit === cursor &&
      prior.view.pushState === "confirmed" && prior.view.baseRelease === p.baseRelease &&
      !earlierParents.includes(prior.expectedHead), "BASE_MISMATCH");
    cursor = prior.expectedHead;
    earlierParents.push(cursor);
  }
  if (issuing) {
    lookup(env, draft.clientId, p.planId, p.inputDigest);
    ensure(await builderDigest() === p.builderDigest, "SOURCE_CHANGED");
    const last = env.journal.base();
    if (p.intent === "recovery") ensureRecoveryBoundary(previous, candidate);
    if (p.expectedHead === last.releaseId) {
      requireState(last.artifactDigest !== files.artifactDigest, "NO_ARTIFACT_CHANGE");
    } else {
      const prior = env.journal.find({ releaseId: p.expectedHead });
      requireState(p.intent === "recovery" && prior?.commit === p.expectedHead &&
        prior.view.pushState === "confirmed", "BASE_MISMATCH");
      ensure(digest(previous) === env.journal.draft(prior.view.planId).plan.candidateDigest,
        "SOURCE_CHANGED");
      requireState(prior.view.artifactDigest !== files.artifactDigest, "NO_ARTIFACT_CHANGE");
    }
  }
  const input: DeliveryInput = {
    ...files, expectedHead: p.expectedHead, previous, candidate, sourceCommit, target: p.target, intent: p.intent,
    earlierParents,
  };
  return { input, contentDir };
}

export function ensureRecoveryBoundary(latest: Snapshot, candidate: Snapshot) {
  const allowed = new Map(latest.pages.map(page => [page.originalPermalink, page]));
  for (const page of candidate.pages) {
    const prior = allowed.get(page.originalPermalink);
    requireState(prior && prior.permalink === page.permalink && prior.firstPublished === page.firstPublished &&
      !(prior.visibility === "unlisted" && page.visibility !== "unlisted") &&
      !(!prior.showInDirectory && page.showInDirectory) &&
      prior.aliases.length === page.aliases.length && prior.aliases.every(route => page.aliases.includes(route)) &&
      page.assets.every(asset => prior.assets.some(x => x.publicPath === asset.publicPath && x.sha256 === asset.sha256)),
      "RECOVERY_SCOPE_CHANGED");
  }
  requireState(latest.retiredRoutes.every(r => candidate.retiredRoutes.includes(r)), "RECOVERY_SCOPE_CHANGED");
}
