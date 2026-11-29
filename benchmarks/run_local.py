"""Freeze and run the four-checkpoint Quoridor benchmark, resuming by match.

Re-check the archived round robin without any weights or GPU (regenerates the 64 presets and replays all 768 games):

    python benchmarks/run_local.py --webui ../board-game-webui --output benchmarks/results --verify-only

A full rerun needs the four checkpoints. Only round 980 ships with this repository
(ming_quoridor/weights/ming-quoridor-v1.pt); pass the others as --weights 50=PATH 150=PATH 790=PATH.
"""

import argparse
from collections import Counter
from dataclasses import asdict
from datetime import datetime, timezone
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import platform
import random
import sys
import time

SEED = 20261129
# Paths recorded in the frozen protocol (results/protocol-local.json) refer to the original training
# directories. The intermediate checkpoints are not distributed; their SHA-256 digests are in the protocol.
WEIGHTS = {
    50: "artifacts/alphazero-main/weights/round-00000050.pt",
    150: "artifacts/alphazero-main/weights/round-00000150.pt",
    790: "artifacts/seetacloud-continuation/weights/best-round-00000790.pt",
    980: "artifacts/seetacloud-continuation/weights/best-round-00000980.pt",
}
RELEASED = {980: "ming_quoridor/weights/ming-quoridor-v1.pt"}
MATCHES = [(980, 790), (980, 150), (790, 150), (980, 50), (790, 50), (150, 50)]
STAGES = {"opening": (4, 11, 0.32), "middle": (14, 27, 0.50), "endgame": (28, 55, 0.67)}
GENERATION_GROUPS = [
    ("opening", 12, None), ("middle", 12, None), ("endgame", 4, (0, 0)), ("endgame", 4, (1, 4)),
]
BOOKS = (
    "arena/presets.json",
    "artifacts/seetacloud-continuation/rematch-980-vs-790/presets.json",
)
# Where those two books live in this repository (identical bytes; digests are checked by the protocol).
BOOK_FILES = {
    "arena/presets.json": "training/presets.json",
    "artifacts/seetacloud-continuation/rematch-980-vs-790/presets.json":
        "benchmarks/results/rematch-980-vs-790/presets.json",
}


def utc_now():
    return datetime.now(timezone.utc).isoformat()


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def action_token(action):
    if action < 81:
        row, col = divmod(action, 9)
        return f"{chr(97 + col)}{9 - row}"
    base, suffix = (81, "h") if action < 145 else (145, "v")
    row, col = divmod(action - base, 8)
    return f"{chr(97 + col)}{8 - row}{suffix}"


def write_once(path, data, arena):
    if path.exists():
        if json.loads(path.read_text(encoding="utf-8")) != data:
            raise ValueError(f"existing frozen file does not match regenerated data: {path}")
    else:
        arena.write_json(path, data)


def generate_presets(native, arena, fixtures, excluded):
    def other(player):
        return native.Player.SOUTH if player == native.Player.NORTH else native.Player.NORTH

    def position_key(board):
        return min(arena._canonical_key(board, other), arena._canonical_key(board.mirrored(), other))

    seen = {position_key(preset.board) for book in excluded for preset in book.presets}
    excluded_unique = len(seen)
    rng = random.Random(SEED)
    rows = []
    attempts = Counter()
    stage_counts = Counter()
    for stage, per_side, stock_limits in GENERATION_GROUPS:
        lower, upper, wall_rate = STAGES[stage]
        for side_index, side in enumerate(arena.SIDES):
            allowed_lengths = [n for n in range(lower, upper + 1) if n % 2 == side_index]
            for _ in range(per_side):
                for _ in range(10_000):
                    attempts[stage] += 1
                    board = native.Board()
                    moves = []
                    for _ in range(rng.choice(allowed_lengths)):
                        action = fixtures.random_move(board, rng, native.Player, wall_rate)
                        moves.append(action_token(action))
                        board = board.play(action)
                        if board.winner is not None:
                            break
                    if board.winner is not None:
                        continue
                    north, south, horizontal, vertical, north_stock, south_stock, turn = board.snapshot()
                    if turn != side_index:
                        raise RuntimeError("generated position has the wrong side to move")
                    if stock_limits and not stock_limits[0] <= north_stock + south_stock <= stock_limits[1]:
                        continue
                    key = position_key(board)
                    if key in seen:
                        continue
                    seen.add(key)
                    stage_counts[stage, side] += 1
                    distances = fixtures.goal_distances(horizontal, vertical)
                    rows.append({
                        "id": f"{stage}-{side}-{stage_counts[stage, side]:02d}",
                        "stage": stage,
                        "moves": moves,
                        "side_to_move": side,
                        "wall_stock": [north_stock, south_stock],
                        "goal_distances": [distances[0][north], distances[1][south]],
                    })
                    break
                else:
                    raise RuntimeError(f"could not finish sampling {stage}/{side}")
    rng.shuffle(rows)
    return {
        "version": 1,
        "seed": SEED,
        "unique_excluded_positions": excluded_unique,
        "attempts": dict(attempts),
        "presets": rows,
    }


def replay_match(data, pair, book, cap, native, arena, protocol_sha):
    if tuple(data["rounds"]) != pair or data["protocol_sha256"] != protocol_sha:
        raise ValueError(f"match metadata mismatch for {pair}")
    presets = {preset.id: preset for preset in book.presets}
    expected = {(id_, side) for id_ in presets for side in arena.SIDES}
    keys = [(game["preset_id"], game["candidate_side"]) for game in data["games"]]
    if len(keys) != len(expected) or set(keys) != expected:
        raise ValueError(f"match {pair} does not contain every preset-side game exactly once")
    for game in data["games"]:
        board = presets[game["preset_id"]].board
        moves = game["moves"]
        if not 1 <= len(moves) <= cap:
            raise ValueError(f"invalid game length: {pair}/{game['preset_id']}")
        for action in moves:
            if board.winner is not None or type(action) is not int or not 0 <= action < 209:
                raise ValueError(f"invalid move sequence: {pair}/{game['preset_id']}")
            board = board.play(action)
        winner = None if board.winner is None else arena.SIDES[int(board.winner == native.Player.SOUTH)]
        if winner != game["winner"] or (winner is None and len(moves) != cap):
            raise ValueError(f"replay outcome mismatch: {pair}/{game['preset_id']}")


def log(path, event, **fields):
    data = {"event": event, "utc": utc_now(), **fields}
    with path.open("a", encoding="utf-8") as stream:
        stream.write(json.dumps(data, allow_nan=False) + "\n")
    print(json.dumps(data, allow_nan=False), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--webui", type=Path, required=True, help="board-game-webui checkout (fixture policy)")
    parser.add_argument("--weights", nargs="*", default=[], metavar="ROUND=PATH",
                        help="checkpoint for a round; 980 defaults to the bundled weights")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--freeze-only", action="store_true")
    parser.add_argument("--verify-only", action="store_true")
    args = parser.parse_args()
    project, webui, output = (path.resolve() for path in (args.project, args.webui, args.output))
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(project))
    import numpy
    import torch

    import ming_quoridor._native as native
    import training.arena as arena
    weight_files = {round_: project / path for round_, path in RELEASED.items()}
    for item in args.weights:
        round_, path = item.split("=", 1)
        weight_files[int(round_)] = Path(path).resolve()

    fixture_path = webui / "scripts" / "quoridor-fixtures.py"
    fixtures_spec = importlib.util.spec_from_file_location("webui_quoridor_fixtures", fixture_path)
    fixtures = importlib.util.module_from_spec(fixtures_spec)
    fixtures_spec.loader.exec_module(fixtures)
    output.mkdir(parents=True, exist_ok=True)
    preset_path = output / "presets.json"
    exclusion_books = [arena.read_book(project / BOOK_FILES[name]) for name in BOOKS]
    presets = generate_presets(native, arena, fixtures, exclusion_books)
    write_once(preset_path, presets, arena)
    book = arena.read_book(preset_path)
    counts = Counter((row["stage"], row["side_to_move"]) for row in presets["presets"])
    for stage, size in (("opening", 12), ("middle", 12), ("endgame", 8)):
        if any(counts[stage, side] != size for side in arena.SIDES):
            raise RuntimeError(f"unexpected preset counts for {stage}")
    if len(book.presets) != 64:
        raise RuntimeError("expected exactly 64 presets")
    protocol_path = output / "protocol-local.json"
    if args.verify_only:
        protocol = json.loads(protocol_path.read_text(encoding="utf-8"))
        if protocol["preset_file_sha256"] != sha256(preset_path) or protocol["preset_book_digest"] != book.digest:
            raise ValueError("presets do not match the frozen protocol")
        protocol_sha = sha256(protocol_path)
        cap = protocol["arena_config"]["max_plies"]
        for pair in MATCHES:
            data = json.loads((output / f"match-{pair[0]}-vs-{pair[1]}.json").read_text(encoding="utf-8"))
            replay_match(data, pair, book, cap, native, arena, protocol_sha)
            print(json.dumps({"event": "match_verified", "rounds": pair, "games": len(data["games"])}), flush=True)
        print(json.dumps({"event": "all_replays_verified", "games": len(book.presets) * 2 * len(MATCHES)}))
        return
    missing = sorted(set(WEIGHTS) - set(weight_files))
    if missing:
        parser.error(f"a full run needs checkpoints for rounds {missing}; pass --weights ROUND=PATH")
    if not torch.cuda.is_available() or not torch.cuda.is_bf16_supported(including_emulation=False):
        raise RuntimeError("the frozen benchmark requires native CUDA BF16 support")
    torch.set_num_threads(4)
    config = arena.ArenaConfig(simulations=128, max_plies=256, parallel=64, search_workers=8,
                               inference_backend="cuda-graph", inference_weights="bf16")
    max_batch = min(config.parallel, 2 * len(book.presets))
    protocol = {
        "schema": 1,
        "matches": [list(pair) for pair in MATCHES],
        "weights": {str(round_): {"path": path, "sha256": sha256(weight_files[round_])}
                    for round_, path in WEIGHTS.items()},
        "preset_seed": SEED,
        "preset_file_sha256": sha256(preset_path),
        "preset_book_digest": book.digest,
        "generation": {
            "stage_plies_and_wall_rates": {stage: list(settings) for stage, settings in STAGES.items()},
            "stage_per_side_and_stock_limits": [[stage, count, None if limits is None else list(limits)]
                                                 for stage, count, limits in GENERATION_GROUPS],
            "method": "First eligible positions from independent fixture-policy rollouts; deterministic shuffle.",
            "symmetry": "Arena side-to-move canonical key minimized across the board and its left-right mirror.",
            "excluded": [{"path": name, "sha256": sha256(project / BOOK_FILES[name]), "presets": len(prior.presets)}
                         for name, prior in zip(BOOKS, exclusion_books)],
        },
        "arena_config": asdict(config),
        "graph_batch_capacity": max_batch,
        "schedule": "Both colors on all 64 presets per match. First round is the arena candidate.",
        "cap_treatment": "Nonterminal at 256 additional plies is recorded as null and contributes 0.5 to analysis.",
        "environment": {
            "platform": platform.platform(),
            "python": platform.python_version(),
            "numpy": numpy.__version__,
            "torch": torch.__version__,
            "torch_cuda": torch.version.cuda,
            "gpu": torch.cuda.get_device_name(),
            "torch_cpu_threads": torch.get_num_threads(),
        },
        "program_sha256": {
            "runner": sha256(Path(__file__)),
            "native_extension": sha256(Path(native.__file__)),
            "webui_fixtures": sha256(fixture_path),
            **{name: sha256(project / path) for name, path in (("quoridor_arena.py", "training/arena.py"),
                                                               ("quoridor_model.py", "ming_quoridor/network.py"),
                                                               ("quoridor_selfplay.py", "training/selfplay.py"))},
        },
    }
    write_once(protocol_path, protocol, arena)
    protocol_sha = sha256(protocol_path)
    log_path = output / "progress-local.jsonl"
    if args.freeze_only:
        log(log_path, "frozen", protocol_sha256=protocol_sha, preset_book_digest=book.digest,
            positions=len(book.presets))
        return
    started = time.perf_counter()
    log(log_path, "run_started", pid=os.getpid(), protocol_sha256=protocol_sha,
        preset_book_digest=book.digest, expected_games=len(book.presets) * 2 * len(MATCHES))
    for pair in MATCHES:
        match_path = output / f"match-{pair[0]}-vs-{pair[1]}.json"
        if match_path.exists():
            data = json.loads(match_path.read_text(encoding="utf-8"))
            replay_match(data, pair, book, config.max_plies, native, arena, protocol_sha)
            log(log_path, "match_resumed", rounds=pair, verified_games=len(data["games"]))
            continue
        match_started = utc_now()
        match_begin = time.perf_counter()
        log(log_path, "match_started", rounds=pair)
        players = [arena.load_player(weight_files[round_], "cuda", backend=config.inference_backend,
                                     weights=config.inference_weights, max_batch=max_batch) for round_ in pair]
        last_update = match_begin

        def progress(update):
            nonlocal last_update
            now = time.perf_counter()
            if now - last_update >= 5 or update["completed"] == update["games"]:
                log(log_path, "match_progress", rounds=pair, elapsed_seconds=round(now - match_begin, 2), **update)
                last_update = now

        match = arena.play_match(book, players, config, progress=progress)
        data = {
            "schema": 1,
            "rounds": pair,
            "protocol_sha256": protocol_sha,
            "started_utc": match_started,
            "ended_utc": utc_now(),
            "seconds": match.seconds,
            "search": match.search,
            "games": [asdict(game) for game in match.games],
        }
        replay_match(data, pair, book, config.max_plies, native, arena, protocol_sha)
        arena.write_json(match_path, data)
        log(log_path, "match_saved", rounds=pair, file_sha256=sha256(match_path),
            verified_games=len(match.games), match_seconds=match.seconds)
        del players
        torch.cuda.empty_cache()
    print(json.dumps({"event": "all_replays_verified", "games": len(book.presets) * 2 * len(MATCHES),
                      "elapsed_seconds": time.perf_counter() - started}), flush=True)


if __name__ == "__main__":
    main()
