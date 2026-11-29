# Ming-Xiangqi

English | [简体中文](README.zh-CN.md)

**A 2.94M-parameter Transformer policy/value network with Monte Carlo tree search for Xiangqi.**

[Architecture](#architecture) · [Training](#training-method) · [Search](#inference-and-search) · [Strength](#strength) · [Usage](#usage)

Ming-Xiangqi pairs a small AlphaZero-style network with a batched PUCT search, native Xiangqi rules (including perpetual-check and perpetual-chase adjudication) and a short checking-win prover. The FP32 weights fit in 11.8 MB and run in a browser through ONNX.

## Overview

| Item | Specification |
|---|---|
| Model | AlphaZero-style policy/value network (10-layer Transformer over the 90 intersections) + MCTS (PUCT); no alpha-beta search |
| Parameters | 2,937,527 |
| Weights | `ming-xiangqi-v1.safetensors` 11,762,620 bytes (FP32) / `ming-xiangqi-v1.onnx` 11,983,558 bytes (FP32) |
| Strength | 43.75% score vs Fairy-Stockfish NNUE depth 5 (about -44 Elo) at 128 simulations per move |
| Training | Supervised only: distillation of Px0 self-play data, then human game records |

## Architecture

![XiangqiNet with square and rule embeddings, ten Transformer layers, and policy and value heads](docs/model-architecture.en.png)

The encoder processes 90 intersection tokens with width 192 using ten pre-norm Transformer layers. Attention uses six heads of width 32 and a per-head 19 × 17 table of relative rank and file offsets. The feed-forward width is 352. The value head mean-pools the final tokens and uses a 192 → 128 → 3 MLP.

### Input

Everything is encoded from the side to move's perspective (for Black the board is flipped rank-wise and the colours swapped), so one network plays both sides.

| Input | Content |
|---|---|
| 90 piece codes | empty, or one of 7 own / 7 opponent piece types per intersection |
| 3 rule features | black to move, current position already repeated, no-capture half-moves / 119 |

The network sees only the current position. The rules engine keeps the full move history for repetition, perpetual check/chase and the 120-ply no-capture rule; adding 7 history frames to the network was tested and gave no significant playing gain (see the design doc).

```math
\ell_a=\frac{S_{u(a)}\cdot T_{v(a)}}{\sqrt{64}},\qquad a\in\{0,\ldots,2061\}
```

The action table maps action $a$ to a source $u(a)$ and destination $v(a)$. Their 64-dimensional projections $S$ and $T$ determine the logit.

### Parameters

| Part | Parameters |
|---|---:|
| Embeddings (pieces, positions, rule projection) | 20,928 |
| 10 Transformer layers (286,642 each: QKV 111,168, output 37,056, FFN 135,712, norms 768, relative bias 1,938) | 2,866,420 |
| Final LayerNorm | 384 |
| Policy head | 24,704 |
| Value head | 25,091 |
| **Total** | **2,937,527** |

## Training method

The network was trained by supervised learning in four stages, each starting from the previous weights. Policy targets are Px0 search visit distributions (Px0Data) or the move played (human games); value targets are game results as win/draw/loss. Every training position is mirrored left-right with probability 0.5, and data is split into training/validation by whole game.

| Stage | Data | Schedule | Hardware |
|---|---|---|---|
| run01 | 3,200 Px0Data games, 12 positions each (34,178 positions) | from scratch, 4 epochs, batch 128, AdamW, one-cycle LR max 3e-4 | RTX 5070 Ti |
| run02 | 10,000 further Px0Data games (107,762 positions) | 2 epochs, batch 256 | RTX 5070 Ti |
| stream01 | Px0Data streamed, 12 positions per game (4,293,813 positions) | 1 pass, batch 256, LR 1e-4 (300 warm-up steps), BF16, 12 min 06 s | RTX 5070 Ti |
| **stream02 = v1** | CCPD, CGLemon DPXQ, CGLemon WXF and every Px0Data position (114,888,358 positions over 2 epochs) | 2 epochs, batch 1024, LR 1e-4, BF16, 117,508 steps, 3.1 h | RTX 4090 D |

On 18,351 held-out Px0 positions, stage 4 lowered policy cross-entropy from 2.688 to 2.288 (top-1 agreement with Px0's most-visited move 30.4% to 43.5%) and WDL cross-entropy from 0.822 to 0.788. The 16 benchmark openings and their mirror images were excluded from the human-game stream. A 10-generation Gumbel self-play RL run (`training/rl_selfplay.py`) was also tried from v1, but its final generation scored 32.0% against v1 in 128 games, so it was not adopted. Stage-by-stage details and the architecture ablations (absolute vs relative position, with vs without 7-frame history) are in [docs/xiangqi-neural-network-design.md](docs/xiangqi-neural-network-design.md) (Chinese), with the raw training records in [docs/training-records/](docs/training-records/).

#### Training data

Training data is not included. Download it into `data/` with these file names:

| File | Source | Notes |
|---|---|---|
| `data/px0data-v727.zip` | [Px0Data on Kaggle](https://www.kaggle.com/datasets/pikacat/px0data) (`archive.zip`, renamed) | 10.27 GB; 400,039 self-play games, 48,039,036 V6 records; Kaggle lists the license as "Unknown" |
| `data/ccpd-main.zip` | [Chinese Chess Practical Dataset](https://github.com/Yvonne761/Chinese-Chess-Practical-Dataset) (repository ZIP) | 58,528 records; CC BY 4.0 |
| `data/cglemon-dpxq-99813.pgns` | [CGLemon/chinese-chess-PGN](https://github.com/CGLemon/chinese-chess-PGN) `dpxq-99813games.pgns` | ICCS notation |
| `data/cglemon-wxf-41743.pgns` | same repository, `WXF-41743games.pgns` | ICCS notation |

#### Training commands

All commands require a CUDA GPU with BF16 support and the native libraries (see [Usage](#usage)).

```bash
# Stages 1-2: fixed-sample architecture comparison
python training/train_sample.py --archive data/px0data-v727.zip --output runs/run01
python training/train_sample.py --archive data/px0data-v727.zip --output runs/run02 \
    --models relative relative_history --games 10000 --skip-games 3200 --sample-stop 66000 \
    --epochs 2 --batch-size 256 --initialize-from runs/run01/relative.safetensors

# Stage 3: streamed Px0Data, one-hour budget
python training/train_stream.py --archive data/px0data-v727.zip --output runs/stream01 \
    --initialize-from runs/run02/relative.safetensors

# Stage 4 (the released model): all four sources, every position, two epochs
python training/train_stream.py --archive data/px0data-v727.zip --output runs/stream02 \
    --initialize-from runs/stream01/relative.safetensors --with-game-records --all-positions \
    --epochs 2 --batch-size 1024 --buffer-games 96 --workers 8 --max-minutes 0 --validate-every 300
# (on Linux: bash training/run_linux.sh train runs/stream02 runs/stream01/relative.safetensors)

# Optional: Gumbel self-play RL (not used for v1)
python training/rl_selfplay.py --run runs/rl01 --generations 10
```

Each run writes `relative.safetensors` (or `gen_XXXX.safetensors`) and a `results.json` training record.

## Inference and search

A Web Worker batches inference with WebGPU or WASM. PUCT uses policy probabilities normalized over legal moves and leaf value $p_{\mathrm W}-p_{\mathrm L}$. Proven results propagate through the tree.

`ming_xiangqi.search.Search` is a Python PUCT search used by the benchmark:

- Priors are a softmax of the policy logits over the legal moves; the leaf value is P(win) - P(loss). Selection uses `Q + 1.5 * P * sqrt(N_parent) / (1 + N)`; unvisited moves start at the parent value minus 0.3 x sqrt(prior mass already visited) (Lc0-style first-play urgency).
- Leaves are collected in batches with virtual visits; on CUDA the network runs in BF16 through captured CUDA graphs (batch 1/4/8/16). The tree is reused after each move.
- A native checking-win prover (sequences of checks, depth 7 plies at the root and 5 inside the tree, within 1,024 nodes and 2.5 ms per move) proves short forced mates; proven results are backed up exactly.
- Repetition handling: Xiangqi perpetual-check/chase rulings come from the native rules; the search can avoid drawing repetitions when another move is nearly as good, and a draw-preference parameter makes draws slightly less attractive.

`ming_xiangqi.batched` drives `cpp/batched_engine.cc`, a multi-threaded C++ engine that plays hundreds of games at once with PUCT or Gumbel root search (sequential halving); it is used for self-play RL and arenas.

## Strength

**At 128 simulations per move, Ming-Xiangqi scores 43.75% (about -44 Elo) against Fairy-Stockfish with NNUE at depth 5, and is clearly ahead at NNUE depth 3.**

| Fairy-Stockfish | W / D / L / cut-off | Score | Relative Elo | Approx. 95% interval |
|---|---:|---:|---:|---:|
| Classical eval, depth 3 | 30 / 1 / 1 / 0 | 95.31% | +523 | +338 to no finite bound |
| Classical eval, depth 6 | 25 / 2 / 4 / 1 | 82.81% | +273 | +125 to +523 |
| NNUE, depth 3 | 22 / 5 / 4 / 1 | 78.13% | +221 | +112 to +364 |
| **NNUE, depth 5** | **10 / 3 / 14 / 5** | **43.75%** | **-44** | **-150 to +66** |
| NNUE, depth 6 | 7 / 6 / 17 / 2 | 34.38% | -112 | -238 to -11 |

- 32 games per row: 16 human opening prefixes (20-28 plies, CGLemon WXF), each played with both colours. Fairy-Stockfish `051125 LB` Xiangqi release (`xiangqi-c07e94a5c7cb.nnue`), 1 thread, 16 MiB hash. Ming-Xiangqi used its standard profile: 128 new PUCT simulations per move, tree reuse, checking-win prover, draw preference 0.08. Games not finished 240 plies after the opening count as half a point; the interval resamples opening pairs.
- Windows, AMD Ryzen 9 9950X, RTX 5070 Ti. On 32 short checking-win puzzles (30 from XiangqiBench), the standard profile found the first winning move in 23 (71.9%), versus 10 for the raw policy.

Full report (Chinese), with methodology, tactics breakdown and raw games: [benchmarks/strength-report.zh-CN.md](benchmarks/strength-report.zh-CN.md).

## Usage

### Install and build

Requires Python >= 3.10, PyTorch, NumPy, Safetensors, and a C++20 GCC or Clang (on Windows, MinGW-w64 such as [w64devkit](https://github.com/skeeto/w64devkit); MSVC is not supported).

```bash
git clone <this repo> Ming-Xiangqi && cd Ming-Xiangqi
python build_native.py            # downloads Px0 + Abseil into third_party/, builds ming_xiangqi/native/
pip install -e ".[test]"
python -m pytest -q               # 50 tests
```

`build_native.py` fetches the pinned [Px0](https://github.com/official-pikafish/px0) commit `e82f3bbbf55a120723e0809d4225d4330de8e2ee` and [Abseil](https://github.com/abseil/abseil-cpp) `20250127.1`, compiles `cpp/rules_bridge.cc` and `cpp/batched_engine.cc` against Px0's `chess/board.cc`, `chess/position.cc` and `utils/logging.cc`, and writes `xiangqi_rules` / `xiangqi_engine` shared libraries. Use `--px0 DIR --abseil DIR` for existing checkouts and `--native-arch` for `-march=native`.

### Python API

```python
from ming_xiangqi import Engine, Position

engine = Engine.load()                  # bundled weights; CUDA (BF16) if available, else CPU (FP32)
position = Position.start()             # or Position.from_fen("...")
search = engine.new_search(position)    # keep one search per game to reuse the tree

move = engine.best_move(position, search=search)   # standard profile: 128 simulations
print(move, position.rules()[0][:5])               # e.g. 'b2e2'; moves are 'a0'-'i9' pairs, red at rank 0

position = position.play(move)
search.advance(move, position)
```

- `Position`: `start()`, `from_fen()`, `play(move)`, `rules()` -> `(legal moves, outcome or None)`, `fen`, `black`, `repeats`, `clock`.
- `load_model()` / `XiangqiNet`: the network; `forward(Batch)` returns `(policy logits [B, 2062], WDL logits [B, 3])`. `encode_position()` and `action_index()` build its inputs and map moves to policy indices.
- `Evaluator`, `Search`, `run_search`, `choose_move`: lower-level search control (simulation or time budgets, batch size, cancellation).

### ONNX export

```bash
pip install -e ".[onnx]"
python tools/export_onnx.py ming_xiangqi/weights/ming-xiangqi-v1.onnx       # export + verify
python tools/export_onnx.py --check ming_xiangqi/weights/ming-xiangqi-v1.onnx
```

Input `states` is float32 `[batch, 1353]` (90 x 15 one-hot pieces followed by the 3 rule features); outputs are `policy` (`[batch, 2062]` logits) and `wdl` (`[batch, 3]` probabilities). The bundled ONNX file was exported with this graph from the same weights and matches PyTorch within 5e-5 on the policy logits.

### Reproducing the benchmark

Download the Fairy-Stockfish Xiangqi release from [its release page](https://github.com/fairy-stockfish/Fairy-Stockfish-NNUE/releases/tag/xiangqi-c07e94a5c7cb), then:

```bash
python benchmarks/evaluate_strength.py --engine path/to/fairy-stockfish_x86-64-avx2.exe \
    --output runs/strength --profiles classical-3 classical-6 nnue-3 nnue-5 nnue-6 --tactics
python benchmarks/summarize_strength.py runs/strength/games.jsonl
python benchmarks/summarize_strength.py benchmarks/results/*/games.jsonl   # the published games
```

The checking-win prover has a microsecond time limit, so a few moves may differ across hardware.

## Repository layout

```
Ming-Xiangqi/
├── cpp/rules_bridge.cc        rules, adjudication and checking-win prover (C API over Px0)
├── cpp/batched_engine.cc      multi-game batched PUCT/Gumbel engine
├── build_native.py            downloads Px0/Abseil and builds both libraries
├── ming_xiangqi/
│   ├── network.py             XiangqiNet, action table, loading/saving
│   ├── rules.py               Position (ctypes over the rules library), input encoding
│   ├── search.py              PUCT search and batched evaluator
│   ├── engine.py              Engine, choose_move, standard settings
│   ├── batched.py             Python driver for the batched engine
│   └── weights/               ming-xiangqi-v1.safetensors, ming-xiangqi-v1.onnx
├── training/                  Px0Data streaming, game-record replay, trainers, RL loop
├── benchmarks/                strength evaluation, arena, report, openings, raw results
├── tools/export_onnx.py
├── tests/
└── docs/                      design notes and training records (Chinese)
```

## License

GPL-3.0-or-later ([LICENSE](LICENSE)). The native code is built against, and statically links, the Px0 board and position-history sources, which are GPL-3.0; the project is therefore distributed under the same license. The weights were trained on Px0Data, whose license is not stated by its publisher, and on CCPD (CC BY 4.0) and CGLemon game collections.

## Acknowledgements

- [Px0](https://github.com/official-pikafish/px0) and [Px0Data](https://www.kaggle.com/datasets/pikacat/px0data) (Pikafish project): rules code, move indexing and self-play training data.
- [CCPD](https://github.com/Yvonne761/Chinese-Chess-Practical-Dataset) (Yu-Han Tseng) and [CGLemon/chinese-chess-PGN](https://github.com/CGLemon/chinese-chess-PGN): human game records.
- [Fairy-Stockfish](https://github.com/fairy-stockfish/Fairy-Stockfish) as the benchmark opponent; [XiangqiBench](https://github.com/floatai/xiangqibench) for tactical positions.
