"""Stages 3-4: continue the single-frame network on streamed Px0Data and human game records.

stream01: Px0Data only, 12 positions per game, 1 hour budget, from run02.
stream02 (released as ming-xiangqi-v1): ``--with-game-records --all-positions --epochs 2``
           with batch 1024, from stream01.
"""

import argparse
from collections import Counter
from contextlib import closing
from dataclasses import asdict, fields
import hashlib
import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # repository root
from time import perf_counter, sleep

import numpy as np
import torch
from safetensors.torch import load_file

from ming_xiangqi.network import (DEFAULT_WEIGHTS, MODEL_MAX_BYTES, Batch, ModelConfig, export_weights,
                                  initialize_model, losses, mirror_indices)
from training.px0data import stream_batches


METRIC_KEYS = ("policy_ce", "wdl_ce", "policy_top1", "wdl_accuracy", "uniform_policy_ce")
AMP = torch.bfloat16
ROOT = Path(__file__).resolve().parents[1]
ARENA_CONFIG = ROOT / "benchmarks" / "data" / "openings.json"
# Expected next to the Px0Data archive (see README: "Training data").
GAME_RECORDS = ("ccpd-main.zip", "cglemon-dpxq-99813.pgns", "cglemon-wxf-41743.pgns")


@torch.inference_mode()
def validation_metrics(model, cpu_batches, device):
    model.eval()
    totals = torch.zeros(len(METRIC_KEYS), device=device)
    positions = 0
    for cpu_batch in cpu_batches:
        batch = cpu_batch.to(device)
        with torch.autocast("cuda", dtype=AMP):
            policy_logits, value_logits = model(batch)
        policy, wdl, masked = losses(policy_logits, value_logits, batch)
        totals += torch.stack((
            policy.sum(),
            wdl.sum(),
            (masked.argmax(dim=1) == batch.policy.argmax(dim=1)).sum(),
            (value_logits.argmax(dim=1) == batch.outcome.argmax(dim=1)).sum(),
            batch.policy.ge(0).sum(dim=1).float().log().sum(),
        ))
        positions += len(batch.policy)
    if not positions:
        raise ValueError("Validation sample is empty")
    return {"positions": positions, **dict(zip(METRIC_KEYS, (totals / positions).tolist()))}


def atomic_json(path, report):
    pending = path.with_suffix(".json.tmp")
    pending.write_text(json.dumps(report, indent=2), encoding="utf-8")
    pending.replace(path)


def validation_spec(args):
    return {
        "archive": args.archive.name,
        "positions_per_game": args.positions_per_game,
        "validation_games": args.validation_games,
        "validation_skip": args.validation_skip,
        "seed": args.seed + 10_000,
    }


def validation_batches(args, buffer_games, stream_options):
    if args.validation_cache is not None:
        with np.load(args.validation_cache, allow_pickle=False) as cache:
            if json.loads(cache["spec"].item()) != validation_spec(args):
                raise ValueError("Validation cache does not match the requested holdout")
            batch = Batch(*(torch.from_numpy(cache[field.name]) for field in fields(Batch)))
        count = len(batch.policy)
        if not count or len(batch.pieces) != count or batch.pieces.shape[1:] != (1, 90):
            raise ValueError("Invalid validation cache")
        return [batch.take(slice(i, i + args.batch_size)) for i in range(0, count, args.batch_size)]

    with stream_batches(args.archive, split="val", seed=validation_spec(args)["seed"],
                        skip_games=args.validation_skip, max_games=args.validation_games,
                        buffer_games=buffer_games, positions_per_game=args.positions_per_game,
                        **stream_options) as batches:
        return list(batches)


def training(args):
    torch.set_num_threads(4)
    if not torch.cuda.is_available() or not torch.cuda.is_bf16_supported():
        raise RuntimeError("This experiment requires a CUDA device with bfloat16 support")
    device = torch.device("cuda")
    game_paths = [args.archive.parent / name for name in GAME_RECORDS] if args.with_game_records else []
    excluded = ()
    if game_paths:
        from training.game_records import FILES_MIRROR, record_batches

        for path in game_paths:
            if not path.is_file():
                raise FileNotFoundError(path)
        book = json.loads(args.arena_config.read_text(encoding="utf-8"))["opening_book"]
        openings = tuple(tuple(item["plies"]) for item in book)
        excluded = openings + tuple(tuple(move.translate(FILES_MIRROR) for move in line) for line in openings)

    args.output.mkdir(parents=True, exist_ok=False)
    results_path = args.output / "results.json"
    weights_path = args.output / "relative.safetensors"
    config = ModelConfig(relative=True, history=False)
    stream_options = {"batch_size": args.batch_size, "workers": args.workers}
    buffer_games = args.buffer_games or (64 if args.all_positions else 512)
    prep_start = perf_counter()
    holdout = validation_batches(args, buffer_games, stream_options)
    model = initialize_model(config, args.seed, args.initialize_from).to(device)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=0.01)
    squares, actions = mirror_indices(device)
    mirrors = torch.Generator(device=device).manual_seed(args.seed + 1)
    initial = validation_metrics(model, holdout, device)
    best = initial
    best_step = 0
    best_bytes = export_weights(model, config, weights_path, step=0)
    report = {
        "device": torch.cuda.get_device_name(), "torch": torch.__version__, "model": asdict(config),
        "training_config": {key: str(value) if isinstance(value, Path) else value for key, value in vars(args).items()},
        "input_weight_sha256": hashlib.sha256(args.initialize_from.read_bytes()).hexdigest(),
        "weight_file": weights_path.name, "weight_max_bytes": MODEL_MAX_BYTES,
        "parameter_count": sum(p.numel() for p in model.parameters()),
        "data_pipeline": {"split": "whole game, validation residue 0 modulo 10",
                          "px0_split_key": "archive filename",
                          "pgn_split_key": "canonical start board and replayed mainline",
                          "pgn_holdout_opening_prefixes": len(excluded),
                          "px0_buffer_games": buffer_games,
                          "train_mirror_probability": 0.5, "prefetch_windows": 1,
                          "frames_on_device": 1, "batch_transfer": "CPU batch to CUDA per step"},
        "preparation_seconds_with_initial_validation": perf_counter() - prep_start,
        "initial_validation": initial,
        "validation": [{"step": 0, **initial}],
        "progress": [],
        "sources": [],
    }
    atomic_json(results_path, report)
    print("initial validation", json.dumps(initial), flush=True)

    steps, positions, completed_epochs = 0, 0, 0
    data_wait, validation_seconds = 0.0, 0.0
    measured = torch.zeros(3, device=device)
    torch.cuda.reset_peak_memory_stats(device)
    start = perf_counter()
    deadline = start + args.max_minutes * 60 if args.max_minutes else math.inf
    last_log, last_step, last_positions = start, 0, 0
    next_validation = start + args.validate_every
    status = "archive_pass_complete"

    def progress():
        nonlocal last_log, last_step, last_positions
        torch.cuda.synchronize(device)
        now = perf_counter()
        if steps > last_step:
            interval = max(now - last_log, 0.001)
            policy_sum, wdl_sum, value_positions = measured.tolist()
            point = {
                "elapsed_seconds": now - start, "step": steps, "positions": positions,
                "window_positions_per_second": (positions - last_positions) / interval,
                "window_train_policy_ce": policy_sum / (positions - last_positions),
                "window_train_wdl_ce": wdl_sum / value_positions if value_positions else None,
                "peak_allocated_bytes": torch.cuda.max_memory_allocated(device),
                "peak_reserved_bytes": torch.cuda.max_memory_reserved(device),
            }
            report["progress"].append(point)
            print("progress", json.dumps(point), flush=True)
            measured.zero_()
            last_log, last_step, last_positions = now, steps, positions
            atomic_json(results_path, report)

    def validate():
        nonlocal best, best_step, best_bytes, validation_seconds, last_log
        began = perf_counter()
        metrics = validation_metrics(model, holdout, device)
        print(f"validation step {steps}", json.dumps(metrics), flush=True)
        report["validation"].append({"step": steps, **metrics})
        if metrics["policy_ce"] + metrics["wdl_ce"] < best["policy_ce"] + best["wdl_ce"]:
            best_bytes = export_weights(model, config, weights_path, steps)
            best, best_step = metrics, steps
        duration = perf_counter() - began
        validation_seconds += duration
        last_log += duration
        atomic_json(results_path, report)
        model.train()

    def source_iterators(seed):
        for path in game_paths:
            stats = Counter()
            records = record_batches(path, excluded=excluded, stats=stats, batch_size=args.batch_size,
                                     seed=seed, limit=args.limit_records)
            yield path.name, closing(records), stats
        if not args.archive.is_file() and args.archive_wait_minutes:
            until = min(deadline, perf_counter() + args.archive_wait_minutes * 60)
            print(f"waiting for verified archive {args.archive}", flush=True)
            while not args.archive.is_file() and perf_counter() < until:
                sleep(min(10, max(0, until - perf_counter())))
        if not args.archive.is_file():
            raise FileNotFoundError(args.archive)
        px0_batches = stream_batches(
            args.archive, split="train", seed=seed, stop_games=args.stop_games,
            positions_per_game=None if args.all_positions else args.positions_per_game,
            buffer_games=buffer_games, **stream_options,
        )
        yield args.archive.name, px0_batches, {}

    def optimize_batches(batches):
        nonlocal data_wait, steps, positions, next_validation
        while perf_counter() < deadline:
            began = perf_counter()
            cpu_batch = next(batches, None)
            data_wait += perf_counter() - began
            if cpu_batch is None:
                return True
            if perf_counter() >= deadline:
                break
            batch = cpu_batch.to(device)
            size = len(batch.policy)
            batch = batch.mirror(torch.rand(size, device=device, generator=mirrors) < 0.5, squares, actions)
            lr_scale = min((steps + 1) / max(1, args.warmup_steps), 1.0)
            optimizer.param_groups[0]["lr"] = args.lr * lr_scale
            optimizer.zero_grad(set_to_none=True)
            with torch.autocast("cuda", dtype=AMP):
                policy_logits, value_logits = model(batch)
            policy, wdl, _ = losses(policy_logits, value_logits, batch)
            value_positions = batch.outcome.any(dim=1).sum()
            (policy.mean() + wdl.sum() / value_positions.clamp_min(1)).backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()
            measured.add_(torch.stack((policy.detach().sum(), wdl.detach().sum(), value_positions)))
            positions += size
            steps += 1

            now = perf_counter()
            if now - last_log >= args.log_every:
                progress()
            if now >= next_validation and deadline - now > 10:
                progress()
                validate()
                next_validation = perf_counter() + args.validate_every
        return False

    model.train()
    for epoch in range(args.epochs):
        for name, stream, stats in source_iterators(args.seed + epoch):
            source_start = perf_counter()
            first_position, first_step, prior_validation = positions, steps, validation_seconds
            with stream as batches:
                complete = optimize_batches(batches)
            torch.cuda.synchronize(device)
            source_seconds = perf_counter() - source_start - (validation_seconds - prior_validation)
            source_report = {
                "epoch": epoch + 1, "name": name, "completed": complete, "positions": positions - first_position,
                "steps": steps - first_step, "seconds_excluding_validation": source_seconds, "records": dict(stats),
            }
            report["sources"].append(source_report)
            print("source", json.dumps(source_report), flush=True)
            atomic_json(results_path, report)
            if not complete:
                status = "time_budget"
                break
        if status == "time_budget":
            break
        completed_epochs += 1

    progress()
    if not steps:
        raise RuntimeError("No optimization step completed")
    if report["validation"][-1]["step"] != steps:
        validate()
    elapsed = perf_counter() - start
    peak_allocated = torch.cuda.max_memory_allocated(device)
    peak_reserved = torch.cuda.max_memory_reserved(device)
    model.load_state_dict(load_file(weights_path), strict=True)
    restored = validation_metrics(model, holdout, device)
    for metric in METRIC_KEYS:
        if not math.isclose(restored[metric], best[metric], abs_tol=2e-5):
            raise RuntimeError(f"Reloaded model changed validation metric {metric}")
    report.update({
        "status": status, "completed_epochs": completed_epochs, "steps": steps,
        "train_positions": positions, "training_wall_seconds": elapsed,
        "validation_seconds_during_training": validation_seconds,
        "loader_wait_seconds": data_wait,
        "positions_per_second_with_data_without_validation": positions / max(0.001, elapsed - validation_seconds),
        "peak_allocated_bytes": peak_allocated, "peak_reserved_bytes": peak_reserved,
        "weight_bytes": best_bytes, "best_step": best_step, "best_validation_after_reload": restored,
        "weight_sha256": hashlib.sha256(weights_path.read_bytes()).hexdigest(),
    })
    atomic_json(results_path, report)
    print("complete", json.dumps({key: report[key] for key in (
        "status", "train_positions", "steps", "training_wall_seconds", "positions_per_second_with_data_without_validation",
        "peak_allocated_bytes", "peak_reserved_bytes", "weight_bytes", "best_validation_after_reload")}), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, default=Path("data/px0data-v727.zip"))
    parser.add_argument("--initialize-from", type=Path, required=True,
                        help="Starting checkpoint, e.g. ming_xiangqi/weights/ming-xiangqi-v1.safetensors")
    parser.add_argument("--with-game-records", action="store_true", help="Add CCPD and both CGLemon archives")
    parser.add_argument("--arena-config", type=Path, default=ARENA_CONFIG,
                        help="Reserve these opening prefixes, including their reflections, in game records")
    parser.add_argument("--limit-records", type=int, help="Only scan this many records per PGN source for smoke tests")
    parser.add_argument("--all-positions", action="store_true", help="Train on every position in each Px0 training game")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--batch-size", type=int, default=256)
    parser.add_argument("--positions-per-game", type=int, default=12)
    parser.add_argument("--buffer-games", type=int, help="Default 64 for all positions and 512 for sampled Px0")
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument("--stop-games", type=int, help="Exclusive archive block cutoff for smoke tests")
    parser.add_argument("--validation-games", type=int, default=1536)
    parser.add_argument("--validation-skip", type=int, default=66000)
    parser.add_argument("--validation-cache", type=Path, help="Use a pre-extracted copy of the same Px0 holdout")
    parser.add_argument("--archive-wait-minutes", type=float, default=0,
                        help="Wait this long after game records for the verified Px0 archive")
    parser.add_argument("--max-minutes", type=float, default=60, help="Wall-clock limit in minutes, or 0 for no limit")
    parser.add_argument("--epochs", type=int, default=1)
    parser.add_argument("--validate-every", type=float, default=300)
    parser.add_argument("--log-every", type=float, default=60)
    parser.add_argument("--lr", type=float, default=1e-4)
    parser.add_argument("--warmup-steps", type=int, default=300)
    parser.add_argument("--seed", type=int, default=20261128)
    args = parser.parse_args()
    if min(args.epochs, args.lr, args.log_every, args.validate_every, args.validation_games) <= 0:
        parser.error("Duration, epochs, learning rate, reporting intervals and validation size must be positive")
    if any(not math.isfinite(value) or value < 0 for value in (args.max_minutes, args.archive_wait_minutes)):
        parser.error("Time limits must be nonnegative and finite")
    if args.archive_wait_minutes and (not args.with_game_records or args.validation_cache is None):
        parser.error("Archive waiting requires game records and a prepared validation cache")
    if args.positions_per_game <= 0 or (args.buffer_games is not None and args.buffer_games <= 0):
        parser.error("Positions per game and window size must be positive")
    if args.limit_records is not None and (not args.with_game_records or args.limit_records <= 0):
        parser.error("--limit-records requires --with-game-records and a positive record count")
    training(args)


if __name__ == "__main__":
    main()
