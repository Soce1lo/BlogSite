import assert from "node:assert/strict";
import test from "node:test";
import { getBaseline } from "../publisher/v2/plans";
import { publicMetadata } from "./helpers/public-metadata";

test("按永久地址仅更新作者选中的公开字段，未选页和地址历史沿用基准", async t => {
  const { page, base, submit, env } = await publicMetadata(t);
  const selected = { tags: ["纸灯", "Light", "light"], description: "经确认的纸灯摘要" };
  const plan = await submit(selected);
  assert.deepEqual(plan.effects.updated, [page.permalink]);
  assert.deepEqual(plan.effects.created, []);
  assert.deepEqual(plan.effects.moved, []);
  assert.deepEqual(plan.effects.withdrawn, []);
  assert.equal(plan.effects.details.length, 1);
  const { before, after } = plan.effects.details[0];
  assert.deepEqual(before, base.pages[0]);
  assert.deepEqual(after!.tags, selected.tags);
  assert.equal(after!.description, selected.description);
  assert.equal(after!.originalPermalink, page.originalPermalink);
  assert.equal(after!.firstPublished, page.firstPublished);
  assert.deepEqual(after!.aliases, page.aliases);
  assert.equal(after!.markdownSha256, before!.markdownSha256);
  assert.notEqual(after!.pageDigest, before!.pageDigest);
  assert.deepEqual((await getBaseline(env)).pages, base.pages);
  assert.equal(env.journal.held(), undefined);
});

test("公开标签原本为空时兼容缺省和空数组，换包内文件名、重复提交或只改私人候选都不产生发布计划", async t => {
  for (const empty of [true, false]) {
    const { submit, page } = await publicMetadata(t, p => {
      if (empty) p.tags = [];
      else delete p.tags;
    });
    for (const tags of [undefined, []]) {
      await assert.rejects(submit({ tags, description: page.description }), { code: "NO_PUBLIC_CHANGE" });
    }
  }
  const { submit, page } = await publicMetadata(t);
  await assert.rejects(submit({ tags: page.tags, description: page.description }), { code: "NO_PUBLIC_CHANGE" });
});

test("完整更新没有携带原公开标签或摘要时删除旧值，不从正文或来源属性补回", async t => {
  const { submit, page } = await publicMetadata(t);
  for (const fields of [{}, { tags: [] }]) {
    const plan = await submit(fields);
    const { before, after } = plan.effects.details[0];
    assert.deepEqual(plan.effects.updated, [page.permalink]);
    assert.deepEqual(before?.tags, ["旧标签"]);
    assert.equal(before?.description, page.description);
    assert.deepEqual(after?.tags ?? [], []);
    assert.equal(after?.description, undefined);
  }
});

test("公开交接拒绝私人字段、原始属性区、路径、明文及编码双链，错误不回显输入", async t => {
  const { submit } = await publicMetadata(t);
  const marker = "synthetic-private-note";
  const rejects = (code: string) => (error: Error & { code?: string }) =>
    error.code === code && !JSON.stringify(error).includes(marker) && !error.message.includes(marker);
  for (const value of ["[[" + marker + "]]", "%5B%5B" + marker + "%5D%5D", "&#91;&#91;" + marker + "]]",
    "~/" + marker, "obsidian://open?file=" + marker, "file:///" + marker, ".obsidian/" + marker]) {
    await assert.rejects(submit({ tags: [value] }), rejects("UNSAFE_INPUT"));
    await assert.rejects(submit({ description: value }), rejects("UNSAFE_INPUT"));
    await assert.rejects(submit({}, Buffer.from(value)), rejects("UNSAFE_INPUT"));
  }
  await assert.rejects(submit({}, Buffer.from("---\ntags: [" + marker + "]\n---\n正文")), rejects("UNSAFE_INPUT"));
  await assert.rejects(submit({ ...{ sourceVaultPath: marker }, tags: [] }), rejects("INVALID_REQUEST"));
  await assert.rejects(submit({ description: "" }), rejects("UNSAFE_INPUT"));
  const safe = await submit({ description: "参阅 docs/users/guide.md" }, Buffer.from("教学示例 `[[链接]]`"));
  assert.equal(safe.effects.updated.length, 1);
});
