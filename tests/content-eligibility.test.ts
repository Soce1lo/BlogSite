import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import matter from "gray-matter";
import { checkPublishContent } from "../scripts/check-publish-content";
import { exportMicrolight } from "../scripts/export-microlight";
import { isGeneratedEntry, type SiteEntry } from "../src/lib/content";
import { buildSearchItems } from "../src/lib/search";

test("受管副本省略 draft 时仍须有已发布的来源", async (t) => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "blogsite-eligibility-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = path.join(root, "site");
  const content = path.join(repo, "src", "content");
  for (const collection of ["blog", "notes", "projects"]) {
    await mkdir(path.join(content, collection), { recursive: true });
  }
  const notes = path.join(content, "notes");

  type Frontmatter = Partial<Pick<SiteEntry["data"], "draft" | "managedBy" | "sourcePublishStatus" | "visibility">>;
  const cases: Record<string, Frontmatter> = {
    "source-draft": { managedBy: "vault-sync", sourcePublishStatus: "draft" },
    "missing-source-status": { managedBy: "vault-sync", visibility: "unlisted" },
    "explicit-draft": { managedBy: "vault-sync", sourcePublishStatus: "draft", draft: true },
    "published-public": { managedBy: "vault-sync", sourcePublishStatus: "published" },
    "published-unlisted": { managedBy: "vault-sync", sourcePublishStatus: "published", visibility: "unlisted" },
    "legacy-public": {},
  };
  const entries: SiteEntry[] = [];

  for (const [id, fields] of Object.entries(cases)) {
    const frontmatter = {
      title: id,
      description: "合成内容",
      pubDate: new Date("2026-06-01"),
      category: "测试",
      tags: [],
      visibility: "public" as const,
      sourceVaultPath: `Notes/${id}.md`,
      ...fields,
    };
    await writeFile(path.join(notes, `${id}.md`), matter.stringify("正文。\n", frontmatter));
    entries.push({ collection: "notes", id, data: { draft: false, ...frontmatter } });
  }

  await t.test("发布门禁拦截来源状态不符的副本", async () => {
    const result = await checkPublishContent({ contentPath: content, publicPath: path.join(repo, "public") });
    assert.deepEqual(result.errors.map(({ file, code }) => `${file}: ${code}`).sort(), [
      "notes/missing-source-status.md: draft-provenance-mismatch",
      "notes/source-draft.md: draft-provenance-mismatch",
    ]);
  });

  await t.test("详情页接受合规的未列出页面，搜索只收录公开内容", () => {
    assert.deepEqual(entries.filter(isGeneratedEntry).map(({ id }) => id), [
      "published-public",
      "published-unlisted",
      "legacy-public",
    ]);
    assert.deepEqual(buildSearchItems(entries).map((item) => item.path), [
      "notes/published-public/",
      "notes/legacy-public/",
    ]);
  });

  await t.test("直接构建也会因来源异常停止", async () => {
    const project = path.resolve(import.meta.dirname, "..");
    await symlink(path.join(project, "node_modules"), path.join(repo, "node_modules"), "dir");
    await mkdir(path.join(repo, "src", "lib"));
    await mkdir(path.join(repo, "src", "pages"));
    await copyFile(path.join(project, "src", "content.config.ts"), path.join(repo, "src", "content.config.ts"));
    await copyFile(path.join(project, "src", "lib", "content.ts"), path.join(repo, "src", "lib", "content.ts"));
    await writeFile(path.join(repo, "astro.config.mjs"),
      'export default { cacheDir: "./.astro-cache/", vite: { cacheDir: "./.vite-cache/" } };\n');
    await writeFile(path.join(repo, "src", "pages", "index.astro"), "<p>合成站点</p>");
    const build = promisify(execFile)(path.join(project, "node_modules", ".bin", "astro"), ["build"], { cwd: repo });
    await assert.rejects(build, (error: Error & { stderr?: string }) => {
      assert.match(error.stderr ?? "", /missing-source-status|source-draft/u);
      assert.match(error.stderr ?? "", /生成详情页的受管副本必须来自 publish_status: published/u);
      return true;
    });
  });

  await t.test("ECS 遇到来源异常时停止整批导出，修正后可重试", async () => {
    const output = path.join(root, "export");
    for (const id of ["missing-source-status", "source-draft"]) {
      await assert.rejects(exportMicrolight(output, repo), new RegExp(`${id}.*来源状态`, "u"));
      await assert.rejects(access(output), { code: "ENOENT" });
      const file = path.join(notes, `${id}.md`);
      const { content: body, data } = matter(await readFile(file, "utf8"));
      await writeFile(file, matter.stringify(body, { ...data, draft: true, sourcePublishStatus: "draft" }));
    }
    await exportMicrolight(output, repo);
    const exported = await readdir(path.join(output, "content", "notes"));
    assert.deepEqual(exported.sort(), entries.filter(isGeneratedEntry).map(({ id }) => `${id}.md`).sort());
    const policy = JSON.parse(await readFile(path.join(output, "content-policy.json"), "utf8"));
    assert.equal(policy.unlistedPatterns, "notes/published-unlisted.md");
  });
});
