# 交接文档：棋室大厅改版

> **给执行者（Codex）**：这份文档是完整的设计规格，所有审美层面的决定都已经确定，并写成了具体的文案、尺寸、颜色和交互。请**准确实现**，不要自行“优化”视觉。
> 视觉参照：`docs/mockups/hub-mockup.html`（用浏览器直接打开；把鼠标悬停在卡片上可以看到交互效果）。**视觉稿与本文冲突时，以本文为准**。第 9 节列出了两者的差异。
> 标注 **【必须】** 的条目不要改变做法；标注 **【建议】** 的条目给出了推荐做法，可以按代码实际情况调整，但最终效果要一致。
> 范围：只考虑桌面横屏（1280×720 到 1920×1080），但不能破坏现有的窄屏布局（`hub.css` 中 `max-width: 760px` 的规则）。
> 提交信息里不要加任何 AI 工具署名。

---

## 0. 目标

现在的大厅只回答了“这里有哪四种棋”，没有回答“这个网站有什么不同”。改版要让第一次来的人在首屏读到三件事：

1. 这里的对手是**很小的模型**（四个加起来约 590 万参数）；
2. 模型**完全在本机运行**，没有服务器，棋局不会被上传；
3. AI 会**告诉你它怎么想**（候选着法和得分）。

**设计原则（遇到本文没写到的细节时，按这几条判断）**

- 氛围来自**真实的数据和真实的 AI 输出**，不靠装饰。不加光晕、渐变、电路纹、粒子、打字机效果等“科技感”元素。
- 只用现有的设计变量（`src/styles/globals.css` 的 `:root`）：`--navy` `--rule` `--ivory` `--ink` `--mist` `--mist-2` `--brass` `--brass-ink`，字号 `--step--1`～`--step-4`，字体 `--serif` / `--font`。**不要引入新的颜色值。**
- 金色（`--brass`）只用于两处：主张句中的「小模型」，以及鼠标悬停时 AI 的输出（最佳着法标注、参数条、推荐语）。
- 页面上的每一个数字都要**从数据计算出来**，不在文案里写死。

---

## 1. 涉及的文件

| 文件 | 改动 |
|---|---|
| `src/pages/GameHub.tsx` | 首屏、卡片模型信息、AI 标注 |
| `src/styles/hub.css` | 样式 |
| `src/config.ts` | 给 `GAME_ENGINES` 加模型文件大小 |
| `src/pages/hub-samples.ts`（新增） | 四个示例局面的棋谱，`GameHub.tsx` 和生成脚本共用 |
| `scripts/gen-hub-marks.ts`（新增） | 用真实引擎预先计算示例局面的候选着法 |
| `src/generated/hub-marks.json`（新增，生成后提交） | 预先计算的结果 |
| `src/i18n/games.ts` | `zhGames.hub` / `enGames.hub` 新增文案 |
| `src/components/layout/AppShell.tsx` | 大厅页脚加开源说明 |
| `src/gomoku/GomokuBoard.tsx`、`src/xiangqi/XiangqiBoard.tsx`、`src/quoridor/QuoridorBoard.tsx` | 视需要做小改动，让缩略图可以显示标注（见 5.3） |
| `scripts/e2e-shell.ts`、`scripts/e2e-layout.ts`、`scripts/test-game.ts` | 补充测试 |
| `package.json` | 新增脚本 `gen:hub-marks` |

---

## 2. 数据【必须】

### 2.1 模型数据集中放在 `config.ts`

`GAME_ENGINES` 的每一项增加 `bytes`（ONNX 文件的字节数）：

| 棋种 | 文件 | bytes | parameters（已有） |
|---|---|---|---|
| reversi | `public/models/ming-reversi-h1.onnx` | 1,948,267 | 838,998 |
| gomoku | `public/models/ming-gomoku-v1.onnx` | 6,689,057 | 1,490,700 |
| xiangqi | `public/models/ming-xiangqi-v1.onnx` | 11,983,558 | 2,937,527 |
| quoridor | `public/models/ming-quoridor-v1.onnx` | 3,082,209 | 631,010 |

- 如果 `scripts/gen-manifest.mjs` 生成的 `engine-manifest.json` 里已经有文件大小，优先从那里读，不要重复维护。否则就用上表的常量，并在 `scripts/test-game.ts` 里加一条测试：断言常量等于 `fs.statSync(public/models/...).size`。
- **【建议】** 顺手把 `XIANGQI_MODEL_SIZE_MB`、`QUORIDOR_MODEL_SIZE_MB`，以及 `games.ts` 里五子棋加载提示中写死的 `6.69`，都改成从 `bytes` 计算，保证全站只有一个数据来源。

### 2.2 派生数字的计算方式

| 显示位置 | 计算 | 中文结果 | 英文结果 |
|---|---|---|---|
| 首屏：模型数 | `Object.keys(GAME_ENGINES).length` | 4 | 4 |
| 首屏：总参数 | Σ parameters，用 `Intl.NumberFormat(lang, { notation: 'compact', maximumSignificantDigits: 2 })` | 590万 | 5.9M |
| 首屏：模型文件合计 | Σ bytes ÷ 1e6，四舍五入到整数 | 24 MB | 24 MB |
| 首屏：参照倍数 | 7e9 ÷ Σ parameters，四舍五入到百位，千分位格式化 | 1,200 | 1,200 |
| 卡片：参数量 | 用 `Intl.NumberFormat(lang, { notation: 'compact', maximumSignificantDigits: 3 })` | 83.9万 / 149万 / 294万 / 63.1万 | 839K / 1.49M / 2.94M / 631K |
| 卡片：文件大小 | bytes ÷ 1e6，固定 1 位小数 | 1.9 / 6.7 / 12.0 / 3.1 MB | 同左 |
| 卡片：参数条宽度 | parameters ÷ max(parameters) × 100% | 28.6% / 50.7% / 100% / 21.5% | 同左 |

**首屏大数字的单位拆分**：「590万」「5.9M」「24MB」中，数字部分用大号，单位部分（「万」「M」「MB」）用小号（见 4.2）。用 `Intl.NumberFormat.prototype.formatToParts` 把 `compact` 部分拆出来，不要自己拼接“万”字。

---

## 3. 页面结构

```
┌ 顶栏（不变：品牌、音效、English、GitHub）──────────────────────────┐
│                                                                    │
│  棋室                                              ← h1，不变       │
│  四个小模型，在你的浏览器里下棋。                   ← 主张句         │
│  每个模型只为一种棋训练。没有服务器，每一步都在你的设备上算出来。     │
│ ─────────────────────────────────────────────────────────────────  │
│  4          │ 590万       │ 24MB        │ 0                         │
│  个模型，…   │ 参数，…      │ 模型文件合计 │ 次上传，…                 │
│ ─────────────────────────────────────────────────────────────────  │
│  作为参照：一个 70 亿参数的语言模型，大约是这四个加起来的 1,200 倍。   │
│                                                                    │
│ ───────────────────────────      ───────────────────────────       │
│ [棋盘] 黑白棋              ↗     [棋盘] 五子棋              ↗       │
│        8 × 8 · 翻转棋子…                15 × 15 · …                │
│        对战 AI · 棋局分析 · 双人对战     …                          │
│        Ming-Reversi h1 · 83.9万参数 · 1.9 MB                       │
│        ▬▬▬▬───────────────────── ← 参数条                          │
│        黑方走 · AI 推荐 c4        ← AI 推荐语                      │
│ ───────────────────────────      ───────────────────────────       │
│ [棋盘] 中国象棋 …                [棋盘] 步步为营 …                  │
│                                                                    │
├ 页脚：Copyright · MIT 许可证          模型、训练代码和网页全部开源 · github… ┤
```

---

## 4. 首屏【必须】

### 4.1 文案

新增到 `zhGames.hub` / `enGames.hub`：

| key | 中文 | English |
|---|---|---|
| `thesis` | 四个`<em>`小模型`</em>`，在你的浏览器里下棋。 | Four `<em>`small models`</em>` playing board games in your browser. |
| `sub` | 每个模型只为一种棋训练。没有服务器，每一步都在你的设备上算出来。 | Each model is trained for a single game. There is no server, and every move is computed on your device. |
| `figModels` | 个模型，各学一种棋 | models, one per game |
| `figParams` | 参数，四个加起来 | parameters in total |
| `figSize` | 模型文件合计 | of model files in total |
| `figUploads` | 次上传，棋局只留在本机 | uploads; your games stay on this device |
| `scaleNote` | 作为参照：一个 70 亿参数的语言模型，大约是这四个加起来的 `<b>`{{ratio}} 倍`</b>`。 | For scale, a 7-billion-parameter language model is about `<b>`{{ratio}} times`</b>` the size of all four combined. |

- `thesis` 和 `scaleNote` 用 react-i18next 的 `<Trans>` 渲染，`components={{ em: <em />, b: <b /> }}`。
- `h1` 仍为 `hub.name`（「棋室」/ "Board Game Room"）。`scripts/e2e-shell.ts` 依赖这个标题，不要改。

### 4.2 样式

| 元素 | 规格 |
|---|---|
| 容器 | 沿用 `.game-hub`（宽度 `min(1080px, 100%)`）。首屏是 `h1` 之后的一个 `<section className="hub-hero">` |
| `h1` | 不变；下边距从 22px 改为 0（间距由主张句的上边距控制） |
| 主张句 `.hub-thesis`（`<p>`） | 上边距 22px；字体 `'Noto Serif SC', var(--serif)`，字重 500；字号 `clamp(22px, 2.6vw, 30px)`；行高 1.4；颜色 `--ivory`；`max-width: 22em`；`text-wrap: balance`。`<em>` 不加斜体（`font-style: normal`），颜色 `--brass` |
| 副标题 `.hub-sub` | 上边距 12px；字号 `--step-1`；颜色 `--mist`；`max-width: 40em`；`text-wrap: pretty` |
| 数字行 `.hub-figures` | 上边距 36px；`display: grid; grid-template-columns: repeat(4, minmax(0, 1fr))`；上下各一条 1px `--rule` 线；**不加背景、圆角或阴影** |
| 数字格 | 内边距 `18px 0 16px`；从第 2 格起：左侧 1px `--rule` 竖线，左内边距 24px；内部纵向排列，间距 2px |
| 大数字 | 字体 `--font`（Jost）；字重 300；字号 `clamp(34px, 4vw, var(--step-4))`；行高 1；`letter-spacing: -.01em`；`font-variant-numeric: tabular-nums`；颜色 `--ivory` |
| 单位（万 / M / MB） | `<small>`：字号 `.42em`，字重 400，颜色 `--mist`，左边距 4px |
| 数字说明 | 字号 `--step--1`；颜色 `--mist-2`；`letter-spacing: .04em` |
| 参照句 `.hub-scale` | 上边距 12px；字号 `--step--1`；颜色 `--mist-2`；`<b>` 颜色 `--mist`、字重 500 |
| 卡片区 | `.game-entries` 上边距 40px |

**矮屏幕**（`@media (min-width: 761px) and (max-height: 800px)`）：主张句上边距改为 14px，数字行上边距改为 24px，大数字字号改为 34px，卡片区上边距改为 28px。

**窄屏幕**（`max-width: 760px`，只需不破坏）：数字行改为 2×2；第 3 格去掉左竖线和左内边距，第 3、4 格加上边线。

### 4.3 首屏验收

- 1440×900：首屏数字行和第一行卡片的缩略棋盘**完整可见**，不需要滚动。
- 1280×720：第一行卡片的缩略棋盘**完整可见**（在 `e2e-layout.ts` 中断言：第一张 `.game-entry .entry-board` 的 `boundingBox` 底边 ≤ 720）。
- 第二行卡片可以在首屏以下，页面允许纵向滚动。

---

## 5. 卡片

### 5.1 缩略棋盘尺寸【必须】

现在 `--preview-size` 跟视口高度绑定（`calc((100dvh - 356px) / 2)`），目的是让四张卡片挤进一屏。加了首屏之后不再追求一屏放下，改为：

```css
--preview-size: clamp(160px, 16vw, 226px);
```

窄屏规则（`--preview-size: 120px`）保持不变。象棋缩略图宽度仍为 `× .9`。

### 5.2 模型信息块【必须】

在 `.entry-caption` 中、`entry-modes` 那一行之后，加一个跨两列的块 `.entry-model`：

```
Ming-Reversi h1 · 83.9万参数 · 1.9 MB      ← .entry-model-id
▬▬▬▬▬──────────────────────────────        ← .entry-param-bar
黑方走 · AI 推荐 c4                         ← .entry-ai-pick
```

| 元素 | 规格 |
|---|---|
| `.entry-model` | `grid-column: 1 / -1`；上边距 14px；纵向排列，间距 6px |
| `.entry-model-id` | `display: flex; flex-wrap: wrap; gap: 4px 10px`；字号 `--step--1`；颜色 `--mist`；tabular 数字 |
| 模型名 | 取 `GAME_ENGINES[game].name`；颜色 `--ivory`；`letter-spacing: .03em`；用 `<span>`，**不要用 `<code>` 或等宽字体** |
| 分隔符「·」 | 颜色 `--mist-2` |
| 参数量 | 新增 key `hub.params`：「{{n}}参数」/ "{{n}} parameters"（中文不加空格，因为 `compact` 输出的「83.9万」后面直接接「参数」） |
| 文件大小 | 新增 key `hub.size`：「{{n}} MB」/ "{{n}} MB" |
| `.entry-param-bar` | 高 3px；背景 `--rule`；圆角 2px；`overflow: hidden`；`title` = `hub.barTitle`：「参数量，以四个模型中最大的为满格」/ "Parameter count, relative to the largest of the four" |
| 参数条填充 | 一个 `<i>`，宽度按 2.2 节计算；高 100%；圆角 2px；颜色 `--mist-2`；`transition: background .25s` |
| `.entry-ai-pick` | 字号 `--step--1`；颜色 `--mist-2`；`min-height: 1.6em`；`transition: color .2s`；内容见 5.4 |

**悬停 / 聚焦状态**（`.game-entry:hover` 和 `.game-entry:focus-visible`）：参数条填充和 `.entry-ai-pick` 都变为 `--brass`。已有的「上边线变金色」和「缩略图上移 3px」保持不变。

### 5.3 缩略棋盘上的 AI 标注【必须】

**行为**

- 每张卡片的缩略棋盘上都画出 AI 对该局面的候选着法标注。
- **静止状态下隐藏**（`opacity: 0`）。鼠标悬停或键盘聚焦卡片时，按排名依次淡入：最佳着法先出现，之后每个间隔 90ms，每个淡入 250ms。
- 象棋的最佳着法还要画一条箭头，与最佳着法的标签同时出现。
- 不支持悬停的设备（`@media (hover: none)`）：标注**始终显示**，不做动画。
- `prefers-reduced-motion: reduce`：去掉过渡，悬停时直接全部显示。
- 缩略图容器已经是 `aria-hidden="true"`，保持不变；标注对读屏用户的意义由 `.entry-ai-pick` 的文字承担。

**外观**：与各棋种分析页的标注**完全一致**（同样的标签形状、颜色，最佳着法用金色）。直接复用各棋盘组件已有的 `marks` / `arrows` 渲染：

| 棋种 | 渲染方式 |
|---|---|
| 黑白棋 | 大厅用的是自绘的 `.reversi-sample`，不是 `Board` 组件。在格子里加标签，样式照搬 `Board.tsx` 中候选标注的样式（含 best 的金色描边） |
| 五子棋 | `GomokuBoard` 的 `marks` 属性 |
| 象棋 | `XiangqiBoard` 的 `marks` 和 `arrows` 属性 |
| 步步为营 | `QuoridorBoard` 的 `marks` 属性（标签带 `%`，与上一轮打磨计划 3.3 保持一致） |

**需要检查的组件限制**：

- `compact` 模式下，这些组件可能不渲染 `marks`，或者标签尺寸是按大棋盘设计的。如有需要，只做最小改动让它们渲染，**不要改变分析页的外观**。
- 在 226px 和 160px 两种尺寸下截图检查：标签文字的实际像素高度 **≥ 9px**，不被裁切。五子棋的标签可以超出单个格子的宽度（药丸形状，与视觉稿一致）。
- 依次淡入需要每个标注有顺序索引。**【建议】** 给标注元素加 `style={{ '--i': index }}` 或 `data-rank`，由 `hub.css` 计算 `transition-delay: calc(var(--i) * 90ms)`。如果组件不方便透传，也可以在 `hub.css` 里用 `:nth-child` 实现，前提是 DOM 顺序与排名一致。
- 所有隐藏 / 显示规则都写在 `hub.css` 里，并限定在 `.game-entry` 作用域下，**不能影响分析页**。

### 5.4 AI 推荐语【必须】

新增 key `hub.aiPick`：「{{side}}走 · AI 推荐 {{move}}」/ "{{side}} to move · AI suggests {{move}}"。

- `side`：示例局面中轮到走棋的一方，用各棋种已有的名称 key（黑方 / 白方 / 红方）；
- `move`：最佳着法，格式与该棋种**分析页候选列表里的写法完全一致**：
  - 黑白棋 `squareName`，例如 `c4`；
  - 五子棋落点名，例如 `G6`；
  - 象棋用 `formatMove(position, move, language)`，中文是「马八进七」这类写法，英文按现有逻辑；
  - 步步为营与候选列表一致，例如 `b3` 或 `f6 横`。
- 这一行**静止时就显示**（颜色 `--mist-2`），悬停时变金色。

### 5.5 卡片的可访问名称【必须】

卡片 `<Link>` 加 `aria-label={t('hub.' + game)}`（只读棋种名称），并用 `aria-describedby` 指向一个包含「简介 + 模型信息 + AI 推荐语」的元素 id，避免读屏时把所有文字连成一长串链接名。改完后检查 `scripts/e2e-*.ts` 中按名称查找卡片链接的地方是否仍然通过。

---

## 6. 预先计算候选着法【必须】

### 6.1 示例局面集中管理

把 `GameHub.tsx` 顶部的四段棋谱移到新文件 `src/pages/hub-samples.ts` 并导出：

```ts
export const HUB_SAMPLES = {
  reversi: 'd3c3f5d2d1e3b2g6f4d6c5f3g3c2f6e2c7g5h4h3',
  gomoku: 'H8 I9 I8 J8 G7 I7 H7 G9 H9 K8 G8 F8 F7 I6 H6 H5',
  xiangqi: 'h2e2 h9g7 h0g2 i9h9 i0h0 g6g5 h0h6 b9c7',
  quoridor: 'e8 e2 e6h d2 e5v f3v e3h d5v e7h d4h c3h b5v f8 c2 g8 b2 g7',
} as const;
```

`GameHub.tsx` 和生成脚本都从这里读取。

### 6.2 生成脚本 `scripts/gen-hub-marks.ts`

- 参照 `scripts/bench-xiangqi.ts` 的做法：启动 Vite 开发服务器，用 playwright-core 打开本机 Chrome，在 `page.evaluate` 里动态 `import()` 源码模块来运行各棋种的引擎。
- 对每个示例局面，用**与分析页相同的搜索入口和参数**运行一次分析，搜索次数取该棋种分析页的默认目标次数（在各自的 `Pages.tsx` / `usePositionAnalysis.ts` 中查找）。
- 强制使用 CPU 后端（不用 WebGPU），保证结果尽量可复现。
- 候选着法的排序与分析页相同（按搜索次数）。取前 N 个，并**过滤掉搜索次数不到第一名 5% 的着法**：

| 棋种 | N | 额外 |
|---|---|---|
| 黑白棋 | 4 | — |
| 五子棋 | 4 | — |
| 象棋 | 3 | 最佳着法加箭头 |
| 步步为营 | 3 | — |

- 标签文本用分析页现成的格式化函数生成（黑白棋 `candidateLabel`，五子棋 `formatExpectedScore`，象棋 `candidateScore`，步步为营的标签格式），**不要另写格式化逻辑**。
- 输出 `src/generated/hub-marks.json`，结构如下：

  ```json
  {
    "generatedAt": "2026-12-01",
    "reversi": {
      "record": "d3c3…h3",
      "toMove": "black",
      "best": 26,
      "marks": [{ "move": 26, "label": "57%", "rank": 0 }, …]
    },
    …
  }
  ```

  - `move` 使用各棋种引擎内部的着法编码（就是各棋盘组件 `marks` 属性需要的那个值）；
  - `rank` 从 0 开始，0 是最佳着法；
  - 标签文本里的百分数与语言无关，直接存字符串即可。如果某个格式化函数依赖语言，存数值，在渲染时再格式化。
- `package.json` 新增 `"gen:hub-marks": "tsx scripts/gen-hub-marks.ts"`。生成的 JSON **提交到仓库**，不在 `build` 时运行。

### 6.3 一致性测试

在 `scripts/test-game.ts` 中增加：

- `hub-marks.json` 中每个棋种的 `record` 与 `HUB_SAMPLES` 完全相同（防止改了示例局面却忘了重新生成）；
- 每个 `move` 在该局面下都是合法着法，`best` 等于 `rank` 为 0 的那一项；
- `toMove` 与按棋谱复盘后轮到的一方一致。

---

## 7. 页脚【必须】

只在大厅页面（没有当前棋种的情况）的页脚右侧显示：

```
模型、训练代码和网页全部开源 · github.com/narrastory/ming-board-game-room
```

- 新增 key `hub.openSource`：「模型、训练代码和网页全部开源」/ "Models, training code and this site are open source"；
- 链接复用 `GITHUB_URL` 和棋种页面页脚中已有的链接样式；
- 分隔符「·」用 `--mist-2`；
- 各棋种页面的页脚（引擎名、参数量、GitHub）保持不变。

---

## 8. 测试与验收

### 8.1 自动测试

| 文件 | 断言 |
|---|---|
| `scripts/test-game.ts` | 2.1 的文件大小测试（如采用常量）；6.3 的一致性测试 |
| `scripts/e2e-shell.ts` | 中英文大厅都显示主张句；四个数字依次为 `4`、`590万`/`5.9M`、`24`、`0`；参照句中包含 `1,200`；四张卡片都有模型名和 AI 推荐语 |
| `scripts/e2e-shell.ts` | 在 1440×900 下：静止时第一张卡片的标注元素 `opacity` 为 0；`hover` 该卡片并等待 600ms 后，所有标注的 `opacity` 为 1。在 `reducedMotion: 'reduce'` 的页面中，`hover` 后立即为 1 |
| `scripts/e2e-layout.ts` | 4.3 的首屏断言（1280×720、1440×900、1920×1080） |

`npm run lint`、`npm run test:game`、`npm run test:e2e` 必须全部通过。

### 8.2 截图自查清单

在 1440×900 和 1280×720 下，中英文各截一张静止状态的图，再截一张悬停在象棋卡片上的图，逐条核对：

- [ ] 页面没有新的颜色值；金色只出现在「小模型」，以及悬停卡片的标注、参数条和推荐语上
- [ ] 数字行是“线框”样式，没有卡片背景、圆角或阴影
- [ ] 「590万」「24MB」的单位比数字小，颜色更浅
- [ ] 四张卡片的模型信息块左边缘对齐、行距一致
- [ ] 参数条长度明显不同：象棋满格，步步为营最短
- [ ] 悬停时标注依次出现，最佳着法为金色，象棋有箭头
- [ ] 标签文字清晰，没有被裁切
- [ ] 英文界面没有文字溢出或重叠（英文文案普遍更长，特别检查数字说明和推荐语）
- [ ] 390×844 抽查：没有横向滚动，数字行为 2×2

---

## 9. 与视觉稿的差异（以本文为准）

| 视觉稿 | 本文 | 原因 |
|---|---|---|
| 副标题「每个模型都从零训练」 | 「每个模型只为一种棋训练」 | 五子棋用 KataGo 蒸馏数据预训练，象棋用 Px0Data 训练，并非都从零自对弈 |
| 「24 MB · 全部下载量，之后离线可用」 | 「24 MB · 模型文件合计」 | 首次使用还需下载 onnxruntime 的 wasm（约 14.5 MB，使用 WebGPU 时更大），24 MB 不是全部下载量；离线缓存是按棋种在首次使用后才建立的 |
| 棋盘上的百分比 | 由 `gen-hub-marks.ts` 用真实引擎计算 | 视觉稿里是示意数字 |
| 推荐语写法各不相同（「AI 在 4 个落点中挑出了…」等） | 统一为「{{side}}走 · AI 推荐 {{move}}」 | 同一个概念在四张卡片上用同一种句式，并且内容可以由数据生成 |
| 模型名使用等宽风格的 `<code>` | 普通 `<span>`，加一点字距 | 站内没有等宽字体，不要引入新字体 |
| 参数量写成「84 万」 | 由 `Intl` compact 格式化，例如「83.9万」 | 数字从数据计算，不手写近似值 |
| 顶部的“视觉稿”说明条、顶栏的占位图标 | 不实现 | 只属于视觉稿 |

## 10. 不做

- 不在大厅加载任何模型，也不做实时 AI 自对弈演示（会占用 CPU，并分散用户选择棋种的注意力）。
- 不加入任何装饰性的“AI 视觉元素”（光晕、粒子、网格背景、打字机动画等）。
- 不改变各棋种首页、对弈页、分析页。
