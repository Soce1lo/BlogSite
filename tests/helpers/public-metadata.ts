import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { TestContext } from "node:test";
import { Readable } from "node:stream";
import { sha256, type Change, type Page } from "../../publisher/protocol";
import { loadBundle } from "../../publisher/snapshot";
import { builderDigest, initialize } from "../../publisher/workspace";
import { Journal } from "../../publisher/v2/journal";
import { makePlan, statePath, type Environment } from "../../publisher/v2/plans";
import { readFrame } from "../../publisher/v2/wire";
import { fixture } from "./publishing";

// Start at the public RPC boundary. No workspace lookup, authoring schema,
// Git transport or credentials from the machine are involved.
export async function publicMetadata(t: TestContext, edit?: (page: Page) => void) {
  const f = await fixture(t);
  const { snapshot, files } = await loadBundle(f.source.dir);
  const [page, untouched, unlisted] = snapshot.pages;
  const releaseId = "a".repeat(40);
  snapshot.baseRelease = releaseId;
  page.tags = ["旧标签"];
  page.description = "旧版作者摘要";
  untouched.tags = [];
  unlisted.description = "未列出页的摘要";
  edit?.(page);
  const manifest = JSON.stringify(snapshot);
  await writeFile(path.join(f.source.dir, "snapshot.json"), manifest);
  await mkdir(path.join(f.dir, "workspaces"));
  const state = statePath(f.dir, releaseId);
  const base = await initialize(state, { dir: f.source.dir, sha256: sha256(manifest) });
  const journal = new Journal(":memory:");
  t.after(() => journal.close());
  journal.adopt({ releaseId, artifactDigest: "b".repeat(64), snapshotDigest: base.snapshotDigest,
    builderDigest: await builderDigest() });
  const unexpected = async () => assert.fail("Public metadata checks must not deliver anything");
  const env: Environment = {
    directory: f.dir, journal,
    site: { siteId: snapshot.siteId, target: snapshot.target, mode: "rehearsal", sourceCommit: "c".repeat(40), enabled: false },
    delivery: async () => ({ head: async () => releaseId, prepare: unexpected, push: unexpected, verify: unexpected }),
  };
  const body = files.get(page.markdownRef)!;
  async function submit(fields: Partial<Change>, bytes = body) {
    const change: Change = {
      operation: "update", previousPermalink: page.permalink, permalink: page.permalink, title: page.title,
      directory: page.directory, visibility: page.visibility, showInDirectory: page.showInDirectory,
      firstPublished: page.firstPublished, aliases: [], assets: [], markdownRef: "pages/selected.md", ...fields,
    };
    const envelope = {
      protocolVersion: 2, operation: "plan", siteId: snapshot.siteId, baseRelease: releaseId,
      auth: { clientId: "synthetic", token: "test-only-local-auth" },
      changes: [change], withdrawals: [], files: [{ ref: change.markdownRef, bytes: bytes.length, sha256: sha256(bytes) }],
    };
    const frame = await readFrame(Readable.from([Buffer.from(JSON.stringify(envelope) + "\n"), bytes]));
    return makePlan(env, "synthetic", frame);
  }
  return { env, state, page, untouched, unlisted, base, submit };
}
