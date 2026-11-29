# Ming-Gomoku

[English](README.md) | **简体中文**

**15×15 自由五子棋引擎：149 万参数的策略-价值网络 + C++ 原生 MCTS。**

[模型结构](#模型结构) · [训练](#训练方法) · [搜索](#推理与搜索) · [棋力](#棋力) · [使用](#使用)

## 概览

Ming-Gomoku 由深度学习策略-价值网络 **GomokuNet** 和 AlphaZero 风格的蒙特卡洛树搜索组成。搜索在根节点使用 Gumbel 选点，多棵树批量推理，并检查立即成五与必须封堵的战术。规则为 15×15 棋盘、无禁手，连成五子及以上获胜。

| 项目 | 规格 |
|---|---|
| 参数量 | 1,490,700 |
| 权重 | `ming-gomoku-v1.pt` 6.0 MB（PyTorch state dict，FP32）/ `ming-gomoku-v1.onnx` 6.69 MB（FP32） |
| 模型类型 | 策略-价值网络（棋线混合 + 窗口/全盘注意力）+ AlphaZero 风格 MCTS |
| 训练方式 | **仅监督预训练**：在 FS15x 数据集上训练 2 轮，发布权重未经过自对弈训练 |
| 棋力 | 约 1865 本地 Elo（Yixin 2018 = 1500）；对 Carbon、Yixin、Rapfi 合计 49 胜 3 和 20 负 |

## 模型结构

![GomokuNet 模型图，包含棋线混合、普通与移位窗口、全盘注意力以及两个输出头](docs/model-architecture.zh-CN.png)

### 网络（GomokuNet）

3×3 卷积将两个输入平面映射为 225 个 128 维 token。棋线混合与注意力组成三个阶段，后接 LayerNorm。策略 MLP 从每个 token 的 128 维经 64 维映射到一个 logit。结果 MLP 将均值和最大值池化拼接后从 256 维经 128 维映射到三个 logits。

**输入。** 两个 15×15 二值平面，以行棋方视角编码：第一个是己方棋子，第二个是对方棋子。着法编号为 `行 × 15 + 列`，天元 H8 为 112。搜索使用的估值为 P(胜) − P(负)。

**棋线块**（84,096 参数）。五连只沿直线形成，所以棋线块沿四个方向传递信息。先做 LayerNorm，再做 9×9 逐通道卷积：每个通道只在一条直线上有 9 个可训练权重，横、竖、主对角线、副对角线各 32 个通道，每个方向能看到两侧各 4 个点。卷积结果经过 GELU 和线性投影后残差相加，再接前置归一化的 MLP（128→256→128，GELU）。

**注意力块**（4 头 × 32 维，前置归一化，MLP 扩展 2 倍，残差连接）。5×5 窗口注意力在铺满棋盘的 9 个窗口内计算。平移版本先把棋盘循环平移 2 格，再屏蔽绕过棋盘边缘后才相邻的点对。全盘注意力覆盖全部 225 个点。位置信息使用每个头独立的可学习相对位置偏置，按无序对 (max(|行差|,|列差|), min(|行差|,|列差|)) 分类，因此在 8 种棋盘对称变换下不变。5×5 窗口有 15 类，全盘有 120 类。

```math
\operatorname{Attn}(Q,K,V)=\operatorname{softmax}\!\left(\frac{QK^\top}{\sqrt{32}}+B+M\right)V
```

可学习相对位置偏置记为 $B$。加性掩码 $M$ 在移位窗口中屏蔽跨边界回卷的点对，在普通窗口和全盘注意力中为零。

| 部分 | 参数量 | 占比 |
|---|---|---|
| 输入卷积（3×3，2→128） | 2,432 | 0.2% |
| 3 个棋线块 | 252,288 | 16.9% |
| 6 个窗口注意力块（普通 + 平移） | 795,240 | 53.3% |
| 3 个全盘注意力块 | 398,880 | 26.8% |
| 末端 LayerNorm | 256 | 0.0% |
| 策略头 | 8,321 | 0.6% |
| 结果头 | 33,283 | 2.2% |
| **合计** | **1,490,700** | |

## 训练方法

发布的权重来自**监督学习，而不是自对弈强化学习**。训练数据是 ModelScope 数据集 [`sigmoid/katago-gomoku-distill-2025.5`](https://www.modelscope.cn/datasets/sigmoid/katago-gomoku-distill-2025.5) 的 `fs15x_label28b` 部分（KataGo 训练数据格式的 NPZ 分片），网络学习预测其中的落子策略和胜/负/和标签。`training/` 中的 AlphaZero 自对弈脚本可以在此基础上微调，但只做过一次 24 局的小试，结果没有发布。

策略项使用含有效落点软标签的样本，结果项使用整个批次。

```math
\mathcal L=H(\pi_{\mathrm{teacher}},\pi_{\mathrm{model}})+H(q_{\mathrm{teacher}},q_{\mathrm{model}})
```

| 设置 | 数值 |
|---|---|
| 训练数据 | 每轮 63,940,096 个局面，共 2 轮（127,880,192 个样本，334,732 步） |
| 数据增强 | 每个样本随机取 8 种棋盘对称之一 |
| 损失 | 策略软标签交叉熵（屏蔽已落子点）+ 胜/负/和交叉熵 |
| 优化器 | AdamW，学习率 3e-4，权重衰减 0.015，预热 2,000 步，之后余弦衰减到 0.1 倍学习率 |
| 批大小 / 精度 | 384，CUDA 上 BF16 自动混合精度 |
| 硬件 / 用时 | 单张 NVIDIA RTX 4090 D，约 5 小时 53 分（约 6,050 样本/秒） |
| 验证集（25,600 个局面） | 策略损失 1.811，策略 top-1 准确率 69.4%，胜/负/和损失 0.461 |

复现方法如下。数据从 ModelScope 下载，逐个校验 SHA-256；下载总量超过 20 GiB 或下载后剩余空间不足 5 GiB 时，脚本会拒绝执行。

```bash
pip install -e ".[train]"
python -m training.download_fs15x data/fs15x            # 加 --manifest-only 只列出分片和总大小
python -m training.train_supervised --data data/fs15x/fs15x_label28b --run runs/fs15x \
    --epochs 2 --batch-size 384 --lr 3e-4 --workers 8   # 中断后加 --resume 继续
```

运行目录中会生成 `checkpoint.pt`（可续训）和 `weights.pt`。`weights.pt` 是 state dict，格式与 `ming-gomoku-v1.pt` 相同。

可选的自对弈微调：每一轮先下自对弈棋局，再训练一遍，训练时用 KL 散度限制策略漂移。加上 `--arena-state`/`--arena-book` 后，新权重必须在换边对局中胜过当前冠军才会被采用。

```bash
python -m training.train_alphazero --run runs/az-round-1 --games 24 --simulations 64
python -m training.opening_book screen --weights ming_gomoku/weights/ming-gomoku-v1.pt --output runs/book.json
python -m training.alphazero_loop --run-root runs/az --weights ming_gomoku/weights/ming-gomoku-v1.pt \
    --book runs/book.json --hours 21
```

## 推理与搜索

Web UI 在 Worker 内批量执行 ONNX 推理，先检查一步成五、唯一必防和双重威胁，再评估其余叶节点。界面期望得分为 $p_{\mathrm W}+p_{\mathrm D}/2$。原生引擎支持 Gumbel 搜索和 PUCT。

`ming_gomoku.SearchForest`（C++20，`cpp/search.cpp`）可以同时搜索多个局面。所有树的待评估叶子在每一轮合并成一次网络调用，多个工作线程并行推进各棵树。

- **默认（Gumbel AlphaZero，对弈时结果确定）：** 根节点取先验最高的 16 个着法，只有 `self_play=True` 时才加入 Gumbel 噪声。模拟次数按序贯减半分配，最终选择先验 logit + σ(补全 Q 值) 最大的着法（`c_visit = 50`，`c_scale = 0.1`）。非根节点选择改进策略超出访问占比最多的子节点。设置 `gumbel = False` 时改用 PUCT（`c_puct = 1.5`，自对弈时加 Dirichlet 噪声，α 0.15，占 25%）。
- **每个新叶子的战术检查：** 行棋方能直接成五时判为胜；对方有两个不同的成五点且己方无法先成五时判为负。可选项 `solve_tree`、`skip_forced`、`vcf_depth` 分别用于传播胜负证明、在唯一必封点上直接落子而不调用网络，以及进行浅层 VCF（连续冲四）搜索。这些选项默认关闭，棋力评测时也是关闭的。
- 模拟预算按从根节点出发的下降次数计算，根节点自身的评估不计入。`advance()` 会保留已下着法之下的子树。

## 棋力

**每步 128 次模拟时约为 1865 本地 Elo：大幅领先 Yixin 2018 和 Carbon 2017，明显不如 Rapfi。**

| 对手（每步 200 毫秒） | 胜 / 和 / 负 | Ming-Gomoku 得分率 | 对手本地 Elo |
|---|---|---|---|
| Carbon 2017（2.4） | 24 / 0 / 0 | 100.0% | 1153 |
| Yixin 2018（0.7.13） | 23 / 0 / 1 | 95.8% | 1500（基准） |
| Rapfi 2025（0.43.01） | 2 / 3 / 19 | 14.6% | 2101 |
| **Ming-Gomoku** | **49 / 3 / 20** | | **1865**（95% 区间 1747–2011） |

- 使用 Gomocup 2026 自由 15×15 的 12 个开局，每个开局换边各下一局。Ming-Gomoku 使用默认原生搜索，每步 128 次模拟（Ryzen 9 9950X + RTX 5070 Ti，BF16）；对手引擎每步 200 毫秒。等级分由全部 144 局（含引擎之间的对局）按 Bradley–Terry 模型拟合，Yixin 固定为 1500。
- 这是本机快速对照，不是 Gomocup 正式等级分。方法、置信区间和全部棋谱见完整报告：[benchmarks/strength-report.zh-CN.md](benchmarks/strength-report.zh-CN.md)。

## 使用

### 安装与编译

需要 Python ≥ 3.10、PyTorch、NumPy，以及支持 C++20 的编译器（GCC ≥ 10、Clang ≥ 12 或 MSVC 2022）。

```bash
git clone <this repo> Ming-Gomoku && cd Ming-Gomoku
pip install -e .                       # 用 pybind11 编译 ming_gomoku._native
```

也可以用 CMake 编译。扩展会直接输出到 `ming_gomoku/`，同时编译 C++ 测试：

```bash
pip install pybind11
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release -DGOMOKU_BUILD_PYTHON=ON \
      -Dpybind11_DIR="$(python -c 'import pybind11; print(pybind11.get_cmake_dir())')"
cmake --build build
```

Windows 上使用 MinGW（例如 w64devkit）时，也可以运行 `python setup.py build_ext --inplace --compiler=mingw32`。设置 `MING_GOMOKU_NATIVE_ARCH=1` 会以 `-march=native` 编译。

### Python 接口

```python
from ming_gomoku import Board, Engine, parse_square, square_name

engine = Engine.load()                 # 加载自带的 ming-gomoku-v1.pt；有 CUDA 时使用 GPU（BF16）
board = Board()
board.play(parse_square("h8"))         # 列 a–o，行 1–15；h8 == 112

analysis = engine.analyze(board, simulations=128)
print(analysis.best, analysis.value, analysis.solved)
for move in analysis.moves[:5]:
    print(move.move, move.visits, move.value)

board.play(engine.best_move(board, simulations=128))
```

- `Board`：`play(action)`、`is_legal`、`legal_moves()`、`winning_moves(color)`、`to_play`、`ply`、`outcome`、`outcome_for(color)`、`encode()`（返回 uint8 [2,15,15]）、`Board.from_planes(planes, to_play)`。
- `GomokuNet` / `load_model()`：网络本体。`forward` 返回 `GomokuOutput(logits [B,225], outcomes [B,3])`，`predict_live(encoded)` 是供搜索调用的回调。
- `SearchForest` / `SearchConfig`：底层批量搜索。`search(model_or_callable, simulations=n)` 返回每棵树的访问次数、价值和、改进策略、根节点估值、所选着法和证明标志。
- `ming_gomoku.network` 是纯 PyTorch 代码，不编译扩展也能导入。

### 导出 ONNX

```bash
pip install -e ".[onnx]"
python tools/export_onnx.py ming_gomoku/weights/ming-gomoku-v1.onnx
```

输入 `states`（float32 [B,2,15,15]）；输出 `policy`（[B,225]，落子概率，已落子点为 0）和 `wdl`（[B,3]，行棋方的胜、负、和概率）。opset 17，批大小可变。仓库自带的 `ming-gomoku-v1.onnx` 与该脚本的输出逐字节相同；在 66 个开局局面上，它与 PyTorch 权重的最大误差为 1.85e-6（策略）和 1.01e-6（结果）。

### 测试

```bash
python -m pytest -q tests             # Python 测试（棋盘/搜索绑定、引擎、竞技场、自对弈、数据读取）
ctest --test-dir build                # CMake 编译后：C++ 棋盘/搜索测试 + Python 测试
```

### 复现棋力评测

对手引擎不随仓库分发。Carbon 2017 和 Yixin 2018 可从 [Gomocup 下载页](https://gomocup.org/download-gomoku-ai/) 获取，Rapfi 0.43.01 见[其发布页](https://github.com/dhbloo/rapfi/releases)。然后运行：

```bash
python -m benchmarks.gomocup_match model:rapfi=engines/pbrain-rapfi-windows-avx2.exe \
    model:yixin=engines/pbrain-Yixin2018.exe model:carbon=engines/pbrain-carbon.exe --output runs/strength
python -m benchmarks.analyze_strength runs/strength
# 用已记录的棋谱重新计算报告中的数字：
python -m benchmarks.analyze_strength benchmarks/results/gomoku-strength-20261129-games.json
```

拟合本地 Elo 还需要引擎之间的对局，完整命令见报告。

## 目录结构

```
Ming-Gomoku/
├── cpp/                  C++20 棋盘（位棋盘、成五判断）、批量 MCTS 和 pybind11 绑定
├── ming_gomoku/          network.py（GomokuNet）、engine.py（Engine、load_model）、weights/
├── training/             download_fs15x、train_supervised、train_alphazero、arena、opening_book、alphazero_loop
├── benchmarks/           gomocup_match、analyze_strength、openings、评测报告与棋谱
├── tools/export_onnx.py
└── tests/                C++ 与 Python 测试
```

## 许可证

[MIT](LICENSE)

## 致谢

- 训练数据：ModelScope 上的 [`sigmoid/katago-gomoku-distill-2025.5`](https://www.modelscope.cn/datasets/sigmoid/katago-gomoku-distill-2025.5)。
- 评测对手与开局：[Gomocup](https://gomocup.org/)、[Rapfi](https://github.com/dhbloo/rapfi)、Yixin、Carbon。
- Gumbel 根节点搜索参考 Danihelka et al., *Policy improvement by planning with Gumbel*, ICLR 2022。
