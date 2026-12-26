# macOS Publisher 本地安装

在指定 Mac 的当前账号下安装。管理入口是 `~/Library/Application Support/BlogSite/bin/blogsite`，插件只调用同目录的 `blogsite-rpc rpc`。不兼容的程序在启动前拒绝。程序按次运行，无需 pnpm、npm、开发仓库或 LaunchAgent。

## 准备离线包

维护者在与目标同架构的 macOS 上使用 Node 22.23.1 和 Xcode Command Line Tools。从安装好项目锁定依赖、且 Quartz 5.5.0 缓存已通过现有摘要检查的开发环境运行以下命令。输出目录必须为新目录。

```sh
node publisher/install.mjs pack 0.1.0 /path/to/blogsite-bundle
```

命令返回安装清单的 SHA-256，可随包交给安装者核对。离线包包含编译后的 Publisher、固定 Node、按上游锁文件准备的 Quartz 运行环境、Playwright Core 和必要网站资源。系统 Chrome 由运行环境提供。离线包只从明确的运行输入构成，设备、运行数据与用户配置保存在版本目录之外的独立数据树中。随包保存可信来源提供的清单摘要。

安装清单和应用文件同时记录 Publisher 版本与构建来源。打包输入待提交时，构建来源标为 `null`，适用于本地合成演练。可核对的正式来源须由仓库中已提交的打包输入生成。

## 安装、核对与切换

在持有可信离线包的 Mac 上运行以下命令。首次执行 `add` 将版本放入本地目录，随后由 `activate` 选择启动版本。

```sh
/usr/bin/shasum -a 256 /path/to/blogsite-bundle/.installation.json
/path/to/blogsite-bundle/install add
/path/to/blogsite-bundle/install activate 0.1.0
"$HOME/Library/Application Support/BlogSite/bin/blogsite" install verify
```

新版本可以用对应离线包的 `install add` 准备，也可通过已安装入口添加。激活前核对版本文件、共享运行环境和固定入口。旧版本保留在 `versions/`，按摘要相同的运行环境在 `runtimes/` 中只保存一份。回退时显式激活要使用的旧版本。版本操作控制程序入口，发布数据和任务状态继续使用原数据目录。

```sh
entry="$HOME/Library/Application Support/BlogSite/bin/blogsite"
"$entry" install add /path/to/new-blogsite-bundle
"$entry" install verify 0.2.0
"$entry" install activate 0.2.0
"$entry" install activate 0.1.0
```

隔离验收可给离线包安装命令指定 `--root <临时目录>`，再从该目录的 `bin/blogsite` 启动。仓库里的端到端验收使用合成站点和临时账号目录。

```sh
BLOGSITE_TEST_INSTALL=1 node --import tsx --test tests/publisher-device*.test.ts
```

## 旧版升级、配对与回退

1. 停止新提交，核实没有在运行的旧任务。保留站点任务库和基准。不要运行旧凭据助手、读取系统钥匙串或复制旧设备凭据。新旧程序不能同时管理同一任务库。
2. 通过新包自带的 `install add` 与 `install activate <版本>` 切换，核对 `install verify`。只有已知版本、字节和所有权都匹配的旧管理入口允许原子替换。两个入口都会先检查运行时和清单，故在安装新版后、激活前仍指向旧程序时均拒绝启动，需由新包自带的安装器继续激活。新版只激活格式 2 且具有专用 RPC 入口的程序，旧版本目录与旧凭据原样保留。安装清单格式与网站内容快照格式相互独立。
3. 新版把旧版正式站和试验站视为暂停写入。先使用 [维护入口](publisher-v2.md) 核对站点基准和未决记录。用新邀请码重新配对，不导入旧邀请。已核验的请求依旧按原编号查询。没有新授权时不得再次推送旧批次。
4. 暂停真实宿主期间只做独立夹具验证。解除暂停后再更新实际插件、重新绑定。若界面提示缺少新版入口，先核对安装版本，不要回退到旧客户端。
5. 需要回退时暂停交付，选择另一份已核验的格式 2 程序，重新核对构建身份和待查请求。没有兼容版本时保持停用。不要退回会调用旧凭据服务的程序。

格式 2 安装根的固定启动器绑定预检代码和 Node 二进制摘要。同一安装根内的普通版本切换要求二者兼容。若新包调整了预检代码或 Node 二进制，从旧入口添加、核对或激活新候选都会失败，安装器会保留原有入口和选择。不要改写脚本、替换摘要或执行旧版程序来跳过检查。先在空白隔离根用新版离线包核对安装与激活。正式迁移时须先停用交付，确认无活动任务并独立保管任务库。由维护者核对新旧启动器与可信离线包后，按单独授权的程序目录迁移流程切换，保留原任务库及未结记录。缺少任一依据时停止。

维护者签发的配对码十分钟内有效且只能认领一次。客户端的设备令牌仅存于安装根下的 `plugin/pairing-local-v1.json`。服务端使用 `publisher-v2/devices-local-v1/` 保存邀请与绑定，使用 `publisher-v2/credentials-v1/` 保存令牌校验值和按目标隔离的部署及备份凭据。试验站有独立根目录。设备校验值不能代替设备令牌。撤销按设备 ID 生效。

目录权限 0700、文件权限 0600。凭据以本机私有明文文件保存，不具备同账号进程之间的隔离能力。该目录不进入 Vault、版本库、站点静态文件、同步或恢复包。旧配对文件不会自动删除或用于回退。详见 [ADR 0004](adr/0004-private-credentials-and-desktop-checks.md)。

安装包把已经编译的站点交互脚本直接复制到冻结产物。通过纯站点预演核对脚本与发布版本的字节，避免重复压缩让没有网站变化的安装升级产生新的内容发布。
