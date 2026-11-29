r"""Paired-opening matches between two (network, search) players on the native batched engine.

Example (RL candidate vs the released weights, PUCT 128 simulations each):
    python benchmarks/arena.py --output runs/arena --a-weights runs/rl/gen_0010.safetensors \
        --a '{"algorithm":0,"sims":128}' --b '{"algorithm":0,"sims":128}'
"""

import argparse
import hashlib
import json
import math
from pathlib import Path
import random
import re
import sys
from time import perf_counter

import numpy as np
import torch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from ming_xiangqi import batched as xe  # noqa: E402
from ming_xiangqi.network import DEFAULT_WEIGHTS  # noqa: E402

OPENINGS = ROOT / "benchmarks" / "data" / "openings.json"
WXF = Path("data") / "cglemon-wxf-41743.pgns"  # only needed for more than 16 openings


ICCS = re.compile(r"\b([A-I][0-9])-([A-I][0-9])\b")

# Literal game header used by the CGLemon PGN files.
PGN_GAME_TAG = '[Game "Chinese Chess"]'

def opening_book(path, wanted, seed):
    """Random 20-28 ply ICCS prefixes from a CGLemon PGN file, unique up to mirroring."""
    from ming_xiangqi.rules import START_FEN, Position

    blocks = path.read_text(encoding="utf-8-sig").split(PGN_GAME_TAG)
    candidates = list(enumerate(blocks[1:], start=1))
    random.Random(seed).shuffle(candidates)
    openings, seen = [], set()
    for game_number, block in candidates:
        if f'[FEN "{START_FEN}"]' not in block or '[Format "ICCS"]' not in block:
            continue
        movetext = block.split('[Format "ICCS"]', 1)[1]
        length = 20 + (len(openings) % 5) * 2
        moves = [(a + b).lower() for a, b in ICCS.findall(movetext)[:length]]
        if len(moves) != length:
            continue
        start = Position.start()
        for move in moves:
            legal, outcome = start.rules()
            if outcome is not None or move not in legal:
                break
            start = start.play(move)
        else:
            grid = start.fen.split()[0]
            mirrored = "/".join(rank[::-1] for rank in grid.split("/"))
            key = min(grid, mirrored)
            if key in seen or start.rules()[1] is not None:
                continue
            seen.add(key)
            openings.append((game_number, start, moves))
            if len(openings) == wanted:
                return openings
    raise ValueError(f"Needed {wanted} valid openings, found {len(openings)}")


def load_openings(count, extra_source=WXF, extra_seed=20261201):
    """The 16 benchmark openings, topped up from the CGLemon WXF file when more are requested."""
    book = json.loads(OPENINGS.read_text(encoding="utf-8"))["opening_book"]
    lines = [" ".join(item["plies"]) for item in book]
    if count > len(lines):
        seen = {item["fen"].split()[0] for item in book}
        for _, position, moves in opening_book(extra_source, count * 2, extra_seed):
            if position.fen.split()[0] in seen:
                continue
            seen.add(position.fen.split()[0])
            lines.append(" ".join(moves))
            if len(lines) == count:
                break
    return lines[:count]


def elo(score):
    score = min(max(score, 1e-9), 1 - 1e-9)
    return 400 * math.log10(score / (1 - score))


def summarize(records, openings, *, seed=20261129, resamples=20000):
    """Scores from player A's perspective; ply caps count as half points."""
    pairs = {}
    counts = {"wins": 0, "draws": 0, "losses": 0, "cutoffs": 0}
    causes = {}
    for r in records:
        value = r["red_value"]
        causes[r["cause"]] = causes.get(r["cause"], 0) + 1
        if value is None:
            score = 0.5
            counts["cutoffs"] += 1
        else:
            a_value = value if r["red_player"] == 0 else -value
            score = (a_value + 1) / 2
            counts[{1: "wins", 0: "draws", -1: "losses"}[a_value]] += 1
        pairs.setdefault(r["opening"], []).append(score)
    pair_scores = np.array([np.mean(v) for v in pairs.values()])
    mean = float(pair_scores.mean())
    rng = np.random.default_rng(seed)
    boot = pair_scores[rng.integers(0, len(pair_scores), (resamples, len(pair_scores)))].mean(axis=1)
    low, high = np.percentile(boot, [2.5, 97.5])
    finished = counts["wins"] + counts["draws"] + counts["losses"]
    return {"games": len(records), **counts, "causes": causes, "score": mean, "elo": elo(mean),
            "elo_95": [elo(low), elo(high)],
            "finished_score": (counts["wins"] + 0.5 * counts["draws"]) / finished if finished else None,
            "mean_plies": float(np.mean([r["plies"] for r in records]))}


def play_match(networks, players, openings, *, max_plies, concurrent, leaves, threads, seed, on_tick=None):
    schedule = [(i, red) for i in range(len(openings)) for red in (0, 1)]
    config = xe.pool_config(players, mode=1, concurrent=min(concurrent, len(schedule)), leaves_per_game=leaves,
                            max_plies=max_plies, threads=threads, seed=seed)
    pool = xe.Pool(config, openings, schedule)
    nets = sorted({p["net"] for p in players})
    stats = xe.drive([pool], networks, nets=nets, on_tick=on_tick)
    records = pool.drain_records()
    if len(records) != len(schedule):
        raise RuntimeError("Arena did not finish every scheduled game")
    return records, stats, pool.stats()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--a-weights", type=Path, default=DEFAULT_WEIGHTS)
    parser.add_argument("--b-weights", type=Path, default=DEFAULT_WEIGHTS)
    parser.add_argument("--a", default="{}", help="JSON player overrides for A (see ming_xiangqi.batched.PLAYER_DEFAULTS)")
    parser.add_argument("--b", default="{}", help="JSON player overrides for B")
    parser.add_argument("--openings", type=int, default=16, help="More than 16 also reads data/cglemon-wxf-41743.pgns")
    parser.add_argument("--max-plies", type=int, default=240)
    parser.add_argument("--concurrent", type=int, default=256)
    parser.add_argument("--leaves", type=int, default=4)
    parser.add_argument("--threads", type=int, default=16)
    parser.add_argument("--fp32-weights", action="store_true", help="Use autocast with FP32 weights")
    parser.add_argument("--seed", type=int, default=20261129)
    args = parser.parse_args()

    a = xe.player_config(**json.loads(args.a), net=0)
    same = args.a_weights.resolve() == args.b_weights.resolve()
    b = xe.player_config(**json.loads(args.b), net=0 if same else 1)
    openings = load_openings(args.openings)
    dtype = None if args.fp32_weights else torch.bfloat16
    rows = min(args.concurrent, 2 * len(openings)) * args.leaves
    networks = {0: xe.Network(args.a_weights, rows, weights_dtype=dtype)}
    if not same:
        networks[1] = xe.Network(args.b_weights, rows, weights_dtype=dtype)
    args.output.mkdir(parents=True, exist_ok=False)
    config = {key: str(value) if isinstance(value, Path) else value for key, value in vars(args).items()}
    config.update({"player_a": a, "player_b": b, "openings_list": openings,
                   "a_sha256": hashlib.sha256(args.a_weights.read_bytes()).hexdigest(),
                   "b_sha256": hashlib.sha256(args.b_weights.read_bytes()).hexdigest(),
                   "engine_sha256": hashlib.sha256(xe.LIBRARY.read_bytes()).hexdigest(),
                   "gpu": torch.cuda.get_device_name(), "torch": torch.__version__})
    (args.output / "config.json").write_text(json.dumps(config, indent=2), encoding="utf-8")
    began = perf_counter()
    records, drive_stats, pool_stats = play_match(
        networks, [a, b], openings, max_plies=args.max_plies, concurrent=args.concurrent, leaves=args.leaves,
        threads=args.threads, seed=args.seed,
        on_tick=lambda t, s: print(f"{t:6.1f}s batches {s.batches} rows {s.rows}", flush=True))
    with (args.output / "games.jsonl").open("w", encoding="utf-8") as log:
        for record in records:
            log.write(json.dumps(record, separators=(",", ":")) + "\n")
    summary = {"a_vs_b": summarize(records, openings), "seconds": perf_counter() - began, "engine": pool_stats}
    (args.output / "results.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    print(json.dumps(summary["a_vs_b"], indent=2))


if __name__ == "__main__":
    main()
