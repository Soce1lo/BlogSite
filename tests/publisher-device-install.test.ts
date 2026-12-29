import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../", import.meta.url));

test("macOS 离线安装、独立运行、共用运行时、回滚和完整性核对", {
  skip: process.platform !== "darwin" || process.env.BLOGSITE_TEST_INSTALL !== "1",
  timeout: 180_000,
}, async (t) => {
  const temp = await mkdtemp(path.join(tmpdir(), "blogsite-install-test-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const home = path.join(temp, "home");
  const root = path.join(home, "Library/Application Support/BlogSite");
  const entry = path.join(root, "bin", "blogsite");
  const rpcEntry = path.join(root, "bin", "blogsite-rpc");
  const firstBundle = path.join(temp, "first-bundle");
  const secondBundle = path.join(temp, "second-bundle");
  const environment = {
    PATH: "/usr/bin:/bin",
    HOME: home,
    TMPDIR: temp,
    HTTP_PROXY: "http://127.0.0.1:9",
    HTTPS_PROXY: "http://127.0.0.1:9",
    http_proxy: "http://127.0.0.1:9",
    https_proxy: "http://127.0.0.1:9",
  };
  const call = (bin: string, args: string[]) => JSON.parse(execFileSync(bin, args, {
    cwd: temp, env: environment, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }));
  const pack = (version: string, dest: string) =>
    execFileSync(process.execPath, ["publisher/install.mjs", "pack", version, dest], {
      cwd: source, env: { ...environment, HOME: temp }, stdio: ["ignore", "pipe", "pipe"],
    });

  pack("fixture-1", firstBundle);
  assert.deepEqual((await readdir(firstBundle)).sort(), [".installation.json", "app", "install", "runtime"]);
  assert.deepEqual(await readdir(path.join(firstBundle, "runtime", "bin")), ["node"]);
  const nested = path.join(firstBundle, "runtime", "node_modules", "playwright-core", "node_modules");
  const children = await readdir(nested).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (children) assert.ok(children.length > 0 && !children.includes(".bin"));
  assert.deepEqual(call(path.join(firstBundle, "install"), ["add"]), { installed: "fixture-1" });
  await assert.rejects(lstat(path.join(root, "current")), { code: "ENOENT" });
  assert.deepEqual(call(path.join(firstBundle, "install"), ["activate", "fixture-1"]), { active: "fixture-1" });
  await rename(firstBundle, firstBundle + "-moved");
  for (const launcher of [entry, rpcEntry]) {
    const stat = await lstat(launcher);
    assert.equal(stat.isFile(), true);
    assert.equal(stat.nlink, 1);
    assert.equal(stat.mode & 0o777, 0o700);
  }
  const describe = spawnSync(rpcEntry, ["rpc"], {
    cwd: temp, env: environment, encoding: "utf8", timeout: 15_000,
    input: JSON.stringify({ protocolVersion: 2, operation: "describe" }) + "\n",
  });
  assert.equal(describe.status, 0);
  assert.equal(JSON.parse(describe.stdout).paired, false);
  assert.deepEqual(JSON.parse(describe.stdout).sites, []);
  const compiled = path.join(root, "versions", "fixture-1");
  assert.equal(await readFile(path.join(compiled, "publisher/private-rpc.mjs"), "utf8"), 'import "./cli.mjs";\n');
  const app = await readFile(path.join(compiled, "publisher/cli.mjs"), "utf8");
  assert.doesNotMatch(app, /gh auth|\["auth","token"\]|\b(?:GH_TOKEN|GITHUB_TOKEN)\b/u);
  assert.doesNotMatch(app, /SecItem(?:Add|CopyMatching)|blogsite-keychain|git-credential[ "]+get|\/bin\/gh\b/u);
  const installed = JSON.parse(await readFile(path.join(compiled, ".installation.json"), "utf8"));
  assert.equal(installed.formatVersion, 2);
  const buildIdentity = JSON.parse(await readFile(path.join(compiled, ".build-identity.json"), "utf8"));
  assert.deepEqual(buildIdentity, { publisherVersion: installed.publisherVersion, sourceCommit: installed.sourceCommit });
  assert.match(buildIdentity.publisherVersion, /^[0-9]/u);
  if (buildIdentity.sourceCommit !== null) assert.match(buildIdentity.sourceCommit, /^[a-f0-9]{40}$/u);
  assert.equal(call(entry, ["describe"]).quartzVersion, "5.5.0");
  assert.deepEqual(call(entry, ["install", "verify"]), { active: "fixture-1", verified: "fixture-1" });
  const [runtime] = await readdir(path.join(root, "runtimes"));
  const installedNode = path.join(root, "runtimes", runtime, "bin", "node");
  const sqlite = call(installedNode, ["--disable-warning=ExperimentalWarning", "-e", `
    const { DatabaseSync } = require("node:sqlite");
    const ledger = new DatabaseSync(":memory:");
    ledger.exec("CREATE TABLE jobs (site TEXT); INSERT INTO jobs VALUES ('fixture');");
    process.stdout.write(JSON.stringify({ node: process.versions.node, ...ledger.prepare("SELECT site FROM jobs").get() }));
    ledger.close();
  `]);
  assert.deepEqual(sqlite, { node: "22.23.1", site: "fixture" });

  const fixture = path.join(temp, "snapshot");
  await mkdir(fixture);
  const snapshot = JSON.stringify({
    snapshotVersion: 1,
    siteId: "fixture",
    baseRelease: "base",
    target: { repository: "example/fictional", branch: "gh-pages", baseUrl: "https://example.invalid/fictional/" },
    pages: [],
    directories: [],
    retiredRoutes: [],
  });
  await writeFile(path.join(fixture, "snapshot.json"), snapshot);
  const state = path.join(temp, "state");
  const manifest = createHash("sha256").update(snapshot).digest("hex");
  assert.equal(call(entry, ["import", "--state", state, "--snapshot", fixture, "--sha256", manifest]).state, "empty");
  const plan = call(entry, ["plan", "--state", state, "--site-only"]);
  const built = call(entry, ["build", "--state", state, "--plan", plan.planId, "--input-digest", plan.inputDigest]);
  assert.equal(built.checks.routes > 0, true);
  const bundleScript = await readFile(path.join(compiled, "publisher/site/client.js"));
  const deliveredScript = await readFile(path.join(state, plan.planId, "build/public/static/blogsite.js"));
  assert.equal(createHash("sha256").update(deliveredScript).digest("hex"),
    createHash("sha256").update(bundleScript).digest("hex"));

  const next = call(entry, ["plan", "--state", state, "--site-only"]);
  const buildNext = () => call(entry, ["build", "--state", state, "--plan", next.planId, "--input-digest", next.inputDigest]);
  const sharedCss = path.join(root, "runtimes", runtime, "node_modules/katex/dist/katex.min.css");
  const css = await readFile(sharedCss);
  const changedCss = Buffer.from(css);
  changedCss[0] ^= 1;
  await writeFile(sharedCss, changedCss);
  try {
    assert.throws(buildNext, (error) => {
      const result = error as { status: number; stderr: string };
      return result.status === 1 && result.stderr.split("\n").some((line) =>
        line.startsWith("{") && JSON.parse(line).code === "SOURCE_CHANGED");
    });
  } finally {
    await writeFile(sharedCss, css);
  }
  assert.equal(buildNext().artifactDigest, built.artifactDigest);

  pack("fixture-2", secondBundle);
  assert.deepEqual(call(entry, ["install", "add", secondBundle]), { installed: "fixture-2" });
  assert.equal((await readdir(path.join(root, "runtimes"))).length, 1);
  assert.deepEqual((await readdir(path.join(root, "versions"))).sort(), ["fixture-1", "fixture-2"]);
  assert.deepEqual(call(entry, ["install", "activate", "fixture-2"]), { active: "fixture-2" });
  assert.deepEqual(call(entry, ["install", "activate", "fixture-1"]), { active: "fixture-1" });
  const changed = path.join(root, "versions", "fixture-2", "public", "favicon.svg");
  const bytes = await readFile(changed);
  await writeFile(changed, Buffer.concat([bytes, Buffer.from("\n")]));
  assert.throws(() => call(entry, ["install", "activate", "fixture-2"]), { status: 1 });
  assert.deepEqual(call(entry, ["install", "verify"]), { active: "fixture-1", verified: "fixture-1" });
});
