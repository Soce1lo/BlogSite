import { spawn } from "node:child_process";
import { lstat, writeFile } from "node:fs/promises";
import { BackupError, requireBackup } from "./backup-restic";

export async function lockedBackup<T>(lock: string, work: () => Promise<T>) {
  await writeFile(lock, "", { flag: "wx", mode: 0o600 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  const info = await lstat(lock);
  requireBackup(info.isFile() && info.nlink === 1 && (info.mode & 0o077) === 0, "BACKUP_CONFIG");
  requireBackup(process.platform === "darwin" || process.platform === "linux", "BACKUP_CONFIG");

  // Holding the child open on this process's stdin pipe releases the OS lock
  // even if the request process is terminated before its finally block runs.
  const childArgs = [process.execPath, "-e", 'process.stdout.write("ready\\n"); process.stdin.resume();'];
  const mac = process.platform === "darwin";
  const child = spawn(
    mac ? "/usr/bin/lockf" : "/usr/bin/flock",
    mac ? ["-k", "-s", "-t", "0", lock, ...childArgs] : ["-n", "-E", "75", "-F", lock, ...childArgs],
    { stdio: ["pipe", "pipe", "ignore"], env: { LANG: "C", PATH: "/usr/bin:/bin" } },
  );
  child.stdin.on("error", () => undefined);
  const exited = new Promise<number | null>((resolve) => {
    child.once("close", resolve);
    child.once("error", () => resolve(null));
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const acquired = await Promise.race([
      new Promise<true>((resolve) => child.stdout.once("data", () => resolve(true))),
      exited,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          child.kill();
          resolve(null);
        }, 10_000);
      }),
    ]);
    if (acquired !== true) throw new BackupError(acquired === 75 ? "BACKUP_BUSY" : "BACKUP_UNAVAILABLE");
    if (timer) clearTimeout(timer);
    return await work();
  } finally {
    if (timer) clearTimeout(timer);
    child.stdin.end();
    await exited;
  }
}
