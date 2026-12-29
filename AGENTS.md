# Repository Guidelines

## 项目结构与模块组织

正式站点采用 Quartz 5。`publisher/` 实现发布工具，`publisher/site/` 维护页面。GitHub Pages 仅从 `gh-pages` 根目录发布静态产物，`main` 的检查不会部署。`src/content/{blog,notes,projects}/` 保存已有公开副本，`public/` 保存公开资源，`scripts/check-publish-content.ts` 校验公开边界。Astro 6 在 `src/` 保留兼容页面和检查。测试在 `tests/`，协议在 `contracts/publishing/protocol/`，维护和设计说明在 `docs/`。

## 构建、测试与本地开发命令

- `pnpm install`：按 `pnpm-lock.yaml` 安装依赖。
- `pnpm publisher:setup` 准备锁定的 Quartz，`pnpm dev` 构建并启动本机预览。
- `pnpm test`：运行 Node/tsx 测试套件。
- `pnpm test:full`：按需在 macOS 串行运行全套测试，包含离线安装与回滚、进程回收、本机 restic 和隔离浏览器。要求零跳过，报告写入 `output/test-full/`。见[一键完整验收](docs/codex-maintenance-guide.md#一键完整验收)。
- `pnpm check:publish`：检查公开内容边界、双链残留、本机/私有路径、来源状态和图片引用；安全相对说明路径不应被拦截。
- `pnpm build` 与 `pnpm prepare:publish` 只检查公开副本并冻结 Quartz 产物，`pnpm preview` 查看该版本。
- `pnpm test:quartz` 运行集成测试，`pnpm build:astro` 仅用于旧站兼容验收。

## 代码风格与命名约定

使用 TypeScript strict 配置与 ESM。保持现有两空格缩进、双引号、分号和 `camelCase` 函数及变量命名，类型、接口使用 `PascalCase`。站内链接使用 Quartz 的 `sitePath()` 或 Astro 兼容页面的 `withBase()`，保留 Pages 子路径。正式页面按永久地址定位，公开目录变动不改变地址。

## 测试指南

测试基于 `node:test`、`node:assert` 和 `tsx`。使用合成材料和隔离目录，不读取真实 Vault。路径检查同时覆盖安全相对说明路径和真实本机、私有路径泄露。普通文档核对命令、链接和差异。发布操作文档另核对契约及副作用。代码和配置按[维护指南](docs/codex-maintenance-guide.md#按修改范围验证)选择相关合成检查，跨模块交付再做完整检查。真实交付按[发布指南](docs/publishing-guide.md)验收。

[发布协议 v2](contracts/publishing/protocol/v2/contract.md) 及其引用的数据定义是正式契约。调整字段、枚举、默认值或格式版本时先更新契约和 `tests/publishing-contract.test.ts`。既有公开副本的来源标记仍需校验，不能据此读取来源。

## 提交与 Pull Request 规范

提交使用简短英文动宾式标题，保持单一主题。PR 说明变更摘要、验证结果、受影响的页面或脚本。涉及 UI 时附截图，涉及交接或发布边界时说明隐私影响和回滚方式。

## 安全与配置边界

作者在 KnowledgeVault V2 中选择并授权公开内容，BlogSite 工具不得扫描私人 Vault。只有经作者确认的 `release` 可发起新交付。不得手工推送产物。CI 只检查源码、已有公开副本和合成样例。不要提交 `.env`、私人原文、来源映射、私有附件、凭据、本机路径或恢复包。禁止调用 macOS 钥匙串。接入 Obsidian 由插件端协调，优先复用已打开的目标库和官方 CLI。BlogSite 日常开发只用公开副本和合成材料。发布按[正式发布指南](docs/publishing-guide.md)，遇等待按[发布等待与处理](docs/publisher-v2.md#发布等待与处理)核对原任务。

## 前端设计与验收

每次新增或修改页面、组件、样式、布局和交互前，必须先读 [DESIGN.md](DESIGN.md)，调用项目 Skill `blogsite-design-review`（`.agents/skills/blogsite-design-review/SKILL.md`）。若本机未安装，直接执行 DESIGN.md 的完整流程。按需参考 `.agents/references/frontend-design/SKILL.md`，沿用本站视觉系统。

改动后按维护指南完成检查，通过受管入口运行 `pnpm design:review`，额外页面附带站内路径。逐张检查桌面、平板和手机截图。遇到错位、留白、层级或溢出问题主动修复并重新验收。[共享监督器](docs/desktop-acceptance.md)只互斥实际 Chromium 验收，回收本轮进程后仅对可安全重放的检查最多重试一次。不得忽略断言失败、抢占活动实例或重放外部写入。视觉结论须附本轮实际证据。只读任务不启动应用、不写文件。

## Agent skills

### Issue tracker

在 GitHub Issues 管理工单、规格和工单依赖。操作约定见 [工单跟踪](docs/agents/issue-tracker.md)。

### Triage labels

给工单分流时，按[分流标签表](docs/agents/triage-labels.md)选择 GitHub 标签。

### Domain docs

BlogSite 使用单上下文布局。涉及共享术语、规格或架构决策时，按[领域文档约定](docs/agents/domain.md)查阅术语表和相关决策。
