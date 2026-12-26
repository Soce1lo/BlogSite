import assert from "node:assert/strict";
import childProcess, { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { inventory } from "../publisher/files";
import type { Snapshot, Target } from "../publisher/protocol";
import { createDelivery, createGitHubDeliveryPort, createPublicReader, createRehearsalDelivery } from "../publisher/v2/delivery";
import { GitHubPages } from "../publisher/v2/pages";
import { GitDelivery, deliveryDirectory, productionRemote, rehearsalRemote } from "../publisher/v2/delivery-git";
import type { DeliveryInput } from "../publisher/v2/ports";
import { productionTarget, trialTarget } from "../publisher/site/engagement";
import { createLiveReadOnlyDelivery, createLiveTrialDelivery } from "./support/pages-live";

const rehearsal: Target = { repository: "example/demo", branch: "gh-pages", baseUrl: "https://example.test/demo/" };
const github: Target = { repository: "Example/Demo", branch: "gh-pages", baseUrl: "https://example.github.io/Demo/" };
const commit = "a".repeat(40);
const testToken = "github_pat_" + "test".repeat(8);

test("公开基准读取拒绝写入操作", async t => {
  const f = await fixture(t);
  const directory = path.join(f.dir, "reader");
  const reader = await createPublicReader({ directory, target: productionTarget });
  await assert.rejects(reader.checkWriter!(commit), { code: "LIVE_ACCEPTANCE_READ_ONLY" });
  await assert.rejects(reader.push("f".repeat(40), commit), { code: "LIVE_ACCEPTANCE_READ_ONLY" });
  await assert.rejects(reader.prepare(f.input), { code: "LIVE_ACCEPTANCE_READ_ONLY" });
});

test("HTTPS Git 仅为显式目标提供令牌，匿名读取不会发现用户凭据", async t => {
  const f = await fixture(t);
  const directory = await deliveryDirectory(path.join(f.dir, "transport"));
  const writer = new GitDelivery(directory, productionRemote(github, testToken));
  const reader = await createPublicReader({ directory, target: github });
  await mkdir(path.join(directory, ".git"));
  await writeFile(path.join(directory, ".git", "config"), '[credential]\nhelper = fail-if-read\n');
  const expectedUrl = "https://github.com/Example/Demo.git";
  const realSpawn = childProcess.spawn;
  let checked = 0;
  const spawn = t.mock.method(childProcess, "spawn", (executable: string, args: string[], options: childProcess.SpawnOptions) => {
    assert.equal(executable, "/usr/bin/git");
    assert.ok(args.includes("--git-dir=/dev/null"));
    assert.deepEqual(args.slice(-5), ["ls-remote", "--exit-code", "--refs", expectedUrl, "refs/heads/gh-pages"]);
    assert.ok(args.every((arg) => !arg.includes(testToken)));
    assert.deepEqual({
      home: options.env?.HOME,
      curlHome: options.env?.CURL_HOME,
      global: options.env?.GIT_CONFIG_GLOBAL,
      system: options.env?.GIT_CONFIG_NOSYSTEM,
      prompt: options.env?.GIT_TERMINAL_PROMPT,
      agent: options.env?.SSH_AUTH_SOCK,
    }, { home: "/dev/null", curlHome: "/dev/null", global: "/dev/null", system: "1", prompt: "0", agent: undefined });
    const credential = (repository: string) => spawnSync(executable,
      [...args.slice(0, args.indexOf("ls-remote")), "credential", "fill"], {
        cwd: options.cwd,
        env: options.env,
        encoding: "utf8",
        input: "protocol=https\nhost=github.com\npath=" + repository + "\n\n",
      },
    );
    if (checked === 0) {
      const supplied = credential("Example/Demo.git");
      assert.equal(supplied.status, 0);
      assert.ok(supplied.stdout.includes("username=x-access-token\n"));
      assert.ok(supplied.stdout.includes("password=" + testToken + "\n"));
      assert.notEqual(credential("Example/Other.git").status, 0);
    } else {
      assert.equal(options.env?.BLOGSITE_GIT_TOKEN, undefined);
      assert.notEqual(credential("Example/Demo.git").status, 0);
    }
    checked++;
    return realSpawn("/usr/bin/printf", ["%s", commit + "\trefs/heads/gh-pages\n"], options);
  });
  syncBuiltinESMExports();
  try {
    assert.equal(await writer.head(), commit);
    assert.equal(await reader.head(), commit);
    assert.equal(checked, 2);
  } finally {
    spawn.mock.restore();
    syncBuiltinESMExports();
  }
});

test("写入启用要求身份有目标仓库权限，公开可读的仓库或权限不足的令牌无法启用", async () => {
  const ready = async (status: number, metadata: object) => {
    const pages = new GitHubPages(github, testToken, {
      fetch: async (input, options) => {
        assert.equal(new Headers(options?.headers).get("Authorization"), "Bearer " + testToken);
        const path = new URL(String(input)).pathname;
        if (path === "/repos/Example/Demo/pages") return Response.json(goodConfig);
        assert.equal(path, "/repos/Example/Demo");
        return Response.json(metadata, { status });
      },
    });
    return pages.checkWriter();
  };
  const ok = { full_name: github.repository, permissions: { push: true } };
  await ready(200, ok);
  for (const bad of [{ full_name: github.repository }, { ...ok, permissions: { push: false } },
    { ...ok, archived: true }, { ...ok, full_name: "Other/Demo" }]) {
    await assert.rejects(ready(200, bad), { code: "DELIVERY_AUTH_REQUIRED" });
  }
  await assert.rejects(ready(401, {}), { code: "DELIVERY_AUTH_REQUIRED" });
});

function localGit(cwd: string, args: string[], input?: string) {
  const result = spawnSync("/usr/bin/git", args, {
    cwd, input, encoding: "utf8", env: {
      PATH: "/usr/bin:/bin", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.test",
      GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.test",
    },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

async function fixture(t: TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "blogsite-delivery-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const remote = path.join(dir, "remote.git");
  const deliveryDir = path.join(dir, "delivery");
  const publicDir = path.join(dir, "frozen");
  await mkdir(remote);
  await mkdir(publicDir);
  localGit(remote, ["init", "--bare", "--template=", "--object-format=sha1", "--initial-branch=gh-pages"]);
  const oldBlob = localGit(remote, ["hash-object", "-w", "--stdin"], "previous artifact");
  const oldTree = localGit(remote, ["mktree"], `100644 blob ${oldBlob}\told.html\n`);
  const parent = localGit(remote, ["commit-tree", oldTree], "synthetic previous artifact");
  localGit(remote, ["update-ref", "refs/heads/gh-pages", parent]);
  localGit(remote, ["update-ref", "refs/heads/main", parent]);
  await writeFile(path.join(publicDir, "index.html"), "<!doctype html><title>合成产物</title>");
  await writeFile(path.join(publicDir, ".nojekyll"), "");
  const snapshot: Snapshot = {
    snapshotVersion: 1, siteId: "demo", baseRelease: parent, target: rehearsal,
    pages: [], directories: [], retiredRoutes: [],
  };
  const input: DeliveryInput = {
    publicDir, ...await inventory(publicDir), expectedHead: parent,
    sourceCommit: commit, previous: snapshot, candidate: snapshot, target: rehearsal, intent: "content",
  };
  const delivery = await createRehearsalDelivery({ directory: deliveryDir, target: rehearsal, remote });
  return { dir, remote, parent, publicDir, delivery, input };
}

test("隔离 bare 仓库精确写入冻结产物，普通快进并以只读演练证据复核", async (t) => {
  const f = await fixture(t);
  assert.equal(await f.delivery.head(), f.parent);
  const commit = await f.delivery.prepare(f.input);
  assert.notEqual(commit, f.parent);
  assert.equal(await f.delivery.head(), f.parent);
  await mkdir(path.join(f.remote, "hooks"));
  const countPath = path.join(f.remote, "push-tally");
  await writeFile(path.join(f.remote, "hooks/post-receive"), '#!/bin/sh\nprintf "push\\n" >> ./push-tally\n', { mode: 0o700 });
  await f.delivery.push(commit, f.parent);
  await f.delivery.push(commit, f.parent);
  assert.equal(await readFile(countPath, "utf8"), "push\n");
  assert.equal(await f.delivery.head(), commit);
  assert.equal(localGit(f.remote, ["rev-list", "--parents", "-n", "1", commit]), commit + " " + f.parent);
  assert.equal(localGit(f.remote, ["ls-tree", "-r", "--name-only", commit]), ".nojekyll\nindex.html");
  assert.equal(localGit(f.remote, ["rev-parse", "main"]), f.parent);
  let verified = 0;
  const evidence = await f.delivery.verify(commit, f.input, () => { verified++; });
  assert.equal(verified, 1);
  assert.deepEqual(evidence, {
    deployment: { id: 0, runId: 0, commit, status: "success" },
    online: [{ route: "/", status: 200, sha256: f.input.hashes["index.html"] }],
    warnings: ["REHEARSAL_ONLY"],
  });
  await f.delivery.verify(commit, { ...f.input, expectedHead: commit }, () => {});
});

test("纠正提交继续核对未核验父版本退出的独占附件", async t => {
  const f = await fixture(t);
  const git = new GitDelivery(await deliveryDirectory(path.join(f.dir, "audit")), await rehearsalRemote(f.remote));
  await git.checkWriter(f.parent);
  assert.equal(await git.head(), f.parent);
  const asset = "images/exclusive.svg";
  await mkdir(path.join(f.publicDir, "images"));
  await writeFile(path.join(f.publicDir, asset), "<svg/>");
  const build = async (parent: string) => {
    const input = { ...f.input, expectedHead: parent, ...await inventory(f.publicDir) };
    const id = await git.prepare(input);
    await git.push(id, parent);
    return { id, input };
  };
  const a = await build(f.parent);
  await rm(path.join(f.publicDir, asset));
  const b = await build(a.id);
  assert.deepEqual(await git.verify(b.id, b.input), [asset]);
  await writeFile(path.join(f.publicDir, "index.html"), "corrected");
  const c = await build(b.id);
  assert.deepEqual(await git.verify(c.id, { ...c.input, earlierParents: [a.id] }), [asset]);
});

test("冻结树拒绝额外文件、源码、链接、替换字节和变化的远端父", async (t) => {
  const f = await fixture(t);
  const extra = path.join(f.publicDir, "secrets.md");
  await writeFile(extra, "synthetic source");
  await assert.rejects(f.delivery.prepare(f.input), { code: "DELIVERY_ARTIFACT_CHANGED" });
  await assert.rejects(f.delivery.prepare({ ...f.input, ...await inventory(f.publicDir) }), { code: "DELIVERY_ARTIFACT_INVALID" });
  await rm(extra);
  const original = await readFile(path.join(f.publicDir, "index.html"));
  await writeFile(path.join(f.publicDir, "index.html"), "changed");
  await assert.rejects(f.delivery.prepare(f.input), { code: "DELIVERY_ARTIFACT_CHANGED" });
  await rm(path.join(f.publicDir, "index.html"));
  await writeFile(path.join(f.dir, "linked"), original);
  await symlink(path.join(f.dir, "linked"), path.join(f.publicDir, "index.html"));
  await assert.rejects(f.delivery.prepare(f.input), { code: "DELIVERY_ARTIFACT_CHANGED" });
  await rm(path.join(f.publicDir, "index.html"));
  await writeFile(path.join(f.publicDir, "index.html"), original);
  const commit = await f.delivery.prepare(f.input);
  localGit(f.remote, ["update-ref", "-d", "refs/heads/gh-pages"]);
  await assert.rejects(f.delivery.push(commit, f.parent), { code: "DELIVERY_HEAD_MISSING" });
  await assert.rejects(f.delivery.head(), { code: "DELIVERY_HEAD_MISSING" });
  localGit(f.remote, ["update-ref", "refs/heads/gh-pages", f.parent]);
  const other = localGit(f.remote, ["commit-tree", f.parent + "^{tree}", "-p", f.parent], "unrelated synthetic delivery");
  localGit(f.remote, ["update-ref", "refs/heads/gh-pages", other]);
  await assert.rejects(f.delivery.push(commit, f.parent), { code: "DELIVERY_HEAD_CHANGED" });
  assert.equal(await f.delivery.head(), other);
});

test("已准备仓库附加 Git 配置后拒绝交付", async t => {
  const f = await fixture(t);
  const candidate = await f.delivery.prepare(f.input);
  const config = path.join(f.dir, "delivery", candidate, "config");
  const original = await readFile(config, "utf8");
  await writeFile(config, original + '[include]\npath = never-read\n');
  await assert.rejects(f.delivery.push(candidate, f.parent), { code: "DELIVERY_GIT_FAILED" });
  assert.equal(await f.delivery.head(), f.parent);
});

test("receive-pack 会话内分支被移除时只查证，不重建分支", async (t) => {
  const f = await fixture(t);
  const commit = await f.delivery.prepare(f.input);
  await mkdir(path.join(f.remote, "hooks"));
  await writeFile(path.join(f.remote, "hooks/pre-receive"),
    "#!/bin/sh\nunset GIT_QUARANTINE_PATH GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES\n/usr/bin/git update-ref -d refs/heads/gh-pages\n", { mode: 0o700 });
  await assert.rejects(f.delivery.push(commit, f.parent), { code: "DELIVERY_PUSH_UNKNOWN" });
  await assert.rejects(f.delivery.head(), { code: "DELIVERY_HEAD_MISSING" });
});

test("正式工厂限定 GitHub 仓库、同源 Pages 地址和专用凭据；演练拒绝 URL 与正式目标", async (t) => {
  const f = await fixture(t);
  const directory = path.join(f.dir, "production");
  await assert.rejects(createDelivery({ directory, target: { ...github, baseUrl: "https://other.test/Demo/" }, token: testToken }),
    { code: "DELIVERY_TARGET_INVALID" });
  await assert.rejects(createDelivery({ directory, target: github, token: "ghp_" + "b".repeat(32) }),
    { code: "DELIVERY_AUTH_REQUIRED" });
  await assert.rejects(createRehearsalDelivery({ directory, target: rehearsal, remote: "https://example.test/remote.git" }),
    { code: "REHEARSAL_REMOTE_INVALID" });
  await assert.rejects(createRehearsalDelivery({ directory, target: github, remote: f.remote }),
    { code: "REHEARSAL_TARGET_INVALID" });
  assert.ok(await createDelivery({ directory, target: github, token: testToken }));
});

test("维护验收连接只有显式试验目标可以写入，正式目标先于任何网络调用拒绝写入", async (t) => {
  const f = await fixture(t);
  const directory = path.join(f.dir, "live-acceptance");
  await assert.rejects(createLiveTrialDelivery({
    directory, target: trialTarget, allowTrialPush: false as true, token: testToken,
  }), { code: "LIVE_ACCEPTANCE_REQUIRES_OPT_IN" });
  await assert.rejects(createLiveTrialDelivery({
    directory, target: productionTarget, allowTrialPush: true, token: testToken,
  }), { code: "LIVE_ACCEPTANCE_TARGET_INVALID" });
  await assert.rejects(createLiveReadOnlyDelivery({ directory, target: github }), {
    code: "LIVE_ACCEPTANCE_TARGET_INVALID",
  });
  await assert.rejects(createLiveTrialDelivery({
    directory, target: trialTarget, allowTrialPush: true, token: "",
  }), { code: "DELIVERY_AUTH_REQUIRED" });
  assert.ok(await createLiveTrialDelivery({
    directory, target: trialTarget, allowTrialPush: true, token: testToken,
  }));
  const reader = await createLiveReadOnlyDelivery({ directory, target: productionTarget });
  await assert.rejects(reader.checkWriter!(commit), { code: "LIVE_ACCEPTANCE_READ_ONLY" });
  await assert.rejects(reader.push("f".repeat(40), commit), { code: "LIVE_ACCEPTANCE_READ_ONLY" });
  await assert.rejects(reader.prepare(f.input), { code: "LIVE_ACCEPTANCE_READ_ONLY" });
});

const goodConfig = {
  build_type: "legacy", source: { branch: "gh-pages", path: "/" }, html_url: github.baseUrl, public: true, cname: null,
};
const goodRun = {
  id: 12, head_sha: commit, event: "dynamic", head_branch: "gh-pages", repository: { full_name: github.repository },
  path: "dynamic/pages/pages-build-deployment", status: "completed", conclusion: "success",
};
const goodDeployment = { id: 14, sha: commit, ref: "gh-pages", environment: "github-pages" };
const goodStatus = {
  id: 17, state: "success", environment_url: github.baseUrl,
  log_url: "https://github.com/Example/Demo/actions/runs/12/job/20",
};

function simulatedGitHub(override: {
  config?: unknown;
  runs?: unknown;
  deployments?: unknown;
  statuses?: unknown;
  rateDelay?: string;
} = {}) {
  const trace: string[] = [];
  const waits: number[] = [];
  let now = 100_000;
  const pages = new GitHubPages(github, testToken, {
    timeoutMs: 30_000,
    now: () => now,
    wait: async (ms) => { waits.push(ms); now += ms; },
    fetch: async (resource, init) => {
      const url = new URL(String(resource));
      assert.equal(url.origin, "https://api.github.com");
      assert.equal(init?.method, "GET");
      assert.equal(init?.redirect, "error");
      assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer " + testToken);
      const prefix = "/repos/Example/Demo/";
      assert.ok(url.pathname.startsWith(prefix));
      const endpoint = url.pathname.slice(prefix.length);
      trace.push(endpoint);
      if (endpoint === "pages") return Response.json(override.config ?? goodConfig);
      if (endpoint === "actions/runs") {
        assert.equal(url.searchParams.get("head_sha"), commit);
        assert.equal(url.searchParams.get("branch"), "gh-pages");
        assert.equal(url.searchParams.get("event"), "dynamic");
        if (override.rateDelay && trace.filter((item) => item === endpoint).length === 1) {
          return Response.json({ message: "secondary rate limit" }, {
            status: 403, headers: { "Retry-After": override.rateDelay },
          });
        }
        return Response.json({ workflow_runs: override.runs ?? [goodRun] });
      }
      if (endpoint === "deployments") {
        assert.equal(url.searchParams.get("sha"), commit);
        assert.equal(url.searchParams.get("environment"), "github-pages");
        return Response.json(override.deployments ?? [goodDeployment]);
      }
      assert.equal(endpoint, "deployments/14/statuses");
      return Response.json(override.statuses ?? [goodStatus]);
    },
  });
  return { pages, trace, waits };
}

test("Pages 证据精确关联提交、环境、动态 workflow、最近部署状态与运行链接", async () => {
  const fixture = simulatedGitHub({
    runs: [{ ...goodRun, id: 80, head_sha: "c".repeat(40) }, { ...goodRun, id: 99, path: ".github/workflows/deploy.yml" }, goodRun],
    deployments: [{ ...goodDeployment, id: 55, environment: "elsewhere" }, goodDeployment],
    statuses: [{ ...goodStatus, id: 15, state: "pending" }, goodStatus],
  });
  assert.deepEqual(await fixture.pages.deployment(commit), { id: 14, runId: 12, commit, status: "success" });
  assert.deepEqual(fixture.trace, ["pages", "actions/runs", "deployments", "deployments/14/statuses"]);
  await assert.rejects(simulatedGitHub({ config: { ...goodConfig, build_type: "workflow" } }).pages.deployment(commit),
    { code: "PAGES_CONFIG_MISMATCH" });
  await assert.rejects(simulatedGitHub({ statuses: [goodStatus, { ...goodStatus, id: 26, state: "failure" }] }).pages.deployment(commit),
    { code: "PAGES_DEPLOYMENT_FAILED" });
  await assert.rejects(simulatedGitHub({ statuses: [{ ...goodStatus, log_url: "https://github.com/Example/Demo/actions/runs/121" }] }).pages.deployment(commit),
    { code: "PAGES_DEPLOYMENT_FAILED" });
  for (const log_url of [undefined, "https://example.test/other"]) {
    await assert.rejects(simulatedGitHub({ statuses: [{ ...goodStatus, log_url }] }).pages.deployment(commit),
      { code: "PAGES_DEPLOYMENT_FAILED" });
  }
  await assert.rejects(simulatedGitHub({ runs: [{ ...goodRun, head_sha: "d".repeat(40) }] }).pages.deployment(commit),
    { code: "PAGES_DEPLOYMENT_TIMEOUT" });
});

test("Pages 遵守限流响应，超出轮询窗口时保留率限失败", async () => {
  const success = simulatedGitHub({ rateDelay: "11" });
  await success.pages.deployment(commit);
  assert.deepEqual(success.waits, [11_000]);
  const blocked = simulatedGitHub({ rateDelay: "80" });
  await assert.rejects(blocked.pages.deployment(commit), { code: "PAGES_RATE_LIMIT" });
  assert.deepEqual(blocked.waits, []);
});

test("已有桌面停止记录先于 Pages 检查，不能准备或推送新提交", async t => {
  const f = await fixture(t);
  let calls = 0;
  const unexpected = async () => { calls++; throw Error("unexpected external work"); };
  const git = { prepare: unexpected, push: unexpected, checkWriter: unexpected } as unknown as GitDelivery;
  const pages = { verifyConfiguration: unexpected, checkWriter: unexpected } as unknown as GitHubPages;
  const port = createGitHubDeliveryPort(rehearsal, git, pages, false, {
    idle: async () => { throw Object.assign(Error(), { code: "DESKTOP_BLOCKED" }); },
    online: unexpected, browser: unexpected,
  });
  const blocked = { code: "DESKTOP_BLOCKED" };
  await assert.rejects(port.checkWriter!(commit), blocked);
  await assert.rejects(port.prepare(f.input), blocked);
  await assert.rejects(port.push(commit, f.parent), blocked);
  await assert.rejects(port.verify(commit, f.input, () => { calls++; }), blocked);
  assert.equal(calls, 0);
});

test("总时限到达时不得先结束任务，监督器完成清理前不释放核验", async t => {
  const f = await fixture(t);
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1000 });
  const entered = Promise.withResolvers<void>();
  const aborted = Promise.withResolvers<void>();
  const reaped = Promise.withResolvers<void>();
  const log: string[] = [];
  const git = { verify: async () => [], head: async () => commit } as unknown as GitDelivery;
  const pages = {
    deployment: async () => ({ id: 1, runId: 2, commit, status: "success" }),
    verifyConfiguration: async () => { log.push("unexpected"); },
  } as unknown as GitHubPages;
  const port = createGitHubDeliveryPort(rehearsal, git, pages, false, {
    idle: async () => {},
    online: async () => { t.mock.timers.tick(20 * 60_000 - 1); return []; },
    browser: async (_, { signal } = {}) => {
      assert.ok(signal && !signal.aborted);
      signal.addEventListener("abort", () => { log.push("cancel"); aborted.resolve(); }, { once: true });
      entered.resolve();
      await reaped.promise;
      log.push("cleanup");
      throw Object.assign(Error(), { code: "DESKTOP_TIMEOUT" });
    },
  });
  const verify = port.verify(commit, f.input, () => {}).finally(() => log.push("retire"));
  await entered.promise;
  t.mock.timers.tick(1);
  await aborted.promise;
  assert.deepEqual(log, ["cancel"]);
  reaped.resolve();
  await assert.rejects(verify, { code: "DESKTOP_TIMEOUT" });
  assert.deepEqual(log, ["cancel", "cleanup", "retire"]);
});
