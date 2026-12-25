import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { lstat, mkdir, open, realpath, rename, rm, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";

export interface CredentialStore {
  get(account: string): Promise<string | undefined>;
  set(account: string, value: string): Promise<void>;
  delete(account: string): Promise<void>;
}

export class CredentialError extends Error {
  constructor() {
    super("本机凭证库不可用。请检查钥匙串状态和安装。");
  }
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const accountPattern = /^[a-zA-Z0-9][a-zA-Z0-9_:-]{0,239}$/u;

export async function privateDirectory(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) {
    throw new CredentialError();
  }
}

export async function readPrivateFile(name: string, limit = 8192): Promise<string | undefined> {
  const handle = await open(name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch((error) => {
    if (!missing(error)) throw error;
  });
  if (!handle) return;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0 ||
        stat.size > limit) {
      throw new CredentialError();
    }
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

export async function writePrivateFile(name: string, value: string): Promise<void> {
  const temporary = name + "-" + randomUUID();
  try {
    await writeFile(temporary, value, { mode: 0o600, flag: "wx" });
    await rename(temporary, name);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function deletePrivateFile(name: string): Promise<boolean> {
  try {
    await unlink(name);
    return true;
  } catch (error) {
    if (!missing(error)) throw error;
    return false;
  }
}

export function createKeychainStore(
  helper = path.join(
    process.env.BLOGSITE_INSTALL_ROOT ? path.join(process.env.BLOGSITE_INSTALL_ROOT, "bin") : path.dirname(process.execPath),
    "blogsite-keychain",
  ),
): CredentialStore {
  async function run(operation: "get" | "set" | "delete", account: string, value?: string) {
    if (process.platform !== "darwin" || !path.isAbsolute(helper) || !accountPattern.test(account) ||
        (value !== undefined && (Buffer.byteLength(value) === 0 || Buffer.byteLength(value) > 8192))) {
      throw new CredentialError();
    }
    return new Promise<string | undefined>((resolve, reject) => {
      const child = spawn(helper, [], { stdio: ["pipe", "pipe", "ignore"], timeout: 10_000 });
      const chunks: Buffer[] = [];
      let bytes = 0;
      const fail = () => reject(new CredentialError());
      child.on("error", fail);
      child.stdin.on("error", fail);
      child.stdout.on("error", fail);
      child.stdout.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 8192) child.kill("SIGKILL");
        else chunks.push(chunk);
      });
      child.on("close", (status) => {
        if (status === 0 && bytes <= 8192) resolve(Buffer.concat(chunks).toString("utf8"));
        else if (status === 4 && bytes === 0 && operation === "get") resolve(undefined);
        else fail();
      });
      child.stdin.end(JSON.stringify({ operation, account, value }));
    });
  }
  return {
    get: (account) => run("get", account),
    async set(account, value) {
      await run("set", account, value);
    },
    async delete(account) {
      await run("delete", account);
    },
  };
}

// Explicit test injection for isolated synthetic short-process tests.
export function createIsolatedTestCredentialStore(directory: string): CredentialStore {
  async function entry(account: string) {
    if (!accountPattern.test(account)) throw new CredentialError();
    const temp = await realpath(tmpdir());
    const candidate = path.resolve(directory);
    const parent = path.dirname(candidate);
    const parentPath = await realpath(parent);
    if (parentPath !== temp || !/^blogsite-test-[a-zA-Z0-9_-]+$/u.test(path.basename(candidate))) {
      throw new CredentialError();
    }
    const root = path.join(parentPath, path.basename(candidate));
    await privateDirectory(root);
    return path.join(root, account);
  }
  return {
    async get(account) {
      return readPrivateFile(await entry(account));
    },
    async set(account, value) {
      await writePrivateFile(await entry(account), value);
    },
    async delete(account) {
      await deletePrivateFile(await entry(account));
    },
  };
}
