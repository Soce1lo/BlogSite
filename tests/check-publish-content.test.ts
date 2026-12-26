import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";
import { checkPublishContent } from "../scripts/check-publish-content";

async function writeText(filePath: string, content: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, content, "utf8");
}

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), "blogsite-check-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, contentPath: path.join(root, "content"), publicPath: path.join(root, "public") };
}

test("命令行只检查仓库公开副本，停用的来源及输出变量不能改写检查范围", async (t) => {
  const { root } = await fixture(t);
  await writeText(path.join(root, "outside.md"), "[[不应读取]]");
  const run = (env: NodeJS.ProcessEnv) => promisify(execFile)(process.execPath,
    ["--import", "tsx", "scripts/check-publish-content.ts"], { env });
  const baseline = await run(process.env);
  const { stdout } = await run({
    ...process.env,
    BLOGSITE_VAULT_PATH: root,
    BLOGSITE_CONTENT_OUTPUT_PATH: root,
    BLOGSITE_IMAGE_OUTPUT_PATH: path.join(root, "images"),
    BLOGSITE_REVIEWED_PREVIEW: root,
  });
  assert.match(stdout, /scanned=[1-9]\d*, errors=0/u);
  assert.equal(stdout, baseline.stdout, "图片告警及正文检查结果都须一致");
});

test("站外本机图片和符号链接不能通过公开副本引用，普通缺图仍只给告警", async (t) => {
  const { root, contentPath, publicPath } = await fixture(t);
  const outside = path.join(root, "outside");
  await writeText(path.join(outside, "diagram.png"), "synthetic");
  await mkdir(publicPath);
  await symlink(outside, path.join(publicPath, "linked"), "dir");
  await symlink(path.join(outside, "diagram.png"), path.join(publicPath, "alias.png"), "file");
  await writeText(path.join(contentPath, "notes", "sample.md"), [
    "---", "title: 公开样例", "description: 边界校验", "pubDate: 2026-06-01",
    "sourceVaultPath: Notes/Sample.md", "---",
    "![越界](../../outside/diagram.png)", "![越界缺图](../../outside/absent.png)",
    "![目录链接](/linked/diagram.png)", "![文件链接](/alias.png)", "![普通缺图](/missing.png)",
  ].join("\n"));
  const { errors, warnings } = await checkPublishContent({ contentPath, publicPath });
  assert.deepEqual(errors.map(issue => issue.code), Array(4).fill("unsafe-image-path"));
  assert.deepEqual(warnings.map(issue => issue.code), ["missing-image"]);
  assert.doesNotMatch(JSON.stringify(errors), /outside|absent|diagram|alias/u);
});

test("拒绝把符号链接当成公开副本根目录", async (t) => {
  const { root, contentPath, publicPath } = await fixture(t);
  const alternate = path.join(root, "other");
  await mkdir(alternate);
  await symlink(alternate, contentPath, "dir");
  await assert.rejects(checkPublishContent({ contentPath, publicPath }), /公开副本目录/u);
});

test("公开副本仍拒绝 Daily 来源和缺失的受管发布状态", async (t) => {
  const { contentPath, publicPath } = await fixture(t);
  await writeText(path.join(contentPath, "notes", "daily.md"), [
    "---", "title: 记录", "description: 合成记录", "pubDate: 2026-06-01",
    "sourceVaultPath: Daily/synthetic.md", "managedBy: vault-sync", "---", "样例",
  ].join("\n"));
  const result = await checkPublishContent({ contentPath, publicPath });
  assert.deepEqual(result.errors.map(issue => issue.code).sort(), ["daily-source", "draft-provenance-mismatch"]);
});

test("发布检查区分严重错误与缺失图片 warning", async (t) => {
  const { contentPath, publicPath } = await fixture(t);

  await writeText(
    path.join(contentPath, "blog", "bad.md"),
    `---
title: "不安全内容"
description: "用于验证检查器。"
pubDate: 2026-06-01
draft: false
category: "测试"
tags: []
visibility: public
sourceVaultPath: "/Users/example/Vault/Bad.md"
managedBy: vault-sync
sourcePublishStatus: draft
---

残留 [[双链]]、file://private/path 和 ![缺失](/images/missing.png)。
`,
  );

  const result = await checkPublishContent({ contentPath, publicPath });
  const errorCodes = result.errors.map((issue) => issue.code);
  const warningCodes = result.warnings.map((issue) => issue.code);

  assert.ok(errorCodes.includes("residual-wikilink"));
  assert.ok(errorCodes.includes("absolute-local-path"));
  assert.ok(errorCodes.includes("file-url"));
  assert.ok(errorCodes.includes("draft-provenance-mismatch"));
  assert.ok(warningCodes.includes("missing-image"));
});

test("发布检查允许正文代码块说明 private 发布状态", async (t) => {
  const { contentPath, publicPath } = await fixture(t);

  await writeText(
    path.join(contentPath, "blog", "status-example.md"),
    `---
title: "发布状态说明"
description: "用于验证正文代码块不会被误判。"
pubDate: 2026-06-01
draft: false
category: "测试"
tags: []
visibility: public
sourceVaultPath: "Notes/Status.md"
---

\`\`\`yaml
publish_status: private
\`\`\`
`,
  );

  const result = await checkPublishContent({ contentPath, publicPath });

  assert.deepEqual(result.errors, []);
});

test("发布检查忽略代码围栏中的双链和图片示例", async (t) => {
  const { contentPath, publicPath } = await fixture(t);

  await writeText(
    path.join(contentPath, "blog", "fenced-markdown.md"),
    `---
title: "围栏中的 Markdown 示例"
description: "用于验证代码示例不会被当作公开正文。"
pubDate: 2026-06-01
draft: false
category: "测试"
tags: []
visibility: public
sourceVaultPath: "Notes/Fenced Markdown.md"
---

~~~md
[[代码中的双链]]
![[代码中的嵌入图片.png]]
![代码中的 Markdown 图片](missing.png)
~~~
`,
  );

  const result = await checkPublishContent({ contentPath, publicPath });

  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
});

test("发布检查允许安全相对说明路径、站内路径和可解析图片路径", async (t) => {
  const { contentPath, publicPath } = await fixture(t);

  await writeText(path.join(publicPath, "images", "known", "pic.png"), "image");
  await writeText(path.join(contentPath, "blog", "images", "relative.png"), "relative");
  await writeText(
    path.join(contentPath, "blog", "safe-paths.md"),
    `---
title: "安全路径说明"
description: "用于验证说明路径不会被误判。"
pubDate: 2026-06-01
draft: false
category: "测试"
tags: []
visibility: public
sourceVaultPath: "_system/migration/report.md"
---

正文提到 _system/migration/report.md、../examples/demo.md、scripts/example.mjs、
/blog/some-slug/?from=guide#section 和 [锚点](#local-anchor)。

\`\`\`bash
node scripts/example.mjs --input ../examples/demo.md
\`\`\`

![公开图片](/images/known/pic.png)
![相对图片](images/relative.png)
`,
  );

  const result = await checkPublishContent({ contentPath, publicPath });

  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
});

test("发布检查拒绝绕过 Pages base path 的站内根路径链接", async (t) => {
  const { contentPath, publicPath } = await fixture(t);

  await writeText(
    path.join(contentPath, "notes", "root-link.md"),
    `---
title: "根路径链接"
description: "用于验证 GitHub Pages 子路径门禁。"
pubDate: 2026-07-24
draft: false
category: "测试"
tags: []
visibility: public
sourceVaultPath: "60-Publish/Root Link.md"
managedBy: vault-sync
sourcePublishStatus: published
---

[错误链接](/notes/other-note/)
[正确链接](../other-note/)

\`\`\`md
[代码示例](/blog/example/)
\`\`\`
`,
  );

  const result = await checkPublishContent({ contentPath, publicPath });

  assert.deepEqual(
    result.errors.filter((issue) => issue.code === "site-root-content-link"),
    [
      {
        file: "notes/root-link.md",
        code: "site-root-content-link",
        message: "站内内容链接必须使用相对路径: /notes/other-note/",
      },
    ],
  );
});

test("发布检查拒绝本机绝对路径、sourceVaultPath 绝对路径和 file URL", async (t) => {
  const { contentPath, publicPath } = await fixture(t);

  await writeText(
    path.join(contentPath, "blog", "local-body.md"),
    `---
title: "本机路径泄露"
description: "用于验证正文路径泄露。"
pubDate: 2026-06-01
draft: false
category: "测试"
tags: []
visibility: public
sourceVaultPath: "Notes/Local Body.md"
---

/Users/example/Vault/Note.md
/home/example/Vault/Note.md
C:\\Users\\example\\Vault\\Note.md
file:///Users/example/Vault/Note.md
`,
  );
  await writeText(
    path.join(contentPath, "blog", "absolute-source.md"),
    `---
title: "绝对来源路径"
description: "用于验证来源路径泄露。"
pubDate: 2026-06-01
draft: false
category: "测试"
tags: []
visibility: public
sourceVaultPath: "/tmp/KnowledgeVault/Article.md"
---

合成内容。
`,
  );
  await writeText(
    path.join(contentPath, "blog", "home-body.md"),
    `---
title: "Home 路径泄露"
description: "用于验证 /home 绝对路径。"
pubDate: 2026-06-01
draft: false
category: "测试"
tags: []
visibility: public
sourceVaultPath: "Notes/Home Body.md"
---

/home/example/Vault/Note.md
`,
  );

  const result = await checkPublishContent({ contentPath, publicPath });
  const codes = result.errors.map((issue) => issue.code);

  assert.ok(codes.includes("absolute-local-path"));
  assert.ok(codes.includes("absolute-source-path"));
  assert.ok(codes.includes("file-url"));
  assert.ok(codes.includes("knowledge-vault-path"));
  assert.ok(
    result.errors.some(
      (issue) => issue.file === "blog/home-body.md" && issue.code === "absolute-local-path",
    ),
  );
});

test("发布检查拒绝 frontmatter 中的 private 发布状态", async (t) => {
  const { contentPath, publicPath } = await fixture(t);

  await writeText(
    path.join(contentPath, "blog", "private-status.md"),
    `---
title: "私有状态"
description: "用于验证 frontmatter 私有状态会被拒绝。"
pubDate: 2026-06-01
draft: true
category: "测试"
tags: []
visibility: public
sourceVaultPath: "Notes/Private.md"
publish_status: private
---

合成内容。
`,
  );

  const result = await checkPublishContent({ contentPath, publicPath });

  assert.ok(result.errors.some((issue) => issue.code === "private-publish-status"));
});

test("发布检查拒绝跨集合重复 slug、缺失字段和 Vault 绝对路径", async (t) => {
  const { contentPath, publicPath } = await fixture(t);

  await writeText(
    path.join(contentPath, "blog", "same-slug.md"),
    `---
draft: true
category: "测试"
tags: []
visibility: public
sourceVaultPath: "/home/example/KnowledgeVault/Article.md"
---

缺少必需字段。
`,
  );
  await writeText(
    path.join(contentPath, "notes", "same-slug.md"),
    `---
title: "重复 Slug"
description: "用于验证跨集合重复。"
pubDate: 2026-06-01
draft: true
category: "测试"
tags: []
visibility: public
sourceVaultPath: "Notes/Same.md"
---

合成内容。
`,
  );

  const result = await checkPublishContent({ contentPath, publicPath });
  const codes = result.errors.map((issue) => issue.code);

  assert.ok(codes.includes("missing-title"));
  assert.ok(codes.includes("missing-description"));
  assert.ok(codes.includes("missing-pubDate"));
  assert.ok(codes.includes("duplicate-slug"));
  assert.ok(codes.includes("knowledge-vault-path"));
});
