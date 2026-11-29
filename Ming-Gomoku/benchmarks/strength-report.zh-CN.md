# 五子棋模型棋力评测

评测日期：2026 年 11 月 29 日  
规则：15×15 自由五子棋，无禁手，连续五子及以上获胜

**结论：当前模型在本机快测中约为 1865 本地 Elo。** 以同场 Yixin 2018 为 1500 分基准，按开局重采样的 95% 区间为 1747–2011。模型在 72 局实战中取得 49 胜、3 和、20 负，大幅领先 Yixin 和 Carbon，面对 Rapfi 的得分率为 14.6%。

## 五子棋可以量化棋力吗

可以。**Elo 衡量的是在一组规则、用时和对手之下的相对棋力。** 同一个模型换了搜索算法、每步预算或硬件，对局表现就可能改变。引擎显示的「黑方预期得分 99%」描述的是某个局面的模型估值，等级分来自整批实战结果。

- **电脑引擎**。Gomocup 按规则和棋盘大小发布历史等级分，FreeStyle15 对应本项目的规则。查阅时该榜的 Rapfi 2025 为 2716，KataGomo 2026 为 2696，Yixin 2018 为 2175，Carbon 2017 为 1624。Rapfi 也赢得了 2026 年 15×15 自由规则一级组。榜单采用赛史和 Bayesian Elo 计算，年度赛事名次与历史榜单分数来自不同统计范围。[Gomocup 等级分](https://gomocup.org/elo-ratings/) · [等级分计算代码](https://github.com/Gomocup/GomocupEloRating) · [2026 年赛果](https://gomocup.org/results/gomocup-result-2026/)
- **人类棋手**。国际连珠联盟的国际 Gomoku 规则采用 Swap2 和恰好五连，等级分使用 Whole-History Rating，常规和快棋分榜。把本项目的表现换算为人类等级分，需要在相同规则和用时下与已有评级的人类棋手对局标定。[国际 Gomoku 规则第 1、2、4、12 条](https://www.renju.net/gomokurules/) · [WHR 原论文](https://www.remi-coulom.fr/WHR/)

## 评测对象与方法

| 项目 | 本次配置 |
| --- | --- |
| 权重 | `ming_gomoku/weights/ming-gomoku-v1.pt`（评测时位于 `artifacts/fs15x-bf16-e2/weights.pt`，内容相同），FS15x 监督预训练 2 轮 |
| 权重 SHA-256 | `7f625aa55964a6b023c0d95f0510ba0788798c0503776247f796c028562d6462` |
| 原生引擎 | C++ `SearchForest` 默认配置，每次选择落点预算 128 次根节点下降，根节点首次评估另计，复用子树，关闭自对弈噪声 |
| 执行环境 | Ryzen 9 9950X、RTX 5070 Ti、PyTorch 2.13.0+cu132，模型推理用 CUDA BF16，搜索用 4 个原生工作线程 |
| 对手用时 | Piskvork `timeout_turn=200` 毫秒，每手提供充足的全局剩余时间，统计以成功完成批次的棋盘终局为准 |
| 开局 | Gomocup 2026 自由 15×15 开局文件中的全部 12 个开局，保留原顺序，3 至 11 手，每个开局换边下两局 |
| 计分 | 胜 1 分、和 0.5 分、负 0 分，分别记录先后手、逐局棋谱和终局 |

采用赛事开局来减少首手影响，8 个开局以 H8 开始，另外 4 个保留赛事原位。Gomocup 2026 自由 15×15 一级组是单步上限 300 秒、单局上限 1000 秒的赛事设置。本次用固定模拟预算对固定每手时限，是在本机进行的快速对照。[Gomocup 赛制](https://gomocup.org/detail-information/) · [2026 开局与赛果档案](https://gomocup.org/static/tournaments/2026/results/gomocup2026results.zip) · [官方对手下载](https://gomocup.org/download-gomoku-ai/)

我还用赛事开局的 66 个合法前缀检查了网页的 `gomoku.onnx`（即本仓库的 `ming_gomoku/weights/ming-gomoku-v1.onnx`）。它和默认权重 在 CPU FP32 下的策略概率最大绝对误差为 `1.85e-6`，胜和负概率为 `1.01e-6`。和本机 AlphaZero 小试权重（未发布）比较时，对应误差为 0.151 和 0.101。这支持将本次测试对象认定为网页所用的预训练权重。网页搜索、选点随机和硬件后端各自会影响实际对局，所以下列成绩适用于原生配置。

## 模型实战结果

| 对手 | 胜 / 和 / 负 | 模型执黑 | 模型执白 | 得分率 | 复测耗时 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Carbon 2017（2.4） | 24 / 0 / 0 | 12 / 0 / 0 | 12 / 0 / 0 | 100.0% | 47 秒 |
| Yixin 2018（0.7.13） | 23 / 0 / 1 | 12 / 0 / 0 | 11 / 0 / 1 | 95.8% | 60 秒 |
| Rapfi 2025（0.43.01） | 2 / 3 / 19 | 2 / 1 / 9 | 0 / 2 / 10 | 14.6% | 169 秒 |

模型两盘击败 Rapfi 的棋均执黑，分别在开局 3 和 11 的第 65、73 手结束。执白虽未击败 Rapfi，但和了两盘，对 Yixin 和 Carbon 合计 23 胜 1 负。白棋在本次快测中能稳定赢下这两个基准对手。对 Rapfi 的 12 个开局中，有 8 个开局换边后都输，因此与 Rapfi 的差距在换边后依然存在。

按实际得分率 `S = (胜局 + 0.5 × 和局) / 总局数` 换算，头对头差值为 `400 × log10(S / (1 - S))`。对 Rapfi 约为 **−307 Elo**，按 12 个开局整对重采样，95% 区间约为 **−545 至 −172 Elo**。对 Yixin 约为 **+545 Elo**，但仅有一负，重采样可能得到全胜，差值上端在该公式下无有限估计。对 Carbon 全胜，只报告战绩。

## 本地 Elo 如何得到

除了模型的 72 局，还让三款公开引擎两两换边对战，各 24 局。Yixin 对 Carbon 为 22 胜 2 负。Rapfi 对 Carbon 为 24 胜，对 Yixin 为 23 胜 1 负。用全部 **144 局**拟合静态 Bradley–Terry 得分模型，规定同场 Yixin 的本地分为 1500。每个对阵额外计入 0.5 胜和 0.5 负的平滑先验，避免全胜造成分数发散。95% 区间来自 10,000 次开局重采样，每次对所有对阵使用同一组抽中的开局，并保留各开局的两局换边成绩。[Bradley–Terry 模型与 Elo 尺度](https://www.remi-coulom.fr/WHR/WHR.pdf)

| 引擎与配置 | 本地 Elo | 开局重采样 95% 区间 |
| --- | ---: | ---: |
| Rapfi 0.43.01，200 ms | 2101 | 1970–2292 |
| **当前模型，原生 MCTS 128 次模拟** | **1865** | **1747–2011** |
| Yixin 0.7.13，200 ms | 1500 | 基准固定 |
| Carbon 2.4，200 ms | 1153 | 984–1291 |

将先验改为每个对阵各加 0.25 胜负或各加 1 胜负，模型分别得到 1907 和 1810。**对手之间的实战排序比个位数的 Elo 更值得关注。** 区间反映这 12 个开局内的样本波动。正式榜单是在另一套硬件、比赛时限和对手池中得到的，直接使用榜单分数加上本地胜率换算出的差值，会给出彼此不一致的估计。

## 棋谱与复核

- [144 局完整棋谱与评测参数](results/gomoku-strength-20261129-games.json)。`players[0]` 是记录视角，`first_color` 是该引擎的执色，`result` 以 1、0、−1 记录胜、和、负。`moves` 用从 0 开始的行优先索引，H8 为 112。棋谱包含预置开局，和棋走满 225 手。
- 用独立的 Python 四方向连线检查重新走了全部 144 局，验证了落子合法性、终局手数、赛果以及开局换边完整性。6 个计分批次全部走到棋盘终局，合计约 5 分 6 秒。
- 兼容性检查中，Hewer 的本机进程在首个局面退出。Yixin 改用首局面 `BOARD`、后续 `TURN` 的增量协议后完成全部对局。表中采用成功复测的批次。

## 复现

对手引擎不随仓库分发，可从 [Gomocup 官方下载页](https://gomocup.org/download-gomoku-ai/) 获取 Carbon 2017、Yixin 2018，Rapfi 0.43.01 见 [Rapfi 发布页](https://github.com/dhbloo/rapfi/releases)。12 个开局已写在 `benchmarks/openings.py` 中。

```bash
python -m benchmarks.gomocup_match model:carbon=engines/pbrain-carbon.exe model:yixin=engines/pbrain-Yixin2018.exe     model:rapfi=engines/pbrain-rapfi-windows-avx2.exe carbon=engines/pbrain-carbon.exe:yixin=engines/pbrain-Yixin2018.exe     carbon=engines/pbrain-carbon.exe:rapfi=engines/pbrain-rapfi-windows-avx2.exe     yixin=engines/pbrain-Yixin2018.exe:rapfi=engines/pbrain-rapfi-windows-avx2.exe --output runs/strength
python -m benchmarks.analyze_strength runs/strength
# 直接从本次棋谱重新计算上文的胜负、头对头差值与本地 Elo：
python -m benchmarks.analyze_strength benchmarks/results/gomoku-strength-20261129-games.json
```

每对引擎各下 24 局（12 个开局 × 换边），每步 200 毫秒，模型每步 128 次模拟。
