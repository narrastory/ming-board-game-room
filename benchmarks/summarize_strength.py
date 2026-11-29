"""Summarize Fairy-Stockfish games: W/D/L/cutoffs, score, relative Elo and a paired bootstrap interval.

Ply-cap cutoffs count as half a point.  Both games of an opening are resampled together
(50,000 resamples, seed 20261129), matching benchmarks/strength-report.zh-CN.md.

    python benchmarks/summarize_strength.py benchmarks/results/*/games.jsonl
"""

import argparse
from collections import defaultdict
import json
import math
from pathlib import Path

import numpy as np


def elo(score):
    if score <= 0:
        return -math.inf
    if score >= 1:
        return math.inf
    return 400 * math.log10(score / (1 - score))


def summarize(rows, *, resamples=50_000, seed=20261129):
    counts = {"wins": 0, "draws": 0, "losses": 0, "cutoffs": 0}
    pairs = defaultdict(list)
    for row in rows:
        value = row["model_value"]
        if value is None:
            counts["cutoffs"] += 1
            score = 0.5
        else:
            counts[{1: "wins", 0: "draws", -1: "losses"}[value]] += 1
            score = (value + 1) / 2
        pairs[row["opening_id"]].append(score)
    pair_scores = np.array([np.mean(scores) for scores in pairs.values()])
    rng = np.random.default_rng(seed)
    boot = pair_scores[rng.integers(0, len(pair_scores), (resamples, len(pair_scores)))].mean(axis=1)
    low, high = np.percentile(boot, [2.5, 97.5])
    score = float(np.mean([s for scores in pairs.values() for s in scores]))
    return {"games": len(rows), **counts, "score": score, "elo": elo(score), "elo_95": [elo(low), elo(high)]}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("games", type=Path, nargs="+")
    args = parser.parse_args()
    by_profile = defaultdict(list)
    for path in args.games:
        for line in path.read_text(encoding="utf-8").splitlines():
            row = json.loads(line)
            by_profile[row["profile"]].append(row)
    print(f"{'profile':<12} {'W / D / L / cut':>16} {'score':>8} {'Elo':>8} {'95% interval':>22}")
    for profile, rows in sorted(by_profile.items()):
        s = summarize(rows)
        wdl = f"{s['wins']} / {s['draws']} / {s['losses']} / {s['cutoffs']}"
        print(f"{profile:<12} {wdl:>16} {100 * s['score']:7.2f}% {s['elo']:+8.1f} "
              f"{s['elo_95'][0]:+9.1f} to {s['elo_95'][1]:+9.1f}")


if __name__ == "__main__":
    main()
