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
  "overviewTitle": "Model overview",
  "modelParams": "parameters",
  "modelFile": "model file",
  "modelExecution": "Everything runs on your device; nothing is uploaded",
  "overview": "The AI on this site is **Ming-Reversi**: a neural network with only about 840,000 parameters, combined with Monte Carlo tree search and exact endgame solving. The whole model is under 2 MB, yet it holds its own against the classic engine Edax at medium search depths.",
  "edaxTitle": "Matches against Edax",
  "edax": "**Edax**, written by Richard Delorme, is an open-source Othello program built on classic alpha-beta search and a position evaluation function, and is widely regarded as one of the strongest Othello programs [4]. In these tests Edax ran single-threaded with its opening book off at a fixed search depth; Ming-Reversi used 400 search simulations per move and exact solving from 14 empty squares. Each depth: 200 games (100 random openings, each played with both colours).",
  "table": [
    "Edax depth",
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
    "Win rate"
  ],
  "formulaNotes": [
    "A residual block of two 3×3 convolutions; the board-wide mean and max are added back to every square as global context, following KataGo [3].",
    "The 8 squares on each line are mixed by a learned 8×8 matrix; the four directions are then merged.",
    "$B_{c(i,j)}$ is a learned bias based on the relative position of two squares (row and column distance), unchanged when the board is rotated or mirrored.",
    "The network outputs probabilities of a win, draw and loss; the win rate shown on this site is computed this way."
  ],
  "searchTitle": "Search algorithm",
  "tableTitle": "Table 1. Ming-Reversi against Edax at fixed search depths (n = 200 games per depth).",
  "tableColumns": ["95% CI", "≈ Elo"],
  "tableNote": "Score = (wins + 0.5 × draws) / games. The 95% confidence interval uses the normal approximation; Elo difference = −400 · log₁₀(1/score − 1).",
  "referencesTitle": "References",
  "search": "On every move, Ming-Reversi uses Monte Carlo tree search in the style of AlphaZero [1], with the Gumbel root selection of [2], to look ahead through hundreds or thousands of variations: the neural network suggests which moves are worth exploring and who is ahead, and the search combines those judgements to pick the best move. When only a dozen or so empty squares remain, it calculates every possibility exactly to find the proven best move.",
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
  "overviewTitle": "模型概况",
  "modelParams": "参数量",
  "modelFile": "模型文件",
  "modelExecution": "所有计算都在你的设备上完成，不上传任何数据",
  "overview": "本站的 AI 是 **Ming-Reversi**：一个只有约 84 万参数的神经网络，配合蒙特卡洛树搜索和残局精确计算。整个模型不到 2 MB，却能和经典强豪程序 Edax 的中等深度搜索打得有来有回。",
  "edaxTitle": "与 Edax 的对战",
  "edax": "**Edax** 是由 Richard Delorme 开发的开源黑白棋程序，使用经典的 α-β 搜索和局面评估函数，是公认最强的黑白棋程序之一 [4]。测试中 Edax 使用单线程、关闭开局库、固定搜索深度；Ming-Reversi 每步搜索 400 次，剩余 14 个空格起精确计算。每个深度下 200 局（100 个随机开局，双方各执黑一次）。",
  "table": [
    "Edax 深度",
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
    "胜率"
  ],
  "formulaNotes": [
    "两次 3×3 卷积组成残差块，全盘平均值和最大值作为全局信息加回每个格子，做法参考 KataGo [3]。",
    "每条线上的 8 个位置用一个可学习的 8×8 矩阵互相混合，四个方向的结果再融合。",
    "$B_{c(i,j)}$ 是按两个格子的相对位置（行距、列距）学习的偏置，棋盘旋转或翻转后保持不变。",
    "网络直接输出胜、和、负三种结果的概率，页面上显示的胜率按此计算。"
  ],
  "searchTitle": "搜索算法",
  "tableTitle": "表 1　Ming-Reversi 与固定搜索深度的 Edax 对战结果（每个深度 n = 200 局）",
  "tableColumns": ["95% 置信区间", "≈ Elo 差"],
  "tableNote": "得分率 =（胜 + 0.5 × 和）/ 局数。95% 置信区间按正态近似计算；Elo 差 = −400 · log₁₀(1/得分率 − 1)。",
  "referencesTitle": "参考文献",
  "search": "每一步，Ming-Reversi 都会用 AlphaZero 式的蒙特卡洛树搜索 [1]（根节点采用 Gumbel 选择 [2]）向前推演成百上千种变化：神经网络告诉它哪些着法值得看、局面对谁有利，搜索再把这些判断组合起来，选出最好的一手。当棋盘上只剩十几个空格时，它会直接算尽所有变化，找出确定的最优解。",
  "thanksTitle": "致谢与开源",
  "thanks": "感谢 [Edax](https://github.com/abulmo/edax-reversi)（Richard Delorme）作为对战基准；部分训练数据来自 [Egaroucid](https://www.egaroucid.nyanyan.dev/) 公开的对局数据。",
  "source": "开源地址"
};

export const learnCopy = { en, zh };
