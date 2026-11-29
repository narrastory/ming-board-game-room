# Ming-Xiangqi

[English](README.md) | 简体中文

**一个 293.8 万参数的中国象棋 Transformer 策略-价值网络，配合蒙特卡洛树搜索。**

[模型结构](#模型结构) · [训练](#训练方法) · [搜索](#推理与搜索) · [棋力](#棋力) · [使用](#使用方法)

Ming-Xiangqi 由一个小型 AlphaZero 式网络、批量 PUCT 搜索、原生象棋规则（含长将、长捉裁决）和短程连将杀证明器组成。FP32 权重只有 11.8 MB，可以通过 ONNX 在浏览器中运行。

## 概述

| 项目 | 规格 |
|---|---|
| 模型 | AlphaZero 式策略-价值网络（在 90 个交叉点上运行的 10 层 Transformer）+ MCTS（PUCT）；不使用 α-β 搜索 |
| 参数量 | 2,937,527 |
| 权重 | `ming-xiangqi-v1.safetensors` 11,762,620 字节（FP32）/ `ming-xiangqi-v1.onnx` 11,983,558 字节（FP32） |
| 棋力 | 每步 128 次模拟，对 Fairy-Stockfish NNUE 深度 5 得分率 43.75%（约 −44 Elo） |
| 训练 | 纯监督学习：先蒸馏 Px0 自对弈数据，再加入人类棋谱 |

## 模型结构

![XiangqiNet 模型图，包含格子与规则特征嵌入、十层 Transformer、策略与价值头](docs/model-architecture.zh-CN.png)

编码器用十层前置归一化 Transformer 处理 90 个 192 维交叉点 token。注意力有六个 32 维头，每个头学习一张 19 × 17 的相对行列位移表。前馈宽度为 352。价值头对最终 token 取均值，再经 192 → 128 → 3 的 MLP 输出。

### 输入

全部以**行棋方视角**编码（黑方行棋时按行翻转并交换颜色），一个网络同时下红黑两方。

| 输入 | 内容 |
|---|---|
| 90 个棋子编码 | 每个交叉点为空，或己方 7 种 / 对方 7 种棋子之一 |
| 3 个规则特征 | 是否黑方行棋、当前局面是否已重复、未吃子半回合数 / 119 |

网络只看当前局面。规则引擎保存完整走子历史，用于重复局面、长将/长捉和 120 半回合未吃子规则的裁决。网络输入加入 7 帧历史的对照实验没有带来显著的实战收益（见设计文档）。

```math
\ell_a=\frac{S_{u(a)}\cdot T_{v(a)}}{\sqrt{64}},\qquad a\in\{0,\ldots,2061\}
```

动作表把 $a$ 映射到起点 $u(a)$ 和终点 $v(a)$。两者的 64 维投影 $S$ 与 $T$ 给出策略 logit。

### 参数分布

| 部分 | 参数量 |
|---|---:|
| 嵌入（棋子、位置、规则投影） | 20,928 |
| 10 层 Transformer（每层 286,642：QKV 111,168、输出投影 37,056、前馈 135,712、归一化 768、相对位置偏置 1,938） | 2,866,420 |
| 最终 LayerNorm | 384 |
| 策略头 | 24,704 |
| 价值头 | 25,091 |
| **合计** | **2,937,527** |

## 训练方法

网络分四个阶段做监督训练，每阶段从上一阶段的权重出发。策略目标是 Px0 的搜索访问分布（Px0Data）或实战落子（人类棋谱），价值目标是以胜/和/负表示的对局结果。每个训练局面以 0.5 的概率左右镜像，训练集与验证集按整局划分。

| 阶段 | 数据 | 训练设置 | 硬件 |
|---|---|---|---|
| run01 | 3,200 局 Px0Data，每局 12 个局面（34,178 个局面） | 从零开始，4 轮，batch 128，AdamW，one-cycle 学习率峰值 3e-4 | RTX 5070 Ti |
| run02 | 另取 10,000 局 Px0Data（107,762 个局面） | 2 轮，batch 256 | RTX 5070 Ti |
| stream01 | 流式读取 Px0Data，每局 12 个局面（4,293,813 个局面） | 1 遍，batch 256，学习率 1e-4（300 步预热），BF16，12 分 06 秒 | RTX 5070 Ti |
| **stream02 = v1** | CCPD、CGLemon DPXQ、CGLemon WXF 及 Px0Data 全部局面（两轮共 114,888,358 个局面） | 2 轮，batch 1024，学习率 1e-4，BF16，117,508 步，3.1 小时 | RTX 4090 D |

在 18,351 个 Px0 验证局面上，第 4 阶段把策略交叉熵从 2.688 降到 2.288（与 Px0 访问最多着法的 Top-1 一致率从 30.4% 升到 43.5%），胜/和/负交叉熵从 0.822 降到 0.788。16 个评测开局及其镜像已从人类棋谱训练流中排除。项目还从 v1 出发做过 10 代 Gumbel 自对弈强化学习（`training/rl_selfplay.py`），但最后一代对 v1 在 128 局中得分率只有 32.0%，因此未采用。各阶段细节和结构对照（绝对/相对位置、有无 7 帧历史）见 [docs/xiangqi-neural-network-design.md](docs/xiangqi-neural-network-design.md)，原始训练记录见 [docs/training-records/](docs/training-records/)。

#### 训练数据

仓库不含训练数据。请下载到 `data/` 目录并使用下列文件名：

| 文件 | 来源 | 说明 |
|---|---|---|
| `data/px0data-v727.zip` | [Kaggle 上的 Px0Data](https://www.kaggle.com/datasets/pikacat/px0data)（下载的 `archive.zip` 改名） | 10.27 GB；400,039 局自对弈、48,039,036 条 V6 记录；Kaggle 标注许可证为 “Unknown” |
| `data/ccpd-main.zip` | [Chinese Chess Practical Dataset](https://github.com/Yvonne761/Chinese-Chess-Practical-Dataset)（仓库 ZIP） | 58,528 条记录；CC BY 4.0 |
| `data/cglemon-dpxq-99813.pgns` | [CGLemon/chinese-chess-PGN](https://github.com/CGLemon/chinese-chess-PGN) 的 `dpxq-99813games.pgns` | ICCS 格式 |
| `data/cglemon-wxf-41743.pgns` | 同一仓库的 `WXF-41743games.pgns` | ICCS 格式 |

#### 训练命令

以下命令都需要支持 BF16 的 CUDA GPU 和已构建的原生库（见[使用方法](#使用方法)）。

```bash
# 阶段 1-2：固定样本上的结构对照
python training/train_sample.py --archive data/px0data-v727.zip --output runs/run01
python training/train_sample.py --archive data/px0data-v727.zip --output runs/run02 \
    --models relative relative_history --games 10000 --skip-games 3200 --sample-stop 66000 \
    --epochs 2 --batch-size 256 --initialize-from runs/run01/relative.safetensors

# 阶段 3：流式 Px0Data，一小时上限
python training/train_stream.py --archive data/px0data-v727.zip --output runs/stream01 \
    --initialize-from runs/run02/relative.safetensors

# 阶段 4（发布模型）：四个数据源、全部局面、两轮
python training/train_stream.py --archive data/px0data-v727.zip --output runs/stream02 \
    --initialize-from runs/stream01/relative.safetensors --with-game-records --all-positions \
    --epochs 2 --batch-size 1024 --buffer-games 96 --workers 8 --max-minutes 0 --validate-every 300
# （Linux 上也可用：bash training/run_linux.sh train runs/stream02 runs/stream01/relative.safetensors）

# 可选：Gumbel 自对弈强化学习（v1 未使用）
python training/rl_selfplay.py --run runs/rl01 --generations 10
```

每次训练输出 `relative.safetensors`（强化学习为 `gen_XXXX.safetensors`）和训练记录 `results.json`。

## 推理与搜索

Web UI 在 Worker 中通过 WebGPU 或 WASM 批量推理。PUCT 使用在合法着法中归一化的策略概率，叶节点价值为 $p_{\mathrm W}-p_{\mathrm L}$。已证明的结果沿树回传。

`ming_xiangqi.search.Search` 是评测所用的 Python PUCT 搜索：

- 先验为策略 logits 在合法着法上的 softmax，叶子价值为 P(胜) − P(负)。选择公式 `Q + 1.5 · P · sqrt(N_parent) / (1 + N)`；未访问着法的初值为父节点价值减去 0.3 × sqrt(已访问着法的先验和)（Lc0 式 FPU）。
- 叶子以虚拟访问分批收集；在 CUDA 上网络以 BF16 运行，并对 1/4/8/16 的批大小捕获 CUDA Graph。每步之后复用搜索树。
- 原生连将杀证明器（只走将军着法，根节点 7 个半回合、树内 5 个半回合，每步合计不超过 1,024 个节点和 2.5 ms）证明短程杀局，已证明的结果精确回传。
- 重复局面：长将、长捉裁决来自原生规则；当另有几乎同样好的着法时，搜索可以避开导致和棋的循环，和棋偏好参数让和棋略微减分。

`ming_xiangqi.batched` 驱动 `cpp/batched_engine.cc`。这是一个多线程 C++ 引擎，可同时进行数百盘对局，根节点支持 PUCT 或 Gumbel（序贯减半），用于自对弈强化学习和模型对战。

## 棋力

**每步 128 次模拟时，Ming-Xiangqi 对 NNUE 深度 5 的 Fairy-Stockfish 得分率 43.75%（约 −44 Elo），对 NNUE 深度 3 明显领先。**

| Fairy-Stockfish | 胜 / 和 / 负 / 截断 | 得分率 | 相对 Elo | 近似 95% 区间 |
|---|---:|---:|---:|---:|
| 传统评估，深度 3 | 30 / 1 / 1 / 0 | 95.31% | +523 | +338 至无有限上界 |
| 传统评估，深度 6 | 25 / 2 / 4 / 1 | 82.81% | +273 | +125 至 +523 |
| NNUE，深度 3 | 22 / 5 / 4 / 1 | 78.13% | +221 | +112 至 +364 |
| **NNUE，深度 5** | **10 / 3 / 14 / 5** | **43.75%** | **−44** | **−150 至 +66** |
| NNUE，深度 6 | 7 / 6 / 17 / 2 | 34.38% | −112 | −238 至 −11 |

- 每行 32 局：16 个人类对局开局前缀（20–28 个半回合，CGLemon WXF），每个开局双方各执红一次。对手为 Fairy-Stockfish `051125 LB` 象棋专用版（`xiangqi-c07e94a5c7cb.nnue`），1 线程、16 MiB 哈希。Ming-Xiangqi 使用标准档：每步新增 128 次 PUCT 模拟、复用搜索树、启用连将杀证明、和棋偏好 0.08。开局后 240 个半回合仍未终局记半分；置信区间按开局对重采样。
- 环境为 Windows、AMD Ryzen 9 9950X、RTX 5070 Ti。在 32 道短程连将杀题（30 道来自 XiangqiBench）上，标准档首着命中 23 道（71.9%），单纯策略网络命中 10 道。

完整报告（方法、战术诊断和全部逐着记录）：[benchmarks/strength-report.zh-CN.md](benchmarks/strength-report.zh-CN.md)。

## 使用方法

### 安装与构建

需要 Python ≥ 3.10、PyTorch、NumPy、Safetensors，以及支持 C++20 的 GCC 或 Clang（Windows 上用 MinGW-w64，例如 [w64devkit](https://github.com/skeeto/w64devkit)；不支持 MSVC）。

```bash
git clone <this repo> Ming-Xiangqi && cd Ming-Xiangqi
python build_native.py            # 下载 Px0 与 Abseil 到 third_party/，生成 ming_xiangqi/native/
pip install -e ".[test]"
python -m pytest -q               # 50 项测试
```

`build_native.py` 会下载固定版本的 [Px0](https://github.com/official-pikafish/px0)（提交 `e82f3bbbf55a120723e0809d4225d4330de8e2ee`）和 [Abseil](https://github.com/abseil/abseil-cpp)（`20250127.1`），把 `cpp/rules_bridge.cc`、`cpp/batched_engine.cc` 与 Px0 的 `chess/board.cc`、`chess/position.cc`、`utils/logging.cc` 一起编译，生成 `xiangqi_rules` 和 `xiangqi_engine` 两个动态库。已有源码时可用 `--px0 DIR --abseil DIR` 指定，`--native-arch` 会加上 `-march=native`。

### Python 接口

```python
from ming_xiangqi import Engine, Position

engine = Engine.load()                  # 加载自带权重；有 CUDA 时用 BF16，否则 CPU FP32
position = Position.start()             # 或 Position.from_fen("...")
search = engine.new_search(position)    # 每盘棋保留一个 search 以复用搜索树

move = engine.best_move(position, search=search)   # 标准档：128 次模拟
print(move, position.rules()[0][:5])               # 例如 'b2e2'；着法由 'a0'–'i9' 两个坐标组成，红方在第 0 行

position = position.play(move)
search.advance(move, position)
```

- `Position`：`start()`、`from_fen()`、`play(move)`、`rules()` 返回（合法着法, 终局结果或 None）、`fen`、`black`、`repeats`、`clock`。
- `load_model()` / `XiangqiNet`：网络本体，`forward(Batch)` 返回（策略 logits [B, 2062]，胜和负 logits [B, 3]）。`encode_position()` 和 `action_index()` 负责生成输入、把着法映射到策略编号。
- `Evaluator`、`Search`、`run_search`、`choose_move`：更底层的搜索控制（模拟次数或时间预算、批大小、取消）。

### 导出 ONNX

```bash
pip install -e ".[onnx]"
python tools/export_onnx.py ming_xiangqi/weights/ming-xiangqi-v1.onnx       # 导出并校验
python tools/export_onnx.py --check ming_xiangqi/weights/ming-xiangqi-v1.onnx
```

输入 `states` 为 float32 `[batch, 1353]`（90 × 15 的棋子 one-hot，后接 3 个规则特征）；输出 `policy`（`[batch, 2062]` logits）和 `wdl`（`[batch, 3]` 概率）。仓库自带的 ONNX 文件由同一权重按此图导出，策略 logits 与 PyTorch 的差异在 5e-5 以内。

### 复现棋力测试

从 [Fairy-Stockfish 发布页](https://github.com/fairy-stockfish/Fairy-Stockfish-NNUE/releases/tag/xiangqi-c07e94a5c7cb) 下载象棋版，然后运行：

```bash
python benchmarks/evaluate_strength.py --engine path/to/fairy-stockfish_x86-64-avx2.exe \
    --output runs/strength --profiles classical-3 classical-6 nnue-3 nnue-5 nnue-6 --tactics
python benchmarks/summarize_strength.py runs/strength/games.jsonl
python benchmarks/summarize_strength.py benchmarks/results/*/games.jsonl   # 汇总已发布的对局
```

连将杀证明器有微秒级时间上限，不同硬件上可能有少量着法不同。

## 目录结构

```
Ming-Xiangqi/
├── cpp/rules_bridge.cc        规则、裁决与连将杀证明（基于 Px0 的 C 接口）
├── cpp/batched_engine.cc      多盘批量 PUCT/Gumbel 引擎
├── build_native.py            下载 Px0/Abseil 并构建两个动态库
├── ming_xiangqi/
│   ├── network.py             XiangqiNet、走法表、权重读写
│   ├── rules.py               Position（通过 ctypes 调用规则库）、输入编码
│   ├── search.py              PUCT 搜索与批量评估
│   ├── engine.py              Engine、choose_move、标准档设置
│   ├── batched.py             批量引擎的 Python 驱动
│   └── weights/               ming-xiangqi-v1.safetensors、ming-xiangqi-v1.onnx
├── training/                  Px0Data 流式读取、棋谱回放、训练脚本、强化学习
├── benchmarks/                棋力评测、模型对战、报告、开局、原始结果
├── tools/export_onnx.py
├── tests/
└── docs/                      设计文档与训练记录
```

## 许可证

GPL-3.0-or-later（[LICENSE](LICENSE)）。原生代码基于并静态链接 Px0 的棋盘与局面历史源码，而 Px0 采用 GPL-3.0，因此本项目以相同许可证发布。权重训练使用了发布者未注明许可证的 Px0Data，以及 CCPD（CC BY 4.0）和 CGLemon 棋谱集。

## 致谢

- [Px0](https://github.com/official-pikafish/px0) 与 [Px0Data](https://www.kaggle.com/datasets/pikacat/px0data)（Pikafish 项目）：规则代码、走法编号和自对弈训练数据。
- [CCPD](https://github.com/Yvonne761/Chinese-Chess-Practical-Dataset)（Yu-Han Tseng）与 [CGLemon/chinese-chess-PGN](https://github.com/CGLemon/chinese-chess-PGN)：人类棋谱。
- [Fairy-Stockfish](https://github.com/fairy-stockfish/Fairy-Stockfish) 作为评测对手；[XiangqiBench](https://github.com/floatai/xiangqibench) 提供战术局面。
