# BlogSite 维护指南

源码在 `main` 维护，站点程序和文章分开交付。Quartz 5 生成正式网站。GitHub Pages 仅读取 `gh-pages` 根目录。开发构建使用仓库中已有公开副本，正式稿件由 KnowledgeVault V2 经[发布协议 v2](../contracts/publishing/protocol/v2/contract.md)交接。日常操作见[正式发布指南](publishing-guide.md)。

## 按修改范围验证

| 修改范围 | 验证 |
| --- | --- |
| 普通说明、排版、历史记录 | 核对命令、相对链接及 `git diff --check` |
| 发布操作、权限和恢复文档 | 另对照协议、实现与相关测试，检查状态判断、命令副作用和授权范围。不要为验证说明而执行真实操作 |
| 代码、配置、依赖和契约 | 运行下方完整检查。新增回归使用合成材料 |
| 安装程序、设备和交接 | 完整检查后，按[安装手册](publisher-install.md)和[联调入口](publisher-v2.md#验收入口)验证对应平台及两仓接口 |
| 页面、组件、布局、主题或交互 | 开工前读[设计规范](../DESIGN.md)。完整检查后按[桌面规则](desktop-acceptance.md)运行 `pnpm design:review`，核对桌面、平板、手机和 Pages 子路径，逐张审图并修复复验 |

跨范围改动合并所需检查。代码验证与真实发布分别授权。不可用的实机检查要标明原因和范围。

正式纯站点计划可用 `pnpm design:review --frozen "$base_release" "$plan_id" "$artifact_digest" /tags/` 复验。三个值取自同一份已核对的 Publisher v2 预览。遵守同一套桌面停止规则。命令只读取指定基准下的计划、静态清单和已冻结的公开产物，核对文件摘要后使用受管浏览器验收。它不会更新基准或发起交付。临时预览、截图和发布确认各自独立保管。

线上核验在一个受管浏览器中依次检查桌面与移动端。先关闭桌面环境并等待资源释放，再创建带触控的移动环境。检查失败或关闭中断时停止，保留原请求号，按[交接规则](desktop-acceptance.md)处理。不要提高资源阈值或重复发布。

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

## 内容与实现边界

- `scripts/check-publish-content.ts` 校验仓库的 `src/content/` 和公开资源。本机图片仅允许位于内容和公开资源目录。越界或经过符号链接会报错，普通缺图产生告警。保留既有副本的来源安全检查。`sourceVaultPath` 只用于识别风险，禁止按它打开来源文件或将它带入网站。不得从私人笔记库补全链接、标题、关系或附件。
- 公开集合按页面可见性过滤。未列出页允许显式链接，不进入自动发现。Quartz 目录还要检查 `navigable`。首页介绍和精选在 `src/data/` 人工维护。Quartz 链接用 `sitePath()`，Astro 兼容页面用 `withBase()`。
- 字段、枚举、默认值、摘要和格式版本先查 `contracts/publishing/protocol/`。变更先更新对应契约与 `tests/publishing-contract.test.ts`，再更新消费端、合成用例和文档。不得把私有登记或部署凭据带入交接包。
- 站点体验覆盖知识目录、视界、标签、搜索、文章目录、阅读进度、反链、图谱、明暗切换和窄屏。检查重复标题、横向溢出及未列出页。详见[本机预演](publisher-preview.md)和[评论与统计](visitor-comments-guide.md)。
- GitHub 操作使用已授权连接器或可确认凭据隔离的入口。禁止使用 macOS 钥匙串、隐式登录及旧设备凭据。Publisher 的专仓凭据仅用于站点交付。
