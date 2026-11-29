# Ming-Reversi

**English** | [简体中文](README.zh-CN.md)

**A 1.7 MB Othello (Reversi) engine: a small policy-value network plus Gumbel AlphaZero search and an exact endgame solver.**

[Architecture](#architecture) · [Training](#training-method) · [Search](#inference-and-search) · [Strength](#strength) · [Usage](#usage)

## Overview

| Item | Specification |
|---|---|
| Model | MingNet H1 (`ming-reversi-h1`) |
| Parameters | 838,998 |
| Weight size | 1.7 MB PyTorch FP16 (`.pt`), 1.95 MB ONNX FP16 (`.onnx`) |
| Type | AlphaZero-style deep learning: policy-value network + Gumbel MCTS. An α-β exact solver takes over at ≤14 empty squares |
| Runs on | CPU / CUDA via PyTorch, or in the browser via ONNX Runtime Web (WASM / WebGPU) |

## Architecture

![MingNet H1: four input planes, nine trunk blocks, and policy, value and ownership heads](docs/model-architecture.en.png)

The trunk has width 80 and the block layout `clcalclca`: 4 convolution blocks (c), 3 line-mixing blocks (l) and 2 attention blocks (a). Convolutions capture local shapes, line mixers carry information along flipping directions, and attention handles long-range relations.

**Input.** Everything is encoded from the side to move's perspective. There are 4 planes of 8×8 (own discs, opponent discs, own legal moves, opponent legal moves). The network also computes 6 scalars internally: empties/60, parity of empties, own and opponent mobility/16, and own and opponent disc counts/64.

**c · convolution block** (128,400 params). A residual block with global-pooling bias:

```
u = ReLU(GroupNorm(Conv3×3(x)))
y = u + Linear([mean(u), max(u)])
x = ReLU(x + GroupNorm(Conv3×3(y)))
```

**l · line-mixing block** (66,768 params). This block is specific to Othello. Discs flip only along straight lines, so the block splits the board into 60 lines across 4 directions (rows, columns, diagonals, anti-diagonals). Channels form 8 groups, and each group learns an 8×8 position-mixing matrix per direction. One layer can therefore pass information along a whole line. A 1×1 convolution fuses the four directions, followed by a global-pooling bias and a channel MLP (2× expansion), all with residual connections. In the ONNX export the line matrices are expanded into dense 64×64 matrix multiplications. This is about 2× faster in WASM than index gathering, at the same file size.

**a · attention block** (52,224 params). Global self-attention over the 64 squares: 4 heads of 20 dimensions, pre-LayerNorm and a 2× MLP. It uses a learned relative-position bias with 36 classes keyed by (|Δrow|, |Δcol|), where (a, b) and (b, a) share a class. The bias is invariant under all 8 board symmetries. Class (k, 0) means "same row or column, distance k" and class (k, k) means "same diagonal, distance k".

```math
\operatorname{Attn}(Q,K,V)=\operatorname{softmax}\!\left(\frac{QK^\top}{\sqrt{20}}+B\right)V
```

The attention bias $B_{ij}$ looks up one of 36 offset classes. Meanings of the indices are shared across all four attention heads, with separately learned weights in each head.

**Heads**

| Output | Structure | Meaning |
|---|---|---|
| Policy | 1×1 conv 80→40 → ReLU → 1×1 conv 40→1 | 64 move logits, illegal moves masked |
| Win/draw/loss | [mean, max, 6 scalars] → Linear 166→80 → ReLU → Linear 80→3 | Outcome for the side to move |
| Disc margin | shared hidden layer → Linear 80→1 → tanh | Final disc difference / 64 |
| Ownership | 1×1 conv 80→1 → tanh | Final owner of each square |

**Parameter breakdown:** stem 3,600 (0.4%) · 4 convolution blocks 513,600 (61.2%) · 3 line-mixing blocks 200,304 (23.9%) · 2 attention blocks 104,448 (12.4%) · heads 17,046 (2.0%). **Total 838,998.**

## Training method

H1 was trained in three stages. The training code and data are not part of this repository, only the resulting weights.

1. **Self-play.** An earlier AlphaZero self-play run with Gumbel MCTS trained for 1,479 rounds. Its best checkpoint, R1455, has 272k parameters.
2. **Distillation (two rounds).** R1455 played games with a much larger search than in play: 128/256 Gumbel simulations per move, with exact solving at ≤14 empties. Larger student networks were trained on the visit distributions and results of those games. A second round used the best student as the teacher. This produced **l80c**, the architecture released here, which scores 62.4% against R1455 at equal search.
3. **Fine-tuning on Egaroucid data.** l80c was fine-tuned for one pass over 38.58M positions from the public [Egaroucid](https://www.egaroucid.nyanyan.dev/) datasets:
   - **25.5M board positions with Egaroucid level-17 evaluations.** These train the value outputs.
   - **13.0M positions from Egaroucid self-play games, taken after 8–20 random opening moves.** The move played trains the policy, the game's final score trains the value, and the final board trains the ownership head.
   - **Validation** used 65,535 positions labelled by Edax at depth 15, with a score for every legal move.
   - **Settings:** batch 1024 (about 37,400 steps), learning rate 6e-4 annealed over the pass, about 58 minutes on one RTX 5070 Ti.

The fine-tune halved the value error on held-out level-17 positions, from 9.96 to 4.49 discs. Move agreement with the engines on held-out games rose from 53.8% to 60.1%. At 64 simulations per side, H1 scores 55.1% against l80c and 69.5% against R1455 (400 games each).

The Egaroucid data may not be redistributed under its terms, so it is not included. Download it from the Egaroucid website.

## Inference and search

The Web UI uses the same H1 weights with batched ONNX Runtime Web evaluation and PUCT. The exact endgame solver uses the selected difficulty’s empty-square threshold and time budget. Engine benchmarks below use the native Gumbel configuration.

Gumbel AlphaZero search ([Danihelka et al., 2022](https://openreview.net/forum?id=bERaNdoegnO)) is implemented in C++:

- **Root.** The search keeps 16 candidate moves. In play no Gumbel noise is added, so the result is deterministic. Sequential halving allocates the simulations, and the final move is chosen from the improved policy using completed Q-values.
- **Non-root nodes** select moves deterministically from the improved policy.
- **Symmetry.** Each position is fed to the network under one of the 8 board symmetries, chosen by its hash. This acts as a free symmetry ensemble.
- **Endgame.** At ≤14 empties the whole move is solved exactly by α-β search with a transposition table. Leaves with ≤10 empties use exact values instead of the network.
- **Batching.** Several search trees advance in parallel threads, and their pending leaves are batched into one network call.

## Strength

**With 400 simulations per move, H1 plays at about the level of Edax 4.7 Level 10.** Against it, H1 scores 48.5% (95% CI 43.5–53.5%), about −10 Elo.

| Edax 4.7 level | W / D / L (200 games) | H1 score | Relative Elo |
|---|---|---|---|
| 5 | 175 / 2 / 23 | **88.0%** | +346 |
| 9 | 110 / 9 / 81 | **57.3%** | +51 |
| 10 | 89 / 16 / 95 | **48.5%** | −10 |
| 12 | 69 / 9 / 122 | **36.8%** | −94 |
| 15 | 54 / 12 / 134 | **30.0%** | −147 |

- **Opponent:** Edax ran single-threaded with no opening book. Each level used 100 random 8-move openings, and each opening was played once with each colour. All games were played to the end.
- **The search matters:** the raw policy network without search scores only 1.75% against Level 10.
- **Full report:** [benchmarks/strength-report.zh-CN.md](benchmarks/strength-report.zh-CN.md) (Chinese) has confidence intervals, policy-only results and per-opening outcomes.

## Usage

Requirements: Python ≥ 3.10, PyTorch, NumPy and a C++20 compiler (GCC ≥ 10, Clang ≥ 12 or MSVC 2022).

```bash
pip install -e .
python -m pytest -q tests                  # 7 tests
python examples/analyze.py f5d6c3d3c4      # analyse a position
```

On Windows with MinGW (e.g. w64devkit) use `python setup.py build_ext --inplace --compiler=mingw32`. Set `MING_REVERSI_NATIVE_ARCH=1` to compile for the local CPU.

### Python API

```python
from ming_reversi import Board, Engine, parse_square

engine = Engine.load()               # bundled weights, CUDA FP16 if available
board = Board()
board.play(parse_square("f5"))

analysis = engine.analyze(board, simulations=400)
print(analysis.best, analysis.value, analysis.exact)
for move in analysis.moves:
    print(move.move, move.visits, move.value)

board.play(engine.best_move(board, simulations=400))
```

| Name | Purpose |
|---|---|
| `Board` | Bitboard with a1 = 0 … h8 = 63 (`row × 8 + col`). Forced passes are automatic. It provides `legal_moves()` (64-bit mask), `play()`, `is_terminal()`, `counts()`, `outcome_for(color)` and `encode()` |
| `MingNet`, `load_model()` | The network. `forward` returns `Output(logits, wdl, score, ownership)` |
| `MCTS` | Searches several positions at once. `search(model, simulations=n)` returns visits, the improved policy and the chosen move per root |
| `solve_endgame(board)` | Exact solve for ≤20 empties. Returns (outcome, mask of all optimal moves) |

### Export to ONNX

```bash
pip install -e ".[onnx]"
python tools/export_onnx.py ming_reversi/weights/ming-reversi-h1.onnx
```

The model takes input `states` (float32 `[B,4,8,8]`) and returns `policy`, `wdl`, `score` and `ownership`. It runs directly in [onnxruntime-web](https://onnxruntime.ai/docs/tutorials/web/). In Chrome with 4-thread WASM it evaluates about 600–800 positions per second.

### Reproduce the Edax benchmark

Download Edax 4.7 and `eval.7z` from the [Edax releases](https://github.com/abulmo/edax-reversi/releases). Put `eval.dat` in a `data/` folder next to the executable, then run:

```bash
python benchmarks/edax_match.py --edax path/to/wEdax-x86-64-v3.exe --depth 10 --pairs 100 \
    --seed 20261129 --simulations 400 --edax-processes 16 --workers 8
```

## Layout

```
Ming-Reversi/
├── cpp/            C++20 core: bitboard, exact endgame solver, Gumbel MCTS, pybind11 bindings
├── ming_reversi/   Python package (network.py, search.py, engine.py) and weights/
├── benchmarks/     Edax match script, raw results, full strength report
├── examples/       Position analysis example
├── tools/          ONNX export
└── tests/
```

## License and acknowledgements

The code and weights are released under the [MIT](LICENSE) license.

- [Edax](https://github.com/abulmo/edax-reversi) (Richard Delorme) is the benchmark opponent and labelled the validation set.
- Part of the training data comes from [Egaroucid](https://www.egaroucid.nyanyan.dev/).
- The search follows Danihelka et al., *Policy improvement by planning with Gumbel*, ICLR 2022. The global-pooling bias comes from KataGo.
