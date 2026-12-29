# Soce1lo 个人实验室 · 页面设计规范

**开工前**先读本页，再看 [Quartz 结构](publisher/site/layout.ts)、[站点样式](publisher/site/theme.css) 和[断点](publisher/site/breakpoints.ts)。写明读者要做什么、受影响的路由和状态。只读评审使用已有证据。实际改动遵循文末验收流程。

## 读者和取舍

这是一个中文个人技术站。读者有时从分享链接直达一篇排障长文，边读边对照代码，有时沿着知识目录、视界和标签找相关实践。首页用「当前关注」、星域与推荐阅读帮助选第一篇。文章页让标题、正文与章节顺序占据中心。星轨图解释公开关系，专注阅读收起辅助内容。保留这些站点特征和现有中文文案。

对照[微光集](https://goblincwl.site/)的首页与站内索引，本站将同一套图形、字重和操作反馈用在三栏中。首页用观测站插画表达探索主题，知识图谱与标签分组只使用已公开数据。

以 **Fluent 2** 的间距、语义令牌和状态为主。它能同时组织密集的树形目录和舒展的长文。Quartz 5 已有静态 HTML、CSS、少量 TypeScript 和 SPA 导航，使用原生控件及 CSS 变量即可。设计系统的尺寸按各自平台理解，下面的网页数值是本站决定。

| 依据 | 采用的原则 | 具体取舍与验收 |
| --- | --- | --- |
| Microsoft [布局](https://fluent2.microsoft.design/layout)、[令牌](https://fluent2.microsoft.design/design-tokens)、[排版](https://fluent2.microsoft.design/typography)、[链接](https://fluent2.microsoft.design/components/web/react/core/link/usage) | 以 4px 为基准，邻近表达分组，基础值映射到用途。Web Body 1 的 14/20px 适合工具区 | 目录和筛选紧凑，正文放大、限宽。正文链接常态可辨，当前章节有色块和边线，键盘焦点有独立轮廓 |
| Apple [布局](https://developer.apple.com/design/human-interface-guidelines/layout)、[排版](https://developer.apple.com/design/human-interface-guidelines/typography)、[无障碍](https://developer.apple.com/design/human-interface-guidelines/accessibility) | 文字放大保留层级，长标签允许增高和堆叠，悬浮操作尊重安全区 | 导航、日期、操作在窄屏重新分组。保留设备字体回退，iOS 控件默认 44pt 与 CSS px 分开考虑 |
| Google [Material 3 主题](https://developer.android.com/develop/ui/compose/designsystems/material3)、[窗口类别](https://developer.android.com/develop/adaptive-apps/guides/use-window-size-classes)、[自适应导航](https://developer.android.com/develop/adaptive-apps/guides/build-adaptive-navigation) | 前景与表面配对，按可用窗口切换导航。Android 的 600、840dp 等分界服务原生布局 | 保留用户明暗偏好。先把右栏下移，再收起左栏。桌面与移动搜索共用结果，窄屏省去并列预览 |
| IBM Carbon [2x Grid](https://www.carbondesignsystem.com/building-blocks/foundations/2x-grid/overview)、[排版](https://www.carbondesignsystem.com/building-blocks/foundations/typography/type-sets)、[数据表](https://www.carbondesignsystem.com/building-blocks/core/components/data-table/guidelines)、[代码](https://www.carbondesignsystem.com/building-blocks/core/components/code-snippet/guidelines) | 8px 单元对齐大区块，阅读和操作采用不同密度，表头表达排序 | 视界的筛选与月份在列表之外，日期用等宽数字。目录优先保留类型、名称和更新时间。宽表、公式、代码可以在容器内横滚，页面保持纵向阅读 |

## Design Tokens

[theme.css](publisher/site/theme.css) 中的 `:root` 和 `:root[saved-theme="dark"]` 是正式页面样式的来源。[breakpoints.ts](publisher/site/breakpoints.ts) 供构建、交互和验收共用。修改令牌时同步本页和对应测试。Quartz 的原生主题变量引用同一组角色。Astro 兼容页和评论 iframe 的 `src/styles/tokens.css` 有独立作用域。

| 用途 | 令牌和取值 |
| --- | --- |
| 字族 | `--headerFont` Schibsted Grotesk，`--bodyFont` Source Sans Pro / system-ui / 苹方 / 微软雅黑，`--codeFont` Menlo / Consolas / monospace。展示标题用 `--display`，优先本地宋体或 Noto Serif CJK SC。优先本地可用字体，禁止为排版发起外部字体请求 |
| 字阶 | `--text-caption / small / ui / body / reading / subhead / brand / heading / title` 依次为 13、14、15、16、17、18、20、22、28–36px 等效 rem。正文行高 1.8，标题 1.4，工具和代码 1.6。首页主张使用 `--text-cover`，宽屏 30–38px，手机 22–30px。文章主标题最突出 |
| 节奏 | `--space-1/2/3/4/5/6/7/8/10/12/14/20` 为 4px 的对应倍数，用 rem 表达。4–8px 关联图标和文字，12–16px 分隔同组项目，20–24px 内容内边距，32–40px 分章节。描边、焦点与字距可单独微调 |
| 栅格 | `--page-max` 1512px，`--page-inset` 24–68px 流动、手机 20px，`--rail` 224px，`--gutter` 32–64px。桌面两侧与正文按 1∶3∶1 分配，`--measure` 限制文章版心至 42.5rem，默认约 40 个全宽汉字 |
| 圆角 | `--radius-sm / md / lg / xl / round` 为 4、8、12、16px 和 50%。行内标记用小档，搜索、标签与选择项用中档，篇章预览用大档，弹窗用最大档，目录按钮为圆形 |
| 层次 | `--shadow-card` 用于视界篇章预览，`--shadow-float` 用于工具栏中的目录按钮，`--shadow-dialog` 和 `--scrim` 标明模态边界。长文、列表和导航保持平面 |
| 组件 | `--icon` 20px，`--control` 36px，`--target` 44px，`--bar` 64px，次级图标 `--symbol` 16px，`--map-min` 148px。主工具和关闭按钮保留 44px 热区，紧凑树控件至少 24px，内联链接随文字流动。对话框用 `--dialog-max / search-max / graph-max` 约束宽度并留屏边 |
| 交互反馈 | `--motion-short` 150ms 用于显隐，`--motion-panel` 240ms 用于目录伸缩，`--ease-out` 使动作在目标位置缓停。篇章浮层用 `--preview-max` 23.5rem 和 `--shadow-preview`，与视口四边至少相隔 12px |

| 角色 | 浅色 | 深色 | 用法 |
| --- | --- | --- | --- |
| `--paper / --card` | #fafbf9 / #ffffff | #141e28 / #1b2936 | 页面 / 抬起的表面 |
| `--ink / --copy` | #213644 / #394c57 | #e6ebee / #c7d0d6 | 标题 / 正文 |
| `--muted / --line` | #566b76 / #dde6e5 | #9caab5 / #304452 | 次要信息 / 装饰分隔 |
| `--blue / --wash` | #284f67 / #edf2f4 | #a2bfd4 / #243441 | 链接 / 选中表面 |
| `--teal / --tint` | #286f68 / #e8f3ef | #8ec8b9 / #203631 | 操作、焦点、当前章节 / 引用底色 |
| `--iris` | #76528d | #ceb6ea | 项目类型标记 |

## 页面构图与操作

- **首页**。在同一张底色上放作者、站点主张、篇章统计与[本地矢量观测站](publisher/site/observatory.ts)。星轨、日光和远近山色分别使用 `--sky-line`、`--sky-gold`、`--ridge-*` 与 `--dome`。插画不接收输入，留出清晰的文字与键盘焦点区域。三项星域保持同排，图标、名称与篇数共同构成一个入口。专题链接附公开篇数。推荐区域优先露出第一篇标题。发布星历按首发日期列出最近六个有公开篇章的月份。点表示当日一篇，蓝星表示两篇，琥珀星表示至少三篇。展开相应月份即可按日查看文章。
- **导航与长文**。用相同尺寸的图标、细分隔和紧凑日期组织侧栏。文章的章节目录优先于星轨图，底部说明显示当前或聚焦的篇章。图谱按文章和标签分层，悬停或键盘聚焦高亮直接邻居，其余节点淡化。正文保持 17px 与 1.8 倍行高。
- **视界与专题**。宽屏让篇章区跨过主栏与右栏两条轨道，将图谱、拾遗和寻径移至页末。预览给出内容类型、首发日期、标题、摘要及可选主题。同一行只并列同月的篇章。篇章区自身宽度超过 660px 时排两列，窄时排单列。手机月份横排，默认字号下从 320px 起能完整容纳四个月份，更多月份仅在导航内滚动。
- **流光**。用公开篇数决定标签的字阶与布局优先级。宽度至少 620px、至多 80 项时按真实字框计算[星团](publisher/site/tag-sky.ts)，无空间时回到自然换行。星点和细线只作装饰。搜索、切换列表和禁用脚本时仍保留标签和文章原生链接，筛选只匹配标签文字。点击标签用原生锚点标明对应分组，控件保留独立命名空间。

默认态保留文字或图标，悬停加深或铺底，按下与展开使用 `aria-pressed` 或 `aria-expanded`，当前位置使用 `aria-current`。搜索空态给出下一步。键盘操作须能看到焦点，Esc 能关闭浮层。图谱的节点强调色限于图形，用名称或说明表达含义。

### 可用宽度决定分栏

从宽到窄叠加以下规则。断点以 CSS px 为单位，表中上限包含端点。CSS 用命名媒体查询，Quartz 输出时展开为标准 `max-width`，客户端菜单使用同一个 compact 值。

| 令牌 | 上限 | 变化 |
| --- | ---: | --- |
| 默认 | 无 | 首页和文章三栏，视界、专题和流光扩展中间内容区 |
| `tablet` | 1199 | 左侧目录常驻，右栏移到正文下方，正文目录按钮停靠在搜索工具栏，拖动可切换左右顺序 |
| `stacked` | 950 | 当前关注的标题和说明上下排列。恰有三个星域入口时保持三等分，其他数量用两列，视界搜索独占一行、四个筛选项排为两列 |
| `compact` | 800 | 单栏，目录进抽屉，搜索只显示结果，日期和筛选换行 |
| `narrow` | 400 | 标志省略副标题，收紧页首星图边距，保留菜单、搜索、主题操作 |

## 连续阅读与交互动效

对照仓库中的微光集源码（子模块 `409b47a`），保留 Quartz 5 对路径、历史和锚点的管理。动效只跟随读者操作。开启 `prefers-reduced-motion` 后直接呈现终态，选中、焦点、展开和导航仍要能分辨。

| 场景 | 微光集的处理 | 本站的实现与验收重点 |
| --- | --- | --- |
| 从列表进入文章再返回 | [SPA 导航](vendor/mirco-light/quartz/quartz/components/scripts/spa.inline.ts)用顶部进度条标记请求和提交，保留可复用的页面元素 | [页面切换](publisher/site/navigation.ts)跟随 `prenav` 与 `nav`。进入正文从下方 5px 淡入，持续 210ms，历史返回从上方 4px 淡入，持续 180ms。进度条在 280ms 内收尾。首屏和同页锚点不重播。键盘进入文章时转移焦点，返回时核对原滚动位置 |
| 浏览知识目录 | [目录复用](vendor/mirco-light/quartz/quartz/components/scripts/directoryPersistence.ts)与[树形交互](vendor/mirco-light/quartz/quartz/components/scripts/explorer.inline.ts)减少跨页跳动 | [目录](publisher/site/directory.ts)先恢复展开项和滚动位置，再启用动画。分支过渡到自然高度，分组反向操作从当前高度接续。收起时同步更新 `aria-expanded` 和 `inert`。宽屏与抽屉分别记忆位置，定位按钮展开当前路径并聚焦 |
| 停留在篇章链接上 | [链接委托](vendor/mirco-light/quartz/quartz/components/scripts/popover.inline.ts)等待 250ms 再展开，[延迟关闭](vendor/mirco-light/quartz/quartz/components/scripts/hoverDismissal.ts)允许跨过链接与浮层间隙 | [篇章预览](publisher/site/reading-preview.ts)等待 240ms，离开后保留 350ms。只从已列出的公开索引取文本。目录与拾遗朝页面内侧展开，正文优先在行下方显示。键盘可直接按 Enter 阅读，Escape 关闭。窄屏和触摸点击直接导航 |
| 在星轨图寻找关联 | [关系图](vendor/mirco-light/quartz/quartz/components/scripts/graph.inline.ts)用力模拟、镜头移动和邻接高亮帮助追踪节点 | [星轨图](publisher/site/graph.ts)保留稳定布局。聚焦时点亮直接邻居，拖动只更新相关连线，松开后 360ms 内回位。全屏缩放范围 0.5–5 倍，滚轮以指针为中心。方向键移动视野或切换节点，`+` / `-` 缩放，`Home` / `0` 复位。关闭、换页或进入后台后停止绘制 |

微光集的[图谱短标题](vendor/mirco-light/quartz/quartz/components/scripts/graphLabels.ts)和[目录手势](vendor/mirco-light/quartz/quartz/components/scripts/directorySwipe.ts)用于对照窄屏行为。本站[按图框尺寸布点](publisher/site/graph-layout.ts)，缩放时保留文字的屏幕字号和连线粗细。图中名称避开节点、其他文字和工具栏。搜索时按相邻节点的范围确定放大倍率，底部保留完整标题。抽屉只响应明确的单指左滑，纵向滚动仍由目录处理。

验收时从首页展开分支，快速收回再展开。让指针移到预览卡上，跨过空隙换行，再从键盘进入推荐文章，定位目录中的当前项，随后返回。继续在全屏图中搜索、拖动、复位。平板和手机分别验证目录导航、双指缩放和搜索退出，手机另测左滑、焦点与减弱动效。[连续交互检查](scripts/utils/interaction-review.ts)在同一个受管浏览器内记录这些步骤。按报告的 `interactions` 查动作结果，按 `checkpoints` 找到最后到达的阶段。未运行的项目保持待验，浏览器触控模拟与真实设备分开记录。

## 项目 Skill 入口

[Codex](https://developers.openai.com/codex/skills/)、[Muse Code](https://dev.meta.ai/docs/muse-code/extending) 和 [Antigravity](https://antigravity.google/docs/skills/) 使用项目 `.agents/skills/blogsite-design-review/`。[Claude Code](https://code.claude.com/docs/en/skills) 通过 `.claude/skills/blogsite-design-review` 相对链接读取同一源，`CLAUDE.md` 引入仓库指令。

Skill 正文只在个人 Skill 仓库的 `skills/blogsite-design-review/SKILL.md` 维护，限定 BlogSite 项目。新环境需先在该库核对 BlogSite 的发现范围，获准安装后用 `scripts/install.sh --only blogsite-design-review --apply` 建立项目入口。项目指令保留完整流程，客户端未发现 Skill 时也要先读本页。

## 每次页面交付

1. 对照任务选路由，先处理结构和内容优先级，再调令牌。只消费获准公开的站点数据，用 `sitePath()` 保留 Pages 子路径。禁止读取私人 Vault、使用钥匙串和启动真实 Obsidian。
2. 按[维护指南](docs/codex-maintenance-guide.md)验证。按[受管验收规则](docs/desktop-acceptance.md)用 `pnpm desktop:status` 核对同账号当前占用，空闲时运行 `pnpm design:review`。涉及其他页面附加一个已列入站点地图的路径，如 `pnpm design:review /tags/`。不接受外部 URL。命令检查公开副本并构建独立 Quartz 预览，回环访问、串行截图，不对外交付。
3. 打开命令给出的 `output/playwright/design-*/report.json` 和该轮每一张 PNG。`completed` 表示受管流程已走完，`automatedChecksPassed` 表示自动检查通过。两项均为真后仍须审图。横向比较 1440×920、834×1112、390×844，检查首页焦点、视界筛选、文章行长、星图键盘操作和标签碰撞，再看各页暗色、抽屉、星域分布、搜索、专注阅读和正文目录。对照普通视图、标签搜索和列表切换，查看不同字阶与长标签的间距。检查变更所在的实际状态，必要时在同一受管入口增加滚动位置或交互取景。自动测量覆盖 320px 和断点两侧，首页与视界另外保留 320px 截图。失败时额外保存对应视口的截图。
4. 按 [WCAG 2.2](https://www.w3.org/TR/WCAG22/) 检查普通文字至少 4.5∶1，大字和有意义的非文本控件至少 3∶1。放大后保持标题次序，核对长中英文标题、筛选换行、表格和代码局部滚动。查看边缘有无裁切、错位、重复标题、章节间距反转和浮层遮挡。只将实际检查的项目记为通过。
5. 发现问题直接定位组件和令牌，修复源码，重新构建、截图并对比同一路由和视口，直到问题消除。禁止用整页隐藏溢出、删文字或缩小字体掩盖问题。Chromium 异常由共享监督器回收并按规则最多重试一次。保留两次结果，历史失败不影响后续排期。交付附报告、代表截图、修复前后差异和未覆盖项。
