# Ming-Quoridor

**English** | [简体中文](README.zh-CN.md)

**A 2.6 MB AlphaZero engine for standard 9×9 two-player Quoridor, trained from scratch by self-play.**

[Architecture](#architecture) · [Training](#training-method) · [Search](#inference-and-search) · [Strength](#strength) · [Usage](#usage)

## Overview

Ming-Quoridor combines a 631,010-parameter policy-value network, **QuoridorNet**, with a batched Gumbel AlphaZero search (MCTS) written in C++. It is a deep-learning engine in the AlphaZero style. It learned only from its own games: no human records, no opening book, and no external engine. The same weights run in the browser through ONNX.

| Item | Specification |
|---|---|
| Parameters | 631,010 |
| Weights | `ming-quoridor-v1.pt`: 2,575,922 bytes (PyTorch, FP32 `state_dict`) · `ming-quoridor-v1.onnx`: 3,082,209 bytes (FP32) |
| Network | `5R+5T` trunk, width 64: 5 residual blocks with global pooling, 5 Transformer blocks with graph-distance attention bias |
| Search | Batched Gumbel AlphaZero over many trees, 16 root candidates, sequential halving |
| Released checkpoint | Training round 980 |

## Architecture

![QuoridorNet forward pass and wall-aware attention showing a three-step detour between adjacent squares](docs/model-architecture.en.png)

### Input

The network always sees the board **from the side to move, walking from row 8 toward row 0**. When north is to move, the whole position is flipped top to bottom. Policy logits use these canonical coordinates, and `Board.canonical_action` maps between them and absolute engine actions.

| Input | Shape | Content |
|---|---|---|
| Pawns | 2 × 9×9 | one-hot square of the side to move / the opponent |
| Walls | 2 × 9×9 | horizontal and vertical wall anchors (8×8, zero-padded to 9×9) |
| Open edges | 2 × 9×9 | whether square (r,c) connects down to (r+1,c) and right to (r,c+1) |
| Goal distances | 2 × 9×9 | BFS distance from every square to own / opponent goal row, `d/80`, unreachable = −1 |
| Wall inventory | 2 scalars | own and opponent walls remaining ÷ 10 |
| Graph distances | 81×81 indices | shortest path length between every pair of squares through the current wall layout. Lengths 0–23 each get their own bucket, 24 and longer share one, and unreachable pairs get a separate bucket (26 buckets). Used only as an attention bias |

The C++ engine computes the passage graph, the two distance maps and the all-pairs distances, then caches them per wall layout.

### Trunk `RRTRTRTRTT`, width 64

**R: residual block with global pooling** (82,240 parameters):
`3×3 conv → BN → ReLU → + Linear([channel mean, channel max]) → 3×3 conv → BN`, then add the skip connection and apply ReLU.

**T: Transformer block with graph bias** (34,188 parameters): the 81 squares are tokens, with 4-head self-attention (16 dims per head) and a pre-LayerNorm GELU MLP of 64→128→64. Each head adds two learned biases to the attention scores:
- a **geometric** bias indexed by (Δrow, |Δcol|). That gives 17×9 = 153 entries. Row direction is kept because the goal row is fixed in the canonical view, and |Δcol| keeps the bias mirror-symmetric.
- a **graph-distance** bias indexed by the bucket of the wall-aware shortest-path distance between the two squares (26 entries). Squares that are close on the board but separated by walls can attend to each other differently.

```math
\ell_{ij}^{(h)}=\frac{q_i^{(h)}\cdot k_j^{(h)}}{\sqrt{16}}+b_{\mathrm{geo}}^{(h)}(\Delta r,|\Delta c|)+b_{\mathrm{graph}}^{(h)}\bigl(\beta(d_{ij})\bigr)
```

Each head $h$ applies softmax over keys $j$. The shortest distance $d_{ij}$ along open edges maps to a bucket via $\beta$. Distinct heads learn separate geometric and graph-distance biases.

### Heads

| Head | Structure | Output |
|---|---|---|
| Move | 1×1 conv 64→32 → ReLU → 1×1 conv 32→1 | 81 pawn-destination logits (steps, straight jumps and diagonal jumps all name the destination square) |
| Wall | 2×2 conv 64→32 (no padding) → ReLU → 1×1 conv 32→2 | 64 horizontal + 64 vertical wall-anchor logits |
| Value | [global mean, global max, feature at own pawn, feature at opponent pawn, 2 scalars] (258) → Linear 258→128 → ReLU → Linear 128→3 | win / draw / loss for the side to move. The search uses P(win) − P(loss) |

The 209 actions are `0–80` pawn moves (`9r + c`), `81–144` horizontal walls (`81 + 8r + c`) and `145–208` vertical walls (`145 + 8r + c`). The rules engine supplies the legal mask, and the softmax runs over legal moves only. At the start position there are 3 pawn moves and 128 legal walls. The move-head bias was initialized to log(128/3) so that pawn moves and walls start with about equal total prior.

### Parameter breakdown

| Part | Parameters | Share |
|---|---:|---:|
| Input (conv + scalar projection + BN) | 4,928 | 0.8% |
| 5 residual blocks | 411,200 | 65.2% |
| 5 Transformer blocks (incl. graph-distance bias) | 170,940 | 27.1% |
| Move head | 2,113 | 0.3% |
| Wall head | 8,290 | 1.3% |
| Value head | 33,539 | 5.3% |
| **Total** | **631,010** | |

## Training method

Each training round runs four steps:

1. **Self-play.** The current weights drive the C++ Gumbel MCTS through 256 games, 64 simulations per move. Games run in parallel slots, and a slot is refilled as soon as its game ends. Root Gumbel noise is on. The search's improved policy becomes the policy target. A game still running after 256 plies is truncated: its positions keep their policy targets but get no value label.
2. **Replay.** Each round is saved as a compressed shard: seven board integers per position, an FP16 policy and a packed legal mask. Training samples uniformly from the last 20 rounds, with random left-right mirroring.
3. **Update.** AdamW (lr 3e-4, weight decay 0.01) with batch 512. The number of steps is `ceil(2 × new positions / 512)`, capped at 192. The policy loss is cross-entropy over legal moves. The value loss is win/draw/loss cross-entropy on positions from finished games.
4. **Arena gating.** Every 10 rounds, the candidate plays the current champion. They play 48 games: 24 fixed opening, middlegame and endgame positions, each with sides swapped, at 64 simulations per move. The candidate is promoted only if its conservative score is at least 55% *and* a paired sign-permutation test gives p ≤ 0.05. Training always continues from the latest weights. The champion is kept as a reference.

A shortest-path heuristic, `tanh((opponent distance − own distance + 0.5) / 3)`, was mixed into leaf values during early self-play to give the first games more decisive results. Its starting weight was 0.5, and it was faded out by a guard on truncation and cycle rates. From round 59 onward, self-play used pure network values.

| Phase | Rounds | Hardware | Training time (summed per-round metrics) |
|---|---|---|---:|
| Local | 1–150 | RTX 5070 Ti, BF16 autocast, 64 game slots, 8 search threads | ≈ 3.2 h |
| Cloud continuation | 151–980 | RTX 2080 Ti, FP16 autocast, 128 game slots, 9 search threads | ≈ 14.5 h |

Through round 980, training played **250,880 self-play games**, collected **16,701,850 replay positions** and made **65,703 optimizer steps**. The continuation run went on to round 1289. The arena champion stopped changing after round 790. Round 980 then beat round 790 by 97–91 (4 truncated) in a local 192-game rematch from new positions, so it was released. Full details are in [docs/training.md](docs/training.md) (Chinese).

To train with the scripts in `training/`, run from the repository root after [building](#build-and-install):

```bash
# new run (the configuration used for rounds 1-150)
python -m training.train_alphazero --run runs/main --rounds 150 --device cuda \
  --precision bf16 --inference-backend cuda-graph --search-workers 8 \
  --games 256 --parallel 64 --simulations 64 --batch-size 512 --updates 192 --replay-ratio 2 \
  --heuristic-weight 0.5 --heuristic-guard 1 \
  --arena-parallel 24 --arena-search-workers 4 --arena-inference-backend cuda-graph

# add 20 more rounds to an existing run (all settings are read back from runs/main/protocol.json)
python -m training.train_alphazero --run runs/main --resume --rounds 20 --device cuda

# stand-alone arena round for any checkpoint
python -m training.arena --round 0 --candidate runs/main/weights/round-00000000.pt --arena-dir runs/arena
```

The run directory holds weights, resumable checkpoints (model + AdamW), replay shards, per-round metrics and the arena state. An interrupted run resumes from the last committed round.

## Inference and search

ONNX Runtime Web uses WebGPU or WASM on the device. A worker batches leaf evaluations, uses sequential halving for root candidates, and reuses nearby subtrees. A winning move in one can be returned directly.

`SearchForest` (C++20, `cpp/search.cpp`) implements Gumbel AlphaZero (Danihelka et al., ICLR 2022):

- **Root:** up to 16 candidates, chosen by policy logits (plus Gumbel noise in self-play), are narrowed by sequential halving. The final move comes from the visit count, with the completed-Q improved policy breaking ties. With `self_play=False` no noise is added, so the search is deterministic.
- **Inside the tree:** children are chosen deterministically from the improved policy (completed Q-values scaled by `(c_visit + max visits) × c_scale`, with `c_visit = 50` and `c_scale = 0.1`).
- **Exact leaves:** finished games, and positions where the side to move can step onto its goal row, are scored exactly instead of by the network.
- **Cycles:** if a pawn move repeats a position already on the current search path, the simulation stops there and backs up that ancestor's network value.
- **Batching:** many trees, one per game, advance together on worker threads. All pending leaves go to the network as one batch. `advance` reuses the subtree of the move played. The training code can also replay a CUDA Graph per batch size.

## Strength

**Round 980 is rated 1643 project Elo, and it scores 43.8% (about −44 Elo) against the public Qudor AI Gen85 engine.**

| Opponent | Games | W–L–Truncated | Score of round 980 | Elo difference (95% CI) |
|---|---:|---|---:|---|
| Round 790 (earlier own checkpoint) | 128 | 63–63–2 | 50.0% | +10 (−16 to +38), joint fit |
| Round 150 (rating anchor, 1500) | 128 | 95–33–0 | 74.2% | +143 (+104 to +187), joint fit |
| [Qudor AI](https://github.com/ktoto1300/Qudor-AI) Gen85 | 48 | 21–27–0 | 43.8% | −44 (−104 to +14) |

- Project Elo comes from a 768-game round robin among rounds 50, 150, 790 and 980. The games started from 64 frozen positions (opening, middlegame and endgame), each played with sides swapped, at 128 simulations per move. Ratings are a Bradley–Terry fit with round 150 fixed at 1500. The 95% interval for round 980 is 1604–1687, from 20,000 bootstrap resamples over starting positions.
- The Gen85 match used 24 of those positions, with sides swapped, and 64 simulations per move for both engines on the same RTX 5070 Ti. The deficit comes from the middlegame (5–11). Openings and endgames were even (8–8 each). The interval includes 0 (two-sided p = 0.375). These numbers hold only for these positions and search budgets. They do not map to human ratings.

Full report with all pairings, method and raw data (Chinese): [benchmarks/strength-report.zh-CN.md](benchmarks/strength-report.zh-CN.md).

## Usage

### Build and install

You need Python ≥ 3.10, PyTorch, NumPy, and a C++20 compiler (GCC ≥ 10, Clang ≥ 12 or MSVC 2022).

```bash
git clone <this repo> Ming-Quoridor && cd Ming-Quoridor
pip install -e .                  # builds ming_quoridor._native via pybind11
```

On Windows with MinGW (e.g. w64devkit), run `python setup.py build_ext --inplace --compiler=mingw32`. Set `MING_QUORIDOR_NATIVE_ARCH=1` to compile with `-march=native`.

CMake works too. It writes the extension straight into `ming_quoridor/`. It uses pybind11 if installed, and otherwise the pybind11 headers that ship with PyTorch:

```bash
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release -DQUORIDOR_BUILD_PYTHON=ON -DPython_EXECUTABLE=$(which python)
cmake --build build
```

Run the training, benchmark and test commands from the repository root. The `training/` package is not installed.

### Python API

```python
from ming_quoridor import Board, Engine, action_index, action_name

engine = Engine.load()                       # bundled ming-quoridor-v1.pt; CUDA if available
board = Board()                              # north (e9) moves first, south starts on e1
board = board.play(action_index("e8"))       # Board.play returns a new board
board = board.play(action_index("e3h"))      # walls: anchor square + h / v

analysis = engine.analyze(board, simulations=128)
print(analysis.best, analysis.value)         # e.g. 'e7', P(win) - P(loss) for the side to move
for move in analysis.moves[:5]:
    print(move.move, move.visits, move.policy)

board = board.play(engine.best_move(board, simulations=128))
print(board.winner, board.walls_left(board.to_move))
```

- `Board`: immutable rules state. It provides `play(action)`, `legal_actions()` (209 booleans), `pawn_moves()`, `pawn(player)`, `walls_left(player)`, `winner`, `to_move`, `mirrored()`, `canonical_action(a)`, `snapshot()`, `Board.from_position(...)`, and `observe()`, which returns the network inputs `[1,8,9,9]`, `[1,2]`, `[1,81,81]`.
- `action_index("e8")` / `action_name(4)`: notation. Pawn moves name the destination square (`a9` is the top-left corner, north starts on `e9`). Walls name their anchor plus `h` or `v`, e.g. `e3h`.
- `QuoridorNet` / `load_model()`: the network. `forward(planes, scalars, distances)` returns `Output(policy_logits, wdl_logits)`. `predict_live` is the callback the native search expects.
- `SearchForest(boards, seed=0, config=SearchConfig())`: low-level batched search. `search(evaluate, simulations, self_play)` returns one `RootResult` per board with `action`, `visits`, `policy` and `value`. `advance` and `replace` reuse trees across moves.

### Export to ONNX

```bash
pip install -e ".[onnx]"
python tools/export_onnx.py ming_quoridor/weights/ming-quoridor-v1.onnx
```

The ONNX model takes one input, `states` (float32 `[B, 7211]`): the 648 board-plane values, then the 2 scalars, then the 6,561 graph-distance buckets, all flattened. It returns `policy` (`[B, 209]` canonical logits; mask illegal moves before the softmax) and `wdl` (`[B, 3]` probabilities). The script checks the ONNX graph against PyTorch on 96 positions at batch sizes 1, 8 and 32. The bundled `ming-quoridor-v1.onnx` is this script's output, byte for byte. Add `--one-hot-distances` for a variant that avoids the integer gather (WebGPU compatibility).

### Run the tests

```bash
pip install -e ".[test]"
python -m pytest            # or: python -m unittest
```

The 26 tests cover distances against a BFS reference, native multithreaded determinism, buffer bindings, CUDA Graph / BF16 inference (skipped without CUDA), replay and mirroring, truncated value masking, heuristic fading, checkpoint recovery, arena scheduling and gating, and loading and searching with the released weights.

### Reproduce the benchmark

```bash
# Rebuild the 64 frozen positions, check them against the protocol, and replay all 768 archived games
# (needs no weights or GPU; --webui points to the companion board-game-webui checkout,
#  whose scripts/quoridor-fixtures.py holds the move sampler used to generate the positions)
python benchmarks/run_local.py --webui ../board-game-webui --output benchmarks/results --verify-only

# Recompute ratings, intervals and p-values from the raw games (reproduces results/summary-local.json)
python benchmarks/analyze_local.py benchmarks/results
```

Only round 980 ships with this repository. A full rerun of the round robin also needs the round 50, 150 and 790 checkpoints, passed as `--weights 50=PATH 150=PATH 790=PATH`; their SHA-256 hashes are in `benchmarks/results/protocol-local.json`. It also needs a CUDA GPU with native BF16. The Gen85 match (`benchmarks/run_external_gen85.py`) needs the [Qudor AI](https://github.com/ktoto1300/Qudor-AI) source at commit `a647a2a0d3e37b8ccc68b50dc7c5765d470c3702` and its Gen85 checkpoint, neither of which is bundled. The script's docstring shows the command.

## Repository layout

```
Ming-Quoridor/
├── cpp/                      C++20 core
│   ├── board.hpp / board.cpp     rules, wall legality, passage graph, distances, observations
│   ├── search.hpp / search.cpp   batched multi-tree Gumbel MCTS
│   └── python_bindings.cpp       pybind11 module ming_quoridor._native
├── ming_quoridor/
│   ├── network.py            QuoridorNet (5R+5T)
│   ├── engine.py             load weights, analyse, pick moves
│   ├── notation.py           e8 / e3h ↔ action index
│   └── weights/              ming-quoridor-v1.pt, ming-quoridor-v1.onnx
├── training/                 self-play, replay, arena gating, training loop, arena presets
├── benchmarks/               strength-evaluation scripts, report and raw results
├── tools/export_onnx.py      ONNX export and verification
├── tests/
└── docs/                     network design, training and arena notes (Chinese)
```

## License

[MIT](LICENSE)

## Acknowledgements

- Search follows Danihelka et al., *Policy improvement by planning with Gumbel*, ICLR 2022. The global-pooling bias in the residual blocks comes from KataGo.
- [Qudor AI](https://github.com/ktoto1300/Qudor-AI) (Gen85) served as the external benchmark opponent.
- Rules follow the official [Gigamic Quoridor rules](https://export.gigamic.com/wp-content/uploads/2021/01/INS-RULES-QUORIDOR_10-2016.pdf).
