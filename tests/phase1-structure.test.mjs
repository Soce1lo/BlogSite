import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import test from "node:test";

const requiredFiles = [
  ".github/workflows/deploy.yml",
  ".gitignore",
  "README.md",
  "astro.config.mjs",
  "docs/codex-maintenance-guide.md",
  "docs/publishing-guide.md",
  "docs/vault-sync-guide.md",
  "package.json",
  "publish.config.ts",
  "public/favicon.svg",
  "public/images/.gitkeep",
  "src/content.config.ts",
  "src/layouts/BaseLayout.astro",
  "src/layouts/ContentLayout.astro",
  "src/pages/about.astro",
  "src/pages/blog/[...slug].astro",
  "src/pages/blog/index.astro",
  "src/pages/index.astro",
  "src/pages/notes/[...slug].astro",
  "src/pages/notes/index.astro",
  "src/pages/projects/[...slug].astro",
  "src/pages/projects/index.astro",
  "src/pages/rss.xml.js",
  "src/styles/global.css",
  "tsconfig.json",
];

test("Phase 1 必需文件完整", () => {
  for (const file of requiredFiles) {
    assert.equal(existsSync(file), true, `缺少 ${file}`);
  }
});

test("三个内容集合保留初始示例内容", () => {
  const exampleFiles = {
    blog: "welcome-to-blogsite.md",
    notes: "content-boundaries.md",
    projects: "blogsite-v1.md",
  };

  for (const collection of ["blog", "notes", "projects"]) {
    const directory = `src/content/${collection}`;
    assert.equal(existsSync(directory), true, `缺少 ${directory}`);
    const entries = readdirSync(directory).filter((file) => file.endsWith(".md"));
    assert.ok(entries.includes(exampleFiles[collection]), `${collection} 应保留示例内容`);
  }
});

test("发布配置不包含本机绝对路径", () => {
  const config = readFileSync("publish.config.ts", "utf8");
  assert.doesNotMatch(config, /\/Users\//, "发布配置不得包含本机绝对路径");
});

test("Astro 日落后仅保留兼容性构建，源码分支不再部署网站", () => {
  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
  assert.match(workflow, /pnpm build:astro/);
  assert.doesNotMatch(workflow, /deploy-pages|upload-pages-artifact|pages:\s*write|id-token:\s*write|^\s*push:/m);
  const quartz = readFileSync(".github/workflows/publisher.yml", "utf8");
  assert.match(quartz, /pnpm test:quartz/);
  assert.match(quartz, /^\s*-\s*run:\s*pnpm build\s*$/m);
  assert.doesNotMatch(quartz, /deploy-pages|upload-pages-artifact|pages:\s*write|id-token:\s*write|sync:vault|BLOGSITE_VAULT_PATH/);
  assert.doesNotMatch(workflow, /sync:vault/);
  assert.doesNotMatch(workflow, /KnowledgeVault|Obsidian Vault/);
});
