import assert from "node:assert/strict";
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import matter from "gray-matter";
import { exportMicrolight } from "../scripts/export-microlight";

async function setup(t: TestContext) {
  const workspace = await mkdtemp(path.join(tmpdir(), "microlight-export-test-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const repo = path.join(workspace, "blogsite");
  const output = path.join(workspace, "export");
  const source = path.join(repo, "src", "content");
  for (const name of ["blog", "notes", "projects"]) {
    await mkdir(path.join(source, name), { recursive: true });
  }
  await mkdir(path.join(repo, "public", "images"), { recursive: true });
  const entry = (file: string, body: string, fields: Record<string, unknown> = {}) =>
    writeFile(path.join(source, file), matter.stringify(body, {
      title: "测试标题",
      description: "测试摘要",
      category: "测试分类",
      pubDate: "2026-06-20",
      visibility: "public",
      draft: false,
      sourceVaultPath: "Private/example.md",
      ...fields,
    }));
  return { workspace, repo, output, entry };
}

test("导出公开与未列出详情、已引用资源、公开字段和可解析的站内链接", async (t) => {
  const { repo, output, entry } = await setup(t);
  await entry("blog/published.md", [
    "[同集合](../another-post/)",
    "[跨集合](../../notes/unlisted-note/#细节)",
    '[旧站](<https://soce1lo.github.io/BlogSite/notes/unlisted-note/> "标题")',
    "[外站](https://example.com/news/)",
    "[页内](#heading)",
    "![图](/images/cover.svg)",
    "![同一张图](/BlogSite/images/cover.svg)",
    "`![行内示例](/images/code.svg)`",
    "",
    "~~~md",
    "[代码示例](../../notes/not-in-site/)",
    "~~~",
  ].join("\n"), {
    updatedDate: "2026-06-22",
    topic: "示例主题",
    series: "示例系列",
    seriesOrder: 2,
    outputKind: "learned",
    tags: ["示例"],
    managedBy: "vault-sync",
    sourcePublishStatus: "published",
    privateProperty: "internal-name",
  });
  await entry("blog/another-post.md", "另一个公开条目");
  await entry("notes/unlisted-note.md", "## 细节", { visibility: "unlisted" });
  await entry("projects/draft-project.md", "![草稿图](/images/draft.svg)", { draft: true });
  await writeFile(path.join(repo, "public/images/cover.svg"), "<svg/>");
  await writeFile(path.join(repo, "public/images/unused.svg"), "<svg/>");
  await writeFile(path.join(repo, "public/images/draft.svg"), "<svg/>");

  assert.deepEqual(await exportMicrolight(output, repo), {
    public: 2,
    unlisted: 1,
    drafts: 1,
    assets: 1,
    links: 3,
  });
  const text = await readFile(path.join(output, "content/blog/published.md"), "utf8");
  const { data, content } = matter(text);
  assert.deepEqual(data, {
    publish: true,
    comment: true,
    title: "测试标题",
    description: "测试摘要",
    created: "2026-06-20",
    published: "2026-06-20",
    modified: "2026-06-22",
    category: "测试分类",
    topic: "示例主题",
    series: "示例系列",
    outputKind: "learned",
    seriesOrder: 2,
    tags: ["示例"],
  });
  assert.ok(content.includes("[同集合](/blog/another-post)"));
  assert.ok(content.includes("[跨集合](/notes/unlisted-note#%E7%BB%86%E8%8A%82)"));
  assert.ok(content.includes('[旧站](</notes/unlisted-note> "标题")'));
  assert.ok(content.includes("[外站](https://example.com/news/)"));
  assert.ok(content.includes("[页内](#heading)"));
  assert.ok(content.includes("![图](/images/cover.svg)"));
  assert.ok(content.includes("![同一张图](/images/cover.svg)"));
  assert.ok(content.includes("`![行内示例](/images/code.svg)`"));
  assert.ok(content.includes("[代码示例](../../notes/not-in-site/)"));
  const unlisted = matter(await readFile(path.join(output, "content/notes/unlisted-note.md"), "utf8")).data;
  assert.equal(unlisted.publish, true);
  assert.equal(Object.hasOwn(unlisted, "comment"), false);
  assert.deepEqual(JSON.parse(await readFile(path.join(output, "content-policy.json"), "utf8")), {
    ignorePatterns: "",
    unlistedPatterns: "notes/unlisted-note.md",
    directoryHiddenPatterns: "",
  });
  assert.equal(await readFile(path.join(output, "content/images/cover.svg"), "utf8"), "<svg/>");
  await assert.rejects(access(path.join(output, "content/projects/draft-project.md")), { code: "ENOENT" });
  await assert.rejects(access(path.join(output, "content/images/unused.svg")), { code: "ENOENT" });
  await assert.rejects(access(path.join(output, "content/images/draft.svg")), { code: "ENOENT" });
  await assert.rejects(exportMicrolight(output, repo), { code: "EEXIST" });
});

test("站内链接指向草稿时，导出在写入前失败", async (t) => {
  const { repo, output, entry } = await setup(t);
  await entry("blog/public.md", "[草稿](../../notes/draft-note/)");
  await entry("notes/draft-note.md", "草稿正文", { draft: true });
  await assert.rejects(exportMicrolight(output, repo), /local|没有可导出的目标/u);
  await assert.rejects(access(output), { code: "ENOENT" });
});

test("导出拒绝位于仓库内的目标和指向外部的 public 资源链接", async (t) => {
  const { workspace, repo, output, entry } = await setup(t);
  const outside = path.join(workspace, "outside.svg");
  await writeFile(outside, "<svg/>");
  await symlink(outside, path.join(repo, "public/images/outside.svg"));
  await entry("blog/public.md", "![外部文件](/images/outside.svg)");
  await assert.rejects(exportMicrolight(path.join(repo, "export"), repo), /仓库外/u);
  await assert.rejects(exportMicrolight(output, repo), /符号链接/u);
  await assert.rejects(access(output), { code: "ENOENT" });
});

test("关于和探索主题复用公开正文和文章关系，单独排除在公开文章索引外", async (t) => {
  const { repo, output, entry } = await setup(t);
  const about = [
    '<BaseLayout title="关于 Soce1lo" description="作者摘要">',
    "<h1>关于 Soce1lo</h1><p>作者署语。</p>",
    '<article><p>作者公开正文。<a href={withBase("rss.xml")}>订阅</a></p></article>',
    "</BaseLayout>",
  ].join("\n");
  await mkdir(path.join(repo, "src/pages"));
  await writeFile(path.join(repo, "src/pages/about.astro"), about);
  await entry("blog/obsidian-personal-knowledge-management-skill.md", "文章原文", {
    title: "知识系统总览",
    series: "KnowledgeVault 实践",
  });
  await entry("notes/hidden.md", "未列出原文", {
    title: "未列出文章",
    visibility: "unlisted",
    tags: ["knowledge-management"],
  });
  await entry("notes/draft.md", "草稿原文", {
    title: "草稿",
    draft: true,
    topic: "Obsidian",
  });

  assert.deepEqual(await exportMicrolight(output, repo, true), {
    public: 1,
    unlisted: 1,
    drafts: 1,
    assets: 0,
    links: 0,
    navigation: 3,
  });
  const readPage = async (file: string) => matter(await readFile(path.join(output, "content", file), "utf8"));
  const aboutPage = await readPage("about.md");
  assert.deepEqual(aboutPage.data, {
    title: "关于 Soce1lo",
    description: "作者摘要",
    publish: true,
    navigation: true,
  });
  assert.match(aboutPage.content, /作者署语。/u);
  assert.match(aboutPage.content, /作者公开正文。<a href="\/index.xml">订阅<\/a>/u);
  const explore = await readPage("explore/index.md");
  assert.match(explore.content, /\]\(\/explore\/knowledge-systems\)/u);
  assert.match(explore.content, /\]\(\/blog\/obsidian-personal-knowledge-management-skill\)/u);
  const thread = await readPage("explore/knowledge-systems.md");
  assert.match(thread.content, /初读顺序\n\n1\. 总览 · \[知识系统总览\]/u);
  for (const page of [explore, thread]) {
    assert.equal(page.data.navigation, true);
    assert.doesNotMatch(page.content, /未列出文章|草稿|\/notes\/(?:hidden|draft)/u);
  }
  const policy = JSON.parse(await readFile(path.join(output, "content-policy.json"), "utf8"));
  assert.equal(policy.unlistedPatterns, [
    "notes/hidden.md",
    "about.md",
    "explore/index.md",
    "explore/knowledge-systems.md",
  ].join("\n"));
});
