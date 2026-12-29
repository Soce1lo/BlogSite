import { spawn } from "node:child_process";
import { lstat, mkdir, mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { file, outsideLibrary } from "../files";
import { root, sha256, type Target } from "../protocol";
import {
  DeliveryError, commitPattern, githubBranch, isRepositoryToken, productionPagesTarget, readArtifact, requireDelivery,
  verifyArtifact,
} from "./delivery-artifact";
import { withFileLock } from "./file-lock.mjs";
import type { DeliveryInput } from "./ports";

const gitBinary = "/usr/bin/git";
const credentialHelper = `!f() {
  test "$1" = get || return 0
  proto= host= repo=
  while IFS='=' read -r key value && test -n "$key"; do
    case "$key" in
      protocol) proto=$value ;;
      host) host=$value ;;
      path) repo=$value ;;
    esac
  done
  test "$proto" = https && test "$host" = github.com && test "$repo" = "$BLOGSITE_GIT_REPOSITORY" || return 0
  printf 'username=x-access-token\\npassword=%s\\n\\n' "$BLOGSITE_GIT_TOKEN"
}; f`;

// Git applies the old/new OID pair in the receive-pack update atomically. Check the old
// OID advertised for this particular push so a branch deleted between ls-remote and
// receive-pack cannot be recreated by an otherwise valid plain fast-forward push.
const prePushHook = `#!/bin/sh
unset BLOGSITE_GIT_TOKEN BLOGSITE_GIT_REPOSITORY
set -eu
IFS=' ' read -r local_ref local_oid remote_ref remote_oid
test "$local_oid" = "$BLOGSITE_GIT_CANDIDATE"
test "$remote_ref" = refs/heads/gh-pages
test "$remote_oid" = "$BLOGSITE_GIT_PARENT"
if IFS= read -r extra; then exit 1; fi
`;

type HttpsRemote = { url: string; protocol: "https"; repository: string };
type Remote = (HttpsRemote & ({ token: string } | { readOnly: true })) |
  { url: string; protocol: "file" };

const inside = (parent: string, child: string) => {
  const relative = path.relative(parent, child);
  return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
};

export function productionRemote(target: Target, token: string): Remote {
  const trusted = productionPagesTarget(target);
  requireDelivery(
    isRepositoryToken(token),
    "DELIVERY_AUTH_REQUIRED",
  );
  return {
    url: `https://github.com/${trusted.repository}.git`,
    protocol: "https",
    token,
    repository: trusted.repository + ".git",
  };
}

// This is a trusted local test seam, with no protocol or arbitrary URL support.
export async function rehearsalRemote(remote: string): Promise<Remote> {
  requireDelivery(path.isAbsolute(remote), "REHEARSAL_REMOTE_INVALID");
  const location = await realpath(remote).catch(() => "");
  const temps = await Promise.all([realpath(tmpdir()), realpath("/tmp")]);
  requireDelivery(
    location && temps.some((temp) => location !== temp && inside(temp, location)) &&
    (await lstat(remote)).isDirectory() && (await lstat(path.join(location, "refs"))).isDirectory() &&
    (await lstat(path.join(location, "objects"))).isDirectory(),
    "REHEARSAL_REMOTE_INVALID",
  );
  await outsideLibrary(location);
  const kind = await git(location, ["rev-parse", "--is-bare-repository"]).catch(() => null);
  requireDelivery(kind?.stdout.toString("utf8").trim() === "true", "REHEARSAL_REMOTE_INVALID");
  return { url: location, protocol: "file" };
}

export async function deliveryDirectory(directory: string) {
  requireDelivery(path.isAbsolute(directory), "DELIVERY_DIRECTORY_INVALID");
  const parent = await realpath(path.dirname(directory)).catch(() => "");
  const location = path.join(parent, path.basename(directory));
  const source = await realpath(root);
  requireDelivery(parent && !inside(source, location) && !inside(location, source), "DELIVERY_DIRECTORY_INVALID");
  await outsideLibrary(parent);
  await mkdir(location, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw new DeliveryError("DELIVERY_DIRECTORY_INVALID");
  });
  const stat = await lstat(location);
  requireDelivery(stat.isDirectory() && stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0, "DELIVERY_DIRECTORY_INVALID");
  await outsideLibrary(location);
  return location;
}

async function git(
  cwd: string,
  args: string[],
  {
    input, remote, limit = 8 * 1024 * 1024, codes = [0], hook,
  }: {
    input?: Buffer | string;
    remote?: Remote;
    limit?: number;
    codes?: number[];
    hook?: { dir: string; commit: string; parent: string };
  } = {},
) {
  const env: NodeJS.ProcessEnv = {
    PATH: "/usr/bin:/bin",
    HOME: "/dev/null",
    XDG_CONFIG_HOME: "/dev/null",
    CURL_HOME: "/dev/null",
    LANG: "C",
    LC_ALL: "C",
    TZ: "UTC",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_CEILING_DIRECTORIES: path.dirname(cwd),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "/usr/bin/false",
    SSH_ASKPASS: "/usr/bin/false",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_ALLOW_PROTOCOL: remote?.protocol ?? "",
    GIT_AUTHOR_NAME: "BlogSite Publisher",
    GIT_AUTHOR_EMAIL: "publisher@users.noreply.github.com",
    GIT_COMMITTER_NAME: "BlogSite Publisher",
    GIT_COMMITTER_EMAIL: "publisher@users.noreply.github.com",
  };
  const config = [
    "credential.helper=", "http.followRedirects=false",
    "core.hooksPath=" + (hook?.dir ?? "/dev/null"),
  ];
  if (remote?.protocol === "https" && "token" in remote) {
    env.BLOGSITE_GIT_TOKEN = remote.token;
    env.BLOGSITE_GIT_REPOSITORY = remote.repository;
    config.push("credential.useHttpPath=true", "credential.helper=" + credentialHelper);
  }
  if (hook) {
    env.BLOGSITE_GIT_CANDIDATE = hook.commit;
    env.BLOGSITE_GIT_PARENT = hook.parent;
  }
  return new Promise<{ code: number; stdout: Buffer }>((resolve, reject) => {
    const child = spawn(
      gitBinary, ["--no-replace-objects", ...config.flatMap((item) => ["-c", item]), ...args],
      { cwd, env, stdio: ["pipe", "pipe", "ignore"], detached: true },
    );
    const chunks: Buffer[] = [];
    let size = 0;
    let killed = false;
    const kill = () => {
      killed = true;
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }
    };
    const timer = setTimeout(kill, remote ? 60_000 : 20_000);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) kill();
      else chunks.push(chunk);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    child.once("error", () => {
      clearTimeout(timer);
      reject(new DeliveryError("DELIVERY_GIT_FAILED"));
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (killed || code === null || !codes.includes(code)) reject(new DeliveryError("DELIVERY_GIT_FAILED"));
      else resolve({ code, stdout: Buffer.concat(chunks) });
    });
  });
}

function objectId(stdout: Buffer) {
  const oid = stdout.toString("utf8").trim();
  requireDelivery(commitPattern.test(oid), "DELIVERY_GIT_FAILED");
  return oid;
}

async function init(repository: string) {
  await git(repository, ["init", "--bare", "--template=", "--object-format=sha1", "--initial-branch=gh-pages"]);
}

type Tree = Map<string, { mode: string; oid: string }>;

async function tree(repository: string, commit: string): Promise<Tree> {
  const { stdout } = await git(repository, ["ls-tree", "-rz", "--full-tree", commit]);
  const result: Tree = new Map();
  for (const line of stdout.toString("utf8").split("\0").filter(Boolean)) {
    const match = /^(?<mode>\d{6}) (?:blob|commit) (?<oid>[a-f\d]{40})\t(?<name>.+)$/su.exec(line);
    requireDelivery(match?.groups && !result.has(match.groups.name), "DELIVERY_GIT_TREE_MISMATCH");
    const { mode, oid, name } = match.groups;
    result.set(name, { mode, oid });
  }
  return result;
}

async function verifyTree(repository: string, commit: string, entries: [string, string][]) {
  const contents = await tree(repository, commit);
  requireDelivery(contents.size === entries.length, "DELIVERY_GIT_TREE_MISMATCH");
  for (const [name, expected] of entries) {
    const item = contents.get(name);
    requireDelivery(item?.mode === "100644", "DELIVERY_GIT_TREE_MISMATCH");
    const { stdout } = await git(repository, ["cat-file", "blob", item.oid], { limit: 64 * 1024 * 1024 });
    requireDelivery(sha256(stdout) === expected, "DELIVERY_GIT_TREE_MISMATCH");
  }
}

// All installed versions already serialize acceptance and pending pushes in
// the same site journal. This extra OS lock covers only the final Git write.
// The fixed delivery directory belongs to that journal, never to a browser.
export function withTargetWrite<T>(directory: string, repository: string, work: () => Promise<T>) {
  const target = sha256(JSON.stringify([repository.toLowerCase(), githubBranch]));
  return withFileLock(path.join(directory, ".write-" + target + ".lock"), work,
    busy => new DeliveryError(busy ? "TARGET_BUSY" : "DELIVERY_DIRECTORY_INVALID"));
}

export class GitDelivery {
  constructor(private readonly directory: string, private readonly remote: Remote) {}

  async head() {
    const { code, stdout } = await git(this.directory, [
      "--git-dir=/dev/null", "ls-remote", "--exit-code", "--refs", this.remote.url, githubBranch,
    ], { remote: this.remote, codes: [0, 2] });
    requireDelivery(code === 0, "DELIVERY_HEAD_MISSING");
    const result = /^([a-f0-9]{40})\trefs\/heads\/gh-pages\n$/u.exec(stdout.toString("utf8"));
    requireDelivery(result, "DELIVERY_GIT_FAILED");
    return result[1];
  }

  private async fetch(repository: string, expected: string) {
    await git(repository, [
      "fetch", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", this.remote.url,
      githubBranch + ":refs/publisher/remote",
    ], { remote: this.remote });
    const remote = await git(repository, ["rev-parse", "--verify", "refs/publisher/remote^{commit}"]);
    requireDelivery(objectId(remote.stdout) === expected, "DELIVERY_HEAD_CHANGED");
  }

  private async preparedRepository(commit: string) {
    const repository = path.join(this.directory, commit);
    const info = await lstat(repository).catch(() => null);
    requireDelivery(info?.isDirectory() && info.uid === process.getuid?.() && (info.mode & 0o077) === 0,
      "DELIVERY_GIT_FAILED");
    // A prepared tree persists between invocations. Accept only intrinsic bare
    // repository settings before giving its Git process a delivery credential.
    const config = await file(repository, "config", 1024).catch(() => null);
    const [section, ...settings] = config?.toString().trimEnd().split("\n") ?? [];
    const bareSetting = /^(?:repositoryformatversion = 0|bare = true|(?:filemode|ignorecase|precomposeunicode) = (?:true|false))$/u;
    requireDelivery(
      section === "[core]" && settings.length && settings.every((setting) => bareSetting.test(setting.trim())),
      "DELIVERY_GIT_FAILED",
    );
    return repository;
  }

  async checkWriter(expected: string) {
    requireDelivery(!("readOnly" in this.remote && this.remote.readOnly), "LIVE_ACCEPTANCE_READ_ONLY");
    requireDelivery(commitPattern.test(expected), "DELIVERY_INPUT_INVALID");
    const repository = await mkdtemp(path.join(this.directory, ".writer-"));
    try {
      await init(repository);
      await this.fetch(repository, expected);
      // Ask GitHub for receive-pack access, without changing even a single ref.
      await git(repository, ["push", "--dry-run", "--no-follow-tags", "--recurse-submodules=no",
        this.remote.url, expected + ":" + githubBranch], { remote: this.remote });
    } finally {
      await rm(repository, { recursive: true, force: true });
    }
  }

  async prepare(input: DeliveryInput) {
    requireDelivery(!("readOnly" in this.remote && this.remote.readOnly), "LIVE_ACCEPTANCE_READ_ONLY");
    const entries = await verifyArtifact(input);
    requireDelivery(await this.head() === input.expectedHead, "DELIVERY_HEAD_CHANGED");
    const repository = await mkdtemp(path.join(this.directory, ".prepare-"));
    try {
      await init(repository);
      await this.fetch(repository, input.expectedHead);
      const index: string[] = [];
      for (const [name, hash] of entries) {
        const bytes = await readArtifact(input, name, hash);
        const { stdout } = await git(repository, ["hash-object", "-w", "--stdin"], { input: bytes });
        index.push("100644 " + objectId(stdout) + "\t" + name + "\0");
      }
      await git(repository, ["update-index", "-z", "--index-info"], { input: index.join("") });
      const treeId = objectId((await git(repository, ["write-tree"])).stdout);
      const commit = objectId((await git(repository, ["commit-tree", treeId, "-p", input.expectedHead], {
        input: `Publish BlogSite frozen artifact\n\nArtifact-SHA256: ${input.artifactDigest}\n`,
      })).stdout);
      await this.checkCommit(repository, commit, input.expectedHead);
      await verifyTree(repository, commit, entries);
      await git(repository, ["update-ref", "refs/publisher/candidate", commit]);
      await rename(repository, path.join(this.directory, commit)).catch(async (error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST" && error.code !== "ENOTEMPTY") throw new DeliveryError("DELIVERY_GIT_FAILED");
        await verifyTree(await this.preparedRepository(commit), commit, entries);
      });
      return commit;
    } finally {
      await rm(repository, { recursive: true, force: true });
    }
  }

  private async checkCommit(repository: string, commit: string, parent: string) {
    const { stdout } = await git(repository, ["rev-list", "--parents", "-n", "1", commit]);
    requireDelivery(stdout.toString("utf8").trim() === commit + " " + parent, "DELIVERY_GIT_TREE_MISMATCH");
  }

  async push(commit: string, parent: string, onAttempt?: () => void) {
    requireDelivery(!("readOnly" in this.remote && this.remote.readOnly), "LIVE_ACCEPTANCE_READ_ONLY");
    requireDelivery(commitPattern.test(commit) && commitPattern.test(parent) && commit !== parent, "DELIVERY_INPUT_INVALID");
    const before = await this.head();
    if (before === commit) return;
    requireDelivery(before === parent, "DELIVERY_HEAD_CHANGED");
    const repository = await this.preparedRepository(commit);
    await this.checkCommit(repository, commit, parent);
    const hookDir = await mkdtemp(path.join(this.directory, ".push-"));
    try {
      const hookFile = path.join(hookDir, "pre-push");
      await writeFile(hookFile, prePushHook, { flag: "wx", mode: 0o700 });
      const send = async () => {
        onAttempt?.();
        try {
          await git(repository, [
            "push", "--no-follow-tags", "--recurse-submodules=no", this.remote.url, commit + ":" + githubBranch,
          ], { remote: this.remote, hook: { dir: hookDir, commit, parent } });
        } catch {
          // Only an observed branch head resolves a lost acknowledgment.
        }
      };
      if (this.remote.protocol === "https") await withTargetWrite(this.directory, this.remote.repository, send);
      else await send();
      const observed = await this.head().catch(() => null);
      requireDelivery(observed === commit, "DELIVERY_PUSH_UNKNOWN");
    } finally {
      await rm(hookDir, { recursive: true, force: true });
    }
  }

  async verify(commit: string, input: DeliveryInput) {
    requireDelivery(commitPattern.test(commit), "DELIVERY_INPUT_INVALID");
    const entries = await verifyArtifact(input);
    requireDelivery(await this.head() === commit, "DELIVERY_HEAD_CHANGED");
    const repository = await mkdtemp(path.join(this.directory, ".verify-"));
    try {
      await init(repository);
      await this.fetch(repository, commit);
      if (commit !== input.expectedHead) await this.checkCommit(repository, commit, input.expectedHead);
      await verifyTree(repository, commit, entries);
      if (commit === input.expectedHead) return [];
      const missing = new Set<string>();
      let child = input.expectedHead;
      for (const parent of [input.expectedHead, ...(input.earlierParents ?? [])]) {
        requireDelivery(commitPattern.test(parent), "DELIVERY_INPUT_INVALID");
        if (parent !== child) await this.checkCommit(repository, child, parent);
        for (const name of (await tree(repository, parent)).keys()) {
          if (!Object.hasOwn(input.hashes, name) && name !== ".nojekyll") missing.add(name);
        }
        child = parent;
      }
      return [...missing];
    } finally {
      await rm(repository, { recursive: true, force: true });
    }
  }
}
