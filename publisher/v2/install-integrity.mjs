import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, readFile, readlink, realpath } from "node:fs/promises";
import path from "node:path";

export const versionPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/u;
export const digestPattern = /^[a-f0-9]{64}$/u;
export const manifestName = ".installation.json";
export const buildIdentityName = ".build-identity.json";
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

export async function treeDigest(root, excludes = []) {
  const hash = createHash("sha256");
  const resolveRoot = await realpath(root);
  if (!(await lstat(root)).isDirectory()) throw new Error("安装树目录不符。");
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
  const manifest = JSON.parse(await readFile(name, "utf8"));
  if (manifest.formatVersion !== 1 || typeof manifest.version !== "string" || !versionPattern.test(manifest.version) ||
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

export async function verifyTree(root, digest, excludes) {
  if (await treeDigest(root, excludes) !== digest) throw new Error("安装完整性核对失败。");
}

export async function verifyVersion(root, manifest, runtime = true) {
  const packageRoot = path.resolve(root, "../..");
  const modules = path.join(root, "node_modules");
  const runtimeRoot = path.join(packageRoot, "runtimes", manifest.runtimeDigest);
  if (path.basename(root) !== manifest.version ||
      await readlink(modules) !== path.relative(root, path.join(runtimeRoot, "node_modules"))) {
    throw new Error("已安装运行时引用不符。");
  }
  await verifyTree(root, manifest.appDigest, [manifestName, "node_modules"]);
  if (runtime) await verifyTree(runtimeRoot, manifest.runtimeDigest);
}
