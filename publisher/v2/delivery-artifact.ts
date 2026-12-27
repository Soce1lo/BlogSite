import { file, inventory } from "../files";
import { productionTarget } from "../site/engagement";
import { digest, sha256, type Target } from "../protocol";
import type { Artifact, DeliveryInput } from "./ports";

export class DeliveryError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "DeliveryError";
  }
}

export function requireDelivery(condition: unknown, code: string): asserts condition {
  if (!condition) throw new DeliveryError(code);
}

export const commitPattern = /^[a-f0-9]{40}$/u;
export const isRepositoryToken = (value: string) => /^(?:github_pat_|ghs_)[a-zA-Z\d_]{16,300}$/u.test(value);
export const githubBranch = "refs/heads/gh-pages";

export function githubTarget(target: Target): Target {
  const repo = /^(?<owner>[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?)\/(?<name>[a-z\d][a-z\d_.-]{0,99})$/iu.exec(target.repository);
  const owner = repo?.groups?.owner;
  const name = repo?.groups?.name;
  requireDelivery(
    owner && name && !name.toLowerCase().endsWith(".git") && !owner.includes("--") &&
    target.branch === "gh-pages" && target.baseUrl === `https://${owner.toLowerCase()}.github.io/${name}/`,
    "DELIVERY_TARGET_INVALID",
  );
  return { repository: target.repository, branch: target.branch, baseUrl: target.baseUrl };
}

export function targetMatches(actual: Target, expected: Target) {
  return actual.repository === expected.repository && actual.branch === expected.branch &&
    actual.baseUrl === expected.baseUrl;
}

export function productionPagesTarget(target: Target) {
  requireDelivery(targetMatches(target, productionTarget), "DELIVERY_TARGET_INVALID");
  return githubTarget(target);
}

export function isLocalRehearsalTarget(target: Target) {
  return /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/iu.test(target.repository) &&
    target.repository.toLowerCase() !== productionTarget.repository.toLowerCase() &&
    target.branch === "gh-pages" &&
    /^https:\/\/(?:[a-z0-9-]+\.)*example\.test\/(?:[a-zA-Z0-9_-]+\/)*$/u.test(target.baseUrl);
}

export function assertDeliveryInput(input: DeliveryInput, target: Target) {
  requireDelivery(
    targetMatches(input.target, target) && targetMatches(input.previous.target, target) &&
    targetMatches(input.candidate.target, target) && commitPattern.test(input.expectedHead) &&
    commitPattern.test(input.sourceCommit) && input.previous.siteId === input.candidate.siteId,
    "DELIVERY_INPUT_INVALID",
  );
}

const routeFile = /^(?:[a-z\d]+(?:-[a-z\d]+)*\/)*index\.html$/u;
const assetFile = /^images\/(?:[A-Za-z\d_-]+\/)*[A-Za-z\d_-]+\.(?:png|jpe?g|gif|webp|svg)$/u;
const fixedFiles = new Set([
  ".nojekyll", "404.html", "favicon.svg", "rss.xml", "sitemap.xml",
  "static/blogsite.css", "static/blogsite.js", "static/contentIndex.json",
  "static/icon.png", "static/og-image.png", "static/katex/LICENSE",
  "static/katex/katex.min.css", "static/katex/copy-tex.min.js",
]);

// Match the output families of the Quartz publisher. Public Markdown, source maps, repo
// metadata and a second output layout cannot be staged even if they appear in a manifest.
export function publicFile(name: string) {
  return name.length <= 512 && (
    fixedFiles.has(name) || routeFile.test(name) || assetFile.test(name) ||
    /^(?:static\/)?giscus\/(?:light|dark)\.css$/u.test(name) ||
    /^index-[a-f0-9]+\.css$/u.test(name) ||
    /^(?:pre|post)script-[a-f0-9]+\.js$/u.test(name) ||
    /^static\/resource-(?:(?:after|before)-[a-f0-9]+\.js|style-[a-f0-9]+\.css)$/u.test(name) ||
    /^static\/scripts\/script-\d+-[a-f0-9]+\.js$/u.test(name) ||
    /^static\/katex\/fonts\/KaTeX_[A-Za-z\d-]+\.(?:ttf|woff2?)$/u.test(name)
  );
}

export function artifactEntries(artifact: Artifact) {
  const entries = Object.entries(artifact.hashes).sort(([left], [right]) => left < right ? -1 : Number(left > right));
  const marker = artifact.hashes[".nojekyll"];
  requireDelivery(
    entries.length > 1 && marker === sha256("") && Object.hasOwn(artifact.hashes, "index.html") &&
    digest(artifact.hashes) === artifact.artifactDigest &&
    entries.every(([name, hash]) => publicFile(name) && /^[a-f0-9]{64}$/u.test(hash)) &&
    new Set(entries.map(([name]) => name.toLowerCase())).size === entries.length,
    "DELIVERY_ARTIFACT_INVALID",
  );
  return entries;
}

export async function readArtifact(artifact: Artifact, name: string, expectedHash: string) {
  const bytes = await file(artifact.publicDir, name, 64 * 1024 * 1024).catch(() => {
    throw new DeliveryError("DELIVERY_ARTIFACT_CHANGED");
  });
  requireDelivery(sha256(bytes) === expectedHash, "DELIVERY_ARTIFACT_CHANGED");
  return bytes;
}

export async function verifyArtifact(artifact: Artifact) {
  const entries = artifactEntries(artifact);
  const observed = await inventory(artifact.publicDir).catch(() => {
    throw new DeliveryError("DELIVERY_ARTIFACT_CHANGED");
  });
  requireDelivery(observed.artifactDigest === artifact.artifactDigest, "DELIVERY_ARTIFACT_CHANGED");
  return entries;
}
