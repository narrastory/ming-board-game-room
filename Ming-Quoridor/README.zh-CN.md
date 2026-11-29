# Ming-Quoridor

[English](README.md) | **简体中文**

**一个只有 2.6 MB、从零开始自对弈训练的标准 9×9 双人步步为营（Quoridor）AlphaZero 引擎。**

[模型结构](#模型结构) · [训练](#训练方法) · [搜索](#推理与搜索) · [棋力](#棋力) · [使用](#使用)

## 概览

Ming-Quoridor 由一个 631,010 参数的策略-价值网络 **QuoridorNet** 和 C++ 实现的批量 Gumbel AlphaZero 搜索（MCTS）组成，属于 AlphaZero 式的深度学习引擎。模型只从自己的对局中学习，没有使用人类棋谱、开局库或外部引擎。同一份权重可以通过 ONNX 在浏览器中运行。

| 项目 | 规格 |
|---|---|
| 参数量 | 631,010 |
| 权重 | `ming-quoridor-v1.pt`：2,575,922 字节（PyTorch，FP32 `state_dict`）· `ming-quoridor-v1.onnx`：3,082,209 字节（FP32） |
| 网络 | `5R+5T` 主干，宽度 64：5 个带全局池化的残差块，5 个带图距离注意力偏置的 Transformer 块 |
| 搜索 | 多树批量 Gumbel AlphaZero，根节点 16 个候选，序贯减半 |
| 发布权重 | 第 980 轮训练权重 |

## 模型结构

![QuoridorNet 前向流程与墙体感知注意力，图中相邻两格隔墙后需绕行三步](docs/model-architecture.zh-CN.png)

### 输入

网络始终**以行棋方视角、从第 8 行走向第 0 行**观察棋盘。上方（north）行棋时，整个局面先做上下翻转。策略 logits 使用这套规范坐标，`Board.canonical_action` 负责在规范坐标和引擎的绝对动作之间转换。

| 输入 | 形状 | 内容 |
|---|---|---|
| 棋子 | 2 × 9×9 | 行棋方 / 对手所在格的 one-hot 平面 |
| 墙 | 2 × 9×9 | 横墙、竖墙锚点（8×8，补零成 9×9） |
| 通行边 | 2 × 9×9 | 格 (r,c) 是否能向下通到 (r+1,c)、向右通到 (r,c+1) |
| 目标距离 | 2 × 9×9 | 每格到己方 / 对方目标行的 BFS 距离，编码为 `d/80`，不可达记 −1 |
| 墙库存 | 2 个标量 | 己方、对方剩余墙数 ÷ 10 |
| 图距离 | 81×81 索引 | 在当前墙布局下任意两格之间的最短路长度。0–23 各占一档，24 及以上合为一档，不可达单独一档，共 26 档。仅用作注意力偏置 |

通行图、两张距离图和全源距离都由 C++ 引擎计算，并按墙布局缓存。

### 主干 `RRTRTRTRTT`，宽度 64

**R：带全局池化的残差块**（82,240 参数）：
`3×3 卷积 → BN → ReLU → + Linear([通道均值, 通道最大值]) → 3×3 卷积 → BN`，与跳连相加后接 ReLU。

**T：带图偏置的 Transformer 块**（34,188 参数）：把 81 个格子作为 token，4 头自注意力（每头 16 维），配合前置 LayerNorm 的 GELU 前馈层 64→128→64。每个头在注意力分数上加两种可学习偏置：
- **几何偏置**，按 (Δ行, |Δ列|) 索引，共 17×9 = 153 项。保留行方向是因为规范视角下目标行固定；列取绝对值，使偏置左右镜像对称。
- **图距离偏置**，按两格之间考虑墙之后的最短路分档索引，共 26 项。棋盘上相邻、但被墙隔开的格子，因此可以得到不同的注意力。

```math
\ell_{ij}^{(h)}=\frac{q_i^{(h)}\cdot k_j^{(h)}}{\sqrt{16}}+b_{\mathrm{geo}}^{(h)}(\Delta r,|\Delta c|)+b_{\mathrm{graph}}^{(h)}\bigl(\beta(d_{ij})\bigr)
```

第 $h$ 个头对键索引 $j$ 上的分数做 softmax。沿通行边的最短距离 $d_{ij}$ 由 $\beta$ 分档。每个头独立学习几何偏置和通行距离偏置。

### 输出头

| 输出头 | 结构 | 输出 |
|---|---|---|
| 走棋 | 1×1 卷积 64→32 → ReLU → 1×1 卷积 32→1 | 81 个目的格 logits（普通移动、直跳和斜跳都用目的格表示） |
| 放墙 | 2×2 卷积 64→32（无填充）→ ReLU → 1×1 卷积 32→2 | 64 个横墙 + 64 个竖墙锚点 logits |
| 价值 | [全盘均值, 全盘最大值, 己方棋子格特征, 对方棋子格特征, 2 个标量]（258 维）→ Linear 258→128 → ReLU → Linear 128→3 | 行棋方的胜 / 和 / 负，搜索使用 P(胜) − P(负) |

209 个动作分为：`0–80` 走棋（`9r + c`）、`81–144` 横墙（`81 + 8r + c`）、`145–208` 竖墙（`145 + 8r + c`）。合法动作掩码由规则引擎提供，softmax 只在合法动作上计算。开局时有 3 个走棋动作和 128 个合法墙，因此走棋头的偏置初始化为 log(128/3)，让走棋和放墙的初始先验总量大致相等。

### 参数分布

| 部分 | 参数量 | 占比 |
|---|---:|---:|
| 输入层（卷积 + 标量投影 + BN） | 4,928 | 0.8% |
| 5 个残差块 | 411,200 | 65.2% |
| 5 个 Transformer 块（含图距离偏置） | 170,940 | 27.1% |
| 走棋头 | 2,113 | 0.3% |
| 放墙头 | 8,290 | 1.3% |
| 价值头 | 33,539 | 5.3% |
| **合计** | **631,010** | |

## 训练方法

每一轮训练包括四步：

1. **自对弈。** 用当前权重驱动 C++ Gumbel MCTS 下 256 局，每手 64 次模拟。对局在并行槽位中进行，一局结束后立即补入新局，根节点加入 Gumbel 噪声。搜索得到的改进策略作为策略标签。下满 256 个半回合仍未结束的对局记为截断，这些局面保留策略标签，但没有价值标签。
2. **经验回放。** 每轮经验存成压缩分片，每个局面保存 7 个棋盘整数、FP16 策略和压缩合法掩码。训练时从最近 20 轮中均匀抽样，并随机做左右镜像。
3. **参数更新。** 使用 AdamW（学习率 3e-4，权重衰减 0.01），批量 512。更新步数为 `ceil(2 × 新增局面数 / 512)`，上限 192。策略损失是合法动作上的交叉熵，价值损失是有终局结果样本的胜/和/负交叉熵。
4. **竞技场晋级。** 每 10 轮，候选与当前冠军在 24 个固定的开局、中盘和残局局面上各换边下一次，共 48 局，每手 64 次模拟。只有保守得分达到 55%，**且**配对符号置换检验 p ≤ 0.05 时，候选才晋级。训练始终从最新权重继续，冠军只作为参照。

自对弈早期在叶节点估值中混入最短路启发式 `tanh((对手距离 − 己方距离 + 0.5) / 3)`，让最初的对局更容易分出胜负。启发式权重从 0.5 起步，由截断率和循环率护栏控制逐档淡出，从第 59 轮起自对弈只使用网络估值。

| 阶段 | 轮次 | 硬件 | 训练耗时（按每轮指标累计） |
|---|---|---|---:|
| 本地 | 1–150 | RTX 5070 Ti，BF16 autocast，64 个对局槽位，8 个搜索线程 | 约 3.2 小时 |
| 云端续训 | 151–980 | RTX 2080 Ti，FP16 autocast，128 个对局槽位，9 个搜索线程 | 约 14.5 小时 |

到第 980 轮为止，训练共完成 **250,880 局自对弈**，积累 **16,701,850 个回放局面**，执行 **65,703 次优化更新**。续训一直进行到第 1289 轮，竞技场冠军在第 790 轮之后没有再被替换。随后在本地用新局面复赛 192 局，第 980 轮以 97 胜 91 负（4 局截断）胜过第 790 轮，因此被选为发布版本。详见 [docs/training.md](docs/training.md)。

先完成[构建](#构建与安装)，再在仓库根目录用 `training/` 中的脚本训练：

```bash
# 新开一次训练（第 1–150 轮使用的配置）
python -m training.train_alphazero --run runs/main --rounds 150 --device cuda \
  --precision bf16 --inference-backend cuda-graph --search-workers 8 \
  --games 256 --parallel 64 --simulations 64 --batch-size 512 --updates 192 --replay-ratio 2 \
  --heuristic-weight 0.5 --heuristic-guard 1 \
  --arena-parallel 24 --arena-search-workers 4 --arena-inference-backend cuda-graph

# 在已有训练上再追加 20 轮（所有设置从 runs/main/protocol.json 读回）
python -m training.train_alphazero --run runs/main --resume --rounds 20 --device cuda

# 对任意权重单独运行一轮竞技场
python -m training.arena --round 0 --candidate runs/main/weights/round-00000000.pt --arena-dir runs/arena
```

训练目录保存每轮权重、可恢复的检查点（模型和 AdamW 状态）、回放分片、每轮指标和竞技场状态。训练中断后会从最后提交的一轮继续。

## 推理与搜索

浏览器用 WebGPU 或 WASM 在本机执行 ONNX 推理。Worker 批量评估叶节点，对根节点候选着法逐轮减半，并复用相邻子树。若有一步获胜的着法，可直接返回该动作。

`SearchForest`（C++20，`cpp/search.cpp`）实现 Gumbel AlphaZero（Danihelka et al., ICLR 2022）：

- **根节点：** 按策略 logits（自对弈时再加 Gumbel 噪声）选出至多 16 个候选，用序贯减半分配模拟次数。最终着法取访问次数最多的候选，访问次数相同时用补全 Q 值的改进策略决定。`self_play=False` 时不加噪声，搜索结果完全确定。
- **树内：** 按改进策略确定性地选择子节点（补全 Q 值乘以 `(c_visit + 最大访问数) × c_scale`，`c_visit = 50`，`c_scale = 0.1`）。
- **精确叶子：** 已终局的局面，以及行棋方一步就能走到目标行的局面，直接给出精确值，不调用网络。
- **循环：** 若一步走棋重复了当前搜索路径上已有的局面，该次模拟就此结束，回传那个祖先节点的网络估值。
- **批量：** 多棵搜索树（每局一棵）在工作线程上并行推进，所有待评估叶子合并成一个批次送入网络。`advance` 保留实际走法对应的子树。训练代码还可以按批量档位捕获并回放 CUDA Graph。

## 棋力

**第 980 轮的项目内等级分为 1643 Elo，对公开引擎 Qudor AI Gen85 得分率 43.8%（约 −44 Elo）。**

| 对手 | 局数 | 胜–负–截断 | 第 980 轮得分率 | Elo 差（95% 区间） |
|---|---:|---|---:|---|
| 第 790 轮（本项目较早的权重） | 128 | 63–63–2 | 50.0% | +10（−16 至 +38），联合拟合 |
| 第 150 轮（等级分原点，1500） | 128 | 95–33–0 | 74.2% | +143（+104 至 +187），联合拟合 |
| [Qudor AI](https://github.com/ktoto1300/Qudor-AI) Gen85 | 48 | 21–27–0 | 43.8% | −44（−104 至 +14） |

- 项目内 Elo 来自第 50、150、790、980 轮之间的 768 局循环赛。对局从 64 个冻结局面（开局、中盘、残局）开始，每个局面换边各下一局，每手 128 次模拟。等级分用 Bradley–Terry 模型联合拟合，以第 150 轮固定为 1500 分。按起始局面做 20,000 次 bootstrap 重采样，第 980 轮的 95% 区间为 1604–1687。
- 对 Gen85 使用其中 24 个局面换边对弈，双方都在同一块 RTX 5070 Ti 上、每手 64 次模拟。差距来自中盘（5 胜 11 负），开局和残局都是 8 胜 8 负。区间跨过 0（双侧 p = 0.375）。这些结果只适用于上述局面和搜索预算，不能换算成人类等级分。

包含全部对局组合、方法和原始数据的完整报告：[benchmarks/strength-report.zh-CN.md](benchmarks/strength-report.zh-CN.md)。

## 使用

### 构建与安装

需要 Python ≥ 3.10、PyTorch、NumPy，以及支持 C++20 的编译器（GCC ≥ 10、Clang ≥ 12 或 MSVC 2022）。

```bash
git clone <this repo> Ming-Quoridor && cd Ming-Quoridor
pip install -e .                  # 通过 pybind11 编译 ming_quoridor._native
```

Windows 上使用 MinGW（例如 w64devkit）时，运行 `python setup.py build_ext --inplace --compiler=mingw32`。设置环境变量 `MING_QUORIDOR_NATIVE_ARCH=1` 会加上 `-march=native` 编译。

也可以用 CMake 构建，扩展会直接输出到 `ming_quoridor/` 目录。CMake 优先使用已安装的 pybind11，没有时改用 PyTorch 自带的 pybind11 头文件：

```bash
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release -DQUORIDOR_BUILD_PYTHON=ON -DPython_EXECUTABLE=$(which python)
cmake --build build
```

训练、评测和测试命令都在仓库根目录执行，`training/` 包不会被安装。

### Python 接口

```python
from ming_quoridor import Board, Engine, action_index, action_name

engine = Engine.load()                       # 加载自带的 ming-quoridor-v1.pt，有 CUDA 时使用 GPU
board = Board()                              # 上方（e9）先行，下方从 e1 出发
board = board.play(action_index("e8"))       # Board.play 返回新棋盘
board = board.play(action_index("e3h"))      # 墙：锚点格 + h / v

analysis = engine.analyze(board, simulations=128)
print(analysis.best, analysis.value)         # 例如 'e7'，行棋方的 P(胜) − P(负)
for move in analysis.moves[:5]:
    print(move.move, move.visits, move.policy)

board = board.play(engine.best_move(board, simulations=128))
print(board.winner, board.walls_left(board.to_move))
```

- `Board`：不可变的规则状态，提供 `play(action)`、`legal_actions()`（209 个布尔值）、`pawn_moves()`、`pawn(player)`、`walls_left(player)`、`winner`、`to_move`、`mirrored()`、`canonical_action(a)`、`snapshot()`、`Board.from_position(...)`，以及返回网络输入 `[1,8,9,9]`、`[1,2]`、`[1,81,81]` 的 `observe()`。
- `action_index("e8")` / `action_name(4)`：棋谱记法。走棋写目的格（`a9` 是左上角，上方从 `e9` 出发）；墙写锚点加 `h` 或 `v`，例如 `e3h`。
- `QuoridorNet` / `load_model()`：网络本体。`forward(planes, scalars, distances)` 返回 `Output(policy_logits, wdl_logits)`，`predict_live` 是原生搜索所需的回调。
- `SearchForest(boards, seed=0, config=SearchConfig())`：底层批量搜索。`search(evaluate, simulations, self_play)` 为每个棋盘返回一个 `RootResult`，含 `action`、`visits`、`policy`、`value`。`advance` 和 `replace` 用于在连续走棋之间复用搜索树。

### 导出 ONNX

```bash
pip install -e ".[onnx]"
python tools/export_onnx.py ming_quoridor/weights/ming-quoridor-v1.onnx
```

ONNX 模型只有一个输入 `states`（float32 `[B, 7211]`），依次是展平的 648 个棋盘平面值、2 个标量和 6,561 个图距离分档。输出为 `policy`（`[B, 209]` 规范坐标 logits，做 softmax 前需屏蔽非法动作）和 `wdl`（`[B, 3]` 概率）。脚本会在 96 个局面上、按批量 1、8、32 对照 PyTorch 输出。仓库自带的 `ming-quoridor-v1.onnx` 与该脚本的输出逐字节一致。加 `--one-hot-distances` 可以导出不使用整数 gather 的版本，用于兼容 WebGPU。

### 运行测试

```bash
pip install -e ".[test]"
python -m pytest            # 或 python -m unittest
```

26 项测试覆盖：距离与 BFS 参考实现逐项比对、原生多线程结果一致、缓冲区绑定、CUDA Graph / BF16 推理（无 CUDA 时跳过）、回放与镜像、截断局面的价值掩码、启发式淡出、断点恢复、竞技场调度与晋级判定，以及发布权重的加载和搜索。

### 复现棋力评测

```bash
# 重新生成 64 个冻结局面、核对协议，并回放全部 768 局存档对局
# （不需要权重和 GPU；--webui 指向配套的 board-game-webui 目录，
#   生成局面所用的走法采样函数在其 scripts/quoridor-fixtures.py 中）
python benchmarks/run_local.py --webui ../board-game-webui --output benchmarks/results --verify-only

# 从原始对局重算等级分、区间和 p 值（结果与 results/summary-local.json 一致）
python benchmarks/analyze_local.py benchmarks/results
```

仓库只附带第 980 轮权重。完整重跑循环赛还需要第 50、150、790 轮的权重，通过 `--weights 50=PATH 150=PATH 790=PATH` 指定，它们的 SHA-256 记录在 `benchmarks/results/protocol-local.json` 中；此外还需要支持原生 BF16 的 CUDA GPU。Gen85 对照（`benchmarks/run_external_gen85.py`）需要 [Qudor AI](https://github.com/ktoto1300/Qudor-AI) 在提交 `a647a2a0d3e37b8ccc68b50dc7c5765d470c3702` 的源码及其 Gen85 权重，两者都不随仓库分发，运行命令见脚本开头的说明。

## 目录结构

```
Ming-Quoridor/
├── cpp/                      C++20 核心
│   ├── board.hpp / board.cpp     规则、墙合法性、通行图、距离、网络输入
│   ├── search.hpp / search.cpp   多树批量 Gumbel MCTS
│   └── python_bindings.cpp       pybind11 模块 ming_quoridor._native
├── ming_quoridor/
│   ├── network.py            QuoridorNet（5R+5T）
│   ├── engine.py             加载权重、分析局面、选点
│   ├── notation.py           e8 / e3h 与动作编号互转
│   └── weights/              ming-quoridor-v1.pt、ming-quoridor-v1.onnx
├── training/                 自对弈、经验回放、竞技场晋级、训练循环、竞技场局面
├── benchmarks/               棋力评测脚本、报告与原始结果
├── tools/export_onnx.py      导出并校验 ONNX
├── tests/
└── docs/                     网络设计、训练与竞技场说明
```

## 许可证

[MIT](LICENSE)

## 致谢

- 搜索算法参考 Danihelka et al., *Policy improvement by planning with Gumbel*, ICLR 2022；残差块中的全局池化偏置思路来自 KataGo。
- [Qudor AI](https://github.com/ktoto1300/Qudor-AI)（Gen85）用作外部对战基准。
- 规则依据 Gigamic 官方 [Quoridor 规则](https://export.gigamic.com/wp-content/uploads/2021/01/INS-RULES-QUORIDOR_10-2016.pdf)。
