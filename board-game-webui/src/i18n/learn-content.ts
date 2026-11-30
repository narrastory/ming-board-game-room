const en = {
  "introTitle": "What is Reversi?",
  "intro": "Reversi, also known as Othello, is a two-player board game. It first appeared in 19th-century England, and in the 1970s Goro Hasegawa of Japan refined it into the rules played today. You can learn it in minutes, yet it takes a lifetime to master.",
  "howTitle": "How to play",
  "rules": [
    "The board has 8×8 squares. The game starts with two black and two white discs in the centre, placed diagonally. **Black moves first.**",
    "Each move must **trap your opponent's discs** between the new disc and one of your own, in a straight line — horizontal, vertical or diagonal — with no empty squares in between.",
    "All trapped discs **flip over** to your colour. One move can flip discs in several directions at once.",
    "If you have no move that traps anything, you **pass** and your opponent plays again.",
    "When neither player can move, the game ends. **The player with more discs wins.**"
  ],
  "tipsTitle": "Three quick tips",
  "tips": [
    "**Corners are gold**: a disc in a corner can never be flipped.",
    "**Beware of squares next to an empty corner**: playing there often hands the corner to your opponent.",
    "**Don't grab too many discs early**: having more moves available matters more than having more discs."
  ],
  "before": "Before the move",
  "after": "After playing d3",
  "overviewTitle": "MingNet H1 for Reversi",
  "aboutIntro": "The AI first uses a neural network to pick out promising moves and judge who is ahead, then searches the lines those moves lead to. In some endgames it can calculate the result exactly.",
  "modelParams": "parameters",
  "modelFile": "FP16 ONNX file",
  "modelExecution": "Everything runs on your device; nothing is uploaded",
  "overview": "MingNet H1 predicts move scores, game outcomes, the final disc margin and ownership on an 8×8 board. The browser uses the same weights as Ming-Reversi for tree search and exact endgame solving.",
  "edaxTitle": "Matches against Edax",
  "edax": "The native Gumbel engine scored **48.50% against Edax 4.7 Level 10** with 400 simulations per move and exact endgame solving. Edax [4] used one thread with its opening book disabled. Each level used 100 random eight-move openings, played with both colours for 200 games.",
  "table": [
    "Edax level",
    "W",
    "D",
    "L",
    "Ming-Reversi score"
  ],
  "scoreNote": "Score = (wins + 0.5 × draws) / games.",
  "architectureTitle": "Model architecture",
  "architecture": "The network views the board as 64 squares. **Convolution blocks** look at the local shape around each square. **Line-mixing blocks** are designed for Othello: discs only flip along rows, columns and diagonals, so the board is split into 60 lines in 4 directions and information is exchanged directly within each line. **Attention blocks** let any two squares attend to each other, capturing long-range relations across the board. The three kinds of block alternate, 80 channels wide, 9 blocks in total.",
  "diagram": {
    "input": [
      "Input 4×8×8 + 6 global values",
      "Own discs, opponent discs, legal moves for each side"
    ],
    "stem": "3×3 convolution, 80 channels",
    "outputs": [
      [
        "Move probabilities",
        "64 squares"
      ],
      [
        "Win / draw / loss",
        "Final disc difference"
      ],
      [
        "Final owner of",
        "each square"
      ]
    ],
    "legend": [
      "Convolution block (local shapes)",
      "Line-mixing block (exchanges information along rows, columns and diagonals)",
      "Attention block (long-range relations)"
    ]
  },
  "formulaNames": [
    "Convolution block",
    "Line-mixing block",
    "Attention block",
    "Expected score"
  ],
  "formulaNotes": [
    "A residual block of two 3×3 convolutions; the board-wide mean and max are added back to every square as global context, following KataGo [3].",
    "The 8 squares on each line are mixed by a learned 8×8 matrix; the four directions are then merged.",
    "$B_{c(i,j)}$ is a learned bias based on the relative position of two squares (row and column distance), unchanged when the board is rotated or mirrored.",
    "The displayed score gives a win one point and a draw half a point."
  ],
  "trainTitle": "Training method",
  "trainText": "H1 was trained in three stages. AlphaZero self-play produced the R1455 teacher, followed by two rounds of search distillation. The resulting model was fine-tuned on **38.58 million Egaroucid positions**, using position evaluations and completed games.",
  "searchTitle": "Browser inference and search",
  "tableTitle": "Table 1. Ming-Reversi against Edax 4.7 (200 games per level).",
  "tableColumns": ["95% CI", "≈ Elo"],
  "tableNote": "Wins score one point and draws score half a point. This benchmark uses opening-pair bootstrap intervals. The relative Elo estimates use Edax at each specified level as the reference.",
  "referencesTitle": "References",
  "search": "The browser batches ONNX Runtime Web evaluations and uses PUCT tree search [1]. It attempts exact endgame solving within the selected difficulty’s empty-square threshold and time budget. The native engine used for the benchmark uses Gumbel root selection [2] and starts exact root solving at 14 empty squares.",
  "thanksTitle": "Acknowledgements & source code",
  "thanks": "Thanks to [Edax](https://github.com/abulmo/edax-reversi) (Richard Delorme) for serving as the benchmark; part of the training data comes from game records published by [Egaroucid](https://www.egaroucid.nyanyan.dev/).",
  "source": "Source code"
};

type LearnCopy = typeof en;

const zh: LearnCopy = {
  "introTitle": "黑白棋是什么？",
  "intro": "黑白棋又叫奥赛罗（Othello），是一种两人对弈的棋类游戏。它在 19 世纪的英国以“Reversi”的名字出现，1970 年代由日本的长谷川五郎整理成今天的规则，随后风靡世界。规则几分钟就能学会，但想下好却需要一辈子——这正是它的魅力。",
  "howTitle": "怎么下？",
  "rules": [
    "棋盘有 8×8 个格子。开局时中间交叉摆着两黑两白，**黑方先走**。",
    "落子时，必须和自己已有的棋子一起，在横、竖或斜线上**把对方的棋子夹在中间**，中间不能有空格。",
    "被夹住的对方棋子**全部翻过来**，变成你的颜色。一步棋可以同时在好几个方向上翻子。",
    "如果没有任何地方能夹住对方，这一回合只能**跳过**，由对方继续下。",
    "双方都不能再下时对局结束，**棋子多的一方获胜**。"
  ],
  "tipsTitle": "三个小技巧",
  "tips": [
    "**角最宝贵**：占住角的棋子永远不会被翻过来。",
    "**小心角旁边的格子**：在空角旁边落子，常常会把角送给对手。",
    "**别急着吃子**：前期翻得多不一定好，让自己有更多地方可下才更重要。"
  ],
  "before": "落子前",
  "after": "d3 落子后",
  "overviewTitle": "MingNet H1 黑白棋引擎",
  "aboutIntro": "AI 先用神经网络判断哪些落点值得考虑、局面对谁有利，再顺着这些落点推演后续变化。在某些残局中，它能精确算到终局，给出确定的结果。",
  "modelParams": "参数量",
  "modelFile": "FP16 ONNX 文件",
  "modelExecution": "所有计算都在你的设备上完成，不上传任何数据",
  "overview": "MingNet H1 在 8×8 棋盘上预测落点分数、胜和负、终局子差和每格归属。浏览器和 Ming-Reversi 原生引擎使用同一组权重，配合树搜索和精确残局求解。",
  "edaxTitle": "与 Edax 的对战",
  "edax": "启用精确残局求解、每步 400 次模拟时，Gumbel 原生引擎对 **Edax 4.7 Level 10 的得分率为 48.50%**。Edax [4] 使用单线程并关闭开局库。每档使用 100 个随机八手开局，双方换色对弈，共 200 局。",
  "table": [
    "Edax 等级",
    "胜",
    "和",
    "负",
    "Ming-Reversi 得分率"
  ],
  "scoreNote": "得分率 =（胜 + 0.5 × 和）/ 局数。",
  "architectureTitle": "模型结构",
  "architecture": "网络把棋盘看成 64 个格子。**卷积块**观察每个格子周围的局部形状；**棋线混合块**是专为黑白棋设计的：翻子只沿横、竖、斜线发生，所以它把棋盘拆成 4 个方向的 60 条线，在每条线内部直接交换信息；**注意力块**让任意两个格子互相“关注”，负责全盘的远距离关系。三种积木交替排列，宽度 80 个通道，一共 9 层。",
  "diagram": {
    "input": [
      "输入 4×8×8 + 6 个全局数值",
      "己方子、对方子、己方可下位置、对方可下位置"
    ],
    "stem": "3×3 卷积，80 通道",
    "outputs": [
      [
        "落子概率",
        "64 格"
      ],
      [
        "胜/和/负概率",
        "终局子差"
      ],
      [
        "每格终局",
        "归属"
      ]
    ],
    "legend": [
      "卷积块（局部形状）",
      "棋线混合块（沿横、竖、斜线传递信息，专为黑白棋设计）",
      "注意力块（全盘远距离关系）"
    ]
  },
  "formulaNames": [
    "卷积块",
    "棋线混合块",
    "注意力块",
    "期望得分"
  ],
  "formulaNotes": [
    "两次 3×3 卷积组成残差块，全盘平均值和最大值作为全局信息加回每个格子，做法参考 KataGo [3]。",
    "每条线上的 8 个位置用一个可学习的 8×8 矩阵互相混合，四个方向的结果再融合。",
    "$B_{c(i,j)}$ 是按两个格子的相对位置（行距、列距）学习的偏置，棋盘旋转或翻转后保持不变。",
    "界面按胜记 1 分、和记 0.5 分计算期望得分。"
  ],
  "trainTitle": "训练方法",
  "trainText": "H1 经过三个训练阶段。AlphaZero 自对弈得到 R1455 教师模型，随后进行两轮搜索蒸馏。最后用 **3858 万个 Egaroucid 局面**微调，监督信号来自局面评估和自然终局的对局。",
  "searchTitle": "浏览器推理与搜索",
  "tableTitle": "表 1　Ming-Reversi 对 Edax 4.7（每档 200 局）",
  "tableColumns": ["95% 置信区间", "≈ Elo 差"],
  "tableNote": "胜记 1 分，和记 0.5 分。置信区间按开局对进行 bootstrap 重采样，Elo 差以各档 Edax 为参照。",
  "referencesTitle": "参考文献",
  "search": "浏览器批量执行 ONNX Runtime Web 推理，并用 PUCT 搜索 [1]。精确残局求解受所选难度的空格阈值和时间预算限制。评测使用的原生引擎在根节点采用 Gumbel 选择 [2]，根局面剩 14 个空格时开始精确求解。",
  "thanksTitle": "致谢与开源",
  "thanks": "感谢 [Edax](https://github.com/abulmo/edax-reversi)（Richard Delorme）作为对战基准；部分训练数据来自 [Egaroucid](https://www.egaroucid.nyanyan.dev/) 公开的对局数据。",
  "source": "开源地址"
};

export const learnCopy = { en, zh };
