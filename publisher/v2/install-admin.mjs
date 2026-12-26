import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { cp, link, lstat, mkdir, mkdtemp, open, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  exists, fileHash, inside, loadManifest, manifestName, owned, privateRpcEntry, selection,
  verifyAppEntries, verifyRuntime, verifyTree, verifyVersion, versionPattern,
} from "./install-integrity.mjs";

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

// The launcher must parse the selected manifest before loading any installed application module.
const integritySource = await readFile(new URL("./install-integrity.mjs", import.meta.url), "utf8");
const preflight = integritySource + '\ntry { await verifyLaunchSelection(...process.argv.slice(1)); } catch { process.exitCode = 1; }\n';
const shellPreflight = "'" + preflight.replaceAll("'", "'\\''") + "'";

function launcher(nodeHash, rpc) {
  return `#!/bin/sh
set -eu
umask 077
${rpc ? '[ "$#" -eq 1 ] && [ "$1" = rpc ] || exit 1\n' : ""}unset NODE_OPTIONS NODE_PATH ESBUILD_BINARY_PATH DYLD_INSERT_LIBRARIES DYLD_LIBRARY_PATH DYLD_FRAMEWORK_PATH DYLD_FALLBACK_LIBRARY_PATH DYLD_FALLBACK_FRAMEWORK_PATH
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
root=$(CDPATH='' cd -P -- "\${0%/*}/.." && pwd)
current="$root/current"
[ -f "$current" ] && [ ! -L "$current" ] && [ -O "$current" ] || exit 1
{
  IFS= read -r version
  IFS= read -r runtime
} < "$current"
case "$version" in ''|[!a-zA-Z0-9]*|*[!a-zA-Z0-9._-]*) exit 1 ;; esac
case "$runtime" in *[!0-9a-f]*) exit 1 ;; esac
[ "\${#version}" -le 80 ] && [ "\${#runtime}" -eq 64 ] || exit 1
app="$root/versions/$version"
engine="$root/runtimes/$runtime"
node="$engine/bin/node"
attributes() {
  ${process.platform === "darwin" ? "/usr/bin/stat -f '%Lp:%l'" : "/usr/bin/stat -c '%a:%h'"} "$1"
}
for directory in "$root" "$root/bin" "$root/versions" "$app" "$root/runtimes" "$engine" "$engine/bin"; do
  [ -d "$directory" ] && [ ! -L "$directory" ] && [ -O "$directory" ] || exit 1
  mode=$(attributes "$directory")
  case "$mode" in [1357][0145][0145]:*) ;; *) exit 1 ;; esac
done
[ -f "$node" ] && [ ! -L "$node" ] && [ -O "$node" ] && [ -x "$node" ] || exit 1
mode=$(attributes "$node")
case "$mode" in [1357][0145][0145]:1) ;; *) exit 1 ;; esac
actual=$(/usr/bin/env -i PATH=/usr/bin:/bin /usr/bin/shasum -a 256 < "$node")
[ "\${actual%% *}" = "${nodeHash}" ] || exit 1
/usr/bin/env -i PATH=/usr/bin:/bin "$node" --input-type=module -e ${shellPreflight} "$root" "$version" "$runtime"
export BLOGSITE_INSTALL_ROOT="$root"
${rpc ? `exec "$node" "$app/${privateRpcEntry}" rpc
` : `if [ "\${1-}" = "install" ]; then
  shift
  exec "$node" "$app/install-admin.mjs" "$@"
fi
exec "$node" "$app/publisher/cli.mjs" "$@"
`}`;
}

async function checkPreflight(app) {
  // Even the installed manager can add a different, internally consistent
  // bundle. Its preflight must match the one embedded in both fixed entries.
  const file = path.join(app, "install-integrity.mjs");
  const stat = await lstat(file);
  if (stat.size !== Buffer.byteLength(integritySource) || await readFile(file, "utf8") !== integritySource) {
    throw new Error("预检代码与固定入口不兼容，请使用已核验的独立安装根。");
  }
}

async function installLaunchers(runtime) {
  const nodeHash = await fileHash(path.join(runtime, "bin/node"));
  return { blogsite: launcher(nodeHash, false), "blogsite-rpc": launcher(nodeHash, true) };
}

const installDirectories = ["bin", "runtimes", "versions"];

async function checkDirectory(name) {
  const stat = await lstat(name);
  if (!stat.isDirectory() || !owned(stat)) throw new Error("安装目录或权限不符。");
}

async function secureDirectory(name, recursive = false) {
  await mkdir(name, { mode: 0o700, recursive }).catch((error) => {
    if (error.code !== "EEXIST") throw error;
  });
  await checkDirectory(name);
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

async function launcherState(name, contents, allowLegacy = false) {
  const failure = () => new Error("固定安装入口完整性核对失败。");
  const file = await open(name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error) => {
    if (error.code !== "ENOENT") throw failure();
  });
  if (!file) return undefined;
  try {
    const stat = await file.stat();
    if (!owned(stat) || !stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o7777) !== 0o700) throw failure();
    const expected = Buffer.from(contents);
    const legacy = allowLegacy ? Buffer.from(legacyLauncher) : undefined;
    if (stat.size !== expected.length && stat.size !== legacy?.length) throw failure();
    const actual = await file.readFile();
    if (actual.equals(expected)) return "current";
    if (legacy && actual.equals(legacy)) return "legacy";
    throw failure();
  } finally {
    await file.close();
  }
}

async function ensureLauncher(name, contents, allowLegacy) {
  if (await launcherState(name, contents, allowLegacy) === "current") return;
  const temp = name + "-" + randomUUID();
  try {
    await writeFile(temp, contents, { flag: "wx", mode: 0o700 });
    const state = await launcherState(name, contents, allowLegacy);
    if (state === "legacy") await rename(temp, name);
    else if (!state) {
      await link(temp, name).catch((error) => {
        if (error.code !== "EEXIST") throw error;
      });
    }
  } finally {
    await rm(temp, { force: true });
  }
  if (await launcherState(name, contents) !== "current") throw new Error("固定安装入口缺失。");
}

async function install(bundle, root) {
  const manifest = await loadManifest(path.join(bundle, manifestName));
  const app = path.join(bundle, "app");
  const runtime = path.join(bundle, "runtime");
  const bundlePath = await realpath(bundle);
  if (inside(bundlePath, root) || inside(root, bundlePath)) throw new Error("离线包与安装目录不得重叠。");
  await verifyTree(app, manifest.appDigest);
  await verifyAppEntries(app);
  await checkPreflight(app);
  await verifyRuntime(runtime, manifest.runtimeDigest);
  await secureDirectory(root, true);
  root = await realpath(root);
  if (inside(bundlePath, root) || inside(root, bundlePath)) throw new Error("离线包与安装目录不得重叠。");
  for (const folder of installDirectories) await secureDirectory(path.join(root, folder));
  const launchers = await installLaunchers(runtime);
  for (const [file, contents] of Object.entries(launchers)) {
    await launcherState(path.join(root, "bin", file), contents, file === "blogsite");
  }
  const shared = path.join(root, "runtimes", manifest.runtimeDigest);
  await publishTree(shared, async (temp) => {
    await cp(runtime, temp, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
    await verifyRuntime(temp, manifest.runtimeDigest);
  }, (dest) => verifyRuntime(dest, manifest.runtimeDigest));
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
  for (const [file, contents] of Object.entries(launchers)) {
    await ensureLauncher(path.join(root, "bin", file), contents, file === "blogsite");
  }
  return { installed: manifest.version };
}

async function installedVersion(root, version) {
  if (!versionPattern.test(version)) throw new Error("版本标签无效。");
  await checkDirectory(root);
  for (const folder of installDirectories) await checkDirectory(path.join(root, folder));
  const dest = path.join(root, "versions", version);
  const manifest = await loadManifest(path.join(dest, manifestName));
  await verifyVersion(dest, manifest);
  await checkPreflight(dest);
  const launchers = await installLaunchers(path.join(root, "runtimes", manifest.runtimeDigest));
  for (const [file, contents] of Object.entries(launchers)) {
    if (await launcherState(path.join(root, "bin", file), contents) !== "current") {
      throw new Error("固定安装入口缺失。");
    }
  }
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
