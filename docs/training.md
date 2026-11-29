# Quoridor AlphaZero 自对弈训练

本文记录训练实现、正式训练配置和发布模型的训练过程。模型与动作定义见 [网络设计](network-design.md)，换边和晋级规则见 [竞技场设计](arena.md)。所有命令在仓库根目录执行。

## 每轮流程

1. 用最新学习权重驱动 C++ Gumbel MCTS，从初始棋盘批量自对弈。默认每轮 128 局、并行 16 局、每手 64 次模拟。已结束的槽位会立即补入新局。搜索返回的改进策略与规则合法掩码一起转换到当手方坐标。
2. 将本轮经验保存为压缩回放分片。每个样本只保存七个棋盘整数、FP16 策略、压缩合法掩码和 WDL 标签。达到 256 个半回合的局面记为截断，保留策略样本并跳过价值损失。
3. 从最近 20 轮的经验中均匀抽样，默认每轮执行 64 个大小为 64 的优化批次。C++ 编码器按需重建通行边、距离图和注意力距离索引。左右镜像同步应用于棋盘与标签。策略头用合法动作交叉熵，价值头用有终局标签的样本做 WDL 交叉熵。
4. 保存纯模型权重和完整训练检查点。每 10 轮把候选交给 [竞技场](arena.md)，在同一局面交换执边。竞技场维护历史冠军，训练继续从最新学习权重更新。

代码审查可从轮次提交与恢复进入，再跟踪搜索、回放抽样和损失计算。 [轮次驱动](../training/train_alphazero.py) · [C++ 批量搜索](../cpp/search.cpp) · [回放窗口](../training/replay.py) · [C++ 批量观测编码](../cpp/python_bindings.cpp) · [策略与价值损失](../training/train_alphazero.py)

## 开始与恢复

先按 [README](../README.md#usage) 构建原生扩展。下面是 RTX 5070 Ti 上的正式训练起始配置，每轮 256 局，64 槽连续补局，每手 64 次模拟。搜索用 8 个工作线程，竞技场用 4 个线程和 24 个并行槽，候选与冠军都走 FP32 CUDA Graph。训练用 BF16 autocast，模型权重、AdamW 状态和发布权重以 FP32 保存。

```powershell
python -m training.train_alphazero --run runs/main --rounds 150 --device cuda `
  --precision bf16 --inference-backend cuda-graph --search-workers 8 --profile-search 1 `
  --games 256 --parallel 64 --simulations 64 --batch-size 512 --updates 192 --replay-ratio 2 `
  --heuristic-weight 0.5 --heuristic-guard 1 `
  --arena-parallel 24 --arena-search-workers 4 --arena-inference-backend cuda-graph

python -m training.train_alphazero --run runs/main --resume --rounds 20 --device cuda
```

`--rounds` 是本次追加的轮数。常规入口默认配置保留用于 CPU、旧断点和历史基准。竞技场使用单独的模拟预算，默认 `--arena-simulations 64`。续训自动加载原训练和竞技场协议，包括局面池、线程数、混合精度和推理设置。用新配置开始训练时使用新的 `--run` 目录。

原训练使用 Windows 上的 Python 3.12 与 CUDA 版 PyTorch。选择与原生扩展构建时相同、已安装 NumPy 和 CUDA 版 PyTorch 的 Python。

## CUDA Graph 与启发式冷启动

自对弈默认使用 `eager`。CUDA 训练可指定 `--inference-backend cuda-graph`。按实际批量惰性捕获固定容量的图。C++ 绑定把观测打包到可重用锁页输入，图回放只上传真实行并返回对应的 logits 和价值。批量按 8 起步的二次幂档位补齐，上限为并行槽位数。每轮推理结束后释放图，训练在常规路径上更新权重。 [图回放实现](../training/selfplay.py) · [C++ 绑定](../cpp/python_bindings.cpp)

`--inference-weights bf16` 为自对弈创建一份独立的 BF16 推理权重。该选项需要原生 BF16 CUDA 支持。已训练模型的搜索轨迹可能随精度变化，正式训练起始配置使用 FP32 权重与 BF16 autocast。竞技场如果选用 BF16 副本，比赛双方自动使用同一个设置。

`--heuristic-weight 0.5 --heuristic-fade-rounds 10` 的固定日程从 0.5 开始，每轮降 0.05，第 11 轮归零。加 `--heuristic-guard 1` 后，同一权重下连续两轮截断率都不高于 30%、循环回传占比都不高于 20%，才下降一档。下降后，如果截断率比上轮升高约 10 个百分点，或循环回传占比升高约 5 个百分点，下一轮恢复上一档。权重和决策写入指标，续训从最近两轮已提交指标恢复。阈值用于控制早期样本质量，长期效果仍需多轮数据验证。

启发式是 `tanh((对手距离 − 己方距离 + 0.5) / 3)`，距离取自当前通行图。混合仅用于自对弈叶估值。价值标签按实际到达目标边生成，竞技场始终使用纯网络估值。 [搜索回调与训练接入](../training/train_alphazero.py)

## 回放更新预算

设 `--replay-ratio 2`、`--batch-size 512` 时，计划更新步数为 `ceil(2 × 本轮新增局面数 / 512)`，下限为 1，上限由 `--updates` 给出。更新批次仍从回放窗口均匀采样。默认比例为 0，使用固定步数。`training.samples_per_fresh_position` 记录按实际计划步数计算的样本比率，便于识别上限生效的轮次。 [训练更新实现](../training/train_alphazero.py)

`selfplay.completed_simulations` 计实际完成回传的模拟，包含循环回传。`cycle_fraction` 以此作为分母。图回放的捕获次数、捕获总耗时、补齐行数和 CUDA 峰值分配量也写入每轮指标。

## 持久化内容

| 路径 | 内容 |
| --- | --- |
| `weights/round-XXXXXXXX.pt` | 可单独加载的模型权重，包括初始权重 |
| `checkpoints/round-XXXXXXXX.pt` | 模型、AdamW、混合精度状态和累计优化步数 |
| `replay/round-XXXXXXXX.npz` | 每轮紧凑经验 |
| `metrics/round-XXXXXXXX.json` | 完成局、截断局、局面数、推理批次、训练损失和分阶段耗时 |
| `arena/state.json` | 历史冠军指针与下次评估轮号 |
| `state.json`、`protocol.json` | 已提交轮号与固定的训练协议 |

检查点和指针原子保存。检查点写完后若进程中断，下一次会恢复候选并继续竞技场或提交该轮记录。中断在检查点写完之前时，从已提交的上一轮重跑未提交轮。训练目录加锁，避免两个进程同时推进轮数。

## 读速度数据

`selfplay.seconds` 包含搜索和采样全程。`inference_seconds` 是 Python 回调和锁页缓冲区准备耗时，包含图捕获与 CPU/GPU 传输。`network_rows_per_second` 以整个自对弈阶段为分母。`training.encode_seconds` 是采样和重建特征时间，`training.optimize_seconds` 是传输、前向、反向和参数更新耗时。`arena_seconds` 单独计量。`--profile-search 1` 还会记录原生选点、合法动作、拓扑缓存、全源距离、观测打包、回传和完整绑定回调耗时。原生 CPU 分项按线程累计，回调计时使用墙钟。

`training.first_update_seconds` 和 `later_update_ms_mean` 区分每轮首步和后续更新。`selfplay.full_slots` 和 `selfplay.tail` 分别记录搜索开始时所有槽位在用、以及部分槽位已经空出的阶段，包含网络评估量、推理批次、平均批大小和耗时。长跑估算以同一进程的热态轮次为参考。

长跑速度会随模型的落子分布变化。估算时同时看每局步数、每步模拟数、并行槽位和每秒评估量。对早期训练还要看 `value_positions`，它表示由实际胜负标注的局面数。

## 发布模型的训练记录

发布权重 `ming-quoridor-v1.pt` 是第 980 轮的学习权重，从随机初始化开始纯自对弈训练，没有使用人类棋谱或外部引擎的数据。

| 阶段 | 轮次 | 硬件与设置 | 训练耗时（按每轮指标累计） |
| --- | --- | --- | ---: |
| 本地 | 1–150 | RTX 5070 Ti，BF16 autocast，64 槽，8 个搜索线程 | 约 3.2 小时 |
| 云端续训 | 151–980 | 租用的 RTX 2080 Ti，FP16 autocast，128 槽，9 个搜索线程，2 个 CPU 线程 | 约 14.5 小时 |

两段的其余设置相同：每轮 256 局自对弈、每手 64 次模拟、256 个半回合截断、`--replay-ratio 2`、批量 512、每轮至多 192 次更新、最近 20 轮回放窗口、AdamW（学习率 3e-4，权重衰减 0.01）、种子 2026。到第 980 轮共完成 250,880 局自对弈、16,701,850 个回放局面和 65,703 次优化更新。启发式路径估值从 0.5 起步，在护栏控制下逐档下降，第 59 轮起归零，此后的自对弈只用网络估值。

云端续训从第 150 轮的完整检查点恢复，先用短程测量挑选槽位与线程数，再把运行目录 `protocol.json` 中的精度、槽位和线程三项改为上表的值后继续训练。续训会话共推进到第 1289 轮。竞技场冠军在第 790 轮后没有再被替换；第 980 轮在其竞技场中对第 790 轮 29 胜 18 负 1 截断，配对检验 `p = 0.0625`，未达到晋级门槛。随后在本地用 96 个新局面、每手 128 次模拟复赛 192 局，980 对 790 为 97 胜 91 负 4 截断，选定第 980 轮作为发布模型。复赛协议和逐局结果见 [benchmarks/results/rematch-980-vs-790](../benchmarks/results/rematch-980-vs-790/)，完整棋力评测见 [棋力评测报告](../benchmarks/strength-report.zh-CN.md)。

## 回归验证

测试覆盖位集距离与队列 BFS 逐项校验、原生多线程输出一致性、锁页数组绑定、BF16 副本、镜像和回放、截断价值掩码、启发式淡出回退、旧配置断点恢复与轮次调度，以及发布权重的加载与搜索。第 10 轮的回归用例确认后续评估排到第 20 轮。 [训练测试](../tests/test_training.py) · [竞技场测试](../tests/test_arena.py) · [推理与淡出测试](../tests/test_selfplay_inference.py) · [引擎测试](../tests/test_engine.py)
