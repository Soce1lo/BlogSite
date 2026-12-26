import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { outsideLibrary } from "../files";

export interface CredentialStore {
  get(account: string): Promise<string | undefined>;
  set(account: string, value: string): Promise<void>;
  delete(account: string): Promise<void>;
}

export class CredentialError extends Error {
  constructor() {
    super("本机凭据不可用，请核对维护目录、所有权和权限。");
  }
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const limit = 8192;

export async function privateDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o7777) !== 0o700) {
    throw new CredentialError();
  }
}

function checkFile(stat: import("node:fs").Stats, max: number) {
  if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.nlink !== 1 ||
      (stat.mode & 0o7777) !== 0o600 || stat.size > max) throw new CredentialError();
}

async function existing(name: string, max: number) {
  const info = await lstat(name).catch(error => {
    if (!missing(error)) throw new CredentialError();
  });
  if (info) checkFile(info, max);
  return info;
}

export async function readPrivateFile(name: string, max = limit): Promise<string | undefined> {
  const before = await existing(name, max);
  if (!before) return;
  const handle = await open(name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch(() => { throw new CredentialError(); });
  try {
    const info = await handle.stat();
    checkFile(info, max);
    if (info.dev !== before.dev || info.ino !== before.ino) throw new CredentialError();
    const buffer = Buffer.alloc(max + 1);
    try {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead !== info.size || bytesRead > max) throw new CredentialError();
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, bytesRead));
    } finally {
      buffer.fill(0);
    }
  } catch {
    throw new CredentialError();
  } finally {
    await handle.close();
  }
}

export async function writePrivateFile(name: string, value: string): Promise<void> {
  if (Buffer.byteLength(value) > limit) throw new CredentialError();
  await existing(name, limit);
  const temporary = name + "-" + randomUUID();
  const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT |
    constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    try {
      checkFile(await handle.stat(), limit);
      await handle.writeFile(value, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, name);
  } finally {
    await unlink(temporary).catch(error => { if (!missing(error)) throw error; });
  }
}

export async function deletePrivateFile(name: string): Promise<boolean> {
  if (!await existing(name, limit)) return false;
  try {
    await unlink(name);
    return true;
  } catch (error) {
    if (!missing(error)) throw error;
    return false;
  }
}

// The installation and rehearsal each own a separate state root. Only this
// fixed child contains secrets. Recovery exports enumerate the release instead.
export function createFileCredentialStore(directory: string): CredentialStore {
  const valid = (s: string) => s.length > 0 && Buffer.byteLength(s) <= limit && !/[\0\r\n]/u.test(s);
  async function entry(account: string) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,239}$/u.test(account) || !path.isAbsolute(directory)) {
      throw new CredentialError();
    }
    // Canonicalize only the parent (macOS aliases /var and /tmp). lstat must
    // still reject a substituted state or credential directory.
    const root = path.join(await realpath(path.dirname(directory)), path.basename(directory));
    await privateDirectory(root);
    await outsideLibrary(root);
    const privateRoot = path.join(root, "credentials-v1");
    await privateDirectory(privateRoot);
    await outsideLibrary(privateRoot);
    return path.join(privateRoot, createHash("sha256").update(account).digest("hex"));
  }
  return {
    async get(account) {
      const value = await readPrivateFile(await entry(account));
      if (value !== undefined && !valid(value)) throw new CredentialError();
      return value;
    },
    async set(account, value) {
      if (!valid(value)) throw new CredentialError();
      await writePrivateFile(await entry(account), value);
    },
    async delete(account) {
      await deletePrivateFile(await entry(account));
    },
  };
}
