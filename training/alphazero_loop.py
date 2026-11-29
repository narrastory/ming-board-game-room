"""Run repeated AlphaZero rounds on a dedicated CUDA server for a wall-clock budget."""

import argparse
import json
import math
import os
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def timestamp(epoch):
    return datetime.fromtimestamp(epoch).astimezone().isoformat(timespec="seconds")


def save_status(root, data):
    temporary = root / "status.tmp"
    temporary.write_text(json.dumps(data, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    temporary.replace(root / "status.json")
    print(json.dumps(data, ensure_ascii=False), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-root", type=Path, required=True)
    parser.add_argument("--weights", type=Path, required=True)
    parser.add_argument("--book", type=Path, required=True)
    parser.add_argument("--hours", type=float, default=21)
    parser.add_argument("--games", type=int, default=144)
    parser.add_argument("--first-games", type=int, default=48)
    parser.add_argument("--parallel", type=int, default=24)
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument("--batch-size", type=int, default=192)
    parser.add_argument("--precision", choices=("auto", "fp32", "fp16", "bf16"), default="auto")
    parser.add_argument("--simulations", type=int, default=64)
    parser.add_argument("--arena-gate-steps", type=int, default=100)
    parser.add_argument("--arena-screen-pairs", type=int, default=8)
    parser.add_argument("--arena-final-pairs", type=int, default=12)
    args = parser.parse_args()
    if not math.isfinite(args.hours) or args.hours <= 0:
        parser.error("--hours must be positive and finite")
    if min(args.games, args.first_games) < 2 or min(args.parallel, args.workers, args.batch_size) < 1:
        parser.error("Each round needs at least two games and all capacity settings must be positive")
    if not 1 <= args.simulations <= 64 or args.arena_gate_steps < 1:
        parser.error("Simulations must be in [1, 64] and arena interval must be positive")
    weights, book = args.weights.resolve(), args.book.resolve()
    if not weights.is_file() or not book.is_file():
        parser.error("The initial weights and arena book must exist")
    openings = json.loads(book.read_text(encoding="utf-8"))["openings"]
    if not 0 < args.arena_screen_pairs <= args.arena_final_pairs <= len(openings):
        parser.error("The arena book is smaller than the configured gate")

    root = args.run_root.resolve()
    root.mkdir(parents=True, exist_ok=False)
    league = root / "arena-state.json"
    run_started = time.monotonic()
    seconds = args.hours * 3600
    wall_started = time.time()
    config = {
        "status": "running", "pid": os.getpid(),
        "started_at": timestamp(wall_started), "target_end_at": timestamp(wall_started + seconds),
        "hours": args.hours, "parallel": args.parallel, "workers": args.workers,
        "batch_size": args.batch_size, "simulations": args.simulations, "precision": args.precision,
        "games_per_round": args.games, "first_games": args.first_games,
        "arena_gate_steps": args.arena_gate_steps, "arena_screen_pairs": args.arena_screen_pairs,
        "arena_final_pairs": args.arena_final_pairs, "initial_weights": str(weights), "book": str(book),
        "arena_state": str(league), "completed_rounds": 0, "optimizer_steps": 0,
    }
    rate = None
    failures = 0
    attempt = 0
    while True:
        remaining = seconds - (time.monotonic() - run_started)
        if remaining <= 0 or (rate is not None and remaining < max(60, rate * min(args.parallel, args.games))):
            break
        games = args.first_games if rate is None else min(args.games, max(2, int(remaining / rate)))
        attempt += 1
        destination = root / f"round-{attempt:04d}"
        command = [
            sys.executable, "-B", "-u", "-m", "training.train_alphazero",
            "--weights", str(weights), "--device", "cuda", "--precision", args.precision,
            "--run", str(destination), "--games", str(games), "--parallel", str(args.parallel),
            "--workers", str(args.workers), "--batch-size", str(args.batch_size),
            "--simulations", str(args.simulations), "--arena-state", str(league),
            "--arena-book", str(book), "--arena-every-steps", str(args.arena_gate_steps),
            "--arena-screen-pairs", str(args.arena_screen_pairs), "--arena-final-pairs", str(args.arena_final_pairs),
            "--arena-simulations", str(args.simulations),
        ]
        save_status(root, {**config, "active_round": attempt, "active_games": games,
                           "updated_at": timestamp(time.time())})
        before = time.monotonic()
        exit_code = subprocess.run(command, cwd=ROOT).returncode
        if exit_code:
            failures += 1
            save_status(root, {**config, "status": "retrying" if failures == 1 else "failed",
                               "active_round": attempt, "child_exit_code": exit_code,
                               "updated_at": timestamp(time.time())})
            if failures > 1 or league.with_suffix(".json.lock").exists():
                config["status"] = "failed"
                config["child_exit_code"] = exit_code
                break
            time.sleep(15)
            continue
        failures = 0
        observed_rate = (time.monotonic() - before) / games
        rate = observed_rate if rate is None else 0.65 * rate + 0.35 * observed_rate
        state = json.loads(league.read_text(encoding="utf-8"))
        config.update(completed_rounds=config["completed_rounds"] + 1, optimizer_steps=state["step"],
                      last_round=str(destination), champion=state["champion"], learner=state["learner"])

    if config["status"] == "running":
        config["status"] = "complete"
    save_status(root, {**config, "ended_at": timestamp(time.time()),
                       "elapsed_seconds": time.monotonic() - run_started})
    if config["status"] == "failed":
        raise SystemExit(1)


if __name__ == "__main__":
    main()
