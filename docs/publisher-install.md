# macOS Publisher 本地安装

在指定 Mac 的当前账号下安装。客户端和维护 CLI 使用同一个固定入口 `~/Library/Application Support/BlogSite/bin/blogsite`，RPC 每次通过该入口的 `rpc` 子命令启动短进程。工具按明确操作安装和激活，运行期间无需 pnpm、npm、开发仓库或 LaunchAgent。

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

## 设备配对与凭据

维护者为一个指定站点生成随机配对码。配对码十分钟有效，客户端成功认领后留存设备 ID 和令牌。Publisher 只在本机设备目录保留站点和目标的绑定，并在钥匙串保存令牌校验值。客户端将令牌随请求写入标准输入。撤销按设备 ID 生效。

正式设备目录位于安装根的 `publisher-v2/devices-v2/`。设备目录、配对码、令牌和钥匙串条目必须排除在同步、导出快照、异地备份和恢复之外。钥匙串助手的路径固定为安装根下的 `bin/blogsite-keychain`，以便应用版本切换时沿用已授权的调用身份。候选版本的助手字节必须与当前助手一致，助手本身的升级需要单独处理本机凭证授权。

安装包会启动编译后的助手进行一次只处理合成输入的自检，不读写钥匙串。若旧助手被系统加载器拒绝启动，先核对已安装清单和故障原因，保留旧助手的独立副本，再由维护者显式切换。不得在常规版本激活时静默替换已经授权的助手。

安装包把已经编译的站点交互脚本直接复制到冻结产物。通过纯站点预演核对脚本与发布版本的字节，避免重复压缩让没有网站变化的安装升级产生新的内容发布。
