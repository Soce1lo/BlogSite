# 访问次数与 GitHub 评论

本站继续由 GitHub Pages 托管静态文件，不增加服务器或数据库。GoatCounter 提供访问统计，giscus 将文章留言保存在 GitHub Discussions。正式 Quartz 站点沿用已核验的公开服务标识，见 [站点配置](../publisher/site/engagement.ts)。仅匹配正式目标的公开页面具备互动入口，浏览器还会核对正式路径与来源。每次站内切页都会清理之前的监听器。

## 页面与数据边界

- 文章发布日期旁显示单页访问次数，页脚显示全站累计访问次数；首页主体、导航、列表不变。
- 只有取得有效数字才显示计数。404、超时、接口关闭或错误都不显示假零值。次数沿用 GoatCounter 的 Sessions 设置口径，不表示精确人数。公开计数有延迟，四小时是本站切换查询范围的间隔。
- Quartz 仅在浏览器来源与正式目标匹配时上报。回环预览不请求统计或评论服务。
- 只记录页面 pathname，不记录查询字符串或片段；来源只保留 origin，不发送来源路径和查询。不要向服务提供私有来源路径。
- 上报使用 GoatCounter 官方稳定的像素接口，不加载其 `count.js`（该脚本会另外上报查询字段 `q`）。最终请求只包含路径、公开标题、来源 origin 与缓存随机值；不采集屏幕尺寸或点击事件，已知 WebDriver 与嵌入预览不计数。此方式仍不能保证识别所有机器人。
- `unlisted`、草稿和 404 页面不启用统计、计数或评论。公开文章的 `blog`、`notes`、`projects` 共用相同实现。
- 评论放在文章与延伸阅读之后，点击“加载评论”才连接 giscus；不自动要求登录，不自动创建 Discussion，不代替访客发布内容。
- 点击 15 秒后还没有收到有效高度时，显示慢加载提示和“重试加载”，保持原 iframe 可见。组件依赖[尺寸观察器](https://github.com/giscus/giscus/blob/3d6430237108ca4ee3eb6a1a20595201c09c72d5/components/Widget.tsx#L63-L73)报告高度。迟到的组件可继续显示，不自动创建第二个实例，也不需要再次点击。
- 组件可能先报告高度，再读取讨论。脚本加载失败或当前 iframe 明确报告网络错误时显示失败提示和手动重试入口。后续高度变化不能取消失败提示。没有讨论时仍显示首条留言入口。切换文章或重试后不接收旧 iframe 的消息。
- 旧文章的评论按首次公开地址取 `集合/slug` 精确映射，例如 `blog/example`。更换域名、Pages 前缀或文章标题不会串帖；主动改址后按快照中的原始地址保留关联。新 Discussion 由 giscus 在第一次有人留言时创建。
- 评论使用本站 token 生成的静态明暗主题 CSS，保留现有字体、纸感背景、辅助色与细线。GitHub 登录与留言由 giscus 提供。
- 正式 HTTPS 页面使用本站定制主题。

## 计数缓存与只读检查

GoatCounter 的[计数处理器](https://github.com/arp242/goatcounter/blob/c031008a8d28c85b36708824f23b28957e7ed262/handlers/vcounter.go#L247-L319)会缓存无记录的 404。超过四小时，仍可能先返回过期值，再异步更新。[缓存库](https://github.com/arp242/zcache/blob/61659fd033bd/zcache.go#L289-L302)的定期清理与过期时间分开。响应中的 `Age` 来自该计数的生成时间。`Expires` 每次按当前时间加四小时生成，不能用它推算数据年龄。浏览器禁用缓存不能保证服务端重新计算。

页面在读取时按 UTC 每四小时切换一次官方支持的 `start`、`end` 参数。上限为次日 UTC 零点，下限依次取 1970 年 1 月 1 日至 6 日，全部早于本站首条记录。六组日期范围覆盖相同的完整站点历史，单页与全站都保留累计口径。每个时段内所有访客共享相同的查询地址。每项只读一次，不使用随机查询串，不相加不同窗口的值，也不修改 `/count` 上报。构建不写死日期，跨时段重新打开页面或站内切页会使用新地址。上游入库延迟或设备时钟异常仍可能影响结果。

按[浏览器验收规则](desktop-acceptance.md)核对同账号状态后，用 `pnpm check:engagement --counter /projects/qemu-machine-device-lab/` 验收已有计数的公开文章。命令从公开索引核对路径，在受管浏览器中拦截写入，只允许本站资源和匹配文章的两项公开计数读取。检查同一次加载在桌面、平板、手机视口中的数字与响应是否一致，并在 `output/playwright/design-counter-*/` 留存报告和截图。它不启动评论组件，也不生成测试访问。尚无记录的文章不会通过这项正向检查。

## 配置访问统计

1. 在 [GoatCounter](https://www.goatcounter.com/) 创建托管站点，将网站地址设为正式 Pages URL。
2. 在 GoatCounter 设置中启用 **Allow adding visitor counts on your website**，否则公开计数接口不可用。
3. 填写站点代码。例如站点地址是 `https://your-code.goatcounter.com`，则 `PUBLIC_GOATCOUNTER_CODE=your-code`。不要填写完整 URL，也不需要任何 API key。
4. 保持默认 Sessions 设置时，显示的是去重后的访问次数。若更改该设置，历史与未来数据口径可能不同，应自行确认。

参考：[官方公开计数接口](https://www.goatcounter.com/help/visitor-counter)、[像素上报接口](https://www.goatcounter.com/help/pixel)、[Sessions 口径](https://www.goatcounter.com/help/sessions)、[隐私说明](https://www.goatcounter.com/help/privacy)。

## 配置 GitHub 留言

1. 评论仓库必须公开。在 GitHub 仓库 Settings 中启用 **Discussions**。
2. 由仓库所有者安装 [giscus GitHub App](https://github.com/apps/giscus)，只授权计划用于评论的仓库。App 安装属于独立的账号授权操作。
3. 在 [giscus 配置页](https://giscus.app/zh-CN) 输入仓库，选择一个 **Announcements** 类型的分类；从生成的代码中复制下面四个公开值。无需提供 GitHub token。

| 构建变量 | giscus 生成的字段 |
| --- | --- |
| `PUBLIC_GISCUS_REPO` | `data-repo` |
| `PUBLIC_GISCUS_REPO_ID` | `data-repo-id` |
| `PUBLIC_GISCUS_CATEGORY` | `data-category` |
| `PUBLIC_GISCUS_CATEGORY_ID` | `data-category-id` |

本站代码固定 `specific` 映射和逐文章 term、严格匹配、中文、评论框在上方，并关闭主帖 reaction 区域；不要直接用配置页的整段脚本替换本站组件。

仓库根目录的 `giscus.json` 限制评论来源为 `https://soce1lo.github.io`。giscus 从**评论仓库的默认分支**读取此配置；仅存在于本地功能分支时尚未生效。使用独立评论仓库时应把配置放到那个仓库，使用自定义域名时应更新 `origins`。本地和 giscus 配置页的嵌入预览可能因此被拒绝，这不代表正式域名接入失败。

公开仓库 ID 可以通过 GitHub GraphQL 查询；分类未建立前无法得到 category ID。必须填齐四项才显示评论区，未配置时不会留下空标题或加载按钮。

## Astro 兼容检查与旧变量

`.env.example` 仅展示公开配置。将需要的配置添加到被 Git 忽略的 `.env.local`，不要覆盖现有本地 Vault 配置；不要在任何 `PUBLIC_*` 变量里放令牌。

在仓库 **Settings → Secrets and variables → Actions → Variables** 中创建同名的五个 `PUBLIC_*` 变量。仅日落期兼容工作流在构建时读取它们；它们会进入公开 HTML，因此使用 Variables 即可，不使用凭据。

```bash
pnpm test
pnpm check:publish
SITE_URL=https://soce1lo.github.io BASE_PATH=/BlogSite pnpm build:astro
SITE_URL=https://soce1lo.github.io BASE_PATH=/BlogSite pnpm preview:astro
```

`astro.config.mjs` 从进程环境读取站点地址与前缀，因此构建和预览命令都要传入这两个值；不要只依赖 `.env.local` 中的同名字段。

`SITE_URL` 与 `BASE_PATH` 只供 Astro 兼容构建指定。自定义主题位于 `/BlogSite/giscus/light.css` 和 `/BlogSite/giscus/dark.css`；它们随站点构建生成，正式上线前不会存在于线上。GitHub Pages 的跨域响应允许 giscus 加载这些 CSS；自定义托管需保证 CSS 的 CORS 响应允许 giscus，不能依赖 `Response` 中的自定义服务端 header 在 Pages 生效。

## 上线验收与回滚

先核对[浏览器验收规则](desktop-acceptance.md)、同账号活动和 `pnpm desktop:status`。下面各项检查在授权范围内串行运行。可安全重放的浏览器验收只由共享监督器在回收后最多重试一次，分别保留运行记录。诊断不签发正式发布回执。

- `pnpm check:engagement` 只从正式公开索引选择文章、笔记和项目各一篇，在桌面、平板、手机视口观察计数、按需加载、主题样式与评论输入区。额外在一个隔离环境里拦截匿名讨论请求，检查网络错误提示和手动重试。截图与结果保存在命令给出的 `output/playwright/design-engagement-*/`。不登录、不发评论、不写访问像素。
- `pnpm check:engagement --slow-comments` 在一篇公开文章上，只在验收浏览器内暂缓放行一个 giscus 启动脚本。等到 15 秒的慢加载提示出现，记录原 iframe 是否保留，放行后检查同一组件是否恢复。每次验收只点击一次加载。该命令用于验证恢复行为，不能衡量访客实际遇到慢加载的频率。若上游脚本结构变化而未能拦到指定资源，检查不通过。
- `pnpm check:engagement --publisher "$release_id"` 使用当前正式版本在本机已核验的发布快照，运行 Publisher 的访客浏览检查。版本号取自已核验的 `v2 baseline` 的 `baseRelease`。只输出检查阶段、资源种类、状态和告警，不打印完整请求、用户信息或评论正文。出现第一方错误或第三方告警时命令失败，按报告定位。

常规检查的第四项 `blocked` 在独立环境重新打开第一篇样文，点击加载后才模拟讨论查询断开。排查时先看报告的 `navigation`。每次主文档导航单独记录用例、序号、耗时、结果、已知网络错误码和可用的 HTTP 状态。即使没有产出完整的用例结果，也能区分打开文章失败和进入互动后失败。记录中不保存原始异常、网址、请求头或正文。

常规与慢加载检查只对尚未收到响应的首个文章 GET 做有限恢复。[导航](https://playwright.dev/docs/api/class-page#page-goto)和[请求失败事件](https://playwright.dev/docs/api/class-request#request-failure)必须指向同一次主文档请求，并一致报告连接重置、连接关闭、网络切换或浏览器临时节流。此时在同一页等待 750 毫秒，最多补发一次，共用原来的 14 秒。首次失败保留在报告里。导航层遇到超时、证书与域名错误、重定向、HTTP 错误、关闭或取消时不补发 GET。导航恢复本身不重复执行评论交互，不重新启动浏览器，也不改变线上访客行为。

验收在关闭环境前等待已经发起的读取结束。全站计数和成功返回的单页计数都应与显示值一致。单页未命中并返回明确的零值 JSON 时保留隐藏状态。全站接口 404、限流、无效数字和网络错误仍然提示异常。像素发送条件和字段使用合成事件测试，真实统计入库需另查服务端报表。

Publisher 在每次浏览器检查结束时，将分阶段结果写入[同一监督目录](desktop-acceptance.md)的 `<运行号>.services.json`。对照同一运行号的退出结果和产物摘要阅读。`partial=true` 表示仅含异常退出前的观测，未进入检查时可能没有服务记录。最多保留 128 项操作，只含阶段、资源类别、结果码、HTTP 状态及相对耗时，不记录 URL、请求头、令牌、标题或评论。评论的脚本、框架和讨论读取共用 15 秒预算，计数上限为 5 秒。复查会生成新运行记录，原发布回执和历史告警不变。

排查时按 `part` 区分入口脚本、iframe、启动脚本、组件脚本、其他脚本块、清单、样式和讨论查询。对比单项读取耗时 `durationMs`、该项开始时的剩余预算 `budgetMs` 与整轮相对时间 `elapsedMs`。Publisher 用 Playwright 转发和校验读取，常规互动检查由浏览器直接加载允许的资源。两者都只做匿名读取。验收超时仍会告警，不会因读者可以继续等待就判为通过。

评论验收只在指定的公开文章点击加载后，允许对应 giscus 组件匿名读取同一仓库、分类及原始文章标识的首屏数据。禁止携带凭据、写入和登录。只有明确的 `Discussion not found` 响应才按空讨论处理，仍须在 iframe 内看到输入框或已有评论。仅有高度消息不能证明讨论读取成功。参见 giscus 的[讨论读取](https://github.com/giscus/giscus/blob/main/services/giscus/discussions.ts)和[组件消息](https://github.com/giscus/giscus/blob/main/components/Widget.tsx)。

配置服务、安装 App、提交、推送和部署是独立步骤。本地构建成功不代表线上统计或 GitHub OAuth 已验证。

维护 Quartz 时先核对[正式目标与公开服务标识](../publisher/site/engagement.ts)、公开计数开关、Discussions、App 授权和分类。按[纯站点计划](publisher-v2.md#单独核对构建程序)审阅页面变化，获准后通过 Publisher 交付。上一节的构建变量只参与 Astro 兼容检查。

- 正式页面只发送一次页面访问，刷新后的数值可能仍来自缓存；不把未立即增加当作失败。
- 首页仅显示全站计数；公开文章有单页计数与留言；三个集合均需检查。404 与 `unlisted` 页面不发送第三方请求。
- 点击留言后核对明暗主题、GitHub 登录与发送流程。实际留言会公开保存，测试评论必须由用户明确授权或亲自发送。
- 使用广告拦截器、断网或服务异常时正文仍可阅读，计数隐藏，评论提供重试与 GitHub 链接。
- 需要停用时，在正式站点配置中分别移除对应的公开标识并重新审批交付；已有统计与 Discussion 不会被删除。只移除 App 不会自动清理历史留言。

参考：[giscus 官方配置](https://giscus.app/zh-CN)、[主题与消息配置](https://github.com/giscus/giscus/blob/main/ADVANCED-USAGE.md)。
