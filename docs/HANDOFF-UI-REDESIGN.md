# 交接文档：黑白棋在线对弈平台 · 网页界面重做

> 给执行者（Codex）：本文档是完整的产品与设计规格，所有设计决定都已经和项目负责人确认过。
> 标注为 **【必须】** 的条目不要改动；标注为 **【建议】** 的条目是推荐做法，你可以按实际情况调整，但要达到同样的效果。
> 视觉细节（颜色、间距、动效参数）已经给出具体数值。实现后请用浏览器截图自查，对照第 3 节的风格要求和第 12 节的验收清单逐条检查。

---

## 0. 项目背景（先读）

- 项目目录：`D:\WorkSpace\reversi\reversi-web`（React 19 + Vite 8 + TypeScript 7，git 仓库）。
- 这是一个**纯静态网页**：棋盘、搜索、神经网络推理全部在用户浏览器中运行，没有后端。
- 引擎由三部分组成（已经写好并测试过，**不要重写**，只做第 9 节列出的接口调整）：
  - `src/engine/board.ts`：64 位位棋盘（两个 32 位整数），A1 = 0、H8 = 63，编号为 `行 × 8 + 列`，强制弃权自动处理。
  - `src/engine/solver.ts`：精确残局求解。
  - `src/engine/mcts.ts`：批量 PUCT 搜索，残局部分用精确求解。
  - `src/engine/net.ts`：onnxruntime-web 推理。有 WebGPU 时，大批量（≥24）用 GPU，小批量用 4 线程 WASM。
  - `src/engine/worker.ts`、`client.ts`：Web Worker 与基于 Promise 的客户端封装。
- 模型：`public/models/model.onnx`（Ming-Reversi h1，1.95 MB，FP16）。
- onnxruntime 的运行时文件：`public/ort/`（`ort-wasm-simd-threaded.wasm` 14.5 MB 供纯 CPU 使用，`*.asyncify.wasm` 28 MB 供 WebGPU 使用；每个用户只会下载其中一个）。
- 现有界面（`src/App.tsx`、`src/App.css`、`src/components/*`）比较粗糙，**整体替换**。
- 现有测试：
  - `npm run test:engine`：位棋盘和求解器与 C++ 参考实现对照，必须保持通过。
  - `scripts/e2e*.ts`：用本机 Chrome（`C:/Program Files/Google/Chrome/Application/chrome.exe`，playwright-core）做端到端测试。界面重做后要同步改写。

### 0.1 引擎的几个关键坑（已经踩过，务必保留现有处理）

1. **onnxruntime-web 的会话不能并发调用**：`Net.evaluate` 里有串行队列，不要去掉。
2. **Worker 里的搜索循环必须定期让出事件循环**：`mcts.ts` 每 25 ms 用 `MessageChannel` 让出一次宏任务，否则 worker 收不到“停止”或“新搜索”消息。
3. **多线程 WASM 需要跨源隔离**（`crossOriginIsolated === true`）。目前由 `public/coi-serviceworker.min.js` 通过 Service Worker 注入 COOP/COEP 头实现。本次要把它和缓存功能合并成**一个**自写的 Service Worker（见第 8 节）：同一作用域只能有一个 Service Worker。
4. **onnxruntime 的 glue 文件（`.mjs`）和 wasm 必须作为静态文件提供**（放在 `public/ort/`），并通过 `ort.env.wasm.wasmPaths` 指定路径，不能被 Vite 打包。`vite.config.ts` 里的 `resolve.conditions: ['onnxruntime-web-use-extern-wasm']` 要保留。
5. 网站以**相对路径**部署（`base: './'`），可能放在任意子路径下，所有资源路径都不能写死成 `/xxx`。

---

## 1. 产品定位与确认过的决定

**【必须】**

| 项目 | 决定 |
|---|---|
| 网站名称 | 中文：**黑白棋在线对弈平台**；英文：**Reversi Online** |
| 目标用户 | 普通用户，不是专业棋手。不展示复杂配置，只给少量预设项 |
| 主题 | **只有深色主题**，主色为绿色，不做浅色主题 |
| 风格 | 现代、扁平：无 3D、无投影、无渐变光泽、无拟物木纹。参考 `D:\WorkSpace\reversi\example1.png`、`example2.png` |
| 设备 | 电脑和手机（竖屏）都要完整适配 |
| 语言 | 中文、英文双语，**所有界面文字和内容页文字都要有两种语言**。默认语言跟随浏览器（`navigator.language` 以 `zh` 开头用中文，否则用英文）。主界面右上角有中英切换按钮（顶栏在所有页面都显示，切换按钮放在顶栏里即可） |
| 记住状态 | **不保存任何用户状态**：不用 localStorage 或 IndexedDB 保存对局、设置、语言。刷新后一切回到默认值（引擎文件的缓存除外，见第 8 节） |
| 音效 | **默认开启，而且不提供关闭选项**，见第 7 节 |
| 页脚 | 每个页面底部都有：`Copyright © 2026 narrastory` |
| GitHub | 顶栏放 GitHub 图标链接。开源地址暂时为空，写在 `src/config.ts` 的 `GITHUB_URL = ""` 常量中。为空时图标照常显示，悬停提示“即将开源 / Coming soon”，点击无反应；以后填入地址即可正常跳转 |
| 网页中的引擎名 | **Ming-Reversi** |
| 部署 | 负责人自己的静态托管服务器（不是 GitHub Pages）。产物是 `dist/` 目录，相对路径 |

---

## 2. 信息架构与路由

**【必须】** 使用 **HashRouter**（`react-router` 的 `createHashRouter`）：静态服务器不需要配置重写规则，刷新也不会 404。

| 路由 | 页面 |
|---|---|
| `#/` | 主界面：四个大按钮 |
| `#/ai` | 对战 AI |
| `#/analysis` | 棋局分析 |
| `#/pvp` | 双人对战 |
| `#/learn` | 规则与关于（同一页面，**规则在前、关于在后**，用两个标签页或上下两段均可，【建议】用标签页，默认显示“规则”） |

页面框架（每个页面都有）：

```
┌──────────────────────────────────────────────────────────┐
│ [标识] 黑白棋在线对弈平台          [中/EN] [GitHub图标]    │  ← 顶栏，高 56px
├──────────────────────────────────────────────────────────┤
│ ← 返回  页面标题（子页面才有，主界面没有这一行）            │
│                                                          │
│                     页面内容                              │
│                                                          │
├──────────────────────────────────────────────────────────┤
│              Copyright © 2026 narrastory                  │  ← 页脚
└──────────────────────────────────────────────────────────┘
```

- 点击顶栏左侧的标识或站名回到主界面。
- 子页面标题行左侧有“← 返回”（回到 `#/`）。
- 引擎在后台加载时，可以先进入“双人对战”和“规则与关于”（这两个页面不需要引擎）；进入“对战 AI”或“棋局分析”时，如果引擎还没就绪，在棋盘位置显示加载进度卡片（与第 8 节同一个组件），就绪后自动切换为棋盘。

---

## 3. 视觉设计系统

### 3.1 风格要点（对照参考图）

- 深墨绿的近黑背景，卡片比背景亮一级，边框是一像素的细线，**没有阴影**。
- 绿色只用于：主按钮、当前选中项、最佳着法、重要数字、进度条。其它地方保持中性色，避免满屏绿色。
- 圆角统一：卡片 12px，按钮和输入控件 8px，小标签 6px。
- 大量留白，信息分组清晰；每个卡片只承担一个功能。

### 3.2 颜色令牌 【必须】（写成 CSS 变量或 Tailwind 主题）

| 令牌 | 值 | 用途 |
|---|---|---|
| `--bg` | `#0B1411` | 页面背景 |
| `--surface` | `#111D19` | 卡片 |
| `--surface-2` | `#172621` | 卡片内的次级块、悬停 |
| `--border` | `#22342D` | 细边框、分割线 |
| `--text` | `#E7EFEB` | 主文字 |
| `--text-muted` | `#8EA59B` | 次要文字 |
| `--text-faint` | `#5F7A6F` | 坐标、占位 |
| `--primary` | `#2FC27A` | 主绿色（按钮、强调） |
| `--primary-hover` | `#3DD68B` | 主按钮悬停 |
| `--primary-soft` | `rgba(47,194,122,0.14)` | 选中项背景、最佳着法格子底色 |
| `--danger` | `#E5604F` | 失败、警告 |
| `--warning` | `#E3B341` | 最后一手标记 |
| `--board-a` | `#2B7A5E` | 棋盘格颜色 A |
| `--board-b` | `#276F56` | 棋盘格颜色 B（与 A 交替，形成很淡的格纹，参考 example2） |
| `--board-frame` | `#1A4D3B` | 棋盘外框 |
| `--stone-black` | `#121614` | 黑子 |
| `--stone-white` | `#F2F4F3` | 白子 |

### 3.3 字体

- 【必须】字体栈：`"Inter", "PingFang SC", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif`。
- 【建议】Inter 用 npm 包 `@fontsource-variable/inter` 自托管，不要从外部 CDN 加载。
- 数字使用 `font-variant-numeric: tabular-nums`（比分、胜率、步数、计时）。
- 字号：页面大标题 28px（手机 22px）、卡片标题 16px 半粗、正文 14–15px、辅助文字 12–13px。

### 3.4 标识（Logo）【必须】

- 绿色圆角方形背景（`--primary`，圆角为边长的 22%），里面是 2×2 排列的四个棋子：**左上白、右上黑、左下黑、右下白**（与黑白棋开局摆法一致），棋子是扁平的纯色圆，棋子之间有间隙。
- 做成 SVG：`src/assets/logo.svg`，同时作为 `public/favicon.svg`（网站图标）。
- 顶栏中显示 28×28 的标识，后面跟站名。

### 3.5 棋盘与棋子 【必须】

- 8×8 方格，格色 `--board-a` / `--board-b` 交替（很淡的格纹），格子之间**不画黑色网格线**，外框 `--board-frame` 6–8px、圆角 10px。
- 坐标：上方 a–h，左侧 1–8，颜色 `--text-faint`，字号 12px，放在棋盘框外。
- 棋子：扁平的纯色圆，直径为格子边长的 78%。黑子 `--stone-black`，白子 `--stone-white` 加一圈 1px `rgba(0,0,0,0.25)` 内描边；**不加阴影、不加高光渐变**。
- 可落子提示：格子中央直径 22% 的半透明小圆点（轮到黑时黑点、白时白点，透明度 0.35）。
- 最后一手：棋子中心一个直径 14% 的 `--warning` 小圆点。
- 悬停可落子的格子：格子底色提亮（叠加 `rgba(255,255,255,0.06)`），手形光标。
- 翻子动画：扁平翻转。棋子在 120ms 内水平缩成一条线（`scaleX 1→0`），换色后再 120ms 展开（`scaleX 0→1`）；同一手翻转的多个子可以依次延迟 25ms。新落下的子做 120ms 的 `scale 0.6→1` 淡入。**不用 3D rotateY**。
- 棋盘尺寸：电脑上为左侧区域可用高度和宽度中较小者，上限 640px；手机上为 `屏幕宽度 − 32px`。
- 每个格子是 `<button>`，带 `aria-label`（如 “d3”），可以用 Tab 键聚焦。

### 3.6 组件库 【建议】

- **Tailwind CSS v4**（`@tailwindcss/vite`）+ **shadcn/ui**（基于 Radix）：按钮、分段选择器、滑块（Slider）、标签页（Tabs）、弹窗（Dialog）、提示（Tooltip）。
- 图标用 **lucide-react**。注意：lucide 已经移除了品牌图标，GitHub 图标请直接内联官方的 GitHub mark SVG。
- 曲线图继续用 **Recharts**。
- 路由用 **react-router**。
- 双语用 **i18next + react-i18next**：文案放在 `src/i18n/zh.ts`、`src/i18n/en.ts`，键名一致，**界面中不允许出现硬编码的文字**。
- 公式渲染见第 6.2 节（打包时预渲染，不在运行时加载公式库）。

---

## 4. 主界面 `#/`

```
┌───────────────────────────── 顶栏 ─────────────────────────────┐
│                                                                 │
│                 [大号标识 64px]                                  │
│               黑白棋在线对弈平台                                  │
│        在浏览器里与 AI 对弈，所有计算都在你的设备上完成             │  ← 副标题，muted
│                                                                 │
│     ┌────────────────┐  ┌────────────────┐                      │
│     │ [图标] 对战 AI  │  │ [图标] 棋局分析 │                      │
│     │ 挑战五个难度    │  │ 实时评估每一步  │                      │
│     └────────────────┘  └────────────────┘                      │
│     ┌────────────────┐  ┌────────────────┐                      │
│     │ [图标] 双人对战 │  │ [图标] 规则与关于│                      │
│     │ 和朋友轮流落子  │  │ 三分钟学会黑白棋│                      │
│     └────────────────┘  └────────────────┘                      │
│                                                                 │
│              [引擎状态小条：正在加载 46% / 引擎已就绪]              │
│                                                                 │
└──────────────────── Copyright © 2026 narrastory ───────────────┘
```

- 四个按钮是大卡片（电脑上 2×2 网格，每张约 280×120；手机上竖排一列，宽度占满）。
- 卡片：`--surface` 背景、`--border` 边框，左侧 40px 的图标块（`--primary-soft` 背景，图标用 `--primary` 色），标题 18px 半粗，下方一行说明文字（muted）。悬停时边框变成 `--primary`、背景变成 `--surface-2`。
- 【建议】图标：对战 AI → `Bot`；棋局分析 → `LineChart`；双人对战 → `Users`；规则与关于 → `BookOpen`。
- 背景保持干净：纯色 `--bg`，不加图片、粒子或大面积渐变。
- 引擎状态小条：加载中显示细进度条和百分比，加载完成显示“● 引擎已就绪 · WebGPU”或“● 引擎已就绪 · CPU 4 线程”，两秒后淡化为低调样式。

---

## 5. 三个对局页面

三个页面共享同一套布局：电脑上**左边棋盘、右边侧栏**（侧栏宽 360–400px）；手机上**棋盘在上、侧栏内容在下**。

所有页面的棋盘上方都有一行比分栏：`● 黑 12   黑方行棋   白 8 ○`。当前行棋方的一侧有 `--primary` 色的细边框高亮。

### 5.1 对战 AI `#/ai`

**目标：** 简单对战。**不显示**任何优势、胜率、推荐点位或分析信息。

右侧设置卡片：

1. **你执**：分段选择 `执黑（先手）` / `执白（后手）`。对局进行中切换会弹出确认“重新开始一局？”。
2. **AI 强度**：五档分段选择，下方一行说明文字，随档位变化：

| 档位 | 中文 | 英文 | 说明（显示给用户） | 引擎参数（见 9.2） |
|---|---|---|---|---|
| 1 | 入门 | Beginner | 刚学会规则也能赢 | 不搜索，按网络概率随机选点，温度 1.0；每步再有 15% 的概率在合法着法中均匀随机选一手；不做精确残局 |
| 2 | 简单 | Easy | 适合休闲对弈 | 不搜索，直接取网络概率最高的着法；剩余 ≤ 8 空时精确求解 |
| 3 | 中等 | Medium | 需要认真思考 | 64 次搜索；≤ 12 空精确求解 |
| 4 | 困难 | Hard | 有经验的玩家才能取胜 | 800 次搜索；≤ 16 空精确求解 |
| 5 | 大师 | Master | 发挥你电脑的全部性能 | 搜索次数不设上限，用满“最长思考时间”；有 WebGPU 时用大批量（64）走 GPU；≤ 18 空精确求解（精确求解也受时间限制，超时就退回搜索） |

3. **AI 最长思考时间**：滑块 1–30 秒，步长 1，默认 **5 秒**，旁边显示当前值（如“5 秒”）。任何档位下 AI 的单步思考都不超过这个时间。说明文字：“AI 每步最多思考的时间”。
4. 按钮行：`悔棋`（退回到上一次轮到你的局面）、`重新开始`（主按钮样式）。

其它行为：

- 可落子位置**始终显示**小圆点（规则提示，不算分析）。
- 轮到 AI 时，比分栏中间显示“AI 思考中…”和一个三点动画；AI 每步最少等待 **400ms** 再落子，避免显得突兀。
- 强制弃权时，棋盘中间浮出提示“白方无子可下，跳过一手”（双语），1.8 秒后消失。
- **终局弹出比分卡片**（Dialog，与 5.4 共用组件）。
- 刷新页面：一局重新开始（不保存状态）。

### 5.2 棋局分析 `#/analysis`

**目标：** 棋盘完全由用户控制（黑白轮流由用户自己下），引擎**始终以最强配置**分析当前局面。右侧不显示难度设置。

**棋盘：**

- 用户在任意合法位置落子，黑白自动轮换（强制弃权自动处理）。
- 每个已被引擎搜索过的候选格子上显示**胜率百分比**（行棋方视角），见 9.3 的换算方法：
  - 普通局面：显示整数百分比，例如 `62%`。
  - 精确解局面（残局已算尽）：显示 `+6`、`−4`、`0`（终局子差），下方小字“精确 / exact”。
  - **最佳着法**：数字用 `--primary` 亮绿色加粗，格子底色为 `--primary-soft`。
  - 其它着法：数字用 `--text`；比最佳着法差 10 个百分点以上的，用 `--text-muted`。
  - 搜索次数太少（少于根节点总搜索次数的 2%）的候选格只显示小圆点，不显示数字，避免显示不可靠的数据。
- **历史切换：**
  - 鼠标在棋盘上时，滚轮向上 = 后退一步，向下 = 前进一步（只在指针位于棋盘上时拦截滚轮，监听器设 `passive: false` 并 `preventDefault`，节流到每 80ms 最多一步）。
  - 键盘 `←` / `→` 同样可用。
  - 棋盘下方放 `⏮ ◀ 第 12 / 30 手 ▶ ⏭` 导航条，手机上靠它操作，【建议】另外支持在棋盘上左右滑动。
  - 退回历史后在棋盘上落一手不同的棋：从这里改走，后面的历史丢弃。
- **悬停预演（主要变化）：** 鼠标悬停在某个候选格（或右侧候选列表的某一行）上时，在棋盘上用半透明棋子（不透明度 0.45）按顺序显示这一着之后的 4–6 手主要变化，每个预演棋子上标小号序号 1、2、3……；移开即消失。手机上不需要。

**右侧面板（从上到下）：**

1. **胜率条**：一根横条，左段黑色、右段白色，比例为黑方胜率；两端标注“黑 58%”“白 42%”。精确解时显示“黑方必胜 +6”这类文字。
2. **局势曲线**：Recharts 面积图，横轴为手数，纵轴为黑方胜率 0–100%，50% 处有虚线。当前手用一条竖线标出，点击曲线上任一点跳转到那一手。还没分析过的手数留空（断开）；曲线在用户浏览历史时逐步补全（每个分析过的局面都会记录结果）。
3. **候选着法 Top 3**：每行显示着法名（如 `d3`）、胜率、主要变化前 5 手（如 `d3 c5 f6 f5 e6`）。第一行为最佳着法，用绿色标记。
4. **引擎状态卡**：
   - 状态：`分析中` / `分析完成` / `已暂停`，加一个暂停/继续按钮。
   - 已搜索次数（如 `12,480 次`）、速度（如 `2,300 次/秒`）。
   - 运行方式：`WebGPU + CPU 4 线程` 或 `CPU 4 线程` 或 `CPU 单线程`。
5. **棋谱**：两列的着法列表（`1. f5  2. d6 …`），点击跳到对应手；下方两个按钮：
   - `复制棋谱`：把当前全部着法复制成 `f5d6c3d3c4` 格式，并提示“已复制”。
   - `导入棋谱`：弹窗粘贴字符串，逐手校验合法后载入；不合法则指出第几手出错。
6. `新局面`按钮：清空，回到开局。

**分析策略：**

- 当前局面变化（落子、悔棋、浏览历史）时，立即停止旧搜索，开始新搜索。
- 引擎参数（“最强配置”）：`batch` 有 GPU 时为 64、否则为 8；`exactRoot: 16`、`exactRootMs: 6000`（超时就退回搜索）、`exactLeaf: 8`；`cpuct` 保持默认值。
- 每个局面最多搜索 **30,000 次**，达到后状态变为“分析完成”并停止（省电、防止手机发热）；用户点“继续”可以再加 30,000 次。
- 页面切到后台（`document.hidden`）时自动暂停，回到前台时继续。
- 进度回调每 150ms 刷新一次界面即可。

### 5.3 双人对战 `#/pvp`

**目标：** 朴素的两人轮流下棋，没有任何 AI 和分析。**不需要加载引擎**。

- 左侧棋盘，右侧**棋局历史**：两列着法列表（黑方着法 / 白方着法，带手数），最新一手高亮并自动滚动到可见位置。
- 按钮：`悔棋`（退回一手）、`重新开始`。
- 可落子小圆点始终显示；强制弃权时显示提示（同 5.1）。
- 终局弹出比分卡片。

### 5.4 终局比分卡片（三个页面共用）

- Dialog 居中，宽 360px：
  - 结果标题：对战 AI 页面显示“你赢了！”“你输了”“平局”；其它页面显示“黑方获胜”“白方获胜”“平局”。
  - 大号比分 `38 : 26`，两侧各有一个黑子、白子图标。
  - 按钮：`再来一局`（主按钮）、`查看棋盘`（关闭弹窗，停留在终局局面）。
- 弹出时播放终局音效（第 7 节）。

### 5.5 手机布局（宽度 < 900px）

- 顶栏：标识 + 站名（太长时英文缩为 “Reversi”、中文缩为“黑白棋”），右侧语言切换和 GitHub 图标。
- 页面内容为单列：比分栏 → 棋盘（宽度 = 屏幕宽度 − 32px）→ 导航条 / 按钮行 → 侧栏卡片依次往下排。
- 棋局分析页的右侧内容在手机上改成**三个标签页**：`局势`（胜率条 + 曲线）、`候选`（Top 3 + 引擎状态）、`棋谱`，放在棋盘下方。
- 所有可点击元素的高度 ≥ 40px；页面不能出现横向滚动。
- 需要测试的尺寸：390×844（iPhone 14）、360×740（安卓常见尺寸）、768×1024（平板竖屏）、1280×720、1440×900、1920×1080。

---

## 6. 规则与关于 `#/learn`

内容页文字已经写好（第 13 节附录 A、B），请**原样**使用中英两个版本，可以调整排版，但不要改写内容。

### 6.1 规则页（在前）

- 简介段落 + 五条规则（编号列表）+ 三条小技巧。
- 【建议】在“夹住”这条规则旁边放两个只读的小棋盘示意图（复用棋盘组件、缩小到约 200px）：一张显示落子前，一张显示落子后被翻转的棋子（用 `--primary` 描边高亮被翻转的子）。示例局面由你从开局摆一个简单的“下在 d3 翻掉 d4”的例子即可。
- 页面底部一个按钮：`去和 AI 下一盘`，跳到 `#/ai`。

### 6.2 关于页（在后）

包含：

1. **模型概况**：三个数字卡片——参数量 `838,998`、模型文件 `1.95 MB`、所有计算在浏览器本地完成。
2. **与 Edax 的对战**：一段 Edax 简介 + 结果表（数据见附录 B，【必须】使用这些数字，不要改）。
3. **模型结构**：架构图 + 公式 + 文字说明（附录 B）。
   - 架构图：做成**扁平风格的 SVG**（`src/assets/architecture.svg` 或 React 组件），配色使用本设计系统：卡片色块 + 细线箭头，三种积木用不同的强调色（c = 绿 `--primary`、l = 青 `#3BB8C4`、a = 琥珀 `#E3B341`）。结构内容见附录 B 中的流程图。图要能在手机宽度下横向完整显示（必要时竖向排列）。
   - 公式：【必须】**打包时预渲染**成 SVG，运行时不加载 KaTeX 或 MathJax。【建议】写一个脚本 `scripts/render-math.mjs`，用 `mathjax-full`（`tex2svg`）把附录 B 中的 LaTeX 公式渲染成 SVG 字符串，输出到 `src/generated/math.ts`。公式颜色设为 `currentColor`，使其跟随文字颜色。
4. **搜索算法**简述（附录 B）。
5. **致谢与开源**：Edax、Egaroucid 两条致谢（附录 B）；GitHub 链接（`GITHUB_URL`，为空时显示“即将开源”）。

---

## 7. 音效 【必须：默认开启，不提供关闭开关】

- 用 **Web Audio API 实时合成**，不使用音频文件（没有版权问题，体积为零）。
- 浏览器要求先有用户交互才能播放声音：在第一次点击或触摸时创建或恢复 `AudioContext`（`resume()`）。在此之前产生的音效直接跳过，不要报错。
- 需要的三种声音（参数仅供参考，你可以微调到听起来自然舒服，但要保持短促、柔和、不刺耳）：

| 事件 | 设计 |
|---|---|
| 落子（人和 AI 每落一子都播放） | “嗒”：一个 180Hz 的正弦波，增益 0.35，在 70ms 内指数衰减；叠加一个 6ms 的白噪声脉冲，经过 2kHz 高通滤波，增益 0.12 |
| 翻子 | 不单独发声（避免嘈杂） |
| 非法点击 | 不发声 |
| 终局 | 两个音的短和弦：正弦 523Hz + 659Hz，每个 250ms 衰减，第二个音延迟 80ms 起，总增益 0.2 |

- 浏览历史（分析页的滚轮或导航）**不**播放落子音。
- 主音量固定，不随系统以外的任何设置变化。

---

## 8. 引擎加载、进度条与本地缓存 【必须】

### 8.1 用户可见的行为

- 首次打开网站时，主界面中部（引擎状态位置）和对局页棋盘位置显示加载卡片：

```
正在加载 Ming-Reversi 引擎
████████████░░░░░░░░  3.2 / 8.6 MB
模型仅约 2 MB · 只有第一次需要下载，之后打开秒进
```

  英文：`Loading the Ming-Reversi engine` / `3.2 / 8.6 MB` / `The model is only about 2 MB · downloaded once, instant afterwards`。

- 进度条显示**真实的下载字节数**，包括 onnxruntime 运行时（WebGPU 版 28 MB 或 CPU 版 14.5 MB，传输时经过压缩）和模型文件（1.9 MB）。
- 第二次打开：从本地缓存读取，不再走网络，进度卡片应在约 1 秒内完成（可以短暂显示“正在启动引擎…”）。
- 加载失败：显示原因和“重试”按钮。

### 8.2 实现要求

1. **一个自写的 Service Worker**：`public/sw.js`（替换 `coi-serviceworker`，同时去掉 `index.html` 里的旧脚本标签和 npm 依赖）。它负责两件事：
   - **注入跨源隔离头**：对同源的导航和资源响应加上 `Cross-Origin-Opener-Policy: same-origin` 和 `Cross-Origin-Embedder-Policy: require-corp`（实现方式参考 coi-serviceworker 的源码，MIT 许可）。页面注册后如果 `crossOriginIsolated` 仍为 false，就自动刷新一次（只刷新一次，用 `sessionStorage` 标记防止无限刷新；`sessionStorage` 只在本次会话中有效，不属于“保存用户状态”）。
   - **缓存引擎文件**：对 `ort/*` 和 `models/*` 采用缓存优先（cache-first）策略，存入 Cache Storage，缓存名带版本号，例如 `engine-v1`。其它资源（HTML、JS、CSS）用网络优先（network-first），这样网站更新能及时生效。
2. **版本号**：【建议】在构建时生成 `public/engine-manifest.json`（或用 Vite 插件写入构建产物），内容包括每个引擎文件的路径、**未压缩字节数**和内容哈希；缓存名 = `engine-` + 所有哈希组合后的短哈希。文件变化 → 缓存名变化 → Service Worker 激活时删除旧缓存。
3. **进度计算**：页面先读 manifest，判断要用哪个运行时（`navigator.gpu?.requestAdapter()` 有结果 → asyncify 版，否则纯 CPU 版），然后用 `fetch` 加 `ReadableStream` 逐块读取这些文件并累计字节数，作为进度。
   - **注意**：服务器开启 gzip 时，`Content-Length` 是压缩后的大小，而读到的流是解压后的字节，两者对不上。因此进度的分母要用 manifest 里的**未压缩大小**，进度条右侧显示的 MB 数也按未压缩大小计算（或在拿得到压缩大小时显示压缩大小，二者选一致的一种）。
   - 这次 fetch 经过 Service Worker 写入缓存后，onnxruntime 自己再去请求 wasm 时会直接命中缓存，不会重复下载。
4. **兜底**：浏览器不支持 Service Worker 或 Cache Storage（例如某些隐私模式）时，引擎照常从网络加载，只是没有缓存；以单线程运行时进度条和功能都要正常。
5. **服务器配置说明**：在 README 中给出 nginx 示例，说明在服务器上直接加 COOP/COEP 头更可靠（Service Worker 仍然负责缓存），并建议对 `.wasm`、`.onnx`、`.mjs` 开启 gzip 或 brotli 压缩以及正确的 MIME 类型（`application/wasm`）。

---

## 9. 引擎接口调整

### 9.1 现有接口（`src/engine/mcts.ts`）

```ts
interface SearchOptions {
  sims: number;        // 最多搜索次数
  timeMs: number;      // 最多搜索时间
  batch: number;       // 一次送入网络的叶子数（≥24 且有 GPU 时走 GPU）
  cpuct: number;
  exactLeaf: number;   // 叶子剩余空格 ≤ 此值时用精确值
  exactRoot: number;   // 根节点剩余空格 ≤ 此值时整步精确求解
  exactRootMs: number; // 根节点精确求解的时间上限，超时退回搜索
  onProgress?: (info: SearchInfo) => void;
  shouldStop?: () => boolean;
}
interface SearchInfo { moves: MoveStat[]; value: number; score: number; best: number; pv: number[]; sims: number; exact: boolean; }
interface MoveStat { sq: number; visits: number; q: number; score: number; prior: number; exact?: number; }
```

- `value`、`q` 为行棋方视角的期望结果，范围 −1 到 +1（= P(胜) − P(负)）；`score`、`exact` 为终局子差。

### 9.2 需要的调整

1. **难度预设**：集中写在 `src/engine/levels.ts`，输出每一档的 `SearchOptions` 和选点规则（温度、随机比例），见 5.1 的表格。最长思考时间滑块的值作为 `timeMs` 上限，同时也限制 `exactRootMs`（取 `min(exactRootMs, timeMs)`）。
2. **第 1 档的随机选点**：需要拿到网络的原始概率，可以在 `sims: 1` 时用 `SearchInfo.moves[].prior` 按温度采样，再按 15% 的概率改为均匀随机。
3. **进度信息**：`SearchInfo` 中增加 `elapsedMs`（本次搜索已用时间），以便界面计算“次/秒”。worker 的 `ready` 消息里已有 `gpu` 和 `threads`。
4. **分析页的 30,000 次上限**：用 `sims: 30000, timeMs: Infinity` 实现，“继续”时在同一棵树上追加搜索（树复用已实现：`MCTS.reroot` 会复用同一局面的子树）。
5. 保持串行队列和宏任务让出的逻辑不变（见 0.1）。

### 9.3 胜率换算（分析页显示用）【必须】

- 网络输出 P(胜)、P(和)、P(负)，`value = P(胜) − P(负)`。显示给用户的胜率为：

  **胜率 = (value + 1) / 2 = P(胜) + ½ · P(和)**（即和棋算半场胜利），× 100 后取整显示。

- 候选着法的 `q` 是“走这一步之后，对走这一步的一方而言”的期望结果，同样用 `(q + 1) / 2` 换算。
- 胜率条和曲线统一换算成**黑方**胜率：行棋方为黑时用胜率本身，为白时用 `100 − 胜率`。
- 精确解（`exact` 有值）时不显示百分比，改为显示子差和“必胜 / 必败 / 和棋”。

---

## 10. 代码结构 【建议】

```
src/
├── main.tsx                 # 注册 Service Worker、i18n、路由
├── config.ts                # GITHUB_URL = ""、站点常量
├── i18n/ { index.ts, zh.ts, en.ts }
├── styles/ globals.css      # Tailwind + 颜色令牌
├── engine/                  # 现有引擎（只做第 9 节的调整）+ levels.ts + loader.ts（下载进度、manifest）
├── audio/ sound.ts          # Web Audio 合成音效
├── game/                    # 不依赖界面的对局状态（落子、悔棋、历史、棋谱解析和导出）
├── components/
│   ├── layout/ { AppShell, TopBar, Footer, PageHeader }
│   ├── board/ { Board, Stone, BoardOverlay, MoveNavigator }
│   ├── ScoreBar, EngineLoader, GameOverDialog, MoveList, WinBar, EvalChart, CandidateList, EngineStatus
│   └── ui/                  # shadcn 生成的基础组件
├── pages/ { Home, PlayAI, Analysis, PvP, Learn }
└── generated/ math.ts       # 打包时生成的公式 SVG
public/ { sw.js, favicon.svg, models/, ort/ }
scripts/ { render-math.mjs, gen-manifest.mjs, test-engine.ts, e2e-*.ts }
```

- 对局逻辑（`src/game/`）写成纯函数或 reducer，三个页面共用，并写单元测试（【建议】用 vitest）：落子、强制弃权、悔棋、终局判定、棋谱字符串互转。

---

## 11. 实施顺序 【建议】

1. 搭好设计系统：Tailwind、颜色令牌、字体、shadcn 组件，以及 AppShell（顶栏、页脚、语言切换、GitHub 图标）和路由、i18n。
2. 标识 SVG 和网站图标。
3. 棋盘组件（含翻子动画、悬停、最后一手标记、可落子提示）和音效。
4. 对局状态模块 + 双人对战页（不依赖引擎，最容易先跑通整套交互）+ 终局卡片。
5. 自写 Service Worker、manifest、加载进度卡片，确认 `crossOriginIsolated` 为 true，二次打开命中缓存。
6. 对战 AI 页（难度、思考时间、悔棋）。
7. 棋局分析页（候选胜率、滚轮历史、曲线、Top 3、悬停预演、引擎状态、棋谱导入导出、30,000 次上限、后台暂停）。
8. 规则与关于页（附录文字、示意棋盘、架构图 SVG、预渲染公式）。
9. 手机适配逐页打磨。
10. 改写端到端测试，执行第 12 节的验收清单，更新 README（功能、开发命令、部署说明和 nginx 示例）。

每完成一步都在浏览器里截图检查（电脑和手机尺寸各一张），并提交一次 git（提交信息用英文、简洁描述改动；**不要添加任何 Co-Authored-By 或 AI 署名**）。

---

## 12. 验收清单

**功能**
- [ ] 四个主界面按钮进入正确的页面；返回按钮、标识点击回主界面。
- [ ] 中英切换后所有页面文字（包括规则、关于、提示、弹窗）都切换，没有遗漏的硬编码文字；刷新后回到按浏览器语言选择的默认语言。
- [ ] GitHub 图标存在；`GITHUB_URL` 为空时显示“即将开源”，填入后能跳转（新标签页打开，`rel="noopener"`）。
- [ ] 页脚 `Copyright © 2026 narrastory` 在每个页面可见。
- [ ] 对战 AI：五档难度和思考时间滑块生效；AI 单步思考不超过设定时间（含精确求解）；执白时 AI 先手；悔棋正确；强制弃权提示；终局卡片。
- [ ] 第 1 档确实容易被打败（自己手动下或写脚本用第 5 档对第 1 档，第 5 档胜率应接近 100%）；第 5 档在有 GPU 的电脑上能用到 WebGPU。
- [ ] 棋局分析：候选格显示百分比，最佳为亮绿色；精确解显示子差；滚轮、键盘、导航条都能切换历史，滚轮不会带动页面滚动；从历史中改走正确；曲线可点击跳转；Top 3 和主要变化正确；悬停预演；暂停/继续；达到 30,000 次显示“分析完成”；切到后台自动暂停；棋谱复制和导入（含非法棋谱的报错）。
- [ ] 双人对战：轮流落子、历史列表、悔棋、终局卡片；不加载引擎也能用。
- [ ] 音效：第一次交互后落子有声音，终局有和弦；界面上没有任何关闭音效的开关。
- [ ] 不使用 localStorage 或 IndexedDB 保存用户状态（可在 DevTools → Application 中检查；只允许 Cache Storage 中的引擎缓存和 sessionStorage 中防重复刷新的标记）。

**加载与缓存**
- [ ] 首次打开显示真实的下载进度（MB），完成后自动进入可用状态。
- [ ] `crossOriginIsolated === true`，引擎状态显示多线程（CPU 4 线程）。
- [ ] 第二次打开：DevTools Network 面板中 `ort/*.wasm` 和 `models/model.onnx` 来自 Service Worker 缓存，没有重新下载；断网（DevTools Offline）后刷新，引擎仍能加载。
- [ ] 修改模型文件后重新构建，旧缓存被替换。

**视觉**
- [ ] 与 example1.png、example2.png 风格一致：深色、扁平、无阴影、无 3D、绿色只用于强调。
- [ ] 6 个测试尺寸（5.5 节）都没有横向滚动、文字重叠、按钮过小；棋盘始终是正方形且完整可见。
- [ ] 翻子动画流畅（60fps），无 3D 翻转。

**质量**
- [ ] `npm run build` 无报错、无 TypeScript 错误；`npm run lint` 通过。
- [ ] `npm run test:engine` 通过；对局逻辑单元测试通过；端到端测试通过（至少覆盖：加载引擎 → 对战 AI 一整盘 → 分析页搜索与历史切换 → 双人对战一整盘 → 手机尺寸截图）。
- [ ] 浏览器控制台没有错误（onnxruntime 关于节点分配的 warning 可以忽略）。
- [ ] 除引擎运行时和模型外，首屏 JS（gzip 后）不超过 300 KB。

---

## 13. 附录：页面文字（中英文，原样使用）

### 附录 A：规则页

**中文**

> **黑白棋是什么？**
> 黑白棋又叫奥赛罗（Othello），是一种两人对弈的棋类游戏。它在 19 世纪的英国以“Reversi”的名字出现，1970 年代由日本的长谷川五郎整理成今天的规则，随后风靡世界。规则几分钟就能学会，但想下好却需要一辈子——这正是它的魅力。
>
> **怎么下？**
> 1. 棋盘有 8×8 个格子。开局时中间交叉摆着两黑两白，**黑方先走**。
> 2. 落子时，必须和自己已有的棋子一起，在横、竖或斜线上**把对方的棋子夹在中间**，中间不能有空格。
> 3. 被夹住的对方棋子**全部翻过来**，变成你的颜色。一步棋可以同时在好几个方向上翻子。
> 4. 如果没有任何地方能夹住对方，这一回合只能**跳过**，由对方继续下。
> 5. 双方都不能再下时对局结束，**棋子多的一方获胜**。
>
> **三个小技巧**
> - **角最宝贵**：占住角的棋子永远不会被翻过来。
> - **小心角旁边的格子**：在空角旁边落子，常常会把角送给对手。
> - **别急着吃子**：前期翻得多不一定好，让自己有更多地方可下才更重要。

**English**

> **What is Reversi?**
> Reversi, also known as Othello, is a two-player board game. It first appeared in 19th-century England, and in the 1970s Goro Hasegawa of Japan refined it into the rules played today. You can learn it in minutes, yet it takes a lifetime to master.
>
> **How to play**
> 1. The board has 8×8 squares. The game starts with two black and two white discs in the centre, placed diagonally. **Black moves first.**
> 2. Each move must **trap your opponent's discs** between the new disc and one of your own, in a straight line — horizontal, vertical or diagonal — with no empty squares in between.
> 3. All trapped discs **flip over** to your colour. One move can flip discs in several directions at once.
> 4. If you have no move that traps anything, you **pass** and your opponent plays again.
> 5. When neither player can move, the game ends. **The player with more discs wins.**
>
> **Three quick tips**
> - **Corners are gold**: a disc in a corner can never be flipped.
> - **Beware of squares next to an empty corner**: playing there often hands the corner to your opponent.
> - **Don't grab too many discs early**: having more moves available matters more than having more discs.

### 附录 B：关于页

**B.1 模型概况**

| | 中文 | English |
|---|---|---|
| 参数量 | 838,998 | 838,998 parameters |
| 模型文件 | 1.95 MB | 1.95 MB model file |
| 运行方式 | 所有计算都在你的设备上完成，不上传任何数据 | Everything runs on your device; nothing is uploaded |

中文说明：
> 本站的 AI 是 **Ming-Reversi**：一个只有约 84 万参数的神经网络，配合蒙特卡洛树搜索和残局精确计算。整个模型不到 2 MB，却能和经典强豪程序 Edax 的中等深度搜索打得有来有回。

English:
> The AI on this site is **Ming-Reversi**: a neural network with only about 840,000 parameters, combined with Monte Carlo tree search and exact endgame solving. The whole model is under 2 MB, yet it holds its own against the classic engine Edax at medium search depths.

**B.2 与 Edax 的对战**

中文：
> **Edax** 是由 Richard Delorme 开发的开源黑白棋程序，使用经典的 α-β 搜索和局面评估函数，是公认最强的黑白棋程序之一。测试中 Edax 使用单线程、关闭开局库、固定搜索深度；Ming-Reversi 每步搜索 400 次，剩余 14 个空格起精确计算。每个深度下 200 局（100 个随机开局，双方各执黑一次）。

English:
> **Edax**, written by Richard Delorme, is an open-source Othello program built on classic alpha-beta search and a position evaluation function, and is widely regarded as one of the strongest Othello programs. In these tests Edax ran single-threaded with its opening book off at a fixed search depth; Ming-Reversi used 400 search simulations per move and exact solving from 14 empty squares. Each depth: 200 games (100 random openings, each played with both colours).

| Edax 深度 / depth | 胜 W | 和 D | 负 L | Ming-Reversi 得分率 / score |
|---|---|---|---|---|
| 5 | 173 | 4 | 23 | 87.5% |
| 10 | 86 | 13 | 101 | 46.3% |
| 12 | 71 | 13 | 116 | 38.8% |
| 15 | 52 | 14 | 134 | 29.5% |

表下小字：
- 中文：得分率 =（胜 + 0.5 × 和）/ 局数。
- English: Score = (wins + 0.5 × draws) / games.

**B.3 模型结构**

架构流程（画成 SVG）：

```
输入 4×8×8（己方子、对方子、己方可下位置、对方可下位置）+ 6 个全局数值
   → 3×3 卷积，80 通道
   → c → l → c → a → l → c → l → c → a        （9 个积木）
   → 三个输出：落子概率（64 格） · 胜/和/负概率 + 终局子差 · 每格终局归属
```

图例：
- **c · 卷积块**（局部形状）
- **l · 棋线混合块**（沿横、竖、斜线传递信息，专为黑白棋设计）
- **a · 注意力块**（全盘远距离关系）

中文说明：
> 网络把棋盘看成 64 个格子。**卷积块**观察每个格子周围的局部形状；**棋线混合块**是专为黑白棋设计的：翻子只沿横、竖、斜线发生，所以它把棋盘拆成 4 个方向的 60 条线，在每条线内部直接交换信息；**注意力块**让任意两个格子互相“关注”，负责全盘的远距离关系。三种积木交替排列，宽度 80 个通道，一共 9 层。

English:
> The network views the board as 64 squares. **Convolution blocks** look at the local shape around each square. **Line-mixing blocks** are designed for Othello: discs only flip along rows, columns and diagonals, so the board is split into 60 lines in 4 directions and information is exchanged directly within each line. **Attention blocks** let any two squares attend to each other, capturing long-range relations across the board. The three kinds of block alternate, 80 channels wide, 9 blocks in total.

公式（LaTeX，打包时渲染成 SVG），每个公式下方配一行中英说明：

1. 卷积块
   ```latex
   y = \mathrm{ReLU}\big(\mathrm{GN}(W_1 * x)\big) + \mathrm{Linear}\big([\,\overline{y},\ \max y\,]\big),\qquad
   x' = \mathrm{ReLU}\big(x + \mathrm{GN}(W_2 * y)\big)
   ```
   中文：两次 3×3 卷积组成残差块，全盘平均值和最大值作为全局信息加回每个格子。
   English: A residual block of two 3×3 convolutions; the board-wide mean and max are added back to every square as global context.

2. 棋线混合块（沿方向 $d$ 的第 $\ell$ 条线、第 $g$ 组通道）
   ```latex
   y^{(d)}_{\ell,\,i} = \sum_{j=1}^{8} M^{(d,g)}_{ij}\; x_{\ell,\,j},\qquad
   x' = x + \mathrm{Conv}_{1\times1}\Big(\mathrm{GELU}\big[\,y^{(\text{行})}, y^{(\text{列})}, y^{(\diagup)}, y^{(\diagdown)}\big]\Big)
   ```
   （英文版把“行”“列”换成 row、col。）
   中文：每条线上的 8 个位置用一个可学习的 8×8 矩阵互相混合，四个方向的结果再融合。
   English: The 8 squares on each line are mixed by a learned 8×8 matrix; the four directions are then merged.

3. 注意力块
   ```latex
   \mathrm{Attn}(Q,K,V) = \mathrm{softmax}\!\left(\frac{QK^{\top}}{\sqrt{d}} + B_{c(i,j)}\right)V
   ```
   中文：$B_{c(i,j)}$ 是按两个格子的相对位置（行距、列距）学习的偏置，棋盘旋转或翻转后保持不变。
   English: $B_{c(i,j)}$ is a learned bias based on the relative position of two squares (row and column distance), unchanged when the board is rotated or mirrored.

4. 胜率
   ```latex
   \text{胜率} = P(\text{胜}) + \tfrac{1}{2}\,P(\text{和})
   ```
   （英文版：`\text{Win rate} = P(\text{win}) + \tfrac{1}{2}\,P(\text{draw})`）
   中文：网络直接输出胜、和、负三种结果的概率，页面上显示的胜率按此计算。
   English: The network outputs probabilities of a win, draw and loss; the win rate shown on this site is computed this way.

**B.4 搜索算法**

中文：
> 每一步，Ming-Reversi 都会用蒙特卡洛树搜索向前推演成百上千种变化：神经网络告诉它哪些着法值得看、局面对谁有利，搜索再把这些判断组合起来，选出最好的一手。当棋盘上只剩十几个空格时，它会直接算尽所有变化，找出确定的最优解。

English:
> On every move, Ming-Reversi uses Monte Carlo tree search to look ahead through hundreds or thousands of variations: the neural network suggests which moves are worth exploring and who is ahead, and the search combines those judgements to pick the best move. When only a dozen or so empty squares remain, it calculates every possibility exactly to find the proven best move.

**B.5 致谢与开源**

- 中文：感谢 [Edax](https://github.com/abulmo/edax-reversi)（Richard Delorme）作为对战基准；部分训练数据来自 [Egaroucid](https://www.egaroucid.nyanyan.dev/) 公开的对局数据。
- English: Thanks to [Edax](https://github.com/abulmo/edax-reversi) (Richard Delorme) for serving as the benchmark; part of the training data comes from game records published by [Egaroucid](https://www.egaroucid.nyanyan.dev/).
- 开源地址 / Source code：`GITHUB_URL`（为空时显示“即将开源 / Coming soon”）。

### 附录 C：界面文案对照（主要部分，其余由你按同样语气补全）

| 键 | 中文 | English |
|---|---|---|
| site.name | 黑白棋在线对弈平台 | Reversi Online |
| site.tagline | 在浏览器里与 AI 对弈，所有计算都在你的设备上完成 | Play against AI in your browser — everything runs on your device |
| home.ai | 对战 AI | Play vs AI |
| home.ai.desc | 挑战五个难度 | Five difficulty levels |
| home.analysis | 棋局分析 | Analysis |
| home.analysis.desc | 实时评估每一步 | Live evaluation of every move |
| home.pvp | 双人对战 | Two Players |
| home.pvp.desc | 和朋友轮流落子 | Take turns with a friend |
| home.learn | 规则与关于 | Rules & About |
| home.learn.desc | 三分钟学会黑白棋 | Learn Reversi in three minutes |
| common.back | 返回 | Back |
| common.newGame | 重新开始 | New game |
| common.undo | 悔棋 | Undo |
| common.black / white | 黑方 / 白方 | Black / White |
| common.toMove | {{side}}行棋 | {{side}} to move |
| common.pass | {{side}}无子可下，跳过一手 | {{side}} has no moves and passes |
| ai.youPlay | 你执 | You play |
| ai.black / ai.white | 执黑（先手） / 执白（后手） | Black (first) / White (second) |
| ai.strength | AI 强度 | AI strength |
| ai.maxTime | AI 最长思考时间 | Max AI thinking time |
| ai.maxTime.desc | AI 每步最多思考的时间 | The longest the AI may think per move |
| ai.seconds | {{n}} 秒 | {{n}} s |
| ai.thinking | AI 思考中 | AI is thinking |
| ai.restartConfirm | 重新开始一局？ | Start a new game? |
| over.youWin / youLose / draw | 你赢了！ / 你输了 / 平局 | You win! / You lose / Draw |
| over.blackWins / whiteWins | 黑方获胜 / 白方获胜 | Black wins / White wins |
| over.again / view | 再来一局 / 查看棋盘 | Play again / View board |
| analysis.winrate | 胜率 | Win rate |
| analysis.trend | 局势 | Trend |
| analysis.candidates | 候选着法 | Candidate moves |
| analysis.engine | 引擎状态 | Engine |
| analysis.running / done / paused | 分析中 / 分析完成 / 已暂停 | Analysing / Done / Paused |
| analysis.searches | {{n}} 次 | {{n}} searches |
| analysis.speed | {{n}} 次/秒 | {{n}}/s |
| analysis.exactWin / exactLoss / exactDraw | 必胜 / 必败 / 和棋 | Win / Loss / Draw |
| analysis.moves | 棋谱 | Moves |
| analysis.copy / copied / import | 复制棋谱 / 已复制 / 导入棋谱 | Copy moves / Copied / Import |
| analysis.importError | 第 {{n}} 手不合法 | Move {{n}} is illegal |
| analysis.reset | 新局面 | New position |
| loader.title | 正在加载 Ming-Reversi 引擎 | Loading the Ming-Reversi engine |
| loader.note | 模型仅约 2 MB · 只有第一次需要下载，之后打开秒进 | The model is only about 2 MB · downloaded once, instant afterwards |
| loader.starting | 正在启动引擎… | Starting the engine… |
| loader.ready | 引擎已就绪 | Engine ready |
| loader.failed / retry | 引擎加载失败 / 重试 | Failed to load the engine / Retry |
| backend.gpu | WebGPU + CPU {{n}} 线程 | WebGPU + CPU ×{{n}} |
| backend.cpu | CPU {{n}} 线程 | CPU ×{{n}} |
| github.soon | 即将开源 | Coming soon |
| learn.rules / about | 规则 / 关于 | Rules / About |
| learn.playNow | 去和 AI 下一盘 | Play a game against the AI |
| footer | Copyright © 2026 narrastory | Copyright © 2026 narrastory |
