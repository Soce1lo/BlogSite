# 公开副本与合成样例的本机预演

本页只演示开发环境的离线交接与快照格式。下列工作区独立于生产任务库，不读取私人笔记，不签发上线回执。正式内容预览和发布请使用[正式发布指南](publishing-guide.md)。生产程序升级用[纯站点计划](publisher-v2.md#单独核对构建程序)核对正在交付的基准。

## 第一次运行

在仓库根目录使用 Node 22.22 或更新的兼容版本、npm 10.9.2 以上、pnpm 11、curl 和 tar。CI 使用 Node 24。

```sh
pnpm install --frozen-lockfile
pnpm publisher:setup
pnpm --silent publisher describe
```

准备命令下载 [Quartz 5.5.0](https://github.com/jackyzha0/quartz/releases/tag/v5.5.0)，按[固定摘要](../publisher/quartz-version.json)检查压缩包，再按上游 npm 锁文件安装依赖，禁用安装脚本。引擎只进 `node_modules/.cache/`。日常构建无需下载主题、插件和字体。更换引擎要同时复核依赖、路由、资源、索引及浏览器表现。

## 五分钟预演

以下命令在同一终端依次执行。`--state` 必须使用仓库外尚不存在的目录。可以给长期保留的站点选用应用数据目录，演练使用系统临时空间。请勿将状态目录、预览产物或恢复快照提交到源码分支。

```sh
work="$(mktemp -d)"
example=contracts/publishing/protocol/v1/examples
publisher_cli() { node --import tsx publisher/cli.ts "$@"; }

publisher_cli import --state "$work/demo" --snapshot "$example/r42" \
  --sha256 "$(cat "$example/r42.sha256")"
publisher_cli baseline --state "$work/demo" --page /n/a/
publisher_cli plan --state "$work/demo" --package "$example/update" > "$work/plan.json"

plan_id="$(node -p 'require(process.argv[1]).planId' "$work/plan.json")"
input="$(node -p 'require(process.argv[1]).inputDigest' "$work/plan.json")"
publisher_cli build --state "$work/demo" --plan "$plan_id" --input-digest "$input"
publisher_cli preview --state "$work/demo" --plan "$plan_id" --input-digest "$input"
```

打开最后一行 JSON 的 `previewUrl`。预览只监听 `127.0.0.1` 的随机端口，按 Ctrl+C 停止。先看甲的新正文，再顺着链接检查乙的旧版，丙能从原地址直达且不进入搜索。`build` 可省略，`preview` 会按需生成同一产物。重复预览时核对 `artifactDigest` 一致。计划两小时后失效。

## 核对仓库中的公开副本

可对照[桌面首页](screenshots/quartz-home.png)、[文章与反链](screenshots/quartz-reading.png)、[手机正文目录](screenshots/quartz-mobile-toc.png)和[手机深色阅读](screenshots/quartz-mobile-dark.png)。

在同一终端使用另一个新目录。`adopt` 仅从本仓库现有的三个公开集合和已引用图片提取允许的字段，包含未列出详情。它不读取旧同步报告的私人来源信息，不尝试将网页重新绑定到个人笔记。请从已审核的 BlogSite 版本运行，未提交的公开副本修改也会参与本机预演。

```sh
publisher_cli adopt --state "$work/legacy" > "$work/base.json"
publisher_cli plan --state "$work/legacy" --site-only > "$work/site.json"
site_plan="$(node -p 'require(process.argv[1]).planId' "$work/site.json")"
site_input="$(node -p 'require(process.argv[1]).inputDigest' "$work/site.json")"
publisher_cli preview --state "$work/legacy" --plan "$site_plan" --input-digest "$site_input"
```

- 公开副本保留 `/BlogSite/` 下的文章、笔记、项目路径和尾斜杠。正式目录调整由插件按[发布协议 v2](../contracts/publishing/protocol/v2/contract.md)交接。
- 从首页搜索 I2C，打开正文「物理层」，通过反链打开 SPI，后退核对阅读位置。宽屏右侧显示正文目录，窄屏使用工具栏中的目录按钮。全图可按 `⌘/Ctrl+G` 打开。通过「视界」查看年月和筛选，或从「流光」按标签浏览。
- 本机检查只表示静态产物可读。搜索、图谱、RSS 和站点地图只消费公开集合。预览关闭第三方计数与评论请求，保留原链接和订阅身份。它不检查第三方服务状态。
- 每项计划的 `content/` 是冻结候选，`build/public/` 是浏览器实际读取的产物。`build/manifest.json` 保存在站点之外。`baseline/content/` 始终保留原版本。没有公网核验的本机候选不能成为线上事实。

## 导出并重新导入演练基准

```sh
publisher_cli export --state "$work/demo" --out "$work/archive" > "$work/export.json"
checksum="$(node -p 'require(process.argv[1]).manifestSha256' "$work/export.json")"
publisher_cli import --state "$work/restored" --snapshot "$work/archive/content" --sha256 "$checksum"
```

导出只复制基准公开正文、元数据及逐项核对的附件，不携带临时计划。导出目录须独立于工作区，恢复时也须在快照目录外新建工作区。异机使用前需要另存可信的清单摘要和对应构建版本。工作区不能覆盖。遇到损坏时保留现场，在新目录导入并比较 `snapshotDigest`。该操作不恢复私人来源、配对或授权，也不接管线上站点。

## 验收

```sh
pnpm test
pnpm check:publish
pnpm build
SITE_URL=https://soce1lo.github.io BASE_PATH=/BlogSite pnpm build:astro
pnpm exec tsc --noEmit
pnpm test:quartz
```

`pnpm test` 覆盖协议、快照、选择性合并、历史地址及故障用例。`pnpm test:quartz` 使用独立合成材料调用真实引擎并逐个比对回环 HTTP 响应和冻结摘要。两者均不需要真实 Vault。新增的 PR 工作流仅有仓库读取权限。
