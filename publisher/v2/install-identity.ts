import path from "node:path";
import { readFile } from "node:fs/promises";
import { ensure, root as distributionRoot } from "../protocol";
import { buildIdentityName, exists, loadManifest, manifestName, verifyVersion } from "./install-integrity.mjs";

export async function readInstalledBuildIdentity(root = distributionRoot):
Promise<{ publisherVersion: string; sourceCommit: string | null } | undefined> {
  const name = path.join(root, manifestName);
  if (!(await exists(name))) return;
  try {
    const manifest = await loadManifest(name);
    ensure(process.versions.node === manifest.node, "SOURCE_CHANGED");
    if (manifest.publisherVersion === undefined) return;
    await verifyVersion(root, manifest, false);
    const saved = JSON.parse(await readFile(path.join(root, buildIdentityName), "utf8"));
    ensure(saved.publisherVersion === manifest.publisherVersion && saved.sourceCommit === manifest.sourceCommit,
      "SOURCE_CHANGED");
    return { publisherVersion: manifest.publisherVersion, sourceCommit: manifest.sourceCommit ?? null };
  } catch {
    ensure(false, "SOURCE_CHANGED");
  }
}

export async function installedBuilderDigest(root: string): Promise<string | undefined> {
  const name = path.join(root, manifestName);
  if (!(await exists(name))) return;
  try {
    const manifest = await loadManifest(name);
    ensure(process.versions.node === manifest.node, "SOURCE_CHANGED");
    await verifyVersion(root, manifest);
    return manifest.appDigest + ":" + manifest.runtimeDigest;
  } catch {
    ensure(false, "SOURCE_CHANGED");
  }
}
