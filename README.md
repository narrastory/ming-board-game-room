<p align="center">
  <img src="./board-game-webui/src/assets/logo.svg" width="76" height="76" alt="Board Game Room logo">
</p>

<h1 align="center">Board Game Room</h1>

<p align="center"><strong>Play and analyze board games with small models running in your browser.</strong></p>

<p align="center">
  <strong>4</strong> game-specific models &nbsp;·&nbsp;
  <strong>5.9M</strong> parameters in total &nbsp;·&nbsp;
  <strong>23.7 MB</strong> of ONNX model files
</p>

<p align="center"><strong>English</strong> &nbsp;·&nbsp; <a href="./README.zh-CN.md">简体中文</a></p>

![Board Game Room lobby with boards and model details for Reversi, Gomoku, Xiangqi, and Quoridor](./docs/screenshots/lobby.en.png)

## Games and engines

Each game has a compact policy–value network that estimates promising moves and evaluates the position. Tree search then compares how those moves play out.

| Game | Engine | Parameters | ONNX model | Engine README |
| --- | --- | ---: | ---: | --- |
| Reversi | Ming-Reversi h1 | 838,998 | 1.95 MB | [English](./Ming-Reversi/README.md) · [简体中文](./Ming-Reversi/README.zh-CN.md) |
| Gomoku | Ming-Gomoku | 1,490,700 | 6.69 MB | [English](./Ming-Gomoku/README.md) · [简体中文](./Ming-Gomoku/README.zh-CN.md) |
| Xiangqi | Ming-Xiangqi | 2,937,527 | 11.98 MB | [English](./Ming-Xiangqi/README.md) · [简体中文](./Ming-Xiangqi/README.zh-CN.md) |
| Quoridor | Ming-Quoridor | 631,010 | 3.08 MB | [English](./Ming-Quoridor/README.md) · [简体中文](./Ming-Quoridor/README.zh-CN.md) |

The engine READMEs cover network architecture, training, and strength benchmarks. Browser integration, model export, and deployment are documented in the [Web UI README](./board-game-webui/README.md).

## Play and analyze

- **Play at your pace.** Choose your side, one of five AI strengths, and a time limit per move. Two people can also share a board.
- **Explore a position.** Compare candidate moves and their continuations, follow the score across moves, and try an alternative line. Import a game record or review a finished game in one click.
- **Keep games on your device.** Inference and search run locally. ONNX Runtime Web uses WebGPU when available and falls back to WebAssembly. Once the app and a game's engine files are cached, that game can reopen offline.

![A Xiangqi analysis session showing the recommended move on the board, ranked candidates, and the score trend across ten plies](./docs/screenshots/xiangqi-analysis.en.png)

## Run locally

Use Node.js 22.12 or newer.

```bash
git clone https://github.com/narrastory/ming-board-game-room.git
cd ming-board-game-room/board-game-webui
npm ci
npm run dev
```

Open the local URL printed by Vite. Run `npm run build` in the same directory to produce the static site in `dist/`.
