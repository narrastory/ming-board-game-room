"""Paired local-GPU benchmark against the public Qudor AI Gen85 checkpoint.

Qudor AI is not bundled. Check out https://github.com/ktoto1300/Qudor-AI at commit
a647a2a0d3e37b8ccc68b50dc7c5765d470c3702, download its Gen85 checkpoint (SHA-256 below), and put the
checkout on PYTHONPATH so that `quoridor_ai` imports. Then, from the repository root:

    python benchmarks/run_external_gen85.py --book benchmarks/results/presets.json \
        --local ming_quoridor/weights/ming-quoridor-v1.pt --foreign PATH/TO/gen85.pt --output gen85-rerun.json

Requires CUDA with native BF16 (the local player uses a BF16 CUDA Graph).
"""

import argparse
from collections import Counter
from hashlib import sha256
import json
import math
from pathlib import Path
import random
import sys
from time import perf_counter

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ming_quoridor import Player, SearchConfig, SearchForest, action_index  # noqa: E402
from training.arena import load_player, paired_pvalue, read_book, write_json  # noqa: E402
from quoridor_ai.az_arena import _Duel, _search_round  # noqa: E402
from quoridor_ai.core.encoding import version_for_planes  # noqa: E402
from quoridor_ai.core.engine import apply_unchecked, legal_actions  # noqa: E402
from quoridor_ai.model import net_from_checkpoint  # noqa: E402
from quoridor_ai.safe_loader import load_checkpoint  # noqa: E402


GEN85_SHA = "2126e3c2937916972d633efee237f0176cc4e3b8bb23fb86de86189a8712e170"
ROUND980_SHA = "ba40f4ba6f6c8965f0e22ad8e93ea6f44bae12bb71620bf0fdbb9a703fdf4c6f"
GEN85_REV = "a647a2a0d3e37b8ccc68b50dc7c5765d470c3702"
STAGES = ("opening", "middle", "endgame")
MAX_PLIES = 256


def flip(action):
    if action < 81:
        row, column = divmod(action, 9)
        return 9 * (8 - row) + column
    base = 81 if action < 145 else 145
    row, column = divmod(action - base, 8)
    return base + 8 * (7 - row) + column


def flip_walls(bits):
    return sum(((bits >> (8 * row)) & 255) << (8 * (7 - row)) for row in range(8))


def compare_state(board, state):
    assert state.p0 == flip(board.pawn(Player.NORTH)) and state.p1 == flip(board.pawn(Player.SOUTH))
    assert state.player == (0 if board.to_move == Player.NORTH else 1)
    assert (state.walls0, state.walls1) == (board.walls_left(Player.NORTH), board.walls_left(Player.SOUTH))
    assert (state.h, state.v) == (flip_walls(board.horizontal_walls), flip_walls(board.vertical_walls))
    winner = None if board.winner is None else (0 if board.winner == Player.NORTH else 1)
    assert winner == state.winner


def foreign_action(before, after):
    if before.h != after.h:
        return 81 + (before.h ^ after.h).bit_length() - 1
    if before.v != after.v:
        return 145 + (before.v ^ after.v).bit_length() - 1
    return after.p0 if before.player == 0 else after.p1


def score(games):
    counts = Counter(game["winner"] for game in games)
    return {"games": len(games), "wins_980": counts["980"], "wins_gen85": counts["gen85"],
            "truncated": counts[None], "score_980": (counts["980"] + counts[None] / 2) / len(games)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--book", type=Path, required=True)
    parser.add_argument("--local", type=Path, required=True)
    parser.add_argument("--foreign", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--per-stage", type=int, default=8)
    parser.add_argument("--simulations", type=int, default=64)
    args = parser.parse_args()
    assert args.per_stage >= 2 and args.per_stage % 2 == 0
    assert not args.output.exists()
    for file, expected in ((args.local, ROUND980_SHA), (args.foreign, GEN85_SHA)):
        assert sha256(file.read_bytes()).hexdigest() == expected

    book = read_book(args.book)
    selected = []
    for stage in STAGES:
        for side in (Player.NORTH, Player.SOUTH):
            choices = [p for p in book.presets if p.stage == stage and p.board.to_move == side]
            selected.extend(choices[:args.per_stage // 2])
    assert len(selected) == 3 * args.per_stage
    boards, duels, records = [], [], []
    for preset in selected:
        for side in (0, 1):
            # Use the same search RNG in the two colors of this position.
            seed = int(sha256(preset.id.encode()).hexdigest()[:8], 16)
            duel = _Duel(False, seed)
            for notation in preset.moves:
                action = flip(action_index(notation))
                assert action in legal_actions(duel.s)
                duel.s = apply_unchecked(duel.s, action)
            compare_state(preset.board, duel.s)
            assert set(legal_actions(duel.s)) == {flip(a) for a, legal in enumerate(preset.board.legal_actions()) if legal}
            boards.append(preset.board)
            duels.append(duel)
            records.append({"preset": preset.id, "stage": preset.stage, "preset_plies": len(preset.moves),
                            "round980_side": side, "actions": []})

    torch.set_num_threads(2)
    torch.set_num_interop_threads(1)
    device = torch.device("cuda")
    gen85 = net_from_checkpoint(load_checkpoint(args.foreign), device)
    encoding = version_for_planes(gen85.planes)
    native = load_player(args.local, "cuda", backend="cuda-graph", weights="bf16", max_batch=len(duels))
    settings = SearchConfig()
    settings.workers = 8
    forest = SearchForest(boards, config=settings)
    protocol = {"book_sha256": book.digest, "presets": [p.id for p in selected], "simulations_each": args.simulations,
                "absolute_ply_cap": MAX_PLIES, "foreign_commit": GEN85_REV, "foreign_weight_sha256": GEN85_SHA,
                "local_weight_sha256": ROUND980_SHA, "local_cuda_graph_weights": "bf16", "local_workers": 8,
                "gen85_weights": "fp32", "gen85_gumbel_cap": 16, "gen85_temperature": 0,
                "gen85_gumbel_value_mixture": "adapted", "torch": torch.__version__,
                "gpu": torch.cuda.get_device_name()}
    print(json.dumps({"event": "start", "games": len(duels), **protocol}), flush=True)
    active = list(range(len(duels)))
    timer = last_log = perf_counter()
    try:
        while active:
            local = [i for i in active if duels[i].s.player == records[i]["round980_side"]]
            foreign = [i for i in active if duels[i].s.player != records[i]["round980_side"]]
            moves = [None] * len(duels)
            if local:
                budgets = [0] * len(duels)
                for i in local:
                    budgets[i] = args.simulations
                roots = forest.search_with_budgets(native.evaluate_prepared, budgets, self_play=False, buffers=native.prepare).roots
                for i in local:
                    moves[i] = roots[i].action
                    action = flip(moves[i])
                    assert action in legal_actions(duels[i].s), (records[i], moves[i])
                    duels[i].s = apply_unchecked(duels[i].s, action)
            if foreign:
                earlier = [duels[i].s for i in foreign]
                _search_round(gen85, [duels[i] for i in foreign], device, encoding, args.simulations,
                              1.6, 0, MAX_PLIES, True, 16)
                for i, before in zip(foreign, earlier):
                    action = foreign_action(before, duels[i].s)
                    assert action in legal_actions(before), (records[i], action)
                    moves[i] = flip(action)
                    assert forest.root(i).is_legal(moves[i]), (records[i], moves[i])
            forest.advance(moves)
            remaining = []
            for i in active:
                records[i]["actions"].append(moves[i])
                state = duels[i].s
                compare_state(forest.root(i), state)
                if state.winner is not None:
                    records[i]["winner"] = "980" if state.winner == records[i]["round980_side"] else "gen85"
                elif state.ply == MAX_PLIES:
                    records[i]["winner"] = None
                else:
                    remaining.append(i)
            active = remaining
            now = perf_counter()
            if now - last_log >= 8 or not active:
                print(json.dumps({"event": "progress", "finished": len(duels) - len(active),
                                  "games": len(duels), "seconds": round(now - timer, 1)}), flush=True)
                last_log = now
    finally:
        native.close()

    margins = []
    for i in range(0, len(records), 2):
        margins.append(sum(1 if g["winner"] == "980" else -1 if g["winner"] == "gen85" else 0
                           for g in records[i:i + 2]))
    rng = random.Random(20261130)
    samples = sorted(0.5 + sum(rng.choices(margins, k=len(margins))) / (4 * len(margins)) for _ in range(20000))
    summary = {**score(records), "pairs": len(margins), "seconds": perf_counter() - timer,
               "by_stage": {stage: score([g for g in records if g["stage"] == stage]) for stage in STAGES},
               "p_two_sided": min(1, 2 * min(paired_pvalue(margins), paired_pvalue([-m for m in margins]))),
               "score_980_pair_bootstrap_ci95": [samples[499], samples[19499]]}
    value = summary["score_980"]
    summary["elo_delta_980"] = 400 * math.log10(value / (1 - value)) if 0 < value < 1 else None
    write_json(args.output, {"protocol": protocol, "summary": summary, "games": records})
    print(json.dumps({"event": "completed", **summary}), flush=True)


if __name__ == "__main__":
    main()
