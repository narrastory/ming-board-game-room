# 交接文档：棋室 WebUI 最后一轮体验打磨

> **给执行者（Codex）**：本文档是一份完整的设计规格，审美层面的决定都已经做好，并写成了具体的文案、尺寸和颜色。
> 你需要做的是把它们**准确地实现**。凡是写了具体值的地方（文案、像素、颜色变量、顺序），请照做，不要自行“优化”。
> 标注 **【必须】** 的条目不要改动方向；标注 **【建议】** 的条目给出了推荐做法，可以按代码实际情况调整实现方式，但最终效果要一致。
> 标注 **【待确认】** 的条目**不要执行**，等项目负责人决定后再做。
>
> 范围：**只考虑桌面横屏**（1280×720 到 1920×1080）。不要为手机或竖屏做任何新设计，但也不要破坏现有的窄屏布局（`play.css` 里 `max-width: 760px` 的媒体查询）。

---

## 0. 先读：项目约定

- 项目目录：`board-game-webui/`（React 19 + Vite + TypeScript，i18next 双语）。
- 四款棋：黑白棋（`src/pages/*`、`src/components/*`、`src/game/*`）、五子棋（`src/gomoku/`）、中国象棋（`src/xiangqi/`）、步步为营（`src/quoridor/`）。五子棋、象棋、步步为营的对弈/双人/分析三种模式都写在各自的 `Pages.tsx` 里，通过 `mode` 区分。
- 文案：
  - 黑白棋和通用文案在 `src/i18n/zh.ts` / `src/i18n/en.ts`；
  - 其他三款棋在 `src/i18n/games.ts`（`zhGames` / `enGames` 两个对象）；
  - 规则与关于页在 `src/i18n/*-learn.ts` 和 `learn-content.ts`。
  - **【必须】每改一条中文，同时改对应的英文。** 本文给出的英文就是最终文案。
- 设计变量在 `src/styles/globals.css` 的 `:root` 中：`--navy` `--navy-2` `--rule` `--ivory` `--ink` `--mist` `--mist-2` `--brass` `--brass-ink` `--alarm`，字号 `--step--1`（13px）到 `--step-4`（52px）。
  - **【必须】不要引入新的颜色值或字号**，一律使用这些变量。本文提到“金色”即 `--brass`，“次要文字”即 `--mist`，“最弱文字/坐标色”即 `--mist-2`，“分隔线”即 `--rule`。
- 图标统一用 `lucide-react`，尺寸跟随现有按钮（按钮内 15–16px，独立图标按钮 18px）。
- 现有测试：`npm run test:game`（逻辑）、`npm run test:e2e`（会先 build，再用本机 Chrome 跑 `scripts/e2e*.ts`）。**【必须】全部保持通过**；本文要求的新行为需要补充 e2e 断言（每节的“验收”里写了要测什么）。
- 自查截图：可参考 `scripts/shoot.ts`，在 1440×900、`locale: 'zh-CN'` 下截图，逐页对照本文的“验收”。
- 提交信息里不要加任何 AI 工具署名（项目负责人的要求）。

### 0.1 设计原则（遇到本文没写到的细节时，按这几条判断）

1. **棋盘是主角。** 右栏的任何新增元素都不能比棋盘上的信息更显眼。
2. **金色只给“此刻最该做的那一件事”。** 同一屏里最多一个金色实心按钮（`.btn.primary`）。
3. **同一个概念，四款棋用同一个词、同一个位置、同一种样式。**
4. **不为了填满空间而放内容。** 没有数据时就收起，或者用一行灰字说明，不留空的图表和进度条。
5. **说用户的话。** 界面上不出现“访问”“平滑”“估算点”之类的工程用语。

---

## 1. 执行顺序总览

| 阶段 | 内容 | 预估改动量 |
|---|---|---|
| **P1** | 文案与术语统一（第 2 节） | 小，主要是 i18n |
| **P2** | 分析区：候选着法排序可视化、空状态、信息顺序（第 3 节） | 中 |
| **P3** | 对弈页：状态行、主按钮、设置区收起、象棋高级选项（第 4 节） | 中 |
| **P4** | 终局「复盘本局」（第 5 节） | 中 |
| **P5** | 声音：开关、终局音区分（第 6 节） | 小 |
| **P6** | 一致性与细节：布局对齐、步步为营提示、翻转按钮、快捷键提示、PV 全文（第 7 节） | 小到中 |
| **P7** | 分析页试走（第 8 节） | 中 |
| — | 待确认 / 不做的事项（第 9 节） | — |

每完成一个阶段，跑一次 `npm run lint`、`npm run test:game`、`npm run test:e2e`，并截图自查后再进入下一阶段。

---

## 2. P1 · 文案与术语统一

### 2.1 「胜率」改成「得分」【必须】

**问题**：黑白棋、五子棋、象棋的百分比是 `(1 + v) / 2`，也就是**和棋算半分**的期望得分，但标题写的是「胜率」，下面的注释又写「和棋按半胜计」，两者自相矛盾。步步为营**没有和棋**，所以那里的「胜率」是准确的，保持不变。

**改动**：

1. `ScorePanel`（`src/components/AnalysisSections.tsx`）现在写死了 `t('analysis.winrate')`。增加一个可选的 `title` 属性（i18n key，默认值为 `'analysis.score'`），步步为营传入 `'analysis.winrate'`。
2. 新增和修改以下文案：

| key | 中文 | English |
|---|---|---|
| `analysis.score`（新增） | 预期得分 | Expected score |
| `analysis.winrate`（保留，仅步步为营使用） | 胜率 | Win rate |
| `analysis.trendTitle`（黑白棋） | 黑方得分走势 | Black's score by move |
| `gomoku.trendTitle`（新增，五子棋的 `TrendPanel` 改传这个 key） | 黑方得分走势 | Black's score by move |
| `gomoku.candidateScore` | {{side}}各着法得分 | {{side}}'s score for each move |
| `gomoku.drawHalf` | 胜得 1 分，和得 0.5 分。 | A win scores 1, a draw 0.5. |
| `xiangqi.drawHalf` | 胜得 1 分，和得 0.5 分。 | A win scores 1, a draw 0.5. |
| `home.analysisDesc` | 自由摆棋，AI 实时评估每一步 | Set up any position; the AI evaluates every move |

3. 黑白棋分析页的得分区目前**没有**解释半分的注释。在 `WinBar` 中，当没有 `verdict`（即不是已证实结果、也不是空状态）时，把 `note` 设为新增的 `analysis.drawHalf`：「胜得 1 分，和得 0.5 分。」/「A win scores 1, a draw 0.5.」
4. 象棋得分区三段的标签已经是「红方 / 和 / 黑方」，**保持不变**，只改标题。
5. 对应的 `aria-label`（例如 `WinBar` 里拼出的 `黑方 41%, 白方 59%`）不需要改。

**验收**：四款棋的分析页，得分区标题分别是「预期得分」「预期得分」「预期得分」「胜率」；注释文字与标题含义一致；英文界面同样如此。

### 2.2 措辞对照表【必须】

| 位置 | key | 现有中文 | 新中文 | 新英文 |
|---|---|---|---|---|
| 黑白棋棋谱表 | `moves.passNote` | （对方弃权） | （对方无子可下） | (opponent passes) |
| 对弈设置 | `ai.maxTime` | AI 最长思考时间 | 每步思考上限 | Time per move |
| 对弈设置 | `ai.maxTimeDesc` | AI 每步最多思考的时间 | AI 每一步最多想这么久，局面简单时会更快落子 | The AI never thinks longer than this, and moves sooner when the position is simple |
| 导入弹窗 | `analysis.importLabel` | 棋谱字符串 | 粘贴棋谱 | Paste a game record |
| 分析：显示旧结果 | `analysis.previousScore` | 暂显示第 {{n}} 手的分析结果 | 正在分析第 {{current}} 手 · 先显示第 {{n}} 手的结果 | Analysing move {{current}} · showing move {{n}} for now |
| 分析：旧候选 | `analysis.previousCandidates` | 第 {{n}} 手的候选 | 第 {{n}} 手的候选 | From move {{n}} |
| 分析：趋势注释 | `analysis.trendNote` | 估算点按相邻三手平滑，已证实的结果保留原值。 | 曲线做了平滑处理；点击某一手可看原始数值。 | The curve is smoothed; click a move to see its exact value. |
| 五子棋候选次数 | `gomoku.visits` | {{n}} 次访问 | 搜索 {{n}} 次 | {{n}} searches |
| 象棋候选次数 | `xiangqi.visits` | {{n}} 次 | 搜索 {{n}} 次 | {{n}} searches |
| 步步为营候选次数 | `quoridor.visits` | {{n}} 次 | 搜索 {{n}} 次 | {{n}} searches |
| 五子棋展开 | `gomoku.showAll` | 展开 {{n}} 个已搜索着法 | 展开全部 {{n}} 个着法 | Show all {{n}} moves |
| 象棋/步步为营展开 | `xiangqi.showAll` / `quoridor.showAll` | 展开全部 {{n}} 个已搜索着法 | 展开全部 {{n}} 个着法 | Show all {{n}} moves |
| 收起（三款统一） | `gomoku.showTop` / `xiangqi.showTop` / `quoridor.showTop` | 收起全部着法 / 收起 / 收起 | 只看前几手 | Show top moves only |
| 步步为营轮次 | `quoridor.toMove` | {{side}}行动 | {{side}}行棋 | {{side}} to move |
| 黑白棋首页标题 | `Home.tsx` 的 `<h1>` | 黑白棋在线对弈平台 | 黑白棋 | Reversi |

补充说明：

- `analysis.previousScore` 新增了 `{{current}}` 参数。`ScorePanel` 需要增加一个 `currentPly` 属性，四款棋的调用处都传入当前光标手数（`state.cursor` / `cursor`）。
- 黑白棋首页：把 `Home.tsx` 里的 `t('site.name')` 改成 `t('site.shortName')`。`site.name` 如果在其他地方仍有使用，保留这个 key；没有使用就删除。
- 先全局搜一下「访问」「已搜索着法」「弃权」，确认没有漏网的地方。

### 2.3 「第 0 / 0 手」【必须】

`src/components/board/MoveNavigator.tsx`：

- `cursor === 0 && total === 0` 时显示 `analysis.first`（「开局」/ "Start"），确认英文 key 存在；
- `cursor === 0 && total > 0` 时显示「开局 / 共 {{total}} 手」，新增 key `analysis.startOf`：「开局 · 共 {{total}} 手」/ "Start · {{total}} moves"；
- 其余情况保持「第 {{current}} / {{total}} 手」。
- 这个文本有 `aria-live="polite"`，保留。

### 2.4 导入弹窗：格式示例【必须】

四款棋的导入弹窗（黑白棋在 `AnalysisPanels.tsx` 的 `MoveRecord`，其他三款在各自的 `Pages.tsx`）统一为同一个结构：

```
[标题] 导入棋谱
[label] 粘贴棋谱                         ← analysis.importLabel
[说明，hint-text 样式] 本棋种的格式说明   ← 见下表
[textarea，placeholder = 本棋种的示例]
[错误提示]
[按钮行] 取消（普通按钮）   导入（primary）
```

| 棋种 | 说明（新增 key） | placeholder |
|---|---|---|
| 黑白棋 | `analysis.recordHelp`：按顺序连写落点，例如 f5d6c3d3c4。/ Write the moves in order, e.g. f5d6c3d3c4. | `f5d6c3d3c4` |
| 五子棋 | 沿用 `gomoku.recordHelp` | `H8 I9 G7` |
| 象棋 | 沿用 `xiangqi.recordHelp` | `h2e2 h9g7` |
| 步步为营 | 沿用 `quoridor.recordHelp` | `e8 e2 e6h d2` |

现状：象棋和五子棋的弹窗把格式说明当成了 `label`，并且**没有「取消」按钮**；黑白棋有「取消」但没有说明。统一后，四款棋都有 label、说明、placeholder 和两个按钮。

### 2.5 「关于」页首段【必须】

在四款棋「规则与关于」页的**「关于」标签页最顶部**，模型图和参数表之前，加一段白话导语。样式：`--step-1`（18px）字号、`--ivory` 颜色、最大宽度 36em、下方留 24px 间距。没有标题，就是一段话。

| 棋种 | 中文 | English |
|---|---|---|
| 黑白棋 | AI 先用神经网络判断哪些落点值得考虑、局面对谁有利，再顺着这些落点往后推演几千步；到了残局，它会改为精确计算，给出的就不再是估计，而是确定的结果。 | The AI first uses a neural network to pick out promising moves and judge who is ahead, then plays those lines forward thousands of times. In the endgame it switches to exact calculation, so the result is certain rather than estimated. |
| 五子棋 | AI 先用神经网络挑出值得考虑的落点，再顺着这些落点反复推演后续变化；遇到冲四、活三这类必须应对的局面，它会先算清楚，再落子。 | The AI uses a neural network to pick out promising points, then plays the lines forward many times. When a four or an open three must be answered, it works that out first. |
| 中国象棋 | AI 先用神经网络判断哪些着法值得考虑、局面对谁有利，再顺着这些着法往后推演；发现连将杀时，它会先把杀法算到底。 | The AI uses a neural network to pick out promising moves and judge who is ahead, then plays those lines forward. When it spots a forced mate by checks, it calculates it to the end. |
| 步步为营 | AI 先用神经网络判断该走兵还是放墙、放在哪里，再顺着这些选择往后推演；当双方剩下的路足够清楚时，它会直接算出谁先到达。 | The AI uses a neural network to choose between moving and placing a wall, and where, then plays those choices forward. Once both paths are clear enough, it calculates exactly who arrives first. |

**【必须】核实**：写入前对照各棋种「关于」页现有的技术描述和引擎代码（黑白棋 `src/engine/solver.ts`；五子棋 `src/gomoku/tactics.ts`；象棋 `proofSource === 'checking_win'`；步步为营 `src/quoridor/solver.ts`）。如果某句话和实际能力不符（例如某个求解器不存在，或触发条件不同），就删掉那半句，**不要编造能力**。

---

## 3. P2 · 分析区

### 3.1 四款棋统一右栏顺序【必须】

目标顺序（从上到下）：

1. 玩家卡片与状态行（已在右栏顶部，不动）
2. 得分区（`ScorePanel` / `WinBar`）
3. 候选着法（`CandidatePanel` / `CandidateList`）
4. 走势图（`TrendPanel`）
5. 棋谱 / 棋局历史（含导入、复制、新局面）
6. 引擎状态（分析次数、暂停 / 继续、后端信息）

现状：五子棋、象棋、步步为营的 1–5 已经是这个顺序；**黑白棋**（`src/pages/Analysis.tsx`）是「得分 → 走势 → 候选 → 引擎 → 棋谱」。请调整黑白棋，并把三款棋的引擎区都放在棋谱之后（五子棋、步步为营如果当前顺序不同，也一并调整）。

### 3.2 候选着法：让排序依据看得见【必须】

**问题**：候选是按**搜索次数**排序的（这是对的，MCTS 选的就是搜索次数最多的那一手），但最显眼的是百分比。截图中象棋候选依次为 55%、55%、53%、54%，用户会以为排错了。

**改动**：所有候选行（四款棋，包括“展开全部”后的长列表）统一为下面的布局。

```
┌──────────────────────────────────────────────────────────┐
│ 候选着法                               按搜索次数排序      │  ← h2 + 右侧小字
│ 红方各着法得分                                             │  ← perspective（已有）
│                                                          │
│ 炮八平五   55%   马2进3 马八进七 卒3进1 车九…              │
│ ████████████████████████████████  搜索 37 次              │  ← 次数条
│ 炮二平五   55%   马8进7 马二进三 车9平8 车…                 │
│ ███████████████████████████████   搜索 36 次              │
│ 兵三进一   53%   …                                        │
│ ███████████████                   搜索 15 次              │
└──────────────────────────────────────────────────────────┘
```

规格：

- **标题右侧小字**：新增 key `analysis.sortedByVisits`：「按搜索次数排序」/ "Sorted by search count"。字号 `--step--1`，颜色 `--mist-2`，与 `h2` 同一行、右对齐。与现有的 `candidate-source`（显示旧结果时的「第 n 手的候选」）同时存在时，`candidate-source` 优先，此时隐藏这行小字。
- **次数条**：每一行底部一条 3px 高的横条，宽度 = 本行次数 ÷ 第一行次数 × 100%，最小 2%。
  - 第一行（推荐着法）：`--brass`，不透明度 0.7；
  - 其他行：`--mist-2`，不透明度 0.45；
  - 圆角 2px；横条下方 4px 处写「搜索 n 次」（`--step--1`，`--mist-2`，数字用 `.num` 等宽数字），放在横条右端之后或行的最右侧，二者选一，四款棋保持一致。
  - 已证实的着法（`exact` / `solved`）：**不画次数条**，在该位置显示「已证实」标签（沿用现有的 `analysis.exact` / `gomoku.exact` 样式）。
- **百分比**：字号和颜色不变，仍是最显眼的数字。
- 黑白棋的 `CandidateList` 目前**不显示次数**，也只显示前 3 行；改为与其他三款棋相同：默认显示前 4 行，超过 4 行时显示「展开全部 n 个着法」按钮。`MoveStat` 里已经有 `visits`。
- 条和文字都放在现有的 `<li>` 内，不要新增外层容器影响悬停区域。
- 为了节省高度，单行内容的行高保持不变，新增内容控制在每行增加 ≤ 14px。

**验收**：

- 截图中每行都能看到长短不一的次数条，第一行最长且为金色；
- e2e：在任一款棋的分析页，读取所有候选行的「搜索 n 次」数字，断言其非递增（已证实的行除外）。

### 3.3 棋盘上候选标注的单位统一【必须】

现状：黑白棋、五子棋、象棋棋盘上的标注带 `%`，步步为营的药丸标签（`quoridor-pill-text`，`src/quoridor/QuoridorBoard.tsx`）只写数字。

改动：步步为营的标签也带 `%`（例如 `53%`）。如果药丸宽度放不下，**加宽药丸**（`rect` 的宽度随文字长度变化，或者统一按三位数加 `%` 的宽度绘制），不要缩小字号到 9px 以下。已证实的结果仍按现有方式显示。

**验收**：在 1280×720 和 1920×1080 下截图，药丸里的文字不溢出、不被裁切。

### 3.4 空状态【必须】

1. **走势图**（`TrendPanel`）：当 `points` 中有效值（`winRate` 不为 `null`）少于 2 个时，不渲染图表，改为一行灰字 `analysis.trendEmpty`：「走两步之后显示走势」/ "The trend appears after a couple of moves"，样式 `.hint-text`。区块标题保留，区块高度随内容收缩。同时不显示 `trendNote`。
2. **五子棋开局**：五子棋处于开局建议阶段（`openingGuide` 为真）且还没有评估值时，得分区不显示「黑方 — / — 白方」和灰色空条，只显示一行灰字 `gomoku.openingScore`：「开局阶段先参考下面的开局建议」/ "In the opening, start with the suggestion below"。
3. **其他棋种的「等待分析结果」**：保持现有做法（显示 `—` 和空条），因为那是短暂状态，保留固定高度可以防止布局跳动。

**验收**：打开黑白棋分析页（第 0 手），趋势区只有标题和一行字，没有图表坐标轴；走两手后图表出现。五子棋分析页第 0 手，得分区只有一行字。

---

## 4. P3 · 对弈页

### 4.1 状态行说人话【必须】

**问题**：人机对弈时，状态行显示「黑方行棋」，玩家还得自己换算“我是黑方吗”。

**改动**：只在**对战 AI** 模式下：

| 情况 | 中文 | English |
|---|---|---|
| 轮到玩家 | 轮到你了 | Your move |
| AI 思考中 | AI 思考中…（已有 `ai.thinking`，在末尾加省略号「…」） | The AI is thinking… |
| 玩家被将军（象棋） | 你被将军了 | You are in check |
| AI 被将军（象棋） | 将军！ | Check! |
| 玩家无子可下（黑白棋） | 你无子可下，跳过一手 | You have no move and pass |
| AI 无子可下（黑白棋） | AI 无子可下，轮到你 | The AI has no move — your turn |

新增 key：`ai.yourTurn`、`ai.youInCheck`、`ai.aiInCheck`、`ai.youPass`、`ai.aiPass`。

双人对战和分析模式**保持现有的**「黑方行棋 / 红方被将军」等写法。

涉及位置：黑白棋 `Scoreboard`（`src/components/board/GameBoard.tsx`，通过 `status` 属性或新增 `human` 属性实现）、黑白棋 `GameBoard` 里的跳过提示（`passedSide`）、五子棋 `Pages.tsx` 约 262 行、象棋 `XiangqiScoreboard`、步步为营 `Scoreboard`。

### 4.2 主按钮只给当下最该做的事【必须】

**问题**：对局进行中，右下角最醒目的金色按钮是「重新开始」，而此时玩家只需要在棋盘上落子。

**规则**：

- 对局**进行中**：「悔棋」和「重新开始」都用普通按钮（`.btn`，去掉 `primary`）。
- 对局**已结束**且终局弹窗已关闭（用户点了「查看棋盘」）：「重新开始」恢复为 `primary`，文字改成 `over.again`「再来一局」。
- 适用于四款棋的对战 AI 和双人对战（黑白棋：`PlayAI.tsx`、`PvP.tsx`；其他三款：各自 `Pages.tsx` 中 `!analysis` 的按钮行）。

### 4.3 开局后收起对局设置【必须】

**问题**：开局后，「你执 / AI 强度 / 每步思考上限」仍然占据右栏一半以上的高度，而且看不出中途修改会不会生效。

**行为**：

- **未开始**（一手都没走，`cursor === 0`）：和现在一样，完整显示所有设置。
- **进行中**（`cursor > 0` 且未终局）：设置区收起成一行摘要：

  ```
  对局设置                                      [调整]
  执黑 · 中等 · 每步 5 秒
  ```

  - 标题 `ai.settings`（已存在：「对局设置」）；
  - 摘要文字 `--ivory`、`--step-0`；分隔符「 · 」用 `--mist-2`；
  - 象棋的摘要在末尾追加和棋偏好，例如「执红 · 中等 · 每步 3 秒 · 优先争胜」；
  - 「调整」按钮：`.btn.quiet`，图标 `SlidersHorizontal`（16px），文字 `ai.adjust`「调整」/ "Adjust"。点击后原地展开完整设置，按钮文字变成 `ai.done`「完成」/ "Done"；展开后在设置区底部加一行 hint：`ai.liveNote`「强度和思考时间从 AI 的下一步开始生效；换边需要重新开局。」/ "Strength and time apply from the AI's next move; switching sides starts a new game."
- **已结束**：保持收起状态，「调整」仍然可用。点击「再来一局」后回到未开始状态，设置区完整展开。
- 展开 / 收起不加动画（或者只加 150ms 的透明度过渡，并遵守 `prefers-reduced-motion`）。
- 收起后，「棋局历史」区块获得更多高度。这正是本条的目的，不要再用别的东西填补空出来的位置。

**实现建议**：抽一个共用组件 `src/components/PlaySettings.tsx`（属性：`summary: ReactNode`、`collapsed: boolean`、`children`），四款棋共用。不要为此改动强度、时间等状态的存储方式。

**验收**：e2e 中走一手后，断言「你执」单选组不可见、摘要可见；点击「调整」后单选组可见。

### 4.4 象棋高级选项【必须】

**问题**：「和棋偏好」用的是原生 `<select>`，「领先时避免重复」是一个小复选框，两者都挤在 AI 强度那一行下面，与整套界面风格不一致，对新手来说也意义不明。

**改动**（`src/xiangqi/Pages.tsx` 中 `.xiangqi-play-preferences`）：

1. 从「AI 强度」区块移出，单独成为一个区块 `section`，标题 `xiangqi.advanced`「高级」/ "Advanced"，**默认收起**。标题行用一个按钮控制展开，右侧带 `ChevronDown` 图标（展开时旋转 180°），使用 `aria-expanded`。
2. 「和棋偏好」改为和「执红 / 执黑」相同的分段按钮组（`.choice` + `role="radiogroup"`），三个选项：均衡 / 优先争胜 / 积极争胜。下面一行 hint，随当前选项变化：

| 选项 | key | 中文说明 | English |
|---|---|---|---|
| 均衡 | `xiangqi.drawPreference.balancedDesc` | 按局面判断，接受合理的和棋 | Accepts a fair draw |
| 优先争胜 | `xiangqi.drawPreference.preferWinDesc` | 稍占优势时会避开和棋 | Avoids a draw when slightly ahead |
| 积极争胜 | `xiangqi.drawPreference.aggressiveDesc` | 愿意承担更多风险去赢 | Takes more risk to win |

3. 「领先时避免重复」改为一个开关行：左边文字，右边开关（可用 `radix-ui` 的 `Switch`，项目已依赖 `radix-ui`）。开关轨道关闭时为 `--rule`、开启时为 `--brass`，滑块为 `--ivory`。强度低于「中等」时禁用，并在下方 hint 写 `xiangqi.avoidRepetitionNote`「中等及以上强度可用」/ "Available from Medium strength"。
4. 这个区块也属于 4.3 的“对局设置”，开局后一起收起。

---

## 5. P4 · 终局「复盘本局」【必须】

**目标**：一局下完，最自然的下一步是看看哪里下错了。

### 5.1 终局弹窗

四款棋的终局弹窗（黑白棋 `src/components/GameOverDialog.tsx`；其他三款在各自 `Pages.tsx` 中，打开条件为 `!analysis && ... && !dismissed`）统一为三个按钮：

```
[ 查看棋盘 ]   [ 复盘本局 ]   [ 再来一局 ]
   普通          普通（带图标）    primary
```

- 新增 key `over.review`：「复盘本局」/ "Review this game"，图标 `ChartLine`，16px。
- 按钮顺序和强调方式如上，**「再来一局」仍然是唯一的 primary**。
- 双人对战和对战 AI 都显示「复盘本局」。

### 5.2 跳转与带入棋谱

- 点击后跳转到本棋种的分析页（`/reversi/analysis`、`/gomoku/analysis`、`/xiangqi/analysis`、`/quoridor/analysis`），通过 react-router 的 `navigate(path, { state })` 带入：

  ```ts
  type ReviewState = { review: { record: string; startFen?: string } };
  ```

  - `record` 用各棋种现有的导出函数生成（黑白棋 `exportRecord`，象棋 `exportRecord(startFen, moves)`，五子棋 / 步步为营用各自的 `formatRecord`）；
  - 分析页挂载时检查 `location.state?.review`，用现有的导入逻辑载入，**光标停在最后一手**；载入后立即 `navigate(location.pathname, { replace: true, state: null })` 清掉 state，避免刷新或返回时重复导入。
- **【必须】** 如果分析页里已经有用户自己的推演（`total > 0`），复盘仍然直接覆盖，**不弹确认框**：用户刚刚明确点了「复盘本局」。

### 5.3 复盘时标出关键手【建议】

在分析页走势图上，标出**得分变化最大**的那一手：

- 计算：在走势数据（未平滑的原始值）中，找相邻两手之间 `|Δ|` 最大且 ≥ 15 个百分点的那一手；
- 只在通过「复盘本局」进入，并且该手的分析结果已经存在时显示；
- 显示方式：在该点画一个 5px 的 `--alarm` 实心圆点，旁边小字「转折」/ "Turning point"（`--step--1`、`--alarm`）。点击后跳到这一手（复用 `navigate(ply)`）；
- 分析是按需逐手计算的，没有结果就不显示，**不要为此自动批量分析整局**。

**验收**：e2e 中走完一局（可用现有 e2e 的快速终局方法，或在 PvP 中导入接近终局的局面后走完），点击「复盘本局」，断言 URL 为分析页、棋谱手数等于对局手数、导航器显示最后一手。

---

## 6. P5 · 声音

### 6.1 全局音效开关【必须】

- 位置：顶栏右侧，「English」语言按钮**左边**，和 GitHub 图标同样大小的图标按钮（`.btn.icon.quiet`，18px）。
  - 开：`Volume2`；关：`VolumeX`。
  - `aria-pressed` 反映开关状态；`aria-label` / `title`：开时 `sound.mute`「关闭音效」/ "Mute sounds"，关时 `sound.unmute`「打开音效」/ "Turn sounds on"。
- 状态存在 `localStorage`，key 为 `sound`，值 `'on'` / `'off'`，默认 `'on'`。**读写都包在 try/catch 里**，读不到时按“开”处理。
- `src/audio/sound.ts` 增加 `isSoundOn()`、`setSoundOn(on)` 和订阅函数（供 `useSyncExternalStore` 使用）。`playMoveSound` / `playEndSound` 等在开头检查开关，关闭时直接返回。
- 顶栏组件在 `src/components/layout/AppShell.tsx` 中。

### 6.2 终局音按结果区分【必须】

现状：`playEndSound` 是上行的 C5→E5 两个音，输了听起来也像庆祝。

改为 `playEndSound(kind: 'win' | 'loss' | 'neutral')`：

| kind | 何时 | 声音 |
|---|---|---|
| `win` | 对战 AI 且玩家获胜 | 保持现状：523 Hz → 659 Hz，间隔 80ms，各 0.25s，音量 0.1 |
| `loss` | 对战 AI 且玩家落败 | 下行：392 Hz → 330 Hz，间隔 100ms，各 0.3s，音量 0.07 |
| `neutral` | 双人对战、和棋 | 单音 440 Hz，0.3s，音量 0.07 |

调用处：黑白棋 `src/game/useGame.ts`（需要知道是否为人机对局以及玩家执哪一方：给 `useGame` 增加可选参数，或改由页面在终局时自行调用）、五子棋 `Pages.tsx` 约 117 行、象棋约 188 行、步步为营约 155 行。

### 6.3 象棋将军提示音【建议】

将军发生时（不论哪一方被将），在落子音之后 60ms 播放一个短促的提示：880 Hz，0.06s，音量 0.06，连续两次，间隔 90ms。如果这一手直接终局（将死），只播放终局音。

### 6.4 不做语音播报

不要加入 TTS / `speechSynthesis`。理由：各浏览器的中文语音质量差异很大；屏幕上的状态行已经有 `aria-live="polite"`，读屏用户能听到这些事件。**【必须】** 确认四款棋的状态行（含 4.1 新增的文案）都在 `aria-live` 区域内。

---

## 7. P6 · 一致性与细节

### 7.1 四款棋右栏左边缘对齐【必须】

**问题**：在 1440×900 下，象棋页面右栏的左边缘比其他三款棋靠左约 35px，在棋种之间切换时会看到跳动。原因是象棋棋盘宽高比为 0.9，`.play` 网格的第一列变窄，而 `justify-content: center` 让整体居中。

**改动**：让四款棋 `.play` 网格的第一列宽度一致（都等于 `var(--board)`），象棋棋盘在这一列内水平居中（`justify-self: center`）。坐标、导航器、翻转按钮跟随棋盘居中。不要改变象棋棋盘本身的尺寸。

**验收**：在 `scripts/e2e-layout.ts` 中增加断言：1280×720、1440×900、1920×1080 下，四款棋的 `/ai`、`/analysis`、`/pvp` 页面里，`.side` 的 `boundingBox().x` 在同一视口下彼此相差 ≤ 1px。

另外，象棋玩家卡片下方金色指示线与名字之间的距离比其他棋种大（截图中约 40px 对 10px，原因是被吃子行占了高度）。被吃子为空时不要占位；有被吃子时，指示线仍然紧贴卡片底部。

### 7.2 步步为营：提示不重复，终点说清楚【必须】

1. 双人对战开局时，状态行显示操作提示「点圆点移动兵；把鼠标移到格子之间的缝隙放墙」，而「棋局历史」的空状态又用 `quoridor.pvpHint` 讲了一遍。改为：棋局历史的空状态用新 key `quoridor.noMoves`：「行动后将在此记录着法。」/ "Moves will be recorded here."
2. 双方的终点线（`quoridor-goal top/bottom`，与目标方同色）目前没有任何文字说明。把状态行下面的操作提示 `quoridor.hint` 改为：「点圆点移动兵，在格子之间的缝隙放墙。先走到对面同色底线的一方获胜。」/ "Click a dot to move, or a gap between squares to place a wall. First to reach the far edge in their own colour wins."（这条提示只在前两手显示，保持现有逻辑。）

### 7.3 翻转棋盘按钮【必须】

- 所有翻转按钮都要有 `title` 和 `aria-label`（步步为营也要检查）。
- **分析页**：翻转按钮放进 `MoveNavigator` 所在的那一行，作为最后一个按钮，前面加一条 1px × 20px 的 `--rule` 竖线分隔，垂直居中对齐。
- **双人对战**（没有导航器）：在棋盘下方右对齐，显示为「图标 + 文字」的 `.btn.quiet`，文字「翻转棋盘」/ "Flip board"（复用 `xiangqi.flip` / `quoridor.flip`）。

### 7.4 导航按钮的快捷键提示【必须】

`MoveNavigator` 的四个按钮加 `title`（`aria-label` 保持不变）：

| 按钮 | title 中文 | English |
|---|---|---|
| 开局 | 回到开局（Home） | Go to start (Home) |
| 上一手 | 上一手（←） | Previous move (←) |
| 下一手 | 下一手（→） | Next move (→) |
| 最新 | 最新局面（End） | Latest position (End) |

同时让四款棋的分析页都支持 `Home` / `End` 键（目前四款棋都已支持 ←/→，按同样的方式扩展；同样要跳过输入框和弹窗内的按键）。

### 7.5 候选主变的全文【必须】

候选行里的主变（`.cand-line`）会被截断成「车九…」。

- 给 `.cand-line` 加 `title`，内容为完整主变（象棋、步步为营最多显示 12 步；其他棋种用现有的全部 PV）；
- 悬停或键盘聚焦某一候选行时，棋盘上的预览已经在显示，保持不变。

### 7.6 大厅卡片【建议】

`src/pages/GameHub.tsx`：在每张卡片的简介下面再加一行，列出可用模式，用 `--mist-2`、`--step--1`：

「对战 AI · 棋局分析 · 双人对战」/ "vs AI · Analysis · Two players"（新增 key `hub.modes`，四款棋相同）。

目的是让第一次来的用户知道这里有 AI，而不仅仅是四块棋盘。卡片整体可点击、hover 效果保持不变。

---

## 8. P7 · 分析页试走

**目标**：四款棋的候选着法交互一致，用户可以放心地“试一试 AI 推荐的变化”，不会意外丢掉棋谱。

### 8.1 统一候选行交互【必须】

| 操作 | 行为 |
|---|---|
| 鼠标悬停 / 键盘聚焦候选行 | 棋盘上预览主变（已有） |
| 点击候选行 / 在候选行上按 Enter | 直接走这一手（与象棋、步步为营的现状一致） |

需要改动的是黑白棋（`CandidateList`，目前只有 `onMouseEnter`）和五子棋：把 `<li>` 的内容包进 `<button type="button">`，与 `src/xiangqi/Pages.tsx` 中的做法一致，并补上 `onFocus` / `onBlur` 预览。样式与象棋的候选按钮相同（整行可点、无边框、hover 时背景 `rgb(236 230 214 / .04)`）。

### 8.2 从历史局面走棋时，可撤销截断【必须】

**问题**：在分析页回到第 n 手（n < 总手数）再走一步不同的棋，后面的棋谱会被直接丢弃，而且没有任何提示。

**行为**：

- 如果走的这一手**和原棋谱的下一手相同**，只前进光标，不截断（如果现在不是这样，也一并修正）；
- 如果**不同**：照常截断并走棋，同时在棋盘底部显示一个 toast（复用 `.board-toast.action` 样式），持续 6 秒，或直到下一次操作：

  ```
  已从第 12 手开始新的变化，原来的后 8 手已移除。   [撤销]
  ```

  key `analysis.branched`：「已从第 {{n}} 手开始新的变化，原来的后 {{m}} 手已移除。」/ "New line from move {{n}}; the {{m}} later moves were removed."；按钮 `analysis.undoBranch`：「撤销」/ "Undo"。
- 点击「撤销」，恢复为截断前的完整棋谱，光标回到第 n 手。
- 只保留**一层**撤销，不做完整的分支树（分支树不在本轮范围内）。

**验收**：e2e 中导入一局 10 手的棋谱，回到第 5 手，点击一个与原第 6 手不同的候选，断言总手数变为 6 且 toast 可见；点击「撤销」，断言总手数恢复为 10、光标在第 5 手。

---

## 9. 待确认 / 不做

### 9.1 【待确认】步步为营的坐标方向 —— 不要执行

现状：记谱以黑方出发格为 e9（`src/quoridor/actions.ts` 的 `actionName` / `parseAction`），默认视角把黑方放在下方，所以棋盘底部的列标是 `i h g f e d c b a`，行号 1 在上方。这套记谱内部是自洽的，并不是渲染 bug，但和常见的步步为营记谱（先手从 e1 出发、a–i 从左到右）不同，用户看起来像是镜像了。

可选方案（**等项目负责人决定**）：

- A. 改为常见记谱：只改 `actionName` / `parseAction` 的行列映射（引擎内部的格子编号不变），同步更新 `recordHelp`、`GameHub.tsx` 和 Learn 页的示例棋谱、`scripts/fixtures`、`quoridor-fixtures.py` 与相关测试。这会让旧的复制棋谱无法导入。
- B. 保持现状，只在规则页的记谱说明中写一句「本站以黑方出发格为 e9」。

### 9.2 不做

| 事项 | 理由 |
|---|---|
| 语音播报（TTS） | 见 6.4 |
| 完整的分支棋谱树 | 改动面太大；8.2 的一层撤销已经覆盖了主要风险 |
| 把「导入棋谱」「暂停分析」挤进首屏 | 都是低频操作；按 3.1 调整顺序后，首屏留给得分和候选 |
| 黑白棋首页把 d3/c4/f5/e6 作为菜单前缀 | 这是首页的核心交互（点合法落点进入模式），其他三款棋的首页也是同样的设计，保持不变 |

---

## 10. 总验收清单

在 1440×900、中文界面下逐项截图确认，再切换到英文界面抽查：

- [ ] 四款棋分析页得分区标题：预期得分 ×3、胜率 ×1；注释与标题一致
- [ ] 全站搜索不到「弃权」「次访问」「已搜索着法」「估算点」「棋谱字符串」「AI 最长思考时间」「在线对弈平台」
- [ ] 第 0 手导航显示「开局」
- [ ] 四款棋的导入弹窗结构一致，都有说明、placeholder、取消和导入按钮
- [ ] 四款棋的「关于」页顶部有一段白话导语，内容与引擎实际能力一致
- [ ] 四款棋分析右栏顺序：得分 → 候选 → 走势 → 棋谱 → 引擎
- [ ] 候选行有次数条和「搜索 n 次」，标题右侧有「按搜索次数排序」
- [ ] 步步为营棋盘标注带 %
- [ ] 第 0 手时走势区只有一行字；五子棋开局得分区只有一行字
- [ ] 人机对弈状态行显示「轮到你了 / AI 思考中…」
- [ ] 对局进行中没有金色按钮；终局后「再来一局」为金色
- [ ] 走一手后设置区收起为摘要，「调整」可以展开
- [ ] 象棋高级选项默认收起，使用分段按钮和开关，不再有原生下拉框
- [ ] 终局弹窗有「复盘本局」，跳转后停在最后一手
- [ ] 顶栏有音效开关，刷新后保持；输棋时的终局音为下行音
- [ ] 四款棋右栏左边缘对齐（e2e 断言）
- [ ] 步步为营空棋谱不再重复操作提示，提示里说明了终点
- [ ] 翻转按钮有 title；分析页里翻转按钮位于导航器行末
- [ ] 导航按钮有快捷键 title，Home / End 可用
- [ ] 候选主变悬停可看全文
- [ ] 黑白棋、五子棋可以点击候选走棋；从历史局面走出不同的着法时出现可撤销的 toast
- [ ] `npm run lint`、`npm run test:game`、`npm run test:e2e` 全部通过
- [ ] 窄屏布局（≤ 760px）没有被破坏：用 390×844 抽查四款棋的 `/ai` 和 `/analysis` 页，确认没有横向滚动条，元素没有重叠
