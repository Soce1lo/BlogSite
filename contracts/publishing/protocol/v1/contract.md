# BlogSite 发布协议 1

本目录定义本机预演的公开交接对象、快照格式 1 和预演结果。[正式发布协议 v2](../v2/contract.md) 复用这里的页面、目录、附件、差异及摘要定义。客户端固定本目录的版本，复制合成样例运行消费测试即可，无需安装 BlogSite、Quartz 或访问私人资料。

## 能力协商

首次连接读取 `describe`。本版仅开放 `describe`、`baseline`、`plan`、`preview`。`build` 是预览的无监听形式，`import`、`export`、`adopt` 为维护者的本机快照命令。`deliveryEnabled` 和 `paired` 均为 `false`，本地结果永远不能作为已上线回执。版本、必需能力、变更类型或公开语义不认识时停止操作。今后增加无歧义的可选返回字段可由客户端忽略。

命令行是首个传输方式，参数见[操作指南](../../../../docs/publisher-preview.md)。进程成功时向标准输出写一行 UTF-8 JSON。失败时向标准错误写一行错误 JSON，并以非零状态退出。`preview` 在就绪后继续提供本机只读服务。完整字段约束见 [输入 schema](schema.json) 和 [返回 schema](responses.json)，均采用 JSON Schema 2020-12。合并后的站点约束如下。

| 操作 | 本机输入 | 返回 |
| --- | --- | --- |
| `describe` | 可指定版本及已初始化工作区 | 支持的操作、目标、版本和交付能力 |
| `baseline` | 工作区，可选一个当前永久地址 | 完整公开清单、首发及历史地址、资源与正文摘要。只在按地址查询时返回该页正文 |
| `plan` | 工作区和一个交接包，或仅使用基准内容 | 计划、目标、基准、各项差异、受影响的页面、需单列核对的变化、摘要和失效时间 |
| `preview` | 工作区、计划、输入摘要，可选本机端口 | 同一计划及实际产物摘要、检查计数、只读预览地址 |
| `build` | 与预览相同但无端口 | 同一份产物的预览结果，省略网址 |

工作区路径和交接包目录仅由指定 Mac 上的操作者选择，不能从请求里传入。每个工作区持有一份不可原位覆盖的基准和若干候选，不自动推进。空站须用已核对且 `pages` 为空的清单导入。缺失的基准不能视作空站。`onlineVerified: false` 表示此版本尚未接入公网对账。

## 交接包

`request.json` 使用 [handoff](schema.json#/$defs/handoff)。`siteId` 和 `baseRelease` 必须与基准一致。插件只交接被选中的完整公开页和附件，不发送页面代号、私人路径、未选改稿、私人登记、规则、凭据、配置或命令。私人源的许可、保存状态和重绑均由插件核实。

- `create` 指定新永久地址，默认短地址由客户端建议，可由作者覆盖。`update` 仅按本次基准中的 `previousPermalink` 定位。首发日固定，公开日期为有效的 `YYYY-MM-DD`，可选的修订日不能早于首发。计划不按时间覆盖未选页。
- 站内页面地址采用带尾斜杠的根相对路径，仅含小写 ASCII、数字和段内短横线。不得包含域名或部署前缀。生成器负责一次性加入 `target.baseUrl` 的路径。保留站点入口、`/d/`、`/images/`、`/static/`、历史地址与已撤下地址。重复、冲突或系统路径均阻断。`aliases` 只能追加。主动改址后所有旧址直接跳至当前地址，`originalPermalink` 保留订阅身份。
- `directory` 由可公开的显示名组成。只为显示在目录里的公开页建立目录。每个目录使用独立的 `/d/…/` 地址。新目录使用完整显示段数组规范 JSON 的 SHA-256 前 12 个十六进制字符，碰撞时阻断。`directoryMoves` 逐项列出旧、新目录的完整段数组，旧目录须完全退出，新目录须存在且未占用。需要保留地址的子目录也要显式列出。未指定的移动不推断身份。
- `public` 可以被检索，`showInDirectory: false` 只隐藏目录入口及其层级。`unlisted` 要求 `showInDirectory: false`，只提供详情和已确认的显式链接，排除在目录、推荐、图谱、反链、搜索、标签、站点地图和 RSS 之外。任何人持有网址均可阅读。隐藏目录或未列出均不提供保密性。
- 正文选用 `markdownRef` 或 `markdown` 之一。推荐 `pages/<批内代号>.md`，UTF-8、无 frontmatter，最多 4 MiB。支持普通 Markdown、代码、表格和提示框。站内链接由插件解析为逻辑地址，可带章节片段。同站完整网址（含自动链接）需先改为逻辑地址，以便核对未列出目标和撤稿影响。外链允许 HTTP(S) 和邮件。未解决双链、管理查询、原始 HTML、本机路径、外部嵌入和缺失目标均阻断。围栏内的普通教学代码不参与链接计算，本机路径检查仍覆盖代码。
- 图片使用 `assets/<批内代号>.<扩展名>`，公开位置位于 `/images/`。每项绑定 MIME、字节数、原始字节的 SHA-256，单文件最多 20 MiB。支持 PNG、JPEG、GIF、WebP 和受限静态 SVG。只读取声明的普通文件，引用必须与声明一致。公开路径保留大小写，仅大小写不同的两个地址会冲突。共享路径要求字节相同。仅修改一篇时需为新字节改用新地址。移除最后一个引用后，图片退出候选产物。
- `withdrawals` 为单列的原公开地址数组。缺席、失联、缩小插件规则、空数组均保留旧版。仍被引用时阻断。撤下页面的现址、旧址均保留在快照的 `retiredRoutes`，不会生成公开占位页面。

## 差异和冻结

`effects.details` 是按页面列出的前后公开元数据与摘要，新增的前项、撤稿的后项为空。`affected` 按前后两版的现址、旧址、主题和系列计算可能受影响的未选页面，整站导航和索引会一起重算。`reviewRequired` 单列撤稿、改址、别名、扩大可见性、未列出引用和附件变化。单页移除共享图片也会产生 `ASSET_CHANGE`，仅当最后一处引用消失时才列入 `removedAssets`。出现阻断时直接返回错误，不生成可用计划。空的 `blockers` 不构成交付许可。

原始文件按原字节计算 SHA-256，结果为小写 64 位十六进制。结构摘要对 JSON 对象递归按 ECMAScript 键排序后用 `JSON.stringify` 紧凑序列化，保留数组顺序，使用 UTF-8，无末尾换行。时间与随机计划标识由本机生成。

| 字段 | 摘要对象 |
| --- | --- |
| `manifestSha256` | 导出的 `content/snapshot.json` 原始字节，导入时用独立保留的值比对 |
| `snapshotDigest`、`baseDigest` | 规范化快照清单，含每份正文与图片摘要 |
| `pageDigest` | 页面公开清单，排除正文、包内文件引用和本字段 |
| `requestDigest` | 规范化 `request.json`，纯站点预演取 JSON 的 `null` |
| `candidateDigest` | 候选快照清单，含合并后的完整页面及地址关系 |
| `builderDigest` | Quartz 固定版本、Node 版本、依赖锁、站点配置及参与构建的代码与素材摘要 |
| `inputDigest` | [planFields](responses.json#/$defs/planFields) 去掉 `inputDigest` 本身，绑定目标、基准、预览有效期及上述输入 |
| `artifactDigest` | 产物根目录下按相对路径映射到各文件原始摘要的规范 JSON，含 `.nojekyll` |

计划有效期为两小时。预览重新检查基准、计划、构建依据及冻结内容，复用同一计划第一次构建的文件。工具在产物目录外另存清单摘要。首次构建后，清单、检查计数或静态文件缺失和不匹配都应重新计划。交接包之后的修改不会进入已冻结计划，新变化需重新计划。CLI 无权访问私人原文，不能据此判断原文或许可仍然有效。

## 失败与后续交付边界

- `BASE_MISSING`、`BASE_MISMATCH` 先核对或在新工作区恢复基准。`SOURCE_CHANGED`、`PLAN_EXPIRED` 重新核对计划，禁止替换已审过的文件。
- `INVALID_REQUEST`、`INCOMPATIBLE_VERSION`、`UNSAFE_INPUT` 由交接方修正。`ROUTE_CONFLICT`、`DEPENDENCY_CONFLICT`、`ASSET_MISMATCH` 先解决路由、链接和资源影响。`BUILD_FAILED`、`QUARTZ_MISSING`、`IO_ERROR` 检查本机构建环境。错误不会携带私人正文、命令或本机文件名。
- `release`、`status`、`verify`、`retryBackup` 预留，当前明确返回 `NOT_AVAILABLE`。未来交付须重新核对许可、实际目标、基准、两个摘要、待核对项和完整撤稿集合，持久化请求后按站点互斥。相同请求只返回原任务，未知结果只查证。已推送、已核验、异地备份成功分别记账，补备份不能重发页面。未经双边联调不得启用。

## 消费端样例

[基准 r42](examples/r42/snapshot.json) 配套[原始清单摘要](examples/r42.sha256)。[增量](examples/update/request.json) 仅替换甲。乙保留线上旧稿，失联的丙保留未列出详情。甲的旧址即使本次传空数组也保留。[期望结果](examples/expected.json) 固定输入、候选和基准摘要及逐项差异。工作区、计划编号、失效时间和构建相关摘要由具体运行决定。
