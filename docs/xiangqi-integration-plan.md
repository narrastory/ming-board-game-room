# 交接文档：在棋室中加入中国象棋

> 给执行者（Codex）：本文档是完整的实现规格。
> 标注 **【必须】** 的条目不要改动；标注 **【建议】** 的条目可以按实际情况调整，但要达到同样的效果；标注 **【待确认】** 的条目开工前先问项目负责人。
> 视觉细节已经给出具体数值，**不要自行发挥配色、字号和间距**。实现后用浏览器截图自查，对照第 10 节的验收清单逐条检查。
> 提交信息不加任何 AI 工具署名，与仓库现有提交保持一致。

---

## 0. 先读

### 0.1 两个目录

| 目录 | 作用 |
|---|---|
| `D:\WorkSpace\reversi\board-game-webui` | 网站本体（React 19 + Vite 8 + TypeScript 7，git 仓库）。**本次的主要工作区** |
| `D:\WorkSpace\reversi\Chess` | 象棋模型的训练与本机对弈项目。只在这里读权重、跑导出和生成测试数据，**不要修改其中已有文件**（另一个任务正在改它的搜索代码） |

### 0.2 网站现状（必须先通读的文件）

五子棋是最近加入的棋种，结构最干净，**中国象棋按五子棋的结构照抄**：

| 五子棋文件 | 象棋对应文件 | 说明 |
|---|---|---|
| `src/gomoku/board.ts` | `src/xiangqi/board.ts` | 规则、走法生成、棋谱解析、模型输入编码 |
| `src/gomoku/search.ts` | `src/xiangqi/search.ts` | 批量 PUCT、子树复用、胜负证明、各难度的选着 |
| `src/gomoku/tactics.ts` | `src/xiangqi/tactics.ts` | 连将杀等不依赖模型的战术检查 |
| `src/gomoku/worker.ts` | `src/xiangqi/worker.ts` | Web Worker：模型推理 + 搜索 |
| `src/gomoku/analysis.ts` | `src/xiangqi/analysis.ts` | 分析结果合并、候选整理、得分格式化 |
| `src/gomoku/GomokuBoard.tsx` | `src/xiangqi/XiangqiBoard.tsx` | 棋盘组件 |
| `src/gomoku/Pages.tsx` | `src/xiangqi/Pages.tsx` | 首页 + 对战 AI / 双人 / 分析三种模式 |
| `src/gomoku/Learn.tsx` | `src/xiangqi/Learn.tsx` | 规则与关于 |
| `src/gomoku/GomokuArchitecture.tsx` | `src/xiangqi/XiangqiArchitecture.tsx` | 关于页的模型结构图 |
| `src/i18n/gomoku-learn.ts` | `src/i18n/xiangqi-learn.ts` | 关于页长文案 |
| `src/styles/gomoku.css`、`gomoku-learn.css` | `src/styles/xiangqi.css`、`xiangqi-learn.css` | 样式 |
| `scripts/export-gomoku.py` | `scripts/export-xiangqi.py` | PyTorch → ONNX 导出与一致性校验 |
| `scripts/test-gomoku.ts` | `scripts/test-xiangqi.ts` | 单元测试 |
| `scripts/e2e-gomoku*.ts` | `scripts/e2e-xiangqi*.ts` | 端到端测试 |

还要读、并会小改的共享文件：`src/main.tsx`（路由）、`src/pages/GameHub.tsx`、`src/components/layout/AppShell.tsx`、`src/components/EngineLoader.tsx`、`src/engine/loader.ts`、`src/engine/runtime.ts`、`src/i18n/games.ts`、`src/styles/hub.css`、`src/styles/play.css`、`scripts/e2e.ts`、`scripts/e2e-layout.ts`、`package.json`。

另外还要读 `docs/HANDOFF-UI-REDESIGN.md` 第 0.1 节列出的引擎坑，以及 `docs/gomoku-ui-review.md`。后者是五子棋上线时的界面审查，里面每一条问题（手机布局崩坏、总胜率与候选矛盾、候选排序、分析页层级、棋盘标记风格等）**在象棋里都不能再犯**。

### 0.3 象棋模型的事实（来自 Chess 项目，已核对）

- 权重：`D:\WorkSpace\reversi\Chess\experiments\px0_12mb\stream02-autodl\relative.safetensors`，FP32，11,762,620 字节，2,937,527 个参数。
- 配置（读 safetensors 的 metadata）：`{"relative": true, "history": false, "width": 192, "heads": 6, "layers": 10, "ffn_width": 352, "policy_width": 64}`。**不使用历史帧**，所以浏览器只需要编码当前局面。
- 模型代码：`Chess/experiments/px0_12mb.py` 中的 `XiangqiNet`、`ModelConfig`、`action_table()`。
- 输入（见 `Chess/experiments/xiangqi_mcts.py` 的 `encode_position`）：
  - `pieces`：90 格棋子编号，**当前行棋方视角**。格子编号 `rank * 9 + file`，rank 0 是红方底线，file 0 是 ICCS 的 `a` 列。棋子编号：红方 `R A C P N B K` = 1..7（车 仕 炮 兵 马 相 帅），黑方同顺序 = 8..14，空格 = 0。轮到黑方时，红黑编号互换（1..7 ↔ 8..14），并且翻转行（新下标 = `(9 - rank) * 9 + file`）。
  - `rules`：3 个浮点数 `[黑方行棋 ? 1 : 0, 当前局面曾重复 ? 1 : 0, 未吃子半回合数 / 119]`。
- 输出：`policy` 为 2062 个动作的 logits（动作表见 `action_table()`，按起点、终点的“先列后行”字典序排列；黑方行棋时先翻转行再查表）；`value` 为 3 个 logits，依次是**当前行棋方**的胜、和、负。标量价值 = P(胜) − P(负)。
- 规则：本机对弈用的是 Px0 的 C++ 规则（`Chess/experiments/px0_rules_bridge.cc` 编译成 `Chess/experiments/.deps/px0_rules.dll`），包括合法走法、将死、困毙、长将、长捉、重复和棋、无进攻子力和棋、120 个半回合未吃子和棋。Python 封装是 `xiangqi_mcts.py` 的 `NativeHistory` 和 `Position`。
- Python 环境（含 torch、safetensors）：`E:\MingAI\.conda\audio\python.exe`。

---

## 1. 决定

### 1.1 已确定 【必须】

| 项目 | 决定 |
|---|---|
| 路由 | `#/xiangqi`、`#/xiangqi/ai`、`#/xiangqi/pvp`、`#/xiangqi/analysis`、`#/xiangqi/learn` |
| 名称 | 中文 **中国象棋**，英文 **Chinese Chess**（`hub.xiangqi` 已存在，沿用） |
| 风格 | 与五子棋完全一致：深蓝底、黄铜强调色、衬线标题、线条分区不用卡片、木纹棋盘。**棋盘木纹直接复用五子棋的木纹参数** |
| 模式 | 与五子棋相同的四种：对战 AI、棋局分析、双人对战、规则与关于 |
| 计算位置 | 全部在浏览器中完成：ONNX Runtime Web（WebGPU + WASM 回退），Worker 里跑搜索 |
| 状态 | 与全站一致，不保存任何用户状态 |
| 双语 | 所有界面文字中英双语。棋谱记法：中文界面用中文纵线记法（炮二平五），英文界面用 WXF 记法（C2.5），复制和导入统一用 ICCS 坐标（h2e2） |
| 设备 | 桌面优先。**≤ 760 px 宽度必须切成单列且棋盘铺满宽度**（这是五子棋踩过的坑） |
| 不影响其他棋种 | 不改黑白棋、五子棋的行为和外观。共享文件只做“加一个棋种”所需的最小改动 |

### 1.2 【待确认】规则引擎的授权

Px0 源码是 **GPL-3.0**（`Chess/experiments/.deps/px0-master/COPYING`），本站页脚写的是 **MIT 许可证**。因此：

- **方案 A（推荐）：在 TypeScript 中独立实现规则。** 依据公开的象棋规则自己编写，不逐行翻译 Px0 的 C++ 代码。Px0 的 DLL 只在本机用来生成测试数据（第 3.3 节），不随网站分发。网站可以保持 MIT。
- 方案 B：用 Emscripten 把 Px0 的 `board.cc` / `position.cc` 编译成 WASM 随网站分发。规则与训练环境逐位一致，但象棋部分须按 GPL-3.0 发布源码，页脚许可证也要相应调整。

本文档按 **方案 A** 编写。负责人改选方案 B 时，第 3 节的 `board.ts` 改为 WASM 封装，其余各节不变。

另外请负责人自行确认训练数据 Px0Data 的使用条款是否允许公开发布由它蒸馏出的权重。这一点不影响实现。

---

## 2. 总体结构

```
public/models/xiangqi.onnx                 # 新增，导出的模型
scripts/export-xiangqi.py                  # 新增，导出 + 一致性校验
scripts/xiangqi-fixtures.py                # 新增，用 Px0 DLL 生成规则与模型的对照数据
scripts/fixtures/xiangqi-rules.json        # 新增，生成的对照数据（提交到仓库）
scripts/fixtures/xiangqi-model.json        # 新增，同上
scripts/test-xiangqi.ts                    # 新增，单元测试
scripts/bench-xiangqi.ts                   # 新增，浏览器推理吞吐基准
scripts/e2e-xiangqi.ts                     # 新增，首页 / 双人 / 规则页
scripts/e2e-xiangqi-ai.ts                  # 新增，对战 AI
scripts/e2e-xiangqi-analysis.ts            # 新增，棋局分析
src/xiangqi/actions.ts                     # 新增，2062 动作表
src/xiangqi/board.ts                       # 新增，规则
src/xiangqi/notation.ts                    # 新增，中文 / WXF / ICCS 记法
src/xiangqi/tactics.ts                     # 新增，连将杀检查
src/xiangqi/search.ts                      # 新增，搜索
src/xiangqi/worker.ts                      # 新增
src/xiangqi/analysis.ts                    # 新增
src/xiangqi/XiangqiBoard.tsx               # 新增，棋盘
src/xiangqi/XiangqiRecord.tsx              # 新增，回合制棋谱表
src/xiangqi/Pages.tsx                      # 新增
src/xiangqi/Learn.tsx                      # 新增
src/xiangqi/XiangqiArchitecture.tsx        # 新增
src/i18n/xiangqi-learn.ts                  # 新增
src/styles/xiangqi.css                     # 新增
src/styles/xiangqi-learn.css               # 新增
```

**分阶段交付**（每阶段一个或几个提交，每阶段结束时 `npm run build`、`npm run lint`、`npm run test:game` 必须全部通过）：

| 阶段 | 内容 | 门槛 |
|---|---|---|
| P0 | 模型导出 + 对照数据 + 浏览器推理基准 | ONNX 与 PyTorch 一致；拿到吞吐数据 |
| P1 | 规则引擎 + 记法 | 与 Px0 对照数据 100% 一致 |
| P2 | 搜索 + Worker + 加载器 | 战术单元测试通过；在真实浏览器里能出着 |
| P3 | 棋盘组件 + 首页 + 双人对战 + 棋室入口 | 双人对战可以下完一盘；截图过审 |
| P4 | 对战 AI + 棋局分析 | e2e 通过 |
| P5 | 规则与关于 | 截图过审 |
| P6 | 全量验收：布局 e2e、手机宽度、离线缓存 | 第 9 节清单全部打勾 |

---

## 3. P0：模型导出与对照数据

### 3.1 `scripts/export-xiangqi.py` 【必须】

照 `scripts/export-gomoku.py` 的结构写。用法：

```bash
E:\MingAI\.conda\audio\python.exe scripts/export-xiangqi.py D:/WorkSpace/reversi/Chess/experiments D:/WorkSpace/reversi/Chess/experiments/px0_12mb/stream02-autodl/relative.safetensors
```

**ONNX 接口必须与现有 `OrtRuntime.run(input, shape)` 兼容**：它只接受一个名为 `states` 的 float32 输入，读取名为 `policy` 和 `wdl` 的两个输出（见 `src/engine/runtime.ts`、`src/gomoku/worker.ts`）。所以导出时用一个包装模块：

- 输入 `states`：float32，形状 `[B, 1353]`。前 1350 个数是 90 格 × 15 类的独热编码（类 0 为空格，1..14 为棋子，按第 0.3 节的当前行棋方视角），后 3 个数是 `rules`。
- 包装模块内部：`onehot = states[:, :1350].view(B, 90, 15)`，`rules = states[:, 1350:]`。用 `onehot @ model.piece.weight` 代替 `nn.Embedding` 的整数查表（这样整张图都是浮点运算，对 WebGPU 最友好），其余按 `XiangqiNet.forward` 原样计算（`history=False`，跳过历史分支）。
- 输出 `policy`：float32 `[B, 2062]`，**原始 logits，不做 softmax**（浏览器只在合法走法上归一化）。
- 输出 `wdl`：float32 `[B, 3]`，**softmax 后的概率**，顺序为当前行棋方的胜、和、负。
- `opset_version=17`，`dynamo=False`，batch 维动态。

**校验**（脚本里自动跑，失败就退出非零）：

1. 用 `xiangqi_mcts.py` 的 `Position` 和 `encode_position` 生成 64 个真实局面（开局、中局、残局都要有，含黑方行棋的局面）。可以从 `Chess/experiments/px0_12mb/arena06-repetition/games.jsonl` 回放，或直接随机走子。
2. 用原始 `XiangqiNet` 前向得到参考值，用 ONNX Runtime（CPU）跑包装模型，在 batch 1、8、32 下比较：policy logits `atol=1e-3`，wdl `atol=1e-4`。
3. 打印文件大小。

**FP16 【建议】**：再导出一份 FP16 版本做对照（`onnxconverter_common.float16.convert_float_to_float16`，`keep_io_types=True`）。只有同时满足以下两条才改用 FP16：在 512 个局面上合法着法的 top-1 一致率 ≥ 99%，wdl 最大误差 < 0.01；并且 P0.3 基准中 WebGPU 明显更快、WASM 慢不超过 20%。否则使用 FP32（约 11.8 MB）。把对比结论写进提交信息。

### 3.2 网站侧接入模型

- 文件放到 `public/models/xiangqi.onnx`。`scripts/gen-manifest.mjs` 会自动把 `models/*.onnx` 纳入引擎清单和 Service Worker 缓存，**不需要改**。
- `src/engine/loader.ts` 末尾加：

```ts
export const useXiangqiEngine = createEngineLoader('models/xiangqi.onnx', (url, gpu) =>
  new Engine<XiangqiRequest, SearchInfo, SearchOptions>(url, gpu,
    new Worker(new URL('../xiangqi/worker.ts', import.meta.url), { type: 'module' })));
```

  其中 `XiangqiRequest` 是 `{ fen: string; moves: readonly number[] }`，即起始局面加完整走子序列（见第 4.1 节）。Worker 必须拿到**完整历史**才能裁决重复局面。

### 3.3 `scripts/xiangqi-fixtures.py`：对照数据 【必须】

用 Chess 项目的 `xiangqi_mcts.Position`（背后就是 Px0 DLL）生成两个 JSON 文件，作为 TypeScript 规则引擎和模型编码的**唯一判据**。

`scripts/fixtures/xiangqi-rules.json`：

```jsonc
{
  "actions": [[0, 9], ...],        // action_table() 全部 2062 项，[from, to]
  "games": [{
    "fen": "rnbakabnr/9/... w - - 0 1",
    "moves": ["h2e2", "h9g7", ...], // ICCS
    "plies": [{                     // 每走一步后（含初始局面，共 len(moves)+1 项）
      "fen": "...",
      "legal": ["a0a1", ...],       // 排好序
      "terminal": null,             // 或 [value, cause]，cause ∈ mate|stalemate|repetition|material|no_capture
      "repeats": 0,
      "clock": 0,
      "actions": [123, 456, ...]    // legal 对应的动作编号（行棋方视角）
    }]
  }]
}
```

覆盖范围：

- 至少 40 局正常对局（从 `Chess/experiments/px0_12mb/arena0*/games.jsonl` 取，每局完整回放到终局）。
- `Chess/experiments/test_xiangqi_mcts.py` 里所有重复、长将、长捉的测试局面（照着那里的走子序列回放）。
- 手工构造的特殊情形：将帅对面（飞将）、蹩马腿、塞象眼、炮隔子吃、兵过河横走、困毙（无子可动但未被将军，判负）、120 个半回合未吃子、双方无进攻子力。
- 控制文件大小在 2 MB 以内。

`scripts/fixtures/xiangqi-model.json`：16 个局面的 `fen + moves`、按 3.1 规则编码出的 1353 维输入、PyTorch 输出的 policy logits（只存合法着法对应的那些）和 wdl。用于测试浏览器端的编码函数。

### 3.4 `scripts/bench-xiangqi.ts`：浏览器推理基准 【必须】

参照 `scripts/bench.ts`。在本机 Chrome 中用 Playwright 分别加载 WASM 与 WebGPU 两个会话，测 batch 1、4、8、16、32、64 的单次调用耗时和每秒评估局面数，各跑 20 次取中位数。结果打印成表格，并**写进 P0 的提交信息**。

这个模型每个局面约 0.6 GFLOP，比五子棋重得多。P2 的难度预算和批量大小以这份数据为准，不要照抄五子棋的数字。

---

## 4. P1：规则引擎与记法

### 4.1 `src/xiangqi/board.ts` 【必须】

数据表示：

```ts
export type Side = 'red' | 'black';
export type Square = number;          // rank * 9 + file，0..89；rank 0 = 红方底线，file 0 = 'a'
export type Move = number;            // from * 90 + to（与 Python 端打包方式一致）
export interface Position {
  cells: Uint8Array;                  // 90 格，0 空，1..7 红 RACPNBK，8..14 黑 rcpnbk 同序
  turn: Side;
  clock: number;                      // 未吃子半回合数
  repeats: number;                    // 当前局面的重复次数（0 表示第一次出现）
  ply: number;
  history: readonly Snapshot[];       // 裁决重复所需的历史（棋盘快照、是否被将、被捉信息等，自行设计）
  moves: readonly Move[];
  startFen: string;
  outcome: Outcome | null;            // 终局时非空
}
export interface Outcome { winner: Side | null; cause: 'mate' | 'stalemate' | 'perpetual_check' | 'perpetual_chase' | 'repetition' | 'material' | 'no_capture' }
```

需要导出的函数（命名可调整，功能必须齐全）：

- `START_FEN`；`fromFen(fen)`；`toFen(position)`；`position(fen, moves)`，回放并在非法着法处抛出带手数的错误（与五子棋 `parseRecord` 的错误约定一致，错误消息为手数字符串）。
- `legalMoves(position): Move[]`：包含飞将限制（走完后将帅不能在同一列直接对面）和不能送将。
- `play(position, move): Position | null`；`isLegal(position, move)`。
- `inCheck(position)`：当前行棋方是否被将军。
- `outcome` 的判定顺序与 Px0 相同：无合法着法（被将为将死，否则为困毙，都判行棋方负）→ 重复局面裁决（重复次数 ≥ 2 时裁决长将、长捉；双方都犯规或都不犯规则和棋）→ 无进攻子力 → `clock >= 120`。
- `encode(positions): Float32Array`：按第 3.1 节编码，每个局面 1353 个数。
- `moveActions(position, moves): Int32Array`：合法着法对应的动作编号（黑方行棋时先翻转行）。动作表在 `actions.ts` 中用与 `action_table()` 相同的算法生成，测试里与对照数据逐项比较。
- `squareName(square)`：ICCS 坐标，如 `e2`；`parseIccs(text)`：解析 `h2e2 h9g7` 或 `h2-e2`、`H2E2` 等写法，大小写和分隔符宽松。

**重复与长将、长捉**：这是最容易出错的部分。按方案 A 依据公开规则独立实现：同一局面在同一方行棋时第三次出现即裁决；一方连续将军而另一方没有，将军方判负；一方连续捉子（攻击对方无根子或车）而另一方没有，捉子方判负；其余为和棋。**以对照数据为准**：实现完后跑 `test-xiangqi.ts`，所有局面的 `legal`、`terminal`、`repeats`、`clock`、`actions` 都要与 Px0 一致。不一致时先查自己的实现，必要时再细化“捉”的定义，直到全部通过。

**性能**：搜索会大量调用 `play` 和 `legalMoves`。用 `Uint8Array` 和预先算好的偏移表实现，不要在热路径上创建字符串。`history` 用父指针共享而不是复制数组。在 `test-xiangqi.ts` 里加一个计时：开局局面随机走子 10 万步，Node 下应在 2 秒内完成。

### 4.2 `src/xiangqi/notation.ts` 【必须】

三种记法，各有单元测试：

**ICCS**（复制和导入用）：`h2e2`。复制时多个着法用空格分隔。

**中文纵线记法**（中文界面显示）：

- 棋子字：红 `帅 仕 相 马 车 炮 兵`，黑 `将 士 象 马 车 炮 卒`。
- 列号：红方用中文数字“一”到“九”，从红方的右手边数起（`i` 列是一，`a` 列是九）；黑方用阿拉伯数字 1–9，从黑方的右手边数起（`a` 列是 1，`i` 列是 9）。
- 动作：进、退、平。车、炮、兵、帅直走时，进退后面的数字是步数，平后面的数字是目标列；马、相、仕走斜线，进退后面的数字是目标列。
- 同列有两个同种棋子：用“前”“后”代替列号，例如“前炮平五”“后马进六”。
- 同列有三个兵（卒）：前、中、后；四到五个：从前往后依次用一、二、三、四、五（如“二兵平四”）。两列都有多个兵时，用“前七进一”这类“位置 + 列号”的写法。
- 测试用例至少包括：开局 `h2e2` → 炮二平五；`h9g7` → 马8进7；`b0c2` → 马八进七；`c3c4` → 兵七进一；`a0a1` → 车九进一；`g0e2` → 相三进五；`f0e1` → 仕四进五；以及前后炮、三兵同列、黑方退着的例子。

**WXF**（英文界面显示）：棋子字母 `K A E H R C P`，动作 `+`（进）`-`（退）`.`（平），列号红黑都用阿拉伯数字。例如 `C2.5`、`H8+7`、`P7+1`、`R9+1`、`E3+5`、`A4+5`。同列两子写 `C+.5` / `C-.5`；三个以上的兵写 `P+`、`P=`、`P-`，更多时从前往后用数字。

`formatMove(position, move, language)` 根据语言返回中文或 WXF，`formatLine(position, moves, language)` 返回一串着法（用于主要变化）。

---

## 5. P2：搜索、Worker 与难度

### 5.1 `src/xiangqi/search.ts` 【必须】

在 `src/gomoku/search.ts` 的基础上改写，保留它已经踩过坑的部分：批量收集叶子、`pending` 虚拟损失、`waiting` 标记、`reroot` 子树复用、MCTS-Solver 式胜负回传、`yieldSearch` 每 25 ms 让出一次、进度每 150 ms 回报一次。

与五子棋的不同点：

- **先验**：叶子扩展时用 `moveActions` 取出合法着法对应的 logits，减去最大值后做 softmax。
- **价值与和棋概率分开回传**：节点除了 `sum` 外再累计 `drawSum`（来自 wdl 的和棋概率，终局和棋计 1）。这样分析页可以显示胜、和、负三段（第 7.5 节）。胜 = (1 + q − d) / 2，负 = (1 − q − d) / 2，q 和 d 都是平均值。
- **终局**：`position.outcome` 非空的节点是已证明节点，值为行棋方视角的 +1、0、−1，不送模型。长将、长捉判负的局面也是终局，搜索会自然避开。
- **重复局面的价值**：走进会构成重复的着法时，局面的规则状态（重复次数、未吃子计数）不同于第一次出现，所以树节点**不能按棋盘哈希合并**。每个节点都带自己的历史，这一点与 Python 端一致。
- **未访问子节点的 Q 值（FPU）**：用父节点的网络价值减 0.2，不用 0。
- **PUCT 常数**：1.5，与 `Chess/experiments/xiangqi_mcts.py` 一致。执行时先读该文件的最新版本：另一个任务正在改进它（树复用、胜负证明等）。若届时常数或 FPU 有经过对弈验证的新值，以 Python 端为准，并在提交信息里注明来源。
- **结果**：`SearchInfo` 与五子棋相同的字段，另加 `draw`（根节点的平均和棋概率），候选里每项另加 `draw`。候选按访问次数排序，`best` 是已证明的胜着或访问最多的着法。根节点总价值取**最佳着法的价值**，不取根节点所有回传的平均（五子棋审查问题 A），保证总胜率与候选列表第一项一致。

### 5.2 `src/xiangqi/tactics.ts` 【建议】

不调用模型的连将杀检查，在搜索开始前于根节点运行，时间上限 30 ms：

- 进攻方只走将军着法，防守方走全部合法着法，深度依次为 1、3、5 个半回合，找到即停止。
- 找到必杀时直接标记根节点为已证明胜，`best` 为第一步。
- 树内的每个新叶子只做 1 层检查（是否有一步杀）。
- 单元测试：至少 3 个一步杀、2 个三步杀（连将杀），以及“看似能将但对方有解”的反例各一个。局面可以用 FEN 直接构造。

### 5.3 `src/xiangqi/worker.ts` 【必须】

照 `src/gomoku/worker.ts` 抄，改动只有：

- `evaluate(positions)` 调 `runtime.run(encode(positions), [n, 1353])`，按 1353 的步长切出输入，从 `out.policy`（步长 2062）和 `out.wdl`（步长 3）取结果。
- `gpuMinBatch` 和默认批量按 P0 基准设定：取 WebGPU 开始快于 WASM 的批量作为 `gpuMinBatch`；有 GPU 时默认批量取吞吐曲线拐点附近的值（预计 16–32），只有 WASM 时取单线程耗时可接受的值（预计 4–8）。
- 搜索请求的 `game` 是 `{ fen, moves }`，用 `position(fen, moves)` 重建，分析树缓存的键为 `fen + '|' + moves.join(',')`。
- `init` 时用开局局面做一次预热推理。

### 5.4 难度与出着 【必须，数字按基准调整】

在 `search.ts` 里提供 `playSearchOptions(level, seconds)` 和 `choosePlayMove(position, info, level, random)`，语义与五子棋相同：

| 档位 | 预算 | 选着 |
|---|---|---|
| 入门 beginner | 1 次推理 | 在先验最高的 10 个着法中按先验采样（温度 1）；10% 概率改为在全部合法着法中均匀随机 |
| 简单 easy | 1 次推理 | 先验前 5 个，温度 0.5 采样；有一步杀时必走 |
| 中等 medium | 48 次 | 访问最多的着法；前 10 个半回合内，若有访问数 ≥ 领先者一半、价值差 ≤ 0.06 的着法，以 25% 概率改走它（增加开局变化） |
| 困难 hard | 256 次 | 同中等，但开局变化只在前 6 个半回合 |
| 大师 master | 不限次数，只受时间限制 | 访问最多的着法，不加随机 |

- 所有档位都受“AI 最长思考时间”限制（滑块 1–30 秒，默认 3 秒）。
- 中等及以上：已证明胜的着法必走；领先方（根节点价值 > 0.15）在两个价值差 ≤ 0.03 的着法之间，优先选不会造成重复局面的那个（参考 Python 端的 `avoid_repetition`）。
- P0 基准出来后，如果纯 WASM 下 48 次搜索超过 3 秒，在提交信息中说明，并把中等和困难改成“次数和时间取先到者”。不要为此降低大师档。

### 5.5 加载器文案

`src/components/EngineLoader.tsx` 的 `game` 参数类型加 `'xiangqi'`，文案键 `xiangqi.loader`。模型大小写实际导出的数值。

---

## 6. P3：棋盘组件 `XiangqiBoard.tsx` 与视觉规格

**这一节的数值都是定稿，照抄。**

### 6.1 结构

```tsx
<div className="xiangqi-board [compact] [flipped]">           // container-type: inline-size
  {!compact && <div className="xiangqi-files top">…9 个列号…</div>}
  <div className="xiangqi-wood">
    <div className="xiangqi-grid" role="group" aria-label={t('xiangqi.board')}>
      <svg className="xiangqi-lines" viewBox="0 0 9 10" aria-hidden="true">…</svg>
      {90 个交叉点 button 或 span}
      <svg className="xiangqi-arrows" viewBox="0 0 9 10" aria-hidden="true">…</svg>
    </div>
  </div>
  {!compact && <div className="xiangqi-files bottom">…9 个列号…</div>}
</div>
```

- 交叉点用 CSS grid 排成 9 列 × 10 行，`aspect-ratio: 9 / 10`。屏幕上第 0 行是 rank 9（未翻转时），即 `row = flipped ? rank : 9 - rank`，`col = flipped ? 8 - file : file`。
- **列号**：处在下方的一方，列号 1（或“一”）在观看者的右手边。未翻转时（红方在下）：下方从左到右为 `九 八 七 六 五 四 三 二 一`（英文界面为 `9 … 1`），上方从左到右为 `1 … 9`。翻转时（黑方在下）：下方从左到右为 `9 … 1`，上方从左到右为 `一 … 九`（英文界面为 `1 … 9`）。不显示行号，与传统棋盘一致。
- `aria-label`：每个交叉点用 ICCS 坐标加棋子，例如“e2，红炮”/“e2, red cannon”；空点只读坐标。

### 6.2 线条（`.xiangqi-lines` 内的 SVG，坐标单位为格）

所有线 `stroke="#5c3c23"`、`stroke-width="1"`、`vector-effect="non-scaling-stroke"`、`fill="none"`。坐标按屏幕方向写，**翻转时 SVG 不需要变**（棋盘本身上下对称）。

- 横线：`y = 0.5, 1.5, …, 9.5`，从 `x = 0.5` 到 `x = 8.5`。
- 竖线：`x = 0.5` 和 `x = 8.5` 从 `y = 0.5` 到 `9.5` 贯通；`x = 1.5 … 7.5` 分两段，`0.5 → 4.5` 和 `5.5 → 9.5`（楚河汉界处断开）。
- 九宫斜线：`(3.5,0.5)-(5.5,2.5)`、`(5.5,0.5)-(3.5,2.5)`、`(3.5,7.5)-(5.5,9.5)`、`(5.5,7.5)-(3.5,9.5)`。
- 外框：`<rect x="0.3" y="0.3" width="8.4" height="9.4" stroke-width="2">`，与最外侧格线之间留出 0.2 格的双线效果。
- 炮位和兵位标记：屏幕坐标 `(1,2)(7,2)(1,7)(7,7)` 和 `(0,3)(2,3)(4,3)(6,3)(8,3)(0,6)(2,6)(4,6)(6,6)(8,6)`（换算到 SVG 时 +0.5）。每个点在四个象限各画一个 L 形折线：离交叉点 0.08 格，每边长 0.16 格；位于最左列的点省略左侧两个象限，最右列省略右侧两个。
- 河界文字：两个 `<text>`，内容为“楚 河”和“漢 界”，中心分别在 `(2.5, 5.0)` 和 `(6.5, 5.0)`，`font-size="0.46"`、`fill="#5c3c23"`、`fill-opacity="0.7"`、`font-family="var(--serif)"`、`text-anchor="middle"`、`dominant-baseline="central"`、`letter-spacing="0.4"`。中英文界面都显示中文。

### 6.3 CSS（写入 `src/styles/xiangqi.css`）

```css
.xiangqi-board { --rim: 14px; container-type: inline-size; position: relative; }
.xiangqi-board.compact { --rim: 8px; }
.xiangqi-files { display: grid; grid-template-columns: repeat(9, 1fr); padding-inline: var(--rim); font-size: 12px; line-height: 1; color: var(--mist-2); text-align: center; }
.xiangqi-files.top { margin-bottom: 8px; }
.xiangqi-files.bottom { margin-top: 8px; }
:lang(zh) .xiangqi-files { font-family: var(--serif); font-size: 13px; }

/* 木纹与五子棋完全相同 */
.xiangqi-wood {
  padding: var(--rim); border-radius: 3px; border: 1px solid #8b633b;
  background: repeating-linear-gradient(3deg, #ac78500c 0 1px, transparent 1px 6px),
    linear-gradient(142deg, #e0bc82, #d3a568 60%, #c6955e);
  box-shadow: 0 9px 24px #060b14a0, inset 0 0 0 2px #f1cea16b;
}
.xiangqi-grid {
  position: relative; display: grid; aspect-ratio: 9 / 10; isolation: isolate;
  grid-template-columns: repeat(9, minmax(0, 1fr)); grid-template-rows: repeat(10, minmax(0, 1fr));
}
.xiangqi-lines, .xiangqi-arrows { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible; }
.xiangqi-lines { z-index: -1; }
.xiangqi-arrows { z-index: 3; }

.xiangqi-point { position: relative; display: grid; place-items: center; min-width: 0; min-height: 0; padding: 0; border: 0; background: transparent; }
.xiangqi-point[aria-disabled='true'] { cursor: default; }
.xiangqi-point:focus-visible { z-index: 2; outline: 2px solid #3f2a1a; outline-offset: -1px; border-radius: 50%; }

/* 棋子：象牙色圆片，内圈细线，衬线字 */
.xiangqi-piece {
  position: relative; display: grid; place-items: center; width: 88%; aspect-ratio: 1; border-radius: 50%;
  font-family: var(--serif); font-weight: 500; font-size: 5.3cqi; line-height: 1; pointer-events: none;
  background: radial-gradient(circle at 34% 26%, #fffaf0, #efe2c6 58%, #cdb48f);
  box-shadow: 0 2px 3px #3a221d80, inset 0 -2px 0 #b89a7299;
  transition: transform .12s ease, box-shadow .12s ease;
}
.xiangqi-piece::before { content: ''; position: absolute; inset: 9%; border-radius: 50%; border: 1.5px solid currentColor; opacity: .5; }
.xiangqi-piece.red { color: #a62b22; }
.xiangqi-piece.black { color: #1c232e; }
.xiangqi-board.compact .xiangqi-piece::before { border-width: 1px; }

/* 选中：上浮 2px，黄铜外环 */
.xiangqi-point.selected .xiangqi-piece { transform: translateY(-2px); box-shadow: 0 0 0 2px var(--brass), 0 5px 9px #3a221d80; }

/* 可走的空点：小圆点；可吃的子：外圈细环 */
.xiangqi-target { width: 24%; aspect-ratio: 1; border-radius: 50%; background: #7a5428b0; pointer-events: none; }
.xiangqi-point.capture .xiangqi-piece { box-shadow: 0 0 0 2px #7a5428, 0 2px 3px #3a221d80; }
.xiangqi-point[aria-disabled='false']:hover .xiangqi-target { background: #5c3c23; transform: scale(1.25); }

/* 上一手：起点和终点各画四角折线 */
.xiangqi-point.last::after {
  content: ''; position: absolute; inset: 3%; pointer-events: none; z-index: 1;
  --c: #b0782e; --l: 24%; --w: 2px;
  background:
    linear-gradient(var(--c), var(--c)) top left / var(--l) var(--w) no-repeat,
    linear-gradient(var(--c), var(--c)) top left / var(--w) var(--l) no-repeat,
    linear-gradient(var(--c), var(--c)) top right / var(--l) var(--w) no-repeat,
    linear-gradient(var(--c), var(--c)) top right / var(--w) var(--l) no-repeat,
    linear-gradient(var(--c), var(--c)) bottom left / var(--l) var(--w) no-repeat,
    linear-gradient(var(--c), var(--c)) bottom left / var(--w) var(--l) no-repeat,
    linear-gradient(var(--c), var(--c)) bottom right / var(--l) var(--w) no-repeat,
    linear-gradient(var(--c), var(--c)) bottom right / var(--w) var(--l) no-repeat;
}

/* 被将军的帅（将） */
.xiangqi-piece.checked { box-shadow: 0 0 0 3px #b3261e, 0 0 12px 2px #b3261e88; }

/* 推演预览与首页入口的虚影 */
.xiangqi-piece.ghost { opacity: .45; }
.xiangqi-home .xiangqi-piece.ghost { opacity: .32; }
.xiangqi-home .xiangqi-point:is(:hover, :focus-visible, .focus) .xiangqi-piece.ghost { opacity: .8; }
.xiangqi-step {
  position: absolute; right: -4%; top: -4%; min-width: 1.5em; padding: 1px 3px; border-radius: 8px;
  background: #1c232e; color: var(--ivory); font: 600 2.2cqi/1.2 var(--font); text-align: center;
}

/* 分析标记：候选着法的箭头和胜率 */
.xiangqi-arrow { fill: none; stroke-linecap: round; }
.xiangqi-arrow.best { stroke: #c8a45a; stroke-width: .1; opacity: .95; }
.xiangqi-arrow.other { stroke: #6b4a26; stroke-width: .07; opacity: .55; }
.xiangqi-arrow-head.best { fill: #c8a45a; }
.xiangqi-arrow-head.other { fill: #6b4a26; opacity: .55; }
.xiangqi-arrow-label {
  font: 700 .28px var(--font); font-variant-numeric: tabular-nums;
  fill: #322211; paint-order: stroke; stroke: #f9dfb0; stroke-width: .06;
}

/* 吃子展示 */
.xiangqi-captured { display: flex; flex-wrap: wrap; gap: 2px; min-height: 22px; margin-top: 6px; }
.xiangqi-captured .xiangqi-piece { width: 22px; font-size: 13px; box-shadow: 0 1px 2px #0008; }
.xiangqi-captured .xiangqi-piece::before { border-width: 1px; }
```

说明：

- `cqi` 是相对于 `.xiangqi-board` 宽度的单位，所以同一组件在大棋盘、首页缩略图和规则示意图中字号会自动等比缩放。`.xiangqi-captured` 在棋盘外，所以那里用 px。
- **字体检查**：棋子字只用 `帅仕相马车炮兵将士象马车炮卒`，河界用“楚河漢界”。页面已加载 Noto Serif SC 500。实现后在页面上执行 `document.fonts.check('500 20px "Noto Serif SC"', '帅仕相马车炮兵将士象卒楚河漢界')`，并在截图中确认没有回退成系统字体。
- 箭头用 `<line>` 加三角形 `<polygon>` 箭头（不要用 `marker`，它在缩放时粗细不可控）。起点、终点取交叉点中心，箭头尖端缩进 0.3 格，避免盖住棋子字。
- 箭头最多显示 3 条：最佳着法 `best`，第 2、3 名 `other`。标签（胜率百分数）放在箭头中点。悬停候选列表某一行时，只显示那一行的箭头，并在棋盘上以 `ghost` 显示其主要变化的后续 4 步，带步数角标。

### 6.4 交互 【必须】

- 点击己方棋子 → 选中，显示所有可走点（空点显示 `.xiangqi-target`，可吃的子加 `.capture`）。
- 选中后点击可走点 → 走子。点击另一枚己方棋子 → 改为选中它。再点一次已选中的子或按 `Esc` → 取消选中。点击不能走的地方 → 取消选中。
- 键盘：90 个交叉点使用 roving tabindex（与五子棋相同），方向键移动焦点（翻转时方向跟随屏幕方向），`Enter` / `Space` 等同点击。
- 不能操作时（AI 思考中、终局、回看历史时的对战模式）所有点 `aria-disabled="true"`，不显示可走点。
- 走子动画【建议】：棋子从起点滑到终点，140 ms，`ease-out`，用 FLIP（先记下起点位置，再用 `transform` 过渡）。`prefers-reduced-motion` 下关闭（全站已有统一规则）。
- 音效：走子用 `playMoveSound()`，终局用 `playEndSound()`。吃子、将军不另加音效。

### 6.5 Props

```ts
interface Props {
  position: Position;
  flipped?: boolean;
  compact?: boolean;                       // 无列号、--rim 8px，用于缩略图和示意图
  onMove?: (move: Move) => void;           // 不传则为只读
  allow?: (move: Move) => boolean;         // 首页只允许 4 个入口着法
  last?: Move | null;                      // 默认取 position.moves 的最后一项；首页和缩略图传 null
  arrows?: { move: Move; label?: string; kind: 'best' | 'other' }[];
  preview?: { square: Square; piece: number; step?: number }[];   // 虚影
  focus?: Square | null;                   // 外部高亮，首页悬停入口时使用
  targets?: Square[];                      // 外部指定的提示点（规则示意图使用）
  onHover?: (square: Square | null) => void;
}
```

---

## 7. P3–P4：页面

### 7.1 共享文件改动 【必须】

- `src/main.tsx`：照五子棋加 5 条懒加载路由（`XiangqiHome`、`XiangqiPlay` 的三种 `mode`、`XiangqiLearn`），每个 `XiangqiPlay` 带 `key={mode}`。
- `src/components/layout/AppShell.tsx`：把 `game === 'reversi' || game === 'gomoku'` 两处改为查一个常量 `const games = ['reversi', 'gomoku', 'xiangqi']`。页脚不加象棋的引擎信息（与五子棋一致）。
- `src/i18n/games.ts`：加 `xiangqi` 命名空间（全文见第 8 节），`hub` 加 `xiangqiDetail`。
- `src/pages/GameHub.tsx`：`entries` 改为 `['reversi', 'gomoku', 'xiangqi']`，`planned` 改为 `['chess']`。象棋缩略图用 `<XiangqiBoard compact last={null} />`，局面为开局后走 `h2e2 h9g7 h0g2 i9h9 i0h0 g6g5 h0h6 b9c7`（实现时用 `position()` 回放确认合法）。
- `src/styles/hub.css`：

```css
.game-hub { width: min(1180px, 100%); }
.game-entries { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 32px; }
.entry-board > * { width: clamp(150px, 26vh, 220px); }
.entry-board > .xiangqi-board { width: clamp(136px, 23.4vh, 198px); }   /* 9:10，使三张缩略图等高 */
.game-planned { grid-template-columns: repeat(3, 1fr); }
@media (max-width: 760px) {
  .game-entries, .game-planned { grid-template-columns: minmax(0, 1fr); }
}
```

  改完后截图对比 1440×900 和 1280×720 下的棋室首页：三张缩略图的高度相差不超过 4 px，标题和箭头图标对齐，页面不出现纵向滚动条。
- `scripts/e2e-gomoku.ts` 中断言“Chinese Chess”文本存在的那一行：象棋现在是链接，改成断言 `getByRole('link', { name: /^Chinese Chess / })`。

### 7.2 象棋首页 `XiangqiHome` 【必须】

与五子棋首页相同的双栏结构（`.home.xiangqi-home`）：左侧是开局局面的棋盘，右侧是标题、引导语和四个入口。

四个入口各对应一步红方开局着法，在棋盘上以虚影显示落点：

| 模式 | 着法（ICCS） | 中文 | WXF |
|---|---|---|---|
| 对战 AI | `h2e2` | 炮二平五 | C2.5 |
| 棋局分析 | `b0c2` | 马八进七 | H8+7 |
| 双人对战 | `c3c4` | 兵七进一 | P7+1 |
| 规则与关于 | `a0a1` | 车九进一 | R9+1 |

- 棋盘只允许这 4 步（`allow`），不显示其他可走点。四个目标点默认以 `.ghost`（不透明度 .32）显示移动后的棋子；悬停或聚焦某个入口（棋盘上或右侧列表中）时，对应虚影升到 .8，起点加 `.focus` 的黄铜细环（`box-shadow: 0 0 0 2px var(--brass)`），并画一条 `best` 样式的箭头。
- 点击棋盘上的目标点或右侧列表都进入对应模式。进入“棋局分析”时带上 `{ fromOpening: true }`，分析页从“走完马八进七之后”的局面开始（与五子棋的做法一致）。
- 右侧列表每行的坐标列显示着法名称，中文界面用中文记法，英文界面用 WXF。列宽要放得下四个汉字：

```css
.xiangqi-home .mode { grid-template-columns: 5.4em 1fr; }
.xiangqi-home .mode-sq { font-family: var(--serif); font-size: var(--step-1); letter-spacing: .04em; }
.xiangqi-home { grid-template-columns: minmax(0, clamp(260px, calc((100dvh - 230px) * .9), 520px)) minmax(0, 460px); }
```

### 7.3 对局页通用布局

使用现有的 `.play` 网格（左棋盘、右侧栏），页面容器为 `.page.xiangqi-page`（分析页另加 `.analysis-page`，对战 AI 页另加 `.xiangqi-ai-page`）。

象棋棋盘不是正方形（宽 : 高约为 9 : 10.6，含列号），棋盘列宽要按高度换算：

```css
.xiangqi-page .play { --board: clamp(320px, calc((100dvh - 230px) * .85), 580px); }
.xiangqi-page.analysis-page .play { --board: clamp(320px, calc((100dvh - 290px) * .85), 560px); }
@media (max-width: 760px) {
  .xiangqi-page > .play { grid-template: 'score' auto 'board' auto 'side' auto / minmax(0, 1fr); gap: 16px; }
  .xiangqi-page .play > .scoreboard { margin-bottom: 0; }
  .xiangqi-page .play-board { position: static; }
}
```

**对战 AI 页照抄五子棋的固定桌面框架**（`gomoku.css` 中 `.shell:has(> .main > .gomoku-ai-page)` 那一段，把类名换成 `xiangqi-ai-page`）：整页不滚动，只有棋谱区在剩余空间内滚动。

### 7.4 比分区（三种模式共用）

```
[帅] 红方            [将] 黑方
     你 / AI              AI / 你        ← 仅对战 AI 模式
     ▪▪▪（吃掉的子）       ▪▪（吃掉的子）
状态行：红方行棋 / AI 思考中 / 红方被将军 / 结果
```

- 左右两个 `.tally.xiangqi-tally`。图标是 28 px 的 `.xiangqi-piece`（红“帅”、黑“将”），代替 `.disc`。
- 名称：对战 AI 时 `strong` 显示“你”或“AI”，下面小字显示“红方”或“黑方”；其他模式 `strong` 显示“红方”“黑方”。字号沿用五子棋：`.xiangqi-tally strong { font-size: var(--step-2); }`，`.xiangqi-ai-page .xiangqi-tally strong { font-size: var(--step-1); font-weight: 500; }`。
- 吃子：每方下面一行 `.xiangqi-captured`，显示**这一方吃掉的对方棋子**，按车、马、炮、相、仕、兵的顺序排列。
- 行棋方的那一栏底边为黄铜色（沿用 `.tally.to-move`）。
- 状态行：被将军时显示“红方被将军”/“Red is in check”，文字为黄铜色（加类 `.thinking` 即可）。局面重复时在状态行后面追加“· 局面重复”/“· Repetition”，颜色 `var(--mist)`。

### 7.5 侧栏

**对战 AI**（顺序固定）：

1. 引擎区：只在加载中或失败时出现（与五子棋一致）。
2. 你执：两个单选按钮“执红（先手）”“执黑（后手）”。对局中途换边弹出现有的 `ai.restartConfirm` 对话框。执黑时棋盘翻转（黑方在下），AI 立即走第一步。
3. AI 强度：沿用五个圆点。
4. AI 最长思考时间：沿用滑块，1–30 秒，默认 3 秒。
5. 棋局历史：`XiangqiRecord`（见下）。
6. 底部按钮行：悔棋、重新开始（主按钮）。悔棋撤回到自己上一次行棋前。

**双人对战**：比分区 + 棋局历史 + 底部按钮行（悔棋、重新开始）。历史为空时显示 `xiangqi.pvpHint`。棋盘下方放一个“翻转棋盘”图标按钮（lucide `ArrowDownUp`，`.btn.icon.quiet`，`aria-label` 为 `xiangqi.flip`）。

**棋局分析**（顺序按五子棋审查后的结论：胜率 → 候选 → 局势 → 棋谱 → 引擎）：

1. **局势**（`analysis.winrate` 标题）：三段式，因为象棋和棋很多。

```
红方 46%        和 31%        23% 黑方
[████████████|▒▒▒▒▒▒▒|██████]
```

```css
.xiangqi-odds { display: grid; grid-template-columns: 1fr auto 1fr; align-items: baseline; color: var(--mist); }
.xiangqi-odds > :nth-child(2) { text-align: center; }
.xiangqi-odds > :last-child { text-align: right; }
.xiangqi-odds strong { font-size: var(--step-3); font-weight: 300; color: var(--ivory); line-height: 1; }
.xiangqi-odds > :nth-child(2) strong { font-size: var(--step-2); color: var(--mist); }
.xiangqi-odds-bar { display: flex; margin-top: 12px; height: 8px; border-radius: 1px; overflow: hidden; box-shadow: inset 0 0 0 1px #3d4656; }
.xiangqi-odds-bar .red { background: #b8432f; }
.xiangqi-odds-bar .draw { background: var(--mist-2); }
.xiangqi-odds-bar .black { background: #05070b; }
.xiangqi-odds-bar span { transition: width .4s ease; }
```

   三个百分数之和必须为 100（四舍五入后把误差加到最大的那一段）。终局时显示 100 / 0 / 0 或 0 / 100 / 0，并在下方 `hint-text` 写明终局原因。已证明（连将杀）时下方写 `xiangqi.proven`。

2. **候选着法**：标题下一行小字 `xiangqi.candidateScore`（如“红方各着法胜率”）。每行三列：着法（中文或 WXF）、该着法的**行棋方得分**（胜 + 和/2，百分数）及其下方的访问次数小字、主要变化（后续 5 步的记法，超出省略）。按访问次数排序，第一行黄铜色（沿用 `.candidates li.top`）。默认显示前 8 个，超过时显示“展开全部”按钮（沿用五子棋）。悬停一行 → 棋盘只显示该着法的箭头和变化虚影；**点击一行 → 走这步**。
3. **局势走势**：沿用 `AnalysisTrend`，`title="xiangqi.trendTitle"`，纵轴为红方得分。
4. **棋谱**：`XiangqiRecord`，点击任一着法跳到该局面。下方按钮组为 2×2 网格：导入棋谱、复制棋谱、复制 FEN、新局面。新局面在已有推演时弹确认框（沿用五子棋）。

```css
.xiangqi-record-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 14px; }
```

5. **引擎**：引擎状态行、分析次数滑块（64–1024，步长 64，默认 256；P0 基准后可调）、运行中 / 暂停 / 完成状态和进度“n / 目标 次”。
6. 棋盘下方：`MoveNavigator`，右边加“翻转棋盘”图标按钮。左右方向键前后翻手（沿用五子棋的键盘处理）。

**导入**：对话框里的文本框接受以下任一形式，并给出 `xiangqi.recordHelp` 说明：
- ICCS 着法序列：`h2e2 h9g7 h0g2`；
- 一行 FEN；
- FEN 后接 `moves` 和 ICCS 序列：`<FEN> moves h2e2 h9g7`。

  出错时沿用 `analysis.importError`（“第 n 手不合法”）；FEN 本身不合法时显示 `xiangqi.fenError`。

**复制棋谱**复制 ICCS 序列；起始局面不是标准开局时复制为 `<FEN> moves …` 的形式。**复制 FEN** 复制当前局面的 FEN。

### 7.6 `XiangqiRecord` 回合制棋谱表

三种模式共用，样式基于现有 `.moves-table`：

| # | 红方 | 黑方 |
|---|---|---|
| 1 | 炮二平五 | 马8进7 |
| 2 | 马二进三 | 车9平8 |

- 每格是一个 `.move-link` 按钮；分析模式可点击跳转，其他模式 `disabled`（样式与五子棋相同，禁用时不变灰）。
- 当前局面对应的那一格 `aria-current="step"`，背景 `rgb(200 164 90 / .1)`，文字黄铜色。分析模式下当前手之后的格子 `.future`（不透明度 .4）。
- 起始局面若为黑方先行，第一行红方格留空。
- 新着法加入时自动滚到底部（沿用五子棋的 `useLayoutEffect`）。

### 7.7 终局对话框

沿用 `Modal`，标题为 `over.youWin` / `over.youLose` / `over.draw` / `xiangqi.redWins` / `xiangqi.blackWins`，正文一行写终局原因（`xiangqi.cause.*`），按钮为“查看棋盘”和“再来一局”（沿用）。

---

## 8. 文案（`src/i18n/games.ts` 中的 `xiangqi` 命名空间）【必须】

```ts
// zhGames
hub: { …, xiangqiDetail: '9 × 10 · 楚河汉界，将死对方' },
xiangqi: {
  board: '象棋棋盘', lede: '红方先行。点击棋盘上标出的着法，选择一种玩法。',
  aiDesc: '选择执红或执黑，挑战本地 AI',
  analysisDesc: '推演局面，查看候选着法和变化',
  pvpDesc: '两人共用棋盘，轮流走子',
  learnDesc: '棋子走法、胜负规则，以及 AI 如何下棋',
  red: '红方', black: '黑方', playRed: '执红（先手）', playBlack: '执黑（后手）',
  redWins: '红方获胜', blackWins: '黑方获胜',
  toMove: '{{side}}行棋', inCheck: '{{side}}被将军', repetition: '局面重复',
  at: '{{point}}，{{piece}}', flip: '翻转棋盘',
  pieces: { K: '帅', A: '仕', B: '相', N: '马', R: '车', C: '炮', P: '兵',
            k: '将', a: '士', b: '象', n: '马', r: '车', c: '炮', p: '卒' },
  pieceNames: { K: '红帅', A: '红仕', B: '红相', N: '红马', R: '红车', C: '红炮', P: '红兵',
                k: '黑将', a: '黑士', b: '黑象', n: '黑马', r: '黑车', c: '黑炮', p: '黑卒' },
  cause: {
    mate: '将死', stalemate: '困毙：无子可走', perpetual_check: '长将判负', perpetual_chase: '长捉判负',
    repetition: '重复局面，判为和棋', material: '双方均无进攻子力，判为和棋', no_capture: '60 回合未吃子，判为和棋',
  },
  candidateScore: '{{side}}各着法得分', draw: '和', proven: '已算出连将杀',
  drawHalf: '和棋按半分计入得分。', trendTitle: '红方得分走势',
  visits: '{{n}} 次', showAll: '展开全部 {{n}} 个已搜索着法', showTop: '收起',
  analysisVisits: '分析次数', visitProgress: '{{n}} / {{target}} 次',
  copyFen: '复制 FEN', fenError: 'FEN 格式不正确',
  recordHelp: '可粘贴 ICCS 着法（如 h2e2 h9g7）、一行 FEN，或“FEN moves 着法”。',
  resetNote: '开始新局面将清空当前推演棋谱。确定继续吗？',
  pvpHint: '红方先行。点击己方棋子，再点击要走到的位置。',
  round: '回合',
  loader: { title: '正在加载象棋引擎', note: '模型约 {{size}} MB，下载后缓存在本机。' },
},

// enGames
hub: { …, xiangqiDetail: '9 × 10 · Cross the river and checkmate the general' },
xiangqi: {
  board: 'Xiangqi board', lede: 'Red moves first. Choose a game mode by clicking a marked move on the board.',
  aiDesc: 'Choose Red or Black and challenge the local AI',
  analysisDesc: 'Explore positions, candidate moves and variations',
  pvpDesc: 'Take turns on the same board',
  learnDesc: 'How the pieces move, how games end, and how the AI plays',
  red: 'Red', black: 'Black', playRed: 'Red (first)', playBlack: 'Black (second)',
  redWins: 'Red wins', blackWins: 'Black wins',
  toMove: '{{side}} to move', inCheck: '{{side}} is in check', repetition: 'Repetition',
  at: '{{point}}, {{piece}}', flip: 'Flip board',
  pieces: { K: '帅', A: '仕', B: '相', N: '马', R: '车', C: '炮', P: '兵',
            k: '将', a: '士', b: '象', n: '马', r: '车', c: '炮', p: '卒' },
  pieceNames: { K: 'red general', A: 'red advisor', B: 'red elephant', N: 'red horse', R: 'red chariot', C: 'red cannon', P: 'red soldier',
                k: 'black general', a: 'black advisor', b: 'black elephant', n: 'black horse', r: 'black chariot', c: 'black cannon', p: 'black soldier' },
  cause: {
    mate: 'Checkmate', stalemate: 'No legal move', perpetual_check: 'Perpetual check loses', perpetual_chase: 'Perpetual chase loses',
    repetition: 'Repeated position, drawn', material: 'Neither side can mate, drawn', no_capture: '60 moves without a capture, drawn',
  },
  candidateScore: '{{side}} score by move', draw: 'Draw', proven: 'Forced mate found',
  drawHalf: 'A draw counts as half a point.', trendTitle: 'Red score by move',
  visits: '{{n}} visits', showAll: 'Show all {{n}} searched moves', showTop: 'Show top candidates',
  analysisVisits: 'Analysis visits', visitProgress: '{{n}} / {{target}} visits',
  copyFen: 'Copy FEN', fenError: 'The FEN is not valid',
  recordHelp: 'Paste ICCS moves (for example h2e2 h9g7), a FEN, or "FEN moves …".',
  resetNote: 'Start a new position and clear the current line of play?',
  pvpHint: 'Red moves first. Select one of your pieces, then the point to move it to.',
  round: 'Move',
  loader: { title: 'Loading the Chinese Chess engine', note: 'The {{size}} MB model is cached on this device.' },
},
```

- 棋子字在英文界面也显示汉字（这是棋具本身的样子），`pieceNames` 只用于读屏和 `title`。
- 共享键（`home.ai`、`ai.strength`、`analysis.*`、`over.*`、`common.undo` 等）直接复用，不要重复定义。
- 加载提示中的模型大小由导出后的实际字节数换算，保留两位小数，写成常量。

规则页、关于页的长文案放在 `src/i18n/xiangqi-learn.ts`，结构同 `gomoku-learn.ts`。

---

## 9. P5：规则与关于 `Learn.tsx`

两个标签页，结构照抄 `src/gomoku/Learn.tsx`。

### 9.1 规则

1. **目标**：一段话——将死对方的帅（将），或让对方无子可走。
2. **棋子走法**：一张表，七行，每行为 `[棋子图标（红、黑各一个，22 px）] 名称 | 走法说明`。说明要写到：帅（将）和仕（士）不出九宫；相（象）走田字、不过河、塞象眼；马走日字、蹩马腿；车直走不限格；炮移动同车、吃子须隔一子；兵（卒）过河前只能前进，过河后可横走，不能后退。
3. **三张示意图**（`<figure>`，compact 棋盘，宽 `min(300px, 100%)`，用 `targets` 显示可走点，`figcaption` 说明）：
   - 马的走法与蹩马腿：中央一匹马，一侧有子挡住马腿，可走点只有 6 个；
   - 炮隔子吃：炮与对方棋子之间隔一个子，标出可吃的目标；
   - 将帅不能照面：一条直线上只剩将帅，标出因此不能走开的那个子。
4. **胜负与和棋**：有序列表——将死；困毙；长将判负；长捉判负；其余重复局面判和；60 回合（120 个半回合）未吃子判和；双方均无进攻子力判和。最后一段说明本站的重复裁决按自动规则执行，与正式比赛的裁判细则可能有出入。
5. 底部主按钮“去和 AI 下一盘”（沿用 `learn.playNow`，链接 `/xiangqi/ai`）。

**不写历史部分**，除非每条史实都能附上可核对的来源链接。不要编造年份、人名和赛事。

### 9.2 关于（技术报告体，照五子棋的 `About`）

- 标题、摘要、事实表（可训练参数 2,937,527；ONNX 文件大小按实际）。
- 1. 棋盘编码与模型结构：`XiangqiArchitecture.tsx` 结构图，复用 `src/components/Architecture.tsx` 里的 `BlockPanel`、`FigureArrow`、`FigureDefs` 和五子棋图的配色变量。图中要有：90 个格子 token（棋子嵌入 + 位置编码 + 规则摘要）→ 10 层 Transformer（宽 192、6 头、前馈 352、相对位置偏置）→ 策略头（起点向量与终点向量的缩放点积，取 2062 个动作）和价值头（均值池化 → 胜 / 和 / 负）。
- 2. 训练方法、3. 浏览器推理与树搜索、4. 实验结果：**所有数字只能来自** `D:\WorkSpace\reversi\Chess\docs\xiangqi-neural-network-design.md` 和 `Chess/experiments/px0_12mb/stream02-autodl/results.json`，并在文中写明数据来源。不确定的数字不写。
- 参考文献：AlphaZero（arXiv:1712.01815）、Transformer（arXiv:1706.03762）、Px0 / Pikafish 项目主页、MCTS-Solver（Winands et al., 2008）。只列在正文中实际引用到的。

---

## 10. 测试与验收

### 10.1 单元测试 `scripts/test-xiangqi.ts`（加入 `package.json` 的 `test:game`）

- 动作表：2062 项，与对照数据逐项相同；左右镜像后仍在表内。
- 规则：对照数据中每一局、每一个半回合的 `legal`、`terminal`、`repeats`、`clock`、`actions` 全部一致。
- FEN 往返：`toFen(fromFen(x)) === x`。
- 编码：对照 `xiangqi-model.json` 的输入向量逐项相等。
- 记法：第 4.2 节列出的全部例子，中文和 WXF 各一遍；`parseIccs` 的宽松写法。
- 搜索（用假的 evaluate，不加载模型）：一步杀不调用模型直接返回；连将杀被证明；面对对方一步杀时必须应将；终局局面不调用模型；`reroot` 后访问次数继承；取消时及时返回。
- 出着：入门和简单档在固定随机种子下的采样结果；中等档的开局变化只发生在规定手数内。
- 性能：随机走子 10 万步 < 2 秒。

### 10.2 端到端测试（加入 `scripts/e2e.ts` 的 `suites`）

- `e2e-xiangqi.ts`：棋室首页出现三个棋种入口，象棋缩略图有 32 个以内的棋子、无上一手标记；象棋首页有 4 个可点目标；悬停“对战 AI”时对应虚影变亮；点“兵七进一”进入双人对战；双人对战走完一个已知的短杀局（用 `board.ts` 事先验证过的着法序列），出现“红方获胜”对话框和“将死”原因；悔棋后对话框消失；**整个过程不请求任何 `.onnx`**；规则页三张示意图都渲染出来。
- `e2e-xiangqi-ai.ts`：禁用 WebGPU（同五子棋做法）；选执黑后棋盘翻转、AI 先走一步；人走一步后 AI 回应；只请求 `models/xiangqi.onnx`；悔棋恢复到人走之前。
- `e2e-xiangqi-analysis.ts`：从首页“马八进七”进入，显示“第 1 / 1 手”；导入一段 ICCS 棋谱后分析达到目标次数；局势三段之和为 100%；候选第一项的得分与局势中行棋方的得分一致；悬停候选显示箭头；点击候选走子；导入 FEN；复制棋谱与复制 FEN 的内容正确；左右方向键翻手。
- `e2e-layout.ts`：`routes` 加入象棋的 5 个页面。对局页的棋盘断言改为：`.xiangqi-grid` 的宽高比为 0.9 ± 0.01、整块棋盘（含列号）在视口内、单个交叉点 ≥ 30 px；三个桌面分辨率都不出现横向滚动。
- 另加手机尺寸检查（360×740、390×844、768×1024）：象棋首页、对战 AI、双人对战、分析页的棋盘宽度 = 视口宽 − 2 × 页边距（误差 2 px），不出现横向滚动。
- `e2e-version.ts` 或 `e2e-loader.ts`：离线重载后象棋模型从缓存加载。

### 10.3 截图自查

截图保存到 `shots/xiangqi/`，命名 `{desk|laptop|phone}-{home|ai|pvp|analysis|learn|hub}.png`（desk = 1440×900，laptop = 1280×720，phone = 390×844）。逐张对照：

- [ ] 棋盘木纹、线色与五子棋截图完全一致，棋盘边缘没有被裁切
- [ ] 棋子字是衬线字（Noto Serif SC），不是系统黑体；红黑两色在木纹上都清楚
- [ ] 河界文字居中、没有压线；九宫斜线、炮位兵位标记齐全
- [ ] 列号方向正确：红方在下时下方从左到右为“九 … 一”；翻转后正确
- [ ] 选中、可走点、可吃、上一手、被将军五种状态互相不混淆
- [ ] 分析页最多 3 条箭头，标签不挡棋子字
- [ ] 侧栏各节之间用横线分隔，没有出现卡片、底色块或阴影框
- [ ] 1280×720 下对战 AI 页整页不滚动，棋谱区在剩余空间内滚动，最上一行没有被裁掉半行
- [ ] 手机宽度下单列排列，棋盘铺满，按钮不挤压换行
- [ ] 中英文切换后所有文字都切换，英文界面着法为 WXF
- [ ] 棋室首页三张缩略图等高对齐，“国际象棋 · 筹备中”与上方三列对齐

### 10.4 完成标准

- `npm run lint`、`npm run build`、`npm run test:engine`、`npm run test:game`、`npm run test:e2e` 全部通过。
- 黑白棋和五子棋的所有现有测试照旧通过，截图无变化（棋室首页除外）。
- README 的“功能”和“引擎”两节补上中国象棋，模型来源与导出命令写清楚。

---

## 11. 不要做的事

- 不要修改 `D:\WorkSpace\reversi\Chess` 下已有的文件，新脚本都放在 `board-game-webui/scripts/`。
- 不要改黑白棋、五子棋的视觉和行为；共享样式需要变化时，用 `.xiangqi-*` 前缀的新类覆盖，不改原规则。
- 不要引入新的 npm 依赖（棋盘、箭头、动画都用现有的 React + CSS + SVG 完成）。
- 不要用 localStorage 保存任何东西。
- 不要自己设计新的颜色。本文档以外需要颜色时，只能用 `globals.css` 里已有的变量。
- 不要在规则引擎里逐行翻译 Px0 的 C++ 源码（见第 1.2 节）。
- 当前工作区里有未提交的五子棋改动，那是别人的工作。开工前新建分支 `feature/xiangqi`，不要回退、覆盖或顺手提交这些改动；如有冲突，先停下来问负责人。
