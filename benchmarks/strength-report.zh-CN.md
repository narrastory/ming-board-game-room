# Ming-Reversi H1 棋力评测报告

评测日期 2026 年 11 月 29 日 · 标准 8×8 黑白棋 · Ming-Reversi 1.0.0

## 结论

黑白棋棋力可以量化。在这次新开局复测中，**Ming-Reversi H1 完整引擎的棋力接近 Edax 4.7 Level 10**。每步 400 次模拟并启用精确残局求解时，H1 在 200 局中取得 **89 胜、16 和、95 负**，得分率 **48.50%**（95% 区间 43.50%–53.50%），相对 Elo 为 **−10**。

若固定 **Edax 4.7 Level 10 = 1500**，H1 完整引擎的本地表现分约为 **1490**（95% 区间 1455–1524）。使用相同权重、仅按策略网络落子时，得分率为 **1.75%**，本地表现分约为 **800**（460–936）。该分数依赖本次选定的引擎锚点和对局条件。真人等级分需要在真人对局池中另行校准。

## 黑白棋棋力怎样量化

| 指标 | 衡量什么 | 怎样使用 |
| --- | --- | --- |
| 棋手等级分 | 棋手在赛事或平台人群中的相对实力 | 世界黑白棋联合会（WOF）根据赛事结果计算等级分，对近期结果赋予更高权重，并公布估计误差。美国黑白棋协会也有自己的评分体系。跨体系比较需要共同对手和对局条件。 |
| 基准得分率与相对 Elo | 引擎在固定对手、开局和计算预算下的对弈表现 | 胜记 1、和记 0.5、负记 0。通过得分率换算同一档位的 Elo 差，同时保留胜和负和置信区间。Edax 是已有研究使用过的对手。 |
| 终局子差与精确解 | 子差描述赢输的幅度。在有精确解的局面，可另外统计保住理论胜和负的比例 | 适合诊断残局或落子选择。Takizawa 报告已弱解标准 8×8 黑白棋，即从标准起局可保证至少和棋，双方都采用最优策略时结果为和棋。 |

来源见 [WOF 等级分及说明](https://www.worldothello.org/ratings/faq)、[USOA 等级分](https://usothello.org/usoa-player-ratings/)、[Norelli 与 Panconesi 的 OLIVAW 研究](https://arxiv.org/abs/2103.17228)和 [Takizawa 的 Othello is Solved](https://arxiv.org/abs/2310.19387)。

本次将对局得分率记作 `S = (胜 + 0.5 × 和) / 总局数`。以同档对手为参照，使用逻辑曲线换算 `ΔElo = 400 × log10(S / (1 − S))`。50% 对应 0 分差，得分率在 0% 或 100% 时没有有限的点估计。将 Level 10 的分差加上选定的锚点 1500，可得到本报告的本地表现分。见 [Glickman 对预期得分曲线的说明](https://www.glicko.net/glicko/glicko.pdf)。

## 评测设计

- **权重。** 随仓库发布的 MingNet H1，838,998 个参数，SHA-256 为 `0907de9b3983ac582f167743aefe8c0c737cd7fa1d7a324ccbf55deaf2f585f9`。源码版本 `d19ac135e113a1cd98c981f91c48e5c046bc03cc`，使用工作区已有的 CPython 3.10 原生扩展。见 [ming-reversi-h1.pt](../ming_reversi/weights/ming-reversi-h1.pt)。
- **完整引擎。** 策略与价值网络配合 Gumbel AlphaZero 搜索，每步预算 400 次模拟。根局面 ≤14 空时精确求胜和负，树内叶子 ≤10 空时使用精确值。精确求解以胜、和、负为目标，多个同结果着法按棋盘编号选择。见 [搜索参数](../cpp/search.hpp)和[选点逻辑](../cpp/search_tree.cpp)。
- **纯策略。** 每步用同一权重的 `predict_live` 推理，取合法落点中先验最高的一手，沿用完整引擎中的局面哈希对称变换。搜索、价值选点和精确求解均省略。见 [网络实现](../ming_reversi/network.py)。
- **对手。** Edax 4.7 官方 Windows x86-64-v3，单线程，关闭开局库，16 个独立进程分摊对局。通过 NBoard 设置的是 Edax **Level**，引擎会按剩余空格调整实际深度和选择性。见 [Edax 4.7 发行页](https://github.com/abulmo/edax-reversi/releases/tag/v4.7)、[评估权重发行页](https://github.com/abulmo/edax-reversi/releases/tag/v4.4)和 [Edax 搜索配置](https://github.com/abulmo/edax-reversi/blob/v4.7/src/search.c#L429-L444)。
- **开局和计分。** 以种子 `20261129` 用仓库脚本生成 100 个随机 8 手开局，每个开局双方各执黑一次，每项 200 局。按棋盘的 8 种对称折叠后仍有 100 个不同局面，与历史默认种子 `4242` 生成的开局集合没有交集。全部下到双方均无法再落子，以盘上实际棋子计胜和负及子差。见 [基准脚本](edax_match.py)和 [WOF 对局规则](https://www.worldothello.org/about/about-othello/othello-rules/official-rules/english)。
- **环境。** Windows x64、AMD Ryzen 9 9950X、NVIDIA RTX 5070 Ti、Python 3.10.22、PyTorch 2.7.1+cu128，CUDA FP16 推理，Ming-Reversi 搜索 8 个工作线程。双方按各自的搜索预算对弈。
- **统计。** 每个开局的黑白两局作为一个重采样单位。对 100 对开局有放回抽样 20,000 次，取 2.5% 和 97.5% 分位点形成 95% bootstrap 区间。相对 Elo 区间由同一得分率区间单调换算。比较同一档位的两种配置时，沿用每次抽中的开局编号。

## 新复测

共完成 **1,600 局**，其中完整引擎 1,000 局、纯策略 600 局。每局棋谱均由独立的棋盘规则实现复放，核对合法落子、跳过无着的一方、终局棋子数和赛果。

### 完整引擎

| Edax Level | 局数 | 胜 / 和 / 负 | 得分率 | 得分率 95% 区间 | 相对 Elo | Elo 95% 区间 | 平均子差 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 5 | 200 | 175 / 2 / 23 | 88.00% | 83.75%–92.00% | +346 | +285 至 +424 | +0.385 |
| 9 | 200 | 110 / 9 / 81 | 57.25% | 51.25%–63.25% | +51 | +9 至 +94 | −12.735 |
| 10 | 200 | 89 / 16 / 95 | 48.50% | 43.50%–53.50% | −10 | −45 至 +24 | −15.86 |
| 12 | 200 | 69 / 9 / 122 | 36.75% | 32.00%–41.50% | −94 | −131 至 −60 | −21.375 |
| 15 | 200 | 54 / 12 / 134 | 30.00% | 25.25%–34.75% | −147 | −189 至 −109 | −22.685 |

### 纯策略

| Edax Level | 局数 | 胜 / 和 / 负 | 得分率 | 得分率 95% 区间 | 相对 Elo | Elo 95% 区间 | 平均子差 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 3 | 200 | 81 / 4 / 115 | 41.50% | 35.25%–48.00% | −60 | −106 至 −14 | −7.48 |
| 5 | 200 | 21 / 6 / 173 | 12.00% | 8.00%–16.25% | −346 | −424 至 −285 | −21.92 |
| 10 | 200 | 3 / 1 / 196 | 1.75% | 0.25%–3.75% | −700 | −1040 至 −564 | −32.82 |

**同档对比。** 对 Level 5，完整引擎得分率由纯策略的 12.00% 提高到 88.00%，增加 76.00 个百分点（配对 95% 区间 69.75–81.75 个百分点）。对 Level 10，得分率由 1.75% 提高到 48.50%，增加 46.75 个百分点（配对 95% 区间 41.50–52.00 个百分点）。这两组差值包含搜索和残局求解的共同贡献。

**子差。** 完整引擎对 Level 10 的平均子差为 −15.86，但中位数为 0。89 场胜局平均领先 3.19 子，95 场败局平均落后 36.38 子。按胜和负计分时，每场胜局都记 1 分，每场败局都记 0 分，因此接近五五开的得分率可以与负的平均子差同时出现。

## 仓库历史结果

以下 800 局来自 [原有结果](results/edax-h1.jsonl)和 [README](../README.zh-CN.md)。Git 对象核对显示，首次记录中称为 `high1` 的 PyTorch 和 ONNX 权重随后只是改名，内容相同。历史文件只保留各档汇总，因此保留其点估计并单独列出。

| Edax Level | 局数 | 胜 / 和 / 负 | 得分率 | 相对 Elo | 平均子差 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 5 | 200 | 173 / 4 / 23 | 87.50% | +338 | +0.55 |
| 10 | 200 | 86 / 13 / 101 | 46.25% | −26 | −16.095 |
| 12 | 200 | 71 / 13 / 116 | 38.75% | −80 | −19.505 |
| 15 | 200 | 52 / 14 / 134 | 29.50% | −151 | −24.09 |

## 适用范围

- 相对 Elo 的参照是指定等级的 Edax。真人等级分需要在同一池中用已知分数的共同对手校准。OLIVAW 研究也为 Edax 和真人分别安排对局，且其 Edax 实验使用经过局面筛选的 XOT 开局，和本项目的无筛选随机开局条件有别。见 [OLIVAW 评测方法](https://arxiv.org/abs/2103.17228)。
- 模拟预算、精确求解阈值、开局分布、对手及推理数值均会影响结果。区间描述固定配置下开局抽样的变动，覆盖范围为本报告采用的随机 8 手开局。浏览器 ONNX 部署的棋力需由其实际推理与搜索配置测得。
- 本次同时启用搜索与精确残局求解来测量完整引擎。若要单独估计每个组件的贡献，需要分别启用这些组件并复用相同开局。

## 复现

下载 Edax 4.7 Windows 可执行文件及官方 `eval.7z`，将 `eval.dat` 放在可执行文件旁的 `data` 目录。在仓库根目录、已安装本项目和 CUDA 版 PyTorch 的 Python 环境里运行以下 PowerShell 命令，其中 `$edax` 是 `wEdax-x86-64-v3.exe` 的绝对路径。此次 `eval.dat` 的 SHA-256 为 `f8b2299612d9fa4414157e70e932636e33111c2602d0c2fc382a7d90ef21b792`。见 [Edax 安装说明](https://github.com/abulmo/edax-reversi#installation)。

**完整引擎**

```powershell
foreach ($level in 5, 9, 10, 12, 15) {
    python benchmarks/edax_match.py --edax $edax --depth $level --pairs 100 --seed 20261129 --simulations 400 --edax-processes 16 --workers 8
}
```

**纯策略**

在同一对局程序中用网络先验选点替换 MCTS。脚本输出中的 `simulations` 是原命令行的字段，纯策略选点器会忽略该参数。

```powershell
foreach ($level in 3, 5, 10) {
@'
import sys
from types import SimpleNamespace
import numpy as np
import benchmarks.edax_match as benchmark

class PolicyOnly:
    def __init__(self, boards, **kwargs):
        self.boards = boards

    def search(self, model, **kwargs):
        encoded = np.stack([board.encode() for board in self.boards])
        priors, _ = model.predict_live(encoded)
        return SimpleNamespace(actions=priors.argmax(axis=1))

edax, level = sys.argv[1:]
benchmark.MCTS = PolicyOnly
sys.argv[1:] = ["--edax", edax, "--depth", level, "--pairs", "100",
               "--seed", "20261129", "--edax-processes", "16"]
benchmark.main()
'@ | python - $edax $level
}
```

<details>
<summary>逐开局赛果及区间复算</summary>

每行对应一组对局，赛果按开局编号 0–99 排列。每两个字符为一对，前一个字符是 H1 执黑，后一个是 H1 执白。`W`、`D`、`L` 分别记 1、0.5、0 分。先计算每对两局的平均得分，再用 NumPy 1.26.4 的 `np.random.default_rng(20261129).integers(0, 100, size=(20000, 100))` 重采样，即可复算区间。组间差值先按同一开局相减，再用同样的索引重采样。

```text
engine-5,WDWWWWWWWWWLWWWWWWWWWLWWWWWWWWWWWWLWWWWWWWWWWWWWWWLWLWLWWWWWWLWWWWWWWWWWWWWWWWDWWLWWWWWWWWWWWWWWWWLWWWWWWWLWLWWWLWWLWLWWWWWWWWWWLWLWWWWWWWWLWWWWWWLWWWLWWWWWWWWWWWWWWWWWWWWWWLWLWWWWWWWLWWWWWWWWWWWWWLWW
engine-9,WLWLWWWDLWWLWLDDWWWLWWWWWLDLWLLLLWLWWWLWWWWLWWWLWWLWLWLWLWWWLLDWLWLWWWWLLLLLWLLLWLLWLWWLWWWLWWLLWDLWWWWWWWLWLWWLLWWLWLWLLWWLWDLLWDWWWWLLWLWLWLWWWWLWWLLWLLWWWLWLWLLWLWWWLWWWWLWLWLLLLWWWLWWWWWLDWLLWLLLL
engine-10,WDWWWLLWLWWLWLDLWWWLDLWLWLLLWLWLLLLWWLWWLWWLLWLLDLLWLLLWLWLWDLLLLWLLLWLLWLWLWLLWWLLLLWWLWLWLWWWLDDLWWLWWWLLWLWWLLWWLWLWDLWWLWLLWLWLWLLDWWLWLWLDDWDLLWDLWWWLLWWWLWLLWDWLWLWWWWLLDWLWWLWWDLLWWLWLWWLLLWLLL
engine-12,DWWWLWLWLWWLLLWLWLLLWLLLWLLLWLWLLLLWWLLWLDWLLWWLLLLWLWLWLLLLLLLWLWLLLWLLWLWLWLLWWLDLLWLLWLWLDLWLLLLWLWLWWLLWLWWLLDWLWLWLLLLLWLLLWDLWLWWLLLWLLLLLWLLWWLLWLLLLLLWLLLLWLWLLLWWWWDWLWLWLLWWLLLLWLLLDDLWLWLLL
engine-15,WLWLLDLLLWLLWLLLWWWLLLLWWLLLLLWLLLLWDLLWLWWLLLWLWLLLLWLWLLLLLLLWLLLWLWLLLWDLWLLDWLLLLWWLDLWLLLLLLLLWLDLLLLLWLWWLLWWLWLLLLLWLLLLLLWLWLWDLWLWLLLLDWLLWDLLWDLLWLLWLLLLWLWLWLDWLLLWLLLLLLLWLLLDWLLLWLLWLLLLL
policy-3,DLWLLLWLLWWLLLWLWWLWWWWDWLLLWLWLWLWWLWLWLWWLLWWWLLLLWWLWLWWWLLLWLLLLLLLWLLWLWLWLWLLLLWLLDWLLLLLLLWLWLLLWLWLWLWWLLWWLLLLWWLWLWLLWLLWLLLLLLLWLWWWWWLLWWLWWLLLWLLLLLLLLWWLLWLWWWLWLWLLLLLWLWWWWWWLWLLLWDLLL
policy-5,LLLLLDWLLLWLLLLLLLLLLLLLLLLLWLLLLLLWLLLLLWDLLLLLLLLLLLLLLDLLLLLLLWLLWLLLWLLLLLLWLLLLLLWLLLLLLLWLLLLLLLLLLLLLLLWLLWWLLLLLLLLLWLLLLLLLLLLLLLWLLLWLWLLLDLLLLLLDLLLLLLLLLLLLLWWLLLWDLLLLLLLLLLLLLLLLLLLLLLLL
policy-10,LLLLLDLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLWWLLLLLLLLLLLLLLLLLLLLLLLWLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLLL
```

</details>
