<p align="center">
  <img src="./board-game-webui/src/assets/logo.svg" width="76" height="76" alt="Board Game Room logo">
</p>

<h1 align="center">Board Game Room</h1>

<p align="center"><strong>Small models, big brains. All in a static website!</strong></p>

<p align="center"><a href="https://narrastory.github.io/ming-board-game-room/"><strong>Play online ↗</strong></a></p>

<p align="center">
  <strong>4</strong> game-specific models &nbsp;·&nbsp;
  <strong>5.9M</strong> parameters in total &nbsp;·&nbsp;
  <strong>23.7 MB</strong> of ONNX model files
</p>

<p align="center"><strong>English</strong> &nbsp;·&nbsp; <a href="./README.zh-CN.md">简体中文</a></p>

**Board Game Room is a fully static website.** Once deployed, visitors can open the URL in a modern browser to play or review a game. The page loads the deep learning model and runtime for the selected game on demand. Inference and tree search both run on the device.

![Board Game Room lobby with boards and model details for Reversi, Gomoku, Xiangqi, and Quoridor](./docs/screenshots/lobby.en.png)

I designed all four model architectures and trained the models using public datasets and the AlphaZero approach. They already play at a level far beyond human players, with room to grow before matching the leading engines in their respective games.

**Compact models, strong play.** Try a higher difficulty for a serious challenge. Each game uses a small policy–value network to evaluate positions and shortlist moves, then uses tree search to examine the continuations. An endgame solver can determine the exact result in some positions.

## Four games, four engines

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

### Four games in action

<table>
  <tr>
    <td width="50%" valign="top"><strong>Reversi</strong><br>
      <a href="./docs/screenshots/reversi-analysis.en.png"><img src="./docs/screenshots/reversi-analysis.en.png" alt="Reversi analysis with candidate squares and a score history"></a>
    </td>
    <td width="50%" valign="top"><strong>Gomoku</strong><br>
      <a href="./docs/screenshots/gomoku-analysis.en.png"><img src="./docs/screenshots/gomoku-analysis.en.png" alt="Gomoku analysis showing candidate moves on a 15 by 15 board"></a>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top"><strong>Xiangqi</strong><br>
      <a href="./docs/screenshots/xiangqi-analysis.en.png"><img src="./docs/screenshots/xiangqi-analysis.en.png" alt="Xiangqi analysis with a move recommendation, candidate scores, and a score chart"></a>
    </td>
    <td width="50%" valign="top"><strong>Quoridor</strong><br>
      <a href="./docs/screenshots/quoridor-analysis.en.png"><img src="./docs/screenshots/quoridor-analysis.en.png" alt="Quoridor analysis with pawn moves, wall placements, and a win-rate chart"></a>
    </td>
  </tr>
</table>

## Develop and deploy

Use Node.js 22.12 or newer for local development.

```bash
git clone https://github.com/narrastory/ming-board-game-room.git
cd ming-board-game-room/board-game-webui
npm ci
npm run dev
```

Open the local URL printed by Vite. To publish the site, run `npm run build` and serve the contents of `dist/` on a static host. Visitors can then play directly from the site URL.

## License

The original WebUI source and shared project files are distributed under the [MIT License](./LICENSE).

The engines and their model files, including the ONNX copies bundled with the WebUI, follow their respective component licenses. [Ming-Reversi](./Ming-Reversi/LICENSE), [Ming-Gomoku](./Ming-Gomoku/LICENSE), and [Ming-Quoridor](./Ming-Quoridor/LICENSE) use MIT. [Ming-Xiangqi](./Ming-Xiangqi/LICENSE) uses GPL-3.0-or-later.
