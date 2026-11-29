# Ming-Gomoku

**English** | [简体中文](README.zh-CN.md)

**A 15×15 freestyle Gomoku engine: a 1.49M-parameter policy-value network plus a native C++ MCTS.**

[Architecture](#architecture) · [Training](#training-method) · [Search](#inference-and-search) · [Strength](#strength) · [Usage](#usage)

## Overview

Ming-Gomoku pairs **GomokuNet**, a deep-learning policy-value network, with an AlphaZero-style Monte Carlo tree search (Gumbel root selection, batched across many trees, with tactical checks for immediate wins and forced blocks). Rules: 15×15 board, no forbidden moves, five or more in a row wins.

| Item | Specification |
|---|---|
| Parameters | 1,490,700 |
| Weights | `ming-gomoku-v1.pt` 6.0 MB (PyTorch state dict, FP32) / `ming-gomoku-v1.onnx` 6.69 MB (FP32) |
| Model type | policy-value network (line mixing + window/full-board attention) + AlphaZero-style MCTS |
| Training | **supervised pretraining only**: 2 epochs on the FS15x dataset; no self-play in the released weights |
| Strength | ~1865 local Elo (Yixin 2018 = 1500); 49 W / 3 D / 20 L against Carbon, Yixin and Rapfi |

## Architecture

![GomokuNet with line mixing, regular and shifted windows, global attention, and two output heads](docs/model-architecture.en.png)

### Network (GomokuNet)

A 3×3 convolution maps the two planes to 225 tokens of width 128. Three stages of line mixing and attention feed the final LayerNorm. The policy MLP maps each token from 128 to 64 to one logit. The outcome MLP maps pooled mean and max features from 256 to 128 to three logits.

**Input.** Two binary 15×15 planes from the point of view of the side to move: its own stones and the opponent's stones. Actions are numbered `row × 15 + column` (H8, the centre, is 112). The value used by search is P(win) − P(loss).

**LineBlock** (84,096 parameters). Fives are made along straight lines, so each block mixes information along the four directions. After LayerNorm, a depthwise 9×9 convolution in which each channel has only 9 trainable taps on one line (32 channels each for horizontal, vertical, diagonal and anti-diagonal) reaches 4 points in both directions. GELU and a linear projection are applied, followed by a residual add and a pre-norm MLP (128→256→128, GELU).

**Attention blocks** (4 heads × 32 dims, pre-norm, MLP ×2, residual). 5×5 window attention runs on the 9 windows that tile the board. The shifted variant rolls the board by 2 points and masks pairs of points that wrapped around the edge. Full-board attention covers all 225 points. Positions are encoded with a learned relative bias per head, indexed by the unordered pair (max(|Δrow|,|Δcol|), min(|Δrow|,|Δcol|)). The bias is therefore unchanged by the 8 board symmetries. There are 15 such classes in a 5×5 window and 120 on the full board.

```math
\operatorname{Attn}(Q,K,V)=\operatorname{softmax}\!\left(\frac{QK^\top}{\sqrt{32}}+B+M\right)V
```

The learned relative position bias is $B$. The additive mask $M$ blocks wrapped pairs in shifted windows and is zero in regular windows and global attention.

| Part | Parameters | Share |
|---|---|---|
| Stem (Conv3×3 2→128) | 2,432 | 0.2% |
| 3 LineBlocks | 252,288 | 16.9% |
| 6 window-attention blocks (plain + shifted) | 795,240 | 53.3% |
| 3 full-board attention blocks | 398,880 | 26.8% |
| Final LayerNorm | 256 | 0.0% |
| Policy head | 8,321 | 0.6% |
| Outcome head | 33,283 | 2.2% |
| **Total** | **1,490,700** | |

## Training method

The released weights are the result of **supervised learning, not self-play reinforcement learning**. The network was trained to predict the policy and win/loss/draw targets in the `fs15x_label28b` split of the ModelScope dataset [`sigmoid/katago-gomoku-distill-2025.5`](https://www.modelscope.cn/datasets/sigmoid/katago-gomoku-distill-2025.5) (NPZ shards in KataGo training-data format). The AlphaZero self-play script in `training/` can fine-tune these weights, but only a 24-game pilot was ever run with it and its output is not released.

The policy term uses examples with valid move soft labels. The outcome term uses the whole batch.

```math
\mathcal L=H(\pi_{\mathrm{teacher}},\pi_{\mathrm{model}})+H(q_{\mathrm{teacher}},q_{\mathrm{model}})
```

| Setting | Value |
|---|---|
| Training data | 63,940,096 positions per epoch, 2 epochs (127,880,192 samples, 334,732 steps) |
| Augmentation | random one of the 8 board symmetries per sample |
| Loss | soft-target cross-entropy on policy (occupied points masked) + cross-entropy on win/loss/draw |
| Optimiser | AdamW, lr 3e-4, weight decay 0.015, 2,000 warm-up steps, then cosine decay to 0.1 × lr |
| Batch / precision | 384, BF16 autocast on CUDA |
| Hardware / time | one NVIDIA RTX 4090 D, about 5 h 53 min (≈6,050 samples/s) |
| Validation (25,600 positions) | policy loss 1.811, policy top-1 69.4%, win/loss/draw loss 0.461 |

To reproduce (the dataset is downloaded from ModelScope with SHA-256 checks; the script refuses to download more than 20 GiB or to leave less than 5 GiB free):

```bash
pip install -e ".[train]"
python -m training.download_fs15x data/fs15x            # --manifest-only lists the shards and total size
python -m training.train_supervised --data data/fs15x/fs15x_label28b --run runs/fs15x \
    --epochs 2 --batch-size 384 --lr 3e-4 --workers 8   # add --resume to continue after an interruption
```

The run directory receives `checkpoint.pt` (resumable) and `weights.pt` (the state dict, the same format as `ming-gomoku-v1.pt`).

Optional self-play fine-tuning (one round = self-play games + one training pass with a KL-divergence guard; with `--arena-state`/`--arena-book` the new weights must beat the current champion in colour-paired games before they are promoted):

```bash
python -m training.train_alphazero --run runs/az-round-1 --games 24 --simulations 64
python -m training.opening_book screen --weights ming_gomoku/weights/ming-gomoku-v1.pt --output runs/book.json
python -m training.alphazero_loop --run-root runs/az --weights ming_gomoku/weights/ming-gomoku-v1.pt \
    --book runs/book.json --hours 21
```

## Inference and search

The Web UI batches ONNX evaluations in a worker and checks immediate wins, required replies and double threats before inference. Its expected score is $p_{\mathrm W}+p_{\mathrm D}/2$. The native engine supports Gumbel search and PUCT.

`ming_gomoku.SearchForest` (C++20, `cpp/search.cpp`) searches many positions at once. Its leaves are batched into one network call per round, and worker threads advance the trees in parallel.

- **Default (Gumbel AlphaZero, deterministic in play):** at the root, take the top 16 moves by prior (Gumbel noise is added only with `self_play=True`). Visits are allocated by sequential halving, and the final move maximises prior logit + σ(completed Q), with `c_visit = 50`, `c_scale = 0.1`. Below the root, the child chosen is the one whose improved policy most exceeds its visit share. Setting `gumbel = False` switches to PUCT (`c_puct = 1.5`, Dirichlet α 0.15 / 25% for self-play).
- **Tactical checks at every new leaf:** a side with an immediate five is scored as a win. A side facing two separate winning points of the opponent is scored as a loss. Optional settings (`solve_tree`, `skip_forced`, `vcf_depth`) propagate win/loss proofs, follow single forced blocks without spending a network call, and run a shallow VCF (continuous-four) search. These are off by default and were off in the benchmark.
- The simulation budget counts descents from the root (the root's own evaluation is free). `advance()` keeps the subtree below the played move.

## Strength

**About 1865 local Elo with 128 simulations per move: well ahead of Yixin 2018 and Carbon 2017, clearly behind Rapfi.**

| Opponent (200 ms/move) | W / D / L | Ming-Gomoku score | Opponent local Elo |
|---|---|---|---|
| Carbon 2017 (2.4) | 24 / 0 / 0 | 100.0% | 1153 |
| Yixin 2018 (0.7.13) | 23 / 0 / 1 | 95.8% | 1500 (anchor) |
| Rapfi 2025 (0.43.01) | 2 / 3 / 19 | 14.6% | 2101 |
| **Ming-Gomoku** | **49 / 3 / 20** | | **1865** (95% CI 1747–2011) |

- 12 Gomocup 2026 freestyle 15×15 openings, each played with both colours. Ming-Gomoku used the default native search with 128 simulations per move (Ryzen 9 9950X + RTX 5070 Ti, BF16); the engines got 200 ms per move. Ratings come from a Bradley–Terry fit over 144 games, including the engine-vs-engine games, with Yixin fixed at 1500.
- This is a quick local comparison, not a Gomocup rating. See the full report (in Chinese), with the method, confidence intervals and all game records: [benchmarks/strength-report.zh-CN.md](benchmarks/strength-report.zh-CN.md).

## Usage

### Install / build

Requires Python ≥ 3.10, PyTorch, NumPy and a C++20 compiler (GCC ≥ 10, Clang ≥ 12 or MSVC 2022).

```bash
git clone <this repo> Ming-Gomoku && cd Ming-Gomoku
pip install -e .                       # builds ming_gomoku._native with pybind11
```

You can also build with CMake. This builds the extension directly into `ming_gomoku/` along with the C++ tests:

```bash
pip install pybind11
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release -DGOMOKU_BUILD_PYTHON=ON \
      -Dpybind11_DIR="$(python -c 'import pybind11; print(pybind11.get_cmake_dir())')"
cmake --build build
```

On Windows with MinGW (e.g. w64devkit), you can also run `python setup.py build_ext --inplace --compiler=mingw32`. Set `MING_GOMOKU_NATIVE_ARCH=1` to compile with `-march=native`.

### Python API

```python
from ming_gomoku import Board, Engine, parse_square, square_name

engine = Engine.load()                 # bundled ming-gomoku-v1.pt; uses CUDA (BF16) when available
board = Board()
board.play(parse_square("h8"))         # columns a–o, rows 1–15; h8 == 112

analysis = engine.analyze(board, simulations=128)
print(analysis.best, analysis.value, analysis.solved)
for move in analysis.moves[:5]:
    print(move.move, move.visits, move.value)

board.play(engine.best_move(board, simulations=128))
```

- `Board`: `play(action)`, `is_legal`, `legal_moves()`, `winning_moves(color)`, `to_play`, `ply`, `outcome`, `outcome_for(color)`, `encode()` → uint8 [2,15,15], `Board.from_planes(planes, to_play)`.
- `GomokuNet` / `load_model()`: the network. `forward` returns `GomokuOutput(logits [B,225], outcomes [B,3])`. `predict_live(encoded)` is the search callback.
- `SearchForest` / `SearchConfig`: the low-level batched search. `search(model_or_callable, simulations=n)` returns visits, value sums, improved policy, root values, chosen actions and proof flags for every tree.
- `ming_gomoku.network` is pure PyTorch and can be imported without building the extension.

### ONNX export

```bash
pip install -e ".[onnx]"
python tools/export_onnx.py ming_gomoku/weights/ming-gomoku-v1.onnx
```

Input `states` float32 [B,2,15,15]. Outputs `policy` [B,225] (probabilities, occupied points 0) and `wdl` [B,3] (win, loss, draw for the side to move). Opset 17, dynamic batch. The bundled `ming-gomoku-v1.onnx` is byte-identical to this script's output. On 66 opening positions it matches the PyTorch weights to within 1.85e-6 (policy) and 1.01e-6 (outcome).

### Tests

```bash
python -m pytest -q tests             # Python tests (board/search bindings, engine, arena, self-play, data loader)
ctest --test-dir build                # after a CMake build: C++ board/search tests + the Python suite
```

### Reproducing the benchmark

The opponent engines are not bundled. Download Carbon 2017 and Yixin 2018 from the [Gomocup download page](https://gomocup.org/download-gomoku-ai/) and Rapfi 0.43.01 from [its releases](https://github.com/dhbloo/rapfi/releases). Then:

```bash
python -m benchmarks.gomocup_match model:rapfi=engines/pbrain-rapfi-windows-avx2.exe \
    model:yixin=engines/pbrain-Yixin2018.exe model:carbon=engines/pbrain-carbon.exe --output runs/strength
python -m benchmarks.analyze_strength runs/strength
# Recompute the published numbers from the recorded games:
python -m benchmarks.analyze_strength benchmarks/results/gomoku-strength-20261129-games.json
```

The local Elo fit needs the engine-vs-engine matches as well; the full command is in the report.

## Layout

```
Ming-Gomoku/
├── cpp/                  C++20 board (bitboards, five detection) and batched MCTS + pybind11 bindings
├── ming_gomoku/          network.py (GomokuNet), engine.py (Engine, load_model), weights/
├── training/             download_fs15x, train_supervised, train_alphazero, arena, opening_book, alphazero_loop
├── benchmarks/           gomocup_match, analyze_strength, openings, report + recorded games
├── tools/export_onnx.py
└── tests/                C++ and Python tests
```

## License

[MIT](LICENSE)

## Acknowledgements

- Training data: [`sigmoid/katago-gomoku-distill-2025.5`](https://www.modelscope.cn/datasets/sigmoid/katago-gomoku-distill-2025.5) on ModelScope.
- Benchmark opponents and openings: [Gomocup](https://gomocup.org/), [Rapfi](https://github.com/dhbloo/rapfi), Yixin, Carbon.
- Gumbel root search follows Danihelka et al., *Policy improvement by planning with Gumbel*, ICLR 2022.
