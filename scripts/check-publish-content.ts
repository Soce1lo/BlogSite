import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import matter from "gray-matter";
import { hasDraftProvenanceMismatch } from "../src/lib/content";
import { splitFencedCodeSegments } from "./utils/markdown";
import { isDailySourcePath, isPathInside, toPosixPath, walkFiles } from "./utils/path";

export interface PublishIssue {
  file: string;
  code: string;
  message: string;
}

export interface CheckPublishOptions {
  contentPath: string;
  publicPath: string;
}

export interface CheckPublishResult {
  scanned: number;
  errors: PublishIssue[];
  warnings: PublishIssue[];
}

function addIssue(
  issues: PublishIssue[],
  file: string,
  code: string,
  message: string,
): void {
  issues.push({ file, code, message });
}

async function requireCopyDirectory(directory: string) {
  if (!(await lstat(directory)).isDirectory()) throw new Error("公开副本目录必须是实际目录");
}

async function imageState(image: string, roots: string[]) {
  const root = roots.find((dir) => isPathInside(dir, image));
  if (!root) return "unsafe";

  // Check the root and every component without following links to other trees.
  let current = root;
  for (const part of ["", ...path.relative(root, image).split(path.sep)]) {
    current = path.join(current, part);
    const entry = await lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
      throw error;
    });
    if (!entry) return "missing";
    if (entry.isSymbolicLink()) return "unsafe";
    if (current === image) return entry.isFile() ? "found" : "missing";
    if (!entry.isDirectory()) return "missing";
  }
  return "missing";
}

function imageReferences(markdown: string): string[] {
  return [...markdown.matchAll(/!\[[^\]]*\]\(([^)]+)\)/gu)].map((match) =>
    match[1].trim().replace(/^<|>$/gu, "").split(/[?#]/u, 1)[0],
  );
}

function siteRootContentLinks(markdown: string): string[] {
  return [
    ...markdown.matchAll(
      /(?<!!)\[[^\]]*\]\(\s*<?(\/(?:blog|notes|projects)\/[^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/gu,
    ),
  ].map((match) => match[1]);
}

export function isFileUrl(value: string): boolean {
  return /file:\/\//iu.test(value);
}

export function isLocalAbsolutePathLeak(value: string): boolean {
  return (
    /(^|[\s"'(=])\/(?:Users|home)\//u.test(value) ||
    /[A-Za-z]:\\(?![nrt'"`])/u.test(value)
  );
}

export function isPrivateVaultPathLeak(value: string): boolean {
  return /(?:\/|\\)KnowledgeVault(?:\/|\\)/u.test(value);
}

export function resolveImageReference(
  reference: string,
  markdownFile: string,
  publicPath: string,
): string | undefined {
  if (/^(?:https?:|data:)/iu.test(reference)) {
    return undefined;
  }

  let decodedReference = reference;
  try {
    decodedReference = decodeURIComponent(reference);
  } catch {
    // 保留原引用，由不存在检查给出 warning。
  }

  return decodedReference.startsWith("/")
    ? path.join(publicPath, decodedReference.replace(/^\/+/, ""))
    : path.resolve(path.dirname(markdownFile), decodedReference);
}

export async function checkPublishContent(
  options: CheckPublishOptions,
): Promise<CheckPublishResult> {
  const contentPath = path.resolve(options.contentPath);
  const publicPath = path.resolve(options.publicPath);
  const errors: PublishIssue[] = [];
  const warnings: PublishIssue[] = [];
  await requireCopyDirectory(contentPath);
  const files = await walkFiles(contentPath, { extensions: [".md", ".mdx"] });
  const seenSlugs = new Map<string, string>();

  for (const absolutePath of files) {
    const relativePath = toPosixPath(path.relative(contentPath, absolutePath));
    const source = await readFile(absolutePath, "utf8");
    let parsed: matter.GrayMatterFile<string>;
    try {
      parsed = matter(source, {});
    } catch {
      addIssue(errors, relativePath, "invalid-frontmatter", "frontmatter 无法解析");
      continue;
    }

    for (const field of ["title", "description", "pubDate"] as const) {
      if (!parsed.data[field]) {
        addIssue(errors, relativePath, `missing-${field}`, `缺少 ${field}`);
      }
    }

    const proseSegments = splitFencedCodeSegments(parsed.content)
      .filter((segment) => !segment.fencedCode)
      .map((segment) => segment.content);

    if (proseSegments.some((segment) => /!?\[\[[^\]]+\]\]/u.test(segment))) {
      addIssue(errors, relativePath, "residual-wikilink", "仍包含 Obsidian 双链");
    }
    for (const proseSegment of proseSegments) {
      for (const reference of siteRootContentLinks(proseSegment)) {
        addIssue(
          errors,
          relativePath,
          "site-root-content-link",
          `站内内容链接必须使用相对路径: ${reference}`,
        );
      }
    }
    if (isFileUrl(source)) {
      addIssue(errors, relativePath, "file-url", "包含 file:// URL");
    }
    if (isLocalAbsolutePathLeak(source)) {
      addIssue(errors, relativePath, "absolute-local-path", "包含本机绝对路径");
    }
    if (isPrivateVaultPathLeak(source)) {
      addIssue(
        errors,
        relativePath,
        "knowledge-vault-path",
        "包含 KnowledgeVault 绝对路径",
      );
    }
    if (parsed.data.publish_status === "private") {
      addIssue(errors, relativePath, "private-publish-status", "包含 private 发布状态");
    }

    const sourceVaultPath = parsed.data.sourceVaultPath;
    if (typeof sourceVaultPath !== "string" || !sourceVaultPath.trim()) {
      addIssue(errors, relativePath, "missing-source-path", "缺少 sourceVaultPath");
    } else {
      if (path.isAbsolute(sourceVaultPath) || /^[A-Za-z]:\\/u.test(sourceVaultPath)) {
        addIssue(
          errors,
          relativePath,
          "absolute-source-path",
          "sourceVaultPath 必须是相对路径",
        );
      }
      if (isPrivateVaultPathLeak(sourceVaultPath)) {
        addIssue(
          errors,
          relativePath,
          "knowledge-vault-path",
          "包含 KnowledgeVault 绝对路径",
        );
      }
      if (isDailySourcePath(sourceVaultPath)) {
        addIssue(errors, relativePath, "daily-source", "不得发布 Daily 原文");
      }
    }

    if (hasDraftProvenanceMismatch(parsed.data)) {
      addIssue(
        errors,
        relativePath,
        "draft-provenance-mismatch",
        "生成详情页的受管副本必须来自 publish_status: published",
      );
    }

    const slug = path.basename(relativePath, path.extname(relativePath));
    const previousFile = seenSlugs.get(slug);
    if (previousFile) {
      addIssue(
        errors,
        relativePath,
        "duplicate-slug",
        `slug 与 ${previousFile} 重复`,
      );
    } else {
      seenSlugs.set(slug, relativePath);
    }

    for (const proseSegment of proseSegments) {
      for (const reference of imageReferences(proseSegment)) {
        const imagePath = resolveImageReference(reference, absolutePath, publicPath);
        if (!imagePath) continue;
        const state = await imageState(imagePath, [contentPath, publicPath]);
        if (state === "unsafe") {
          addIssue(errors, relativePath, "unsafe-image-path", "图片必须位于公开目录且不经过符号链接");
        } else if (state === "missing") {
          addIssue(warnings, relativePath, "missing-image", `图片不存在: ${reference}`);
        }
      }
    }
  }

  return { scanned: files.length, errors, warnings };
}

function isDirectExecution(): boolean {
  return Boolean(
    process.argv[1] &&
      import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href,
  );
}

if (isDirectExecution()) {
  try {
    await requireCopyDirectory(fileURLToPath(new URL("../src", import.meta.url)));
    const result = await checkPublishContent({
      contentPath: fileURLToPath(new URL("../src/content/", import.meta.url)),
      publicPath: fileURLToPath(new URL("../public/", import.meta.url)),
    });
    for (const issue of [...result.errors, ...result.warnings]) {
      const level = result.errors.includes(issue) ? "ERROR" : "WARN";
      console.log(`${level} ${issue.file} [${issue.code}] ${issue.message}`);
    }
    console.log(
      `发布检查完成: scanned=${result.scanned}, errors=${result.errors.length}, warnings=${result.warnings.length}`,
    );
    if (result.errors.length > 0) {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
