import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, cp, link, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { manifestName, nodeVersion, privateRpcEntry, treeDigest } from "../publisher/v2/install-integrity.mjs";

const admin = fileURLToPath(new URL("../publisher/v2/install-admin.mjs", import.meta.url));
const integrity = fileURLToPath(new URL("../publisher/v2/install-integrity.mjs", import.meta.url));
const legacyLauncher = `#!/bin/sh
set -eu
umask 077
root=$(CDPATH='' cd -P -- "\${0%/*}/.." && pwd)
{
  IFS= read -r version
  IFS= read -r runtime
} < "$root/current"
case "$version" in ''|[!a-zA-Z0-9]*|*[!a-zA-Z0-9._-]*) exit 1 ;; esac
case "$runtime" in *[!0-9a-f]*) exit 1 ;; esac
[ "\${#runtime}" -eq 64 ] || exit 1
unset NODE_OPTIONS NODE_PATH ESBUILD_BINARY_PATH DYLD_INSERT_LIBRARIES DYLD_LIBRARY_PATH DYLD_FRAMEWORK_PATH
export BLOGSITE_INSTALL_ROOT="$root"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
if [ "\${1-}" = "install" ]; then
  shift
  exec "$root/runtimes/$runtime/bin/node" "$root/versions/$version/install-admin.mjs" "$@"
fi
exec "$root/runtimes/$runtime/bin/node" "$root/versions/$version/publisher/cli.mjs" "$@"
`;

async function fixtureBundle(temp, name, { version = name, formatVersion = 2, rpc = true, legacyRuntime = false } = {}) {
  const bundle = path.join(temp, name);
  const app = path.join(bundle, "app");
  const runtime = path.join(bundle, "runtime");
  await mkdir(path.join(app, "publisher"), { recursive: true, mode: 0o700 });
  await mkdir(path.join(runtime, "bin"), { recursive: true, mode: 0o700 });
  await mkdir(path.join(runtime, "node_modules"), { mode: 0o700 });
  await writeFile(path.join(app, "publisher/cli.mjs"), `
console.log(JSON.stringify({
  bundle: ${JSON.stringify(name)},
  entry: process.argv[1].split("/").at(-1),
  args: process.argv.slice(2),
  root: process.env.BLOGSITE_INSTALL_ROOT,
}));
`);
  if (rpc) await writeFile(path.join(app, privateRpcEntry), 'import "./cli.mjs";\n');
  await cp(admin, path.join(app, "install-admin.mjs"));
  await cp(integrity, path.join(app, "install-integrity.mjs"));
  const escapedNode = "'" + process.execPath.replaceAll("'", "'\\''") + "'";
  await writeFile(path.join(runtime, "bin/node"), legacyRuntime
    ? "#!/bin/sh\nprintf 'legacy runtime started\\n' >&2\nexit 73\n"
    : '#!/bin/sh\nexec ' + escapedNode + ' "$@"\n', { mode: 0o700 });
  const manifest = {
    formatVersion, version, platform: process.platform, arch: process.arch, node: nodeVersion,
    appDigest: await treeDigest(app), runtimeDigest: await treeDigest(runtime),
  };
  await writeFile(path.join(bundle, manifestName), JSON.stringify(manifest) + "\n", { mode: 0o600 });
  return { bundle, app, runtime, manifest };
}

async function setup(t) {
  const temp = await mkdtemp(path.join(await realpath(tmpdir()), "blogsite-install-admin-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const root = path.join(temp, "isolated install");
  const rpcEntry = path.join(root, "bin/blogsite-rpc");
  const current = path.join(root, "current");
  const env = { HOME: temp, PATH: "/usr/bin:/bin" };
  const run = (file, args) => spawnSync(file, args, { cwd: temp, env, encoding: "utf8", timeout: 10_000 });
  const manage = (...args) => run(process.execPath, [admin, ...args, "--root", root]);
  const launch = (...args) => run(rpcEntry, args);
  const launchAdmin = (...args) => run(path.join(root, "bin/blogsite"), args);
  return { temp, root, current, rpcEntry, manage, launch, launchAdmin, run };
}

function success(result) {
  assert.equal(result.status, 0, result.stderr || String(result.error));
  return JSON.parse(result.stdout);
}

function rejected(result, message) {
  assert.equal(result.status, 1, result.stderr || String(result.error));
  if (message) assert.match(result.stderr, message);
  else assert.equal(result.stderr, "");
}

test("新版离线安装、固定入口、内容冲突和版本回滚", async (t) => {
  const { temp, root, current, rpcEntry, manage, launch, launchAdmin } = await setup(t);
  const first = await fixtureBundle(temp, "first");
  const second = await fixtureBundle(temp, "second");
  const conflict = await fixtureBundle(temp, "conflict", { version: "first" });

  assert.deepEqual(success(manage("add", first.bundle)), { installed: "first" });
  assert.deepEqual(success(manage("add", first.bundle)), { installed: "first" });
  await assert.rejects(lstat(current), { code: "ENOENT" });
  assert.equal((await lstat(rpcEntry)).mode & 0o777, 0o700);
  assert.deepEqual(success(manage("activate", "first")), { active: "first" });
  assert.deepEqual(success(launch("rpc")), { bundle: "first", entry: "private-rpc.mjs", args: ["rpc"], root });
  assert.deepEqual(success(launchAdmin("describe")),
    { bundle: "first", entry: "cli.mjs", args: ["describe"], root });
  assert.deepEqual(success(launchAdmin("install", "verify")), { active: "first", verified: "first" });
  for (const args of [[], ["describe"], ["_publisher-task"], ["rpc", "--home", temp]]) rejected(launch(...args));
  rejected(manage("add", conflict.bundle), /内容不同/u);
  assert.deepEqual(success(manage("verify")), { active: "first", verified: "first" });

  assert.deepEqual(success(manage("add", second.bundle)), { installed: "second" });
  assert.deepEqual(success(manage("activate", "second")), { active: "second" });
  assert.equal(success(launch("rpc")).bundle, "second");
  assert.deepEqual(success(manage("activate", "first")), { active: "first" });
  const secondEntry = path.join(root, "versions/second", privateRpcEntry);
  await chmod(secondEntry, (await lstat(secondEntry)).mode ^ 0o100);
  rejected(manage("activate", "second"), /核对失败/u);
  assert.deepEqual(success(manage("verify")), { active: "first", verified: "first" });
  assert.equal(success(launch("rpc")).bundle, "first");
});

test("升级只替换完整匹配的旧管理入口，两个入口在新版激活前均拒绝运行", async (t) => {
  const { temp, root, current, rpcEntry, manage, launch, launchAdmin } = await setup(t);
  const old = await fixtureBundle(temp, "old", { formatVersion: 1, rpc: false });
  const next = await fixtureBundle(temp, "next");
  const oldRuntime = path.join(root, "runtimes", old.manifest.runtimeDigest);
  const oldVersion = path.join(root, "versions/old");
  await mkdir(path.join(root, "bin"), { recursive: true, mode: 0o700 });
  await mkdir(path.dirname(oldRuntime), { recursive: true, mode: 0o700 });
  await mkdir(path.dirname(oldVersion), { recursive: true, mode: 0o700 });
  await cp(old.runtime, oldRuntime, { recursive: true });
  await cp(old.app, oldVersion, { recursive: true });
  await symlink(path.relative(oldVersion, path.join(oldRuntime, "node_modules")), path.join(oldVersion, "node_modules"));
  await writeFile(path.join(oldVersion, manifestName), JSON.stringify(old.manifest) + "\n");
  const oldLauncher = path.join(root, "bin/blogsite");
  const oldHelper = path.join(root, "bin/blogsite-keychain");
  const oldSelection = "old\n" + old.manifest.runtimeDigest + "\n";
  await writeFile(oldLauncher, legacyLauncher, { mode: 0o700 });
  await symlink("unused-legacy-helper", oldHelper);
  await writeFile(current, oldSelection);
  const legacyInode = (await lstat(oldLauncher)).ino;

  rejected(manage("add", old.bundle), /新版离线包/u);
  await chmod(oldLauncher, 0o755);
  rejected(manage("add", next.bundle), /固定安装入口/u);
  await chmod(oldLauncher, 0o700);
  await link(oldLauncher, oldLauncher + "-alias");
  rejected(manage("add", next.bundle), /固定安装入口/u);
  await rm(oldLauncher + "-alias");
  await writeFile(oldLauncher, legacyLauncher + "\n");
  rejected(manage("add", next.bundle), /固定安装入口/u);
  await writeFile(oldLauncher, legacyLauncher);
  assert.equal((await lstat(oldLauncher)).ino, legacyInode);

  assert.deepEqual(success(manage("add", next.bundle)), { installed: "next" });
  assert.notEqual((await lstat(oldLauncher)).ino, legacyInode);
  assert.notEqual(await readFile(oldLauncher, "utf8"), legacyLauncher);
  assert.equal((await lstat(oldLauncher)).mode & 0o7777, 0o700);
  assert.equal((await lstat(oldHelper)).isSymbolicLink(), true);
  assert.equal(await readFile(current, "utf8"), oldSelection);
  rejected(launch("rpc"));
  rejected(launchAdmin("describe"));
  rejected(launchAdmin("install", "verify"));
  await writeFile(path.join(oldVersion, privateRpcEntry), 'import "./cli.mjs";\n');
  await writeFile(path.join(oldVersion, manifestName),
    JSON.stringify({ ...old.manifest, unused: { formatVersion: 2 } }) + "\n");
  rejected(launch("rpc"));
  rejected(launchAdmin("describe"));

  assert.deepEqual(success(manage("activate", "next")), { active: "next" });
  assert.equal(success(launch("rpc")).bundle, "next");
  rejected(manage("activate", "old"), /新版离线包/u);
  assert.equal(success(launch("rpc")).bundle, "next");

  await rm(rpcEntry);
  await symlink(oldLauncher, rpcEntry);
  rejected(manage("add", next.bundle), /固定安装入口/u);
  assert.equal((await lstat(rpcEntry)).isSymbolicLink(), true);
});

test("两个固定入口在清单字段伪装、缺少 RPC 入口或运行时改动时拒绝启动", async (t) => {
  const { temp, root, current, manage, launch, launchAdmin } = await setup(t);
  const active = await fixtureBundle(temp, "active");
  const alternate = await fixtureBundle(temp, "alternate", { legacyRuntime: true });
  assert.deepEqual(success(manage("add", active.bundle)), { installed: "active" });
  assert.deepEqual(success(manage("activate", "active")), { active: "active" });

  const app = path.join(root, "versions/active");
  const manifest = path.join(app, manifestName);
  const expected = await readFile(manifest, "utf8");
  const disagreeing = [
    JSON.stringify({ ...active.manifest, version: "another", copy: { version: "active" } }) + "\n",
    JSON.stringify({
      ...active.manifest, runtimeDigest: alternate.manifest.runtimeDigest,
      copy: { runtimeDigest: active.manifest.runtimeDigest },
    }) + "\n",
    expected.replace('{"formatVersion":2', '{"formatVersion":1,"formatVersion":2'),
  ];
  for (const raw of disagreeing) {
    await writeFile(manifest, raw);
    rejected(launch("rpc"));
    rejected(launchAdmin("describe"));
  }
  await writeFile(manifest, expected);
  await rm(path.join(app, privateRpcEntry));
  rejected(launch("rpc"));
  rejected(launchAdmin("describe"));
  await cp(path.join(active.app, privateRpcEntry), path.join(app, privateRpcEntry));

  const alternateRuntime = path.join(root, "runtimes", alternate.manifest.runtimeDigest);
  await cp(alternate.runtime, alternateRuntime, { recursive: true });
  await writeFile(current, "active\n" + alternate.manifest.runtimeDigest + "\n");
  rejected(launch("rpc"));
  rejected(launchAdmin("describe"));
});

test("新版清单也必须包含 RPC 入口才能安装", async (t) => {
  const { temp, root, manage } = await setup(t);
  const missing = await fixtureBundle(temp, "missing", { rpc: false });
  rejected(manage("add", missing.bundle), /入口缺失/u);
  await assert.rejects(lstat(root), { code: "ENOENT" });
});

test("同格式但预检代码变化时保留现有安装，新包只在独立根验收", async t => {
  const { temp, root, current, rpcEntry, manage, launch, launchAdmin, run } = await setup(t);
  const first = await fixtureBundle(temp, "original");
  const next = await fixtureBundle(temp, "revised");
  success(manage("add", first.bundle));
  success(manage("activate", "original"));
  const initial = await Promise.all([current, rpcEntry].map(file => readFile(file)));
  const changed = path.join(next.app, "install-integrity.mjs");
  await writeFile(changed, (await readFile(changed, "utf8")) + "\n// revised preflight\n");
  const manifest = { ...next.manifest, appDigest: await treeDigest(next.app) };
  await writeFile(path.join(next.bundle, manifestName), JSON.stringify(manifest) + "\n");
  const add = dest => run(process.execPath, [path.join(next.app, "install-admin.mjs"),
    "add", next.bundle, "--root", dest]);
  rejected(add(root), /固定安装入口/u);
  rejected(launchAdmin("install", "add", next.bundle), /预检代码/u);
  const other = path.join(temp, "separate");
  assert.deepEqual(success(add(other)), { installed: "revised" });
  // Model an already staged, individually valid version in a shared root.
  await cp(path.join(other, "versions/revised"), path.join(root, "versions/revised"),
    { recursive: true, verbatimSymlinks: true });
  for (const command of ["verify", "activate"]) {
    rejected(launchAdmin("install", command, "revised"), /预检代码/u);
  }
  assert.deepEqual(await Promise.all([current, rpcEntry].map(file => readFile(file))), initial);
  assert.equal(success(launch("rpc")).bundle, "original");
});
