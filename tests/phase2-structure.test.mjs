import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

test("仓库保留公开副本校验和 Publisher 交接，不提供私人来源扫描入口", () => {
  for (const file of [
    "scripts/check-publish-content.ts",
    "contracts/publishing/protocol/v1/schema.json",
    "contracts/publishing/protocol/v2/schema.json",
  ]) {
    assert.ok(existsSync(file), `缺少 ${file}`);
  }
  for (const retired of [
    "publish.config.ts",
    "scripts/sync-from-vault.ts",
    "scripts/prepare-vault-sync.ts",
    "contracts/publishing/v1/schema.json",
  ]) {
    assert.equal(existsSync(retired), false, retired);
  }
});

test("package scripts 使用本地 TypeScript 实现", () => {
  const packageJson = JSON.parse(readFileSync("package.json", "utf8"));

  assert.equal(Object.hasOwn(packageJson.scripts, "sync:vault"), false);
  assert.doesNotMatch(JSON.stringify(packageJson.scripts), /sync-from-vault|sync:vault/);
  assert.equal(
    packageJson.scripts["check:publish"],
    "tsx scripts/check-publish-content.ts",
  );
  assert.equal(packageJson.scripts["prepare:publish"], "pnpm build");
  assert.equal(packageJson.scripts["build:astro"], "astro check && astro build");
  for (const script of ["build", "dev", "preview"]) {
    assert.match(packageJson.scripts[script], /publisher\/site-command\.ts/);
    assert.doesNotMatch(packageJson.scripts[script], /sync:vault|astro /);
  }
});

test("GitHub Actions 不读取或同步 Vault", () => {
  const workflow = readFileSync(".github/workflows/deploy.yml", "utf8");

  assert.doesNotMatch(workflow, /sync:vault/);
  assert.doesNotMatch(workflow, /BLOGSITE_VAULT_PATH|vaultPath/);
});
