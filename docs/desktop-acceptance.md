# Chromium 验收与进程回收

网站核验和插件模拟截图共用[监督入口](../publisher/v2/desktop-guard.mjs)。每次失败都保留原始结果。**已结束的 Chromium 任务不限制后续会话或项目**，无需人工复核、补证或解锁。需要 Obsidian 的联调由插件端协调，优先复用已打开的目标库和官方 CLI。BlogSite 只使用公开输入和合成材料。

## 查看当前占用

`pnpm desktop:status` 只读当前系统账号的浏览器占用。标准输出保留单行 JSON，遇到占用时标准错误说明原因和处理方式。启动时监督器自行核对，无需另行申请解锁。

| 状态 | 含义 |
| --- | --- |
| `idle` | 浏览器空闲。可在当前任务范围内运行验收 |
| `active` | 另一轮浏览器仍在运行或回收，或旧版 Publisher 正在推送。待它结束再启动浏览器，其他开发可继续 |
| `blocked` | 无法核实旧版推送进程是否还在运行。先核对进程访问权限和[原请求](publisher-v2.md#中断与异常)，勿抢占或重发 |

目录、权限、身份或记录损坏导致当前占用不可判定时，命令返回非零。监督器不根据历史 PID、端口或应用名称清理进程。

[共享状态](../publisher/v2/desktop-state.mjs)位于系统账号主目录下的 `~/.local/state/kv2-desktop-acceptance/`，目录权限为 0700，文件为 0600。网站与插件仅在实际使用浏览器时独占 `active.json`。[正式推送](publisher-v2.md#发布等待与处理)使用独立的按目标写互斥。旧版工具可能把已结束的 Chromium 运行留在该位置。读取状态时只判断当前是否仍有受管实例。下次申请时，监督器在短时系统互斥下复查原持有者和当前进程身份，将旧指针原样移至 `<运行号>.inactive.json`，再独占申请。互斥文件 `transition.lock` 本身不表示占用。1.3.6 旧推送只有在确认执行进程已经退出后，才按同样方式让出浏览器位置。保留指针不改变发布结果，未决写入仍由原任务库保护。

## 失败和重试

- `withChromium(chromium, project, exercise, signal?)` 只接受 `blogsite` 和 `plugin-fixture`。回调接收浏览器、上下文登记函数和 `{ runId, attempt }`。每次使用新的运行号和隔离资料目录。
- 对可安全重放的验收，启动或连接异常、浏览器崩溃、断管、单次超时等故障由共享监督器最多自动重试一次。须先确认本轮已无受管实例、已启动的控制管道已释放、回调已结束。重试重新竞争独占权。第二次失败仍返回失败，不在调用方叠加重试。
- 页面断言失败、中断、外层取消、授权等待、沙盒失败、资源超限或仍有活动实例时不自动重试。保留原有系统和沙盒保护。不可重放的回调传第五个参数 `{ retry: false }`。文章写入、Git 推送、发布、回执与备份始终放在重试范围外。
- 每次启动限时 18 秒、连接 7 秒、页面核验 100 秒，每秒采样。子树 RSS 超过 2 GiB、进程超过 32 个、连续三次合计 CPU 超过 300% 时结束本次验收。线上总时限仍为 20 分钟，届时取消正在执行的验收并等待回收。
- 只通过继承的控制管道访问浏览器，不开放调试端口。先请求正常关闭，再按[本轮进程身份](../publisher/v2/desktop-processes.mjs)逐个复核。仅对仍存活且归属明确的成员发送 TERM，宽限后仍未退出且再次核对通过才发 KILL。新发现的后代有独立宽限期。身份暂不完整的后代仅用于判断当前占用。已退出、待收割、身份变化、来源不明的进程和用户日常浏览器都不接管。

每轮保留 `.start.json`、`.tree.json`、`.exit-tree.json` 和 `.result.json`，异常时按需写入 `.stop.json` 与 `.observation.json`。启动失败可能没有进程树。结果中的 `reason`、`treeExited`、`controlReleased`、`cleaned` 分别描述本次结果和回收情况。后续空闲或重试通过不会改写先前的失败。日志不包含原始 stderr、凭据、私人路径、页面正文或调试地址。

## 验证

以下检查使用临时状态和内存替身。第二行额外创建带自退出时限的纯 Node 子树。

```sh
node --test tests/desktop-guard.test.mjs tests/desktop-pipe.test.mjs tests/desktop-state.test.mjs tests/desktop-recovery.test.mjs tests/full-test.test.mjs
BLOGSITE_TEST_PROCESS_TREE=1 node --test tests/desktop-guard.test.mjs
```

[完整验收](codex-maintenance-guide.md#一键完整验收)中的真实浏览器用例只访问回环合成站点。普通测试默认关闭该用例，单独启用时设置 `BLOGSITE_TEST_BROWSER=1`。完整验收只核对本轮测试进程上报的运行号、退出树、控制管道和第三方事件。失败、缺失必要证据或跳过都不能计为通过。
