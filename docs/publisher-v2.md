# BlogSite Publisher v2 维护手册

从[安装包](publisher-install.md)启动用户级工具。文中 `blogsite` 指安装根下的 `bin/blogsite`，可以在当前终端把该目录加入 PATH。开发版 `pnpm publisher` 保留 v1 入口。指定 Mac 可使用同一套任务库，插件只调用固定安装位置的 `rpc`。正式交付前检查[发布指南](publishing-guide.md)，以下命令只在对应目标和操作已经获得授权时使用。

## 首次接管

1. 确认站点、分支、GitHub Pages 根目录发布来源和当前完整 SHA。独立保管已核验内容目录、静态网站、两份摘要和源代码提交。使用切站归档时应选已绑定实际提交的 `verified-content`，不能用仍带 Astro 基准的旧候选。恢复包接管见下节。
2. 为指定仓库配置独立细粒度令牌。Contents 读写，Pages、Deployments 和 Actions 只读，保留必要的元数据读取。权限按仓库限制，另由 GitHub 的分支规则保护产物历史。建议禁止删除、强推和非线性历史。工具不修改远端仓库设置。通过安全输入提供凭据，不放入命令行参数、文件或终端历史。
3. Mac 上采用独立的用户级数据目录。正式目标锁定为 Soce1lo/BlogSite 的 gh-pages 和 https://soce1lo.github.io/BlogSite/ 。试验目标仅接受已约定的独立仓库，使用 `--mode trial` 的独立数据目录。临时仿真限定测试目录、虚构域名和本机裸仓库。真实账户不能通过切换工作区绕过待查证任务。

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

只接受维护者通过标准输入提供的专仓凭据。停用时没有凭据可以匿名读取公开 Git 基准。不能使用系统凭据或 GitHub CLI 登录进行授权，旧身份选择命令会被拒绝。切换版本后先核对原站点及旧任务，再配置专仓令牌和启用交付。不要在已有站点重复执行初始化。

凭据以 0600 本机明文文件保存，使用独立账号和磁盘加密。Git 不读取系统及用户配置，也不提供交互式回退。固定的 HTTPS 凭据脚本只为目标仓库应答。令牌会在受控 Git 子进程的环境中短暂可见，固定的推送检查脚本在执行检查前立即清除它。不要使用打印环境或进程参数的调试工具。站点启用仍验证仓库写入权限、Pages 配置、远端头和无写入推演。

[桌面验收与故障交接](desktop-acceptance.md)规定跨会话停止和回收方式。遇到已有停止记录时不继续交付。尚未完成访客核验时按原任务查证。

### 单独核对构建程序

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

### 配对及启用

```sh
blogsite v2 pair invite
blogsite v2 enable --repository "$repository" --base-url "$base_url"
```

邀请在指定 Mac 上输入插件设置页。不要将邀请码或令牌发送到仓库、讨论、日志及同步目录。确认插件展示的真实仓库、分支和网址。正常编辑不启动 Publisher。关闭客户端后已受理任务可以继续，重启后主动查询原任务。需要暂停或撤销时使用下列维护入口。

```sh
blogsite v2 disable --repository "$repository" --base-url "$base_url"
blogsite v2 pair revoke --client-id "$client_id"
```

### 本机快照与异地备份

每次发布核验成功后都保留完整的本机恢复包。`blogsite v2 backup policy` 可分别核对备份策略和 GitHub 交付开关。仅暂停异地传输时使用 `blogsite v2 backup disable` 并指定仓库和站点地址。详见[本机快照与历史备份](backup-recovery.md)和 [ADR 0005](adr/0005-local-snapshots.md)。

## 作者批准与交付

日常使用插件的站点发布视图。只交选中的公开内容和逐件批准的附件。确认前复核原文版本、来源许可、未保存编辑、目录变化、依赖、完整撤稿和风险项。离线缓存可以预览，不能跳过线上基准核对。未列出内容可从链接和公开 Git 历史中取得。

经授权的维护者也可从独立交接目录执行 `blogsite v2 plan --intent content --package "$handoff"`。目录包含无凭据的请求清单和逐项声明的文件。用同一计划预览。计划有效期两小时，最终确认时间必须在计划生成后且距受理不超过五分钟。确认文件按[协议 release 字段](../contracts/publishing/protocol/v2/schema.json)提供原请求号、站点、实际目标、基准、计划、输入和产物摘要、确认时间与两组精确批准项，不含认证对象。新稿来源无法独立复核时回到插件。以下命令会改变已启用的站点。

```sh
blogsite v2 release --confirmation "$approval_file" --confirm "$artifact_digest" --input-digest "$input_digest"
```

## 中断与异常

- `blogsite v2 status --request-id "$request_id"` 仅查原任务。超时、首次响应丢失和请求查不到时都禁止换号重发。重复受理返回原任务。
- `blogsite v2 verify --request-id "$request_id"` 查证已准备的提交或已交付版本。若执行进程在首次推送前已停止，关闭已证实未执行的任务。已尝试推送时先核对完整远端头，再检查对应部署、访客内容和发现范围。
- 重复核验保留已经到达的最远阶段。即使本次在更早的部署检查中失败，仍可按原请求继续核验。中断状态占用独立的修订号，后续接管核验或显式对账产生更高的修订号。
- 远端仍为预期父提交且推送结果未知时，保留互斥。维护者根据原请求、候选 SHA、远端历史、相关部署和运行进程，明确确认没有在途写入并且原提交未生效后，才可以显式对账。下列操作不会推送。若候选已在远端，转为独立核验。其他头提交保持阻断。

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

- `pnpm test`、`pnpm check:publish`、`pnpm exec tsc --noEmit`、`pnpm test:quartz`、`pnpm build` 和 `pnpm build:astro`。本地测试使用受控的虚构内容、临时 Git 远端及回环站点。
- Mac 测试可设置 `BLOGSITE_TEST_INSTALL=1` 和指向可信 restic 可执行文件的 `BLOGSITE_TEST_RESTIC`。独立安装后的全链路测试可为 `tests/quartz/v2-operator.test.ts` 设置 `BLOGSITE_TEST_ENTRY` 指向隔离的安装入口。
- 在[插件 PR](https://github.com/Soce1lo/obsidian-knowledge-vault-v2-plugin/pull/85)对应检出中显式设置 `BLOGSITE_PUBLISHER_CHECKOUT` 指向已准备 Quartz 的 BlogSite 检出，执行 `npm test`。真实设备、远程站点及异地服务器单独记录。
