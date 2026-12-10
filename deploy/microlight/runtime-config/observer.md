# 宿主容器观察

观察器每 10 秒采集本站 Compose 项目下的 Quartz 监听器、Go、MySQL、Nginx 与 Artalk。部署时使用 `live` profile 和 `compose.observer.yaml`。后者启用 Go 的生命周期日志导入，并为 Nginx 与 Artalk 增加 HTTP 就绪探测。一次性 Quartz 构建结束后没有常驻状态，其缺席不会触发告警。

观察器依赖 Linux 上的 systemd、Python 3.6+ 和本地 Docker CLI。服务进程只通过本地 Unix socket 查询 Docker，检查 Compose 项目和服务标签，并用格式化输出提取容器 ID、启动时间、运行状态和健康检查状态。落盘前降权至 UID/GID 1000。Go 从只读挂载导入结果，星枢的生命周期日志由观察结果驱动。星枢服务列表的 HTTP 与 Beszel 探测，以及 ActivityWatch 个人活动统计，各有自己的数据源。

从已部署目录安装下面三个文件。安装路径及覆盖文件由 root 管理。

```sh
sudo install -d -m 0755 /usr/local/libexec
sudo install -m 0644 runtime-config/observer.py /usr/local/libexec/soce1lo-microlight-observer.py
sudo install -m 0644 runtime-config/soce1lo-microlight-observer.service /etc/systemd/system/
sudo install -m 0644 runtime-config/soce1lo-microlight-observer.timer /etc/systemd/system/
```

默认 Compose 项目为 `soce1lo-microlight`。systemd 将宿主的 `/opt/soce1lo-microlight/runtime/chronicle` 绑定到服务私有的 `/run/soce1lo-microlight-observer/journal`，观察器降权后从该路径落盘。journal 应为 `1000:1000 0700`，部署父目录可保留 `root:root 0750`。升级时，若旧的 `/etc/soce1lo-microlight-observer.conf` 定义过 `MICROLIGHT_JOURNAL`，请移除该行。该文件可继续覆写 `MICROLIGHT_PROJECT`。

部署在其他路径时，用 `sudo systemctl edit soce1lo-microlight-observer.service` 替换绑定的源路径。

```ini
[Service]
BindPaths=
BindPaths=/实际部署路径/runtime/chronicle:/run/soce1lo-microlight-observer/journal:norbind
```

将 `-f compose.observer.yaml` 附加到本站已有的 Compose 文件组合并启用 `--profile live`。保留部署已使用的 ECS 和 TLS 覆盖文件。一次验收通过后再启用定时器。

```sh
sudo systemctl daemon-reload
sudo systemctl start soce1lo-microlight-observer.service
sudo stat -c '%u:%g %a' runtime/chronicle/observer-state.json
sudo python3 -c 'import json; from pathlib import Path; x=json.loads(Path("runtime/chronicle/observer-state.json").read_text()); print({k:v["status"] for k,v in x["states"].items()}); print(x["taskRuns"][-1]["status"])'
sudo systemctl enable --now soce1lo-microlight-observer.timer
```

验收预期为文件权限 `1000:1000 600`，五项状态和本次采集 `success`。首轮建立基线，后续同一容器启动状态只记一次重启或重建，需要两个连续异常样本才记告警。Quartz 在本轮启动后的成功构建前显示 `starting`，没有启动常驻服务时显示 `missing`。任意探测异常可用 `journalctl -u soce1lo-microlight-observer.service` 核对。MySQL 中既有历史继续保留。

本机采样周期由 systemd timer 管理。需要立即采样时，可再次执行 `sudo systemctl start soce1lo-microlight-observer.service`。
