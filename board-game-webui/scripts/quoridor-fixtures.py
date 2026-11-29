"""Generate Quoridor rule, encoding and search fixtures from the native engine."""

import argparse
from base64 import b64encode
from collections import deque
from functools import lru_cache
import json
from pathlib import Path
import random
import sys

import numpy as np
import torch


def load_project(project):
    """Import the native engine, notation, arena book and network from a Ming-Quoridor checkout."""
    root = project.resolve()
    if str(root) not in sys.path:
        sys.path.insert(0, str(root))
    from ming_quoridor import Board, Player, QuoridorNet, SearchForest, action_index
    from training.arena import read_book
    return Board, Player, SearchForest, action_index, read_book(root / "training" / "presets.json"), QuoridorNet


def default_weights(project):
    return project.resolve() / "ming_quoridor" / "weights" / "ming-quoridor-v1.pt"


def load_model(model_class, weights):
    model = model_class().eval()
    data = torch.load(weights, map_location="cpu", weights_only=True)
    model.load_state_dict(data.get("state_dict", data), strict=True)
    return model


@lru_cache(maxsize=512)
def goal_distances(horizontal, vertical):
    neighbors = [
        {t for t in (s - 9, s + 9, s - 1 if s % 9 else -1, s + 1 if s % 9 != 8 else -1)
         if 0 <= t < 81}
        for s in range(81)
    ]
    for bits, across, along in ((horizontal, 9, 1), (vertical, 1, 9)):
        while bits:
            low_bit = bits & -bits
            row, col = divmod(low_bit.bit_length() - 1, 8)
            for cell in (9 * row + col, 9 * row + col + along):
                neighbors[cell].remove(cell + across)
                neighbors[cell + across].remove(cell)
            bits ^= low_bit
    tables = []
    for first in (72, 0):
        queue = deque(range(first, first + 9))
        distance = [-1] * 81
        for goal in queue:
            distance[goal] = 0
        while queue:
            cell = queue.popleft()
            for peer in neighbors[cell]:
                if distance[peer] < 0:
                    distance[peer] = distance[cell] + 1
                    queue.append(peer)
        tables.append(distance)
    return tables


def random_move(board, rng, player, wall_rate):
    walls = [i for i, allowed in enumerate(board.legal_actions()) if allowed and i >= 81]
    if walls and rng.random() < wall_rate:
        return rng.choice(walls)
    pawns = board.pawn_moves()
    if rng.random() < 0.7:
        distances = goal_distances(board.horizontal_walls, board.vertical_walls)
        table = distances[int(board.to_move == player.SOUTH)]
        shortest = min(table[a] for a in pawns)
        pawns = [a for a in pawns if table[a] == shortest]
    return rng.choice(pawns)


def sample_positions(project):
    Board, Player, _, action_index, book, _ = load_project(project)
    rng = random.Random(790)
    samples = [([action_index(a) for a in p.moves], p.board) for p in book.presets]
    board, moves = Board(), []
    for _ in range(21):
        move = random_move(board, rng, Player, 1.0 if len(moves) < 20 else 0.0)
        moves.append(move)
        board = board.play(move)
        if len(moves) >= 20:
            assert not board.walls_left(Player.NORTH) and not board.walls_left(Player.SOUTH)
            samples.append((moves.copy(), board))
    for side in (Player.NORTH, Player.SOUTH):
        while sum(board.to_move == side for _, board in samples) < 48:
            board, moves = Board(), []
            count = rng.choice([n for n in range(4, 61) if n % 2 == (side == Player.SOUTH)])
            for _ in range(count):
                move = random_move(board, rng, Player, 0.5)
                moves.append(move)
                board = board.play(move)
                if board.winner is not None:
                    break
            if board.winner is None:
                samples.append((moves, board))
    return samples


def inputs(positions):
    observations = [board.observe() for board in positions]
    planes, scalars, distances = (np.concatenate(group) for group in zip(*observations))
    states = np.concatenate((planes.reshape(-1, 648), scalars, distances.reshape(-1, 6561)), axis=1)
    return states, planes, scalars, distances


@torch.inference_mode()
def reference_values(model, planes, scalars, distances):
    out = model(*(torch.from_numpy(x) for x in (planes, scalars, distances)))
    return out.policy_logits.numpy(), out.wdl_logits.softmax(dim=1).numpy()


def rule_state(board, player):
    north, south, horizontal, vertical, down, up, _ = board.snapshot()
    legal = [i for i, valid in enumerate(board.legal_actions()) if valid]
    goal = goal_distances(horizontal, vertical)

    def name(value):
        return None if value is None else ("north" if value == player.NORTH else "south")

    return dict(pawns=[north, south], stock=[down, up], h=str(horizontal), v=str(vertical),
                turn=name(board.to_move), winner=name(board.winner), pawnMoves=board.pawn_moves(), legal=legal,
                canonical=[board.canonical_action(a) for a in legal], goalDistance=[goal[0][north], goal[1][south]])


def make_rules(Board, Player, book, action_index):
    rng = random.Random(20261129)
    games = []
    checks = {}
    records = [list(p.moves) for p in book.presets]
    for record in records + [()] * 60:
        board = Board()
        moves = []
        plies = [rule_state(board, Player)]
        opening = [action_index(token) for token in record]
        while board.winner is None and len(moves) < 200:
            move = opening[len(moves)] if len(moves) < len(opening) else random_move(board, rng, Player, 0.4)
            moves.append(move)
            board = board.play(move)
            plies.append(rule_state(board, Player))
        games.append({"moves": moves, "plies": plies})
        for index, ply in enumerate(plies):
            if ply["winner"] or len(checks) == 2:
                continue
            h, v = int(ply["h"]), int(ply["v"])
            side = int(ply["turn"] == "south")
            if not ply["stock"][side]:
                continue
            legal = set(ply["legal"])
            for a in range(81, 209):
                if a in legal:
                    continue
                across = a < 145
                anchor = a - (81 if across else 145)
                r, c = divmod(anchor, 8)
                bit = 1 << anchor
                if (h | v) & bit:
                    continue
                adjacent = [anchor + step for step in ((-1, 1) if across else (-8, 8))]
                adjacent = [j for j in adjacent if 0 <= j < 64 and (j // 8 == r if across else j % 8 == c)]
                if any((h if across else v) & (1 << j) for j in adjacent):
                    continue
                north, south = goal_distances(h | bit if across else h, v if across else v | bit)
                reason = "blocks-north" if north[ply["pawns"][0]] < 0 else "blocks-south"
                if reason == "blocks-south":
                    assert south[ply["pawns"][1]] < 0
                checks.setdefault(reason, {"moves": moves[:index], "action": a, "status": reason})
    manual = [
        ("straight-jump", 40, 49, 0, 0),
        ("wall-diagonal", 40, 49, 1 << 44, 0),
        ("one-diagonal", 40, 49, 1 << 44, 1 << 35),
        ("edge-diagonal", 37, 36, 0, 0),
    ]
    cases = [{"name": name, **rule_state(Board.from_position(n, s, h, v, 10, 10 - (h | v).bit_count(),
                                                            Player.NORTH), Player)}
             for name, n, s, h, v in manual]
    cases.extend({"name": a, **rule_state(Board().play(action_index(a)), Player)}
                 for a in ("a1h", "h8h", "a1v", "h8v"))
    assert set(checks) == {"blocks-north", "blocks-south"}
    # Each native action fits in one byte. Preserve traversal order without
    # repeating megabytes of comma-separated integers in the archived fixtures.
    for state in [*cases, *(ply for game in games for ply in game["plies"])]:
        for key in ("legal", "canonical"):
            state[key] = b64encode(bytes(state[key])).decode("ascii")
    return {"actionEncoding": "base64-u8", "games": games, "presets": records,
            "manual": cases, "wallChecks": list(checks.values())}


def fake_evaluate(planes, _scalars, _distances):
    rows = np.arange(len(planes))
    flat = planes.reshape(-1, 8, 81)
    own, opp = flat[:, 0].argmax(axis=1), flat[:, 1].argmax(axis=1)
    own_dist = np.rint(flat[rows, 6, own] * 80)
    opp_dist = np.rint(flat[rows, 7, opp] * 80)
    logits = ((np.arange(209) * 37 + own[:, None] * 11 + opp[:, None] * 5) % 23) / 6
    values = np.tanh((opp_dist.astype(np.float64) - own_dist) / 5)
    return logits.astype(np.float32), values.astype(np.float32)


def make_search(samples, Player, SearchForest):
    selections = []
    for lo, hi in ((0, 12), (12, 30), (30, 61)):
        choices = [(moves, board) for moves, board in samples if lo <= len(moves) < hi]
        if lo == 30:
            choices = [(moves, board) for moves, board in samples
                       if not (board.walls_left(Player.NORTH) and board.walls_left(Player.SOUTH))] + choices
        seen = set()
        unique = [(moves, board) for moves, board in choices
                  if not (tuple(moves) in seen or seen.add(tuple(moves)))]
        assert len(unique) >= 10
        selections.extend(unique[:10])
    positions = []
    for moves, board in selections:
        results = []
        for simulations in (1, 8, 16, 64, 200):
            root = SearchForest([board], seed=0).search(fake_evaluate, simulations).roots[0]
            visits = [[action, count] for action, count in enumerate(root.visits) if count]
            results.append(dict(simulations=simulations, action=root.action, visits=visits,
                                value=root.value, solved=root.solved))
        positions.append({"moves": moves, "results": results})
    return {"positions": positions}


def write(path, data):
    path.write_text(json.dumps(data, separators=(",", ":"), allow_nan=False) + "\n", encoding="utf-8")
    print(f"{path}: {path.stat().st_size:,} bytes")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path)
    parser.add_argument("weights", type=Path, nargs="?", help="Default: the project's ming-quoridor-v1.pt")
    parser.add_argument("--output", type=Path, default=Path("scripts/fixtures"))
    args = parser.parse_args()
    torch.set_num_threads(4)
    Board, Player, SearchForest, action_index, book, Model = load_project(args.project)
    model = load_model(Model, args.weights or default_weights(args.project))
    samples = sample_positions(args.project)
    selected = [item for side in (Player.NORTH, Player.SOUTH)
                for item in [sample for sample in samples if sample[1].to_move == side][::4][:12]]
    states, *tensors = inputs([board for _, board in selected])
    logits, wdl = reference_values(model, *tensors)
    alphabet = "0123456789abcdefghijklmnop"
    model_positions = [
        dict(moves=moves, states=states[i, :650].tolist(),
             distances="".join(alphabet[int(d)] for d in states[i, 650:]),
             policy=[[a, float(logits[i, a])] for a in sorted(board.canonical_action(a)
                     for a, legal in enumerate(board.legal_actions()) if legal)], wdl=wdl[i].tolist())
        for i, (moves, board) in enumerate(selected)
    ]
    args.output.mkdir(parents=True, exist_ok=True)
    write(args.output / "quoridor-rules.json", make_rules(Board, Player, book, action_index))
    write(args.output / "quoridor-model.json", {"positions": model_positions})
    write(args.output / "quoridor-search.json", make_search(samples, Player, SearchForest))


if __name__ == "__main__":
    main()
