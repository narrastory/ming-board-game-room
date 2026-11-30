# 交接文档：在棋室中加入步步为营（Quoridor）

> 给执行者（Codex）：本文档是完整的实现规格。
> 标注 **【必须】** 的条目不要改动。标注 **【建议】** 的条目可以按实际情况调整，但要达到同样的效果。标注 **【待确认】** 的条目，开工前先问项目负责人。
> **视觉和交互已经设计完毕，并给出了具体数值。不要自行设计配色、字号、间距和交互流程。** 本文档没有写到的视觉细节，一律照抄中国象棋（`src/xiangqi/`、`src/styles/xiangqi.css`）的做法。实现后用浏览器截图自查，并对照第 11 节的验收清单逐条检查。
> 提交信息不加任何 AI 工具署名，与仓库现有提交保持一致。

---

## 0. 先读

### 0.1 两个目录

| 目录 | 作用 |
|---|---|
| `D:\WorkSpace\reversi\board-game-webui` | 网站本体（React 19 + Vite 8 + TypeScript 7，git 仓库），**本次的主要工作区** |
| `D:\WorkSpace\reversi\Quoridor` | 步步为营的训练项目（C++ 规则与搜索、PyTorch 模型）。只在这里读权重、读源码、跑导出和生成对照数据。**不要修改其中已有的文件。** |

`Quoridor/example.html` 是另一个演示页，**不要参考它的界面、配色和交互**。本文档的交互是重新设计的。

### 0.2 网站现状（必须先通读）

中国象棋是最近加入的棋种。**步步为营按中国象棋的目录结构照抄**：

| 象棋文件 | 步步为营对应文件 | 说明 |
|---|---|---|
| `src/xiangqi/actions.ts` | `src/quoridor/actions.ts` | 209 个动作的编号、记法、视角翻转 |
| `src/xiangqi/board.ts` | `src/quoridor/board.ts` | 规则、合法动作、最短路、模型输入编码 |
| `src/xiangqi/search.ts` | `src/quoridor/search.ts` | Gumbel 根搜索、批量叶子、子树复用、选着 |
| `src/xiangqi/inference.ts` | `src/quoridor/inference.ts` | 调用 ONNX、批量大小 |
| `src/xiangqi/worker.ts` | `src/quoridor/worker.ts` | Web Worker |
| `src/xiangqi/analysis.ts` | `src/quoridor/analysis.ts` | 候选整理、变化、导入导出 |
| `src/xiangqi/XiangqiBoard.tsx` | `src/quoridor/QuoridorBoard.tsx` | 棋盘组件（**本次的重点**，见第 6 节） |
| `src/xiangqi/XiangqiRecord.tsx` | `src/quoridor/QuoridorRecord.tsx` | 回合制棋谱表 |
| `src/xiangqi/Pages.tsx` | `src/quoridor/Pages.tsx` | 首页和对战 AI、双人对战、棋局分析三种模式 |
| `src/xiangqi/Learn.tsx` | `src/quoridor/Learn.tsx` | 规则与关于 |
| `src/xiangqi/XiangqiArchitecture.tsx` | `src/quoridor/QuoridorArchitecture.tsx` | 关于页的模型结构图 |
| `src/i18n/xiangqi-learn.ts` | `src/i18n/quoridor-learn.ts` | 规则页和关于页的长文案 |
| `src/styles/xiangqi.css`、`xiangqi-learn.css` | `src/styles/quoridor.css`、`quoridor-learn.css` | 样式 |
| `scripts/export-xiangqi.py` | `scripts/export-quoridor.py` | PyTorch → ONNX 导出和一致性校验 |
| `scripts/xiangqi-fixtures.py` | `scripts/quoridor-fixtures.py` | 用 C++ 原生模块生成对照数据 |
| `scripts/test-xiangqi.ts`、`test-xiangqi-search.ts` | `scripts/test-quoridor.ts`、`test-quoridor-search.ts` | 单元测试 |
| `scripts/bench-xiangqi.ts` | `scripts/bench-quoridor.ts` | 浏览器推理基准 |
| `scripts/e2e-xiangqi*.ts` | `scripts/e2e-quoridor*.ts` | 端到端测试 |

还要读、并且会小改的共享文件：`src/main.tsx`、`src/pages/GameHub.tsx`、`src/styles/hub.css`、`src/components/layout/AppShell.tsx`、`src/components/EngineLoader.tsx`、`src/config.ts`、`src/engine/loader.ts`、`src/i18n/games.ts`、`scripts/e2e.ts`、`scripts/e2e-layout.ts`、`scripts/e2e-gomoku.ts`（断言棋室首页的那几行）、`package.json`、`README.md`。

另外要读 `docs/xiangqi-integration-plan.md`（本文档的前身，很多约定相同）、`docs/gomoku-ui-review.md`（五子棋上线时的界面问题，**不能再犯**）和 `docs/HANDOFF-UI-REDESIGN.md` 第 0.1 节（引擎相关的坑）。

### 0.3 训练项目的事实（已核对）

**权重**：`D:\WorkSpace\reversi\Quoridor\artifacts\seetacloud-continuation\weights\best-round-00000790.pt`。这是纯 `state_dict`，2,575,922 字节，631,010 个参数。加载方式与 `quoridor_arena.py` 的 `load_player` 相同：

```python
data = torch.load(path, map_location="cpu", weights_only=True)
data = data.get("state_dict", data)
model = QuoridorNet(); model.load_state_dict(data, strict=True); model.eval()
```

**模型**：`Quoridor/quoridor_model.py` 中的 `QuoridorNet`。主干为固定的 `RRTRTRTRTT`（5 个残差块和 5 个 Transformer 块），宽 64，4 头。设计说明见 `Quoridor/docs/quoridor-alphazero-network-design.md`。

- 输入 `planes`：`[B,8,9,9]` float。`scalars`：`[B,2]` float。`distances`：`[B,81,81]` 整数，取值 0–25。
- 输出 `policy_logits`：`[B,209]`，**当手方视角（canonical）**。`wdl_logits`：`[B,3]`，依次是当手方的胜、和、负。标量价值 = P(胜) − P(负)。

**规则**：`Quoridor/cpp/board.hpp`、`board.cpp`（398 行）。这是项目负责人自己的代码，**可以直接逐行翻译成 TypeScript**，不存在象棋那样的许可证问题。

- 坐标：格子编号 `square = row * 9 + col`，`row` 和 `col` 都是 0–8。
- 双方：`North` 先走，开局在 `square 4`（row 0, col 4），终点是 row 8。`South` 后走，开局在 `square 76`（row 8, col 4），终点是 row 0。各有 10 堵墙。
- 动作编号，共 209 个：
  - `0–80`：兵走到 `square`。
  - `81–144`：横墙，`anchor = action - 81`；`145–208`：竖墙，`anchor = action - 145`。`anchor = r * 8 + c`，`r`、`c` 都是 0–7。
  - 横墙 `(r, c)` 挡住 `(r,c)–(r+1,c)` 和 `(r,c+1)–(r+1,c+1)` 两条上下边。
  - 竖墙 `(r, c)` 挡住 `(r,c)–(r,c+1)` 和 `(r+1,c)–(r+1,c+1)` 两条左右边。
- 墙不能重叠，也不能交叉。同一锚点不能同时有横墙和竖墙；横墙不能与左右相邻锚点上的横墙重叠；竖墙不能与上下相邻锚点上的竖墙重叠。放墙后双方都必须仍有通往终点的路。
- 兵的走法：向四个方向走一格。相邻格是对方的兵时，如果对方身后没有墙也没出界，就直跳到对方身后；否则可以斜跳到对方左右两侧中没有被墙挡住的格子。
- 终局：North 到达 row 8，或 South 到达 row 0。**规则里没有和棋。** 训练时 256 个半回合未分胜负的对局算截断，截断局不参与价值训练，所以模型的“和”概率几乎为 0。
- 视角翻转：`canonical_action(a)` 在 **North 行棋时做上下翻转**，South 行棋时不变。兵：`(8 - row) * 9 + col`；墙：`base + (7 - r) * 8 + c`。翻转是对合（做两次等于没做）。
- 编码：`Topology::observe`（`board.cpp` 末尾）。逐行照抄，并以对照数据为准（第 3.3 节）。

**项目已有的记法**（`Quoridor/quoridor_arena.py` 的 `action_index`，竞技场开局库 `Quoridor/arena/presets.json` 使用这种记法）：

- 列 `a–i` 对应 `col 0–8`，行号 `rank = 9 - row`。所以 North 的开局格是 `e9`，South 的开局格是 `e1`。兵的动作写目标格，例如 `e8`。
- 墙写成 `列 + 行号 + h/v`，列 `a–h`，行号 `1–8`：`action = base + (8 - rank) * 8 + (file - 'a')`，`base` 横墙为 81，竖墙为 145。例如 `e6h` = 81 + 2 × 8 + 4 = 101。
- 几何含义：墙名中的格子，就是墙所在 2×2 方块中 **行号较小、列在左边** 的那一格（rank 1 朝下摆棋盘时，就是左下角那一格）。

**本站沿用这套记法**，这样竞技场开局库可以直接当测试数据使用。

**搜索**：`Quoridor/cpp/search.cpp`。根节点用 Gumbel 式的逐轮减半（sequential halving），树内用改进策略做确定性选择。训练和竞技场都使用默认配置：`considered = 16`、`c_visit = 50`、`c_scale = 0.1`，每步 64 次模拟。

**Python 环境**：`C:/Users/Ming/AppData/Local/Programs/Python/Python312/python.exe`，已有 torch 2.13 和 numpy，**没有 onnx 和 onnxruntime**。允许执行 `python -m pip install onnx onnxruntime` 安装到这个解释器。原生模块已编译在 `Quoridor/build/quoridor/_quoridor_native.cp312-win_amd64.pyd`，使用前把它加入 `sys.path`。

---

## 1. 决定

### 1.1 已确定 【必须】

| 项目 | 决定 |
|---|---|
| 路由 | `#/quoridor`、`#/quoridor/ai`、`#/quoridor/pvp`、`#/quoridor/analysis`、`#/quoridor/learn` |
| 名称 | 中文 **步步为营**，英文 **Quoridor** |
| 双方 | North（先走）称 **黑方**，South（后走）称 **白方**，与黑白棋、五子棋一样黑方先行。英文 Black / White |
| 风格 | 与五子棋、象棋一致：深蓝底、黄铜强调色、衬线标题、线条分区不用卡片、木纹棋盘。**木纹直接复用五子棋的参数** |
| 模式 | 与其他棋种相同的四种：对战 AI、棋局分析、双人对战、规则与关于 |
| 计算 | 全部在浏览器中完成：ONNX Runtime Web（WebGPU，失败时回退 WASM），搜索在 Worker 中运行 |
| 状态 | 与全站一致，不保存任何用户状态 |
| 双语 | 界面文字全部中英双语。记法两种语言共用 `e8`、`e6h` 这类坐标，中文界面的棋谱表把墙显示成 `e6 横`、`d5 竖`（第 7.7 节） |
| 和棋 | 无。不加步数上限，也不判重复局面 |
| 起始局面 | 只支持标准开局。导入只接受着法序列，不做自定义摆局（步步为营几乎没有人从残局摆起） |
| 设备 | 桌面优先。宽度 ≤ 760 px 时必须切成单列，棋盘铺满宽度；触屏要能顺畅放墙（第 6.6 节） |
| 棋室首页 | 去掉“国际象棋 · 筹备中”，四个棋种排成 **2 × 2 网格**（第 8.1 节） |
| 不影响其他棋种 | 不改黑白棋、五子棋、象棋的行为和外观。共享文件只做“加一个棋种”所需的最小改动 |

### 1.2 设计原则（理解交互设计的依据，不需要实现成代码）

站在玩家的角度，步步为营的界面难在三件事。本文档的交互设计都围绕它们：

1. **放墙要准、要可撤回。** 墙夹在格子之间的窄缝里，鼠标很难对准，触屏更难。所以墙的感应区比缝隙宽得多，鼠标贴近缝隙时墙跟着指针滑动；触屏上先预览、再确认。
2. **规则要当场解释。** 玩家点了墙却放不下时，要立即说明原因：与已有的墙重叠、交叉，会堵死某一方的路，或者墙已经用完。
3. **局势的核心是距离。** 双方到终点的最短步数和剩余墙数，是这个棋唯一需要时时盯着的数字。所以它们常驻在比分区，预览墙时实时显示放下后双方距离的变化。

---

## 2. 总体结构与分阶段交付

```
public/models/quoridor.onnx                  # 新增，导出的模型
scripts/export-quoridor.py                   # 新增，导出和一致性校验
scripts/quoridor-fixtures.py                 # 新增，用原生模块生成对照数据
scripts/fixtures/quoridor-rules.json         # 新增，规则和编码的对照数据（提交到仓库）
scripts/fixtures/quoridor-model.json         # 新增，模型输出的对照数据
scripts/fixtures/quoridor-search.json        # 新增，搜索的对照数据
scripts/test-quoridor.ts                     # 新增
scripts/test-quoridor-search.ts              # 新增
scripts/bench-quoridor.ts                    # 新增
scripts/e2e-quoridor.ts                      # 新增：首页、双人对战、规则页、放墙交互
scripts/e2e-quoridor-ai.ts                   # 新增：对战 AI
scripts/e2e-quoridor-analysis.ts             # 新增：棋局分析
src/quoridor/actions.ts
src/quoridor/board.ts
src/quoridor/search.ts
src/quoridor/solver.ts                       # 【建议】双方无墙时的赛跑求解
src/quoridor/inference.ts
src/quoridor/worker.ts
src/quoridor/analysis.ts
src/quoridor/geometry.ts                     # 屏幕坐标、指针命中、墙的矩形
src/quoridor/QuoridorBoard.tsx
src/quoridor/QuoridorRecord.tsx
src/quoridor/Pages.tsx
src/quoridor/Learn.tsx
src/quoridor/QuoridorArchitecture.tsx
src/i18n/quoridor-learn.ts
src/styles/quoridor.css
src/styles/quoridor-learn.css
```

开工前新建分支 `feature/quoridor`。每个阶段提交一次或几次。**每个阶段结束时，`npm run build`、`npm run lint`、`npm run test:game` 必须全部通过。**

| 阶段 | 内容 | 门槛 |
|---|---|---|
| P0 | 模型导出、对照数据、浏览器推理基准 | ONNX 与 PyTorch 一致；拿到吞吐数据，写进提交信息 |
| P1 | 规则、记法、编码 | 与对照数据 100% 一致 |
| P2 | 搜索、Worker、加载器 | 批量为 1 时与 C++ 搜索的访问次数逐项相同；在真实浏览器里能出着 |
| P3 | 棋盘组件、本棋首页、双人对战、棋室首页 | 双人对战能下完一盘，触屏能放墙；截图过审 |
| P4 | 对战 AI、棋局分析 | e2e 通过 |
| P5 | 规则与关于 | 截图过审 |
| P6 | 全量验收：布局 e2e、手机宽度、离线缓存、README | 第 11 节清单全部打勾 |

---

## 3. P0：模型导出与对照数据

### 3.1 `scripts/export-quoridor.py` 【必须】

照 `scripts/export-xiangqi.py` 的结构写。用法：

```bash
C:/Users/Ming/AppData/Local/Programs/Python/Python312/python.exe scripts/export-quoridor.py D:/WorkSpace/reversi/Quoridor D:/WorkSpace/reversi/Quoridor/artifacts/seetacloud-continuation/weights/best-round-00000790.pt
```

脚本把 `<Quoridor>` 和 `<Quoridor>/build/quoridor` 加入 `sys.path`，再导入 `quoridor_model` 和 `_quoridor_native`。

**ONNX 接口必须与现有的 `OrtRuntime.run(input, shape)` 兼容**（`src/engine/runtime.ts`）：只有一个名为 `states` 的 float32 输入，输出名为 `policy` 和 `wdl`。导出时用一个包装模块：

- 输入 `states`：float32 `[B, 7211]`，按顺序拼接：
  - `[0, 648)`：`planes`，8 × 81，与 `board.observe()[0]` 的内存顺序相同（平面、行、列）；
  - `[648, 650)`：`scalars`；
  - `[650, 7211)`：`distances`，81 × 81 个距离档（0–25），以浮点数存放。
- 包装模块内部：
  - `planes = states[:, :648].view(B, 8, 9, 9)`，`scalars = states[:, 648:650]`，`buckets = states[:, 650:].view(B, 81, 81)`。
  - **图距离偏置**：先试 `buckets.to(torch.int64)` 加 `nn.Embedding` 查表（即原模型的写法）。导出后在 P0.3 的 WebGPU 基准中确认它能在 WebGPU 上运行并且结果正确。不行时改用独热编码：把 5 个 T 块的 `graph_bias.weight` 拼成 `[26, 20]` 的表，用 `(buckets[..., None] == torch.arange(26)).float() @ table` 一次算出，再按块切分。在提交信息里写明采用了哪一种。
  - **几何偏置**：`offsets` 是常量，导出前把每个 T 块的 `geometry_bias(offsets)` 预先算成 `[4, 81, 81]` 的常量张量，不在图里查表。
  - **价值头中取兵所在格特征的部分**：原模型用 `argmax` 加 `gather`。改为与独热平面做矩阵乘法：`pawn_features_k = board.flatten(2) @ planes[:, k].flatten(1)[:, :, None]`（k = 0、1）。`planes[:, 0]` 和 `planes[:, 1]` 都是恰好一个 1 的独热平面，结果完全相同，而且不产生 int64 运算。
  - 其余按 `QuoridorNet.forward` 原样计算。BatchNorm 处于推理模式，由 ONNX Runtime 自动折叠。
- 输出 `policy`：float32 `[B, 209]`，**原始 logits，当手方视角，不做 softmax**。
- 输出 `wdl`：float32 `[B, 3]`，**softmax 后的概率**，顺序为胜、和、负。
- `opset_version=17`，`dynamo=False`，batch 维动态。

**校验**（脚本里自动执行，失败就以非零状态退出）：

1. 用原生模块生成 96 个真实局面：`Quoridor/arena/presets.json` 的 24 个开局库局面，加上从开局随机对弈得到的 72 个局面（每局随机走 4–60 步，墙和兵各占约一半，**黑方行棋和白方行棋的局面各占一半**，要包含双方都没有墙的局面）。
2. 原始 `QuoridorNet` 前向得到参考值，ONNX Runtime（CPU）运行包装模型。在 batch 1、8、32 下比较：policy logits `atol=1e-4`，wdl `atol=1e-5`。
3. 打印文件大小。预计约 2.6 MB，**用 FP32，不做 FP16 版本**。

### 3.2 网站侧接入模型

- 模型文件放在 `public/models/quoridor.onnx`。`scripts/gen-manifest.mjs` 会自动把它加入引擎清单和 Service Worker 缓存，**不需要改**。
- `src/config.ts` 加 `QUORIDOR_MODEL_SIZE_MB`，按实际字节数 ÷ 1e6 保留两位小数。
- `src/components/EngineLoader.tsx`：`Game` 类型加 `'quoridor'`。现在加载提示里的 `size` 固定传象棋的模型大小，改成按棋种查一个表 `{ xiangqi: XIANGQI_MODEL_SIZE_MB, quoridor: QUORIDOR_MODEL_SIZE_MB }`。黑白棋和五子棋的文案里没有 `{{size}}`，不受影响。
- `src/engine/loader.ts` 末尾加：

```ts
export const useQuoridorEngine = createEngineLoader('models/quoridor.onnx', (url, gpu) =>
  new Engine<QuoridorRequest, QuoridorInfo, QuoridorOptions>(url, gpu,
    new Worker(new URL('../quoridor/worker.ts', import.meta.url), { type: 'module' })));
```

  其中 `QuoridorRequest` 是 `{ moves: readonly number[] }`，即从标准开局开始的完整动作序列。

### 3.3 `scripts/quoridor-fixtures.py`：对照数据 【必须】

用 `_quoridor_native` 生成三个 JSON 文件。它们是 TypeScript 规则、编码和搜索的**唯一判据**。随机数用固定种子，脚本可以重复运行。

**`scripts/fixtures/quoridor-rules.json`**

```jsonc
{
  "games": [{
    "moves": [13, 67, 101, ...],      // 动作编号
    "plies": [{                        // 每一步之后一项，包括开局，共 len(moves)+1 项
      "pawns": [4, 76],                // [North, South]
      "stock": [10, 10],
      "h": "0", "v": "0",              // 横墙、竖墙位集，十进制字符串（64 位，JSON 数字放不下）
      "turn": "north",
      "winner": null,                  // 或 "north" / "south"
      "pawnMoves": [13, 3, 5],         // board.pawn_moves()，保持原生模块的顺序
      "legal": [3, 5, 13, 81, ...],    // legal_actions 中为真的下标，升序
      "canonical": [77, 75, ...],      // legal 中每一项的 canonical_action
      "goalDistance": [8, 8]           // 双方到终点的最短距离（用 Python 写一个 BFS 算）
    }]
  }]
}
```

覆盖范围：

- `arena/presets.json` 全部 24 个开局，每个开局后再随机下到终局。
- 60 局随机对局，下到终局，或下满 200 个半回合为止。随机策略：有墙时以 40% 的概率放墙，否则走兵；走兵时以 70% 的概率走最短路上的一步，避免对局在原地打转。
- 手工构造（用 `Board.from_position`）：直跳、对方身后有墙时斜跳、对方在边线上时斜跳、斜跳一侧也被墙挡住、墙重叠、墙交叉、墙会堵死一方的唯一通路、一方墙已用完、四个角上的墙（`a1h`、`h8h`、`a1v`、`h8v`）。
- 文件控制在 2 MB 以内。

**`scripts/fixtures/quoridor-model.json`**：24 个局面（从上面的对局中抽取，黑白行棋各半）。每项包含 `moves`、按第 3.1 节编码的 7211 维输入（距离档那 6561 个数用 26 进制压成字符串 `"0123…"`，`0–9` 后接 `a–p`，以免文件过大）、PyTorch 输出的合法动作 logits（键为 canonical 动作编号）和 wdl。

**`scripts/fixtures/quoridor-search.json`**：用一个**确定性的假评估器**驱动原生 `SearchForest`，记录搜索结果，供 TypeScript 搜索逐项比对。假评估器的定义必须在 Python 和 TypeScript 两边一模一样：

```text
own = planes[0] 中值为 1 的格子编号（0–80，当手方视角）
opp = planes[1] 中值为 1 的格子编号
ownDist = round(planes[6][own] * 80)，oppDist = round(planes[7][opp] * 80)
logits[i] = ((i * 37 + own * 11 + opp * 5) % 23) / 6，     i = 0..208
value = tanh((oppDist - ownDist) / 5)
```

记录 30 个局面（开局、中局、残局各 10 个，包括一方没墙的局面），每个局面分别以 `simulations = 1, 8, 16, 64, 200` 新建 `SearchForest([board], seed=0)` 搜索一次（`self_play=False`，不加噪声，结果是确定的）。保存 `roots[0].action`、`visits`（非零项）、`value`、`solved`。

### 3.4 `scripts/bench-quoridor.ts`：浏览器推理基准 【必须】

参照 `scripts/bench-xiangqi.ts`。在本机 Chrome 中用 Playwright 分别加载 WASM（4 线程和单线程）和 WebGPU 会话，测 batch 1、2、4、8、16、32、64 的单次调用耗时和每秒评估局面数，各跑 20 次取中位数。结果打印成表格，**写进 P0 的提交信息**。

另外测 `encode`（TypeScript 编码，含全图 BFS）每个局面的耗时。距离表需要 81 次 BFS，所以要按墙的布局缓存（第 4.3 节）。

这个模型每个局面约 0.1 GFLOP，比象棋小得多。第 5 节中的批量和各档预算以这份数据为准。

---

## 4. P1：规则、记法与编码

### 4.1 `src/quoridor/actions.ts` 【必须】

```ts
export const SQUARES = 81, ANCHORS = 64, HORIZONTAL = 81, VERTICAL = 145, ACTIONS = 209;
export const INPUT_SIZE = 7211;
export type Player = 'north' | 'south';
export type Action = number;

export const isWall = (a: Action) => a >= HORIZONTAL;
export const isHorizontal = (a: Action) => a >= HORIZONTAL && a < VERTICAL;
export const anchorOf = (a: Action) => a - (a < VERTICAL ? HORIZONTAL : VERTICAL);  // 仅限墙
export function canonicalAction(a: Action, turn: Player): Action;  // North 行棋时上下翻转
export function actionName(a: Action): string;       // 13 → 'e8'，101 → 'e6h'
export function parseAction(text: string): Action;    // 大小写不敏感；非法时抛错
export function parseRecord(text: string): Action[];  // 见下
export function formatRecord(actions: readonly Action[]): string;  // 用空格连接 actionName
```

- `actionName` 与 `parseAction` 必须与 `quoridor_arena.py` 的 `action_index` 互为反函数。测试时遍历全部 209 个动作做往返。
- `parseRecord` 接受的宽松写法：空格、逗号、换行分隔；忽略回合号（`1.`、`12.`）；大小写不限。例：`"1. e8 e2 2. e6h d2"`、`"E8,E2,E6H"`。无法识别的词抛出 `Error('token:' + 词)`。

### 4.2 `src/quoridor/board.ts` 【必须】

数据表示（不可变对象，`play` 返回新对象）：

```ts
export interface Position {
  pawns: readonly [number, number];   // [north, south]
  stock: readonly [number, number];
  h: Uint8Array;                      // 64 个锚点，1 = 有横墙
  v: Uint8Array;                      // 64 个锚点，1 = 有竖墙
  turn: Player;
  winner: Player | null;
  moves: readonly Action[];           // 从开局起的全部动作
  wallKey: string;                    // 已放墙动作升序后用 ',' 连接，作为拓扑缓存的键
}
```

需要导出的函数：

- `initial()`；`position(moves)`：从开局回放，遇到非法动作时抛 `Error(String(手数))`，手数从 1 开始（与五子棋、象棋的约定相同）。
- `pawnMoves(p): Action[]`：**顺序与 C++ 的 `pawn_moves` 相同**（方向依次为上、右、下、左，上是 row − 1）。搜索中“一步到终点”的边顺序依赖它。
- `legalActions(p): Action[]`：升序。墙的合法性按 `board.cpp` 的做法实现：先检查重叠和交叉（`fits`），再只对切断了某方当前最短路的墙做 BFS 复查。
- `wallStatus(p, a): 'ok' | 'overlap' | 'blocks-north' | 'blocks-south' | 'no-walls' | 'game-over'`：给界面说明墙为什么不能放。`overlap` 涵盖重叠和交叉。两方都被堵死时返回 `blocks-north`。
- `play(p, a): Position | null`；`playLegal(p, a): Position`（搜索用，不检查合法性）。
- `goalDistance(p, player): number`：该方到终点的最短步数（不考虑对方的兵，与训练一致）。
- `shortestPath(p, player): number[]`：从兵的位置到终点的一条最短路线上的格子（不含起点）。并列时取 BFS 中先找到的那条，保证同一局面每次的结果相同，路线点不会跳动。
- `topology(p)`：按 `wallKey` 缓存的邻接表、双方到终点的距离表、81 × 81 距离档。缓存用 LRU，上限 2048 项。距离档只在编码时按需计算。
- `encode(positions): Float32Array`：每个局面 7211 个数，逐行照抄 `Topology::observe`，再按第 3.1 节拼接。
- `canonicalLegal(p, actions): Int32Array`：每个合法动作对应的 canonical 编号，搜索取先验时使用。

**性能**：搜索会大量调用 `legalActions` 和 `encode`。热路径上不要创建字符串，`wallKey` 只在放墙时重新生成（走兵时直接沿用父局面的）。在 `test-quoridor.ts` 里加一个计时：从开局随机走 2 万步（每步都调用 `legalActions`），Node 下应在 2 秒内完成；对 1000 个不同墙布局调用 `encode`，应在 1.5 秒内完成。

### 4.3 墙的几何（`src/quoridor/geometry.ts`）【必须】

棋盘的屏幕方向由 `bottom: Player` 决定，即哪一方的兵在屏幕下方：

- `bottom = 'south'`（白方在下）：屏幕行 `y = row`，屏幕列 `x = col`。此时 rank 9 在上，rank 1 在下，列从左到右为 `a … i`。
- `bottom = 'north'`（黑方在下）：整盘旋转 180°，`y = 8 - row`，`x = 8 - col`。此时 rank 1 在上，列从左到右为 `i … a`。

墙锚点 `(r, c)` 在屏幕上的位置记为 `(k, j)`：`bottom = 'south'` 时 `k = r, j = c`；`bottom = 'north'` 时 `k = 7 - r, j = 7 - c`。

**绘图坐标系**：棋盘内部用一个 `viewBox="0 0 44 44"` 的 SVG。格子边长 4，缝隙宽 1，格子 `(y, x)` 的左上角是 `(5x, 5y)`。

- 屏幕上的横墙 `(k, j)`：`<rect x={5j + 0.15} y={5k + 4.1} width={8.7} height={0.8} rx={0.3}>`。
- 屏幕上的竖墙 `(k, j)`：`<rect x={5j + 4.1} y={5k + 0.15} width={0.8} height={8.7} rx={0.3}>`。
- 格子中心：`(5x + 2, 5y + 2)`。

**指针命中**（鼠标和触屏共用，返回“某个格子”或“某个方向的某个墙锚点”）：

```text
输入：指针在 SVG 坐标系中的 (u, v)，上一次的墙方向 last，阈值 T（鼠标 1.3，触屏 1.7）
gx = 离 u 最近的竖缝中心（4.5 + 5j，j = 0..7）的距离
gy = 离 v 最近的横缝中心（4.5 + 5k，k = 0..7）的距离
若 min(gx, gy) > T：命中格子 (floor(v / 5), floor(u / 5))
否则：
  方向 = gy < gx ? 横 : 竖；若 gx < 0.6 且 gy < 0.6（指针正处在十字交叉处），沿用 last
  横墙：k = clamp(round((v - 4.5) / 5), 0, 7)，j = clamp(round((u - 4.5) / 5), 0, 7)
  竖墙：j = clamp(round((u - 4.5) / 5), 0, 7)，k = clamp(round((v - 4.5) / 5), 0, 7)
```

效果：指针贴近一条缝时，墙沿着这条缝跟着指针滑动，墙的中点总是落在离指针最近的十字交叉处。格子中央约 2.6 × 2.6 的区域（鼠标）是走兵区。

`geometry.ts` 导出 `screenOf(square, bottom)`、`squareAt(y, x, bottom)`、`wallRect(action, bottom)`、`wallAt(k, j, horizontal, bottom)`、`hitTest(u, v, last, coarse, bottom)`。单元测试覆盖两种朝向下的往返，以及十字交叉处沿用方向的规则。

---

## 5. P2：搜索、Worker 与难度

### 5.1 `src/quoridor/search.ts`：Gumbel 搜索 【必须】

**照 `search.cpp` 的算法翻译**，不要改成象棋那样的 PUCT。网络是用这套搜索的改进策略训练出来的，竞技场的棋力也是在这套搜索下测出来的。需要逐项对应的部分：

- `prepare`：终局节点的值是 ±1；当手方有一步就能到终点的走法时，节点直接标记为 `Exact`、值为 1，边只包含这些制胜走法（顺序同 `pawnMoves`）；否则展开全部合法动作，边按动作编号升序排列。
- `set_evaluation`：只在合法动作上对 canonical logits 做 log-softmax。
- `improved_logits`、`inner_action`、`RootRound`（逐轮减半、`considered = 16`、`phases`、`phase_budget`）、`result`。
- 循环处理：下降时如果走的是兵，并且新局面与路径上某个祖先局面完全相同（双方兵的位置、墙、墙数、行棋方都相同），就用该祖先的网络价值回传，不再向下搜索。
- `backup`：沿路径逐层取反。
- 平局判定：`std::max_element` 返回第一个最大值，`std::stable_sort` 保持原有顺序。TypeScript 实现要得到完全相同的结果，`test-quoridor-search.ts` 会逐项比对。

**在浏览器中的扩展**（C++ 版本靠多棋盘并行凑批量，网页只有一棵树，所以要在一棵树内凑批量）：

- **批量叶子**：每一批按 `RootRound` 的调度顺序取出接下来的最多 `batch` 次模拟，逐个下降。在下降路径上给边和节点加 `pending` 计数。`inner_action` 计算时，把 `visits` 换成 `visits + pending`（节点和边都换），使同一批中的多次下降分散到不同的叶子。遇到正在等待评估的叶子（`waiting`）时，这次下降作废并归还预算，本批到此为止。一批收齐后一起送 `evaluate`，再逐个回传。
- **批量为 1 时**，结果必须与 `quoridor-search.json` **逐项相同**（`action`、每个动作的 `visits`、`solved`；`value` 允许 1e-6 误差）。这是 P2 的门槛。
- **子树复用**：`reroot(position)` 与 C++ 的 `advance` 相同。新局面是当前根的子孙时（按 `moves` 前缀判断，最多向下找 2 层），保留子树，否则新建。
- **时间限制**：每批之后检查截止时间，到时立即停止。停止时如果本轮尚未完成，就按 `RootRound.best` 在当前候选中选着（先比本轮访问次数，再比改进 logits）。
- **让出主线程**：每 25 ms 让出一次，每 150 ms 回报一次进度（照象棋的 `yieldSearch`）。
- **取消**：与象棋 Worker 相同，支持 `SharedArrayBuffer` 标志和 `stop` 消息。

**结果**：

```ts
export interface Candidate { action: Action; visits: number; value: number; line: Action[]; exact?: boolean }
export interface SearchInfo {
  best: Action | null;
  value: number;            // 当手方视角，取 best 那一项的价值（见下）
  visits: number; elapsedMs: number; solved: boolean;
  moves: Candidate[];       // 访问次数 > 0 的动作
  policy?: { action: Action; prior: number }[];   // includePolicy 时给出先验最高的 16 个
  stats: { simulations: number; networkEvaluations: number; inferenceBatches: number; cycleBackups: number };
}
```

- `moves` 的排序：`best` 永远在第一位，其余按访问次数降序，次数相同时按改进 logits 降序。
- `value`：取 `best` 那条边的平均价值（未访问时取根节点的网络价值），**不取根节点所有回传的平均**。这样“局势”中的胜率与候选第一项一致（五子棋审查问题 A）。
- 每个候选的 `line`：从该子节点起，每层沿访问次数最多的边往下走，最多 8 步。

### 5.2 `src/quoridor/solver.ts`：双方无墙时的赛跑求解 【建议】

双方的墙都用完以后，只剩兵的赛跑，可以精确求解：

- 状态为 `(north, south, turn)`，墙固定。用带置换表的 α-β 搜索，只有兵的走法，深度上限为 `2 × max(双方距离) + 6`。
- 剪枝：当手方距离为 d₁、对方距离为 d₂ 时，若 d₁ ≤ d₂，当手方可能已经必胜，但跳跃会改变实际步数，所以不能只比距离，必须搜索。用“当手方距离 > 对方距离 + 2”作为必败的启发式排序，不作为结论。
- 设 30 ms 上限。证明成功时，根节点标记为 `solved`，`best` 是证明中的第一步，`value` 为 ±1。
- 单元测试：构造 3 个有跳跃的赛跑残局，用不限时的暴力搜索核对结论。

### 5.3 `src/quoridor/inference.ts` 与 `worker.ts` 【必须】

- `createQuoridorEvaluator(runtime)`：调用 `runtime.run(encode(positions), [n, 7211])`，按 209 的步长切 `policy`，按 3 的步长切 `wdl`，`value = wdl[0] - wdl[2]`。
- `QUORIDOR_GPU_MIN_BATCH` 和 `quoridorBatch(hasGpu)` 按 P0 的基准确定：取 WebGPU 开始快于 WASM 的批量作为 `GPU_MIN_BATCH`。有 GPU 时，默认批量取吞吐曲线拐点附近的值；只有 WASM 时取 8（基准显示单线程 WASM 时延过长时，可以改成 4）。在常量旁边的注释里写明依据，照 `xiangqi/inference.ts` 的写法。
- Worker 照 `src/xiangqi/worker.ts` 抄。请求里的 `game` 是 `{ moves }`，用 `position(moves)` 重建。分析树缓存的键是 `moves.join(',')`。初始化时用开局局面预热推理一次。
- Worker 内维护一个推理速度的滑动平均（局面数 / 秒，按每次搜索的实际耗时更新），供大师档估算预算（第 5.4 节）。

### 5.4 难度与出着 【必须，数字按基准调整】

在 `search.ts` 中提供 `playSearchOptions(level, seconds)` 和 `choosePlayMove(position, info, level, random)`，语义与象棋相同：

| 档位 | 预算 | 选着 |
|---|---|---|
| 入门 beginner | 1 次推理 | 20% 的概率走最短路上的一步兵；否则在先验最高的 8 个合法动作中按先验采样（温度 1） |
| 简单 easy | 1 次推理 | 能一步到终点时必走；否则在先验最高的 4 个动作中按先验的平方采样 |
| 中等 medium | 32 次 | Gumbel 选出的 `best`。前 6 个半回合内，若有候选的访问次数 ≥ 领先者的一半，且价值差 ≤ 0.05，以 25% 的概率改走它，让开局有变化 |
| 困难 hard | 128 次 | 同中等，开局变化只在前 4 个半回合 |
| 大师 master | 按时间估算 | `best`，不加随机 |

- 所有档位都受“AI 最长思考时间”限制（滑块 1–30 秒，默认 3 秒，沿用现有控件）。
- 大师档的预算 = `clamp(floor(速度 × 思考时间 × 0.8), 64, 4096)`，速度取 Worker 中的滑动平均；还没有测到速度时，按 P0 基准中当前后端的吞吐估算。`RootRound` 必须在开始前知道预算，所以用估算值；估算偏大时，由时间限制截停（第 5.1 节）。
- 所有档位：`solved` 时走证明出的着法。
- P0 基准出来后，如果纯 WASM 下 128 次模拟超过 3 秒，在提交信息中说明，并把困难档的预算改为“次数和时间先到为止”。不要因此降低大师档。

---

## 6. P3：棋盘组件 `QuoridorBoard.tsx`

**本节的数值都是定稿，照抄。**

### 6.1 结构

```tsx
<div className="quoridor-board [compact]">                 // container-type: inline-size
  <div className="quoridor-frame">
    {!compact && <div className="quoridor-ranks">…9 个行号…</div>}
    <div className="quoridor-wood">
      <span className="quoridor-goal top {black|white}" />   // 终点线，见 6.3
      <span className="quoridor-goal bottom {black|white}" />
      <div className="quoridor-grid" role="group" aria-label={t('quoridor.board')}>
        {81 个格子 button}
        <svg className="quoridor-overlay" viewBox="0 0 44 44">…</svg>
      </div>
    </div>
  </div>
  {!compact && <div className="quoridor-files">…9 个列号…</div>}
  {触屏放墙确认条，见 6.6}
</div>
```

- 格子用 CSS grid 排列，`grid-template-columns/rows: repeat(8, minmax(0, 4fr) minmax(0, 1fr)) minmax(0, 4fr)`。屏幕上 `(y, x)` 处的格子放在第 `2x + 1` 列、第 `2y + 1` 行。这样格子和缝隙的比例与 SVG 的 4 : 1 完全一致。
- 行号在棋盘左侧，列号在棋盘下方，按当前朝向显示。`bottom = 'south'` 时，左侧从上到下为 `9 … 1`，下方从左到右为 `a … i`；`bottom = 'north'` 时，左侧从上到下为 `1 … 9`，下方从左到右为 `i … a`。行号、列号也用同样的 4fr / 1fr 轨道，与格子对齐。
- `.quoridor-overlay` 盖在格子上方，`pointer-events: none`。指针事件由 `.quoridor-grid` 统一处理（第 6.5 节），格子 button 只负责键盘和读屏。
- 叠放顺序（SVG 内从下到上）：最短路线点 → 已放的墙 → 分析标记和推演预览 → 墙的预览。兵是 HTML 元素，放在格子 button 里面，层级低于 SVG。墙不会盖住兵，因为墙只画在缝隙里。

### 6.2 Props

```ts
interface Props {
  position: Position;
  bottom: Player;                      // 哪一方在屏幕下方
  compact?: boolean;                   // 无行号列号，--rim 8px，用于缩略图和示意图
  onAction?: (action: Action) => void; // 不传则只读
  allow?: (action: Action) => boolean; // 首页只允许 4 个入口动作
  disabled?: boolean;                  // AI 思考中、终局、回看历史
  last?: Action | null;                // 默认取 position.moves 的最后一项
  paths?: boolean;                     // 显示双方最短路线
  marks?: { action: Action; label?: string; kind: 'best' | 'other' }[];   // 分析候选
  preview?: { action: Action; step: number }[];                           // 推演虚影
  focusAction?: Action | null;         // 外部高亮，首页悬停入口时使用
  targets?: Action[];                  // 外部指定的提示（规则示意图）
  demoWall?: { action: Action; legal: boolean } | null;                   // 规则示意图中固定显示的预览墙
  onIntent?: (intent: Intent | null) => void;  // 当前预览的墙及其说明，供状态行显示（6.5）
}
```

### 6.3 CSS（写入 `src/styles/quoridor.css`）

```css
.quoridor-board { --rim: 14px; container-type: inline-size; position: relative; }
.quoridor-board.compact { --rim: 8px; }
.quoridor-frame { display: grid; grid-template-columns: auto minmax(0, 1fr); column-gap: 8px; }
.quoridor-board.compact .quoridor-frame { grid-template-columns: minmax(0, 1fr); }
.quoridor-ranks, .quoridor-files {
  display: grid; font-size: 12px; line-height: 1; color: var(--mist-2); text-align: center;
  font-variant-numeric: tabular-nums;
}
.quoridor-ranks { grid-template-rows: repeat(8, minmax(0, 4fr) minmax(0, 1fr)) minmax(0, 4fr); padding-block: var(--rim); align-items: center; }
.quoridor-ranks > :nth-child(even), .quoridor-files > :nth-child(even) { visibility: hidden; } /* 缝隙轨道占位 */
.quoridor-files {
  grid-template-columns: repeat(8, minmax(0, 4fr) minmax(0, 1fr)) minmax(0, 4fr);
  margin-top: 8px; padding-inline: var(--rim); margin-left: calc(1.2em + 8px);
}

/* 木纹与五子棋完全相同 */
.quoridor-wood {
  position: relative; padding: var(--rim); border-radius: 3px; border: 1px solid #8b633b;
  background: repeating-linear-gradient(3deg, #ac78500c 0 1px, transparent 1px 6px),
    linear-gradient(142deg, #e0bc82, #d3a568 60%, #c6955e);
  box-shadow: 0 9px 24px #060b14a0, inset 0 0 0 2px #f1cea16b;
}

/* 终点线：画在木框内侧，提示这一边是谁的终点 */
.quoridor-goal { position: absolute; left: var(--rim); right: var(--rim); height: 4px; border-radius: 2px; pointer-events: none; }
.quoridor-goal.top { top: calc(var(--rim) / 2 - 2px); }
.quoridor-goal.bottom { bottom: calc(var(--rim) / 2 - 2px); }
.quoridor-goal.black { background: #1c232e; }
.quoridor-goal.white { background: #f6efdd; box-shadow: 0 0 0 1px #8b633b; }
.quoridor-board.compact .quoridor-goal { height: 3px; }

/* 缝隙是比格子深一档的木色，看起来像槽 */
.quoridor-grid {
  position: relative; display: grid; aspect-ratio: 1; isolation: isolate; border-radius: 2px;
  grid-template-columns: repeat(8, minmax(0, 4fr) minmax(0, 1fr)) minmax(0, 4fr);
  grid-template-rows: repeat(8, minmax(0, 4fr) minmax(0, 1fr)) minmax(0, 4fr);
  background: #9c6f45; box-shadow: inset 0 1px 3px #4a2c1680;
  touch-action: pan-y;  /* 手机上棋盘几乎占满屏幕，平时必须能在棋盘上滑动页面 */
}
/* 有待确认的预览墙时才禁止滚动，这样按住预览墙拖动时页面不跟着动。
   浏览器在 pointerdown 时决定 touch-action，所以这个类要在预览出现时就加上。 */
.quoridor-grid.pending { touch-action: none; }
.quoridor-cell {
  position: relative; display: grid; place-items: center; min-width: 0; min-height: 0; padding: 0; border: 0;
  border-radius: 2px; background: linear-gradient(145deg, #e3c08a, #d2a56b);
  box-shadow: inset 0 1px 0 #f6dcae80, inset 0 -1px 0 #9b6d4280;
}
.quoridor-board.compact .quoridor-cell { border-radius: 1px; }
.quoridor-cell[aria-disabled='true'] { cursor: default; }
.quoridor-cell:focus-visible { z-index: 2; outline: 2px solid #3f2a1a; outline-offset: -2px; }

/* 兵：与五子棋棋子同色系，中间多一圈内环，看起来是“兵”而不是“棋子” */
.quoridor-pawn {
  position: relative; width: 72%; aspect-ratio: 1; border-radius: 50%; pointer-events: none;
  box-shadow: 0 2px 3px #3a221d80, inset 0 0 0 1px #ffffff2a;
  transition: transform .16s ease-out;
}
.quoridor-pawn::before { content: ''; position: absolute; inset: 24%; border-radius: 50%; }
.quoridor-pawn.black { background: radial-gradient(circle at 36% 24%, #44444a, #18181d 52%, #0c0c0e); }
.quoridor-pawn.black::before { border: 2px solid #ffffff30; }
.quoridor-pawn.white { background: radial-gradient(circle at 34% 24%, #fffbf0, #ede0c7 57%, #c1ac91); }
.quoridor-pawn.white::before { border: 2px solid #8a6f4d55; }
.quoridor-board.compact .quoridor-pawn::before { border-width: 1px; }
.quoridor-pawn.ghost { opacity: .45; }

/* 可走的格子：小圆点，与象棋一致 */
.quoridor-target { width: 26%; aspect-ratio: 1; border-radius: 50%; background: #7a5428b0; pointer-events: none; transition: transform .12s ease; }
.quoridor-cell.hover .quoridor-target { background: #5c3c23; transform: scale(1.3); }

/* 上一步：兵的终点画四角折线（照抄象棋 .xiangqi-point.last::after），起点画虚线圆 */
.quoridor-cell.last::after { /* 复制 .xiangqi-point.last::after 的全部声明 */ }
.quoridor-cell.from::before {
  content: ''; position: absolute; inset: 30%; border-radius: 50%; border: 2px dashed #b0782e; opacity: .8; pointer-events: none;
}

/* 步数角标（推演虚影） */
.quoridor-step {
  position: absolute; right: -6%; top: -6%; min-width: 1.5em; padding: 1px 3px; border-radius: 8px;
  background: #1c232e; color: var(--ivory); font: 600 2.2cqi/1.2 var(--font); text-align: center;
}

/* SVG 叠加层 */
.quoridor-overlay { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible; z-index: 3; }
.quoridor-wall { fill: url(#quoridor-wall-fill); stroke: #2b1a0e; stroke-width: .08; }
.quoridor-wall.last { stroke: var(--brass); stroke-width: .3; }
.quoridor-wall.drop { animation: quoridor-drop .14s ease-out; transform-box: fill-box; transform-origin: center; }
@keyframes quoridor-drop { from { opacity: 0; transform: scale(1.08); } to { opacity: 1; transform: scale(1); } }
.quoridor-wall.preview { fill: var(--brass); stroke: #7a5428; stroke-width: .1; opacity: .85; }
.quoridor-wall.invalid { fill: var(--alarm); stroke: #8c3b2e; stroke-width: .1; stroke-dasharray: .5 .35; opacity: .6; }
.quoridor-wall.ghost { opacity: .45; }
.quoridor-path { stroke: none; }
.quoridor-path.black { fill: #1c232e; opacity: .5; }
.quoridor-path.white { fill: #fffaf0; stroke: #6b4a26; stroke-width: .12; opacity: .85; }
.quoridor-path.changed { opacity: 1; }    /* 预览墙后，路线有变化的那一方 */

/* 分析标记 */
.quoridor-mark.best { fill: var(--brass); }
.quoridor-mark.other { fill: #6b4a26; opacity: .6; }
.quoridor-mark-label {
  font: 700 1.25px var(--font); font-variant-numeric: tabular-nums; text-anchor: middle; dominant-baseline: central;
  fill: #322211; paint-order: stroke; stroke: #f9dfb0; stroke-width: .3;
}
.quoridor-step-label { font: 600 1.1px var(--font); text-anchor: middle; dominant-baseline: central; fill: var(--ivory); }

@media (prefers-reduced-motion: reduce) {
  .quoridor-pawn, .quoridor-target { transition: none; }
  .quoridor-wall.drop { animation: none; }
}
```

SVG 开头定义墙的渐变（只定义一次，`id` 用 React 的 `useId()` 拼出来，避免同页多个棋盘重复）：

```tsx
<linearGradient id={…} x1="0" y1="0" x2="1" y2="1">
  <stop offset="0" stopColor="#6e4628" /><stop offset="1" stopColor="#3f2716" />
</linearGradient>
```

**最短路线点**：在路线经过的每个格子中心画 `<circle r="0.55">`，不画兵所在的格子。两方的路线经过同一格时，黑方的点左移 0.7，白方的点右移 0.7（按屏幕方向）。

**分析标记**：

- 兵的候选：在目标格中心画 `<circle r="1.45" className="quoridor-mark best|other">`，上面写标签（胜率百分数，例如 `62`，不带 `%`）。
- 墙的候选：在墙的位置画 `<rect className="quoridor-wall quoridor-mark best|other">`（尺寸同 4.3 节）。标签写在墙的中点，底下垫一个 `<rect width="3.2" height="1.8" rx="0.9" fill="#f9dfb0">` 小牌子。
- 最多显示 3 个：第 1 名 `best`，第 2、3 名 `other`。

**推演虚影**：兵走的那几步，在目标格显示 `.quoridor-pawn.ghost` 和 `.quoridor-step` 步数角标；墙的那几步，画 `.quoridor-wall.ghost`，在中点写 `.quoridor-step-label` 步数，下面垫一个 `r="0.9"`、`fill="#1c232e"` 的小圆。

**走子动画**：兵从起点滑到终点，160 ms，`ease-out`，用 FLIP（先记下起点位置，再用 `transform` 过渡）。新放的墙加 `.drop`。`prefers-reduced-motion` 下关闭。

### 6.4 显示规则 【必须】

| 状态 | 显示 |
|---|---|
| 轮到可以操作的一方 | 兵的所有合法目标格显示 `.quoridor-target`（**不需要先点选自己的兵**，因为每方只有一个兵） |
| 指针在走兵区，悬停在合法目标格上 | 该格加 `.hover` |
| 指针在墙的感应区 | 显示预览墙：合法为 `.preview`（黄铜色），不合法为 `.invalid`（警示色虚线） |
| 预览墙合法，且会改变某方的最短路 | **自动显示双方放墙后的最短路线点**，路线变化的一方加 `.changed`。状态行显示距离变化（6.5） |
| `paths` 为真 | 平时也显示双方当前的最短路线点 |
| 上一步是兵 | 起点 `.from`，终点 `.last` |
| 上一步是墙 | 那堵墙加 `.last` |
| `disabled` 或终局 | 不显示目标点和预览，所有格子 `aria-disabled="true"` |

### 6.5 鼠标与键盘交互 【必须】

**鼠标**（`pointerType === 'mouse'` 或 `'pen'`）：

- `pointermove`：用 `hitTest` 算出指针命中格子还是墙（阈值 1.3）。命中墙时显示预览，并调用 `onIntent`。
- `click`：命中合法目标格就走兵；命中合法预览墙就放墙；命中不合法的预览墙时，不做任何改动，状态行保持显示原因。
- `pointerleave`：清除预览。
- 不需要“走兵 / 放墙”模式切换，也不需要旋转键：墙的方向由指针靠近哪条缝决定。

**`Intent` 与状态行**：

```ts
type Intent =
  | { kind: 'wall'; action: Action; status: WallStatus; before: [number, number]; after: [number, number] | null }
  | { kind: 'move'; action: Action };
```

`before` 和 `after` 是放墙前后 `[黑方距离, 白方距离]`。页面收到 `Intent` 后，**用它临时替换比分区下方状态行的文字**（指针离开后恢复）：

| 情形 | 中文 | English |
|---|---|---|
| 合法，改变了距离 | 放在 e6h：黑方 6 → 6 步，白方 5 → 8 步 | Wall e6h: Black 6 → 6, White 5 → 8 steps |
| 合法，不改变距离 | 放在 e6h：双方距离不变 | Wall e6h: neither route gets longer |
| 重叠或交叉 | 这里已有墙，或会与墙交叉 | Overlaps or crosses another wall |
| 堵死黑方 / 白方 | 不能完全堵死黑方的路 | A wall may not cut Black off from the goal |
| 墙已用完 | 黑方的墙已经用完 | Black has no walls left |

距离变长的那个数字用黄铜色（`<strong className="thinking">`）。

**键盘**：

- 81 个格子使用 roving tabindex（与五子棋相同）。方向键按屏幕方向移动焦点，`Enter` / `Space` 在合法目标格上走兵。
- 按 `W` 进入放墙模式：在当前焦点格的右下角十字交叉处显示一堵横墙预览。方向键按屏幕方向移动预览，`R` 切换横竖，`Enter` 放墙，`Esc` 退出放墙模式。预览同样触发 `onIntent`。
- 用一个 `aria-live="polite"` 的隐藏元素播报：走兵后的格子名、放墙后的墙名，以及不能放墙的原因。
- 格子的 `aria-label`：`e5`；有兵时 `e5，黑方的兵` / `e5, Black pawn`；可走时 `e5，可走到这里` / `e5, legal move`。

### 6.6 触屏交互 【必须】

在触屏上，指针一离开就没有悬停，墙的缝隙又只有几个像素宽，所以墙要**先预览、后确认**：

1. 手指点在走兵区（阈值 1.7）的合法目标格上：直接走兵（走错了可以悔棋）。
2. 手指点在墙的感应区：显示一堵 **待确认的预览墙**，不立即放下。同时棋盘下方出现确认条。
3. 手指按住预览墙拖动：预览墙跟着手指移动（`pointermove` 用同一个 `hitTest`），松手后停在最后的位置。
4. 再点一下同一堵预览墙，或点确认条上的“放置”：放墙。点其他格子或“取消”：取消预览。

确认条（只在触屏上、有待确认的墙时出现，在棋盘正下方，与棋盘同宽）：

```tsx
<div className="quoridor-wall-bar" role="group" aria-label={t('quoridor.wallBar')}>
  <button className="btn icon quiet" aria-label={t('quoridor.rotate')}><RotateCw size={18} /></button>
  <span className="quoridor-wall-bar-text">{状态行同样的说明文字}</span>
  <button className="btn quiet">{t('common.cancel')}</button>
  <button className="btn primary" disabled={!合法}>{t('quoridor.place')}</button>
</div>
```

```css
.quoridor-wall-bar {
  display: grid; grid-template-columns: auto minmax(0, 1fr) auto auto; align-items: center; gap: 8px;
  margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--rule);
}
.quoridor-wall-bar-text { color: var(--mist); font-size: var(--step--1); }
```

- 旋转键以同一个十字交叉处为中心切换横竖。
- 判断触屏用 `PointerEvent.pointerType === 'touch'`，不要用屏幕宽度判断。桌面浏览器窗口缩窄时仍按鼠标交互。
- 确认条出现和消失时，棋盘不能跳动：确认条位置事先预留（`min-height` 等于按钮高度），没有待确认的墙时只显示 `quoridor.touchHint` 提示文字。

---

## 7. P3–P4：页面

### 7.1 共享文件改动 【必须】

- `src/main.tsx`：照象棋加 5 条懒加载路由（`QuoridorHome`、三种 `mode` 的 `QuoridorPlay`、`QuoridorLearn`），每个 `QuoridorPlay` 带 `key={mode}`。
- `src/components/layout/AppShell.tsx`：`games` 常量加 `'quoridor'`。
- `src/i18n/games.ts`：加 `quoridor` 命名空间（全文见第 9 节），`hub` 加 `quoridor` 和 `quoridorDetail`。
- 棋室首页见第 8.1 节。

### 7.2 本棋首页 `QuoridorHome` 【必须】

与象棋首页相同的双栏结构（`.home.quoridor-home`）：左侧是开局局面的棋盘（`bottom = 'north'`，黑兵在下方 e9），右侧是标题、引导语和四个入口。

四个入口各对应黑方的一个开局动作，在棋盘上以虚影显示：

| 模式 | 动作 | 棋盘上的样子 |
|---|---|---|
| 对战 AI | `e8` | 黑兵前方一格的虚影兵 |
| 双人对战 | `d9` | 黑兵一侧的虚影兵 |
| 规则与关于 | `f9` | 黑兵另一侧的虚影兵 |
| 棋局分析 | `d1h` | 白兵正前方的一堵虚影墙 |

- 棋盘只允许这 4 个动作（`allow`），不显示其他目标点，也不响应别处的墙预览。
- 四个虚影默认不透明度 .32。悬停或聚焦某个入口（棋盘上或右侧列表中）时，对应虚影的不透明度升到 .8：兵的虚影外面加一圈 `box-shadow: 0 0 0 2px var(--brass)`，墙的虚影改用 `.preview` 样式。
- 点击棋盘上的虚影或右侧列表，进入对应模式。棋局分析从开局局面开始（不带入 `d1h`）。
- 右侧列表每行的坐标列显示动作名，样式照抄象棋首页的 `.mode-sq`，列宽 `3.2em`。

```css
.quoridor-home { grid-template-columns: minmax(0, clamp(260px, calc((100dvh - 230px) * .95), 520px)) minmax(0, 460px); }
.quoridor-home .mode { grid-template-columns: 3.2em 1fr; }
```

### 7.3 对局页通用布局

使用现有的 `.play` 网格（左边棋盘、右边侧栏）。页面容器为 `.page.quoridor-page`，分析页另加 `.analysis-page`，对战 AI 页另加 `.quoridor-ai-page`。

```css
.quoridor-page .play { --board: clamp(320px, calc(100dvh - 210px), 600px); }
.quoridor-page.analysis-page .play { --board: clamp(320px, calc(100dvh - 270px), 580px); }
@media (max-width: 760px) {
  .quoridor-page > .play { grid-template: 'score' auto 'board' auto 'side' auto / minmax(0, 1fr); gap: 16px; }
  .quoridor-page .play > .scoreboard { margin-bottom: 0; }
  .quoridor-page .play-board { position: static; }
}
```

对战 AI 页照抄象棋的固定桌面框架（`xiangqi.css` 中 `.shell:has(> .main > .xiangqi-ai-page)` 那一段，类名换成 `quoridor-ai-page`）：整页不滚动，只有棋谱区在剩余空间内滚动。

**棋盘朝向**：

- 对战 AI：玩家的兵永远在下方（执黑时 `bottom = 'north'`，执白时 `bottom = 'south'`）。
- 双人对战、棋局分析：默认 `bottom = 'north'`（先走的黑方在下方，与象棋红方在下的习惯一致）。棋盘下方有“翻转棋盘”图标按钮（lucide `ArrowDownUp`，`.btn.icon.quiet`，`aria-label` 为 `quoridor.flip`）。

### 7.4 比分区（三种模式共用）

```
[●] 黑方 · 你                  [○] 白方 · AI
    ▮▮▮▮▮▮▮▯▯▯  7 堵墙              ▮▮▮▮▮▮▮▮▮▮  10 堵墙
    距终点 6 步                      距终点 8 步
状态行：黑方行棋 / AI 思考中 / 放墙说明（6.5）/ 结果
```

```tsx
<div className="tally quoridor-tally [to-move]">
  <span className="quoridor-pawn black" />                     // 26 px，代替 .disc
  <strong>{你 / AI / 黑方}</strong>
  <span className="tally-name">{对战 AI 时为“黑方”，否则省略}</span>
  <div className="quoridor-stock" aria-label={t('quoridor.wallsLeft', { n })}>
    {10 个 <i className={i < n ? 'on' : ''} />}<span>{t('quoridor.walls', { n })}</span>
  </div>
  <div className="quoridor-distance">{t('quoridor.distance', { n })}</div>
</div>
```

```css
.quoridor-tally { grid-template-rows: auto auto auto auto; }
.quoridor-tally .quoridor-pawn { grid-row: span 2; width: 26px; }
.quoridor-tally strong { font-size: var(--step-2); }
.quoridor-ai-page .quoridor-tally strong { font-size: var(--step-1); font-weight: 500; }
.quoridor-stock { grid-column: 1 / -1; display: flex; align-items: center; gap: 3px; margin-top: 8px; font-size: var(--step--1); color: var(--mist); }
.quoridor-stock i { width: 5px; height: 14px; border-radius: 1px; background: transparent; box-shadow: inset 0 0 0 1px var(--rule); }
.quoridor-stock i.on { background: linear-gradient(#8a5a35, #5a3a22); box-shadow: none; }
.quoridor-stock span { margin-left: 8px; font-variant-numeric: tabular-nums; }
.quoridor-distance { grid-column: 1 / -1; margin-top: 2px; font-size: var(--step--1); color: var(--mist); font-variant-numeric: tabular-nums; }
```

- 行棋方那一栏的底边为黄铜色（沿用 `.tally.to-move`）。
- 鼠标悬停某一方的比分栏时，棋盘上临时显示这一方的最短路线（`paths` 只开这一方）。

### 7.5 侧栏

**对战 AI**（顺序固定）：

1. 引擎区：只在加载中或失败时出现（与象棋一致）。
2. 你执：单选按钮“执黑（先走）”“执白（后走）”。对局中途换边时，弹出现有的 `ai.restartConfirm` 对话框。执白时 AI 立即走第一步。
3. AI 强度：沿用五个圆点。
4. AI 最长思考时间：沿用滑块，1–30 秒，默认 3 秒。
5. 显示最短路线：一个开关（复用站内已有的开关或复选框样式），默认关闭。
6. 棋局历史：`QuoridorRecord`。
7. 底部按钮行：悔棋、重新开始（主按钮）。悔棋撤回到自己上一次行动之前。

**双人对战**：比分区、显示最短路线开关（默认关闭）、棋局历史、底部按钮行（悔棋、重新开始）。历史为空时显示 `quoridor.pvpHint`。

**棋局分析**（顺序：胜率 → 候选 → 局势走势 → 棋谱 → 引擎，与象棋相同）：

1. **胜率**（`analysis.winrate` 标题）：两段式，没有和棋。照抄五子棋的 `.odds` 和 `.odds-bar`，左边是黑方，右边是白方，小圆点换成 16 px 的 `.quoridor-pawn`。两个百分数之和为 100。终局时显示 100 / 0。已证明（第 5.2 节）时下方写 `quoridor.proven`。
2. **候选着法**：标题下一行小字 `quoridor.candidateScore`（“黑方各着法胜率”）。每行三列：动作名（墙显示成 `e6 横` / `e6h`，见 7.7）、**行棋方胜率**及其下方的访问次数小字、主要变化（后续 5 步，超出时省略）。第一行黄铜色（沿用 `.candidates li.top`）。默认显示前 8 个，超出时显示“展开全部”按钮（沿用象棋）。悬停一行时，棋盘只显示这一个标记和它的变化虚影（后续 4 步）。**点击一行就走这一步。**
3. **局势走势**：沿用 `AnalysisTrend`，`title="quoridor.trendTitle"`，纵轴为黑方胜率。
4. **棋谱**：`QuoridorRecord`，点击任一着法跳到该局面。下方按钮组为两列网格：导入棋谱、复制棋谱、新局面（新局面在已有推演时弹确认框，沿用象棋）。
5. **引擎**：引擎状态行、分析次数滑块（128–4096，步长 128，默认 512，P0 基准后可以调整）、运行中 / 暂停 / 完成状态，以及进度“n / 目标 次”。
6. 棋盘下方：`MoveNavigator`，右边是“翻转棋盘”图标按钮。左右方向键前后翻手（沿用象棋的键盘处理）。注意：棋盘获得焦点时，方向键用于棋盘内移动焦点，不能同时触发翻手。

分析模式下，**棋盘始终可以操作**：可以替任一方走兵或放墙，形成新的分支（与象棋分析页一致）。

**导入**：对话框中的文本框接受第 4.1 节 `parseRecord` 的格式，说明文字为 `quoridor.recordHelp`。非法动作沿用 `analysis.importError`（“第 n 手不合法”），无法识别的词显示 `quoridor.tokenError`。

**复制棋谱**：复制 `formatRecord`，例如 `e8 e2 e6h d2`。

### 7.6 终局对话框

沿用 `Modal`。标题为 `over.youWin` / `over.youLose` / `quoridor.blackWins` / `quoridor.whiteWins`，正文为 `quoridor.reached`（“黑方的兵到达对面底线。”），按钮为“查看棋盘”和“再来一局”（沿用）。

### 7.7 `QuoridorRecord` 回合制棋谱表

三种模式共用，样式照抄 `XiangqiRecord`：

| # | 黑方 | 白方 |
|---|---|---|
| 1 | e8 | e2 |
| 2 | e6 横 | d2 |

- 兵的动作显示 `e8`。墙在中文界面显示 `e6 横`、`d5 竖`（中间一个空格），英文界面显示 `e6h`、`d5v`。用 `<span className="quoridor-wall-name">` 包住，悬停时 `title` 显示完整说明（“e6 和 f6 上方的横墙”/“Horizontal wall above e6 and f6”）。
- 当前局面对应的格子 `aria-current="step"`；分析模式中，当前手之后的格子加 `.future`（沿用象棋）。
- 新着法加入时自动滚动到底部（沿用象棋）。

---

## 8. 棋室首页

### 8.1 `src/pages/GameHub.tsx` 与 `src/styles/hub.css` 【必须】

- `entries` 改为 `['reversi', 'gomoku', 'xiangqi', 'quoridor']`。**删除 `planned` 和 `.game-planned` 列表**，`hub.chess`、`hub.soon` 两个文案键一并删除（先全局搜索，确认没有别处引用）。
- 步步为营的缩略图：`<QuoridorBoard compact bottom="north" last={null} position={…} />`，局面为开局库 `middle-04` 的着法序列（`e8 e2 e6h d2 e5v f3v e3h d5v e7h d4h c3h b5v f8 c2 g8 b2 g7`，实现时用 `position()` 回放确认合法）。
- 四个入口排成 2 × 2，每个入口改成**左图右文**的横向布局，保证 1280 × 720 下一屏放得下：

```css
.game-hub { width: min(1080px, 100%); }
.game-entries { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 48px; }
.game-entry {
  display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; column-gap: 28px;
  padding: 18px 0;
}
.entry-board { height: auto; margin-top: 0; }
.entry-board > * { width: clamp(120px, calc((100dvh - 330px) / 2), 230px); }
.entry-board > .xiangqi-board { width: calc(clamp(120px, calc((100dvh - 330px) / 2), 230px) * .9); }
.entry-caption { padding: 0; align-self: center; }
@media (max-width: 760px) {
  .game-entries { grid-template-columns: minmax(0, 1fr); }
  .entry-board > * { width: 120px; }
  .entry-board > .xiangqi-board { width: 108px; }
}
```

  `.game-entry` 原有的上边线和悬停变黄铜色保持不变。
- 改完后截图对比 1440 × 900、1280 × 720 和 390 × 844 下的棋室首页：四张缩略图的高度相差不超过 4 px，标题和箭头图标对齐；两个桌面尺寸下页面不出现纵向滚动条。
- `scripts/e2e-gomoku.ts` 等测试里断言“Coming soon / 筹备中 / Chess”的地方，改为断言四个棋种链接都存在。

---

## 9. 文案（`src/i18n/games.ts` 中的 `quoridor` 命名空间）【必须】

```ts
// zhGames
hub: { …, quoridor: '步步为营', quoridorDetail: '9 × 9 · 筑墙拦路，先到对岸者胜' },
quoridor: {
  board: '步步为营棋盘', lede: '黑方先行。点击棋盘上标出的着法，选择一种玩法。',
  aiDesc: '选择执黑或执白，挑战本地 AI',
  analysisDesc: '推演局面，查看候选着法和变化',
  pvpDesc: '两人共用棋盘，轮流行动',
  learnDesc: '走法、跳跃和放墙规则，以及 AI 如何下棋',
  black: '黑方', white: '白方', playBlack: '执黑（先走）', playWhite: '执白（后走）',
  blackWins: '黑方获胜', whiteWins: '白方获胜', reached: '{{side}}的兵到达对面底线。',
  toMove: '{{side}}行动', flip: '翻转棋盘',
  walls: '{{n}} 堵墙', wallsLeft: '剩余 {{n}} 堵墙', distance: '距终点 {{n}} 步',
  showPaths: '显示最短路线',
  pawnAt: '{{point}}，{{side}}的兵', legalAt: '{{point}}，可走到这里',
  horizontal: '横', vertical: '竖',
  wallTitleH: '{{a}} 和 {{b}} 上方的横墙', wallTitleV: '{{a}} 和 {{b}} 右侧的竖墙',
  intent: {
    change: '放在 {{wall}}：黑方 {{b0}} → {{b1}} 步，白方 {{w0}} → {{w1}} 步',
    same: '放在 {{wall}}：双方距离不变',
    overlap: '这里已有墙，或会与墙交叉',
    blocks: '不能完全堵死{{side}}的路',
    empty: '{{side}}的墙已经用完',
  },
  wallBar: '放墙', rotate: '旋转墙的方向', place: '放置',
  touchHint: '点格子之间的缝隙放墙，确认后才会落下。',
  hint: '点圆点移动兵；把鼠标移到格子之间的缝隙放墙。',
  candidateScore: '{{side}}各着法胜率', proven: '已算出必胜着法',
  trendTitle: '黑方胜率走势',
  visits: '{{n}} 次', showAll: '展开全部 {{n}} 个已搜索着法', showTop: '收起',
  analysisVisits: '分析次数', visitProgress: '{{n}} / {{target}} 次',
  recordHelp: '粘贴着法序列，例如 e8 e2 e6h d2。兵写目标格，墙写格子加 h（横）或 v（竖）。',
  tokenError: '无法识别“{{token}}”',
  resetNote: '开始新局面将清空当前推演棋谱。确定继续吗？',
  pvpHint: '黑方先行。点圆点移动兵，或在格子之间的缝隙放墙。',
  round: '回合',
  loader: { title: '正在加载步步为营引擎', note: '模型约 {{size}} MB，下载后缓存在本机。' },
},

// enGames
hub: { …, quoridor: 'Quoridor', quoridorDetail: '9 × 9 · Build walls and race to the far side' },
quoridor: {
  board: 'Quoridor board', lede: 'Black moves first. Choose a game mode by clicking a marked move on the board.',
  aiDesc: 'Choose Black or White and challenge the local AI',
  analysisDesc: 'Explore positions, candidate moves and variations',
  pvpDesc: 'Take turns on the same board',
  learnDesc: 'Moves, jumps, walls, and how the AI plays',
  black: 'Black', white: 'White', playBlack: 'Black (first)', playWhite: 'White (second)',
  blackWins: 'Black wins', whiteWins: 'White wins', reached: '{{side}} reached the far side.',
  toMove: '{{side}} to move', flip: 'Flip board',
  walls: '{{n}} walls', wallsLeft: '{{n}} walls left', distance: '{{n}} steps to go',
  showPaths: 'Show shortest routes',
  pawnAt: '{{point}}, {{side}} pawn', legalAt: '{{point}}, legal move',
  horizontal: 'h', vertical: 'v',
  wallTitleH: 'Horizontal wall above {{a}} and {{b}}', wallTitleV: 'Vertical wall right of {{a}} and {{b}}',
  intent: {
    change: 'Wall {{wall}}: Black {{b0}} → {{b1}}, White {{w0}} → {{w1}} steps',
    same: 'Wall {{wall}}: neither route gets longer',
    overlap: 'Overlaps or crosses another wall',
    blocks: 'A wall may not cut {{side}} off from the goal',
    empty: '{{side}} has no walls left',
  },
  wallBar: 'Place wall', rotate: 'Rotate wall', place: 'Place',
  touchHint: 'Tap a gap between squares to preview a wall, then confirm.',
  hint: 'Click a dot to move your pawn, or point at a gap between squares to place a wall.',
  candidateScore: '{{side}} win rate by move', proven: 'Forced win found',
  trendTitle: 'Black win rate by move',
  visits: '{{n}} visits', showAll: 'Show all {{n}} searched moves', showTop: 'Show top candidates',
  analysisVisits: 'Analysis visits', visitProgress: '{{n}} / {{target}} visits',
  recordHelp: 'Paste moves such as e8 e2 e6h d2. A pawn move names its square; a wall adds h or v.',
  tokenError: 'Cannot read "{{token}}"',
  resetNote: 'Start a new position and clear the current line of play?',
  pvpHint: 'Black moves first. Click a dot to move, or place a wall in a gap between squares.',
  round: 'Move',
  loader: { title: 'Loading the Quoridor engine', note: 'The {{size}} MB model is cached on this device.' },
},
```

- `wallTitleH` 中的 `a`、`b` 是墙名格子和它右边那一格（`e6h` → `e6`、`f6`）；`wallTitleV` 中是墙名格子和它上面那一格（`d5v` → `d5`、`d6`）。“上方”“右侧”都按 rank 1 在下、`a` 列在左的标准朝向来说。
- 状态行“行动”的默认提示：对战 AI 和双人对战中，对局的前 2 个半回合在 `toMove` 后面追加一行 `quoridor.hint`（触屏为 `quoridor.touchHint`），之后不再显示。
- 共享键（`home.ai`、`ai.strength`、`analysis.*`、`over.*`、`common.undo`、`common.cancel` 等）直接复用，不要重复定义。实现前确认 `common.cancel` 存在，不存在时在 `common` 下补上中英文。

---

## 10. P5：规则与关于 `Learn.tsx`

两个标签页，结构照抄 `src/xiangqi/Learn.tsx`。长文案放在 `src/i18n/quoridor-learn.ts`。

### 10.1 规则

正文（中文；英文照意思翻译，语气与象棋规则页相同）：

1. **目标**：双方各有一个兵，从自己一侧底线的中间出发。谁的兵先走到对面底线的任意一格，谁就获胜。
2. **轮流行动**：每次行动二选一——把兵走一格，或者放一堵墙。黑方先行。
3. **兵的走法**：向上下左右走一格，不能穿过墙。
4. **跳跃**：两个兵面对面相邻时，可以跳过对方的兵，落到它身后。对方身后有墙或是棋盘边缘时，可以斜跳到对方的左侧或右侧（这一侧同样不能有墙）。
5. **墙**：每方有 10 堵墙，每堵墙挡住两格宽。墙不能与已有的墙重叠或交叉，也**不能把任何一方的路完全堵死**，至少要给双方各留一条通往终点的路。墙一旦放下就不能移动。
6. **没有和棋**：总有一方会先到达终点。
7. 底部主按钮“去和 AI 下一盘”（沿用 `learn.playNow`，链接 `/quoridor/ai`）。

**四张示意图**（`<figure>`，compact 棋盘，宽 `min(280px, 100%)`，用 `targets` 显示可走点，`figcaption` 写说明）：

- 兵的走法：兵在中央，右侧有一堵竖墙，只有 3 个可走点。
- 直跳：两兵面对面，可走点包括跳到对方身后的那一格。
- 斜跳：两兵面对面，对方身后有一堵横墙，可走点包括对方左右两侧。
- 不能堵死：白兵被三面墙围住，用 `demoWall` 显示一堵会封住最后出口的墙（`legal: false`，警示色虚线）。

示意图的局面全部用 `position(moves)` 或直接构造 `Position` 得到，并在单元测试中检查可走点与 `pawnMoves` 一致。

**不写历史**，除非每条史实都附有可以核对的来源链接。不要编造年份、人名和赛事。

### 10.2 关于（技术报告体，照象棋的 About）

- 标题、摘要、事实表：可训练参数 631,010；ONNX 文件大小按实际；输入为 8 个平面、2 个标量和 81 × 81 的通行距离档；搜索为 Gumbel 逐轮减半。
- 1. **棋盘编码与模型结构**：`QuoridorArchitecture.tsx` 结构图，复用 `src/components/Architecture.tsx` 的 `BlockPanel`、`FigureArrow`、`FigureDefs` 和象棋结构图的配色变量。图中依次为：输入（8 个 9 × 9 平面：双方兵、横墙、竖墙、两个方向的通行边、双方到终点的距离；2 个标量：双方剩余墙数）→ 3 × 3 卷积主干 → `R R T R T R T R T T` 十个块（R 为带全局池化的残差块，T 为 81 个格子的自注意力，加几何偏置和通行图距离偏置）→ 策略头（81 个走兵 logits 和 2 × 64 个放墙 logits，共 209 个）和价值头（池化特征加双方兵所在格的特征 → 胜 / 和 / 负）。
- 2. 训练方法、3. 浏览器推理与搜索、4. 实验结果：**所有数字只能来自** `Quoridor/docs/` 下的四份文档和 `Quoridor/artifacts/` 下的原始 JSON，正文中注明数据来源。本次发布的权重是第 790 轮的冠军，训练项目里没有这一轮的竞技场报告，所以**不写这一轮的胜率**。不确定的数字不写。
- 参考文献只列正文实际引用的：AlphaZero（arXiv:1712.01815）、Gumbel AlphaZero / MuZero（Danihelka et al., ICLR 2022，“Policy improvement by planning with Gumbel”）、Transformer（arXiv:1706.03762）。

---

## 11. 测试与验收

### 11.1 单元测试（加入 `package.json` 的 `test:game`）

`scripts/test-quoridor.ts`：

- 记法：全部 209 个动作 `actionName` ↔ `parseAction` 往返；`arena/presets.json` 中的全部着法能解析并回放；`parseRecord` 的宽松写法。
- 视角翻转：全部 209 个动作在双方行棋时都是对合，并与对照数据中的 `canonical` 一致。
- 规则：对照数据中每一局、每一个半回合的 `pawns`、`stock`、`h`、`v`、`turn`、`winner`、`pawnMoves`（含顺序）、`legal`、`goalDistance` 全部一致。
- `wallStatus`：重叠、交叉、堵死黑方、堵死白方、墙用完，各至少一个用例。
- 编码：与 `quoridor-model.json` 的输入向量逐项相等。
- 几何：第 4.3 节的往返和命中测试。
- 性能：第 4.2 节的两项计时。

`scripts/test-quoridor-search.ts`（使用第 3.3 节的假评估器，不加载模型）：

- 批量为 1：与 `quoridor-search.json` 逐项一致。
- 批量为 8：每个局面的总访问次数等于预算；`best` 在批量为 1 的前 3 名之内（批量会改变路径，不要求完全相同）。
- 一步能到终点的局面不调用评估器，直接返回 `solved`。
- `reroot` 之后访问次数继承；取消后及时返回；时间到后立即停止并给出合法着法。
- 出着：入门档和简单档在固定随机种子下的采样结果；中等档的开局变化只出现在规定的手数以内。
- 赛跑求解（如果实现了第 5.2 节）：3 个残局的结论正确。

### 11.2 端到端测试（加入 `scripts/e2e.ts` 的 `suites`）

- `e2e-quoridor.ts`：棋室首页出现 4 个棋种链接，没有“筹备中”；本棋首页有 4 个可点的入口，悬停“对战 AI”时对应虚影变亮；点 `d9` 进入双人对战；**用鼠标在缝隙上悬停，预览墙出现，状态行出现距离变化，点击后墙落下，剩余墙数减 1**；在会重叠的位置悬停，出现警示色预览和原因，点击无效；用 `page.touchscreen` 模拟触屏，点缝隙出现确认条，点“放置”后墙落下；按一段事先验证过的着法序列下完一局，出现“黑方获胜”对话框；悔棋后对话框消失；**整个过程不请求任何 `.onnx` 文件**；规则页的 4 张示意图都渲染出来。
- `e2e-quoridor-ai.ts`：禁用 WebGPU（同象棋做法）；选择执白后棋盘翻转、AI 先走一步；人走一步后 AI 回应；只请求 `models/quoridor.onnx`；悔棋恢复到人走之前。
- `e2e-quoridor-analysis.ts`：导入一段棋谱后分析达到目标次数；胜率两段之和为 100%；候选第一项的胜率与“胜率”区中行棋方的数字一致；悬停候选时棋盘只剩一个标记；点击候选会走这一步；复制棋谱的内容正确；左右方向键翻手。
- `e2e-layout.ts`：`routes` 加入步步为营的 5 个页面。对局页断言：`.quoridor-grid` 宽高比为 1 ± 0.01，整块棋盘（含行号列号）在视口内，单个格子 ≥ 30 px；三个桌面分辨率都没有横向滚动。
- 手机尺寸检查（360 × 740、390 × 844、768 × 1024）：本棋首页、对战 AI、双人对战、分析页的棋盘宽度 = 视口宽度 − 2 × 页边距（误差 2 px），没有横向滚动。
- 离线：离线重新加载后，步步为营的模型从缓存加载（加到现有的 `e2e-version.ts` 或 `e2e-loader.ts`）。

### 11.3 截图自查

截图保存到 `shots/quoridor/`，命名 `{desk|laptop|phone}-{home|ai|pvp|analysis|learn|hub}.png`（desk = 1440 × 900，laptop = 1280 × 720，phone = 390 × 844）。另外截三张交互状态：`desk-wall-preview.png`（合法预览加路线变化）、`desk-wall-invalid.png`（不合法预览）、`phone-wall-confirm.png`（触屏确认条）。逐张对照：

- [ ] 木纹与五子棋截图完全一致，棋盘边缘没有被裁切
- [ ] 缝隙看得出是凹槽，格子与缝隙的比例是 4 : 1
- [ ] 终点线在正确的一边：黑方在下时，上边是黑色终点线，下边是白色终点线
- [ ] 行号、列号与格子对齐，翻转后方向正确
- [ ] 黑白两个兵在木纹上都清楚，内环可见
- [ ] 墙落在缝隙正中，两端不伸进外框；上一手的墙有黄铜描边
- [ ] 合法预览（黄铜色）与不合法预览（警示色虚线）一眼能分清
- [ ] 预览墙时，路线点和状态行的距离变化同时出现，指针离开后都消失
- [ ] 分析页最多 3 个标记，标签不挡兵
- [ ] 侧栏各节之间用横线分隔，没有卡片、底色块或阴影框
- [ ] 1280 × 720 下对战 AI 页整页不滚动，棋谱区在剩余空间内滚动
- [ ] 手机宽度下单列，棋盘铺满宽度；确认条出现时棋盘不跳动
- [ ] 中英文切换后所有文字都随之切换，中文棋谱中墙显示为“e6 横”
- [ ] 棋室首页 2 × 2 排列，四张缩略图等高，没有“筹备中”

### 11.4 完成标准

- `npm run lint`、`npm run build`、`npm run test:engine`、`npm run test:game`、`npm run test:e2e` 全部通过。
- 黑白棋、五子棋、中国象棋的现有测试照旧通过，截图没有变化（棋室首页除外）。
- README 的“功能”“引擎”两节补上步步为营：模型来源、导出命令、规则说明；开头一句改为四个棋种。

---

## 12. 不要做的事

- 不要修改 `D:\WorkSpace\reversi\Quoridor` 下已有的文件，新脚本都放在 `board-game-webui/scripts/`。
- 不要参考 `Quoridor/example.html` 的界面和交互。
- 不要改黑白棋、五子棋、象棋的视觉和行为。共享样式需要变化时，用 `.quoridor-*` 前缀的新类覆盖，不改原有规则（棋室首页除外）。
- 不要引入新的 npm 依赖。棋盘、墙、动画都用现有的 React、CSS 和 SVG 完成。
- 不要用 localStorage 保存任何东西。
- 不要自己设计新的颜色。本文档以外需要颜色时，只能用 `globals.css` 中已有的变量，或本文档和 `xiangqi.css` 中已经出现过的色值。
- 不要把搜索改成 PUCT，也不要调整 `considered`、`c_visit`、`c_scale`（见第 5.1 节）。
- 不要加步数上限、和棋或重复局面判定。
- 当前工作区如果有不属于本任务的未提交改动，不要回退、覆盖或顺手提交；遇到冲突时先停下来问负责人。
