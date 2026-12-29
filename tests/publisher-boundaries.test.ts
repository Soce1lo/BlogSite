import assert from "node:assert/strict";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { checkMarkdown } from "../publisher/content";
import { eligibleLegacyCopy } from "../publisher/legacy";
import { merge } from "../publisher/plan";
import type { Bundle } from "../publisher/protocol";
import { loadBundle, validateBundle } from "../publisher/snapshot";
import { baseline, builderInputs, exportSnapshot, initialize, plan } from "../publisher/workspace";
import { fixture, hash } from "./helpers/publishing";

function edit(bundle: Bundle, i: number, markdown: string) {
  const page = bundle.snapshot.pages[i];
  page.markdownSha256 = hash(markdown);
  bundle.files.set(page.markdownRef, Buffer.from(markdown));
}

test("接管前检查来源资格，草稿和身份信息不可在公开字段投影时丢失", () => {
  const data = { sourceVaultPath: "Notes/paper.md", category: "手作", description: "折纸" };
  assert.equal(eligibleLegacyCopy(data), true);
  assert.equal(eligibleLegacyCopy({ draft: true }), false);
  assert.equal(
    eligibleLegacyCopy({ ...data, managedBy: "vault-sync", sourcePublishStatus: "published" }),
    true,
  );
  for (const draft of ["true", "false", 1, null]) {
    assert.throws(() => eligibleLegacyCopy({ ...data, draft }), { code: "INVALID_REQUEST" });
  }
  for (const fields of [
    { managedBy: "vault-sync" },
    { sourcePublishStatus: "draft" },
    { publish_status: "private" },
    ...[
      "Daily/paper.md",
      "daily notes/draft.md",
      "01-Daily/2026-12-01.md",
      "Journal/a.md",
      "private/notes.md",
      "90-Support/Sites/a.md",
      "../outside.md",
      "",
      undefined,
    ].map((sourceVaultPath) => ({ sourceVaultPath })),
  ])
    assert.throws(() => eligibleLegacyCopy({ ...data, ...fields }), { code: "UNSAFE_INPUT" });
});

test("发布正文拦截中文标点、反引号、编码后的本机和私人登记路径，同时保留公开教学示例", () => {
  const local = "/" + "Users/synthetic/paper.md";
  for (const text of [
    "路径：" + local,
    "查看 `" + local + "`",
    "文件（/home/synthetic/notes.md）",
    "位置：C:\\Users\\synthetic\\draft.md",
    "文件：%2FUsers%2Fsynthetic%2Fdraft.md",
    "目录：90-Support/Sites/demo",
    "`01-Daily/2026-12-18.md`",
    "`.obsidian/workspace.json`",
  ])
    assert.throws(() => checkMarkdown(text), { code: "UNSAFE_INPUT" }, text);
  for (const value of [
    "`01-Daily/` 是示例目录。",
    "参见 `docs/users/README.md`。",
    "[手册](https://example.org/users/guide)",
    "~~~md\n[[双链教学]]\n~~~",
  ])
    checkMarkdown(value);
});

test("目录显示段拼接后仍不得还原私人管理位置", async (t) => {
  const f = await fixture(t);
  const base = await loadBundle(f.source.dir);
  f.request.changes[0].directory = ["90-Support", "Sites", "demo"];
  await f.save();
  await assert.rejects(merge(base, f.handoff), { code: "UNSAFE_INPUT" });
});

test("未匹配的私人地址不能作为公开诊断或撤稿历史回传", async (t) => {
  const f = await fixture(t);
  const base = await loadBundle(f.source.dir);
  const route = "/private/never-export/";
  f.request.withdrawals = [route];
  await f.save();
  await assert.rejects(merge(base, f.handoff), { code: "UNSAFE_INPUT", routes: [] });
  base.snapshot.retiredRoutes.push(route);
  assert.throws(() => validateBundle(base), { code: "UNSAFE_INPUT", routes: [] });
});

test("同名大小写不同的附件在计划阶段就阻断，避免 Quartz 或文件系统合并地址", async (t) => {
  const f = await fixture(t);
  const base = await loadBundle(f.source.dir);
  const data = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>');
  const ref = "assets/diagram.svg";
  base.files.set(ref, data);
  for (const i of [0, 1]) {
    const publicPath = i ? "/images/paper.svg" : "/images/Paper.svg";
    base.snapshot.pages[i].assets = [
      { ref, publicPath, mediaType: "image/svg+xml", bytes: data.length, sha256: hash(data) },
    ];
    edit(base, i, `![灯](${publicPath})`);
  }
  assert.throws(() => validateBundle(base), { code: "ROUTE_CONFLICT" });
});

test("站内完整 URL 不得绕过逻辑地址校验，含引用式链接和自动链接", async (t) => {
  const f = await fixture(t);
  const base = await loadBundle(f.source.dir);
  const url = "https://example.test/demo/n/c/";
  for (const value of [
    `[试读](${url})`,
    `[试读][1]\n\n[1]: ${url}`,
    `<${url}>`,
    url,
    "[试读](https://EXAMPLE.test/demo/n/c/#title)",
  ]) {
    edit(base, 0, value);
    assert.throws(() => validateBundle(base), { code: "UNSAFE_INPUT" }, value);
  }
  edit(base, 0, `[外链](https://example.org/demo/n/c/)\n\n` + "`" + url + "`");
  validateBundle(base);
});

test("引用旧址的未选稿会列入受影响页并提示核对未列出目标", async (t) => {
  const f = await fixture(t);
  const base = await loadBundle(f.source.dir);
  edit(base, 0, "不引用其他文章");
  edit(base, 1, "[甲](/notes/paper-lamp/)");
  const a = f.request.changes[0];
  a.visibility = "unlisted";
  a.showInDirectory = false;
  await writeFile(path.join(f.handoff, "pages/a.md"), "新正文");
  await f.save();
  const change = await merge(base, f.handoff);
  assert.deepEqual(change.effects.affected, ["/n/b/"]);
  assert.deepEqual(change.reviewRequired, [
    { reason: "UNLISTED_LINK", permalink: "/n/b/", related: "/n/a/" },
  ]);
});

test("改址后依然检查新主题及系列，前后引用均按页面解析", async (t) => {
  const f = await fixture(t);
  const base = await loadBundle(f.source.dir);
  const [a, b, c] = base.snapshot.pages;
  edit(base, 0, "初版");
  edit(base, 1, "独立文章");
  b.topic = "新主题";
  c.visibility = "public";
  c.series = "新系列";
  const change = f.request.changes[0];
  change.permalink = "/n/moved/";
  change.topic = b.topic;
  change.series = c.series;
  await writeFile(path.join(f.handoff, "pages/a.md"), "修订稿");
  await f.save();
  const { effects } = await merge(base, f.handoff);
  assert.deepEqual(effects.moved, [{ from: a.permalink, to: change.permalink }]);
  assert.deepEqual(effects.affected, [b.permalink, c.permalink]);
});

test("移除单页的共享附件引用与移除最后一项引用均应单列，未选页面的字节保留", async (t) => {
  const f = await fixture(t);
  const base = await loadBundle(f.source.dir);
  const data = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>');
  const asset = {
    ref: "assets/old.svg",
    publicPath: "/images/old.svg",
    bytes: data.length,
    sha256: hash(data),
    mediaType: "image/svg+xml",
  };
  base.files.set(asset.ref, data);
  for (const i of [0, 1]) {
    base.snapshot.pages[i].assets = [asset];
    edit(base, i, "![灯](/images/old.svg)");
    const result = await merge(base, f.handoff);
    assert.deepEqual(result.effects.removedAssets, i === 0 ? [asset.publicPath] : []);
    assert.deepEqual(result.reviewRequired, [
      { reason: "ASSET_CHANGE", permalink: "/n/a/", asset: asset.publicPath },
    ]);
  }
});

test("恢复和导出使用独立目录，禁止把基准副本写回计划或预览目录", async (t) => {
  const f = await fixture(t);
  const initial = await initialize(f.state, f.source);
  const p = await plan(f.state, f.handoff);
  const nested = path.join(f.state, p.planId, "archive");
  await assert.rejects(exportSnapshot(f.state, nested), { code: "UNSAFE_INPUT" });
  await assert.rejects(initialize(path.join(f.source.dir, "restored"), f.source), { code: "UNSAFE_INPUT" });
  assert.deepEqual(await baseline(f.state), initial);
});

test("申请交接时拒绝内嵌笔记库中的正文", async (t) => {
  const f = await fixture(t);
  const base = await loadBundle(f.source.dir);
  await mkdir(path.join(f.handoff, "pages", ".obsidian"));
  await assert.rejects(merge(base, f.handoff), { code: "UNSAFE_INPUT" });
});

test("不完整的备份返回可对账错误，不能创建部分恢复的工作区", async (t) => {
  const f = await fixture(t);
  const manifest = path.join(f.source.dir, "snapshot.json");
  const body = path.join(f.source.dir, "pages/c.md");
  await rename(body, body + ".saved");
  await assert.rejects(initialize(f.state, f.source), { code: "BASE_MISMATCH" });
  await rename(body + ".saved", body);
  await rename(manifest, manifest + ".saved");
  await assert.rejects(initialize(f.state, f.source), { code: "BASE_MISSING" });
  await rename(manifest + ".saved", manifest);
  assert.equal((await initialize(f.state, f.source)).pages.length, 3);
});

test("构建依据包含站点脚本、Markdown 解析器、公开资格规则和静态资源", async () => {
  const inputs = await builderInputs();
  for (const name of [
    "publisher/site/client.ts",
    "publisher/site/graph.ts",
    "publisher/site/quartz.config.yaml",
    "scripts/utils/markdown-destinations.ts",
    "src/lib/content.ts",
    "src/lib/output-kind.ts",
    "deploy/microlight/site/site-mark.png",
    "publisher/quartz-version.json",
    "pnpm-lock.yaml",
  ])
    assert.ok(inputs.includes(name), name);
  assert.ok(inputs.every((name) => !path.isAbsolute(name) && !name.startsWith("../")));
});

test("旧版公开外链的编码数组允许保留，正文或链接标签里的编码双链仍会被拦截", async t => {
  const f = await fixture(t);
  const base = await loadBundle(f.source.dir);
  const url = "https://example.org/chart?data=%5B%5B1%2C2%5D%5D";
  const page = base.snapshot.pages[0];
  const seeding = [`[图](${url})`, `[引用图][chart]\n\n[chart]: ${url}`, `<${url}>`, url].join("\n\n");
  await writeFile(path.join(f.source.dir, page.markdownRef), seeding);
  page.markdownSha256 = hash(seeding);
  await writeFile(path.join(f.source.dir, "snapshot.json"), JSON.stringify(base.snapshot));
  const loaded = await loadBundle(f.source.dir);
  assert.deepEqual(loaded.snapshot.pages[0], page);
  assert.equal((await merge(loaded, f.handoff)).effects.updated.length, 1);
  for (const text of ["%5B%5Bprivate%5D%5D", "[%5B%5Bprivate%5D%5D](" + url + ")",
    "[图](https://example.org/index?src=%2FUsers%2Fsynthetic%2Fnote.md)"]) {
    assert.throws(() => checkMarkdown(text), { code: "UNSAFE_INPUT" });
  }
});
