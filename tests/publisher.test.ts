import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, readFile, rename, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { checkMarkdown } from "../publisher/content";
import { merge } from "../publisher/plan";
import { capabilities, errors, type Asset, type Change } from "../publisher/protocol";
import { bodyOf, loadBundle, validateBundle } from "../publisher/snapshot";
import { baseline, exportSnapshot, initialize, plan, reopen } from "../publisher/workspace";
import responses from "../contracts/publishing/protocol/v1/responses.json" with { type: "json" };
import { conform, fixture, hash } from "./helpers/publishing";

test("本机 CLI 声明协议能力，拒绝对外交付或自由命令", () => {
  function cli(...args: string[]) {
    return spawnSync(process.execPath, ["--import", "tsx", "publisher/cli.ts", ...args], {
      encoding: "utf8",
    });
  }
  const described = cli("describe");
  assert.equal(described.status, 0);
  const info = JSON.parse(described.stdout);
  conform(info);
  assert.deepEqual(info.capabilities, capabilities);
  assert.equal(info.deliveryEnabled, false);
  assert.deepEqual(Object.keys(errors).sort(), [...responses.$defs.error.properties.code.enum].sort());
  for (const op of ["release", "status", "verify", "retryBackup"]) {
    const blocked = cli(op);
    assert.equal(blocked.status, 1);
    const error = JSON.parse(blocked.stderr);
    conform(error);
    assert.equal(error.code, "NOT_AVAILABLE");
    assert.equal(error.externalEffects, false);
  }
  const extra = cli("plan", "--command", "NEVER_ECHO_THIS");
  assert.equal(extra.status, 1);
  assert.doesNotMatch(extra.stderr, /NEVER_ECHO_THIS|node_modules/);
});

test("r42 只更新甲，保留乙旧稿、失联的丙、全部历史地址和原基准", async (t) => {
  const f = await fixture(t);
  const base = await initialize(f.state, f.source);
  conform(base);
  assert.equal(base.pages.length, 3);
  assert.equal(base.onlineVerified, false);
  assert.equal(base.state, "present");
  assert.ok(base.pages.every((p) => !("markdown" in p)));
  const result = await plan(f.state, f.handoff);
  conform(result);
  assert.deepEqual(result.effects.updated, ["/n/a/"]);
  assert.deepEqual(result.effects.withdrawn, []);
  assert.deepEqual(result.effects.affected, ["/n/b/"]);
  assert.equal(result.effects.details[0].before!.markdownSha256, base.pages[0].markdownSha256);
  assert.notEqual(result.effects.details[0].after!.markdownSha256, base.pages[0].markdownSha256);
  assert.doesNotMatch(JSON.stringify(result), /折好灯面|pages\/a\.md|源笔记/);
  await writeFile(path.join(f.handoff, "pages/a.md"), "未选后续修改");
  const { bundle } = await reopen(f.state, result.planId, result.inputDigest);
  const [a, b, c] = bundle.snapshot.pages;
  assert.deepEqual(a.aliases, ["/notes/paper-lamp/"]);
  assert.match(bodyOf(bundle, a), /折好灯面/);
  assert.match(bodyOf(bundle, b), /乙的公开旧版/);
  assert.equal(c.visibility, "unlisted");
  assert.deepEqual(await baseline(f.state), base);
  const original = await baseline(f.state, "/n/a/");
  conform(original);
  assert.match(original.pages[0].markdown!, /先对折纸张/);
});

test("公开快照可迁移到新工作区。导入时先独立核验清单及其引用字节", async (t) => {
  const f = await fixture(t);
  await assert.rejects(initialize(f.state, { ...f.source, sha256: "0".repeat(64) }), {
    code: "BASE_MISMATCH",
  });
  const before = await initialize(f.state, f.source);
  const out = path.join(f.dir, "exported");
  const result = await exportSnapshot(f.state, out);
  conform(result);
  const dir = path.join(out, "content");
  assert.equal(hash(await readFile(path.join(dir, "snapshot.json"))), result.manifestSha256);
  const restored = await initialize(path.join(f.dir, "restored"), { dir, sha256: result.manifestSha256 });
  assert.deepEqual(restored.pages, before.pages);
  assert.equal(restored.snapshotDigest, before.snapshotDigest);
  await assert.rejects(initialize(f.state, f.source), { code: "EEXIST" });
  await writeFile(path.join(dir, "pages/b.md"), "同名但字节不同");
  await assert.rejects(loadBundle(dir, result.manifestSha256), { code: "BASE_MISMATCH" });
});

test("空站须显式对账。缺失基准、站点不符或线上版本变化不能继续合并", async (t) => {
  const f = await fixture(t);
  await mkdir(f.state);
  await assert.rejects(plan(f.state, f.handoff), { code: "BASE_MISSING" });
  const base = await loadBundle(f.source.dir);
  const empty = { ...base.snapshot, pages: [], directories: [] };
  const bytes = JSON.stringify(empty);
  await writeFile(path.join(f.source.dir, "snapshot.json"), bytes);
  const init = await initialize(path.join(f.dir, "empty"), { dir: f.source.dir, sha256: hash(bytes) });
  assert.equal(init.state, "empty");
  for (const [site, release] of [
    ["unknown", "r42"],
    ["demo", "r41"],
  ]) {
    f.request.siteId = site;
    f.request.baseRelease = release;
    await f.save();
    await assert.rejects(merge(base, f.handoff), { code: "BASE_MISMATCH" });
  }
});

test("改址仅按旧址匹配，保留评论与订阅身份，别名不能被其他页面或系统路由占用", async (t) => {
  const f = await fixture(t);
  const base = await loadBundle(f.source.dir);
  const a = f.request.changes[0];
  for (const route of ["/n/b/", "/tags/", "/d/crafts/", "/notes/paper-lamp/", "/n/a/index/", "/demo/n/x/"]) {
    a.permalink = route;
    await f.save();
    await assert.rejects(merge(base, f.handoff), { code: "ROUTE_CONFLICT" });
  }
  a.permalink = "/guides/paper/";
  await f.save();
  const edited = await merge(base, f.handoff);
  const moved = edited.candidate.snapshot.pages.find((p) => p.permalink === a.permalink)!;
  assert.deepEqual(moved.aliases, ["/n/a/", "/notes/paper-lamp/"]);
  assert.equal(moved.originalPermalink, "/notes/paper-lamp/");
  assert.equal(edited.reviewRequired[0].reason, "ADDRESS_CHANGE");
  f.request.changes.push({ ...a, operation: "create", previousPermalink: undefined });
  await f.save();
  await assert.rejects(merge(base, f.handoff), { code: "ROUTE_CONFLICT" });
});

test("移动目录不改文章地址。明确关联且整组移动才沿用原目录地址", async (t) => {
  const f = await fixture(t);
  const base = await loadBundle(f.source.dir);
  const a = f.request.changes[0];
  const to = ["手作", "新目录"];
  f.request.directoryMoves = [{ from: a.directory, to }];
  a.directory = to;
  await f.save();
  await assert.rejects(merge(base, f.handoff), { code: "ROUTE_CONFLICT" });
  f.request.changes.push({
    ...a,
    title: "乙",
    previousPermalink: "/n/b/",
    permalink: "/n/b/",
    firstPublished: "2026-01-03",
  });
  await f.save();
  const { candidate } = await merge(base, f.handoff);
  assert.deepEqual(candidate.snapshot.directories[1], { path: to, permalink: "/d/lanterns/" });
  assert.deepEqual(
    candidate.snapshot.pages.map((p) => p.permalink),
    ["/n/a/", "/n/b/", "/n/c/"],
  );
});

test("显式撤稿保留地址占用，未选引用不会被静默改写", async (t) => {
  const f = await fixture(t);
  const base = await loadBundle(f.source.dir);
  f.request.changes = [];
  f.request.withdrawals = ["/n/b/"];
  await f.save();
  await assert.rejects(merge(base, f.handoff), { code: "DEPENDENCY_CONFLICT" });
  f.request.withdrawals = ["/n/c/"];
  await f.save();
  const { candidate, reviewRequired } = await merge(base, f.handoff);
  assert.deepEqual(candidate.snapshot.retiredRoutes, ["/n/c/"]);
  assert.equal(reviewRequired[0].reason, "WITHDRAWAL");
  candidate.snapshot.pages[0].aliases.push("/n/c/");
  assert.throws(() => validateBundle(candidate), { code: "ROUTE_CONFLICT" });
});

test("编辑首发日、无效日期、未知交接字段与未确认的私人引用均阻断", async (t) => {
  const f = await fixture(t);
  const base = await loadBundle(f.source.dir);
  const initial = f.request.changes[0];
  for (const [change, code] of [
    [{ firstPublished: "2026-02-02" }, "SOURCE_CHANGED"],
    [{ updatedAt: "2026-02-30" }, "INVALID_REQUEST"],
    [{ sourceVaultPath: "synthetic" }, "INVALID_REQUEST"],
    [{ markdownRef: undefined, markdown: "[失联](/n/missing/)" }, "DEPENDENCY_CONFLICT"],
    [{ directory: ["a/b"] }, "INVALID_REQUEST"],
    [{ visibility: "unlisted", showInDirectory: true }, "INVALID_REQUEST"],
  ] as const) {
    f.request.changes = [{ ...initial, ...change } as Change];
    await f.save();
    await assert.rejects(merge(base, f.handoff), { code });
  }
});

test("新增与放宽可见性分开报告，未列出页的普通链接须独立核对", async (t) => {
  const f = await fixture(t);
  const base = await loadBundle(f.source.dir);
  const a = f.request.changes[0];
  a.markdownRef = undefined;
  a.markdown = "[试读](/n/c/)";
  f.request.changes.push({
    ...a,
    operation: "create",
    previousPermalink: undefined,
    permalink: "/n/new/",
    markdown: "公开可搜",
    showInDirectory: false,
  });
  await f.save();
  const planned = await merge(base, f.handoff);
  assert.deepEqual(planned.effects.created, ["/n/new/"]);
  assert.deepEqual(planned.reviewRequired, [
    { reason: "UNLISTED_LINK", permalink: "/n/a/", related: "/n/c/" },
  ]);
  f.request.changes = [
    { ...a, previousPermalink: "/n/c/", permalink: "/n/c/", firstPublished: "2026-01-04" },
  ];
  await f.save();
  assert.deepEqual(
    (await merge(base, f.handoff)).reviewRequired.map((r) => r.reason),
    ["NOW_PUBLIC", "NOW_LISTED"],
  );
});

test("仅接受所选包内的直接文件，禁止父目录、符号链接、私有标记和未批准的运行时资源", async (t) => {
  const f = await fixture(t);
  const base = await loadBundle(f.source.dir);
  const page = f.request.changes[0];
  page.markdownRef = "../outside.md";
  await f.save();
  await assert.rejects(merge(base, f.handoff), { code: "INVALID_REQUEST" });
  page.markdownRef = "pages/a.md";
  await f.save();
  const pagesDir = path.join(f.handoff, "pages");
  await rename(pagesDir, path.join(f.dir, "outside"));
  await symlink(path.join(f.dir, "outside"), pagesDir);
  await assert.rejects(merge(base, f.handoff), { code: "UNSAFE_INPUT" });
  for (const text of [
    "[[私人目标]]",
    "<!-- kv2-private -->",
    "<script>42</script>",
    "~~~dataview\nTABLE\n~~~",
    "[x](file:///tmp/fixture)",
    "[x](%2FUsers%2Fsynthetic)",
    "90-Support/Sites/demo",
    "sourceVaultPath: synthetic",
    "---\npublish: true\n---\n正文",
    "```tasks\nnot done\n```",
  ]) {
    assert.throws(() => checkMarkdown(text), { code: "UNSAFE_INPUT" });
  }
  checkMarkdown("~~~js\nconsole.log('[[示例]]')\n~~~\n\n- [ ] 手写事项\n\n`[[示例]]`");
});

test("附件校验绑定文件类型与字节，甲不能覆盖未选乙共享的图片", async (t) => {
  const f = await fixture(t);
  const base = await loadBundle(f.source.dir);
  const a = f.request.changes[0];
  const ref = "assets/shared.svg";
  const markup = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="3"/></svg>';
  const asset: Asset = {
    ref,
    publicPath: "/images/shared.svg",
    mediaType: "image/svg+xml",
    bytes: Buffer.byteLength(markup),
    sha256: hash(markup),
  };
  const body = "![纸灯](/images/shared.svg)";
  await mkdir(path.join(f.handoff, "assets"));
  const img = path.join(f.handoff, ref);
  await writeFile(img, markup);
  await writeFile(path.join(f.handoff, "pages/a.md"), body);
  a.assets = [asset];
  await f.save();
  const first = await merge(base, f.handoff);
  assert.deepEqual(first.effects.changedAssets, [asset.publicPath]);
  await writeFile(img, markup.replace("3", "4"));
  await assert.rejects(merge(base, f.handoff), { code: "ASSET_MISMATCH" });
  const b = first.candidate.snapshot.pages[1];
  b.assets = first.candidate.snapshot.pages[0].assets;
  b.markdownSha256 = hash(body);
  first.candidate.files.set(b.markdownRef, Buffer.from(body));
  asset.sha256 = hash(await readFile(img));
  await f.save();
  await assert.rejects(merge(first.candidate, f.handoff), { code: "ASSET_MISMATCH" });
  const active = '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>';
  await writeFile(img, active);
  asset.sha256 = hash(active);
  asset.bytes = Buffer.byteLength(active);
  await f.save();
  await assert.rejects(merge(base, f.handoff), { code: "UNSAFE_INPUT" });
});

test("计划摘要、有效期、冻结候选和基准漂移均须复核", async (t) => {
  const f = await fixture(t);
  await initialize(f.state, f.source);
  const result = await plan(f.state, f.handoff);
  const check = () => reopen(f.state, result.planId, result.inputDigest);
  await assert.rejects(reopen(f.state, result.planId, "a".repeat(64)), { code: "SOURCE_CHANGED" });
  await assert.rejects(reopen(f.state, "../package", result.inputDigest), { code: "INVALID_REQUEST" });
  const clock = t.mock.method(Date, "now", () => Date.parse(result.expiresAt) + 1);
  await assert.rejects(check(), { code: "PLAN_EXPIRED" });
  clock.mock.restore();
  const live = await check();
  await writeFile(path.join(live.dir, "content", live.bundle.snapshot.pages[0].markdownRef), "内容已替换");
  await assert.rejects(check(), { code: "BASE_MISMATCH" });
  await writeFile(path.join(f.state, "baseline/content/pages/a.md"), "基准也已变化");
  await assert.rejects(plan(f.state), { code: "BASE_MISMATCH" });
});

test("拒绝把私人工作区中的文件当作交接包，输出不能写入源码仓库", async (t) => {
  const f = await fixture(t);
  await initialize(f.state, f.source);
  await mkdir(path.join(f.handoff, ".obsidian"));
  await assert.rejects(plan(f.state, f.handoff), { code: "UNSAFE_INPUT" });
  await assert.rejects(exportSnapshot(f.state, process.cwd()), { code: "UNSAFE_INPUT" });
  await assert.rejects(exportSnapshot(f.state, path.join(f.handoff, "backup")), { code: "UNSAFE_INPUT" });
});

test("交接包选择与目标只在本机检查，插件按固定样例可复核基准和候选摘要", async (t) => {
  const f = await fixture(t);
  const initial = await initialize(f.state, f.source);
  const result = await plan(f.state, f.handoff);
  const expected = JSON.parse(await readFile(path.join(f.dir, "expected.json"), "utf8"));
  assert.deepEqual(
    {
      snapshotDigest: initial.snapshotDigest,
      requestDigest: result.requestDigest,
      candidateDigest: result.candidateDigest,
      effects: result.effects,
      reviewRequired: result.reviewRequired,
    },
    expected,
  );
  const description = spawnSync(
    process.execPath,
    ["--import", "tsx", "publisher/cli.ts", "describe", "--state", f.state, "--protocol-version", "1"],
    { encoding: "utf8" },
  );
  assert.equal(description.status, 0);
  const response = JSON.parse(description.stdout);
  conform(response);
  assert.deepEqual(response.sites, [{ siteId: "demo", target: initial.target }]);
});
