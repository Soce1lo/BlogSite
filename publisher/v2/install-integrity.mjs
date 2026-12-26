import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, readFile, readlink, realpath } from "node:fs/promises";
import path from "node:path";

export const versionPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/u;
export const digestPattern = /^[a-f0-9]{64}$/u;
export const manifestName = ".installation.json";
export const buildIdentityName = ".build-identity.json";
export const installFormatVersion = 2;
export const privateRpcEntry = "publisher/private-rpc.mjs";
export const publisherVersionPattern = /^v?[0-9][a-zA-Z0-9.+-]{0,63}$/u;
export const sourceCommitPattern = /^[a-f0-9]{40}$/u;
export const nodeVersion = "22.23.1";

export function inside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

export async function exists(name) {
  try {
    return await lstat(name);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

export function owned(stat) {
  return stat.uid === process.getuid() && (stat.mode & 0o022) === 0;
}

export async function fileHash(name) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(name)) hash.update(chunk);
  return hash.digest("hex");
}

async function verifyDirectory(name) {
  const stat = await exists(name);
  if (!stat?.isDirectory() || !owned(stat)) throw new Error("安装树目录或权限不符。");
}

export async function treeDigest(root, excludes = []) {
  const hash = createHash("sha256");
  await verifyDirectory(root);
  const resolveRoot = await realpath(root);
  async function scan(directory, relative) {
    const entries = (await readdir(directory)).sort();
    for (const entry of entries) {
      const name = path.join(directory, entry);
      const ref = path.join(relative, entry);
      if (excludes.includes(ref)) continue;
      const stat = await lstat(name);
      if (stat.isSymbolicLink()) {
        const target = await readlink(name);
        if (path.isAbsolute(target) || !inside(resolveRoot, await realpath(name))) {
          throw new Error("安装树包含越界链接。");
        }
        hash.update(JSON.stringify([ref, "link", target]) + "\n");
      } else if (owned(stat) && stat.isDirectory()) {
        hash.update(JSON.stringify([ref, "dir"]) + "\n");
        await scan(name, ref);
      } else if (owned(stat) && stat.isFile()) {
        const digest = stat.size <= 1024 * 1024
          ? createHash("sha256").update(await readFile(name)).digest("hex")
          : await fileHash(name);
        hash.update(JSON.stringify([ref, "file", stat.mode & 0o7777, digest]) + "\n");
      } else {
        throw new Error("安装树包含权限不符的条目。");
      }
    }
  }
  await scan(root, "");
  return hash.digest("hex");
}

export async function loadManifest(name) {
  const stat = await lstat(name);
  if (!owned(stat) || !stat.isFile() || stat.nlink !== 1 || stat.size > 8192) throw new Error("安装清单权限不符。");
  const raw = await readFile(name, "utf8");
  const manifest = JSON.parse(raw);
  if (manifest?.formatVersion !== installFormatVersion) throw new Error("请使用新版离线包安装可激活的版本。");
  if (raw !== JSON.stringify(manifest) + "\n") throw new Error("安装清单格式不符。");
  if (typeof manifest.version !== "string" || !versionPattern.test(manifest.version) ||
      manifest.platform !== process.platform || manifest.arch !== process.arch || manifest.node !== nodeVersion ||
      typeof manifest.appDigest !== "string" || !digestPattern.test(manifest.appDigest) ||
      typeof manifest.runtimeDigest !== "string" || !digestPattern.test(manifest.runtimeDigest)) {
    throw new Error("安装清单与当前平台不符。");
  }
  if (manifest.publisherVersion !== undefined || manifest.sourceCommit !== undefined) {
    if (typeof manifest.publisherVersion !== "string" || !publisherVersionPattern.test(manifest.publisherVersion) ||
        (manifest.sourceCommit !== null && (typeof manifest.sourceCommit !== "string" ||
          !sourceCommitPattern.test(manifest.sourceCommit)))) {
      throw new Error("安装清单缺少有效的构建来源。");
    }
  }
  return manifest;
}

export async function selection(root) {
  const ref = path.join(root, "current");
  const stat = await lstat(ref);
  if (!owned(stat) || !stat.isFile() || stat.nlink !== 1 || stat.size > 150) throw new Error("激活版本记录不符。");
  const [version, runtime, ...end] = (await readFile(ref, "utf8")).split("\n");
  if (!versionPattern.test(version) || !digestPattern.test(runtime) || end.length !== 1 || end[0] !== "") {
    throw new Error("激活版本记录不符。");
  }
  return { version, runtime };
}

export async function verifyTree(root, digest, excludes) {
  if (await treeDigest(root, excludes) !== digest) throw new Error("安装完整性核对失败。");
}

async function verifyEntry(name, permission) {
  const stat = await exists(name);
  if (!stat?.isFile() || !owned(stat) || stat.nlink !== 1 || (stat.mode & permission) !== permission) {
    throw new Error("已安装入口缺失或权限不符。");
  }
}

export async function verifyAppEntries(root) {
  await verifyDirectory(path.join(root, "publisher"));
  await verifyEntry(path.join(root, "publisher/cli.mjs"), 0o400);
  await verifyEntry(path.join(root, privateRpcEntry), 0o400);
  await verifyEntry(path.join(root, "install-admin.mjs"), 0o400);
  await verifyEntry(path.join(root, "install-integrity.mjs"), 0o400);
}

export async function verifyRuntime(root, digest) {
  await verifyTree(root, digest);
  await verifyRuntimeEntry(root);
}

async function verifyRuntimeEntry(root) {
  await verifyDirectory(root);
  await verifyDirectory(path.join(root, "bin"));
  await verifyEntry(path.join(root, "bin/node"), 0o100);
}

async function runtimeReference(root, manifest) {
  const packageRoot = path.resolve(root, "../..");
  const modules = path.join(root, "node_modules");
  const runtimeRoot = path.join(packageRoot, "runtimes", manifest.runtimeDigest);
  if (path.basename(root) !== manifest.version ||
      await readlink(modules) !== path.relative(root, path.join(runtimeRoot, "node_modules"))) {
    throw new Error("已安装运行时引用不符。");
  }
  return runtimeRoot;
}

export async function verifyVersion(root, manifest, runtime = true) {
  const runtimeRoot = await runtimeReference(root, manifest);
  await verifyTree(root, manifest.appDigest, [manifestName, "node_modules"]);
  await verifyAppEntries(root);
  if (runtime) await verifyRuntime(runtimeRoot, manifest.runtimeDigest);
}

export async function verifyLaunchSelection(root, version, runtime) {
  const current = await selection(root);
  if (current.version !== version || current.runtime !== runtime) throw new Error("激活版本记录不符。");
  await verifyDirectory(root);
  for (const directory of ["bin", "versions", "runtimes"]) await verifyDirectory(path.join(root, directory));
  const app = path.join(root, "versions", version);
  await verifyDirectory(app);
  const manifest = await loadManifest(path.join(app, manifestName));
  if (manifest.version !== version || manifest.runtimeDigest !== runtime) {
    throw new Error("激活版本记录与安装清单不符。");
  }
  await verifyVersion(app, manifest, false);
  await verifyRuntimeEntry(await runtimeReference(app, manifest));
}
