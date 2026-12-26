# 微光集复用评估

建议保留 BlogSite 的 Astro 和 GitHub Pages，优先借用微光集的目录交互与动效。若更看重和原站一致的浏览手感，裁剪它的 Quartz 前端也是可行的路线。微光集新增代码的 MIT 许可允许 fork 和修改。要获得作者站点的完整体验，还需要迁移内容、部署常驻服务，并接入对应的数据源。文件分享、仓库浏览、视频和统一管理成为长期需求时，再评估自托管的收益与维护成本。源码核对固定在微光集提交 `409b47a113fa5acbc4c3259c2992aa5cced0a15d`，站点体验取自 2026-12-02 的公开页面。 [固定提交][commit] · [微光集首页][site] · [作者的实现说明][modules]

## 许可和部署

- **许可**。根目录 README 将 MIT 适用范围写为项目新增代码。原 Quartz 的许可证独立保留，第三方代码、依赖和资源按各自条款处理。复制或分发受 MIT 许可覆盖的软件或其实质部分时，保留版权与许可声明。作者正文、站名、头像、星芽图像和外部媒体应逐项核对权利，BlogSite 原型使用自己的身份、内容和图形素材。固定提交的 `quartz/content/` 只有 `.gitkeep`，README 也将源笔记列为外部输入。 [README][readme] · [项目 MIT][license] · [Quartz 许可证][quartz-license] · [内容目录][content-dir] · [静态资源][static]
- **按作者的方案部署**。Compose 定义 Quartz、Go、MySQL、Nginx 和 Artalk。Quartz 生成页面和私有快照，Go 接收构建通知并更新索引，Nginx 提供静态页面并把 API 与线上 RSS 路由转给 Go。Compose 使用作者机器的笔记及其他服务挂载、外部网络和外部数据库卷，还要求设置数据库密码。真实笔记在 Quartz 和 Go 的配置中均以可写方式挂载，README 说明 Go 会将标签写回笔记。采用整站方案应替换域名、挂载和配置，先用合成数据启动，按需接入 OpenList、Gitea、Jellyfin 或 Bilibili。 [Compose][compose] · [Nginx 路由][nginx] · [README 架构][readme] · [服务规则][rules]
- **只构建 Quartz**。正文、目录和页面框架由构建阶段生成，单独构建值得用于评估阅读结构。视界依赖 `/api/site/content` 和 `/api/site/content/reading`，星轨图读取同一内容目录，搜索直接请求 `/api/site/content/search`，首页活动与在线状态也由 API 填充。布局还配置了作者域名的 Artalk。GitHub Pages 能托管静态产物，依赖 API 的目录、搜索、星轨与活动面板需要替换数据源、移除对应入口，或者另运维后端。配置里的 `baseUrl` 固定为作者域名，前端还有从站点根发起的请求。迁往 `/BlogSite/` 时要逐项验收路由、资源、索引请求和 canonical。 [Quartz 配置][quartz-config] · [布局源码][layout] · [视界脚本][reading] · [目录客户端][catalog] · [星轨脚本][graph] · [搜索脚本][search] · [首页脚本][dashboard] · [GitHub Pages 托管说明][pages]

## 与 BlogSite 的发布合同

| 核对项 | 微光集固定版本 | BlogSite 迁移验收 |
| --- | --- | --- |
| 发布资格和可见性 | `ExplicitPublish` 接受 `publish: true` 及其字符串形式。通过发布门槛后，`draft` 或未列出路径会从公开发现集合过滤，详情仍可生成。默认未列出路径包含 `Work/**`。 [发布过滤器][filter] · [发现过滤][visibility] · [默认目录规则][policy] | 草稿不生成详情。已发布的 `unlisted` 可通过链接访问，应排除在首页、列表、搜索、标签、RSS 与自动阅读导航之外。迁移时分别映射发布状态和可见性，测试全部三种结果。 [现行交接协议](../contracts/publishing/protocol/v2/contract.md) · [站点术语](../GLOSSARY.md) · [详情和发现过滤](../src/lib/content.ts) |
| 稳定 URL 和元数据 | Quartz 从内容相对文件路径生成 slug，别名另外输出。 [构建源码][build] · [Quartz README][quartz-readme] | 保留 `/BlogSite/{blog,notes,projects}/<slug>/`、公开附件链接与 RSS。源稿移动不改变 URL。首次发布日期、类型、主题、系列和系列顺序继续按发布契约映射。 [现行交接协议](../contracts/publishing/protocol/v2/contract.md) · [现行交付方式](publishing-guide.md) |
| Vault 与索引输入 | Compose 直接挂载笔记目录，通过 Quartz 策略筛选，并把成功构建快照交给 Go。 [Compose][compose] · [发布与热更新][readme] | 静态构建输入仍为审阅过的公开副本。关系、统计、摘要和搜索均从公开集合派生。用合成样例验证 Daily、私有笔记、未授权来源、私有路径及其链接关系不进入可公开获取的产物，CI 不读取真实 Vault。 [发布指南](publishing-guide.md) · [现行交接协议](../contracts/publishing/protocol/v2/contract.md) · [现有探索索引](../src/lib/explore.ts) |

### 静态构建实测

在隔离临时目录使用固定提交和锁文件，以 Node 22.23.1 构建四篇合成稿。第一次成功构建保留原配置，共生成 468 个产物。完全断网时，默认启用的 `CustomOgImages` 在下载字体时失败。实测范围是静态构建和浏览器访问，完整 Compose 仍待验证。 [Quartz 配置][quartz-config]

| 合成稿 frontmatter | 生成详情 | 进入目录页和 sitemap |
| --- | --- | --- |
| `draft: false`、`visibility: public` | 否 | 否 |
| `publish: true`、`draft: false`、`visibility: public` | 是 | 是 |
| `publish: true`、`visibility: unlisted` | 是 | 是 |
| `publish: true`、`draft: true` | 是 | 否 |

将 BlogSite 发布副本直接复制到 Quartz 会受到 `publish` 门槛拦截。批量补上 `publish: true` 也会把原先未列出的条目带进发现面。迁移适配器需要明确表达每种可见性，并在静态产物和所有索引里一起验证。

- **浏览器**。Chrome 访问本地静态首页和合成文章页均返回 200，正文可读。两页的 `/api/site/content` 均返回 404，首页的 `/api/visitors` 和 `/api/activitywatch` 也返回 404。静态运行仍需为内容发现功能提供数据。
- **静态目录数据**。保持同一份前端产物，把目录请求指向一份内容固定的 JSON 响应，只含一篇合成公开稿。Chrome 在首页及文章页的侧栏均生成了该文章的导航链接。展开目录、点入文章、按浏览器后退回首页，页面标题和正文完成切换，浏览器窗口中的测试标记始终保留，确认这条路线沿用了原站的客户端导航。这个结果验证了静态目录可以复用原组件，全文搜索、整张星轨图及移动端体验还需分别适配和验收。 [索引适配源码][catalog]
- **子路径**。只把 `baseUrl` 改为 `example.org/BlogSite` 后再次构建，仍生成 468 个产物。sitemap 与绝对 RSS 地址采用新配置，首页的 `/Memo/`、`/Repo/`、`/index.xml` 和文章页的 `/static/katex/katex.min.css` 仍指向域名根路径。适配 Pages 子路径需要检查各处的 URL 生成。

## 可选路径

体验上的关键在于连续性。展开目录时分支就地展开，选中文章后保留导航上下文，移动端独立收起目录。上游将目录动画、文章预览和站内导航分别实现，SPA 脚本还管理历史记录、清理上一页事件和持久化媒体。移植到 Astro 时，可以先复用目录的展开逻辑与样式，再用 Astro 的页面导航机制实现正文切换。这个顺序能单独比较哪一项真正改善了读者的手感。 [目录脚本][explorer-ui] · [目录动效][motion] · [站内导航][spa] · [Astro 页面过渡][astro-router]

| 路径 | 可获得的体验 | 要承担的工作 |
| --- | --- | --- |
| 整站 fork、自托管 | 最接近作者站点的跨内容索引、动态入口和管理面。 | 建立独立部署和数据源，维护数据库、备份、配置、鉴权、依赖更新与上游合并。保留 BlogSite 的发布适配器和已有链接仍需开发。 |
| fork 后裁剪成纯静态 Quartz | 保留 Quartz 的 Obsidian Markdown 解析、阅读结构和部分站内交互，仍可走 Pages。 | 重新接入静态目录与搜索，裁掉服务入口，验证前缀、URL 和三种可见性。适合把 Quartz 阅读或双链能力列为迁移目标的情况。 |
| 保留 Astro，移植阅读交互 | 利用既有探索地图、列表、类型、长期主题、系列和延伸阅读，为文章、笔记及项目提供统一浏览入口。 | 复用当前公开索引，为作者选定的公开目录构建树形侧栏，先做平滑展开、正文切换和返回后的位置恢复。 [现有界面评估](personal-lab-ui-report.md) · [探索页](../src/pages/explore/index.astro) · [延伸阅读规则](../src/lib/related.ts) |

第一轮可用同一条阅读路线比较两种前端。读者展开公开主题目录、打开一篇笔记、跳到关联文章，再按浏览器后退。检查筛选、目录展开和阅读位置是否恢复，同时验证手机收起目录、键盘操作、减少动态效果、关闭脚本时的普通文章链接、`/BlogSite/` 下的直达链接，以及公开、未列出、草稿在页面和构建产物中的预期差异。

[commit]: https://github.com/GoblinCwl/mirco-light/commit/409b47a113fa5acbc4c3259c2992aa5cced0a15d
[site]: https://goblincwl.site/
[modules]: https://goblincwl.site/Memo/MicroLight/%E5%BE%AE%E5%85%89%E9%9B%86%E6%A8%A1%E5%9D%97%E6%9E%84%E6%88%90%E4%B8%8E%E5%AE%9E%E7%8E%B0%E6%80%9D%E8%B7%AF
[readme]: https://github.com/GoblinCwl/mirco-light/blob/409b47a113fa5acbc4c3259c2992aa5cced0a15d/README.md
[license]: https://github.com/GoblinCwl/mirco-light/blob/409b47a113fa5acbc4c3259c2992aa5cced0a15d/LICENSE
[quartz-license]: https://github.com/GoblinCwl/mirco-light/blob/409b47a113fa5acbc4c3259c2992aa5cced0a15d/quartz/LICENSE.txt
[content-dir]: https://github.com/GoblinCwl/mirco-light/tree/409b47a113fa5acbc4c3259c2992aa5cced0a15d/quartz/content
[static]: https://github.com/GoblinCwl/mirco-light/tree/409b47a113fa5acbc4c3259c2992aa5cced0a15d/quartz/quartz/static
[compose]: https://github.com/GoblinCwl/mirco-light/blob/409b47a113fa5acbc4c3259c2992aa5cced0a15d/docker-compose.yml
[nginx]: https://github.com/GoblinCwl/mirco-light/blob/409b47a113fa5acbc4c3259c2992aa5cced0a15d/nginx.conf
[rules]: https://github.com/GoblinCwl/mirco-light/blob/409b47a113fa5acbc4c3259c2992aa5cced0a15d/architecture/service-rules.md
[quartz-config]: https://github.com/GoblinCwl/mirco-light/blob/409b47a113fa5acbc4c3259c2992aa5cced0a15d/quartz/quartz.config.ts
[layout]: https://github.com/GoblinCwl/mirco-light/blob/409b47a113fa5acbc4c3259c2992aa5cced0a15d/quartz/quartz.layout.ts
[reading]: https://github.com/GoblinCwl/mirco-light/blob/409b47a113fa5acbc4c3259c2992aa5cced0a15d/quartz/quartz/components/scripts/reading.inline.ts#L120
[catalog]: https://github.com/GoblinCwl/mirco-light/blob/409b47a113fa5acbc4c3259c2992aa5cced0a15d/quartz/quartz/components/scripts/contentCatalog.ts#L24
[graph]: https://github.com/GoblinCwl/mirco-light/blob/409b47a113fa5acbc4c3259c2992aa5cced0a15d/quartz/quartz/components/scripts/graph.inline.ts#L125
[search]: https://github.com/GoblinCwl/mirco-light/blob/409b47a113fa5acbc4c3259c2992aa5cced0a15d/quartz/quartz/components/scripts/search.inline.ts#L440
[dashboard]: https://github.com/GoblinCwl/mirco-light/blob/409b47a113fa5acbc4c3259c2992aa5cced0a15d/quartz/quartz/components/scripts/homeDashboard.inline.ts#L29
[pages]: https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages
[filter]: https://github.com/GoblinCwl/mirco-light/blob/409b47a113fa5acbc4c3259c2992aa5cced0a15d/quartz/quartz/plugins/filters/explicit.ts#L3
[visibility]: https://github.com/GoblinCwl/mirco-light/blob/409b47a113fa5acbc4c3259c2992aa5cced0a15d/quartz/quartz/util/contentVisibility.ts#L12
[policy]: https://github.com/GoblinCwl/mirco-light/blob/409b47a113fa5acbc4c3259c2992aa5cced0a15d/quartz/quartz/cli/contentPolicy.mjs#L2
[build]: https://github.com/GoblinCwl/mirco-light/blob/409b47a113fa5acbc4c3259c2992aa5cced0a15d/quartz/quartz/build.ts#L92
[quartz-readme]: https://github.com/GoblinCwl/mirco-light/blob/409b47a113fa5acbc4c3259c2992aa5cced0a15d/quartz/README.md

[explorer-ui]: https://github.com/GoblinCwl/mirco-light/blob/409b47a113fa5acbc4c3259c2992aa5cced0a15d/quartz/quartz/components/scripts/explorer.inline.ts
[motion]: https://github.com/GoblinCwl/mirco-light/blob/409b47a113fa5acbc4c3259c2992aa5cced0a15d/quartz/quartz/components/scripts/directoryDetailsMotion.ts
[spa]: https://github.com/GoblinCwl/mirco-light/blob/409b47a113fa5acbc4c3259c2992aa5cced0a15d/quartz/quartz/components/scripts/spa.inline.ts
[astro-router]: https://docs.astro.build/en/guides/view-transitions/
