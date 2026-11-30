<p align="center">
  <img src="./board-game-webui/src/assets/logo.svg" width="76" height="76" alt="棋室标志">
</p>

<h1 align="center">棋室</h1>

<p align="center"><strong>用四个专用小模型，在浏览器里下棋和复盘。</strong></p>

<p align="center">
  <strong>4</strong> 个棋类模型 &nbsp;·&nbsp;
  合计约 <strong>590 万</strong>参数 &nbsp;·&nbsp;
  ONNX 模型文件合计 <strong>23.7 MB</strong>
</p>

<p align="center"><a href="./README.md">English</a> &nbsp;·&nbsp; <strong>简体中文</strong></p>

![棋室大厅，展示黑白棋、五子棋、中国象棋和步步为营的棋盘与模型信息](./docs/screenshots/lobby.zh-CN.png)

## 四款棋，四个引擎

每款棋都有一个小型策略价值网络，用来估计哪些着法值得考虑、局面对谁有利。树搜索再比较这些着法的后续变化。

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
- **棋局留在本机。** 推理和搜索都在浏览器内完成。ONNX Runtime Web 优先使用 WebGPU，也支持 WebAssembly。网页和对应棋种的引擎文件缓存后，可以离线重新打开。

![中国象棋第 10 手的分析界面，棋盘显示推荐着法，右栏显示候选得分和局势走势](./docs/screenshots/xiangqi-analysis.zh-CN.png)

## 本地运行

使用 Node.js 22.12 或更新版本。

```bash
git clone https://github.com/narrastory/ming-board-game-room.git
cd ming-board-game-room/board-game-webui
npm ci
npm run dev
```

打开 Vite 输出的本地地址。在同一目录运行 `npm run build` 可以生成 `dist/` 下的静态站点。
