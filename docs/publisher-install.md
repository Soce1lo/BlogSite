# macOS Publisher 本地安装

在指定 Mac 的当前账号下安装。管理入口是 `~/Library/Application Support/BlogSite/bin/blogsite`，插件只调用同目录的 `blogsite-rpc rpc`。不兼容的程序在启动前拒绝。程序按次运行，无需 pnpm、npm、开发仓库或 LaunchAgent。

## 准备离线包

维护者在与目标同架构的 macOS 上使用 Node 22.23.1 和 Xcode Command Line Tools。从安装好项目锁定依赖、且 Quartz 5.5.0 缓存已通过现有摘要检查的开发环境运行以下命令。将 `version` 设为本次包的版本号，`bundle` 设为尚不存在的输出目录绝对路径。

```sh
node publisher/install.mjs pack "$version" "$bundle"
```

命令返回安装清单的 SHA-256，可随包交给安装者核对。离线包包含编译后的 Publisher、固定 Node、按上游锁文件准备的 Quartz 运行环境、Playwright Core 和必要网站资源。系统 Chrome 由运行环境提供。离线包只从明确的运行输入构成，设备、运行数据与用户配置保存在版本目录之外的独立数据树中。随包保存可信来源提供的清单摘要。

安装清单和应用文件同时记录 Publisher 版本与构建来源。打包输入待提交时，构建来源标为 `null`，适用于本地合成演练。可核对的正式来源须由仓库中已提交的打包输入生成。

## 先隔离验收

独立核对离线包的清单摘要、来源和架构。`version` 与清单一致，`bundle` 指向已核验的包。`--root` 仅选择安装位置，不会改变站点任务库的位置。临时安装中的普通 `v2` 命令仍可能打开正式库，`describe` 还可能创建任务库。不得用临时程序直接查询、初始化或交付正式站点。

以下命令在 BlogSite 检出中执行。隔离联调使用[受控测试](../tests/quartz/v2-operator.test.ts)，测试为每次调用显式指定合成任务库，使用虚构站点和临时 Git 远端。

```sh
scratch="$(mktemp -d)" || exit 1
"$bundle/install" add --root "$scratch"
"$bundle/install" activate "$version" --root "$scratch"
"$scratch/bin/blogsite" install verify
BLOGSITE_TEST_ENTRY="$scratch/bin/blogsite" node --import tsx --test tests/quartz/v2-operator.test.ts
```

独立的 `v2 restore verify` 和 `v2 restore rehearse` 只处理显式指定的恢复包，不打开站点任务库。演练使用合成包。核对实际包需要单独覆盖该目标的授权。

## 首次正式安装

确认当前账号、目标与安装授权，逐项核对后执行。首次使用时由独立安装器添加版本并激活。

```sh
/usr/bin/shasum -a 256 "$bundle/.installation.json"
"$bundle/install" add
"$bundle/install" activate "$version"
"$HOME/Library/Application Support/BlogSite/bin/blogsite" install verify
```

仅新站点执行[首次接管](publisher-v2.md#首次接管)。一台指定 Mac 维护一份正式任务库。固定 RPC 入口只使用这份任务库。需要验证安装包时，按[隔离验收](#先隔离验收)使用本机合成样例。

## 格式 2 的兼容升级

1. 核对上一版本、已核验基准、交付开关、异地备份策略、设备和历史回执。暂停新提交，确认没有在运行的旧任务，保留回退版本与任务库。避免两个版本同时管理同一任务库。
2. 先在隔离安装根验证新包。安装用例可运行 `BLOGSITE_TEST_INSTALL=1 node --import tsx --test tests/publisher-device*.test.ts`。用[离线重建](backup-recovery.md#离线核对程序升级是否改变站点)检查已有恢复包。
3. 核对授权和目标后，使用当前可信入口添加、核验并激活兼容包。相同运行时按摘要共享，已有版本保留在 `versions/`。

```sh
entry="$HOME/Library/Application Support/BlogSite/bin/blogsite"
"$entry" install add "$bundle"
"$entry" install verify "$version"
"$entry" install activate "$version"
"$entry" install verify
```

4. 按[纯站点计划](publisher-v2.md#单独核对构建程序)复核内容与产物。两项均不变时可单独认可新构建身份。核对原站点、策略、配对和回执，不重新初始化或轮换凭据。程序激活不发布文章。
5. Publisher 升级不要求修改笔记或重启 Obsidian。跨端验收先用合成数据，需要宿主时由插件端核对目标和未保存草稿，复用已打开的库和官方 CLI。磁盘包更新与运行中宿主已加载的版本分别记录。

## 从旧凭据架构迁入

仅用于仍留有旧凭据架构的安装。确认无在途任务，保留站点任务库、基准及回退材料。禁止调用旧管理程序、读取系统钥匙串或复制旧设备凭据。用可信新包自己的 `install add` 与 `install activate` 迁移。旧入口仅在字节、所有权和权限符合已知版本时允许原子替换。添加后、激活前若入口仍指向不兼容版本，由新包安装器继续激活，不能绕过预检。

旧凭据架构的交付授权不会自动继承。核对站点及未决记录后，按授权重新配置专仓身份、使用新邀请码配对并启用交付。不得将旧邀请或原发布确认用于新交付。安装清单格式与内容快照格式独立。

## 程序回退

需要回退时先按授权暂停交付、核对未决请求。`previous_version` 必须指向已经核验且兼容的格式 2 程序。回退不还原站点数据，不重发历史任务。不兼容时保持暂停。

```sh
entry="$HOME/Library/Application Support/BlogSite/bin/blogsite"
"$entry" install verify "$previous_version"
"$entry" install activate "$previous_version"
"$entry" install verify
```

重新核对构建身份、交付授权和备份绑定。若回退版本不支持独立备份策略，不要通过重新配置覆盖暂停的绑定。交付重新启用需有对应授权。

## 入口与凭据边界

格式 2 安装根的固定启动器绑定预检代码和 Node 二进制摘要。同一安装根内的普通版本切换要求二者兼容。若新包调整了预检代码或 Node 二进制，从旧入口添加、核对或激活新候选都会失败，安装器会保留原有入口和选择。不要改写脚本、替换摘要或执行旧版程序来跳过检查。先在空白隔离根用新版离线包核对安装与激活。正式迁移时须先停用交付，确认无活动任务并独立保管任务库。由维护者核对新旧启动器与可信离线包后，按单独授权的程序目录迁移流程切换，保留原任务库及未结记录。缺少任一依据时停止。

维护者签发的配对码十分钟内有效且只能认领一次。客户端的设备令牌仅存于安装根下的 `plugin/pairing-local-v1.json`。服务端使用 `publisher-v2/devices-local-v1/` 保存邀请与绑定，使用 `publisher-v2/credentials-v1/` 保存令牌校验值和按目标隔离的部署及备份凭据。找不到匹配的设备或邀请时停止，不尝试其他目录。设备校验值不能代替设备令牌。撤销按设备 ID 生效。

凭据目录权限 0700、凭据文件权限 0600。凭据以本机私有明文文件保存，不具备同账号进程之间的隔离能力。该目录不进入 Vault、版本库、站点静态文件、同步或恢复包。旧配对文件不会自动删除或用于回退。详见 [ADR 0004](adr/0004-private-credentials-and-desktop-checks.md)。

安装包把已经编译的站点交互脚本直接复制到冻结产物。通过纯站点预演核对脚本与发布版本的字节，避免重复压缩让没有网站变化的安装升级产生新的内容发布。
