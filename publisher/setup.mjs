import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pin from "./quartz-version.json" with { type: "json" };

// Installation is an explicit maintainer operation. Neither a plan nor a preview installs anything.
const parent = fileURLToPath(new URL("../node_modules/.cache/", import.meta.url));
const dest = path.join(parent, "blogsite-quartz-" + pin.version);
const marker = ".installed";
if (existsSync(dest)) {
  if ((await readFile(path.join(dest, marker), "utf8")) !== pin.archiveSha256) {
    throw new Error("Quartz 缓存与锁定版本不匹配，请先检查本地缓存。");
  }
  console.log("Quartz " + pin.version + " 已就绪");
} else {
  await mkdir(parent, { recursive: true });
  const tmp = await mkdtemp(path.join(parent, "setup-"));
  try {
    const archive = path.join(tmp, "archive.tgz");
    const cwd = path.join(tmp, "engine");
    await mkdir(cwd);
    execFileSync(
      "curl",
      [
        "--fail",
        "--silent",
        "--show-error",
        "--location",
        "--proto",
        "=https",
        "--retry",
        "3",
        "--output",
        archive,
        "https://codeload.github.com/jackyzha0/quartz/tar.gz/refs/tags/v" + pin.version,
      ],
      { stdio: "inherit" },
    );
    const sha = createHash("sha256")
      .update(await readFile(archive))
      .digest("hex");
    if (sha !== pin.archiveSha256) throw new Error("Quartz 源码摘要不符，停止安装。");
    execFileSync("tar", ["-xzf", archive, "--strip-components=1"], { cwd });
    execFileSync("npm", ["ci", "--include=dev", "--no-fund", "--no-audit", "--ignore-scripts"], {
      cwd,
      stdio: "inherit",
    });
    await writeFile(path.join(cwd, marker), sha);
    await rename(cwd, dest);
    console.log("Quartz " + pin.version + " 已就绪");
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
