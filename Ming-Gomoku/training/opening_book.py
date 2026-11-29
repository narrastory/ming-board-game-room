"""Calibrate an H8 opening book or run a color-paired promotion match."""

import argparse
import hashlib
import json
import random
import time
from collections import defaultdict, deque
from pathlib import Path

import numpy as np
import torch

from benchmarks.openings import OPENING_COORDS as OPENINGS
from training.arena import (
    BOARD_SIZE, CENTER, Color, Opening, SearchConfig, SearchForest, choose_champion,
    load_player, opening_key, play_pairs, read_book, run_gate, score_rows, write_json,
)
from training.train_supervised import log


def candidate_pool(replays, excluded_replays, seed, refinement):
    excluded = set()
    for path in excluded_replays:
        for game in json.loads(path.read_text(encoding="utf-8"))["games"]:
            for ply in range(5, min(9, len(game["moves"]) - 1) + 1):
                excluded.add(opening_key(game["moves"][:ply]))
    seen = set(excluded)
    candidates = []

    def add(moves, source):
        if not 5 <= len(moves) <= 9 or moves[0] != CENTER:
            return False
        key = opening_key(moves)
        if key in seen:
            return False
        if len(set(moves)) != len(moves):
            return False
        identifier = (f"h8r-{hashlib.sha256(repr(key).encode()).hexdigest()[:12]}"
                      if refinement else f"h8-{len(candidates) + 1:03}")
        opening = Opening(identifier, tuple(moves))
        try:
            board = opening.board()
        except ValueError:
            if source.startswith("refine-"):
                return False
            raise
        seen.add(key)
        if board.winning_moves(Color.BLACK) or board.winning_moves(Color.WHITE):
            return False
        candidates.append((opening, source, board))
        return True

    if not refinement:
        for i, opening in enumerate(OPENINGS, 1):
            add([r * BOARD_SIZE + c for r, c in opening], f"gomocup-{i}")
    else:
        previous = refinement["candidates"]
        seen.update(opening_key(row["moves"]) for row in previous + refinement["openings"])
        for row in previous:
            outcomes = row["black"]
            # Refine openings that already produced a decisive win for either color.
            if not outcomes["wins"] or not outcomes["losses"]:
                continue
            moves = row["moves"]
            parity = 0 if outcomes["score"] > 0.5 else 1
            plies = range(1, len(moves)) if row["accepted"] else range(2 - parity, len(moves), 2)
            for ply in plies:
                r, c = divmod(moves[ply], BOARD_SIZE)
                for dr, dc in ((-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)):
                    y, x = r + dr, c + dc
                    if 0 <= y < BOARD_SIZE and 0 <= x < BOARD_SIZE:
                        variant = moves.copy()
                        variant[ply] = y * BOARD_SIZE + x
                        add(variant, f"refine-{row['id']}")
    rng = random.Random(seed)
    source_games = [(path.stem, game) for path in replays
                    for game in json.loads(path.read_text(encoding="utf-8"))["games"]]
    rng.shuffle(source_games)
    for source, game in source_games:
        depths = list(range(5, min(9, len(game["moves"]) - 1) + 1))
        rng.shuffle(depths)
        for ply in depths:
            if add(game["moves"][:ply], f"{source}-{game['id']}"):
                break

    config = SearchConfig()
    config.solve_tree = config.skip_forced = True
    config.vcf_depth = 3
    config.vcf_moves = 256
    if not candidates:
        raise ValueError("No eligible H8 candidates")
    boards = [board for _, _, board in candidates]
    forest = SearchForest.from_boards(boards, workers=4, config=config)
    report = forest.search(
        lambda states: (np.ones((len(states), BOARD_SIZE ** 2), np.float32),
                        np.zeros(len(states), np.float32)),
        simulations=1,
    )
    accepted = [candidate for candidate, solved in zip(candidates, report["solved"])
                if not solved]
    if not accepted:
        raise ValueError("All H8 candidates have immediate tactical proofs")
    return accepted


def choose_pool(pool, model, limit):
    families = defaultdict(list)
    for i in range(0, len(pool), 32):
        batch = pool[i:i + 32]
        _, values = model.predict_live(np.stack([board.encode() for _, _, board in batch]))
        for (opening, source, _), value in zip(batch, values):
            families[source].append((abs(float(value)), opening, source))
    ranked = [deque(sorted(rows, key=lambda row: row[0])) for rows in families.values()]
    selected = []
    while len(selected) < limit and ranked:
        ranked.sort(key=lambda family: family[0][0])
        for family in ranked:
            if len(selected) < limit:
                _, opening, source = family.popleft()
                selected.append((opening, source))
        ranked = [family for family in ranked if family]
    return selected


def screen(args, model, device, bf16):
    refinement = json.loads(args.refine_from.read_text(encoding="utf-8")) if args.refine_from else None
    candidates = candidate_pool(args.replays, args.exclude_games, args.seed, refinement)
    if refinement:
        with torch.autocast(device.type, dtype=torch.bfloat16, enabled=bf16):
            pool = choose_pool(candidates, model, args.candidates)
    else:
        pool = [(opening, source) for opening, source, _ in candidates[:args.candidates]]
    opening_list = [opening for opening, _ in pool]
    configurations = ((16, 32), (24, 48))
    records = defaultdict(list)
    runs = []
    for budgets in configurations:
        log("screen_start", pairs=len(pool), budgets=budgets)
        with torch.autocast(device.type, dtype=torch.bfloat16, enabled=bf16):
            result = play_pairs(opening_list, (model, model), budgets, parallel=args.parallel,
                                workers=args.workers, seed=args.seed, ply_cap=args.ply_cap, progress=log)
        runs.append({"budgets": budgets, "seconds": result["seconds"], "search": result["search"]})
        for game in result["games"]:
            records[game["opening_id"]].append({**game, "budgets": budgets})

    accepted, candidates = [], []
    for opening, source in pool:
        games = records[opening.id]
        metrics = score_rows(games)
        black = metrics["by_color"]["black"]
        passed = black["games"] == 4 and black["wins"] and black["losses"] and 0.35 <= black["score"] <= 0.65
        row = {"id": opening.id, "moves": opening.moves, "source": source,
               "black": black, "censored": metrics["censored"], "accepted": bool(passed)}
        if passed:
            accepted.append(row)
        candidates.append({**row, "games": games})
    if not accepted:
        log("screen_empty", candidates=len(pool))
    if refinement:
        accepted = list(refinement["openings"]) + accepted
    result = {
        "weights": str(args.weights.resolve()), "seed": args.seed, "ply_cap": args.ply_cap,
        "seconds": sum(run["seconds"] for run in runs), "runs": runs,
        "openings": accepted, "candidates": candidates,
        "refined_from": str(args.refine_from.resolve()) if args.refine_from else None,
    }
    log("screen_complete", accepted=len(accepted), candidates=len(pool), seconds=result["seconds"])
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--device")
    parser.add_argument("--parallel", type=int, default=24)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--seed", type=int, default=2026)
    modes = parser.add_subparsers(dest="mode", required=True)
    calibration = modes.add_parser("screen")
    calibration.add_argument("--weights", required=True, type=Path)
    calibration.add_argument("--replays", type=Path, nargs="*", default=[])
    calibration.add_argument("--exclude-games", type=Path, nargs="*", default=[])
    calibration.add_argument("--refine-from", type=Path)
    calibration.add_argument("--candidates", type=int, default=32)
    calibration.add_argument("--ply-cap", type=int, default=72)
    match = modes.add_parser("match")
    match.add_argument("--candidate", required=True, type=Path)
    match.add_argument("--incumbent", required=True, type=Path)
    match.add_argument("--book", required=True, type=Path)
    match.add_argument("--screen-pairs", type=int, default=24)
    match.add_argument("--final-pairs", type=int, default=48)
    match.add_argument("--simulations", type=int, default=64)
    for mode in (calibration, match):
        mode.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    if min(args.parallel, args.workers) < 1 or not 0 <= args.seed < 2**32:
        parser.error("parallel and workers must be positive and seed must be in [0, 2**32)")
    if args.mode == "screen" and (args.candidates < 1 or not 10 <= args.ply_cap <= BOARD_SIZE ** 2):
        parser.error("screen requires a positive candidate count and a ply cap in [10, 225]")
    if args.mode == "match" and not 1 <= args.simulations <= 64:
        parser.error("simulations must be in [1, 64]")
    if args.output.exists():
        parser.error(f"output already exists: {args.output}")
    started = time.perf_counter()
    device = torch.device(args.device or ("cuda" if torch.cuda.is_available() else "cpu"))
    bf16 = device.type == "cuda" and torch.cuda.is_bf16_supported()
    torch.set_num_threads(args.workers)
    if args.mode == "screen":
        result = screen(args, load_player(args.weights, device), device, bf16)
    else:
        openings, digest = read_book(args.book)
        if not 0 < args.screen_pairs <= args.final_pairs <= len(openings):
            parser.error(f"invalid gate sizes for a book with {len(openings)} distinct openings")
        candidate, incumbent = args.candidate.resolve(), args.incumbent.resolve()
        with torch.autocast(device.type, dtype=torch.bfloat16, enabled=bf16):
            result = run_gate(
                openings, (load_player(candidate, device), load_player(incumbent, device)),
                simulations=args.simulations, screen_pairs=args.screen_pairs, final_pairs=args.final_pairs,
                parallel=args.parallel, workers=args.workers, seed=args.seed, progress=log,
            )
        result.update(candidate_weights=str(candidate), incumbent_weights=str(incumbent),
                      best_weights=str(choose_champion(incumbent, candidate, result["gate"])), book_sha256=digest)
    result["device"] = torch.cuda.get_device_name(device) if device.type == "cuda" else str(device)
    result["total_seconds"] = time.perf_counter() - started
    args.output.parent.mkdir(parents=True, exist_ok=True)
    write_json(args.output, result)
    log("complete", output=str(args.output), seconds=result["total_seconds"])


if __name__ == "__main__":
    main()
