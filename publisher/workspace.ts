import { lstat, readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { build } from "esbuild";
import { file, json, limit, missingAs, stage, storage, writeJson } from "./files";
import { legacyBundle } from "./legacy";
import { merge } from "./plan";
import { digest, ensure, protocolVersion, root, sha256, type Bundle } from "./protocol";
import { bodyOf, loadBundle, pageInfo, saveBundle } from "./snapshot";
import pin from "./quartz-version.json" with { type: "json" };
import { installedBuilderDigest } from "./v2/install-identity";

export async function builderInputs() {
  // Discover local transitive imports from both entrypoints. Keep npm packages bound to the
  // lockfile, and list only resources read by name outside the module graph.
  const { metafile } = await build({
    absWorkingDir: root,
    entryPoints: ["publisher/quartz.ts", "publisher/site/client.ts"],
    outdir: "out",
    platform: "node",
    format: "esm",
    packages: "external",
    bundle: true,
    metafile: true,
    write: false,
    logLevel: "silent",
  });
  return [
    ...Object.keys(metafile.inputs),
    "publisher/site/quartz.config.yaml",
    "publisher/site/theme.css",
    "src/styles/tokens.css",
    "src/styles/giscus.css",
    "public/favicon.svg",
    "deploy/microlight/site/site-mark.png",
    "deploy/microlight/site/site-og.png",
    "pnpm-lock.yaml",
    "tsconfig.json",
  ].sort();
}

export async function builderDigest() {
  const installed = await installedBuilderDigest(root);
  if (installed) return digest({ installed });
  const inputs = await builderInputs();
  const hashes = await Promise.all(
    inputs.map(async (name) => [name, sha256(await readFile(path.join(root, name)))]),
  );
  return digest({ hashes, node: process.version, engine: pin });
}

type Origin = "import" | "astro";
export async function initialize(input: string, source?: { dir: string; sha256: string }) {
  if (source) ensure(/^[a-f0-9]{64}$/u.test(source.sha256), "INVALID_REQUEST");
  const bundle = source ? await loadBundle(source.dir, source.sha256) : await legacyBundle();
  const state = await storage(input, true, source?.dir);
  const origin: Origin = source ? "import" : "astro";
  const snapshotDigest = digest(bundle.snapshot);
  await stage(state, "baseline", async (tmp) => {
    await saveBundle(path.join(tmp, "content"), bundle);
    await writeJson(tmp, "reference.json", { origin, snapshotDigest });
  });
  return baseline(state);
}

async function loadBase(state: string) {
  const base = path.join(state, "baseline");
  ensure((await lstat(base).catch(() => null))?.isDirectory(), "BASE_MISSING");
  const reference = json(await file(base, "reference.json").catch(missingAs("BASE_MISSING"))) as {
    origin: Origin;
    snapshotDigest: string;
  };
  const bundle = await loadBundle(path.join(base, "content"));
  ensure(
    ["import", "astro"].includes(reference.origin) && reference.snapshotDigest === digest(bundle.snapshot),
    "BASE_MISMATCH",
  );
  return { ...reference, bundle };
}

export async function exportSnapshot(state: string, output: string) {
  const { bundle, snapshotDigest } = await loadBase(state);
  const dest = await storage(output, true, state);
  await stage(dest, "content", async (dir) => saveBundle(dir, bundle));
  const sha = sha256(await file(dest, "content/snapshot.json", 16 * limit));
  return {
    protocolVersion,
    siteId: bundle.snapshot.siteId,
    baseRelease: bundle.snapshot.baseRelease,
    snapshotDigest,
    manifestSha256: sha,
  };
}

export async function baseline(state: string, route?: string) {
  const { origin, snapshotDigest, bundle } = await loadBase(state);
  const { pages, baseRelease, target, siteId, directories, retiredRoutes } = bundle.snapshot;
  const selected = route ? pages.filter((p) => p.permalink === route) : pages;
  ensure(!route || selected.length, "BASE_MISMATCH");
  return {
    protocolVersion,
    siteId,
    target,
    baseRelease,
    origin,
    snapshotDigest,
    state: pages.length ? "present" : "empty",
    onlineVerified: false,
    directories,
    retiredRoutes,
    pages: selected.map((p) => ({
      ...pageInfo(p),
      ...(route ? { markdown: bodyOf(bundle, p) } : {}),
    })),
  };
}

export async function plan(state: string, packageDir?: string) {
  const { bundle, snapshotDigest, origin } = await loadBase(state);
  const { candidate, effects, reviewRequired, changes } = await merge(bundle, packageDir);
  const { siteId, target, baseRelease } = candidate.snapshot;
  const identity = {
    protocolVersion,
    siteId,
    target,
    baseRelease,
    baseDigest: snapshotDigest,
    intent: packageDir ? "content" : origin === "astro" ? "adopt" : "site",
    requestDigest: digest(changes),
    candidateDigest: digest(candidate.snapshot),
    builderDigest: await builderDigest(),
    effects,
    reviewRequired,
    blockers: [] as string[],
  };
  const planId = "p-" + randomUUID();
  const expiresAt = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
  const inputDigest = digest({ ...identity, planId, expiresAt });
  const result = { ...identity, planId, inputDigest, expiresAt };
  await stage(state, planId, async (tmp) => {
    await saveBundle(path.join(tmp, "content"), candidate);
    await writeJson(tmp, "plan.json", result);
  });
  return result;
}

export type Plan = Awaited<ReturnType<typeof plan>>;
export interface Prepared {
  plan: Plan;
  bundle: Bundle;
  dir: string;
}

export async function reopen(state: string, id: string, expected: string): Promise<Prepared> {
  ensure(/^p-[a-f0-9-]{36}$/u.test(id) && /^[a-f0-9]{64}$/u.test(expected), "INVALID_REQUEST");
  const dir = path.join(state, id);
  const plan = json(await file(dir, "plan.json")) as Plan;
  const { inputDigest, expiresAt, planId, ...identity } = plan;
  ensure(
    planId === id && inputDigest === expected && digest({ ...identity, planId, expiresAt }) === expected,
    "SOURCE_CHANGED",
  );
  ensure(Date.parse(expiresAt) > Date.now(), "PLAN_EXPIRED");
  const { snapshotDigest } = await loadBase(state);
  ensure(snapshotDigest === plan.baseDigest, "BASE_MISMATCH");
  const bundle = await loadBundle(path.join(dir, "content"));
  ensure(
    plan.candidateDigest === digest(bundle.snapshot) && plan.builderDigest === (await builderDigest()),
    "SOURCE_CHANGED",
  );
  return { dir, plan, bundle };
}
