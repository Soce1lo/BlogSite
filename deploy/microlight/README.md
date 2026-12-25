# 微光集 ECS 备用部署

BlogSite 日常使用标准 Quartz 5 和 GitHub Pages。此处仅记录此前的微光集定制版本。需要自托管 Quartz 前端、Go API、MySQL、Artalk 和 Nginx 时，可按本文恢复已在阿里云 ECS 运行的版本。

## 已部署版本

在 ECS 站点打开 `/notes/i2c-protocol-basics/`，在现有 GitHub Pages 打开同一篇 I2C 笔记。依次展开文章目录，点“物理层”，再从相关笔记打开 SPI，使用浏览器后退。手机上也可用这一条路线比较目录占用、动画和阅读位置。ECS 公网 IP 测试需要实例安全组允许对应来源的 HTTP 或 HTTPS。通过本机 SSH 转发成功只能验证服务和页面。

ECS 的公开导航通过 `site/customize.mjs` 生成。首页提供文章、笔记、项目和独立代码仓库入口；文件分享、视频和 AI 对话的启动入口在阅读界面隐藏。文章目录、站内搜索、反链和关系图继续使用公开内容索引。

内容批次摘要为 `eee0874344836840f7e05eec053c912e4cdf1c321986c78041e7c98b9d0b9893`，涵盖 27 篇可被索引的稿件、3 篇仅链接可见稿件、7 个导航页、3 份附件和可见性策略。在 BlogSite 提交 `19ca5d8` 的检出目录按该版本的恢复手册导出，可重现该批次及其摘要。当前版本从共享文案独立生成 Quartz 关于页，因此新导出包的摘要会变化。五项常驻服务已在 2 核 2 GB 实例上同时运行，并完成过从管理后台触发的整站重建。

2026-12-11 核对的 Quartz 发布批次为 `build-1a8a318f-0b8f-4470-8181-a052e32f6907`。部署后验证了全部 37 个页面的源稿摘要、带尾斜杠与不带尾斜杠的地址，以及旧 `/BlogSite/` 地址。公网桌面、手机首页均已移除「星历」及出勤请求，访客统计占满原来的一行。「罗盘」仍在首页，七日活动源当时不可用。HTTPS 验收使用从受信 SSH 连接取得的测试证书，恢复时应为目标地址准备有效证书。

从固定提交重放本站定制后，核对范围内的 1,507 份源码、配置和工具文件与 ECS 逐文件一致。Compose 以标签引用镜像；需要取回此次运行的 Nginx 和 MySQL 镜像时，可使用实例记录的完整摘要。

| 服务 | 当次运行的镜像 |
| --- | --- |
| Nginx 1.28 Alpine | `public.ecr.aws/docker/library/nginx@sha256:a8b39bd9cf0f83869a2162827a0caf6137ddf759d50a171451b335cecc87d236` |
| MySQL 8.4 | `public.ecr.aws/docker/library/mysql@sha256:8c233bad33d520a7aae1c1e619c3a9775f4a1ba2d463d692fada04ec7f40be00` |

## 上游来源

| 项目 | 本次部署使用的版本与获取方式 |
| --- | --- |
| [GoblinCwl/mirco-light](https://github.com/GoblinCwl/mirco-light/tree/409b47a113fa5acbc4c3259c2992aa5cced0a15d) | 本仓库的 `vendor/mirco-light` Git 子模块固定在 `409b47a113fa5acbc4c3259c2992aa5cced0a15d`。其中包含修改过的 Quartz、Go API、Artalk 构建文件及各自的许可证。 |
| [ArtalkJS/Artalk](https://github.com/ArtalkJS/Artalk/tree/1bf21404bd618d61bc336d0618f82de4872d6d74) | v2.10.0，源码提交 `1bf2140`。子模块内的 [Artalk Dockerfile](../../vendor/mirco-light/artalk/Dockerfile) 固定源码和 UI 压缩包的 SHA-256，并应用邮件模板补丁。 |
| [jitOffice/jit-viewer-sdk](https://github.com/jitOffice/jit-viewer-sdk/tree/3babb4795cd784c79f1674efcbeeebd9fcea879c) | 文件预览使用 npm 包 `jit-viewer@1.5.0`。[安装脚本](viewer/install-sdk.sh) 校验 SHA-512 并安装包内的 JS、CSS 和许可证。 |

## 输入与布局

首次恢复时，从干净的 BlogSite 克隆根目录运行以下命令。子模块保存上游版本，部署目录中独立的 `upstream/` 检出供本站定制脚本写入。首次获取子模块、依赖和容器镜像需要网络。

```sh
git submodule update --init -- vendor/mirco-light
git clone --no-local vendor/mirco-light deploy/microlight/upstream
git -C deploy/microlight/upstream checkout --detach "$(git rev-parse HEAD:vendor/mirco-light)"
pnpm install --frozen-lockfile
pnpm check:publish
export_root="$(mktemp -d)"
pnpm exec tsx scripts/export-microlight.ts --output "$export_root/export" --with-navigation
cd deploy/microlight
mkdir -p runtime/chronicle
cp -R "$export_root/export/content" content
cp "$export_root/export/content-policy.json" runtime/chronicle/content-policy.json
```

保留仓库外的原始导出包，供后续登记批次使用。构建读取已审核的站点副本。文章、笔记和项目的原始 slug 保持稳定。关于和探索导航另行生成。未列出文章保留直接阅读入口，目录、搜索、站点地图和 RSS 只使用公开条目。

导出与登记都按 [media-extensions.json](media-extensions.json) 校验本地附件类型。更新 ECS 部署工具时，请将此文件与同版本的 `content-release.py` 一起放在部署目录中。

## 站点与启动

1. 在部署目录执行 `install -m 600 .env.example .env`（首次新建时），填写目标站点的 `SITE_ORIGIN` 和三个独立随机密钥。恢复已有实例时使用原有私密配置。远程挂载或拷贝的初始化 SQL、Artalk 模板须允许相应容器用户读取。
2. 新站通常用同一个公开地址定制源码和启动服务。在部署目录运行下例；如需重现本次阿里云 IP 试读版，则使用下方说明中的 HTTP 构建地址。也可以在可信构建机完成定制，再将部署文件、定制后的源码、导出内容及策略传到 ECS 的部署目录。

   ```sh
   site_origin=$(env -u SITE_ORIGIN node --env-file=.env -p 'process.env.SITE_ORIGIN')
   node site/customize.mjs upstream "$site_origin"
   ```

   **2026-12-11 实例使用了两个协议。** Compose 的 `SITE_ORIGIN` 是 HTTPS，Quartz 源码和 Artalk 邮件模板则使用同一主机的 HTTP 地址生成。要复现该版本，保留 HTTPS 的 `.env`，把上例最后一行换为 `node site/customize.mjs upstream "http://${site_origin#https://}"`。这会影响生成页面和邮件中的绝对链接。
3. 启用 TLS 时，将证书和私钥放入 `runtime/tls/fullchain.pem` 和 `runtime/tls/privkey.pem`。公网 IP 测试可以先验证匿名 HTTP 阅读。管理、评论写入和媒体凭据使用 HTTPS，首次测试证书应通过受信管理连接核对指纹。
4. 在 Linux 主机上以同一个 Compose 项目依次构建和启动。下例使用该 2 核 2 GB 实例的 HTTPS 配置，顺序构建 Quartz 监听器、Go 服务和评论服务。仅用 HTTP 试读时，将 `SITE_ORIGIN` 设为实际 HTTP 地址，并在下方 `compose()` 中去掉 `-f compose.tls.yaml`。

```sh
compose() { docker compose -f compose.yaml -f compose.tls.yaml -f compose.ecs.yaml -f compose.observer.yaml "$@"; }
mkdir -p integrations/diaries
sh viewer/install-sdk.sh
compose --profile live config -q
compose run --rm --build quartz
compose build quartz-watch
compose build server
compose build artalk
compose --profile live up -d --no-build
compose --profile live ps
python3 verify.py
```

`quartz-watch` 提供原版文件监听与后台重建。首建和常驻监听共用发布锁。对于内存较小的主机，顺序构建镜像能减少同时编译的内存压力。

在 ECS 上启用宿主采集前，按[观察器说明](runtime-config/observer.md)安装 systemd 服务和 timer。它只汇总该 Compose 项目的五项运行状态。认证使用 HTTPS 的 `SITE_ORIGIN`，首次管理员密码通过容器本地 `quartz-admin set-password` 设置，首次登录时由站主绑定验证器。Artalk 管理账户单独创建。

## 更新与恢复

首次部署后，用独立存放的原始导出包执行 `python3 content-release.py register --staging "$STAGING"`。登记会先比较现有内容及可见性策略。之后可运行 `python3 content-release.py verify` 核对已登记的文件摘要。

更新时将新的独立导出传到部署目录以外的 `$STAGING`。先停 `quartz-watch`，再运行 `python3 content-release.py install --staging "$STAGING"`。安装器拒绝覆盖本机未登记的改动，并在 `.content-releases/` 内保留前一批内容。交换输入目录后，用 `compose --profile live up -d --no-build --force-recreate server quartz-watch` 重新绑定两个容器的输入目录。安装未完成时应先检查结果，再决定是否继续使用原版。

Quartz 以 `public/current` 原子切换页面，并将快照交给 Go 更新索引。等新版本生成后运行 `python3 verify.py`。它比对每个网络详情页中由构建器计算的原始 Markdown 摘要、附件字节、公开索引、站点地图和 RSS。另验容器健康、移动端阅读、后台重建和外部访问，确保网页与索引属于同一次发布。

回退一批内容时，恢复同一批次的导出和策略并重新生成页面与服务端索引。迁移已有实例还需从私有备份恢复 MySQL 和 Artalk 两个持久化卷、`.env`、`runtime/server/` 中的认证与集成数据、TLS 证书和私钥，以及 `.content-releases/` 的批次登记。已启用的自有集成另行恢复对应的输入。使用空卷首次启动会创建新的站点状态。恢复后运行 `python3 verify.py`，如 HTTP 绑定地址或端口有变，使用 `--origin` 指定可达的站点地址。

星枢的标签编辑操作写入 ECS 上的导出副本。给容器 UID/GID 1000 对导出稿和所在目录的相应写权限，勿将它指向 Obsidian Vault。下一次导出前应先核对这些站内修改，再决定是否带回源稿。

## 自有集成

文件分享、仓库、视频和星芽分别使用 OpenList、Gitea、Bilibili/Jellyfin 和 AstrBot。只有接入自有来源后这些模块才有对应数据或对话能力。评论、文章搜索、RSS、访问计数和后台本身使用该部署的服务。可选监控和活动数据由各自来源提供。保存站点的管理员密码和验证器后，按实际需求在星枢中配置集成。

文件预览在浏览器内使用 JitViewer 1.5.0。安装脚本验证 npm 发布包的 SHA-512，再将脚本、样式和原许可证放入部署目录。预览支持本站公开文件；外部文件需要来自站主配置的 OpenList 下载或预览路径，且该来源允许浏览器跨域读取。

上游首页的「星历」展示个人日记中的出勤记录。本站首页省去这个面板和对应的接口请求，同一行只展示访客统计。服务端出勤接口仍使用独立的 `integrations/diaries` 目录，可留空。

IP 试读默认暂停访客记录。站点可读取现有统计，浏览器发送访问事件时返回 202。启用上游记录器会在本机 MySQL 保存访客 IP、浏览器类别和访问时间。站主决定启用后，可在 `runtime-config/nginx/default.conf` 的 `$visitor_ip` 映射中添加 `https $remote_addr;`，检查并重载 Nginx。只有配置的 HTTPS 站点来源能写入记录。
