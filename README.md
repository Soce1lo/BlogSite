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

指定 Mac 上的 [Publisher v2](docs/publisher-v2.md) 支持从 KnowledgeVault V2 选择公开稿件、确认冻结预览、查证原交付和恢复。首次接管后仍需显式启用交付。普通写作、插件启动和打开本机预览均不触发推送。

- [协议 v2](contracts/publishing/protocol/v2/contract.md) · [独立安装和配对](docs/publisher-install.md) · [备份及换机](docs/backup-recovery.md) · [交付与恢复决策](docs/adr/0003-publisher-v2.md) · [凭据升级](docs/adr/0004-private-credentials-and-desktop-checks.md) · [桌面验收与故障交接](docs/desktop-acceptance.md)

- `main` 保存源码、协议、测试和已有公开副本。推送只运行检查。只有经作者确认的静态产物进入独立历史的 `gh-pages` 分支根目录。
- [发布指南](docs/publishing-guide.md) 说明本机构建、产物核对、上线与回退。[本机预演](docs/publisher-preview.md) 包含增量交接、导出与恢复演练。工作区与恢复副本留在仓库外。
- [发布协议 1](contracts/publishing/protocol/v1/contract.md) 以站点、基准和公开地址定位页面。发布工具不扫描私人笔记库。未列出页可凭网址访问，自动发现仅使用公开条目。
- `publisher/site/` 维护布局、样式和交互。`src/data/` 保留公开个人介绍、精选和专题顺序。[评论与统计](docs/visitor-comments-guide.md) 沿用原站的 giscus 和 GoatCounter 身份。

## 验证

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

旧站保留兼容测试、历史地址核对和应急回退能力。新增阅读功能在 Quartz 实现。需要复查旧站时使用 `pnpm dev:astro`、`pnpm build:astro`、`pnpm preview:astro`。旧站的 `dist/` 不参与正式发布。回退优先使用已核验的历史静态产物，操作前重新检查撤稿和公开范围。

- [切换决策](docs/adr/0002-quartz-pages.md) · [维护指南](docs/codex-maintenance-guide.md) · [术语表](GLOSSARY.md)
- [旧来源字段契约](contracts/publishing/v1/contract.md) · [旧同步边界](docs/vault-sync-guide.md) · [微光集 ECS 存档](deploy/microlight/README.md)
- [V1 需求](BlogSite%20V1%20计划要求.md) · [第一阶段](docs/phase-1-execution-report.md) · [第二阶段](docs/phase-2-execution-report.md) · [第三阶段](docs/phase-3-execution-report.md)
