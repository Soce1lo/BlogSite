# Soce1lo 个人实验室

[正式网站](https://soce1lo.github.io/BlogSite/) 使用标准 Quartz 5 和本站的中文阅读界面。公开目录、文章、专题、全文检索、标签和星轨图共享公开内容。原文章、笔记、项目的永久地址和 [RSS](https://soce1lo.github.io/BlogSite/rss.xml) 继续有效。

## 本机运行

使用 Node.js 22.22 以上、npm 10.9.2 以上、pnpm 11、curl 和 tar。第一次运行需要下载并核验固定版本的 Quartz。

```sh
pnpm install --frozen-lockfile
pnpm publisher:setup
pnpm dev
```

浏览器打开终端显示的本机地址，默认使用 `http://127.0.0.1:4321/BlogSite/`。`pnpm dev` 每次从当前仓库的公开副本生成完整预览，修改后重新运行。也可以用 `pnpm build` 冻结独立产物，随后用 `pnpm preview` 原样查看。预览到期后重新构建。

## 维护与交付

从[正式发布指南](docs/publishing-guide.md)开始。作者在 KnowledgeVault V2 核对许可与选稿，指定 Mac 上的 [Publisher v2](docs/publisher-v2.md) 冻结 Quartz 预览，按批次确认交付，再核验线上结果并保存本机完整恢复包。异地备份按站点独立启用，普通写作与预览不会发布。

- [协议 v2](contracts/publishing/protocol/v2/contract.md) · [安装与配对](docs/publisher-install.md) · [快照与恢复](docs/backup-recovery.md) · [Chromium 验收与进程回收](docs/desktop-acceptance.md)
- `main` 保存源码、协议、测试和已有公开副本。推送只运行检查。只有经作者确认的静态产物进入独立历史的 `gh-pages` 分支根目录。
- [仓库预演](docs/publisher-preview.md)只用于检查公开副本或合成样例，不能替代正式发布基准和回执。工作区与恢复包保存在仓库外。
- BlogSite 不扫描私人笔记库。永久地址与公开目录独立。未列出页可凭网址访问，自动发现仅使用公开条目。
- `publisher/site/` 维护布局、样式和交互。`src/data/` 保留公开个人介绍、精选和专题顺序。[评论与统计](docs/visitor-comments-guide.md) 沿用原站的 giscus 和 GoatCounter 身份。

## 验证

已安装依赖的 macOS 可用一条命令完成常规和 Quartz 测试。

```sh
pnpm test:full
```

命令包含离线安装与回滚、本机 restic 和受管无头 Chrome 验收。浏览器只访问回环合成站点。任何跳过或未完成项都会使验收失败。终端会打印本轮报告目录，见[环境要求及报告说明](docs/codex-maintenance-guide.md#一键完整验收)和[浏览器回收与重试规则](docs/desktop-acceptance.md)。

也可按需分别运行常规测试、公开内容检查、构建和类型检查。

```sh
pnpm test
pnpm check:publish
pnpm build
pnpm test:quartz
pnpm exec astro sync
pnpm exec tsc --noEmit
```

主站构建通过 [Quartz 工作流](.github/workflows/publisher.yml) 复核。自动检查没有 Pages 写权限。

## Astro 6 日落期

旧站仅保留兼容构建和历史地址核对。使用 `pnpm dev:astro`、`pnpm build:astro`、`pnpm preview:astro` 复核已有公开副本。`dist/` 不参与正式交付。恢复时按实际远端版本核对现行许可和已经撤下的页面。

- [Quartz 切换](docs/adr/0002-quartz-pages.md) · [按次交付](docs/adr/0003-publisher-v2.md) · [凭据升级](docs/adr/0004-private-credentials-and-desktop-checks.md) · [本机快照](docs/adr/0005-local-snapshots.md) · [来源同步退役](docs/adr/0006-retire-vault-sync.md)
- [维护指南](docs/codex-maintenance-guide.md) · [术语表](GLOSSARY.md) · [微光集 ECS 存档](deploy/microlight/README.md)
- 以下[需求](BlogSite%20V1%20计划要求.md)、[第一阶段](docs/phase-1-execution-report.md)、[第二阶段](docs/phase-2-execution-report.md)和[第三阶段](docs/phase-3-execution-report.md)只记录历史，不能作为操作指南。
