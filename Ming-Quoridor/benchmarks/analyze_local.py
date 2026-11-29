"""Fit local Bradley–Terry Elo and cluster intervals to the completed benchmark."""

import argparse
from collections import Counter
import hashlib
import json
import math
from pathlib import Path

import numpy as np

BOOTSTRAPS = 20_000
BOOTSTRAP_SEED = 20261129
ANCHOR_ROUND = 150
ANCHOR_ELO = 1500
ELO_SCALE = 400 / math.log(10)
CAP_SCORE = 0.5
PAIR_PSEUDO_WINS_PER_SIDE = 0.5


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def score(records):
    wins = sum(game["winner"] == game["candidate_side"] for game in records)
    truncated = sum(game["winner"] is None for game in records)
    games = len(records)
    return {
        "games": games,
        "wins": wins,
        "losses": games - wins - truncated,
        "truncated": truncated,
        "score": (wins + CAP_SCORE * truncated) / games,
        "score_bounds_from_caps": [wins / games, (wins + truncated) / games],
    }


def summarize_presets(rows):
    summary = {}
    for stage in ("opening", "middle", "endgame"):
        group = [row for row in rows if row["stage"] == stage]
        plies = [len(row["moves"]) for row in group]
        walls = [sum(row["wall_stock"]) for row in group]
        gaps = [abs(row["goal_distances"][0] - row["goal_distances"][1]) for row in group]
        summary[stage] = {
            "positions": len(group),
            "side_to_move_counts": dict(Counter(row["side_to_move"] for row in group)),
            "setup_plies_min_max": [min(plies), max(plies)],
            "total_wall_stock_min_max": [min(walls), max(walls)],
            "positions_without_remaining_walls": walls.count(0),
            "mean_absolute_pawn_goal_distance_gap": sum(gaps) / len(gaps),
        }
    return summary


def load_matches(directory, protocol_sha, pairs, presets):
    by_pair = {}
    position_scores = np.empty((len(presets), len(pairs)))
    all_ids = tuple(presets)
    sides = ("north", "south")
    expected = {(id_, side) for id_ in all_ids for side in sides}
    for column, pair in enumerate(pairs):
        path = directory / f"match-{pair[0]}-vs-{pair[1]}.json"
        data = read_json(path)
        if tuple(data["rounds"]) != pair or data["protocol_sha256"] != protocol_sha:
            raise ValueError(f"wrong protocol or pair: {path}")
        records = data["games"]
        index = {(game["preset_id"], game["candidate_side"]): game for game in records}
        if set(index) != expected or len(records) != len(expected):
            raise ValueError(f"incomplete paired data: {path}")
        if any(game["winner"] not in (*sides, None) for game in records):
            raise ValueError(f"invalid game outcome: {path}")
        for row, id_ in enumerate(all_ids):
            games = [index[id_, side] for side in sides]
            position_scores[row, column] = 2 * score(games)["score"]
        by_pair[pair] = {
            "rounds": pair,
            **score(records),
            "by_stage": {stage: score([game for game in records
                                       if presets[game["preset_id"]]["stage"] == stage])
                         for stage in ("opening", "middle", "endgame")},
            "by_candidate_side": {side: score([game for game in records if game["candidate_side"] == side])
                                  for side in sides},
            "pair_score_distribution": dict(sorted(Counter(position_scores[:, column].tolist()).items())),
            "file_sha256": sha256(path),
            "match_seconds": data["seconds"],
            "mean_additional_plies": sum(len(game["moves"]) for game in records) / len(records),
        }
    return by_pair, position_scores


def fit_elo(scores, games, design):
    """Batched Newton maximization of the fractional-binomial log likelihood."""
    target = scores + PAIR_PSEUDO_WINS_PER_SIDE
    total = games + 2 * PAIR_PSEUDO_WINS_PER_SIDE
    coefficients = np.zeros((len(scores), design.shape[1]))
    for _ in range(100):
        probabilities = 1 / (1 + np.exp(-(coefficients @ design.T)))
        gradient = (target - total * probabilities) @ design
        if np.max(np.abs(gradient)) < 1e-10:
            return ANCHOR_ELO + ELO_SCALE * coefficients
        curvature = total * probabilities * (1 - probabilities)
        information = np.einsum("nk,ki,kj->nij", curvature, design, design)
        coefficients += np.linalg.solve(information, gradient[:, :, None])[:, :, 0]
    raise RuntimeError("Bradley–Terry likelihood did not converge")


def paired_randomization_pvalue(scores):
    margins = [round(2 * (points - 1)) for points in scores if points != 1]
    observed = abs(sum(margins))
    totals = Counter({0: 1})
    for margin in margins:
        next_totals = Counter()
        for total, count in totals.items():
            next_totals[total + margin] += count
            next_totals[total - margin] += count
        totals = next_totals
    return sum(count for total, count in totals.items() if abs(total) >= observed) / sum(totals.values())


def ci95(values):
    return np.quantile(values, [0.025, 0.975]).tolist()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="Directory with protocol, presets, and six match files.")
    args = parser.parse_args()
    directory = args.directory.resolve()
    protocol_path = directory / "protocol-local.json"
    protocol = read_json(protocol_path)
    preset_path = directory / "presets.json"
    if sha256(preset_path) != protocol["preset_file_sha256"]:
        raise ValueError("preset file does not match the frozen protocol")
    rows = read_json(preset_path)["presets"]
    presets = {row["id"]: row for row in rows}
    pairs = [tuple(pair) for pair in protocol["matches"]]
    by_pair, position_scores = load_matches(directory, sha256(protocol_path), pairs, presets)
    rated = sorted(set(round_ for pair in pairs for round_ in pair) - {ANCHOR_ROUND})
    design = np.array([[int(a == round_) - int(b == round_) for round_ in rated] for a, b in pairs])
    games = len(presets) * 2
    rng = np.random.default_rng(BOOTSTRAP_SEED)
    samples = rng.integers(len(presets), size=(BOOTSTRAPS, len(presets)))
    resampled_counts = position_scores[samples].sum(axis=1)
    scores = position_scores.sum(axis=0, keepdims=True)
    fitted_rows = fit_elo(np.concatenate((scores, resampled_counts), axis=0), games, design)
    fitted = {round_: fitted_rows[:, index] for index, round_ in enumerate(rated)}
    fitted[ANCHOR_ROUND] = np.full(BOOTSTRAPS + 1, ANCHOR_ELO)
    elo = [{"round": round_, "rating": float(estimates[0]), "ci95": ci95(estimates[1:])}
           for round_, estimates in sorted(fitted.items())]
    for index, (a, b) in enumerate(pairs):
        differences = fitted[a] - fitted[b]
        sampled_pair_counts = resampled_counts[:, index]
        smoothed_pair_elo = ELO_SCALE * np.log(
            (np.concatenate((scores[:, index], sampled_pair_counts)) + PAIR_PSEUDO_WINS_PER_SIDE)
            / (games - np.concatenate((scores[:, index], sampled_pair_counts)) + PAIR_PSEUDO_WINS_PER_SIDE)
        )
        by_pair[a, b].update({
            "score_ci95": ci95(sampled_pair_counts / games),
            "paired_randomization_two_sided_pvalue": paired_randomization_pvalue(position_scores[:, index]),
            "direct_elo_difference_smoothed": float(smoothed_pair_elo[0]),
            "direct_elo_difference_ci95": ci95(smoothed_pair_elo[1:]),
            "fitted_elo_difference": float(differences[0]),
            "fitted_elo_difference_ci95": ci95(differences[1:]),
        })
    output = {
        "schema": 1,
        "presets": summarize_presets(rows),
        "starting_positions": len(presets),
        "games": games * len(pairs),
        "capped_games": sum(pair["truncated"] for pair in by_pair.values()),
        "match_seconds_total": sum(pair["match_seconds"] for pair in by_pair.values()),
        "method": {
            "model": "Bradley–Terry fractional-binomial likelihood on paired games' observed scores.",
            "anchor_round": ANCHOR_ROUND,
            "anchor_elo": ANCHOR_ELO,
            "elo_scale": ELO_SCALE,
            "capped_game_score": CAP_SCORE,
            "pseudowins_per_side_per_matchup": PAIR_PSEUDO_WINS_PER_SIDE,
            "bootstrap_replicates": BOOTSTRAPS,
            "bootstrap_seed": BOOTSTRAP_SEED,
            "bootstrap_interval": "Nominal pointwise percentile 95%; 64 positions sampled with replacement.",
            "bootstrap_cluster": "Each sampled position carries both colors for all six matchups jointly.",
            "pair_test": "Two-sided exact within-position label-swap randomization, unadjusted.",
        },
        "elo": elo,
        "pairs": list(by_pair.values()),
    }
    print(json.dumps(output, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
