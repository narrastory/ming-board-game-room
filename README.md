# Ming-Reversi

**一个只有 1.7 MB 的黑白棋（Othello）神经网络引擎。**

Ming-Reversi 由一个 83.9 万参数的策略-价值网络 **MingNet** 和 C++ 实现的 Gumbel AlphaZero 搜索组成，残局阶段切换为精确求解。权重以 FP16 存储只有 1.7 MB（ONNX 1.95 MB），可以直接放进静态网页，在浏览器里用 WebAssembly / WebGPU 运行，同时棋力可以和经典引擎 Edax 的中等深度搜索抗衡。

| | |
|---|---|
| 参数量 | 838,998 |
| 权重大小 | 1.7 MB（PyTorch, FP16）/ 1.95 MB（ONNX, FP16） |
| 对 Edax 深度 10 | 得分率 46.3%（200 局） |
| 对 Edax 深度 5 | 得分率 87.5%（200 局） |
| 搜索 | Gumbel AlphaZero 多树批量搜索，≤14 空精确求解 |

## 与 Edax 的对战

对手为 [Edax 4.7](https://github.com/abulmo/edax-reversi)（官方 Windows x86-64-v3 版本，单线程，关闭开局库，固定搜索深度）。Ming-Reversi 每步 400 次模拟，剩余 14 个空格起整步精确求解。每个深度用 100 个随机 8 手开局，每个开局双方各执黑一次，共 200 局，所有对局下到终局。

| Edax 深度 | 胜 | 和 | 负 | Ming-Reversi 得分率 | 约合 Elo 差 | 平均子差 | 子差中位数 |
|---|---|---|---|---|---|---|---|
| 5 | 173 | 4 | 23 | **87.5%** | +338 | +0.6 | +3 |
| 10 | 86 | 13 | 101 | **46.3%** | −26 | −16.1 | −6 |
| 12 | 71 | 13 | 116 | **38.8%** | −80 | −19.5 | −22 |
| 15 | 52 | 14 | 134 | **29.5%** | −151 | −24.1 | −30 |

- 得分率 =（胜 + 0.5 × 和）/ 局数。200 局的 95% 置信区间约为 ±7 个百分点。
- 赢棋多为小胜，输棋常是大比分（深度 5 时得分率 87.5%，平均子差却只有 +0.6），这是因为网络优化的是胜率而不是子差。
- 对局环境：AMD Ryzen 9 9950X + NVIDIA RTX 5070 Ti。复现方法见[下文](#复现对-edax-的测试)。

## 模型结构

```mermaid
flowchart TD
    A["输入 4×8×8<br/>己方子 · 对方子 · 己方合法落点 · 对方合法落点"] --> S["3×3 卷积 → 80 通道<br/>+ 6 个全局标量的线性投影<br/>GroupNorm · ReLU"]
    G["全局标量 ×6<br/>空格数 · 奇偶 · 双方行动力 · 双方子数"] --> S
    S --> B1["c  卷积块"] --> B2["l  棋线混合块"] --> B3["c  卷积块"] --> B4["a  注意力块"] --> B5["l  棋线混合块"] --> B6["c  卷积块"] --> B7["l  棋线混合块"] --> B8["c  卷积块"] --> B9["a  注意力块"]
    B9 --> P["策略头<br/>64 个落点 logits"]
    B9 --> V["价值头<br/>胜/和/负 · 终局子差"]
    B9 --> O["归属头<br/>每格终局归属"]
```

主干宽度 80，布局 `clcalclca`：4 个卷积块、3 个棋线混合块、2 个注意力块交替排列。卷积负责相邻格子的局部形状，棋线混合块沿翻子方向传递信息，注意力块负责全盘的远距离关系。

### 输入

全部以**行棋方视角**编码，网络对黑白对称：

| 输入 | 内容 |
|---|---|
| 4 个 8×8 平面 | 己方棋子、对方棋子、己方合法落点、对方合法落点 |
| 6 个全局标量（网络内部计算） | 空格数 / 60、空格数奇偶、己方行动力 / 16、对方行动力 / 16、己方子数 / 64、对方子数 / 64 |

### 三种积木

**c · 卷积块**（128,400 参数）：带全局池化偏置的残差块。

```
y = ReLU(GroupNorm(Conv3×3(x)))
y = y + Linear([mean(y), max(y)])        # 全盘均值和最大值偏置每个通道
x = ReLU(x + GroupNorm(Conv3×3(y)))
```

**l · 棋线混合块**（66,768 参数）：专为黑白棋设计。翻子只沿 8 个方向的直线发生，所以把棋盘拆成 4 个方向（行、列、主对角线、副对角线）共 60 条线。通道分成 8 组，每组每个方向学习一个 8×8 的“线内位置混合矩阵”，一层就能把信息传遍整条线，作用相当于沿线方向的全连接。四个方向的结果拼接后用 1×1 卷积融合，再加全局池化偏置和通道 MLP（扩展 2 倍），均为残差连接。导出 ONNX 时，线内矩阵在图内展开成 64×64 的稠密矩阵，计算全部变成矩阵乘法，在 WebAssembly 中比索引收集快约 2 倍，文件大小不变。

**a · 注意力块**（52,224 参数）：64 个格子之间的全局自注意力（4 头，每头 20 维，前置 LayerNorm，MLP 扩展 2 倍）。位置信息使用**可学习的相对位置偏置**：两个格子按 (|行距|, |列距|) 归入 36 类（(a, b) 与 (b, a) 视为同一类），每个头每类一个偏置值，加在注意力分数上。这样的偏置在棋盘的 8 种旋转/翻转下完全不变；其中 (k, 0) 恰好是“同行或同列相距 k”，(k, k) 恰好是“同一对角线相距 k”，注意力可以直接学会更关注能互相翻子的格子。

### 输出头

| 输出 | 结构 | 含义 |
|---|---|---|
| 策略 | 1×1 卷积 80→40 → ReLU → 1×1 卷积 40→1 | 64 个落点的 logits，非法落点被屏蔽 |
| 胜/和/负 | [全盘均值, 全盘最大值, 6 个标量] → Linear 166→80 → ReLU → Linear 80→3 | 行棋方的胜、和、负概率 |
| 终局子差 | 与上共享隐藏层 → Linear 80→1 → tanh | 预测终局子差 / 64 |
| 归属 | 1×1 卷积 80→1 → tanh | 每一格终局属于哪一方 |

### 参数分布

| 部分 | 参数量 | 占比 |
|---|---|---|
| 输入层（卷积 + 标量投影 + 归一化） | 3,600 | 0.4% |
| 4 个卷积块 | 513,600 | 61.2% |
| 3 个棋线混合块 | 200,304 | 23.9% |
| 2 个注意力块 | 104,448 | 12.4% |
| 输出头 | 17,046 | 2.0% |
| **合计** | **838,998** | |

## 搜索

`ming_reversi.MCTS` 是 C++ 实现的 Gumbel AlphaZero 搜索（Danihelka et al., 2022）：

- 根节点取 16 个候选着法（对弈时不加 Gumbel 噪声，取先验最高的 16 个，搜索结果完全确定），按序贯减半（Sequential Halving）分配模拟次数，最终按补全 Q 值的改进策略选点；非根节点按改进策略确定性选择。
- 推理时，每个局面按哈希固定选择 8 种棋盘对称之一输入网络，再把策略映射回原棋盘，相当于免费的对称集成。
- 根节点剩余 ≤ 14 个空格时整步精确求解，树内叶子 ≤ 10 个空格时用精确值代替网络估值。精确求解器是带置换表的 α-β 搜索。
- 多棵搜索树并行推进（多线程），所有树的待评估叶子合并成一个批次送入网络。

## 快速开始

需要 Python ≥ 3.10、PyTorch、NumPy，以及支持 C++20 的编译器（GCC ≥ 10、Clang ≥ 12 或 MSVC 2022）。

```bash
git clone <this repo> Ming-Reversi && cd Ming-Reversi
pip install -e .
python -m pytest -q tests          # 7 项测试
python examples/play.py            # 在终端里和引擎下棋（你执黑）
python examples/analyze.py f5d6c3d3c4
```

Windows 上若使用 MinGW（例如 w64devkit），可以运行 `python setup.py build_ext --inplace --compiler=mingw32`。设置环境变量 `MING_REVERSI_NATIVE_ARCH=1` 会按本机 CPU 优化编译。

### Python 接口

```python
from ming_reversi import Board, Engine, parse_square, square_name

engine = Engine.load()                 # 加载自带权重，有 CUDA 时自动使用 GPU（FP16）
board = Board()
board.play(parse_square("f5"))

analysis = engine.analyze(board, simulations=400)
print(analysis.best, analysis.value, analysis.exact)   # 例如 'd6', 胜率差, 是否精确解
for move in analysis.moves:
    print(move.move, move.visits, move.value)

board.play(engine.best_move(board, simulations=400))
```

- `Board`：位棋盘。a1 为 0、h8 为 63，编号为 `行 × 8 + 列`。强制弃权自动处理，提供 `legal_moves()`（64 位掩码）、`play()`、`is_terminal()`、`counts()`、`outcome_for(color)`、`encode()` 等。
- `MingNet` / `load_model()`：网络本体，`forward` 返回 `Output(logits, wdl, score, ownership)`。
- `MCTS`：可同时搜索多个局面，`search(model, simulations=n)` 返回每个根节点的访问次数、改进策略和选中的着法。
- `solve_endgame(board)`：精确求解（≤ 20 个空格），返回（胜负值，全部最优着法的掩码）。

### 导出到浏览器

```bash
pip install -e ".[onnx]"
python tools/export_onnx.py ming_reversi/weights/ming-reversi-h1.onnx
```

ONNX 模型的输入为 `states`（float32 [B,4,8,8]），输出为 `policy`、`wdl`、`score`、`ownership`，可直接用 [onnxruntime-web](https://onnxruntime.ai/docs/tutorials/web/) 在浏览器里推理。参考速度（Chrome，4 线程 WASM）：每秒约 600–800 次局面评估。仓库自带的 `ming-reversi-h1.onnx` 即由此脚本生成。

## 复现对 Edax 的测试

```bash
# 从 https://github.com/abulmo/edax-reversi/releases 下载 Edax 及其 eval.dat（放在可执行文件旁的 data/ 目录）
python benchmarks/edax_match.py --edax path/to/wEdax-x86-64-v3.exe --depth 10 --pairs 100 --simulations 400
```

开局由固定种子生成，同样的参数会得到同样的开局。上表的原始结果保存在 `benchmarks/results/edax-h1.jsonl`。

## 目录结构

```
Ming-Reversi/
├── cpp/                      # C++20 核心
│   ├── board.hpp / board.cpp     位棋盘、合法着法、翻子
│   ├── endgame.cpp               精确残局求解
│   ├── search.hpp / search_tree.cpp / search_forest.cpp   Gumbel MCTS
│   └── bindings.cpp / search_bindings.cpp                 pybind11 绑定
├── ming_reversi/
│   ├── network.py            # MingNet 模型结构
│   ├── search.py             # 搜索接口
│   ├── engine.py             # 高层接口：加载权重、分析、选点
│   └── weights/
│       ├── ming-reversi-h1.pt     PyTorch 权重（FP16，1.7 MB）
│       └── ming-reversi-h1.onnx   ONNX 权重（FP16，1.95 MB）
├── examples/                 # 终端对弈、局面分析
├── benchmarks/edax_match.py  # 与 Edax 对战
├── tools/export_onnx.py      # 导出 ONNX
└── tests/                    # 棋盘、残局求解、模型、引擎测试
```

## 许可证

[MIT](LICENSE)

## 致谢

- [Edax](https://github.com/abulmo/edax-reversi)（Richard Delorme）：用作对战基准。
- Gumbel AlphaZero 搜索参考 Danihelka et al., *Policy improvement by planning with Gumbel*, ICLR 2022；全局池化偏置的思路来自 KataGo。
