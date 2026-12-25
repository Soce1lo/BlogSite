import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, cp, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { digestPattern, exists, fileHash, inside, loadManifest, manifestName, owned, verifyTree, verifyVersion, versionPattern }
  from "./install-integrity.mjs";

const launcher = `#!/bin/sh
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

async function secureDirectory(name, recursive = false) {
  await mkdir(name, { mode: 0o700, recursive }).catch((error) => {
    if (error.code !== "EEXIST") throw error;
  });
  const stat = await lstat(name);
  if (!stat.isDirectory() || !owned(stat)) throw new Error("安装目录或权限不符。");
}

async function publishTree(destination, stage, verify) {
  if (!(await exists(destination))) {
    const tmp = await mkdtemp(path.join(path.dirname(destination), ".stage-"));
    try {
      await stage(tmp);
      try {
        await rename(tmp, destination);
      } catch (error) {
        if (!["EEXIST", "ENOTEMPTY"].includes(error.code)) throw error;
      }
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }
  await verify(destination);
}

async function atomicWrite(name, contents, mode = 0o600) {
  const temp = name + "-" + randomUUID();
  try {
    await writeFile(temp, contents, { flag: "wx", mode });
    await rename(temp, name);
  } finally {
    await rm(temp, { force: true });
  }
}

async function checkLauncher(root) {
  const name = path.join(root, "bin", "blogsite");
  const stat = await lstat(name);
  if (!owned(stat) || !stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o100) === 0 ||
      await readFile(name, "utf8") !== launcher) {
    throw new Error("固定安装入口完整性核对失败。");
  }
}

async function checkKeychainHelper(root, runtime) {
  const fixed = path.join(root, "bin", "blogsite-keychain");
  const staged = path.join(runtime, "bin", "blogsite-keychain");
  const stat = await lstat(fixed);
  if (!owned(stat) || !stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o100) === 0 ||
      await fileHash(fixed) !== await fileHash(staged)) {
    throw new Error("钥匙串助手与该版本不一致。");
  }
}

async function install(bundle, root) {
  const manifest = await loadManifest(path.join(bundle, manifestName));
  const app = path.join(bundle, "app");
  const runtime = path.join(bundle, "runtime");
  const bundlePath = await realpath(bundle);
  if (inside(bundlePath, root) || inside(root, bundlePath)) throw new Error("离线包与安装目录不得重叠。");
  await verifyTree(app, manifest.appDigest);
  await verifyTree(runtime, manifest.runtimeDigest);
  await secureDirectory(root, true);
  root = await realpath(root);
  if (inside(bundlePath, root) || inside(root, bundlePath)) throw new Error("离线包与安装目录不得重叠。");
  for (const folder of ["bin", "runtimes", "versions"]) await secureDirectory(path.join(root, folder));
  const shared = path.join(root, "runtimes", manifest.runtimeDigest);
  const fixedHelper = path.join(root, "bin", "blogsite-keychain");
  if (!(await exists(fixedHelper))) {
    try {
      await copyFile(path.join(runtime, "bin", "blogsite-keychain"), fixedHelper, constants.COPYFILE_EXCL);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  await checkKeychainHelper(root, runtime);
  await publishTree(shared, async (temp) => {
    await cp(runtime, temp, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
    await verifyTree(temp, manifest.runtimeDigest);
  }, (dest) => verifyTree(dest, manifest.runtimeDigest));
  const installed = path.join(root, "versions", manifest.version);
  await publishTree(installed, async (temp) => {
    await cp(app, temp, { recursive: true, verbatimSymlinks: true });
    await verifyTree(temp, manifest.appDigest);
    await atomicWrite(path.join(temp, manifestName), JSON.stringify(manifest) + "\n");
    await symlink(path.relative(temp, path.join(shared, "node_modules")), path.join(temp, "node_modules"), "dir");
  }, async (dest) => {
    const previous = await loadManifest(path.join(dest, manifestName));
    if (previous.appDigest !== manifest.appDigest || previous.runtimeDigest !== manifest.runtimeDigest) {
      throw new Error("版本已存在且内容不同，请给离线包指定新版本。");
    }
    await verifyVersion(dest, manifest, false);
  });
  const entry = path.join(root, "bin", "blogsite");
  if (!(await exists(entry))) await atomicWrite(entry, launcher, 0o700);
  await checkLauncher(root);
  return { installed: manifest.version };
}

async function selection(root) {
  const ref = path.join(root, "current");
  const stat = await lstat(ref);
  if (!owned(stat) || !stat.isFile() || stat.nlink !== 1 || stat.size > 150) throw new Error("激活版本记录不符。");
  const [version, runtime, ...end] = (await readFile(ref, "utf8")).split("\n");
  if (!versionPattern.test(version) || !digestPattern.test(runtime) || end.length !== 1 || end[0] !== "") {
    throw new Error("激活版本记录不符。");
  }
  return { version, runtime };
}

async function installedVersion(root, version) {
  if (!versionPattern.test(version)) throw new Error("版本标签无效。");
  const dest = path.join(root, "versions", version);
  const manifest = await loadManifest(path.join(dest, manifestName));
  await verifyVersion(dest, manifest);
  await checkLauncher(root);
  await checkKeychainHelper(root, path.join(root, "runtimes", manifest.runtimeDigest));
  return manifest;
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { root: { type: "string" } } });
  const root = path.resolve(values.root ?? process.env.BLOGSITE_INSTALL_ROOT ?? path.join(homedir(), "Library/Application Support/BlogSite"));
  if (command === "add" && positionals.length === 1) return install(path.resolve(positionals[0]), root);
  if (command === "activate" && positionals.length === 1) {
    const manifest = await installedVersion(root, positionals[0]);
    await atomicWrite(path.join(root, "current"), manifest.version + "\n" + manifest.runtimeDigest + "\n");
    return { active: manifest.version };
  }
  if (command === "verify" && positionals.length <= 1) {
    if (positionals[0]) {
      const manifest = await installedVersion(root, positionals[0]);
      return { verified: manifest.version };
    }
    const current = await selection(root);
    const manifest = await installedVersion(root, current.version);
    if (current.runtime !== manifest.runtimeDigest) throw new Error("激活版本记录与安装清单不符。");
    return { verified: manifest.version, active: manifest.version };
  }
  throw new Error("请指定 add <离线包>、activate <版本> 或 verify [版本]，可加 --root <目录>。");
}

try {
  console.log(JSON.stringify(await main()));
} catch (error) {
  console.error(error instanceof Error && !("code" in error) ? error.message : "安装操作失败，请检查目录和权限。");
  process.exitCode = 1;
}
