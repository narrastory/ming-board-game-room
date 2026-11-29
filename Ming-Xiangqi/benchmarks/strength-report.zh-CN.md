# Ming-Xiangqi 棋力评测报告

评测日期为 2026-11-29。

发布模型 `ming-xiangqi-v1`（训练记录中的 `stream02-autodl`） 在标准档实测 **160 局外部引擎对局**，其中 151 局终局、9 局触及步数上限。本次最接近的参照是 **Fairy-Stockfish NNUE 深度 5**。模型对它取得 **43.75% 得分率，约 −44 相对 Elo**，按开局对估计的近似 95% 区间为 **−150 至 +66 Elo**。对同一引擎的 NNUE 深度 3 明显领先，对深度 6 处于下风。这个棋力定位适用于下文的搜索预算和开局，缺少对应真人棋手池的标定数据。

## 中国象棋棋力如何量化

中国象棋可以用对局成绩估计棋力。分数的含义取决于参照对象、比赛规则和用时。国内官方竞赛积分、棋手技术等级和引擎 Elo 各有不同用途。

| 指标 | 含义 |
| --- | --- |
| 中国象棋协会竞赛积分 | 2026 年办法按赛事级别和成绩赋分，公开组累计最近 52 周积分最高的 10 项赛事。体育总局报道过孟繁睿以 4,250 分居当期男子榜首，这一数字来自赛事积分累计。早期慢棋、快棋等级分试行办法已于 2025-04-25 废止。 [2026 年积分办法](https://news.bjd.com.cn/2026/02/02/11561527.shtml) · [体育总局排名报道](https://www.sport.gov.cn/n20001280/n20067662/n20067613/c29917390/content.html) · [2025 年试行办法第二十六条](https://www.gdchess.com/article/list.asp?id=17563) |
| 棋手技术等级 | 2026-07-01 实施的办法设 16 个等级，包括特级大师、国家大师、棋协大师、地方大师及一级至十二级棋士，按规定条件授予。 [2026 年棋手技术等级管理办法](https://mindsports.org.cn/channel/read?aid=25259) |
| 平台 Elo、Glicko-2 | 平台可以用对局结果给同一棋手池中的成员排名。相弈象棋公开采用 Elo。Glicko-2 还记录分数的不确定度和棋力波动。分数的参照范围由棋手池决定。 [相弈象棋评分说明](https://www.xiangqi.com/zh/rating/) · [Glicko-2 原作者说明](https://www.glicko.net/glicko2.html) |
| 引擎相对 Elo | 固定引擎版本、搜索设置和对局条件后，从胜、和、负反推对指定对手的表现分差。换先成对测试可以减小先手和起始局面偏差。 [引擎配对统计方法](https://official-stockfish.github.io/docs/fishtest-wiki/Fishtest-Mathematics.html) · [Logistic Elo 推导](https://cantate.be/Fishtest/normalized_elo_practical.pdf) |

## 受测版本与对局方法

- **受测对象**为发布权重 `ming_xiangqi/weights/ming-xiangqi-v1.safetensors`（即训练记录中的 `stream02-autodl/relative.safetensors`，SHA-256 `ed57ccfd…f71a3d5`）。权重大小 11,762,620 字节，共 2,937,527 个参数。本次选用「标准」档（`ming_xiangqi.engine.STANDARD`），每步最多新增 128 次 MCTS 模拟，批大小 8，复用搜索树，启用本地将杀证明与打破循环，和棋偏好参数为 0.08。已证明结果时允许提前结束搜索。 [标准档设置](../ming_xiangqi/engine.py) · [训练记录](../docs/training-records/stream02.json)
- **外部对手**为 Fairy-Stockfish `051125 LB` 的中国象棋专用发布包，内置 `xiangqi-c07e94a5c7cb.nnue`。固定 1 个 CPU 线程和 16 MiB 哈希，禁用 `UCI_LimitStrength`，分设传统评估和 NNUE 评估，每步按指定 `go depth` 搜索。每局清空引擎历史和哈希，随后在每步发送从标准初始局面开始的完整走棋历史。 [外部引擎发布页](https://github.com/fairy-stockfish/Fairy-Stockfish-NNUE/releases/tag/xiangqi-c07e94a5c7cb)
- **开局与裁决**使用项目的 16 个 CGLemon WXF 棋谱前缀，每个前缀有 20–28 个半回合。每档对手对每个开局下两局，模型各执红、黑一次。`stream02-autodl` 续训时，从人类棋谱流排除了这些前缀及镜像。对局统一由项目的 Px0 规则代码裁决将死、困毙、重复、子力不足及未吃子上限。开局后新增 240 个半回合仍未终局的对局单列为截断。 [开局清单](data/openings.json) · [训练排除逻辑](../training/train_stream.py) · [裁决代码](../cpp/rules_bridge.cc)
- **运行环境**为 Windows、AMD Ryzen 9 9950X、RTX 5070 Ti、PyTorch `2.7.1+cu128`，CUDA Graph 批大小 1、4、8、16。模型以固定模拟次数运行，对手以固定搜索深度运行。 [主实验配置](results/strength01/config.json)

## 外部引擎对局结果

表中胜、和、负均从项目模型视角计数。胜计 1 分，和计 0.5 分。截断局单列，主估计暂计 0.5 分。设每局平均得分为 $S$，相对 Elo 为 $400\log_{10}(S/(1-S))$。正值表示模型领先。对每档的 16 个开局对整体重采样 50,000 次，随机种子为 `20261129`，取第 2.5 和第 97.5 百分位作为近似 95% 区间。同一开局的两局始终一起抽样。 [配对分析原理](https://official-stockfish.github.io/docs/fishtest-wiki/Fishtest-Mathematics.html)

| Fairy-Stockfish 设置 | 胜 / 和 / 负 / 截断 | 得分率 | 模型相对 Elo | 近似 95% 区间 |
| --- | ---: | ---: | ---: | ---: |
| 传统评估，深度 3 | 30 / 1 / 1 / 0 | 95.31% | +523.3 | +338.0 至无有限上界 |
| 传统评估，深度 6 | 25 / 2 / 4 / 1 | 82.81% | +273.2 | +124.5 至 +523.3 |
| NNUE，深度 3 | 22 / 5 / 4 / 1 | 78.13% | +221.1 | +112.3 至 +364.3 |
| **NNUE，深度 5** | **10 / 3 / 14 / 5** | **43.75%** | **−43.7** | **−149.8 至 +65.9** |
| NNUE，深度 6 | 7 / 6 / 17 / 2 | 34.38% | −112.3 | −237.5 至 −10.9 |

对 NNUE 深度 5 的 5 局截断，分别全计模型负局和全计胜局，得分率为 **35.94%–51.56%**。只看已终局的 27 局，得分率为 **42.59%**。这组对局的点估计略低于五成，样本仍不足以确定谁更强。对深度 6 的 2 局截断做同样处理，得分率为 **31.25%–37.50%**，对应约 **−137 至 −89 Elo**。传统评估深度 3 的重采样中出现了 100% 得分，因而无法从这一组接近全胜的结果估出有限上界。

## 续训前后对照

项目此前的 `arena05` 用相同的 16 个开局做过模型对比。在该次实验的固定 128 次模拟下，`stream02-autodl` 对 `stream01` 为 **30 胜、2 和、0 负**。固定 80 ms 时为 **31 胜、0 和、1 负**。两种预算各 32 局，得分率均为 96.88%，各自对应约 **+597 相对 Elo**。这体现了这组开局上的续训收益。两组复用了同一批开局，且采用当时的无树复用搜索方案。 [历史赛果](results/arena05-stream02-vs-stream01.json)

## 战术诊断

用当前权重重跑项目已有的 32 个短杀局面。其中 30 个来自 XiangqiBench 的短杀筛选子集，2 个是项目构造的一步杀。命中条件为首着落在独立遍历得到的、7 个半回合内连续将军可胜着集合中。该指标衡量这个子集的首着命中率。XiangqiBench 完整基准有 119 题，衡量面对引擎应对时能否走完整个杀局。 [局面与参考着法](data/tactical_cases.json) · [本次逐题输出](results/strength01/tactics.json) · [XiangqiBench 论文](https://arxiv.org/abs/2610.02425)

| 项目模型设置 | 命中 | 命中率 |
| --- | ---: | ---: |
| 单次网络策略，按合法着先验选着 | 10/32 | 31.25% |
| 128 次 MCTS，关闭将杀证明 | 15/32 | 46.88% |
| 默认标准档，128 次 MCTS，启用将杀证明 | 23/32 | 71.88% |

标准档在 18 题上直接取得连续将军胜势证明，2 个一步杀均命中。32 题中有 9 题未命中参考首着。完整棋局还能检验模型能否将战术优势转化为胜局。

## 适用范围

- 统计以 16 个开局对为单位。各档共用这批开局，外部对手来自同一个引擎家族。这些结果适用于本次的开局和搜索设置。按开局重采样的区间也只反映这批开局对带来的采样波动。
- 测试开局在人类棋谱续训流中按前缀排除。它们也用于项目此前的搜索对比。Px0 自博弈数据和继承权重里的相同或转置局面未做全量查重。
- 相对 Elo 可用于这个项目的版本比较。若需要某个平台的玩家分数，需要在相同用时及平台规则下与一组已有稳定分数的棋手或经该棋手池校准的机器人对弈。国内赛事积分和技术称号按协会办法取得。

## 复现与原始记录

从仓库根目录运行。先按 README 构建原生规则库（`python build_native.py`），使用支持 CUDA bfloat16 且已安装 PyTorch、NumPy、Safetensors 的环境。从上述发布页下载官方发布包，将其中的 `fairy-stockfish_x86-64-avx2.exe` 放到任意位置，并在 `--engine` 中给出路径。

```powershell
python benchmarks/evaluate_strength.py `
  --engine path/to/fairy-stockfish_x86-64-avx2.exe `
  --output runs/strength-repro `
  --profiles classical-3 classical-6 nnue-6 nnue-3 nnue-5 --tactics
python benchmarks/summarize_strength.py runs/strength-repro/games.jsonl
```

固定模拟预算下，本地将杀证明仍有微秒级时间上限。不同硬件或系统负载可能导致少量着法不同。

- [评测脚本](evaluate_strength.py) · [汇总脚本](summarize_strength.py)（由下列逐着记录重算上表全部数字）
- 主实验，传统评估深度 3、6 和 NNUE 深度 6。 [配置及权重、DLL、引擎 SHA-256](results/strength01/config.json) · [96 局逐着记录](results/strength01/games.jsonl)
- 补测，NNUE 深度 3。 [配置](results/strength02-nnue3/config.json) · [32 局逐着记录](results/strength02-nnue3/games.jsonl)
- 补测，NNUE 深度 5。 [配置](results/strength03-nnue5/config.json) · [32 局逐着记录](results/strength03-nnue5/games.jsonl)
