import { mkdtemp, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { randomUUID } from "node:crypto";
import { storage } from "./files";
import { buildPreview, serve } from "./preview";
import { ensure, PublishingError, root } from "./protocol";
import { initialize, plan } from "./workspace";

// Convenience commands for an isolated local build. The production publisher uses explicit
// workspaces. Only a temporary directory name and the frozen plan reference are cached here.
const pointer = path.join(root, "node_modules/.cache/blogsite-last-build.json");
async function localSite() {
  const [, , command, ...args] = process.argv;
  const { values } = parseArgs({ args, options: { port: { type: "string" } } });
  const port = Number(values.port ?? 4321);
  ensure(
    ["build", "dev", "preview"].includes(command) && Number.isInteger(port) && port >= 0 && port <= 65535,
    "INVALID_REQUEST",
  );

  let preview;
  if (command === "preview") {
    const ref = JSON.parse(await readFile(pointer, "utf8"));
    ensure(/^blogsite-local-[a-zA-Z0-9]{6}$/u.test(ref.name), "INVALID_REQUEST");
    const state = await storage(path.join(tmpdir(), ref.name, "state"));
    preview = await buildPreview(state, ref.planId, ref.inputDigest);
    ensure(preview.result.artifactDigest === ref.artifactDigest, "SOURCE_CHANGED");
  } else {
    const work = await mkdtemp(path.join(tmpdir(), "blogsite-local-"));
    const state = path.join(work, "state");
    await initialize(state);
    const { planId, inputDigest } = await plan(state);
    preview = await buildPreview(state, planId, inputDigest);
    const temporary = pointer + "." + randomUUID();
    await writeFile(
      temporary,
      JSON.stringify({
        name: path.basename(work),
        planId,
        inputDigest,
        artifactDigest: preview.result.artifactDigest,
      }),
      { flag: "wx", mode: 0o600 },
    );
    await rename(temporary, pointer);
  }

  const { checks, artifactDigest } = preview.result;
  console.log(
    `Quartz 5 · ${checks.routes} 个页面入口 · ${checks.public} 篇公开 · ${checks.unlisted} 篇未列出`,
  );
  console.log(`SHA-256  ${artifactDigest}`);
  if (command === "build") {
    if (!process.env.CI) console.log(`静态产物  ${preview.output}`);
    return;
  }
  const { server, response } = await serve(preview, port);
  console.log(`本机预览  ${response.previewUrl}`);
  for (const event of ["SIGINT", "SIGTERM"] as const) process.once(event, () => server.close());
}

try {
  await localSite();
} catch (error) {
  if (error instanceof PublishingError) console.error(error.message);
  else if ((error as NodeJS.ErrnoException).code === "EADDRINUSE")
    console.error("端口正在使用，请用 --port 指定其他端口。");
  else console.error("请先运行 pnpm publisher:setup 和 pnpm build，并检查临时目录与缓存。");
  process.exitCode = 1;
}
