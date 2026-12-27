import { realpath } from "node:fs/promises";
import { userInfo } from "node:os";
import path from "node:path";
import { decode, file, inventory, json, outsideLibrary } from "../publisher/files";
import { digest, ensure } from "../publisher/protocol";
import { productionTarget } from "../publisher/site/engagement";
import type { buildPreview } from "../publisher/preview";
import type { Plan } from "../publisher/workspace";

type Preview = Awaited<ReturnType<typeof buildPreview>>;

// Read only the named plan's public files. Never create a workspace, open
// the publisher database, follow a supplied URL, or regenerate an artifact.
export async function frozenSitePreview(base: string, id: string, expected: string,
  workspaces = path.join(userInfo().homedir, "Library/Application Support/BlogSite/publisher-v2/workspaces")): Promise<Preview> {
  ensure(/^[a-f0-9]{40}$/u.test(base) && /^p-[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(id) &&
    /^[a-f0-9]{64}$/u.test(expected), "INVALID_REQUEST");
  const dir = path.join(workspaces, base, id);
  ensure(await realpath(dir) === dir, "UNSAFE_INPUT");
  await outsideLibrary(dir);
  const plan = json(await file(dir, "plan.json")) as Plan;
  const { inputDigest, ...identity } = plan;
  ensure(plan.planId === id && plan.siteId === "blogsite" && plan.baseRelease === base &&
    plan.intent === "site" && plan.baseDigest === plan.candidateDigest && digest(plan.target) === digest(productionTarget) &&
    digest(identity) === inputDigest && plan.blockers.length === 0 && plan.reviewRequired.length === 0, "SOURCE_CHANGED");
  ensure(Date.parse(plan.expiresAt) > Date.now(), "PLAN_EXPIRED");
  const manifest = json(await file(dir, "build/manifest.json")) as {
    inputDigest: string; hashes: Preview["hashes"]; artifactDigest: string; checks: Preview["result"]["checks"];
  };
  const output = path.join(dir, "build/public");
  ensure(await realpath(output) === output && digest(manifest) === decode(await file(dir, "build.sha256", 64)) &&
    manifest.inputDigest === inputDigest && manifest.artifactDigest === expected && digest(manifest.hashes) === expected &&
    (await inventory(output)).artifactDigest === expected, "SOURCE_CHANGED");
  return { hashes: manifest.hashes, output, result: { ...plan, checks: manifest.checks, artifactDigest: expected } };
}
