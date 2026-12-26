import { parseArgs } from "node:util";
import { storage } from "./files";
import { buildPreview, serve } from "./preview";
import { capabilities, ensure, protocolVersion, PublishingError, snapshotVersion } from "./protocol";
import pin from "./quartz-version.json" with { type: "json" };
import { baseline, exportSnapshot, initialize, plan } from "./workspace";

const usage = `BlogSite · 本地发布预演
pnpm publisher describe [--state <目录>] [--protocol-version 1]
pnpm publisher import --state <新目录> --snapshot <快照目录> --sha256 <已核对的清单摘要>
pnpm publisher adopt --state <新目录>
pnpm publisher baseline --state <目录> [--page /n/a/]
pnpm publisher export --state <目录> --out <新目录>
pnpm publisher plan --state <目录> (--package <交接包目录> | --site-only)
pnpm publisher build --state <目录> --plan <计划> --input-digest <摘要>
pnpm publisher preview --state <目录> --plan <计划> --input-digest <摘要> [--port <端口>]
以上 v1 操作仅供本机预演，不推送。预览仅监听本机，按 Ctrl+C 停止。

Publisher v2 · 在指定 Mac 按次启动
blogsite-rpc rpc                     插件固定的进程管道入口
blogsite v2 describe                 查询本机维护状态
blogsite v2 pair invite              发放本站的一次性邀请码
blogsite v2 pair revoke --client-id <客户端>
blogsite v2 baseline [--page /n/a/]
blogsite v2 plan --intent content --package <交接包>
blogsite v2 plan --intent site
blogsite v2 preview --plan <计划> --input-digest <摘要>
blogsite v2 preview close --plan <计划>
blogsite v2 status --request-id <原请求>
blogsite v2 verify --request-id <原请求>
blogsite v2 backup policy            查询当前备份策略和交付开关
blogsite v2 backup status --release <正式版本>  查询本机保存的历史结果
blogsite v2 restore rehearse --from <恢复包> --digest <恢复包摘要> --release <发布版本>
正式交付、接管、核验和应急恢复见 docs/publisher-v2.md。工具不读取私人 Vault。`;

async function main(command: string, args: string[]) {
  const str = { type: "string" } as const;
  const { values } = parseArgs({
    args,
    options: {
      state: str,
      snapshot: str,
      sha256: str,
      package: str,
      "site-only": { type: "boolean" },
      page: str,
      plan: str,
      "input-digest": str,
      port: str,
      out: str,
      "protocol-version": str,
    },
  });
  const allowed: Record<string, string[]> = {
    describe: ["state", "protocol-version"],
    import: ["state", "snapshot", "sha256"],
    adopt: ["state"],
    export: ["state", "out"],
    baseline: ["state", "page"],
    plan: ["state", "site-only", "package"],
    build: ["state", "plan", "input-digest"],
    preview: ["state", "plan", "input-digest", "port"],
  };
  ensure(Object.hasOwn(allowed, command), "NOT_AVAILABLE");
  ensure(
    Object.keys(values).every((k) => allowed[command].includes(k)),
    "INVALID_REQUEST",
  );
  if (command === "describe") {
    ensure(
      values["protocol-version"] === undefined || values["protocol-version"] === String(protocolVersion),
      "INCOMPATIBLE_VERSION",
    );
    const site = values.state ? await baseline(await storage(values.state)) : null;
    return {
      protocolVersion,
      snapshotVersion,
      capabilities,
      quartzVersion: pin.version,
      deliveryEnabled: false,
      paired: false,
      scope: "local-preview",
      sites: site ? [{ siteId: site.siteId, target: site.target }] : [],
    };
  }
  ensure(values.state, "INVALID_REQUEST");
  if (command === "adopt") return initialize(values.state);
  if (command === "import") {
    ensure(values.snapshot && values.sha256, "INVALID_REQUEST");
    return initialize(values.state, { dir: values.snapshot, sha256: values.sha256 });
  }
  const state = await storage(values.state);
  if (command === "export") {
    ensure(values.out, "INVALID_REQUEST");
    return exportSnapshot(state, values.out);
  }
  if (command === "baseline") return baseline(state, values.page);
  if (command === "plan") {
    ensure(Boolean(values.package) !== Boolean(values["site-only"]), "INVALID_REQUEST");
    return plan(state, values.package);
  }
  ensure(values.plan && values["input-digest"], "INVALID_REQUEST");
  const port = Number(values.port ?? 0);
  ensure(Number.isInteger(port) && port >= 0 && port <= 65535, "INVALID_REQUEST");
  const preview = await buildPreview(state, values.plan, values["input-digest"]);
  if (command === "build") return preview.result;
  const { server, response } = await serve(preview, port);
  for (const event of ["SIGINT", "SIGTERM"] as const) process.once(event, () => server.close());
  return response;
}

const [, , command, ...args] = process.argv;
if (command === "rpc" || command === "v2" || command === "_publisher-task") {
  const { runCLI } = await import("./v2/cli");
  await runCLI(command, args);
} else if (!command || ["help", "-h", "--help"].includes(command)) {
  console.log(usage);
} else {
  try {
    console.log(JSON.stringify(await main(command, args)));
  } catch (error) {
    const cause =
      error instanceof PublishingError
        ? error
        : new PublishingError(error instanceof TypeError ? "INVALID_REQUEST" : "IO_ERROR");
    console.error(
      JSON.stringify({
        protocolVersion,
        stage: "local",
        code: cause.code,
        message: cause.message,
        routes: cause.routes,
        externalEffects: false,
      }),
    );
    process.exitCode = 1;
  }
}
