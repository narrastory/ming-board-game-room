"""Generate browser fixtures from the Ming-Xiangqi native rules and PyTorch checkpoint."""

import argparse
import gzip
from importlib import import_module
import json
from pathlib import Path
import random

# Paths inside the Ming-Xiangqi repository.
ARCHIVED_GAMES = Path("tests") / "data" / "arena-games.jsonl.gz"
HARNESS_DATA = Path("benchmarks") / "data"


def archived_records(project):
    from ming_xiangqi.rules import START_FEN

    unique = {}
    with gzip.open(Path(project) / ARCHIVED_GAMES, "rt", encoding="utf-8") as source:
        for line in source:
            game = json.loads(line)
            if game["outcome"]["red_value"] is None:
                continue
            moves = tuple(game["opening_moves"]) + tuple(game["moves"])
            if len(moves) >= 32 and moves not in unique:
                unique[moves] = {
                    "id": game["id"], "fen": START_FEN, "moves": moves,
                    "final_fen": game["final_fen"], "outcome": game["outcome"],
                }
    return list(unique.values())


def sample_positions(project, count):
    from ming_xiangqi.rules import Position

    records = archived_records(project)
    rng = random.Random(20261128)
    early_and_middle = records.copy()
    late = [record for record in records if len(record["moves"]) >= 100]
    if len(early_and_middle) < count or len(late) * 3 < count:
        raise ValueError("Not enough complete archived games to sample opening, middlegame and endgame")
    rng.shuffle(early_and_middle)
    rng.shuffle(late)
    positions = []
    for index in range(count):
        phase = index % 3
        if phase == 2:
            record = late[index // 3]
            plies = len(record["moves"]) - 1 - index % 12
        else:
            record = early_and_middle[index]
            plies = (index % 12 if phase == 0 else min(len(record["moves"]) - 1, 36 + index % 24))
        plies -= (plies - index) % 2
        history = record["moves"][:max(plies, 0)]
        position = Position.from_fen(record["fen"])
        for move in history:
            position = position.play(move)
        positions.append((record["fen"], history, position))
    return positions


def special_records():
    from ming_xiangqi.rules import START_FEN

    return [
        ("plain-repeat", START_FEN, ("b0c2", "b9c7", "c2b0", "c7b9") * 2),
        ("long-check", "4k4/5R3/9/9/9/9/9/9/9/3K5 w - - 0 1",
         ("f8e8", "e9f9", "e8f8", "f9e9") * 2),
        ("long-chase-red", "3k5/9/9/6c2/9/9/9/6R2/9/5K3 b - - 2 30",
         ("g6h6", "g2h2", "h6g6", "h2g2") * 2),
        ("long-chase-black", "3k5/9/7r1/9/9/9/9/6C2/9/5K3 b - - 2 30",
         ("h7g7", "g2h2", "g7h7", "h2g2") * 2),
        ("flying-generals", "4k4/9/9/9/9/4C4/9/9/9/3AK4 w - - 0 1", ()),
        ("blocked-horse", "4k4/9/9/9/9/9/9/9/1R7/1N1K5 w - - 0 1", ()),
        ("blocked-elephant", "4k4/9/9/9/9/9/9/9/5R3/3K2B2 w - - 0 1", ()),
        ("cannon-screen", "4k4/9/r8/9/9/P8/9/C8/9/3K5 w - - 0 1", ("a2a7",)),
        ("crossed-river", "4k4/9/9/9/2P6/9/9/9/9/3K5 w - - 0 1", ("c5d5",)),
        ("stalemate", "4k4/3R1R3/9/9/9/9/9/9/9/3K5 b - - 0 1", ()),
        ("no-capture", START_FEN.replace("0 1", "119 1"), ("a0a1",)),
        ("insufficient-material", "4k4/9/9/9/9/9/9/9/9/3K5 w - - 0 1", ()),
        ("bare-cannon", "5k3/9/9/9/9/9/9/C8/9/2BK2B2 w - - 0 1", ()),
        ("cannon-with-advisor", "5k3/9/9/9/9/9/9/C8/9/3K1AB2 w - - 0 1", ()),
        ("cannon-and-elephant", "4k4/9/b8/9/9/2B6/9/4BA3/3KA4/3c5 w - - 0 1", ()),
        ("exchange-identical-chariots", "4k4/9/9/9/9/9/9/RR7/9/3K5 w - - 0 1",
         ("a2a3", "e9f9", "b2a2", "f9e9", "a3b3", "e9f9", "b3b2", "f9e9")),
    ]


def rule_records(project):
    from ming_xiangqi.rules import Position, action_index

    def snapshot(position):
        legal, terminal = position.rules()
        legal = sorted(legal)
        return {
            "fen": position.fen, "legal": legal, "terminal": terminal,
            "repeats": position.repeats, "clock": position.clock,
            "actions": [action_index(move, position.black) for move in legal],
        }

    archives = sorted(archived_records(project), key=lambda game: (len(game["moves"]), game["id"]))
    if len(archives) < 40:
        raise ValueError("Need at least 40 complete archived games")
    selected = archives[:40]
    # Long capture-free and same-type piece exchanges exercised by the earlier arenas.
    regression_games = {"arena07-tree-reuse:6", "arena07-tree-reuse:32", "arena08-solver:60"}
    selected += [game for game in archives[40:] if game["id"] in regression_games]
    games = selected + [dict(id=tag, fen=fen, moves=moves) for tag, fen, moves in special_records()]
    result = []
    for game in games:
        position = Position.from_fen(game["fen"])
        positions = [snapshot(position)]
        for number, move in enumerate(game["moves"], 1):
            if move not in positions[-1]["legal"]:
                raise ValueError(f"{game['id']}, ply {number}: illegal archived move {move}")
            position = position.play(move)
            positions.append(snapshot(position))
        if "final_fen" in game:
            recorded = game["outcome"]
            expected = (recorded["red_value"] * (-1 if position.black else 1), recorded["cause"])
            if (position.fen, positions[-1]["terminal"]) != (game["final_fen"], expected):
                raise ValueError(f"{game['id']}: archived result differs from live Px0 adjudication")
        result.append(dict(id=game["id"], fen=game["fen"], moves=game["moves"], plies=positions))
    return result


def model_records(project, model, export):
    from ming_xiangqi.rules import action_index

    samples = sample_positions(project, 16)
    states = export.inputs([position for _, _, position in samples])
    policy, wdl = export.reference_values(model, *states)
    positions = []
    for index, (fen, moves, position) in enumerate(samples):
        actions = sorted(action_index(move, position.black) for move in position.rules()[0])
        positions.append({
            "fen": fen, "moves": moves, "current_fen": position.fen,
            "states": states[0][index].tolist(),
            "policy": [[action, float(policy[index, action])] for action in actions],
            "wdl": wdl[index].tolist(),
        })
    return positions


# Search settings of the solver arena whose openings and tactics the browser harness replays.
HARNESS_SETTINGS = {
    "mate_budget": {"root_depth": 7, "child_depth": 5, "root_nodes": 640, "child_nodes": 96,
                    "turn_nodes": 1024, "turn_ms": 2.5},
    "nodes": 128, "time_ms": 80, "max_plies": 200,
}


def harness_records(project):
    folder = Path(project) / HARNESS_DATA
    openings = json.loads((folder / "openings.json").read_text(encoding="utf-8"))
    cases = json.loads((folder / "tactical_cases.json").read_text(encoding="utf-8"))
    return {"opening_book": openings["opening_book"], **HARNESS_SETTINGS, "positions": cases["positions"]}


def write_json(path, data, *, limit=None):
    encoded = json.dumps(data, separators=(",", ":"), ensure_ascii=False).encode("utf-8") + b"\n"
    if limit is not None and len(encoded) >= limit:
        raise ValueError(f"{path.name} has {len(encoded):,} bytes, above its {limit:,}-byte limit")
    path.write_bytes(encoded)
    print(f"{path}: {len(encoded):,} bytes")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path, help="Ming-Xiangqi repository root (contains the ming_xiangqi package)")
    parser.add_argument("weights", type=Path, nargs="?",
                        help="Safetensors checkpoint (default: ming_xiangqi/weights/ming-xiangqi-v1.safetensors)")
    parser.add_argument("--output-dir", type=Path, default=Path("scripts/fixtures"))
    parser.add_argument("--harness", action="store_true",
                        help="Also write xiangqi-harness.json from the project's benchmark openings and tactics")
    args = parser.parse_args()

    export = import_module("export-xiangqi")
    export.torch.set_num_threads(4)
    model = export.load_reference(args.project, args.weights)
    from ming_xiangqi.network import action_table

    rules = rule_records(args.project)
    positions = model_records(args.project, model, export)
    print(f"{len(rules)} rule records, {sum(len(game['plies']) for game in rules):,} plies; {len(positions)} model positions")
    args.output_dir.mkdir(parents=True, exist_ok=True)
    write_json(args.output_dir / "xiangqi-rules.json", {"actions": action_table(), "games": rules}, limit=2_000_000)
    write_json(args.output_dir / "xiangqi-model.json", {"positions": positions})
    if args.harness:
        write_json(args.output_dir / "xiangqi-harness.json", harness_records(args.project))


if __name__ == "__main__":
    main()
