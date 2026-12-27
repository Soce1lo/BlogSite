import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { access, link, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { inventory, write } from "../publisher/files";
import { digest, sha256, type Bundle } from "../publisher/protocol";
import { materialize, saveBundle } from "../publisher/snapshot";
import {
  BackupError, createBackup, planBackupRetention, type ResticConfig, type RetentionRelease,
} from "../publisher/v2/backup";
import { lockedBackup } from "../publisher/v2/backup-lock";
import { backupAccount, backupCommand, backupForSite, recoveryCommand } from "../publisher/v2/backup-commands";
import { Journal, type Site } from "../publisher/v2/journal";
import { backupRelease, recoveredJob, type Runtime } from "../publisher/v2/jobs";
import type { RecoveryInput } from "../publisher/v2/ports";
import { createRecoveryPackage, prepareRecoveryPackage, verifyRecoveryPackage } from "../publisher/v2/recovery";

const execute = promisify(execFile);
const release = "a".repeat(40);
const parent = "b".repeat(40);
const target = { repository: "synthetic/blogsite", branch: "gh-pages", baseUrl: "https://example.test/" } as const;
const key = "ssh-ed25519 " + Buffer.concat([
  Buffer.from([0, 0, 0, 11]), Buffer.from("ssh-ed25519"), Buffer.from([0, 0, 0, 32]), Buffer.alloc(32, 42),
]).toString("base64");
const lockSupported = process.platform === "darwin" || process.platform === "linux";

async function temporary(t: TestContext) {
  const dir = await mkdtemp("/tmp/blogsite-backup-test-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function archiveBase(archive: Awaited<ReturnType<typeof createRecoveryPackage>>) {
  const { releaseId, snapshotDigest, artifactDigest } = archive.receipt;
  return { releaseId, snapshotDigest, artifactDigest, builderDigest: archive.build.builderDigest,
    recoveryDigest: archive.recoveryDigest };
}

async function fixture(dir: string, releaseId = release, baseUrl: string = target.baseUrl): Promise<RecoveryInput> {
  const destination = { ...target, baseUrl };
  const files: Bundle["files"] = new Map();
  const cover = Buffer.from("89504e470d0a1a0a", "hex");
  const coverPath = "/images/_assets/-cover.png";
  const markdown = materialize(files, Buffer.from("Synthetic public body.\n\n![Cover](" + coverPath + ")\n"), [{
    ref: "assets/cover.png", publicPath: coverPath, mediaType: "image/png", bytes: cover.length, sha256: sha256(cover),
  }], new Map([[coverPath, cover]]));
  const snapshot: Bundle["snapshot"] = {
    snapshotVersion: 1,
    siteId: "recovery-test",
    baseRelease: releaseId,
    target: destination,
    pages: [{
      ...markdown,
      permalink: "/articles/new/",
      originalPermalink: "/articles/old/",
      aliases: ["/articles/old/"],
      title: "Synthetic publication",
      directory: ["Public articles"],
      visibility: "public",
      showInDirectory: true,
      firstPublished: "2026-12-20",
    }],
    directories: [{ path: ["Public articles"], permalink: "/d/012345abcdef/" }],
    retiredRoutes: ["/gone/"],
  };
  const contentDir = path.join(dir, "published-content");
  const publicDir = path.join(dir, "frozen-public");
  const output = path.join(dir, "release-recovery");
  await saveBundle(contentDir, { snapshot, files });
  for (const [ref, body] of Object.entries({
    ".nojekyll": "",
    "index.html": "<main>Synthetic site</main>",
    "404.html": "<main>Missing</main>",
    "articles/new/index.html": "<main>Synthetic public body.</main>",
    "articles/old/index.html": "<a href='/articles/new/'>Moved</a>",
    "d/012345abcdef/index.html": "<main>Public articles</main>",
    "rss.xml": "<rss></rss>",
    "sitemap.xml": "<urlset></urlset>",
    "static/katex/LICENSE": "Synthetic license fixture",
  })) await write(publicDir, ref, body);
  await write(publicDir, coverPath.slice(1), cover);
  const { hashes, artifactDigest } = await inventory(publicDir);
  const inputDigest = sha256("synthetic input");
  return {
    output, contentDir, publicDir, hashes, artifactDigest,
    receipt: {
      target: destination, releaseId, artifactDigest, inputDigest,
      protocolVersion: 2,
      siteId: "recovery-test",
      requestId: "request-before-recovery",
      jobId: "job-before-recovery",
      commit: releaseId,
      stage: "verified",
      baseRelease: parent,
      planId: "plan-before-recovery",
      confirmedAt: "2026-12-21T10:00:00.000Z",
      verifiedAt: "2026-12-21T10:01:00.000Z",
      revision: 1,
      snapshotDigest: digest(snapshot),
      confirmedReviewIds: [],
      confirmedWithdrawals: [],
      pages: [{
        result: "updated",
        permalink: "/articles/new/",
        previousPermalink: "/articles/old/",
        firstPublished: "2026-12-20",
        aliases: ["/articles/old/"],
        url: new URL("articles/new/", baseUrl).href,
      }],
      checks: { deployment: "passed", content: "passed", discovery: "passed", assets: "passed" },
      backup: { local: "pending", ecs: "pending" },
    },
    build: {
      sourceCommit: "c".repeat(40),
      inputDigest,
      artifactDigest,
      candidateDigest: digest({ ...snapshot, baseRelease: parent }),
      builderDigest: sha256("synthetic build"),
      quartzVersion: "5.0.0",
      publisherVersion: "2.0.0",
      nodeVersion: process.version,
    },
    deployment: { id: 0, runId: 0, commit: releaseId, status: "success" },
    online: [
      { route: "/", status: 200, sha256: hashes["index.html"] },
      { route: "/articles/new/", status: 200, sha256: hashes["articles/new/index.html"] },
      { route: "/gone/", status: 404, sha256: hashes["404.html"] },
    ],
    warnings: ["REHEARSAL_ONLY"],
  };
}

test("恢复包固定完整公开快照和真实发布标识，空白恢复不会接管发布状态", async (t) => {
  const dir = await temporary(t);
  const input = await fixture(dir);
  const created = await createRecoveryPackage(input);
  assert.equal(created.packageVersion, 1);
  assert.equal(created.receipt.releaseId, release);
  assert.equal(created.receipt.baseRelease, parent);
  assert.equal((await createRecoveryPackage(input)).recoveryDigest, created.recoveryDigest);
  const restored = path.join(dir, "restored");
  const prepared = await prepareRecoveryPackage(input.output, restored, created.recoveryDigest);
  assert.equal(prepared.recoveryDigest, created.recoveryDigest);
  assert.deepEqual((await readdir(restored)).sort(), ["artifact", "build.json", "content", "evidence.json", "receipt.json", "recovery.json"]);
  const content = JSON.parse(await readFile(path.join(restored, "content/snapshot.json"), "utf8"));
  assert.equal(content.baseRelease, release);
  assert.deepEqual(content.retiredRoutes, ["/gone/"]);
  assert.deepEqual(content.pages[0].aliases, ["/articles/old/"]);
  assert.equal(content.pages[0].assets[0].publicPath, "/images/_assets/-cover.png");
  assert.equal(await readFile(path.join(restored, "artifact/public/index.html"), "utf8"), "<main>Synthetic site</main>");
  await assert.rejects(prepareRecoveryPackage(input.output, restored, created.recoveryDigest));
  await assert.rejects(prepareRecoveryPackage(input.output, path.join(dir, "other"), "f".repeat(64)));
});

test("演练恢复包可在合成子域名往返，拒绝外部域名和真实部署编号", async t => {
  const input = await fixture(await temporary(t), release, "https://paper.example.test/site/");
  const invalid = await fixture(await temporary(t), release, "https://synthetic.github.io/blogsite/");
  await assert.rejects(createRecoveryPackage(invalid), { code: "INVALID_REQUEST" });
  await assert.rejects(createRecoveryPackage({
    ...input, deployment: { ...input.deployment, id: 1, runId: 1 },
  }), { code: "INVALID_REQUEST" });
  const built = await createRecoveryPackage(input);
  const verified = await verifyRecoveryPackage(input.output, built.recoveryDigest);
  assert.deepEqual(verified.receipt.target, input.receipt.target);
  assert.deepEqual(verified.evidence.warnings, ["REHEARSAL_ONLY"]);
});

test("离线重建必须同时指定已核对的发布版本与恢复包摘要", async (t) => {
  const dir = await temporary(t);
  const input = await fixture(dir);
  const { recoveryDigest: digest } = await createRecoveryPackage(input);
  const from = input.output;
  for (const args of [{ from, digest }, { from, release }, { from, release: parent, digest },
    { from, release, digest, out: dir }]) {
    await assert.rejects(recoveryCommand("rehearse", args), { code: "BACKUP_CONFLICT" });
  }
  await assert.rejects(recoveryCommand("rehearse", { from, release, digest: "0".repeat(64) }),
    { code: "BASE_MISMATCH" });
});

test("已保存的异地备份复查失败会报告错误，保留原核验事实及发布基准", { skip: !lockSupported }, async (t) => {
  const directory = await temporary(t);
  const input = await fixture(directory);
  const archive = await createRecoveryPackage(input);
  const { siteId } = archive.receipt;
  const base = archiveBase(archive);
  const job = recoveredJob({ ...archive.receipt, backup: { local: "saved", ecs: "saved" } }, base, archive.build.sourceCommit);
  const journal = new Journal(path.join(directory, "journal.sqlite"));
  t.after(() => journal.close());
  const repo = path.join(directory, "repo");
  await mkdir(repo);
  await mkdir(path.join(directory, "releases"));
  await prepareRecoveryPackage(input.output, path.join(directory, "releases", release), archive.recoveryDigest);
  const site: Site = { siteId, target, mode: "rehearsal", sourceCommit: archive.build.sourceCommit, enabled: false,
    backup: { executable: "/usr/bin/false", location: { kind: "local", path: repo } } };
  journal.adopt(base, job, site);
  const env: Runtime = { site, directory, journal,
    credentials: {
      async get() { return "unavailable-repository"; },
      async set() { assert.fail("write credentials"); },
      async delete() { assert.fail("delete credentials"); },
    },
    async stillAuthorized() { assert.fail("use a device"); },
    async delivery() { assert.fail("contact Pages"); },
  };
  const before = journal.find({ releaseId: release });
  await assert.rejects(backupRelease(env, release, "recheck", "rpc"), { code: "BACKUP_UNAVAILABLE" });
  assert.deepEqual(journal.find({ releaseId: release }), before);
  assert.deepEqual(journal.base(), base);
  assert.equal((await backupForSite(env).status(siteId, release))?.state, "failed");
});

test("接管时没有变更页，恢复检查、预备和验证仍报告完整快照页数", async (t) => {
  const dir = await temporary(t);
  const input = await fixture(dir);
  input.receipt.pages = [];
  input.receipt.baseRelease = release;
  input.build.candidateDigest = input.receipt.snapshotDigest;
  const { recoveryDigest } = await createRecoveryPackage(input);
  const out = path.join(dir, "prepared");
  for (const [action, values] of [
    ["inspect", { from: input.output }],
    ["prepare", { from: input.output, digest: recoveryDigest, out }],
    ["verify", { from: out, digest: recoveryDigest }],
  ] as const) {
    const result = await recoveryCommand(action, values);
    assert.ok("pages" in result);
    assert.equal(result.pages, 1, action);
  }
  const restored = await verifyRecoveryPackage(out, recoveryDigest);
  assert.deepEqual(restored.receipt.pages, []);
});

test("恢复包拒绝缺件、附加文件与目录、软硬链接和篡改", async (t) => {
  const dir = await temporary(t);
  const input = await fixture(dir);
  const ready = await createRecoveryPackage(input);
  const marker = path.join(input.output, "artifact/public/.nojekyll");
  const original = path.join(input.output, "artifact/public/index.html");
  const forbidden = path.join(input.output, "tasks.json");
  await writeFile(forbidden, "{}");
  await assert.rejects(verifyRecoveryPackage(input.output, ready.recoveryDigest), { code: "UNSAFE_INPUT" });
  await rm(forbidden);
  const extraDir = path.join(input.output, "unused");
  await mkdir(extraDir);
  await assert.rejects(verifyRecoveryPackage(input.output, ready.recoveryDigest), { code: "UNSAFE_INPUT" });
  await rm(extraDir, { recursive: true });
  await rm(marker);
  await assert.rejects(verifyRecoveryPackage(input.output, ready.recoveryDigest), { code: "BASE_MISSING" });
  await symlink(original, marker);
  await assert.rejects(verifyRecoveryPackage(input.output, ready.recoveryDigest), { code: "UNSAFE_INPUT" });
  await rm(marker);
  await link(original, marker);
  await assert.rejects(verifyRecoveryPackage(input.output, ready.recoveryDigest), { code: "UNSAFE_INPUT" });
  await rm(marker);
  await writeFile(marker, "");
  await writeFile(original, "altered");
  await assert.rejects(verifyRecoveryPackage(input.output, ready.recoveryDigest), { code: "BASE_MISMATCH" });
});

test("恢复包拒绝额外回执字段、未核验摘录和脱离正式快照的静态树", async (t) => {
  const dir = await temporary(t);
  const input = await fixture(dir);
  const foreign = { ...input.receipt, token: "synthetic-private" };
  await assert.rejects(createRecoveryPackage({ ...input, receipt: foreign }), { code: "INVALID_REQUEST" });
  await assert.rejects(createRecoveryPackage({
    ...input, deployment: { ...input.deployment, commit: "c".repeat(40) },
  }), { code: "INVALID_REQUEST" });
  await assert.rejects(createRecoveryPackage({
    ...input, online: [{ route: "/", status: 200, sha256: sha256("different") }],
  }), { code: "BASE_MISMATCH" });
  await writeFile(path.join(input.contentDir, "private.json"), "synthetic-private");
  await assert.rejects(createRecoveryPackage(input), { code: "UNSAFE_INPUT" });
  await assert.rejects(access(input.output));
  await rm(path.join(input.contentDir, "private.json"));
  await rm(path.join(input.publicDir, "articles/old/index.html"));
  await rm(path.join(input.publicDir, "articles/old"), { recursive: true });
  const artifact = await inventory(input.publicDir);
  await assert.rejects(createRecoveryPackage({
    ...input, ...artifact,
    receipt: { ...input.receipt, artifactDigest: artifact.artifactDigest },
    build: { ...input.build, artifactDigest: artifact.artifactDigest },
  }), { code: "BASE_MISMATCH" });
});

test("保留预演按正式历史合并最近 30 版、发布月、年份、重要和未备份版本", () => {
  const releases: RetentionRelease[] = Array.from({ length: 60 }, (_, index) => ({
    releaseId: index.toString(16).padStart(40, "0"),
    verifiedAt: new Date(Date.UTC(2026, 11 - Math.floor(index / 3), 27 - index % 3)).toISOString(),
    backup: index === 58 ? "pending" : index === 56 ? "notConfigured" : "saved",
  }));
  const result = planBackupRetention({ releases: releases.toReversed(), important: [releases[59].releaseId] });
  assert.equal(result.dryRun, true);
  assert.equal(result.keep.filter((entry) => entry.reasons.includes("recent")).length, 30);
  assert.equal(result.keep.filter((entry) => entry.reasons.includes("month")).length, 12);
  assert.equal(result.keep.filter((entry) => entry.reasons.includes("year")).length, 2);
  assert.deepEqual(result.keep.find((entry) => entry.releaseId === releases[58].releaseId)?.reasons, ["unbacked"]);
  assert.deepEqual(result.keep.find((entry) => entry.releaseId === releases[59].releaseId)?.reasons, ["important"]);
  assert.ok(result.candidates.includes(releases[57].releaseId));
  assert.deepEqual(result.keep.find(item => item.releaseId === releases[56].releaseId)?.reasons, ["local-only"]);
  assert.equal(result.keep.length + result.candidates.length, releases.length);
});

test("保留预演按上海午夜划分发布月份和年份", () => {
  const releases: RetentionRelease[] = [
    "2026-12-31T15:59:59Z", "2026-12-31T16:00:00Z", "2027-01-31T15:59:59Z", "2027-01-31T16:00:00Z",
  ].map((verifiedAt, index) => ({ verifiedAt, releaseId: String(index).repeat(40), backup: "saved" }));
  const byId = new Map(planBackupRetention({ releases, important: [] }).keep
    .map((entry) => [entry.releaseId, entry.reasons]));
  assert.deepEqual(byId.get(releases[0].releaseId), ["recent", "month", "year"]);
  assert.deepEqual(byId.get(releases[1].releaseId), ["recent"]);
  assert.deepEqual(byId.get(releases[2].releaseId), ["recent", "month"]);
  assert.deepEqual(byId.get(releases[3].releaseId), ["recent", "month", "year"]);
});

test("补传进程锁避免并发写入，释放后可重试", { skip: !lockSupported }, async (t) => {
  const dir = await temporary(t);
  const lock = path.join(dir, "release.lock");
  await lockedBackup(lock, async () => {
    await assert.rejects(lockedBackup(lock, async () => assert.fail("lock acquired twice")), { code: "BACKUP_BUSY" });
  });
  assert.equal(await lockedBackup(lock, async () => "next"), "next");
});

test("SFTP 使用固定主机密钥并隔离凭据、仓库路径与子进程参数", async (t) => {
  const dir = await temporary(t);
  const identityFile = path.join(dir, "operator key");
  const executable = path.join(dir, "restic-stub");
  const observation = path.join(dir, "observation.json");
  const password = "synthetic-secret-not-for-argv";
  await writeFile(identityFile, "test SSH identity", { mode: 0o600 });
  await writeFile(executable, `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const argsOption = args.find((arg) => arg.startsWith("sftp.command="));
const config = fs.readFileSync(argsOption.split(" ")[2], "utf8");
const knownHostsPath = /^UserKnownHostsFile (.+)$/m.exec(config)[1];
fs.writeFileSync(${JSON.stringify(observation)}, JSON.stringify({
  args, config, knownHosts: fs.readFileSync(knownHostsPath, "utf8"),
  readable: process.env.RESTIC_PASSWORD === ${JSON.stringify(password)},
  inheritedAgent: Object.hasOwn(process.env, "SSH_AUTH_SOCK"),
  repository: process.env.RESTIC_REPOSITORY,
}));
process.stdout.write("[]");
`, { mode: 0o700 });
  const config = {
    executable,
    password: async () => password,
    location: {
      kind: "sftp", profile: "production", host: "archive.example.test", port: 2222,
      username: "restic_blog", hostKey: key, identityFile, repositoryPath: "/backup/production",
    },
  } satisfies ResticConfig;
  const backup = createBackup(config, path.join(dir, "state"));
  assert.deepEqual(await backup.list("recovery-test"), []);
  const observed = JSON.parse(await readFile(observation, "utf8"));
  assert.deepEqual(
    {
      noCache: observed.args.includes("--no-cache"), secretInArgs: observed.args.some((arg: string) => arg.includes(password)),
      readable: observed.readable, inheritedAgent: observed.inheritedAgent, repository: observed.repository,
    },
    {
      noCache: true, secretInArgs: false, readable: true, inheritedAgent: false,
      repository: "sftp:blogsite-restic:/backup/production",
    },
  );
  assert.equal(observed.knownHosts, "blogsite-restic " + key + "\n");
  assert.match(observed.config, /^HostName archive\.example\.test$/m);
  assert.match(observed.config, /^StrictHostKeyChecking yes$/m);
  for (const option of [
    "IgnoreUnknown UseKeychain", "IdentityAgent none", "AddKeysToAgent no", "UseKeychain no",
    "CertificateFile none", "PKCS11Provider none", "PreferredAuthentications publickey",
    "HostbasedAuthentication no", "GSSAPIAuthentication no", "ControlPath none",
  ]) {
    assert.ok(observed.config.split("\n").includes(option));
  }
  assert.doesNotMatch(observed.config, new RegExp(password));

  const remote = config.location;
  const site: Site = {
    siteId: "recovery-test", target, mode: "production", enabled: false, sourceCommit: "c".repeat(40),
    backup: { executable, location: remote },
  };
  const accounts: string[] = [];
  const scoped = backupForSite({
    site, directory: dir,
    credentials: {
      async get(account) { accounts.push(account); return password; },
      async set() { assert.fail("write credentials"); },
      async delete() { assert.fail("delete credentials"); },
    },
  });
  assert.deepEqual(await scoped.list(site.siteId), []);
  assert.deepEqual(accounts, ["backup:production:recovery-test"]);
  assert.notEqual(backupAccount({ ...site, mode: "rehearsal" }), backupAccount(site));
  const invalid = createBackup({ ...config, location: { ...remote, host: "archive.example.test;invalid" } }, path.join(dir, "state"));
  await assert.rejects(invalid.list("recovery-test"), { code: "BACKUP_CONFIG" });
  const wrongProfile = createBackup({ ...config, location: { ...remote, repositoryPath: "/backup/other" } }, path.join(dir, "state"));
  await assert.rejects(wrongProfile.list("recovery-test"), { code: "BACKUP_CONFIG" });
  const unsupported = createBackup({ ...config, location: {
    ...remote, profile: "other" as typeof remote.profile, repositoryPath: "/backup/other",
  } }, path.join(dir, "state"));
  await assert.rejects(unsupported.list("recovery-test"), { code: "BACKUP_CONFIG" });

  const input = await fixture(dir);
  const created = await createRecoveryPackage(input);
  await assert.rejects(backup.retryBackup({
    siteId: input.receipt.siteId, releaseId: release, requestId: "synthetic-in-production",
    recoveryDir: input.output, recoveryDigest: created.recoveryDigest,
  }), { code: "BACKUP_CONFLICT" });

  // A snapshot with live evidence still belongs to one specific Pages target.
  const foreign = await createRecoveryPackage({
    ...input, output: path.join(dir, "other-target"), warnings: [],
    deployment: { ...input.deployment, id: 1, runId: 1 },
    online: [
      ...input.online,
      ...Object.entries(input.hashes).filter(([name]) => name !== ".nojekyll")
        .map(([name, sha256]) => ({ route: "/" + name, status: 200 as const, sha256 })),
    ],
  });
  let credentialsRead = false;
  const archive = createBackup({ ...config, password: async () => { credentialsRead = true; return password; } },
    path.join(dir, "remote-state"));
  await assert.rejects(archive.retryBackup({
    siteId: foreign.receipt.siteId, releaseId: release, requestId: "foreign-target",
    recoveryDir: path.join(dir, "other-target"), recoveryDigest: foreign.recoveryDigest,
  }), { code: "BACKUP_CONFLICT" });
  assert.equal(credentialsRead, false);
});

test("维护入口保存私有演练配置，恢复核验公开有限摘要", async (t) => {
  const dir = await temporary(t);
  const repository = path.join(dir, "restic");
  await mkdir(repository);
  const filename = path.join(dir, "local-config.json");
  const site: Site = {
    siteId: "recovery-test", target, mode: "rehearsal", enabled: false, sourceCommit: "c".repeat(40),
  };
  const journal = new Journal(path.join(dir, "test.sqlite"));
  t.after(() => journal.close());
  journal.configure(site);
  const context = {
    site, directory: dir, journal,
    credentials: {
      async get() { assert.fail("read credentials during configuration"); },
      async set() { assert.fail("change credentials during configuration"); },
      async delete() { assert.fail("remove credentials during configuration"); },
    },
  };
  await writeFile(filename, JSON.stringify({ location: { kind: "local", path: repository }, password: "synthetic" }), { mode: 0o600 });
  await assert.rejects(backupCommand("configure", { config: filename }, context), { code: "BACKUP_CONFIG" });
  await writeFile(filename, JSON.stringify({ location: { kind: "local", path: repository } }));
  assert.deepEqual(await backupCommand("configure", { config: filename }, context), {
    state: "configured", siteId: site.siteId, mode: site.mode,
  });
  assert.equal(journal.site()?.backup?.location.kind, "local");
  const anotherRepository = path.join(dir, "other-restic");
  await mkdir(anotherRepository);
  await writeFile(filename, JSON.stringify({ location: { kind: "local", path: anotherRepository } }));
  await assert.rejects(backupCommand("configure", { config: filename }, context), { code: "BACKUP_CONFLICT" });
  assert.deepEqual(journal.site()?.backup?.location, { kind: "local", path: await realpath(repository) });
  assert.deepEqual(await backupCommand("retention", {}, context), { dryRun: true, keep: [], candidates: [] });
  assert.equal(journal.releases().length, 0);

  const input = await fixture(dir);
  const archived = await createRecoveryPackage(input);
  const inspected = await recoveryCommand("inspect", { from: input.output });
  assert.equal(inspected.recoveryDigest, archived.recoveryDigest);
  assert.equal(inspected.releaseId, release);
  assert.ok("rehearsal" in inspected && inspected.rehearsal);
  assert.ok(!Object.hasOwn(inspected, "receipt") && !Object.hasOwn(inspected, "evidence"));
  assert.equal(await recoveryCommand("verify", {
    from: input.output, digest: archived.recoveryDigest,
  }).then((value) => value.recoveryDigest), archived.recoveryDigest);
  await assert.rejects(recoveryCommand("verify", { from: input.output }), { code: "BACKUP_CONFLICT" });
  await assert.rejects(recoveryCommand("prepare", { from: input.output, out: dir, digest: archived.recoveryDigest }));
});

async function resticExecutable() {
  const command = process.env.BLOGSITE_TEST_RESTIC ?? "restic";
  try {
    await execute(command, ["version"]);
    return command;
  } catch {
    if (process.env.BLOGSITE_TEST_RESTIC) throw new Error("BLOGSITE_TEST_RESTIC 当前无法执行");
    return null;
  }
}

test("真实本机 restic 读回指定快照、导出、重复补传与缺失数据拒绝", { timeout: 120_000 }, async (t) => {
  const executable = await resticExecutable();
  if (!executable || !lockSupported) {
    t.skip("当前环境没有可用的 restic 或进程锁");
    return;
  }
  const dir = await temporary(t);
  const input = await fixture(dir);
  const ready = await createRecoveryPackage(input);
  const repo = path.join(dir, "restic-repo");
  const password = "synthetic-local-restic-test";
  await execute(executable, ["--no-cache", "init"], {
    cwd: dir,
    env: { PATH: process.env.PATH, RESTIC_PASSWORD: password, RESTIC_REPOSITORY: repo, HOME: dir },
  });
  const state = path.join(dir, "state");
  const backup = createBackup({ executable, location: { kind: "local", path: repo }, password: async () => password }, state);
  const request = {
    siteId: ready.receipt.siteId, releaseId: release, requestId: "backup-one",
    recoveryDir: input.output, recoveryDigest: ready.recoveryDigest,
  };
  assert.equal(await backup.status(request.siteId, release), null);
  await assert.rejects(access(state));
  await assert.rejects(backup.verify(request.siteId, "a".repeat(64)), { code: "BACKUP_MISSING" });
  const saved = await backup.retryBackup(request);
  assert.equal(saved.state, "saved");
  assert.equal(saved.recoveryDigest, request.recoveryDigest);
  assert.match(saved.snapshotId, /^[0-9a-f]{64}$/);
  assert.deepEqual(await backup.status(request.siteId, release), saved);
  assert.deepEqual(await backup.retryBackup(request), saved);
  const listed = await backup.list(request.siteId);
  assert.equal(listed.length, 1);
  assert.equal(listed[0].snapshotId, saved.snapshotId);
  assert.deepEqual(await backup.check(), { state: "checked" });
  const exported = path.join(dir, "exported");
  await backup.export(request.siteId, saved.snapshotId, exported, ready.recoveryDigest);
  await assert.rejects(backup.export(
    request.siteId, saved.snapshotId, path.join(repo, "must-not-export-here"), ready.recoveryDigest,
  ), { code: "BACKUP_CONFLICT" });
  assert.equal((await verifyRecoveryPackage(exported, ready.recoveryDigest)).receipt.releaseId, release);
  await assert.rejects(backup.verify(request.siteId, saved.snapshotId.slice(0, 8)), { code: "BACKUP_CONFLICT" });
  await assert.rejects(backup.verify(request.siteId, saved.snapshotId, "e".repeat(64)), { code: "BACKUP_CONFLICT" });

  const rescueConfig = path.join(dir, "rescue.json");
  await writeFile(rescueConfig, JSON.stringify({
    location: { kind: "local", path: repo }, ...(path.isAbsolute(executable) ? { executable } : {}),
  }), { mode: 0o600 });
  const newHome = path.join(dir, "fresh-home");
  await mkdir(newHome);
  const rescueOut = path.join(dir, "rescued");
  const oldInventory = (await inventory(repo)).artifactDigest;
  const cli = ["--import", "tsx", "publisher/cli.ts", "v2", "restore", "rescue",
    "--home", path.join(newHome, "publisher-state"), "--config", rescueConfig, "--mode", "rehearsal",
    "--snapshot", saved.snapshotId, "--out", rescueOut];
  const rescue = (site: string, digest: string) => spawnSync(process.execPath, [
    ...cli, "--site", site, "--digest", digest,
  ], { env: { PATH: process.env.PATH, HOME: newHome }, input: Buffer.from(password + "\n"), encoding: "utf8" });
  const wrongDigest = rescue(request.siteId, "0".repeat(64));
  assert.equal(wrongDigest.status, 1, wrongDigest.stdout);
  await assert.rejects(access(rescueOut));
  const escapedScope = rescue("other-site", ready.recoveryDigest);
  assert.equal(escapedScope.status, 1, escapedScope.stdout);
  await assert.rejects(access(rescueOut));
  const rescued = rescue(request.siteId, ready.recoveryDigest);
  assert.equal(rescued.status, 0, rescued.stdout);
  assert.equal(JSON.parse(rescued.stdout).snapshotId, saved.snapshotId);
  assert.doesNotMatch(rescued.stdout + rescued.stderr, new RegExp(password));
  assert.equal((await verifyRecoveryPackage(rescueOut, ready.recoveryDigest)).receipt.releaseId, release);
  assert.deepEqual(await readdir(newHome), []);
  assert.equal((await inventory(repo)).artifactDigest, oldInventory);

  const foreignDir = path.join(dir, "other-release");
  await mkdir(foreignDir);
  const foreign = await fixture(foreignDir, "d".repeat(40));
  const second = await createRecoveryPackage(foreign);
  await assert.rejects(backup.retryBackup({
    ...request, releaseId: second.receipt.releaseId, recoveryDir: foreign.output, recoveryDigest: second.recoveryDigest,
  }), { code: "BACKUP_CONFLICT" });

  const incomplete = path.join(dir, "incomplete");
  await mkdir(path.join(incomplete, "recovery"), { recursive: true });
  await writeFile(
    path.join(incomplete, "recovery/recovery.json"),
    await readFile(path.join(input.output, "recovery.json")),
  );
  const upload = await execute(executable, [
    "--no-cache", "--json", "backup", "--tag",
    ["blogsite-recovery-v1", "profile-test", "site-" + request.siteId,
      "release-" + second.receipt.releaseId, "digest-" + ready.recoveryDigest].join(","),
    "recovery",
  ], {
    cwd: incomplete,
    env: { PATH: process.env.PATH, RESTIC_PASSWORD: password, RESTIC_REPOSITORY: repo, HOME: dir },
  });
  const badSnapshot = upload.stdout.trim().split("\n").map((line) => JSON.parse(line))
    .find((entry) => entry.message_type === "summary").snapshot_id;
  await assert.rejects(backup.verify(request.siteId, badSnapshot, ready.recoveryDigest), { code: "BACKUP_INVALID" });
  await rm(path.join(repo, "data"), { recursive: true });
  await assert.rejects(backup.verify(request.siteId, saved.snapshotId), BackupError);
  await assert.rejects(backup.retryBackup({ ...request, requestId: "backup-corrupt" }), BackupError);
  assert.equal((await backup.status(request.siteId, release))?.state, "failed");
});

test("备份策略只切换异地传输，不改变发布授权、历史事实或目标", async t => {
  const directory = await temporary(t);
  const journal = new Journal(path.join(directory, "state.sqlite"));
  t.after(() => journal.close());
  const archive = await createRecoveryPackage(await fixture(directory));
  const { siteId } = archive.receipt;
  const base = archiveBase(archive);
  const archived = recoveredJob({ ...archive.receipt, backup: { local: "saved", ecs: "saved" } }, base, archive.build.sourceCommit);
  const configured: Site = { siteId, mode: "rehearsal", target, enabled: true, sourceCommit: archive.build.sourceCommit,
    backup: { executable: "/missing/restic", location: { kind: "local", path: path.join(directory, "absent") } } };
  journal.adopt(base, archived, configured);
  const noCredentials = async (): Promise<never> => assert.fail("no credential or network access");
  const env: Runtime = { site: configured, directory, journal, credentials: {
    get: noCredentials, set: noCredentials, delete: noCredentials
  }, stillAuthorized: noCredentials, delivery: noCredentials };
  const cmd = (action: string, args: Record<string, string> = {}) =>
    backupCommand(action, args, { ...env, site: journal.site()! });
  const expected = { repository: target.repository, "base-url": target.baseUrl };
  const prior = journal.find({ releaseId: release });
  const dir = path.join(directory, "backup-state", "test", siteId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const transfer = path.join(dir, release + ".json");
  const record = { releaseId: release, recoveryDigest: archive.recoveryDigest, snapshotId: "4".repeat(64) };
  await writeFile(transfer, JSON.stringify({ ...record, state: "pending" }), { mode: 0o600 });
  await assert.rejects(cmd("disable", expected), { code: "BACKUP_BUSY" });
  const saved = { ...record, state: "saved" };
  await writeFile(transfer, JSON.stringify(saved));
  await assert.rejects(cmd("disable", {}), { code: "BACKUP_CONFLICT" });
  await assert.rejects(cmd("disable", { ...expected, repository: "sample/wrong" }), { code: "TARGET_MISMATCH" });
  assert.equal(((await cmd("policy")) as { policy: string }).policy, "automatic");
  await cmd("disable", expected);
  await cmd("disable", expected);
  assert.equal(((await cmd("policy")) as { policy: string }).policy, "local-only");
  assert.equal(journal.site()!.enabled, true);
  assert.deepEqual(journal.site()!.pausedBackup, configured.backup);
  assert.equal(journal.site()!.backup, undefined);
  assert.deepEqual(journal.base(), base);
  assert.deepEqual(journal.find({ releaseId: release }), prior);
  assert.throws(() => journal.configure(configured), { code: "BACKUP_CONFLICT" });
  assert.deepEqual(await cmd("status", { release }), { releaseId: release, local: "saved", ecs: "saved", transfer: saved });
  for (const action of ["list", "retention", "check", "verify", "export"]) {
    await assert.rejects(cmd(action), { code: "BACKUP_DISABLED" });
  }
  await assert.rejects(backupRelease(env, release, "no-upload", "operator"), { code: "BACKUP_DISABLED" });
  assert.deepEqual(journal.find({ releaseId: release }), prior);
  await cmd("enable", expected);
  await cmd("enable", expected);
  assert.deepEqual(journal.site(), configured);
  assert.deepEqual(journal.find({ releaseId: release }), prior);
  await journal.useBackup(async () => {
    await assert.rejects(cmd("disable", expected), { code: "BACKUP_BUSY" });
    assert.deepEqual(journal.site(), configured);
  });
  await cmd("disable", expected);
  assert.equal(((await cmd("policy")) as { policy: string }).policy, "local-only");
});

test("异地传输交接与历史复核期间禁止停用，重启策略不能授权旧客户端追补", async t => {
  const directory = await temporary(t);
  const archive = await createRecoveryPackage(await fixture(directory));
  const { siteId } = archive.receipt;
  const base = archiveBase(archive);
  const site: Site = { siteId, mode: "rehearsal", target, enabled: true, sourceCommit: archive.build.sourceCommit,
    backup: { location: { kind: "local", path: directory } } };
  for (const ecs of ["pending", "saved", "notConfigured"] as const) {
    const journal = new Journal(":memory:");
    t.after(() => journal.close());
    const job = recoveredJob({ ...archive.receipt, backup: { local: "saved", ecs } }, base, site.sourceCommit);
    if (ecs === "notConfigured") job.view.allowedActions.push("retryBackup"); // historical Publisher
    journal.adopt(base, job, site);
    if (ecs === "pending") {
      await assert.rejects(journal.setBackupEnabled(false, async () => {}), { code: "BACKUP_BUSY" });
    } else if (ecs === "saved") {
      journal.claim(job.view.requestId, "verify");
      await assert.rejects(journal.setBackupEnabled(false, async () => {}), { code: "TARGET_BUSY" });
    } else {
      const paused = await journal.setBackupEnabled(false, async () => {});
      const forbidden = async (): Promise<never> => assert.fail("unexpected external action");
      const stale: Runtime = { directory, site: paused, journal, credentials: {
        get: forbidden, set: forbidden, delete: forbidden
      }, delivery: forbidden, stillAuthorized: forbidden };
      await journal.setBackupEnabled(true, async () => {});
      await assert.rejects(backupRelease(stale, release, "stale-client", "rpc"), { code: "BACKUP_NOT_ALLOWED" });
      await assert.rejects(backupRelease(stale, release, "bad.id", "operator"), { code: "BACKUP_CONFLICT" });
      assert.deepEqual(journal.find({ releaseId: release }), job);
      assert.equal((await journal.setBackupEnabled(false, async () => {})).enabled, true);
    }
  }
});
