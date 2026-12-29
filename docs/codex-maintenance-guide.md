# BlogSite 维护指南

源码在 `main` 维护，站点程序和文章分开交付。Quartz 5 生成正式网站。GitHub Pages 仅读取 `gh-pages` 根目录。开发构建使用仓库中已有公开副本，正式稿件由 KnowledgeVault V2 经[发布协议 v2](../contracts/publishing/protocol/v2/contract.md)交接。日常操作见[正式发布指南](publishing-guide.md)。

## 按修改范围验证

| 修改范围 | 验证 |
| --- | --- |
| 普通说明、排版、历史记录 | 核对命令、相对链接及 `git diff --check` |
| 发布操作、权限和恢复文档 | 另对照协议、实现与相关测试，检查状态判断、命令副作用和授权范围。不要为验证说明而执行真实操作 |
| 公开元数据与投影 | `node --import tsx --test tests/publishing-contract.test.ts tests/publisher-metadata.test.ts tests/quartz/metadata.test.ts`，检查旧稿兼容、隐私、搜索、标签和订阅 |
| 发布状态和等待 | `node --import tsx --test tests/publisher-v2.test.ts tests/publisher-delivery.test.ts tests/desktop-state.test.mjs`，使用临时任务库、本机裸仓库和模拟服务 |
| Chromium 监督器 | 按[无界面验证](desktop-acceptance.md#验证)运行临时进程和管道测试 |
| 其他代码与配置 | 运行相关合成测试、类型检查和 `git diff --check`。跨模块、依赖或正式契约变更运行下方完整检查 |
| 安装程序、设备和交接 | 按[安装手册](publisher-install.md)和[联调入口](publisher-v2.md#验收入口)验证对应平台及两仓接口 |
| 页面、组件、布局、主题或交互 | 开工前读[设计规范](../DESIGN.md)。完成相关检查后按[浏览器规则](desktop-acceptance.md)运行 `pnpm design:review`，核对桌面、平板、手机和 Pages 子路径，逐张审图并修复复验 |

跨范围改动合并所需检查。日常改动无需反复安装程序或启动应用副本。开发检查不发起正式发布。不可用的实机检查应标明覆盖范围。

正式纯站点计划可用 `pnpm design:review --frozen "$base_release" "$plan_id" "$artifact_digest" /tags/` 复验。三个值取自同一份已核对的 Publisher v2 预览。遵守同一套浏览器互斥和回收规则。命令只读取指定基准下的计划、静态清单和已冻结的公开产物，核对文件摘要后使用受管浏览器验收。它不会更新基准或发起交付。临时预览、截图和发布确认各自独立保管。

线上核验在一个受管浏览器中依次检查桌面与移动端。先关闭桌面环境并等待资源释放，再创建带触控的移动环境。按[浏览器回收规则](desktop-acceptance.md)处理运行异常，只有可安全重放的浏览器核验最多自动重试一次。保留原请求号及各次失败结果。不要提高资源阈值或重复发布。

## 一键完整验收

在仓库根目录运行 `pnpm test:full`。首次使用先执行 `pnpm install --frozen-lockfile`。命令会调用现有的 Quartz 准备程序，首次准备需要联网下载锁定的依赖。可提前用 `pnpm publisher:setup` 准备离线环境。

- 适用 macOS arm64 或 x64。Node 版本必须与[离线安装包](../publisher/v2/install-integrity.mjs)一致，当前为 22.23.1。准备 Xcode Command Line Tools、系统 Google Chrome 及 restic。可用 `BLOGSITE_TEST_RESTIC` 指向可信的本机程序。
- 本命令通过[共享监督器](desktop-acceptance.md)实际启动受管 Chrome，使用临时安装根、合成任务库、本机 Git 和 restic 仓库、回环站点。不会启动 Obsidian、上报正式访问、发布评论或交付站点。
- [执行入口](../scripts/test-full.mjs)递归发现 `tests/` 下的 Node 测试文件，交给一次 [Node 测试运行](https://nodejs.org/download/release/v22.23.1/docs/api/test.html#runoptions)，按文件串行执行。自动启用进程树、离线安装和浏览器测试，忽略外部 `BLOGSITE_TEST_ENTRY`，不接收筛选参数。新增测试自动计入。
- [结果核对](../scripts/full-test-report.mjs)比对逐项事件、逐文件摘要和唯一全局摘要，含嵌套用例。只核对本轮测试进程上报的一至两个浏览器运行号，重试时另列首次失败和回收结果。失败、跳过、待办、取消、空文件、缺失必跑项、统计冲突、浏览器退出证据不足或出现第三方事件均返回非零退出码。重命名四项必跑测试时同步更新核对清单。

每轮创建 `output/test-full/<UTC 时间>-<随机后缀>/`。先读 `REPORT.md`，再按需查看含版本、工作区状态、逐文件统计和浏览器运行号的 `summary.json`。测试开始后保留 `complete.tap` 和它的 SHA-256。预检失败会写明原因。报告只保存在本地，不纳入 Git，分享前检查诊断信息。它不签发正式发布回执。

## 完整检查

在已安装锁定依赖的仓库根目录按顺序运行。首次安装依赖用 `pnpm install --frozen-lockfile`。

```sh
pnpm publisher:setup
pnpm exec astro sync
pnpm exec tsc --noEmit
pnpm test
pnpm check:publish
pnpm build
pnpm test:quartz
pnpm build:astro
git diff --check
```

`pnpm preview` 可查看最近一次仓库构建。`pnpm build:astro` 仅检查旧页面兼容性。两种构建都不更新正式站点。工作流只授予源码读取权限，升级 action 时核对 [Quartz 工作流](../.github/workflows/publisher.yml) 和 [Astro 工作流](../.github/workflows/deploy.yml) 的实际触发条件、运行版本、日志及结果。只有独立的正式交付需要核对 Pages 部署和访客响应。

在需要覆盖真实浏览器的 macOS 验收中，`pnpm test:full` 可替代上述 `pnpm test` 和 `pnpm test:quartz` 两步。类型检查、公开边界检查、构建和按需视觉验收仍需分别执行。Linux CI 继续使用原有分组命令。

## 内容与实现边界

- `scripts/check-publish-content.ts` 校验仓库的 `src/content/` 和公开资源。本机图片仅允许位于内容和公开资源目录。越界或经过符号链接会报错，普通缺图产生告警。保留既有副本的来源安全检查。`sourceVaultPath` 只用于识别风险，禁止按它打开来源文件或将它带入网站。不得从私人笔记库补全链接、标题、关系或附件。
- 公开集合按页面可见性过滤。未列出页允许显式链接，不进入自动发现。Quartz 目录还要检查 `navigable`。首页介绍和精选在 `src/data/` 人工维护。Quartz 链接用 `sitePath()`，Astro 兼容页面用 `withBase()`。
- 字段、枚举、默认值、摘要和格式版本先查 `contracts/publishing/protocol/`。变更先更新对应契约与 `tests/publishing-contract.test.ts`，再更新消费端、合成用例和文档。不得把私有登记或部署凭据带入交接包。
- 站点体验覆盖知识目录、视界、标签、搜索、文章目录、阅读进度、反链、图谱、明暗切换和窄屏。检查重复标题、横向溢出及未列出页。详见[本机预演](publisher-preview.md)和[评论与统计](visitor-comments-guide.md)。
- GitHub 操作使用已授权连接器或可确认凭据隔离的入口。禁止使用 macOS 钥匙串、隐式登录及旧设备凭据。Publisher 的专仓凭据仅用于站点交付。
