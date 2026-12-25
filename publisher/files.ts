import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { isPathInside } from "../scripts/utils/path";
import { canonical, digest, ensure, PublishingError, root, sha256, type Code } from "./protocol";

export const limit = 4 * 1024 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true });

export function missingAs(code: Code) {
  return (error: NodeJS.ErrnoException): never => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") throw new PublishingError(code);
    throw error;
  };
}

async function checkDirectory(dir: string) {
  const marker = await lstat(path.join(dir, ".obsidian")).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return null;
    throw e;
  });
  ensure(!marker, "UNSAFE_INPUT");
}

// Check only for the workspace marker in ancestors. Never enumerate a source library.
export async function outsideLibrary(input: string) {
  let dir = await realpath(input);
  while (true) {
    await checkDirectory(dir);
    const parent = path.dirname(dir);
    if (dir === parent) break;
    dir = parent;
  }
}

export function decode(bytes: Buffer): string {
  try {
    return utf8.decode(bytes);
  } catch {
    throw new PublishingError("INVALID_REQUEST");
  }
}

export function json(bytes: Buffer): unknown {
  try {
    return JSON.parse(decode(bytes));
  } catch {
    throw new PublishingError("INVALID_REQUEST");
  }
}

// Only read a named file after checking every component inside the selected directory.
export async function file(rootDir: string, ref: string, max = limit): Promise<Buffer> {
  const parts = ref.split("/");
  ensure(
    parts.every((part) => part && part !== "." && part !== ".." && !part.includes("\\")),
    "UNSAFE_INPUT",
  );
  const dir = await realpath(rootDir);
  ensure((await lstat(rootDir)).isDirectory(), "UNSAFE_INPUT");
  const name = path.join(dir, ...parts);
  ensure(isPathInside(dir, name) && (await realpath(name)) === name, "UNSAFE_INPUT");
  for (let parent = path.dirname(name); parent !== dir; parent = path.dirname(parent)) {
    await checkDirectory(parent);
  }
  const stat = await lstat(name);
  ensure(stat.isFile() && stat.nlink === 1 && stat.size <= max, "UNSAFE_INPUT");
  const fd = await open(name, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = await fd.stat();
    ensure(opened.dev === stat.dev && opened.ino === stat.ino && opened.size === stat.size, "UNSAFE_INPUT");
    const bytes = await fd.readFile();
    ensure(bytes.length === stat.size, "SOURCE_CHANGED");
    return bytes;
  } finally {
    await fd.close();
  }
}

export async function storage(input: string, create = false, separateFrom?: string) {
  const location = path.resolve(input);
  const parent = await realpath(path.dirname(location));
  const resolved = path.join(parent, path.basename(location));
  const repo = await realpath(root);
  ensure(!isPathInside(repo, resolved) && !isPathInside(resolved, repo), "UNSAFE_INPUT");
  if (separateFrom) {
    const source = await realpath(separateFrom);
    ensure(!isPathInside(source, resolved) && !isPathInside(resolved, source), "UNSAFE_INPUT");
  }
  await outsideLibrary(parent);
  if (create) await mkdir(resolved, { mode: 0o700 });
  const info = await lstat(resolved).catch(() => null);
  ensure(info, "BASE_MISSING");
  ensure(info.isDirectory(), "UNSAFE_INPUT");
  if (!create) await outsideLibrary(resolved);
  return resolved;
}

export async function write(dir: string, ref: string, data: Buffer | string) {
  const dest = path.join(dir, ref);
  ensure(isPathInside(dir, dest), "UNSAFE_INPUT");
  await mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
  await writeFile(dest, data, { flag: "wx", mode: 0o600 });
}

export const writeJson = (dir: string, ref: string, value: unknown) =>
  write(dir, ref, canonical(value) + "\n");

// A failed build can only remove its own fresh workspace. Published baselines are never replaced.
export async function stage<T>(parent: string, name: string, work: (dir: string) => Promise<T>) {
  const temp = await mkdtemp(path.join(parent, ".preparing-"));
  try {
    const result = await work(temp);
    const destination = path.join(parent, name);
    ensure(isPathInside(parent, destination), "UNSAFE_INPUT");
    await rename(temp, destination);
    return result;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export async function inventory(dir: string) {
  ensure((await lstat(dir)).isDirectory(), "UNSAFE_INPUT");
  const hashes: Record<string, string> = Object.create(null);
  async function scan(sub: string) {
    await checkDirectory(path.join(dir, sub));
    for (const e of await readdir(path.join(dir, sub), { withFileTypes: true })) {
      ensure(!e.isSymbolicLink(), "UNSAFE_INPUT");
      const ref = path.posix.join(sub, e.name);
      if (e.isDirectory()) await scan(ref);
      else hashes[ref] = sha256(await file(dir, ref, 64 * 1024 * 1024));
    }
  }
  await scan("");
  return { hashes, artifactDigest: digest(hashes) };
}
