<p align="center">
  <img src="./board-game-webui/src/assets/logo.svg" width="76" height="76" alt="棋室标志">
</p>

<h1 align="center">棋室</h1>

<p align="center"><strong>小模型，大智慧。静态网页运行！</strong></p>

<p align="center"><a href="https://narrastory.github.io/ming-board-game-room/"><strong>在线试玩 ↗</strong></a></p>

<p align="center">
  <strong>4</strong> 个棋类模型 &nbsp;·&nbsp;
  合计约 <strong>590 万</strong>参数 &nbsp;·&nbsp;
  ONNX 模型文件合计 <strong>23.7 MB</strong>
</p>

<p align="center"><a href="./README.md">English</a> &nbsp;·&nbsp; <strong>简体中文</strong></p>

**棋室是一个纯静态网页。** 部署后，玩家打开网址就能对弈和复盘，只需要一个现代浏览器。页面按需加载对应棋种的深度学习模型和运行时，推理与树搜索都在本机完成。

![棋室大厅，展示黑白棋、五子棋、中国象棋和步步为营的棋盘与模型信息](./docs/screenshots/lobby.zh-CN.png)

这四款棋的模型，都是由本人使用公开数据集，以及AlphaZero算法训练得到，所有模型架构均由本人设计。它们的棋力已经远非人类所能匹敌，但是距离各自的顶级棋类引擎仍有差距。

**小体积，也有硬棋力**，想和 AI 认真较量，可以从高难度试起。每款棋用小型策略价值网络评估局面、筛选着法，再通过树搜索推演后续。有些残局能通过求解器算出确定的结果。

## 四款棋，四个引擎

| 棋种 | 引擎 | 参数量 | ONNX 模型 | 引擎文档 |
| --- | --- | ---: | ---: | --- |
| 黑白棋 | Ming-Reversi h1 | 838,998 | 1.95 MB | [简体中文](./Ming-Reversi/README.zh-CN.md) · [English](./Ming-Reversi/README.md) |
| 五子棋 | Ming-Gomoku | 1,490,700 | 6.69 MB | [简体中文](./Ming-Gomoku/README.zh-CN.md) · [English](./Ming-Gomoku/README.md) |
| 中国象棋 | Ming-Xiangqi | 2,937,527 | 11.98 MB | [简体中文](./Ming-Xiangqi/README.zh-CN.md) · [English](./Ming-Xiangqi/README.md) |
| 步步为营 | Ming-Quoridor | 631,010 | 3.08 MB | [简体中文](./Ming-Quoridor/README.zh-CN.md) · [English](./Ming-Quoridor/README.md) |

各引擎文档包含模型结构、训练方法和棋力评测。网页接入、模型导出和部署说明见 [WebUI README](./board-game-webui/README.md)。

## 对弈与复盘

- **按自己的节奏下棋。** 对战 AI 时可以选择执棋方、五档强度和每步思考上限，也可以两人在同一块棋盘上轮流走棋。
- **看懂局面，试一试别的走法。** 查看候选着法、主要变化和得分走势，从历史局面试走。可以导入棋谱，也可以在终局直接进入复盘。

### 四款棋的分析实录

<table>
  <tr>
    <td width="50%" valign="top"><strong>黑白棋</strong><br>
      <a href="./docs/screenshots/reversi-analysis.zh-CN.png"><img src="./docs/screenshots/reversi-analysis.zh-CN.png" alt="黑白棋分析，棋盘标出候选落点，右侧显示得分走势"></a>
    </td>
    <td width="50%" valign="top"><strong>五子棋</strong><br>
      <a href="./docs/screenshots/gomoku-analysis.zh-CN.png"><img src="./docs/screenshots/gomoku-analysis.zh-CN.png" alt="五子棋分析，15 路棋盘上的候选落子与候选得分"></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top"><strong>中国象棋</strong><br>
      <a href="./docs/screenshots/xiangqi-analysis.zh-CN.png"><img src="./docs/screenshots/xiangqi-analysis.zh-CN.png" alt="中国象棋分析，棋盘显示推荐着法，右栏显示候选得分和局势走势"></a>
    </td>
    <td width="50%" valign="top"><strong>步步为营</strong><br>
      <a href="./docs/screenshots/quoridor-analysis.zh-CN.png"><img src="./docs/screenshots/quoridor-analysis.zh-CN.png" alt="步步为营分析，棋盘标出走兵或放墙的选择，右侧显示胜率走势"></a>
    </td>
  </tr>
</table>

## 本地开发与部署

本地开发使用 Node.js 22.12 或更新版本。

```bash
git clone https://github.com/narrastory/ming-board-game-room.git
cd ming-board-game-room/board-game-webui
npm ci
npm run dev
```

打开 Vite 输出的本地地址。发布时运行 `npm run build`，将 `dist/` 的内容部署到静态托管服务，玩家便可通过网址直接使用。

## 许可证

WebUI 原创源码和项目公共文件采用 [MIT 许可证](./LICENSE)。

各棋类引擎及其模型文件（包括 WebUI 随附的 ONNX 模型）遵循各组件的许可证。[黑白棋](./Ming-Reversi/LICENSE)、[五子棋](./Ming-Gomoku/LICENSE)和[步步为营](./Ming-Quoridor/LICENSE)采用 MIT，[中国象棋](./Ming-Xiangqi/LICENSE)采用 GPL-3.0-or-later。
