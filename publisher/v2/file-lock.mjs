import { lstat, writeFile } from "node:fs/promises";

// The empty file carries an OS lock, not a durable owner. Closing the
// connection or exiting the process releases it, even after an interruption.
export async function withFileLock(filename, work, failure) {
  const { DatabaseSync } = await import("node:sqlite");
  let mutex;
  try {
    // Never reopen and close an existing file here. On POSIX that could
    // release another connection's advisory locks in the same process.
    await writeFile(filename, "", { flag: "wx", mode: 0o600 }).catch(error => {
      if (error.code !== "EEXIST") throw error;
    });
    const stat = await lstat(filename);
    if (!stat.isFile() || stat.size || stat.nlink !== 1 || stat.uid !== process.getuid() ||
        (stat.mode & 0o7777) !== 0o600) throw new Error("Invalid lock file");
    mutex = new DatabaseSync(filename);
    mutex.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    mutex?.close();
    throw failure(error.errcode === 5); // SQLITE_BUSY
  }
  try {
    return await work();
  } finally {
    mutex.close();
  }
}
