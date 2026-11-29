# Ming-Reversi

[English](README.md) | **简体中文**

**只有 1.7 MB 的黑白棋（Othello）引擎：小型策略价值网络 + Gumbel AlphaZero 搜索 + 精确残局求解。**

## 概览

| | |
|---|---|
| 模型 | MingNet H1（`ming-reversi-h1`） |
| 参数量 | 838,998 |
| 权重体积 | PyTorch FP16 1.7 MB（`.pt`），ONNX FP16 1.95 MB（`.onnx`） |
| 类型 | AlphaZero 式深度学习：策略价值网络 + Gumbel MCTS；剩余 ≤14 空时切换为 α-β 精确求解 |
| 运行环境 | PyTorch（CPU / CUDA），或浏览器中的 ONNX Runtime Web（WASM / WebGPU） |

### 如何训练

H1 分三个阶段训练。本仓库只包含最终权重，不含训练代码和数据。

1. **自对弈。** 早期一轮 AlphaZero 自对弈（Gumbel MCTS）共训练 1,479 轮。最好的检查点是 R1455，有 27.2 万参数。
2. **蒸馏（两轮）。** 用 R1455 以远大于对弈时的搜索量下棋：每步 128/256 次 Gumbel 模拟，≤14 空时精确求解。再用这些对局的访问分布和结果训练更大的学生网络。第二轮以最好的学生作教师，得到本仓库所用结构的 **l80c**，同等搜索下对 R1455 得分率 62.4%。
3. **用 Egaroucid 数据微调。** 在公开的 [Egaroucid](https://www.egaroucid.nyanyan.dev/) 数据上对 l80c 训练一遍，共 3858 万个局面：
   - **2550 万个局面带 Egaroucid level 17 估值**，用于训练价值输出。
   - **1300 万个局面取自 Egaroucid 自对弈棋谱，在 8–20 步随机开局之后截取。** 实际着法训练策略，终局子差训练价值，终局盘面训练归属头。
   - **验证集**是 65,535 个由 Edax 深度 15 为每个合法着法打分的局面。
   - **设置：**批大小 1024（约 37,400 步），学习率 6e-4，在这一遍内退火，单张 RTX 5070 Ti 约 58 分钟。

微调后，留出的 level 17 局面上的估值误差减半，由 9.96 子降到 4.49 子。与引擎着法的一致率从 53.8% 升到 60.1%。双方每步 64 次模拟时，H1 对 l80c 得分率 55.1%，对 R1455 为 69.5%（各 400 局）。

Egaroucid 数据的条款不允许再分发，所以未附带，需要从 Egaroucid 官网下载。

## 棋力

**每步 400 次模拟时，H1 的棋力约等于 Edax 4.7 Level 10。** 对该档得分率 48.5%（95% 区间 43.5–53.5%），约 −10 Elo。

| Edax 4.7 等级 | 胜 / 和 / 负（200 局） | H1 得分率 | 相对 Elo |
|---|---|---|---|
| 5 | 175 / 2 / 23 | **88.0%** | +346 |
| 9 | 110 / 9 / 81 | **57.3%** | +51 |
| 10 | 89 / 16 / 95 | **48.5%** | −10 |
| 12 | 69 / 9 / 122 | **36.8%** | −94 |
| 15 | 54 / 12 / 134 | **30.0%** | −147 |

- **对手设置：**Edax 单线程，关闭开局库。每档使用 100 个随机 8 步开局，每个开局双方各执黑一次，全部下到终局。
- **搜索很关键：**不加搜索、只用策略网络时，对 Level 10 的得分率只有 1.75%。
- **完整报告：**[benchmarks/strength-report.zh-CN.md](benchmarks/strength-report.zh-CN.md)，含置信区间、纯策略结果和逐开局赛果。

## 模型结构

```mermaid
flowchart TD
    A["输入 4×8×8<br/>己方子 · 对方子 · 己方合法落点 · 对方合法落点"] --> S["3×3 卷积 → 80 通道<br/>+ 6 个全局标量的线性投影<br/>GroupNorm · ReLU"]
    G["全局标量 ×6<br/>空格数 · 奇偶 · 双方行动力 · 双方子数"] --> S
    S --> B1["c"] --> B2["l"] --> B3["c"] --> B4["a"] --> B5["l"] --> B6["c"] --> B7["l"] --> B8["c"] --> B9["a"]
    B9 --> P["策略头<br/>64 个落点 logits"]
    B9 --> V["价值头<br/>胜/和/负 · 终局子差"]
    B9 --> O["归属头<br/>每格终局归属"]
```

主干宽度 80，布局 `clcalclca`：4 个卷积块（c）、3 个棋线混合块（l）、2 个注意力块（a）。卷积处理局部形状，棋线混合块沿翻子方向传递信息，注意力处理全盘的远距离关系。

**输入。**全部以行棋方视角编码：4 个 8×8 平面（己方子、对方子、己方合法落点、对方合法落点）。网络内部另外计算 6 个标量：空格数/60、空格数奇偶、双方行动力/16、双方子数/64。

**c · 卷积块**（128,400 参数）：带全局池化偏置的残差块。

```
y = ReLU(GroupNorm(Conv3×3(x)))
y = y + Linear([mean(y), max(y)])
x = ReLU(x + GroupNorm(Conv3×3(y)))
```

**l · 棋线混合块**（66,768 参数）：专为黑白棋设计。翻子只沿直线发生，所以把棋盘按 4 个方向（行、列、主对角线、副对角线）拆成 60 条线。通道分成 8 组，每组在每个方向学习一个 8×8 的线内位置混合矩阵，一层就能把信息传遍整条线。四个方向的结果用 1×1 卷积融合，再加全局池化偏置和通道 MLP（2 倍扩展），都有残差连接。导出 ONNX 时线内矩阵展开为 64×64 稠密矩阵乘法，在 WASM 中比索引收集快约 2 倍，文件大小不变。

**a · 注意力块**（52,224 参数）：64 个格子之间的全局自注意力，4 头，每头 20 维，前置 LayerNorm，MLP 2 倍扩展。位置信息用可学习的相对位置偏置，按 (|行距|, |列距|) 分为 36 类，(a, b) 与 (b, a) 同类。这种偏置在棋盘 8 种对称变换下不变。(k, 0) 类表示同行或同列相距 k，(k, k) 类表示同一对角线相距 k。

**输出头**

| 输出 | 结构 | 含义 |
|---|---|---|
| 策略 | 1×1 卷积 80→40 → ReLU → 1×1 卷积 40→1 | 64 个落点 logits，屏蔽非法落点 |
| 胜/和/负 | [均值, 最大值, 6 个标量] → Linear 166→80 → ReLU → Linear 80→3 | 行棋方的胜、和、负概率 |
| 终局子差 | 共享隐藏层 → Linear 80→1 → tanh | 终局子差 / 64 |
| 归属 | 1×1 卷积 80→1 → tanh | 每格的终局归属 |

**参数分布：**输入层 3,600（0.4%）· 4 个卷积块 513,600（61.2%）· 3 个棋线混合块 200,304（23.9%）· 2 个注意力块 104,448（12.4%）· 输出头 17,046（2.0%）。**合计 838,998。**

**搜索。**用 C++ 实现 Gumbel AlphaZero 搜索（[Danihelka et al., 2022](https://openreview.net/forum?id=bERaNdoegnO)）：

- **根节点：**保留 16 个候选着法。对弈时不加 Gumbel 噪声，结果完全确定。按序贯减半分配模拟次数，最后依据补全 Q 值的改进策略选点。
- **非根节点：**按改进策略确定性选择。
- **对称：**每个局面按哈希固定选取 8 种对称之一送入网络，相当于免费的对称集成。
- **残局：**剩余 ≤14 空时，用带置换表的 α-β 搜索精确求解整步；树内叶子 ≤10 空时用精确值代替网络估值。
- **批量：**多棵搜索树在并行线程中推进，所有待评估叶子合并成一个批次送入网络。

## 如何使用

需要 Python ≥ 3.10、PyTorch、NumPy，以及支持 C++20 的编译器（GCC ≥ 10、Clang ≥ 12 或 MSVC 2022）。

```bash
pip install -e .
python -m pytest -q tests                  # 7 项测试
python examples/analyze.py f5d6c3d3c4      # 分析局面
```

Windows 上若使用 MinGW（如 w64devkit），运行 `python setup.py build_ext --inplace --compiler=mingw32`。设置 `MING_REVERSI_NATIVE_ARCH=1` 可按本机 CPU 优化编译。

### Python 接口

```python
from ming_reversi import Board, Engine, parse_square

engine = Engine.load()               # 自带权重，有 CUDA 时使用 FP16
board = Board()
board.play(parse_square("f5"))

analysis = engine.analyze(board, simulations=400)
print(analysis.best, analysis.value, analysis.exact)
for move in analysis.moves:
    print(move.move, move.visits, move.value)

board.play(engine.best_move(board, simulations=400))
```

| 名称 | 作用 |
|---|---|
| `Board` | 位棋盘，a1 = 0 … h8 = 63（`行 × 8 + 列`），自动处理强制弃权。提供 `legal_moves()`（64 位掩码）、`play()`、`is_terminal()`、`counts()`、`outcome_for(color)`、`encode()` |
| `MingNet`、`load_model()` | 网络本体，`forward` 返回 `Output(logits, wdl, score, ownership)` |
| `MCTS` | 同时搜索多个局面，`search(model, simulations=n)` 返回每个根节点的访问次数、改进策略和选中着法 |
| `solve_endgame(board)` | 精确求解（≤20 空），返回（胜负值，全部最优着法的掩码） |

### 导出 ONNX

```bash
pip install -e ".[onnx]"
python tools/export_onnx.py ming_reversi/weights/ming-reversi-h1.onnx
```

输入为 `states`（float32 `[B,4,8,8]`），输出为 `policy`、`wdl`、`score`、`ownership`，可直接在 [onnxruntime-web](https://onnxruntime.ai/docs/tutorials/web/) 中推理。Chrome 4 线程 WASM 下每秒约评估 600–800 个局面。

### 复现 Edax 测试

从 [Edax 发布页](https://github.com/abulmo/edax-reversi/releases)下载 Edax 4.7 和 `eval.7z`，把 `eval.dat` 放到可执行文件旁的 `data/` 目录，然后运行：

```bash
python benchmarks/edax_match.py --edax path/to/wEdax-x86-64-v3.exe --depth 10 --pairs 100 \
    --seed 20261129 --simulations 400 --edax-processes 16 --workers 8
```

## 目录结构

```
Ming-Reversi/
├── cpp/            C++20 核心：位棋盘、精确残局求解、Gumbel MCTS、pybind11 绑定
├── ming_reversi/   Python 包（network.py、search.py、engine.py）与 weights/
├── benchmarks/     Edax 对战脚本、原始结果、完整棋力报告
├── examples/       局面分析示例
├── tools/          ONNX 导出
└── tests/
```

## 许可证与致谢

代码与权重以 [MIT](LICENSE) 许可证发布。

- [Edax](https://github.com/abulmo/edax-reversi)（Richard Delorme）：对战基准，并为验证集打分。
- 部分训练数据来自 [Egaroucid](https://www.egaroucid.nyanyan.dev/)。
- 搜索参考 Danihelka et al., *Policy improvement by planning with Gumbel*, ICLR 2022；全局池化偏置来自 KataGo。
