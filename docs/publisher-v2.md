# BlogSite Publisher v2 维护手册

正式操作按[发布指南](publishing-guide.md)选择入口。本手册中的 `blogsite` 指[用户级安装](publisher-install.md)的 `bin/blogsite`。插件只调用同一安装根的 `bin/blogsite-rpc rpc`。维护计划与插件计划分别归发起方所有。各节按任务选用，首次接管、停用交付和备份切换都需要相应授权。

## 已接管站点

先核对当前账号、安装版本和站点。以下命令用于已有的正式任务库。打开 SQLite 可能写入日志或升级表，`describe` 在缺库时可能创建数据目录。要求文件零写入时只用已有记录或获准的公开查询。

```sh
export PATH="$HOME/Library/Application Support/BlogSite/bin:$PATH"
blogsite install verify
blogsite v2 describe
blogsite v2 backup policy
blogsite v2 baseline
```

`describe` 核对站点及 `deliveryEnabled`，管理端结果不能证明具体设备已配对。`backup policy` 独立报告异地传输策略。`baseline` 读取远端头并对照已核验基准。`verified` 可继续确认，`cached` 仅可预演，缺失或分歧时暂停。既有站点不重复初始化，不重复登记令牌或签发邀请码。普通文章操作直接看[作者批准与交付](#作者批准与交付)。

## 首次接管

1. 确认站点、分支、GitHub Pages 根目录发布来源和当前完整 SHA。独立保管已核验内容目录、静态网站、两份摘要和源代码提交。使用切站归档时应选已绑定实际提交的 `verified-content`，不能用仍带 Astro 基准的旧候选。恢复包接管见下节。
2. 为指定仓库配置独立细粒度令牌。Contents 读写，Pages、Deployments 和 Actions 只读，保留必要的元数据读取。权限按仓库限制，另由 GitHub 的分支规则保护产物历史。建议禁止删除、强推和非线性历史。工具不修改远端仓库设置。由维护者通过终端安全输入交给 Publisher，不放入命令行参数、普通文件或终端历史。
3. Mac 上采用独立的用户级数据目录。正式目标锁定为 Soce1lo/BlogSite 的 gh-pages 和 https://soce1lo.github.io/BlogSite/ 。正式任务只在这份任务库中处理。遇到未知模式或不匹配的目标时停止，先按原请求核对。

```sh
export PATH="$HOME/Library/Application Support/BlogSite/bin:$PATH"
repository=Soce1lo/BlogSite
base_url=https://soce1lo.github.io/BlogSite/
read -rs publisher_credential
printf '%s' "$publisher_credential" | blogsite v2 credential github --repository "$repository" --base-url "$base_url"
unset publisher_credential

blogsite v2 init --mode production --repository "$repository" --base-url "$base_url" \
  --snapshot "$verified_content" --sha256 "$manifest_sha256" \
  --public "$frozen_public" --artifact-digest "$artifact_digest" --source "$source_commit"
blogsite v2 baseline
```

`manifest_sha256` 是内容清单文件的原始字节摘要，`artifact_digest` 是静态路径与各文件摘要映射的规范 JSON 摘要。接管会读取远端和正式网站，逐项核验。失败时保留现场，禁止把缺失、缓存或漂移的基准当作空站。接管本身不产生新提交。

### 交付身份

只接受维护者通过标准输入提供的专仓凭据。停用时没有凭据可以匿名读取公开 Git 基准。不能使用系统凭据或 GitHub CLI 登录进行授权，旧身份选择命令会被拒绝。只有首次接管、旧凭据架构迁移或授权轮换才需要登记令牌。已启用站点须按授权先暂停交付、核对在途任务，才能轮换令牌。格式 2 的兼容升级保留现有站点授权。

凭据以 0600 本机明文文件保存，使用独立账号和磁盘加密。Git 不读取系统及用户配置，也不提供交互式回退。固定的 HTTPS 凭据脚本只为目标仓库应答。令牌会在受控 Git 子进程的环境中短暂可见，固定的推送检查脚本在执行检查前立即清除它。不要使用打印环境或进程参数的调试工具。站点启用仍验证仓库写入权限、Pages 配置、远端头和无写入推演。

权限核对、预览和交付准备不占用 Chromium。遇到等待见[发布等待与处理](#发布等待与处理)。

## 单独核对构建程序

首次导入历史静态树，或更新安装版本后，先制作纯站点计划。查看预览、影响项、站点前缀、未列出范围和全部摘要。

```sh
blogsite v2 plan --intent site
blogsite v2 preview --plan "$plan_id" --input-digest "$input_digest"
```

若产物和当前内容快照都没有变化，核对后使用以下命令在本机认可构建身份。若静态产物变化，按站点更新独立确认并交付，不得借内容批次发布。

```sh
blogsite v2 approve-builder --plan "$plan_id" --input-digest "$input_digest" --artifact-digest "$artifact_digest"
blogsite v2 preview close --plan "$plan_id"
```

维护者结束预览时应关闭自己的计划，即使验收未通过也要确认进程、租约和监听已退出。`approve-builder` 仅记录已核对的构建身份，不生成发布提交或回执。

## 配对及启用

以下命令分别用于新增设备和启用站点，按需选择。使用本站已核对的 `repository` 和 `base_url`，仅在明确授权后执行。

- 新增设备时用 `blogsite v2 pair invite`。
- 启用交付时用 `blogsite v2 enable --repository "$repository" --base-url "$base_url"`，将核对远端权限、发布源和实际分支头。

首次绑定在指定 Mac 的插件设置页输入邀请码。不要将邀请码或令牌发送到仓库、讨论、日志及同步目录。确认插件展示的真实仓库、分支和网址。正常编辑不启动 Publisher。关闭客户端后已受理任务可以继续，重启后主动查询原任务。

- 暂停正式交付时用 `blogsite v2 disable --repository "$repository" --base-url "$base_url"`。仅暂停异地备份时请用下节的备份开关。
- 撤销指定设备时用 `blogsite v2 pair revoke --client-id "$client_id"`。撤销与停用站点分别授权。

## 本机快照与异地备份

每次发布核验成功后都保留完整的本机恢复包。受理时按 `policy` 决定是否自动传输。`configured` 仅表示有仓库绑定，历史 `ecs=saved` 只描述对应版本。`blogsite v2 backup policy` 可分别核对备份策略和 GitHub 交付开关。仅暂停异地传输时使用 `blogsite v2 backup disable` 并指定仓库和站点地址。详见[本机快照与历史备份](backup-recovery.md)和 [ADR 0005](adr/0005-local-snapshots.md)。

## 作者批准与交付

日常使用插件的站点发布视图。只交选中的公开内容和逐件批准的附件。确认前复核原文版本、来源许可、未保存编辑、目录变化、依赖、完整撤稿和风险项。离线缓存可以预览，不能跳过线上基准核对。未列出内容可从链接和公开 Git 历史中取得。

经授权的维护者也可从独立交接目录执行 `blogsite v2 plan --intent content --package "$handoff"`。目录包含无凭据的请求清单和逐项声明的文件。用同一计划预览。计划有效期两小时，最终确认时间必须在计划生成后且距受理不超过五分钟。确认文件按[协议 release 字段](../contracts/publishing/protocol/v2/schema.json)提供原请求号、站点、实际目标、基准、计划、输入和产物摘要、确认时间与两组精确批准项，不含认证对象。新稿来源无法独立复核时回到插件。以下命令会改变已启用的站点。

```sh
blogsite v2 release --confirmation "$approval_file" --confirm "$artifact_digest" --input-digest "$input_digest"
```

## 发布等待与处理

先看原任务的 `stage`、`outcome`、`pushState` 和 `allowedActions`。维护端 `v2 status --request-id "$request_id"` 在标准错误说明等待原因，标准输出保持单行 JSON。插件按同一组字段和 `problem.code` 展示。查状态不会重新推送。

| 看到的状态 | 影响和原因 | 怎么处理 |
| --- | --- | --- |
| `BUILD_BUSY` | 同一计划正在构建，避免两次预览写入同一目录 | 等当前构建结束再打开。其他计划和本地编辑可继续 |
| `TARGET_BUSY`、`accepted`、`preparing` | 同一目标已有任务或配置操作，防止覆盖前一批 | 查原请求。开发和读取可继续，勿换号提交 |
| `pushing` 且 `running` | Git 写入尚未确认。重复提交可能让同一批次生效两次 | 等待原任务返回，使用原请求号查询 |
| `unknown` 且不再运行，或 `REQUEST_NOT_FOUND` | 断线或记录缺失无法证明未推送 | 先核对原编号、预期父提交和候选提交。按[中断与异常](#中断与异常)查证，不重发 |
| `notStarted` 且 `needsAttention` | 进程中断，仍需确定是否已进入写入阶段 | 按允许动作查证原任务。确认 `notApplied` 后才按需重新计划 |
| `confirmed`、`deploying`、`verifying` | 已推送，仍在等待对应部署、HTTP 内容或浏览器核验。此时不能提前登记上线 | 运行中只查询。需要处理时按允许动作继续核验原任务，勿重复发布 |
| `DESKTOP_BUSY` | 另一项[受管验收](desktop-acceptance.md#查看当前占用)仍在使用浏览器，避免抢占 | 等其退出后继续原核验。权限核对、构建、网络读取及其他项目开发不受影响 |
| `BASE_MISMATCH`、`DELIVERY_HEAD_CHANGED` | 远端、目标或基准已变化，继续可能覆盖其他版本 | 查原任务和实际远端，按当前可信基准重新预览 |
| `SITE_UPDATE_REQUIRED` | 构建身份已变，防止把站点更新混入文章交付 | [核对纯站点计划](#单独核对构建程序)。内容和产物均相同可只认可本机构建身份 |
| `MAINTENANCE_BUSY`、`BACKUP_BUSY` | 配置或备份操作未结束，避免中途换身份或重复传输 | 等同一项维护结束，按原版本查备份状态 |
| 已核验且 `backup.ecs=failed` | 仅异地传输失败，已核验回执和本机快照有效 | 仅在允许时补传该版本。`notConfigured` 无需处理 |

[发布任务库](../publisher/v2/journal.ts)对同一目标的受理、请求去重和未决交付负责。新旧程序使用同一正式任务库。新版只在[最终 Git 写入](../publisher/v2/delivery-git.ts)按仓库和分支持有系统互斥，操作完成或进程退出即释放。空的互斥文件不代表仍有任务。实际写入仍核对预期父提交。失联的写入继续按原请求对账，不靠删文件解除。

进程交接最多等待 15 秒，预览交接最多 120 秒。交接超时不表示请求未受理。线上核验总预算为 20 分钟，其中 Pages 轮询最多 14 分钟，HTTP 核对最多 3 分钟。到期后还需等待浏览器退出。首次核验成功时可能按该批原策略继续备份。

## 中断与异常

- `blogsite v2 status --request-id "$request_id"` 仅查原任务。超时、首次响应丢失和请求查不到时都禁止换号重发。重复受理返回原任务。
- `blogsite v2 verify --request-id "$request_id"` 按原任务的 `allowedActions` 查证已准备的提交或已交付版本。操作可能启动受管浏览器、写入修订或完成首次核验。首次核验可能触发该批受理时确定的异地传输。若执行进程在首次推送前已停止，关闭已证实未执行的任务。已尝试推送时先核对完整远端头，再检查对应部署、访客内容和发现范围。
- 重复核验保留已经到达的最远阶段。即使本次在更早的部署检查中失败，仍可按原请求继续核验。中断状态占用独立的修订号，后续接管核验或显式对账产生更高的修订号。
- 远端仍为预期父提交且推送结果未知时，保留互斥。维护者根据原请求、候选 SHA、远端历史、相关部署和运行进程，明确确认没有在途写入并且原提交未生效后，才可以显式对账。下列操作不会推送。若候选已在远端，转为独立核验，执行前须满足相同的核验和桌面安全条件。其他头提交保持阻断。

```sh
blogsite v2 reconcile --request-id "$request_id" --parent "$expected_head" --candidate "$prepared_commit" \
  --repository "$repository" --confirm no-push-in-flight
```

已推送但核验失败时，使用 `blogsite v2 plan --intent recovery` 重新构建实际远端版本。要修改稿件或撤稿，附加经过核对的 `--package`。核对计划的预期父提交、实际差异、退出地址和公开许可，重新预览及确认。只追加新提交，不自动回退，也不把旧的私人内容或已经撤下的页面带回。

若核验中令牌失效，在暂停交付且原进程已结束后可轮换同站点的专仓令牌。先查证原任务。只有已确认推送、等待纠正且远端仍是该提交时，才可在启用命令中额外提供 `--parent "$pushed_commit" --confirm continue-recovery`。此操作保留待核验任务和最近可信基准，不会解锁普通内容提交或重复推送。

## 异机重建

从[备份与应急导出说明](backup-recovery.md)取得经过外部摘要核对的独立恢复包。先在空白目录验证，重新配置 GitHub 访问，确认远端版本一致后执行下列接管。原来已配对的设备、密钥和可执行指令不随包恢复。正式站点版本领先时保留线上内容并另行对账。

```sh
blogsite v2 restore verify --from "$bundle" --digest "$recovery_digest"
blogsite v2 restore adopt --from "$bundle" --digest "$recovery_digest" --mode production \
  --repository "$repository" --base-url "$base_url" --source "$source_commit"
```

## 验收入口

- 按[维护检查矩阵](codex-maintenance-guide.md#完整检查)执行源码验证。[本机合成演练](../tests/quartz/v2-operator.test.ts)使用 `--mode rehearsal`，显式指定系统临时目录下的 `blogsite-test-*` 任务库、`example.test` 或其子域名和本机裸仓库。预览限回环地址，交付只写临时 Git，回执不登记正式页面。真实宿主、手机、正式站点及异地服务器分别记证。
- Mac 安装测试可设 `BLOGSITE_TEST_INSTALL=1`，本机合成备份用 `BLOGSITE_TEST_RESTIC` 指向可信的 restic 程序。可以为 `tests/quartz/v2-operator.test.ts` 设置 `BLOGSITE_TEST_ENTRY` 指向隔离安装根下的 `bin/blogsite`。需要真实浏览器时使用[共享监督器](desktop-acceptance.md)。
- 选择要验证的 [KnowledgeVault V2 插件](https://github.com/Soce1lo/obsidian-knowledge-vault-v2-plugin/blob/main/docs/acceptance.md) 与 BlogSite 检出，记录两边的提交。在插件目录将 `BLOGSITE_PUBLISHER_CHECKOUT` 指向已准备 Quartz 的 BlogSite 检出绝对路径，再运行 `npm test` 和 `npm run build`。无该变量时联调用例可能跳过。
