# 发布备份与恢复

备份以实际 `gh-pages` 提交为版本标识。线上核验完成后，Publisher 将完整公开内容、冻结静态产物、构建摘要、限定字段的回执和部署及线上核验证据存入恢复包。清单绑定每个文件的 SHA-256。异地状态在回执中独立记录。公开快照包含获准发布的未列出页面，恢复包和导出目录应由维护者私下保管。

## 查询策略与历史

新站点默认只在本机保存。已有站点升级后继续沿用原策略。用 `blogsite v2 backup policy` 核对当前目标的策略。`policy` 为 `local-only` 时不自动传输，为 `automatic` 时自动传输。`configured` 表示是否保有仓库绑定，`deliveryEnabled` 表示 GitHub 交付是否已启用。两项互相独立。

对已接管站点，`release_id` 是要查询的完整发布提交。下列命令仅读取站点和本机传输记录，打开任务库时可能写 SQLite 日志或升级表。

```sh
blogsite v2 backup policy
blogsite v2 backup status --release "$release_id"
```

历史 `saved` 说明该版本曾完成异地核验。`transfer` 记录最近一次传输，不能用来推断站点当前策略。仅本机模式下受理的批次核验成功时，`local` 为 `saved`，`ecs` 为 `notConfigured`，没有待补传任务。只保存在本机的版本随整机丢失可能无法完整重建，`gh-pages` 仅含静态文件。

## 从本机恢复包开始

正式站点的包位于安装根下的 `publisher-v2/releases/<完整发布提交>`。核对目标、完整发布提交和可信记录中的恢复包摘要。`restore inspect` 可以检查包内信息，不能单独证明来源可信。没有独立摘要时明确标注这一限制。不要仅凭静态网站反推完整内容或回执。

```sh
bundle="$HOME/Library/Application Support/BlogSite/publisher-v2/releases/$release_id"
blogsite v2 restore inspect --from "$bundle"
blogsite v2 restore verify --from "$bundle" --digest "$recovery_digest"
```

核对返回的站点、发布提交、内容和产物摘要。仅需检查当前包时无需导出。若需隔离副本，将 `new_dir` 设为尚不存在的目录，再运行以下步骤。

```sh
blogsite v2 restore prepare --from "$bundle" --digest "$recovery_digest" --out "$new_dir"
blogsite v2 restore verify --from "$new_dir" --digest "$recovery_digest"
```

恢复结果的 `pages` 统计已核验快照中的全部页面，包含未列出页面。`receipt.json` 中的 `pages` 仅记录本批变更，首次接管已有站点时可以为空。

保留独立的配置与凭据获取步骤。`recovery.json` 记录恢复包格式 1、包摘要和逐文件摘要。`content/` 保存完整公开快照，`artifact/manifest.json` 和 `artifact/public/` 保存冻结产物清单和字节。`receipt.json`、`build.json`、`evidence.json` 保存本次发布的有限证据。重新配对、启用交付和接管由维护者通过对应入口执行。

## 离线核对程序升级是否改变站点

将 `bundle` 指向上文已核对的本机包或隔离副本，并从可信记录取得对应发布提交和恢复包摘要。使用待验收版本的管理入口运行下面的命令。它不会打开站点任务库、申请交付权限或访问线上站点。

```sh
blogsite v2 restore rehearse --from "$bundle" --release "$release_id" --digest "$recovery_digest"
```

Publisher 验证整个恢复包后，从包内快照在临时目录制定纯站点计划，使用当前 Quartz 重新构建，核对完整候选快照和全部静态文件摘要，最后回收临时目录。成功返回 `rebuilt: true`、页面与目录数量、未列出页面数量和静态文件数量。`onlineVerified` 和 `externalEffects` 均为 `false`。重建结果不签发回执，也不代替接管所需的远端对账。

发布提交或恢复包摘要不匹配时先核对所选版本。静态文件有差异时，先用 `restore verify` 分辨原包完整性，再独立审阅构建程序和主题变化。不要用仓库中的历史公开副本覆盖已核验快照。

## 独立读取历史异地快照

站点已暂停自动传输时，不用重新启用或重新配置绑定。仅在获得指定快照的读取授权后使用独立只读身份。安装 Publisher 和 restic，准备权限为 `0600` 的应急配置、专用 SFTP 身份和独立核对的主机公钥。从异地保存的记录取得站点标识、运行模式、完整 snapshot ID 和恢复包摘要。应急导出直接读取指定快照，可以先于本机站点初始化、配对和本机凭据配置执行。即使本机没有站点配置，包内目标仓库、分支及站点地址也必须与指定的正式站或试验站匹配。使用至少 12 个字符的应急口令，通过标准输入传入本次命令。输出目录必须是新目录。导出完成后先核验，确需接管时再按[异机重建](publisher-v2.md#异机重建)另行审批。

```sh
read -rs backup_passphrase
printf '%s' "$backup_passphrase" | blogsite v2 restore rescue \
  --config "$rescue_config_file" --site "$site_id" --mode production \
  --snapshot "$snapshot_id" --digest "$recovery_digest" --out "$export_dir"
unset backup_passphrase
blogsite v2 restore verify --from "$export_dir" --digest "$recovery_digest"
```

## 停用或恢复异地自动传输

确认目标和本机恢复包后，按授权停用异地传输。切换不会更改设备、凭据、站点版本、已完成回执、历史快照或 GitHub 交付授权。请勿用 `blogsite v2 disable` 代替下列命令，该命令会停用站点交付。

```sh
repository=Soce1lo/BlogSite
base_url=https://soce1lo.github.io/BlogSite/
blogsite v2 backup disable --repository "$repository" --base-url "$base_url"
blogsite v2 backup policy
```

确认策略为 `local-only`，交付开关与切换前一致。切换只影响以后受理的发布。

遇到 `TARGET_BUSY`、`MAINTENANCE_BUSY` 或 `BACKUP_BUSY` 时先查原任务和传输记录。中断的异地传输须在原策略下核对，必要时经授权对原版本补传。不要删除任务、锁或历史记录。切换只作用于本站，重复指定当前策略不会产生新任务。

停用已绑定仓库后，`configure` 和依赖远端的 `retry`、`list`、`verify`、`check`、`retention`、`export` 均被拒绝。仍可用独立的只读身份按[历史快照导出说明](#独立读取历史异地快照)执行 `restore rescue`。只有明确决定恢复自动备份时才执行 `blogsite v2 backup enable --repository "$repository" --base-url "$base_url"`。该操作仅恢复原绑定，不探测远端，也不追补旧版。重新核对 `backup policy`，需要验证仓库时另行使用 `backup check`。补传停用期间的个别版本需要维护者另行指定版本和新请求号。

## 可选的独立仓库

首次 `backup configure` 会启用自动传输，需先确认本站没有在途任务。已停用的绑定只能通过 `backup enable` 恢复。请求号遵循[协议标识符](../contracts/publishing/protocol/v1/schema.json)约定，首字符为英文字母或数字，后续仅允许英文字母、数字、下划线和短横线，合计最多 80 个字符。无效请求号不会改变回执。

1. 在备份主机为正式站配置专属 SFTP 账户、独立目录和 SFTP 子系统访问。正式仓库路径以 `/production` 结尾，GitHub Pages 试验站使用独立的 `/trial` 仓库。分别保管访问权限和密码。
2. 从主机管理端通过独立渠道取得并记录 Ed25519 主机公钥。为 Publisher 准备专属 SSH 身份文件，文件权限设为 `0600`。Publisher 根据固定公钥严格校验主机，SSH 身份和主机公钥在维护配置中指定。
3. 使用维护会话创建 restic 仓库。初始化时在 restic 的交互提示中输入日常口令。使用 `restic key add` 建立独立的应急口令，并在隔离维护会话中核验应急口令能打开仓库。通过应急渠道保管口令、专用 SFTP 恢复访问方式、固定主机公钥及预期仓库标识。
4. 在 Mac 上以权限 `0600` 保存每个站点的维护 JSON。示例为虚构主机，`hostKey` 填写完整的 `ssh-ed25519` 公钥。

```json
{
  "location": {
    "kind": "sftp",
    "profile": "production",
    "host": "archive.example.test",
    "port": 22,
    "username": "blogsite_backup",
    "hostKey": "ssh-ed25519 <独立核对的公钥>",
    "identityFile": "/path/to/dedicated-identity",
    "repositoryPath": "/blogsite/production"
  }
}
```

已完成站点初始化后，从终端运行下列维护命令。用安全输入界面提供口令，将其经标准输入交给凭据入口。口令按站点和运行模式保存在指定账号的 0600 私有文件中，文件以明文存放。SSH 仅使用显式身份文件、固定的主机公钥和独立配置，关闭系统凭据和代理回退，命令行参数只接收配置文件位置。

```sh
blogsite v2 backup configure --config "$backup_config_file"
read -rs backup_passphrase
printf '%s' "$backup_passphrase" | blogsite v2 credential backup
unset backup_passphrase
blogsite v2 backup check
```

本机演练可配置临时目录中的独立 restic 仓库。先以合成口令初始化仓库，再将维护 JSON 的 `location` 设为 `{"kind":"local","path":"/path/to/temp/blogsite-rehearsal/repo"}`。演练、试验站和正式站分别使用各自的站点配置、归档范围和状态记录。

## 已启用异地传输的仓库维护

以下命令依赖已启用的仓库。`retention` 只列出建议，不执行删除。

```sh
blogsite v2 backup list
blogsite v2 backup verify --snapshot "$snapshot_id" --digest "$recovery_digest"
blogsite v2 backup check
blogsite v2 backup retention --important "$milestone_release_ids"
```

维护者只有在获得指定版本的补传授权后才能运行写入命令 `blogsite v2 backup retry --release "$release_id" --request-id "$backup_request_id"`。`release_id` 是完整 Git 提交 SHA。补传只使用该版本已保存的恢复包。重复补传请求使用原请求号，已存在的匹配快照会重新读回核对。Publisher 从指定的完整 restic snapshot ID 禁用缓存恢复到临时目录，逐文件验证后才登记已备份。补传和只读核查均独立于建站、推送与上线。

已登记成功的版本再次补传时，如果仓库暂时不可读，命令会报告本次错误。原发布回执保留此前的核验事实。用 `backup status` 的 `transfer` 查看最近一次传输结果，再用 `backup verify` 复查指定快照。保留预演只承认仍能与仓库中的快照对应的成功记录。

`backup check` 读取仓库全部数据，预计耗时结合仓库大小和远端链路判断。保留预演以 Asia/Shanghai 时区划分已核验发布的月和年。它保留最近 30 版、最近 12 个有发布的月份各一版、每年一版、初始接管版本、当前版本、维护者标记的重要版本、未完成异地备份的版本和仅保存在本机的版本。本机版本单独标为 `local-only`。多个重要版本用逗号分隔。预演输出保留理由和候选版本。已经配置的仓库需要沿独立迁移流程变更。

### 使用已启用的绑定导出历史快照

仅在已启用的仓库使用 `backup export`。停用期间请走[独立只读导出](#独立读取历史异地快照)。

1. 从独立保存的发布记录取得发布 SHA 和恢复包摘要。使用完整的 restic snapshot ID 导出到一个新目录。
2. 检查归档摘要、发布版本和站点，随后预备到另一全新目录，再执行独立验证。
3. 按指定 Mac 的接管流程核验远端头、部署及访客入口。显式执行接管前，恢复工作只生成隔离的文件副本和核验结果。

```sh
blogsite v2 backup export --snapshot "$snapshot_id" --digest "$recovery_digest" --out "$export_dir"
blogsite v2 restore inspect --from "$export_dir"
blogsite v2 restore prepare --from "$export_dir" --digest "$recovery_digest" --out "$new_dir"
blogsite v2 restore verify --from "$new_dir" --digest "$recovery_digest"
```
