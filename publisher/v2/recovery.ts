import { lstat, mkdtemp, readdir, realpath, rename, rm } from "node:fs/promises";
import path from "node:path";
import { isPathInside } from "../../scripts/utils/path";
import { file, json, limit, outsideLibrary, storage, write, writeJson } from "../files";
import { digest, ensure, root, sha256, type Target } from "../protocol";
import { slug } from "../site/catalog";
import { loadBundle, saveBundle } from "../snapshot";
import { artifactEntries, isLocalRehearsalTarget, publicFile } from "./delivery-artifact";
import type { Evidence, Receipt, RecoveryInput } from "./ports";

const gitId = /^[a-f0-9]{40}$/u;
const sha = /^[a-f0-9]{64}$/u;
const id = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/u;
const route = /^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*\/)*$/u;
const maxFile = 64 * 1024 * 1024;
const requiredArtifact = [".nojekyll", "index.html", "404.html", "rss.xml", "sitemap.xml"] as const;

type Build = RecoveryInput["build"];
type Hashes = Record<string, string>;
type Manifest = { packageVersion: 1; recoveryDigest: string; files: Hashes };
type ObjectRecord = Record<string, unknown>;

function record(value: unknown, required: string[], optional: string[] = []): ObjectRecord {
  ensure(value && typeof value === "object" && !Array.isArray(value), "INVALID_REQUEST");
  const result = value as ObjectRecord;
  ensure(
    required.every((key) => Object.hasOwn(result, key)) &&
      Object.keys(result).every((key) => required.includes(key) || optional.includes(key)),
    "INVALID_REQUEST",
  );
  return result;
}

function match(value: unknown, regex: RegExp): asserts value is string {
  ensure(typeof value === "string" && regex.test(value), "INVALID_REQUEST");
}

function timestamp(value: unknown): asserts value is string {
  match(value, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/u);
  ensure(Number.isFinite(Date.parse(value)), "INVALID_REQUEST");
}

function array(value: unknown, regex: RegExp) {
  ensure(Array.isArray(value), "INVALID_REQUEST");
  for (const item of value) match(item, regex);
  ensure(new Set(value).size === value.length, "INVALID_REQUEST");
}

function targetOf(value: unknown): Target {
  const target = record(value, ["baseUrl", "branch", "repository"]);
  match(target.repository, /^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+$/u);
  match(target.baseUrl, /^https:\/\/[a-zA-Z0-9.-]+\/(?:[a-zA-Z0-9_-]+\/)*$/u);
  ensure(target.branch === "gh-pages" && new URL(target.baseUrl).href === target.baseUrl, "INVALID_REQUEST");
  return target as Target;
}

function receiptOf(value: unknown): Receipt {
  const receipt = record(value, [
    "protocolVersion", "siteId", "requestId", "jobId", "releaseId", "commit", "revision",
    "target", "baseRelease", "planId", "inputDigest", "artifactDigest", "snapshotDigest",
    "confirmedAt", "confirmedReviewIds", "confirmedWithdrawals", "stage", "verifiedAt",
    "pages", "checks", "backup",
  ]);
  const target = targetOf(receipt.target);
  for (const key of ["siteId", "baseRelease", "requestId", "jobId", "planId"]) match(receipt[key], id);
  match(receipt.releaseId, gitId);
  for (const key of ["inputDigest", "artifactDigest", "snapshotDigest"]) match(receipt[key], sha);
  timestamp(receipt.confirmedAt);
  timestamp(receipt.verifiedAt);
  array(receipt.confirmedReviewIds, /^[a-zA-Z0-9_-]{1,128}$/u);
  array(receipt.confirmedWithdrawals, route);
  ensure(
    receipt.protocolVersion === 2 && receipt.stage === "verified" && receipt.commit === receipt.releaseId &&
      Number.isSafeInteger(receipt.revision) && (receipt.revision as number) > 0,
    "INVALID_REQUEST",
  );
  const checks = record(receipt.checks, ["deployment", "content", "discovery", "assets"]);
  ensure(Object.values(checks).every((check) => check === "passed"), "INVALID_REQUEST");
  const backup = record(receipt.backup, ["local", "ecs"]);
  ensure(
    (backup.local === "pending" || backup.local === "saved") &&
      ["notConfigured", "pending", "saved", "failed"].some((state) => state === backup.ecs),
    "INVALID_REQUEST",
  );
  ensure(Array.isArray(receipt.pages), "INVALID_REQUEST");
  for (const value of receipt.pages) {
    const page = record(value, ["result", "permalink", "firstPublished", "aliases", "url"], ["previousPermalink"]);
    ensure(["created", "updated", "withdrawn"].some((result) => result === page.result), "INVALID_REQUEST");
    match(page.permalink, route);
    match(page.firstPublished, /^\d{4}-\d{2}-\d{2}$/u);
    array(page.aliases, route);
    if (page.previousPermalink !== undefined) match(page.previousPermalink, route);
    ensure(page.url === new URL(page.permalink.slice(1), target.baseUrl).href, "INVALID_REQUEST");
  }
  return receipt as unknown as Receipt;
}

function buildOf(value: unknown): Build {
  const build = record(value, [
    "sourceCommit", "inputDigest", "artifactDigest", "candidateDigest", "builderDigest",
    "quartzVersion", "publisherVersion", "nodeVersion",
  ]);
  match(build.sourceCommit, gitId);
  for (const key of ["inputDigest", "artifactDigest", "candidateDigest", "builderDigest"]) match(build[key], sha);
  for (const key of ["quartzVersion", "publisherVersion", "nodeVersion"]) {
    match(build[key], /^v?[0-9][a-zA-Z0-9.+-]{0,63}$/u);
  }
  return build as unknown as Build;
}

function evidenceOf(value: unknown, receipt: Receipt): Evidence {
  const evidence = record(value, ["deployment", "online", "warnings"]);
  const deployment = record(evidence.deployment, ["id", "runId", "commit", "status"]);
  array(evidence.warnings, /^[A-Z][A-Z0-9_]{0,79}$/u);
  const rehearsal = (evidence.warnings as string[]).includes("REHEARSAL_ONLY");
  ensure(
    deployment.commit === receipt.releaseId && deployment.status === "success" &&
      Number.isSafeInteger(deployment.id) && Number.isSafeInteger(deployment.runId) &&
      (rehearsal
        ? isLocalRehearsalTarget(receipt.target) && deployment.id === 0 && deployment.runId === 0
        : (deployment.id as number) > 0 && (deployment.runId as number) > 0),
    "INVALID_REQUEST",
  );
  ensure(Array.isArray(evidence.online) && evidence.online.length > 0, "INVALID_REQUEST");
  const checked = new Set<string>();
  for (const value of evidence.online) {
    const probe = record(value, ["route", "status", "sha256"]);
    match(probe.route, /^(?:\/(?:[a-zA-Z0-9_-]+\/)*)[a-zA-Z0-9_.-]*$/u);
    ensure(!probe.route.split("/").some((part) => part === "." || part === ".."), "INVALID_REQUEST");
    match(probe.sha256, sha);
    ensure(probe.status === 200 || probe.status === 404 || probe.status === 410, "INVALID_REQUEST");
    ensure(!checked.has(probe.route), "INVALID_REQUEST");
    checked.add(probe.route);
  }
  ensure(evidence.online.some((probe) => probe.route === "/" && probe.status === 200), "INVALID_REQUEST");
  return evidence as unknown as Evidence;
}

function hashesOf(value: unknown, allow: (ref: string) => boolean): Hashes {
  ensure(value && typeof value === "object" && !Array.isArray(value), "INVALID_REQUEST");
  const folded = new Set<string>();
  for (const [ref, hash] of Object.entries(value)) {
    ensure(ref.length <= 1024 && allow(ref) && !folded.has(ref.toLowerCase()), "UNSAFE_INPUT");
    folded.add(ref.toLowerCase());
    match(hash, sha);
  }
  return value as Hashes;
}

function packageRef(ref: string) {
  return ["receipt.json", "build.json", "evidence.json", "artifact/manifest.json", "content/snapshot.json"].includes(ref) ||
    /^content\/(?:pages\/[a-zA-Z0-9_-]+\.md|assets\/[a-zA-Z0-9_-]+\.(?:png|jpe?g|gif|webp|svg))$/u.test(ref) ||
    (ref.startsWith("artifact/public/") && publicFile(ref.slice("artifact/public/".length)));
}

async function selected(dir: string) {
  ensure((await lstat(dir)).isDirectory(), "UNSAFE_INPUT");
  const resolved = await realpath(dir);
  await outsideLibrary(resolved);
  return resolved;
}

async function inventory(dir: string, expected: ReadonlySet<string>): Promise<Hashes> {
  const hashes: Hashes = Object.create(null);
  const allowedDirs = new Set<string>();
  for (const ref of expected) {
    for (let parent = path.posix.dirname(ref); parent !== "."; parent = path.posix.dirname(parent)) {
      allowedDirs.add(parent);
    }
  }
  async function scan(sub: string) {
    for (const entry of await readdir(path.join(dir, sub), { withFileTypes: true })) {
      const ref = sub ? sub + "/" + entry.name : entry.name;
      if (entry.isDirectory()) {
        ensure(allowedDirs.has(ref) && (await realpath(path.join(dir, ref))) === path.join(dir, ref), "UNSAFE_INPUT");
        await scan(ref);
      } else {
        ensure(entry.isFile() && expected.has(ref), "UNSAFE_INPUT");
        hashes[ref] = sha256(await file(dir, ref, maxFile));
      }
    }
  }
  await scan("");
  ensure(Object.keys(hashes).length === expected.size, "BASE_MISSING");
  return hashes;
}

async function read(dir: string, ref: string) {
  return json(await file(dir, ref, 16 * limit));
}

function validateArtifact(value: unknown) {
  const manifest = record(value, ["artifactDigest", "hashes"]);
  match(manifest.artifactDigest, sha);
  const hashes = hashesOf(manifest.hashes, publicFile);
  artifactEntries({ publicDir: "", artifactDigest: manifest.artifactDigest, hashes });
  ensure(requiredArtifact.every((ref) => Object.hasOwn(hashes, ref)), "BASE_MISMATCH");
  return { artifactDigest: manifest.artifactDigest, hashes };
}

export async function verifyRecoveryPackage(directory: string, expected?: string) {
  const dir = await selected(directory);
  const manifest = record(await read(dir, "recovery.json"), ["packageVersion", "recoveryDigest", "files"]);
  ensure(manifest.packageVersion === 1, "INCOMPATIBLE_VERSION");
  match(manifest.recoveryDigest, sha);
  const files = hashesOf(manifest.files, packageRef);
  const recoveryDigest = digest({ packageVersion: 1, files });
  ensure(manifest.recoveryDigest === recoveryDigest && (!expected || expected === recoveryDigest), "BASE_MISMATCH");
  const actual = await inventory(dir, new Set(["recovery.json", ...Object.keys(files)]));
  delete actual["recovery.json"];
  ensure(digest(actual) === digest(files), "BASE_MISMATCH");

  const receipt = receiptOf(await read(dir, "receipt.json"));
  const build = buildOf(await read(dir, "build.json"));
  const evidence = evidenceOf(await read(dir, "evidence.json"), receipt);
  const artifact = validateArtifact(await read(dir, "artifact/manifest.json"));
  const bundle = await loadBundle(path.join(dir, "content"));
  const { snapshot } = bundle;
  ensure(
    receipt.siteId === snapshot.siteId && receipt.releaseId === snapshot.baseRelease &&
      digest(receipt.target) === digest(snapshot.target) && digest(snapshot) === receipt.snapshotDigest &&
      build.candidateDigest === digest({ ...snapshot, baseRelease: receipt.baseRelease }) &&
      build.inputDigest === receipt.inputDigest && build.artifactDigest === receipt.artifactDigest &&
      artifact.artifactDigest === receipt.artifactDigest,
    "BASE_MISMATCH",
  );
  const allowed: Hashes = Object.create(null);
  for (const ref of ["receipt.json", "build.json", "evidence.json", "content/snapshot.json", "artifact/manifest.json"]) {
    ensure(Object.hasOwn(files, ref), "BASE_MISSING");
    allowed[ref] = files[ref];
  }
  for (const [ref, bytes] of bundle.files) allowed["content/" + ref] = sha256(bytes);
  for (const [ref, hash] of Object.entries(artifact.hashes)) allowed["artifact/public/" + ref] = hash;
  ensure(digest(allowed) === digest(files), "BASE_MISMATCH");
  for (const page of snapshot.pages) {
    for (const address of [page.permalink, ...page.aliases]) {
      ensure(Object.hasOwn(artifact.hashes, slug(address) + ".html"), "BASE_MISMATCH");
    }
    for (const asset of page.assets) {
      ensure(artifact.hashes[asset.publicPath.slice(1)] === asset.sha256, "ASSET_MISMATCH");
    }
  }
  for (const directory of snapshot.directories) {
    ensure(Object.hasOwn(artifact.hashes, slug(directory.permalink) + ".html"), "BASE_MISMATCH");
  }
  for (const retired of snapshot.retiredRoutes) {
    ensure(!Object.hasOwn(artifact.hashes, slug(retired) + ".html"), "BASE_MISMATCH");
  }
  for (const probe of evidence.online) {
    const ref = probe.route.slice(1) + (probe.route.endsWith("/") ? "index.html" : "");
    if (probe.status === 200) ensure(artifact.hashes[ref] === probe.sha256, "BASE_MISMATCH");
    else ensure(!Object.hasOwn(artifact.hashes, ref), "BASE_MISMATCH");
  }
  if (!evidence.warnings.includes("REHEARSAL_ONLY")) {
    const covered = new Set(evidence.online.filter((probe) => probe.status === 200).map((probe) => probe.route));
    for (const name of Object.keys(artifact.hashes)) {
      if (name !== ".nojekyll") ensure(covered.has("/" + name), "BASE_MISMATCH");
    }
  }
  return {
    packageVersion: 1 as const, recoveryDigest, receipt, build, evidence, artifact, files,
    pageCount: snapshot.pages.length,
  };
}

export const inspectRecoveryPackage = (directory: string) => verifyRecoveryPackage(directory);

async function maybeExists(dir: string) {
  return lstat(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}

export async function createRecoveryPackage(input: RecoveryInput) {
  const receipt = receiptOf(input.receipt);
  const build = buildOf(input.build);
  const evidence = evidenceOf({ deployment: input.deployment, online: input.online, warnings: input.warnings }, receipt);
  const artifact = validateArtifact({ artifactDigest: input.artifactDigest, hashes: input.hashes });
  const content = await selected(input.contentDir);
  const publicDir = await selected(input.publicDir);
  const bundle = await loadBundle(content);
  await inventory(content, new Set(["snapshot.json", ...bundle.files.keys()]));
  ensure(digest(await inventory(publicDir, new Set(Object.keys(artifact.hashes)))) === artifact.artifactDigest, "BASE_MISMATCH");
  ensure([receipt.releaseId, receipt.baseRelease].includes(bundle.snapshot.baseRelease), "BASE_MISMATCH");
  bundle.snapshot = { ...bundle.snapshot, baseRelease: receipt.releaseId };

  const requested = path.resolve(input.output);
  const parent = await realpath(path.dirname(requested));
  await outsideLibrary(parent);
  const output = path.join(parent, path.basename(requested));
  for (const source of [content, publicDir, await realpath(root)]) {
    ensure(!isPathInside(source, output) && !isPathInside(output, source), "UNSAFE_INPUT");
  }
  const existing = await maybeExists(output);
  if (existing) {
    const ready = await verifyRecoveryPackage(output);
    ensure(
      digest(ready.receipt) === digest(receipt) && digest(ready.build) === digest(build) &&
        digest(ready.evidence) === digest(evidence) && ready.artifact.artifactDigest === artifact.artifactDigest,
      "BASE_MISMATCH",
    );
    return ready;
  }

  const temporary = await mkdtemp(path.join(parent, ".recovery-"));
  try {
    await writeJson(temporary, "receipt.json", receipt);
    await writeJson(temporary, "build.json", build);
    await writeJson(temporary, "evidence.json", evidence);
    await saveBundle(path.join(temporary, "content"), bundle);
    await writeJson(temporary, "artifact/manifest.json", artifact);
    for (const [ref, hash] of Object.entries(artifact.hashes)) {
      const bytes = await file(publicDir, ref, maxFile);
      ensure(sha256(bytes) === hash, "SOURCE_CHANGED");
      await write(temporary, "artifact/public/" + ref, bytes);
    }
    const entries = [
      "receipt.json", "build.json", "evidence.json", "content/snapshot.json", "artifact/manifest.json",
      ...Array.from(bundle.files.keys(), (ref) => "content/" + ref),
      ...Object.keys(artifact.hashes).map((ref) => "artifact/public/" + ref),
    ];
    const files = await inventory(temporary, new Set(entries));
    const versioned = { packageVersion: 1 as const, files };
    const manifest: Manifest = { ...versioned, recoveryDigest: digest(versioned) };
    await writeJson(temporary, "recovery.json", manifest);
    const result = await verifyRecoveryPackage(temporary, manifest.recoveryDigest);
    ensure(!(await maybeExists(output)), "UNSAFE_INPUT");
    await rename(temporary, output);
    return result;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function prepareRecoveryPackage(directory: string, output: string, expected: string) {
  match(expected, sha);
  const dir = await selected(directory);
  const ready = await verifyRecoveryPackage(dir, expected);
  const destination = await storage(output, true, dir);
  try {
    for (const [ref, hash] of Object.entries(ready.files)) {
      const bytes = await file(dir, ref, maxFile);
      ensure(sha256(bytes) === hash, "SOURCE_CHANGED");
      await write(destination, ref, bytes);
    }
    await writeJson(destination, "recovery.json", {
      packageVersion: ready.packageVersion,
      files: ready.files,
      recoveryDigest: ready.recoveryDigest,
    });
    return await verifyRecoveryPackage(destination, expected);
  } catch (error) {
    await rm(destination, { recursive: true, force: true });
    throw error;
  }
}
