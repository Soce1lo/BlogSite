# BlogSite 发布协议 v2

本目录是正式协议的唯一权威。保留 v1 CLI 及快照格式 1。使用者显式启用 v2，不认识的版本、能力、动作、公开语义、任务或确认项都停止交付。示例仅使用虚构站点。

[请求头](schema.json)与[响应](responses.json)按 JSON Schema 2020-12 定义，复用本仓库协议 1 的页面和差异约束。两个版本的 schema 与 responses 按各自的绝对标识预载到同一校验器，不需要访问线上地址。发布操作和错误都在标准输出返回一行。调用方至少检查版本、操作名、成功标记、目标和响应形状，不能根据退出码推断远端操作结果。

## 指定 Mac 的短进程

Publisher 安装在用户级目录。插件只允许使用安装清单格式 2 的固定入口 `bin/blogsite-rpc rpc`。缺少新版入口时停止并提示升级，不尝试旧管理程序。安装格式不改变发布协议的版本和请求字段。每次调用传入一个 UTF-8 单行 JSON 对象和 LF。仅 plan 允许在 LF 后按 files 顺序紧接原始文件字节，精确到 EOF。每个声明包含 ref、bytes、sha256。限制请求头 4 MiB、正文 4 MiB、图片 20 MiB、文件合计 128 MiB、最多 512 个文件。拒绝额外、缺失、重复引用冲突、链接和越界路径。维护者可在本地选择独立目录，目录绝对路径不进入协议。响应是单行 JSON，包含 protocolVersion、operation 和 ok。失败包含安全的 code、message、routes 和建议动作，不携带本机文件名、正文或底层异常。退出、超时和读取失败不能认定未交付。

describe 在未配对时只公开版本、限制和能力。绑定由本机维护入口授权一次性邀请，客户端以 pair 和 code 认领，设备本地保存所得随机 clientId 与 token。此后每次调用以 auth 对象提供二者，认证信息只经过进程管道，禁止写入交接包、回执、日志、同步或恢复材料。配对只适用于指定站点。真实 Git 和备份访问凭据由 Publisher 单独管理。

固定入口只在正式任务库查找邀请码摘要或随机客户端编号，随后独立校验设备和目标。找不到绑定就停止。正式站点固定为 `Soce1lo/BlogSite` 的 `gh-pages`，站点地址为 `https://soce1lo.github.io/BlogSite/`。

本机合成演练由测试入口显式指定临时任务库和本机裸仓库。成功响应带 `rehearsal: true`，目标使用 `https://example.test/` 或其子域名、虚构仓库和 `gh-pages` 分支。演练不连接 GitHub 或异地备份，不更新正式身份。客户端拒绝带演练标记的其他目标。历史记录仅供本机查阅，不能据此向不支持的目标发起请求。

### 合成消费样例

用 [r42 基准](../v1/examples/r42/snapshot.json)和[单篇修订](examples/selection/request.json)演练。演练程序建立临时裸仓库后，用实际种子提交的完整 SHA 替换两份材料里的 r42。插件在内存添加本机认证对象，把清单压为 UTF-8 单行，加 LF 后紧接 [49 字节的 Markdown](examples/selection/pages/a.md)。仅甲更新，乙出现在影响列表并保留旧正文，失联的丙继续保持未列出。终态回执只登记甲。基准 SHA、请求标识、计划标识、时间和构建摘要由各次执行产生。

沿用 [v1 规范化与摘要](../v1/contract.md#差异和冻结)。requestDigest 对转换后的 v1 公开交接对象取摘要，不包含认证、RPC 信封和传输文件表。风险项 id 是前缀 r- 与由计划编号、从零开始的序号和原风险对象构成的数组摘要。inputDigest 覆盖全部计划字段，含 protocolVersion、expectedHead 和带编号的风险项，不包含自身、operation、ok、rehearsal、预览网址、产物摘要或检查计数。恢复时 parentDigest 可绑定不同于最近可信基准的实际父版本。确认时间须为带时区的完整秒，可有一至三位毫秒。

## 内容和授权

- baseline 返回已核验发布基准、目标、页面清单、公开目录、历史地址和摘要。page 限定读取某个版本的公开正文。state 为 verified、cached、diverged 或 missing。empty 单独表示经确认的空站。缓存只允许预演。
- plan 沿用 v1 的 changes、withdrawals、directoryMoves，另带 siteId、baseRelease 和 files。只交选中的完整公开稿、逐项批准的附件和单列的原撤稿地址。私人身份、路径、未选改稿和凭据禁止交接。保留未选页面的基准版本、首发、旧址和退出地址。effects 区分正文操作与派生影响。reviewRequired 每项包含 id，阻断时不给可用计划。
- preview 按 planId 和 inputDigest 打开同一份静态产物，返回 artifactDigest 和本机只读网址。计划两小时有效，失效后不得替换产物。关闭预览不等于批准交付。
- release 是唯一发起新交付的操作。插件先复核本地原文、授权、依赖和附件，再保存精确的确认对象和 requestId。请求覆盖 siteId、target、baseRelease、planId、inputDigest、artifactDigest、confirmedReviewIds、confirmedWithdrawals 和 confirmedAt。要求两组确认与计划逐项相等。Publisher 检查配对、基准、远端头和冻结产物，先持久受理，再对外交付。仅向已配置目标的 gh-pages 快进推送完整静态树。

## 公开元数据

作者按发布端口、逐篇确认本次对外提供的内容。Publisher 只接收[公开页字段](../v1/schema.json#/$defs/metadata)和去掉属性区的正文。来源笔记的属性、候选值和选稿依据留在来源端。站点不查询私人笔记，也不要求作者为客户端升级改稿。

- 未选页面沿用发布基准。选中的更新页提交完整公开版本，保持已有首发日和永久地址历史。协议中的 `aliases` 只表示旧公开地址。
- `tags` 和 `description` 都可省略。需要沿用已公开的标签或摘要时，在本次完整公开页中携带原值。省略标签或传空数组会清除该页旧标签。原来就没有标签时，两种写法沿用基准的字段形态，不单独产生更新。公开快照保留非空标签的拼写和顺序。
- 省略 `description` 表示没有作者提供的公开摘要。搜索和悬停预览可从公开正文取片段，不向来源端补取其他字段。未列出页不进入搜索、标签或订阅。
- 公开字段不能夹带私人路径、未解析双链或额外的本地字段。插件负责作者选择，站点负责校验收到的公开数据。正文中的技术示例仍遵循[正文和附件约定](../v1/contract.md)。

## 任务及恢复

同站点同 requestId 同确认对象返回原任务，不同则拒绝。已受理计划不得换号重发。按实际仓库和分支互斥。推送前固化预期父提交、拟交付 SHA 和恢复材料。status 按 requestId 或 jobId 只查询。查不到原请求或结果不明时只查证。verify 只核对已有任务或版本。核对远端提交、相应 Pages 部署及线上访客入口后，才能推进已核验基准。releaseId 是实际 Git 提交，和旧基准、任务标识分别保存。晚到回执不得覆盖新基准。

stage 表示 accepted、preparing、pushing、pushed、deploying、verifying、verified。outcome 表示 running、completed、failed、needsAttention、cancelled。pushState 为 notStarted、unknown、confirmed、notApplied。只有 verified 和可信回执可登记已上线。已完成事实不可改写，补充证据按 revision 递增。异地备份状态独立。retryBackup 仅按 releaseId 和独立请求号补传已核验版本，不能重新构建、推送或改变网站。导入及恢复不恢复设备配对或执行旧命令。

备份策略由维护者在 Publisher 上选择。`describe.capabilities` 声明实现支持的操作，具体任务还受 `allowedActions` 和站点当前策略约束。受理时未启用异地备份的版本，核验成功后返回 `backup.local = saved`、`backup.ecs = notConfigured`。此时不提供 `retryBackup`。旧版本即使列出该动作，消费端也不应发起补传。已有成功回执的 `saved` 描述历史事实，不能据此推断当前策略。

| 情形 | 消费端动作 |
| --- | --- |
| INVALID_REQUEST、UNSAFE_INPUT、ASSET_MISMATCH | 在来源端核对获准内容，禁止盲目重交 |
| BASE_MISSING、BASE_MISMATCH、SITE_UPDATE_REQUIRED | 停止内容交付，核对已发布版本和构建身份 |
| SOURCE_CHANGED、PLAN_EXPIRED、CONFIRMATION_EXPIRED、REVIEW_REQUIRED | 撤销旧确认，重新审阅 |
| REQUEST_CONFLICT、PLAN_ALREADY_ACCEPTED、TARGET_BUSY | 查原任务，不能更换请求号重复交付 |
| REQUEST_NOT_FOUND、WORKER_INTERRUPTED、DELIVERY_PUSH_UNKNOWN | 保留确认记录，按已知提交和原请求对账 |
| 部署、HTTP 或浏览器证据不足 | 保持原已核验基准，只查证同一交付 |
| 已核验且异地备份未启用 | 正常登记上线和本机保存，不提示补传 |
| 已核验且异地备份待处理 | 补记上线事实，按任务允许的操作对同一版本单独补传 |
| BACKUP_DISABLED、BACKUP_NOT_ALLOWED | 停止本次补传，保留既有上线与备份事实 |

只有通过鉴权的 release 在持久化拒绝记录后，才能在错误响应中附加 rejection。它必须包含 accepted 为 false、原 requestId、planId、inputDigest 与 artifactDigest。客户端核对这四个字段和错误码白名单相符后，可将这次请求记为未受理并重新制定计划。该请求号不能再次用于交付。已经受理的任务始终按原任务查询。超时、冲突、响应不完整和单独查无记录都不能解除未决状态。

CLI 与恢复维护的具体输入见[操作手册](../../../../docs/publisher-v2.md)。已批准的批次和已核验的历史标识不同，补传成功只追加当前批次的修订号。
