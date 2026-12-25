import { execFileSync } from "node:child_process";
import { cp, lstat, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import {
  buildIdentityName, exists, fileHash, inside, manifestName, nodeVersion, publisherVersionPattern,
  sourceCommitPattern, treeDigest, versionPattern,
} from "./v2/install-integrity.mjs";
import pin from "./quartz-version.json" with { type: "json" };
import packageInfo from "../package.json" with { type: "json" };

const root = fileURLToPath(new URL("../", import.meta.url));
const quartz = path.join(root, "node_modules/.cache/blogsite-quartz-" + pin.version);
const require = createRequire(import.meta.url);
const excludedDirectory = new Set([".git", ".github", ".bin", "test", "tests", "__tests__", "__fixtures__"]);
const excludedFile = /(?:^(?:\.DS_Store|\.env(?:\..+)?|\.npmrc)$|\.(?:map|log)$|\.(?:test|spec)\.[^/]+$)/u;
const included = (name) => !excludedDirectory.has(path.basename(name)) && !excludedFile.test(path.basename(name));
const siteResources = [
  "publisher/site/quartz.config.yaml", "publisher/site/theme.css",
  "src/styles/tokens.css", "src/styles/giscus.css", "public/favicon.svg",
  "deploy/microlight/site/site-mark.png", "deploy/microlight/site/site-og.png",
];

function cleanSourceCommit() {
  const git = (args) => execFileSync("/usr/bin/git", ["--no-optional-locks", ...args], {
    cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: "/usr/bin:/bin", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_GLOBAL: "/dev/null" },
  }).trim();
  try {
    const head = git(["rev-parse", "--verify", "HEAD"]);
    const changes = git(["status", "--porcelain=v1", "--untracked-files=all", "--",
      "publisher", "scripts/utils", "src/lib", "src/scripts", "src/data", "contracts/publishing",
      "package.json", "pnpm-lock.yaml", "tsconfig.json", ...siteResources]);
    return sourceCommitPattern.test(head) && !changes ? head : null;
  } catch {
    return null;
  }
}

async function copy(from, to, filter = included) {
  const stat = await lstat(from);
  if (stat.isSymbolicLink()) throw new Error("运行环境包含未声明的源链接。");
  await mkdir(path.dirname(to), { recursive: true });
  await cp(from, to, { recursive: true, verbatimSymlinks: true, filter });
}

async function installedNpmPackage(name) {
  const self = require.resolve(name + "/package.json");
  return path.dirname(self);
}

async function copyQuartz(runtimeModules) {
  if ((await readFile(path.join(quartz, ".installed"), "utf8")) !== pin.archiveSha256) {
    throw new Error("请先准备锁定的 Quartz 运行环境。");
  }
  const quartzPackage = JSON.parse(await readFile(path.join(quartz, "package.json"), "utf8"));
  const lock = JSON.parse(await readFile(path.join(quartz, "package-lock.json"), "utf8"));
  if (lock.version !== pin.version || quartzPackage.version !== pin.version || lock.lockfileVersion !== 3) {
    throw new Error("Quartz 版本与锁文件不一致。");
  }
  const engine = path.join(runtimeModules, ".cache", "blogsite-quartz-" + pin.version);
  for (const name of [".installed", "LICENSE.txt", "package.json", "package-lock.json", "quartz.ts", "tsconfig.json", "quartz"]) {
    await copy(path.join(quartz, name), path.join(engine, name));
  }
  const esbuildNatives = "@esbuild/" + process.platform + "-" + process.arch;
  const selectedDev = new Set(["node_modules/esbuild", "node_modules/" + esbuildNatives]);
  const allowed = new Set();
  for (const [ref, metadata] of Object.entries(lock.packages)) {
    if (!ref.startsWith("node_modules/") || (metadata.dev && !selectedDev.has(ref))) continue;
    if (!inside(quartz, path.resolve(quartz, ref)) ||
        (metadata.os && !metadata.os.includes(process.platform)) ||
        (metadata.cpu && !metadata.cpu.includes(process.arch))) continue;
    const from = path.join(quartz, ref);
    if (metadata.optional && !(await exists(from))) continue;
    const pkg = JSON.parse(await readFile(path.join(from, "package.json"), "utf8"));
    if (pkg.version !== metadata.version || metadata.link) throw new Error("Quartz 依赖与上游锁文件不一致。");
    allowed.add(ref);
  }
  if (!allowed.has("node_modules/" + esbuildNatives)) throw new Error("缺少适用于当前架构的 Quartz esbuild。");
  const lockedFilter = (name) => {
    const ref = path.relative(quartz, name);
    return included(name) && (!Object.hasOwn(lock.packages, ref) || allowed.has(ref));
  };
  for (const ref of allowed) {
    if (ref.slice("node_modules/".length).includes("/node_modules/")) continue;
    const from = path.join(quartz, ref);
    const to = path.join(runtimeModules, ref.slice("node_modules/".length));
    await copy(from, to, lockedFilter);
  }
  await symlink(path.relative(engine, runtimeModules), path.join(engine, "node_modules"), "dir");
}

async function pack(version, output) {
  if (process.platform !== "darwin" || !["arm64", "x64"].includes(process.arch) ||
      process.versions.node !== nodeVersion) {
    throw new Error("请在对应架构的 macOS 使用 Node " + nodeVersion + " 打包。");
  }
  const deps = execFileSync("/usr/bin/otool", ["-L", process.execPath], { encoding: "utf8" });
  if (deps.split("\n").slice(1).some((line) => line.trim() && !/^\s*\/(?:usr\/lib|System\/Library)\//u.test(line))) {
    throw new Error("Node 包含可移植运行环境之外的动态库依赖。");
  }
  if (!versionPattern.test(version) || await exists(output)) throw new Error("请指定新输出目录和有效版本。");
  const publisherVersion = publisherVersionPattern.test(version) ? version : packageInfo.version;
  const sourceCommit = cleanSourceCommit();
  const stage = await mkdtemp(path.join(path.dirname(output), ".blogsite-pack-"));
  try {
    const app = path.join(stage, "app");
    const runtime = path.join(stage, "runtime");
    const modules = path.join(runtime, "node_modules");
    const node = path.join(runtime, "bin/node");
    const keychain = path.join(runtime, "bin/blogsite-keychain");
    await copy(process.execPath, node);
    await copy(path.resolve(path.dirname(process.execPath), "../LICENSE"), path.join(runtime, "licenses/node.txt"));
    // xcrun can leave a local SDK cache in TMPDIR. Never ship compiler state.
    const compiler = await mkdtemp(path.join(stage, ".compiler-"));
    try {
      execFileSync(
        "/usr/bin/xcrun",
        ["clang", "-arch", process.arch === "x64" ? "x86_64" : "arm64", "-O2", "-Wall", "-Wextra", "-Werror",
          "-fobjc-arc", "-framework", "Foundation", "-framework", "Security", "-mmacosx-version-min=13.0",
          path.join(root, "publisher/v2/install-keychain.m"), "-o", keychain],
        { stdio: "pipe", env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: compiler, TMPDIR: compiler } },
      );
    } finally {
      await rm(compiler, { recursive: true, force: true });
    }
    // A successful link and a matching hash do not prove dyld can start the
    // helper on this Mac. Test the actual pipe without opening a keychain.
    execFileSync(keychain, [], {
      input: JSON.stringify({ operation: "selftest", account: "publisher" }),
      stdio: ["pipe", "pipe", "pipe"], timeout: 10_000,
    });
    await copyQuartz(modules);
    await copy(await installedNpmPackage("playwright-core"), path.join(modules, "playwright-core"));
    const katex = await installedNpmPackage("katex");
    for (const ref of ["LICENSE", "dist/fonts", "dist/katex.min.css", "dist/contrib/copy-tex.min.js"]) {
      await copy(path.join(katex, ref), path.join(modules, "katex", ref));
    }

    await build({
      absWorkingDir: root,
      entryPoints: ["publisher/cli.ts"],
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node22",
      outfile: path.join(app, "publisher/cli.mjs"),
      external: ["esbuild", "playwright-core"],
      banner: { js: 'import { createRequire as blogsiteRequire } from "node:module"; const require = blogsiteRequire(import.meta.url);' },
      minifyWhitespace: true,
      logLevel: "silent",
    });
    await build({
      absWorkingDir: root,
      entryPoints: ["publisher/site/client.ts"],
      bundle: true,
      platform: "browser",
      target: "es2022",
      outfile: path.join(app, "publisher/site/client.js"),
      minify: true,
      logLevel: "silent",
    });
    for (const ref of siteResources) {
      await copy(path.join(root, ref), path.join(app, ref));
    }
    for (const file of ["install-admin.mjs", "install-integrity.mjs"]) {
      await copy(path.join(root, "publisher/v2", file), path.join(app, file));
    }

    const identity = { publisherVersion, sourceCommit: sourceCommit === cleanSourceCommit() ? sourceCommit : null };
    await writeFile(path.join(app, buildIdentityName), JSON.stringify(identity) + "\n", { mode: 0o600 });
    const manifest = {
      formatVersion: 1, version, platform: process.platform, arch: process.arch, node: nodeVersion,
      ...identity, appDigest: await treeDigest(app), runtimeDigest: await treeDigest(runtime),
    };
    await writeFile(path.join(stage, manifestName), JSON.stringify(manifest) + "\n", { mode: 0o600 });
    await writeFile(path.join(stage, "install"), bootstrap({
      node: await fileHash(node),
      manager: await fileHash(path.join(app, "install-admin.mjs")),
      integrity: await fileHash(path.join(app, "install-integrity.mjs")),
    }), { mode: 0o700 });
    await rename(stage, output);
    return { packed: version, manifestSha256: await fileHash(path.join(output, manifestName)) };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

function bootstrap(hashes) {
  return `#!/bin/sh
set -eu
umask 077
case "$0" in */*) self="\${0%/*}" ;; *) self=. ;; esac
bundle=$(CDPATH='' cd -P -- "$self" && pwd)
check() {
  actual=$(/usr/bin/shasum -a 256 < "$1")
  [ "\${actual%% *}" = "$2" ] || { printf '%s\\n' '离线安装器完整性核对失败。' >&2; exit 1; }
}
check "$bundle/runtime/bin/node" "${hashes.node}"
check "$bundle/app/install-admin.mjs" "${hashes.manager}"
check "$bundle/app/install-integrity.mjs" "${hashes.integrity}"
unset NODE_OPTIONS NODE_PATH ESBUILD_BINARY_PATH DYLD_INSERT_LIBRARIES DYLD_LIBRARY_PATH DYLD_FRAMEWORK_PATH
if [ "\${1-}" = "add" ]; then
  shift
  set -- add "$bundle" "$@"
fi
exec "$bundle/runtime/bin/node" "$bundle/app/install-admin.mjs" "$@"
`;
}

try {
  const [command, version, output, ...extra] = process.argv.slice(2);
  if (command !== "pack" || !version || !output || extra.length) {
    throw new Error("使用方式为 node publisher/install.mjs pack <版本> <新离线包目录>。");
  }
  console.log(JSON.stringify(await pack(version, path.resolve(output))));
} catch (error) {
  console.error(error instanceof Error && !("code" in error) ? error.message : "打包失败，请检查本机 Node、Clang 与锁定的依赖。");
  process.exitCode = 1;
}
