"""Color-paired Gomoku matches, opening validation, and promotion decisions."""

import hashlib
import json
import time
from collections import Counter, deque
from dataclasses import dataclass

import torch

from ming_gomoku.network import BOARD_SIZE, NUM_ACTIONS, GomokuNet

from ming_gomoku._native import Board, Color, SearchConfig, SearchForest

CENTER = NUM_ACTIONS // 2


@dataclass(frozen=True)
class Opening:
    id: str
    moves: tuple[int, ...]

    def board(self):
        if not 5 <= len(self.moves) <= 9 or self.moves[0] != CENTER:
            raise ValueError(f"{self.id}: expected 5–9 plies starting at H8")
        board = Board()
        for action in self.moves:
            if type(action) is not int or not board.play(action):
                raise ValueError(f"{self.id}: illegal opening move {action}")
        if board.is_terminal():
            raise ValueError(f"{self.id}: terminal opening")
        return board


def opening_key(moves):
    positions = [divmod(action, BOARD_SIZE) for action in moves]
    last = BOARD_SIZE - 1
    keys = []
    for transpose in (False, True):
        for flip_row in (False, True):
            for flip_col in (False, True):
                transformed = []
                for r, c in positions:
                    if transpose:
                        r, c = c, r
                    r = last - r if flip_row else r
                    c = last - c if flip_col else c
                    transformed.append(r * BOARD_SIZE + c)
                keys.append((tuple(sorted(transformed[::2])), tuple(sorted(transformed[1::2]))))
    return min(keys)


def read_book(path):
    data = path.read_bytes()
    openings = [Opening(row["id"], tuple(row["moves"])) for row in json.loads(data)["openings"]]
    for opening in openings:
        opening.board()
    if len({o.id for o in openings}) != len(openings) or len({opening_key(o.moves) for o in openings}) != len(openings):
        raise ValueError("Opening book has duplicate ids or equivalent positions")
    return openings, hashlib.sha256(data).hexdigest()


def write_json(path, data):
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(data, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    temporary.replace(path)


def load_player(weights, device):
    model = GomokuNet()
    model.load_state_dict(torch.load(weights, weights_only=True, map_location="cpu"))
    return model.to(device=device, memory_format=torch.channels_last).eval()


@dataclass
class MatchGame:
    opening: Opening
    candidate: Color
    moves: list[int]

    def record(self, black_result):
        return {
            "opening_id": self.opening.id,
            "opening_plies": len(self.opening.moves),
            "candidate_color": "black" if self.candidate == Color.BLACK else "white",
            "black_result": black_result,
            "moves": self.moves,
        }


def play_pairs(openings, players, budgets, *, parallel=24, workers=4, seed=2026, ply_cap=None, progress=None):
    jobs = deque(MatchGame(o, color, list(o.moves)) for o in openings for color in (Color.BLACK, Color.WHITE))
    total = len(jobs)
    active = {slot: jobs.popleft() for slot in range(min(parallel, total))}
    if not active:
        raise ValueError("A match requires at least one opening and one game slot")
    count = len(active)
    config = SearchConfig()
    config.solve_tree = config.skip_forced = True
    boards = [game.opening.board() for game in active.values()]
    forests = [SearchForest.from_boards(boards, workers=workers, seed=seed, config=config) for _ in players]
    results = []
    search_stats = [Counter(), Counter()]
    rounds = 0
    start = time.perf_counter()
    while active:
        actions = [None] * count
        turns = [[], []]
        for slot, game in active.items():
            actor = 0 if boards[slot].to_play == game.candidate else 1
            turns[actor].append(slot)
        for actor, slots in enumerate(turns):
            if not slots:
                continue
            allotted = [0] * count
            for slot in slots:
                allotted[slot] = budgets[actor]
            before = time.perf_counter()
            report = forests[actor].search(players[actor], simulations=allotted, self_play=False)
            search_stats[actor]["seconds"] += time.perf_counter() - before
            for key in ("network_rows", "batches"):
                search_stats[actor][key] += report[key]
            for slot in slots:
                action = int(report["actions"][slot])
                if not boards[slot].is_legal(action):
                    raise RuntimeError(f"Illegal arena action for opening {active[slot].opening.id}")
                actions[slot] = action
                active[slot].moves.append(action)
        for forest in forests:
            forest.advance(actions)

        replaced = []
        for slot in tuple(active):
            board = boards[slot] = forests[0].root(slot)
            outcome = board.outcome_for(Color.BLACK)
            if outcome is None and (ply_cap is None or board.ply < ply_cap):
                continue
            results.append(active.pop(slot).record(outcome))
            if jobs:
                active[slot] = jobs.popleft()
                boards[slot] = active[slot].opening.board()
                replaced.append(slot)
        if replaced:
            for forest in forests:
                forest.replace(replaced, [boards[i] for i in replaced], seed=seed + len(results))
        rounds += 1
        if progress and (rounds % 25 == 0 or not active):
            progress("arena_progress", completed=len(results), games=total, active=len(active),
                     elapsed_seconds=round(time.perf_counter() - start, 2))

    return {"games": results, "seconds": time.perf_counter() - start, "search": search_stats}


def candidate_outcome(row):
    return row["black_result"] * (1 if row["candidate_color"] == "black" else -1)


def outcome_stats(outcomes):
    counts = Counter(outcomes)
    total = sum(counts.values())
    wins, draws, losses = (counts[value] for value in (1, 0, -1))
    return {"games": total, "wins": wins, "draws": draws, "losses": losses,
            "win_rate": wins / total if total else None,
            "score": (wins + 0.5 * draws) / total if total else None}


def score_rows(rows):
    finished = [row for row in rows if row["black_result"] is not None]
    return {
        "candidate": outcome_stats(candidate_outcome(row) for row in finished),
        "candidate_by_color": {
            color: outcome_stats(candidate_outcome(row) for row in finished if row["candidate_color"] == color)
            for color in ("black", "white")
        },
        "by_color": {
            name: outcome_stats(sign * row["black_result"] for row in finished)
            for name, sign in (("black", 1), ("white", -1))
        },
        "censored": len(rows) - len(finished),
    }


def paired_outcomes(rows):
    pairs = {}
    for row in rows:
        pair = pairs.setdefault(row["opening_id"], {})
        color = row["candidate_color"]
        if color not in ("black", "white") or color in pair or row["black_result"] not in (-1, 0, 1):
            raise ValueError("Promotion requires distinct, completed black and white games for each opening")
        pair[color] = row["black_result"]
    if any(len(pair) != 2 for pair in pairs.values()):
        raise ValueError("Promotion requires both games of each opening")
    return list(pairs.values())


def paired_delta(rows):
    # Candidate's score above one point per pair, in half-point units.
    return [pair["black"] - pair["white"] for pair in paired_outcomes(rows)]


def paired_pvalue(deltas):
    observed = sum(deltas)
    distribution = Counter({0: 1})
    nonzero = [abs(delta) for delta in deltas if delta]
    for magnitude in nonzero:
        next_counts = Counter()
        for value, count in distribution.items():
            next_counts[value + magnitude] += count
            next_counts[value - magnitude] += count
        distribution = next_counts
    return sum(count for value, count in distribution.items() if value >= observed) / 2 ** len(nonzero)


def gate_decision(rows, final_pairs):
    deltas = paired_delta(rows)
    count = len(deltas)
    if not 0 < count <= final_pairs:
        raise ValueError("Pair count is outside the promotion gate")
    score = 0.5 + sum(deltas) / (4 * count)
    pvalue = paired_pvalue(deltas)
    if score <= 0.5:
        reason = "screen_not_ahead"
    elif count < final_pairs:
        reason = "needs_more_pairs"
    elif score < 0.55:
        reason = "below_score_threshold"
    elif pvalue >= 0.05:
        reason = "insufficient_evidence"
    else:
        reason = "promote"
    return {"pairs": count, "score": score, "pvalue": pvalue, "reason": reason,
            "promote": reason == "promote"}


def choose_champion(incumbent, candidate, decision):
    return candidate if decision["promote"] else incumbent


def run_gate(openings, players, *, simulations, screen_pairs, final_pairs, **match_options):
    if not 0 < screen_pairs <= final_pairs <= len(openings):
        raise ValueError("Need 1 <= screen pairs <= final pairs <= available distinct openings")
    budgets = (simulations, simulations)
    stages = [play_pairs(openings[:screen_pairs], players, budgets, **match_options)]
    rows = list(stages[0]["games"])
    decision = gate_decision(rows, final_pairs)
    if decision["reason"] == "needs_more_pairs":
        stages.append(play_pairs(openings[screen_pairs:final_pairs], players, budgets, **match_options))
        rows.extend(stages[1]["games"])
        decision = gate_decision(rows, final_pairs)
    pairs = paired_outcomes(rows)
    return {**score_rows(rows), "games": rows, "gate": decision, "simulations": simulations,
            "seconds": sum(stage["seconds"] for stage in stages),
            "stage_seconds": [stage["seconds"] for stage in stages],
            "stage_game_counts": [len(stage["games"]) for stage in stages],
            "black_sweep_pairs": sum(pair["black"] == pair["white"] == 1 for pair in pairs),
            "white_sweep_pairs": sum(pair["black"] == pair["white"] == -1 for pair in pairs)}
