import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildPreview } from "../../publisher/preview";
import { sha256 } from "../../publisher/protocol";
import { initialize, plan } from "../../publisher/workspace";

const git = promisify(execFile);
const fixture = fileURLToPath(new URL("../../contracts/publishing/protocol/v1/examples/", import.meta.url));
const gitEnv = {
  PATH: "/usr/bin:/bin",
  LANG: "C",
  LC_ALL: "C",
  GIT_ALLOW_PROTOCOL: "",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "Synthetic Publisher",
  GIT_AUTHOR_EMAIL: "fixture@example.test",
  GIT_COMMITTER_NAME: "Synthetic Publisher",
  GIT_COMMITTER_EMAIL: "fixture@example.test",
};

export async function createRehearsalFixture() {
  const home = await mkdtemp(path.join(tmpdir(), "blogsite-test-"));
  const cleanup = () => rm(home, { recursive: true, force: true });
  try {
    const remote = path.join(home, "fixture-remote.git");
    const snapshot = path.join(home, "fixture-r42");
    const workspace = path.join(home, "fixture-build-state");
    await cp(path.join(fixture, "r42"), snapshot, { recursive: true });
    await initialize(workspace, {
      dir: snapshot,
      sha256: (await readFile(path.join(fixture, "r42.sha256"), "utf8")).trim(),
    });
    const buildPlan = await plan(workspace);
    const built = await buildPreview(workspace, buildPlan.planId, buildPlan.inputDigest);
    const publicDir = built.output;

    const options = { cwd: home, env: gitEnv };
    await git("/usr/bin/git", ["init", "--bare", "--initial-branch=gh-pages", remote], options);
    const args = ["--git-dir=" + remote, "--work-tree=" + publicDir];
    await git("/usr/bin/git", [...args, "add", "--force", "--all"], { ...options, cwd: publicDir });
    const tree = (await git("/usr/bin/git", [...args, "write-tree"], options)).stdout.trim();
    const baseRelease = (await git("/usr/bin/git", [
      ...args, "commit-tree", tree, "-m", "Seed synthetic Quartz rehearsal",
    ], options)).stdout.trim();
    if (!/^[a-f0-9]{40}$/u.test(baseRelease)) throw new Error("合成种子提交格式无效。");
    await git("/usr/bin/git", [...args, "update-ref", "refs/heads/gh-pages", baseRelease], options);

    const manifest = path.join(snapshot, "snapshot.json");
    const original = await readFile(manifest, "utf8");
    const adjusted = original.replace(/("baseRelease"\s*:\s*)"r42"/u, "$1" + JSON.stringify(baseRelease));
    if (adjusted === original) throw new Error("合成基准未找到原始版本标识。");
    await writeFile(manifest, adjusted);
    return {
      home,
      remote,
      snapshot,
      sha256: sha256(adjusted),
      publicDir,
      artifactDigest: built.result.artifactDigest,
      sourceCommit: "c".repeat(40),
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
