"""Independently replay game logs and compute opening-paired ratings (local Bradley-Terry Elo).

    python -m benchmarks.analyze_strength benchmarks/results/gomoku-strength-20261129-games.json
    python -m benchmarks.analyze_strength path/to/match-dir [--combine combined.json]

The input is either the combined games file shipped in benchmarks/results/ or a directory of
*-<ms>ms-<sims>sim.json files written by benchmarks/gomocup_match.py.
"""
import argparse
from collections import Counter
import json
from pathlib import Path

import numpy as np

DIRECTIONS = ((0, 1), (1, 0), (1, 1), (1, -1))


def win_at(board, r, c, color):
    for dr, dc in DIRECTIONS:
        length = 1
        for sign in (-1, 1):
            rr, cc = r + dr * sign, c + dc * sign
            while 0 <= rr < 15 and 0 <= cc < 15 and board.get((rr, cc)) == color:
                length += 1
                rr, cc = rr + dr * sign, cc + dc * sign
        if length >= 5:
            return True
    return False


def verify(game):
    moves = game["moves"]
    assert game["plies"] == len(moves) and game["opening_plies"] < len(moves) <= 225
    board = {}
    winner = None
    for i, action in enumerate(moves):
        p = divmod(action, 15)
        assert 0 <= action < 225 and p not in board and winner is None
        board[p] = i % 2
        if win_at(board, *p, i % 2):
            winner = "white" if i % 2 else "black"
    assert winner or len(board) == 225
    assert game["result"] == (0 if winner is None else 1 if game["first_color"] == winner else -1)
    return winner


def elo(p):
    return 400 * np.log10(p / (1 - p))


def fit(matrix, scores, n_games, pseudocount):
    """Static Bradley–Terry score model, with 0.5/0.5 added per fixture by default."""
    ratings = np.zeros((len(scores), matrix.shape[1]))
    for _ in range(28):
        diff = ratings @ matrix.T
        p = 1 / (1 + np.exp(-np.clip(diff, -30, 30)))
        n = n_games + 2 * pseudocount
        grad = (scores + pseudocount - n * p) @ matrix
        hessian = np.einsum("ki,bk,kj->bij", matrix, n * p * (1 - p), matrix)
        corrections = np.linalg.solve(hessian, grad[..., None])[..., 0]
        ratings += np.clip(corrections, -2, 2)
        if np.max(np.abs(corrections)) < 1e-8:
            break
    return ratings * (400 / np.log(10))


def load_logs(source):
    if source.is_dir():
        return [json.loads(path.read_text(encoding="utf-8")) for path in sorted(source.glob("*-vs-*ms-*sim.json"))]
    return json.loads(source.read_text(encoding="utf-8"))["matches"]


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path)
    parser.add_argument("--combine", type=Path, help="write openings and all matches to one JSON file")
    args = parser.parse_args()
    logs = load_logs(args.source)
    assert logs
    cells, books = [], {}
    headings = ["model", "yixin", "wine", "hewer", "rapfi", "carbon"]
    used = {name for log in logs for name in log["players"]}
    anchor = "yixin" if "yixin" in used else "rapfi"
    anchor_elo = 1500
    order = [name for name in headings if name in used and name != anchor]
    matrix = []
    sample_ix = np.random.default_rng(20261129).integers(0, 12, (10000, 12))
    for log in logs:
        left, right = log["players"]
        rows = sorted(log["games"], key=lambda g: (g["opening"], g["first_color"]))
        assert [(g["opening"], g["first_color"]) for g in rows] == [
            (i, c) for i in range(1, 13) for c in ("black", "white")]
        colors = Counter(verify(row) for row in rows)
        for row in rows:
            moves = row["moves"][:row["opening_plies"]]
            assert books.setdefault(row["opening"], moves) == moves
        paired = (np.array([row["result"] for row in rows]).reshape(12, 2) + 1) / 2
        cells.append(paired.sum(axis=1))
        matrix.append([int(name == left) - int(name == right) for name in order])
        wdl = lambda games: [sum(row["result"] == r for row in games) for r in (1, 0, -1)]
        by_color = {c: wdl([row for row in rows if row["first_color"] == c]) for c in ("black", "white")}
        points = paired.mean()
        pair_ci = np.quantile(paired.sum(axis=1)[sample_ix].mean(axis=1) / 2, [0.025, 0.975])
        sweep = Counter(paired.sum(axis=1))
        print(log["players"], wdl(rows), by_color, "board winners", dict(colors), "pair score counts", dict(sorted(sweep.items())),
              "score", round(points, 4), "bootstrap", pair_ci, "plies", np.median([r["plies"] for r in rows]),
              "seconds", log["elapsed_s"], "rows", log["network_rows"])
        if 0 < points < 1:
            print("head-to-head Elo", round(float(elo(points)), 1))
    matrix = np.array(matrix)
    totals = np.array(cells)
    if np.linalg.matrix_rank(matrix) == matrix.shape[1]:
        print("Local anchor", anchor, "=", anchor_elo)
        for prior in (0.25, 0.5, 1.0):
            center = fit(matrix, totals.sum(axis=1)[None], 24, prior)[0] + anchor_elo
            estimates = fit(matrix, totals[:, sample_ix].sum(axis=2).T, 24, prior) + anchor_elo
            print("Pseudocount per side per fixture", prior,
                  {name: [round(center[i], 1), *[round(x, 1) for x in np.quantile(estimates[:, i], [0.025, 0.975])]]
                   for i, name in enumerate(order)})
    if args.combine:
        output = args.combine
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(json.dumps({"openings": books, "matches": logs}, separators=(",", ":")) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
