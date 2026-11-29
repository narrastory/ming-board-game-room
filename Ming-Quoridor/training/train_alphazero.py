"""Train Quoridor by batched AlphaZero self-play and periodic champion matches."""

import argparse
import json
import math
import sys
import time
from collections import Counter
from dataclasses import asdict, dataclass
from pathlib import Path

import numpy as np
import torch
from torch.nn import functional as F

from .arena import DEFAULT_BOOK, Arena, ArenaConfig, _lock, atomic_output, read_book, write_json
from ming_quoridor.network import QuoridorNet
from .replay import MIRROR, NORTH_VIEW, ReplayBatch, ReplayWindow, save_replay
from .selfplay import CudaGraphEvaluator, guarded_heuristic_weight, heuristic_weight_for_round, mix_path_value

SCHEMA = 1
ARENA_INTERVAL = 10


@dataclass(frozen=True)
class TrainConfig:
    games: int = 128
    parallel: int = 16
    simulations: int = 64
    max_plies: int = 256
    updates: int = 64
    batch_size: int = 64
    replay_ratio: float = 0.0
    replay_rounds: int = 20
    lr: float = 0.0003
    weight_decay: float = 0.01
    precision: str = "auto"
    seed: int = 2026
    inference_backend: str = "eager"
    inference_weights: str = "fp32"
    search_workers: int = 1
    profile_search: int = 0
    heuristic_weight: float = 0.0
    heuristic_fade_rounds: int = 10
    heuristic_guard: int = 0

    def __post_init__(self):
        for name in ("games", "parallel", "simulations", "max_plies", "updates", "batch_size", "replay_rounds",
                     "search_workers"):
            if type(getattr(self, name)) is not int or getattr(self, name) < 1:
                raise ValueError(f"{name} must be a positive integer")
        if not math.isfinite(self.lr) or self.lr <= 0:
            raise ValueError("lr must be positive and finite")
        if not math.isfinite(self.weight_decay) or self.weight_decay < 0:
            raise ValueError("weight_decay must be nonnegative and finite")
        if not math.isfinite(self.replay_ratio) or self.replay_ratio < 0:
            raise ValueError("replay_ratio must be nonnegative and finite")
        if self.precision not in ("auto", "fp32", "bf16", "fp16"):
            raise ValueError("unsupported precision")
        if type(self.seed) is not int or not 0 <= self.seed < 2**63:
            raise ValueError("seed must be a nonnegative 63-bit integer")
        if self.inference_backend not in ("eager", "cuda-graph"):
            raise ValueError("inference_backend must be eager or cuda-graph")
        if self.inference_weights not in ("fp32", "bf16"):
            raise ValueError("inference_weights must be fp32 or bf16")
        if self.inference_weights == "bf16" and self.inference_backend != "cuda-graph":
            raise ValueError("BF16 inference weights require cuda-graph")
        if self.profile_search not in (0, 1):
            raise ValueError("profile_search must be 0 or 1")
        if self.heuristic_guard not in (0, 1):
            raise ValueError("heuristic_guard must be 0 or 1")
        if not 0 <= self.heuristic_weight <= 1:
            raise ValueError("heuristic_weight must be in [0, 1]")
        if type(self.heuristic_fade_rounds) is not int or self.heuristic_fade_rounds < 1:
            raise ValueError("heuristic_fade_rounds must be a positive integer")


def collect_selfplay(evaluate, config, *, seed, progress=None, buffers=None):
    from ming_quoridor._native import Board, Player, SearchConfig, SearchForest

    slots = min(config.parallel, config.games)
    search = SearchConfig()
    search.workers = config.search_workers
    search.profile = bool(config.profile_search)
    forest = SearchForest([Board() for _ in range(slots)], seed=seed, config=search)
    active = {slot: [] for slot in range(slots)}
    positions, policies, masks, values, lengths = [], [], [], [], []
    stats = Counter()
    native_profile = Counter()
    phases = {"full_slots": Counter(), "tail": Counter()}
    launched = slots
    begin = time.perf_counter()

    def timed_evaluate(*batch):
        start = time.perf_counter()
        result = evaluate(*batch)
        duration = time.perf_counter() - start
        stats["inference_seconds"] += duration
        phase["inference_seconds"] += duration
        return result

    def timed_buffers(count):
        start = time.perf_counter()
        result = buffers(count)
        duration = time.perf_counter() - start
        stats["inference_seconds"] += duration
        phase["inference_seconds"] += duration
        return result

    while active:
        budgets = [config.simulations if slot in active else 0 for slot in range(slots)]
        phase = phases["full_slots" if len(active) == slots else "tail"]
        search_start = time.perf_counter()
        report = forest.search_with_budgets(timed_evaluate, budgets, self_play=True,
                                            buffers=timed_buffers if buffers is not None else None)
        duration = time.perf_counter() - search_start
        stats["search_seconds"] += duration
        phase["search_seconds"] += duration
        stats["sweeps"] += 1
        phase["sweeps"] += 1
        phase["network_rows"] += report.network_rows
        phase["inference_batches"] += report.inference_batches
        for name in ("network_rows", "inference_batches", "completed_simulations", "cycle_backups"):
            stats[name] += getattr(report, name)
        if search.profile:
            native_profile.update(report.profile)
        roots = report.roots
        actions = [None] * slots
        for slot, rows in active.items():
            board, root = forest.root(slot), roots[slot]
            absolute_legal = np.asarray(root.legal, dtype=np.bool_)
            if root.action < 0 or not absolute_legal[root.action]:
                raise RuntimeError("self-play search returned an illegal action")
            policy = np.asarray(root.policy, dtype=np.float16)
            if board.to_move == Player.NORTH:
                policy = policy[NORTH_VIEW]
                absolute_legal = absolute_legal[NORTH_VIEW]
            rows.append((board.snapshot(), policy, np.packbits(absolute_legal, bitorder="little")))
            actions[slot] = root.action
        forest.advance(actions)

        for slot in tuple(active):
            rows = active[slot]
            winner = forest.root(slot).winner
            if winner is None and len(rows) < config.max_plies:
                continue
            winner_index = None if winner is None else int(winner != Player.NORTH)
            for snapshot, policy, legal in rows:
                positions.append(snapshot)
                policies.append(policy)
                masks.append(legal)
                values.append(-1 if winner_index is None else (0 if snapshot[6] == winner_index else 2))
            lengths.append(len(rows))
            stats["truncated_games" if winner is None else "completed_games"] += 1
            del active[slot]
            if launched < config.games:
                forest.replace(slot, Board())
                active[slot] = []
                launched += 1
                stats["slot_refills"] += 1
        if progress and (stats["sweeps"] % 25 == 0 or not active):
            progress("selfplay_progress", games=config.games, finished=len(lengths), active=len(active),
                     sweeps=stats["sweeps"], network_rows=stats["network_rows"],
                     seconds=round(time.perf_counter() - begin, 2))

    replay = ReplayBatch(np.asarray(positions, dtype=np.uint64), np.stack(policies),
                         np.stack(masks), np.asarray(values, dtype=np.int8))
    elapsed = time.perf_counter() - begin
    value_positions = int(np.count_nonzero(replay.values >= 0))
    return replay, {
        **{name: stats[name] for name in ("completed_games", "truncated_games", "slot_refills", "sweeps",
           "network_rows", "inference_batches", "completed_simulations", "cycle_backups",
           "search_seconds", "inference_seconds")},
        "games": config.games, "slots": slots, "search_workers": min(slots, search.workers),
        "positions": len(replay),
        **({"native_profile": dict(native_profile)} if search.profile else {}),
        "value_positions": value_positions, "plies": lengths,
        "seconds": elapsed, "games_per_hour": 3600 * config.games / elapsed,
        "positions_per_second": len(replay) / elapsed,
        "network_rows_per_second": stats["network_rows"] / elapsed,
        "value_positions_per_second": value_positions / elapsed,
        "cycle_fraction": stats["cycle_backups"] / max(stats["completed_simulations"], 1),
        "mean_inference_batch": stats["network_rows"] / max(stats["inference_batches"], 1),
        **{
            name: {
                **{key: phase[key] for key in ("sweeps", "search_seconds", "inference_seconds",
                                                "network_rows", "inference_batches")},
                "mean_inference_batch": phase["network_rows"] / max(phase["inference_batches"], 1),
            }
            for name, phase in phases.items()
        },
    }


def losses(output, policy, legal, values):
    logits = output.policy_logits.float().masked_fill(~legal, torch.finfo(torch.float32).min)
    target = policy.float().masked_fill(~legal, 0.0)
    target = target / target.sum(dim=1, keepdim=True)
    p_loss = -(target * logits.log_softmax(dim=1)).sum(dim=1).mean()
    value_count = (values >= 0).sum().clamp_min(1)
    v_loss = F.cross_entropy(output.wdl_logits.float(), values, ignore_index=-1, reduction="sum") / value_count
    return p_loss, v_loss


def _amp_dtype(device, precision):
    if precision == "fp32":
        return None
    if device.type != "cuda":
        if precision != "auto":
            raise ValueError("bf16 and fp16 require a CUDA device")
        return None
    if precision == "fp16":
        return torch.float16
    if torch.cuda.is_bf16_supported():
        return torch.bfloat16
    if precision == "bf16":
        raise ValueError("this CUDA device does not support BF16")
    return torch.float16


def _updates_for_round(config, fresh_positions):
    if not config.replay_ratio:
        return config.updates
    target = fresh_positions * config.replay_ratio / config.batch_size
    return max(1, math.ceil(min(target, config.updates)))


def _train(model, optimizer, scaler, window, encoder, rng, config, device, amp, updates):
    model.train()
    stats = Counter()
    steps = 0
    gpu = device.type == "cuda"
    for update_index in range(updates):
        began = time.perf_counter()
        samples = window.sample(rng, config.batch_size)
        mirrors = rng.integers(0, 2, size=config.batch_size, dtype=np.uint8)
        planes, scalars, distances = encoder.encode(samples.positions, mirrors)
        policy = samples.policy
        legal = np.unpackbits(samples.legal, axis=1, count=policy.shape[1], bitorder="little")
        reflected = mirrors != 0
        policy[reflected] = policy[reflected][:, MIRROR]
        legal[reflected] = legal[reflected][:, MIRROR]
        stats["encode_seconds"] += time.perf_counter() - began
        stats["value_samples"] += np.count_nonzero(samples.values >= 0)

        began = time.perf_counter()
        board = torch.from_numpy(planes).to(device)
        stock = torch.from_numpy(scalars).to(device)
        graph = torch.from_numpy(distances).to(device)
        target = torch.from_numpy(policy).to(device)
        allowed = torch.from_numpy(legal).to(device=device, dtype=torch.bool)
        values = torch.from_numpy(samples.values).to(device=device, dtype=torch.long)
        if gpu:
            board = board.contiguous(memory_format=torch.channels_last)
        optimizer.zero_grad(set_to_none=True)
        with torch.autocast(device.type, dtype=amp, enabled=amp is not None):
            output = model(board, stock, graph)
        p, v = losses(output, target, allowed, values)
        scale = scaler.get_scale()
        scaler.scale(p + v).backward()
        scaler.unscale_(optimizer)
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0, error_if_nonfinite=not scaler.is_enabled())
        scaler.step(optimizer)
        scaler.update()
        steps += int(scaler.get_scale() >= scale)
        stats["policy_loss"] += float(p.detach())
        stats["value_loss"] += float(v.detach())
        duration = time.perf_counter() - began
        stats["optimize_seconds"] += duration
        stats["first_update_seconds" if update_index == 0 else "later_update_seconds"] += duration

    return {
        **dict(stats), "updates": updates, "steps": steps, "batch_size": config.batch_size,
        "configured_replay_ratio": config.replay_ratio,
        "replay_positions": len(window), "value_samples": int(stats["value_samples"]),
        "policy_loss": stats["policy_loss"] / updates,
        "value_loss": stats["value_loss"] / updates,
        "first_update_seconds": stats["first_update_seconds"],
        "later_update_seconds": stats["later_update_seconds"],
        "later_update_ms_mean": 1000 * stats["later_update_seconds"] / (updates - 1)
        if updates > 1 else None,
        "seconds": stats["encode_seconds"] + stats["optimize_seconds"],
    }


def _save_torch(path, payload):
    with atomic_output(path) as stream:
        torch.save(payload, stream)


def _load_checkpoint(path, round_number):
    payload = torch.load(path, map_location="cpu", weights_only=True)
    if payload.get("round") != round_number or payload.get("version") != SCHEMA:
        raise ValueError(f"checkpoint does not match round {round_number}: {path}")
    return payload


def _paths(run, round_number):
    label = f"round-{round_number:08d}"
    return (run / "checkpoints" / f"{label}.pt", run / "weights" / f"{label}.pt",
            run / "replay" / f"{label}.npz", run / "metrics" / f"{label}.json")


def _configuration(path, config, arena_options, book_path, resume, device):
    saved = json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
    if resume != (saved is not None):
        raise ValueError("provide --resume for an existing run, or choose a new run directory")
    training = asdict(TrainConfig(**saved["training"])) if saved else asdict(TrainConfig())
    arena = (asdict(ArenaConfig(**saved["arena"])) if saved
             else asdict(ArenaConfig(interval=ARENA_INTERVAL)))
    config = config if isinstance(config, TrainConfig) else TrainConfig(**(training | (config or {})))
    arena_config = ArenaConfig(**(arena | (arena_options or {})))
    if arena_config.interval != ARENA_INTERVAL:
        raise ValueError("the training arena interval is 10 rounds")
    selected = Path(book_path or (saved["book_path"] if saved else DEFAULT_BOOK)).resolve()
    book = read_book(selected)
    protocol = {"version": SCHEMA, "training": asdict(config), "arena": asdict(arena_config),
                "book_path": str(selected), "book_sha256": book.digest}
    if saved and protocol != (saved | {"training": training, "arena": arena}):
        raise ValueError("resume requires the original training settings and arena book")
    if config.inference_backend == "cuda-graph" and device.type != "cuda":
        raise ValueError("cuda-graph self-play requires a CUDA device")
    if arena_config.inference_backend == "cuda-graph" and device.type != "cuda":
        raise ValueError("cuda-graph arena requires a CUDA device")
    if "bf16" in (config.inference_weights, arena_config.inference_weights):
        with torch.cuda.device(device):
            if not torch.cuda.is_bf16_supported(including_emulation=False):
                raise ValueError("BF16 inference weights require native CUDA BF16 support")
    if not saved:
        write_json(path, protocol)
    return config, arena_config, book


def run_training(run, *, rounds, config=None, resume=False, device="auto", arena_options=None,
                 book_path=None, progress=None):
    from ming_quoridor._native import ObservationEncoder

    if type(rounds) is not int or rounds < 1:
        raise ValueError("rounds must be a positive integer")
    if device == "auto":
        device = "cuda" if torch.cuda.is_available() else "cpu"
    device = torch.device(device)
    if device.type not in ("cuda", "cpu"):
        raise ValueError("choose a CPU or CUDA device")
    run = Path(run).resolve()
    run.mkdir(parents=True, exist_ok=True)
    with _lock(run / "training.lock"):
        config, arena_config, book = _configuration(
            run / "protocol.json", config, arena_options, book_path, resume, device,
        )
        amp = _amp_dtype(device, config.precision)
        for name in ("checkpoints", "weights", "replay", "metrics"):
            (run / name).mkdir(exist_ok=True)
        arena = Arena(run / "arena", book, arena_config)
        state_path = run / "state.json"
        torch.manual_seed(config.seed)
        model = QuoridorNet().to(device)
        if device.type == "cuda":
            model.to(memory_format=torch.channels_last)
        optimizer = torch.optim.AdamW(model.parameters(), lr=config.lr, weight_decay=config.weight_decay,
                                      fused=device.type == "cuda")
        scaler = torch.amp.GradScaler("cuda", enabled=amp == torch.float16)

        def save_round(round_number, metrics):
            checkpoint, weights, _, _ = _paths(run, round_number)
            state_dict = {name: value.detach().cpu() for name, value in model.state_dict().items()}
            _save_torch(weights, state_dict)
            _save_torch(checkpoint, {
                "version": SCHEMA, "round": round_number, "state_dict": state_dict,
                "optimizer": optimizer.state_dict(), "scaler": scaler.state_dict(), "metrics": metrics,
            })

        def restore(round_number):
            saved = _load_checkpoint(_paths(run, round_number)[0], round_number)
            model.load_state_dict(saved["state_dict"], strict=True)
            optimizer.load_state_dict(saved["optimizer"])
            for group in optimizer.param_groups:
                group["fused"] = device.type == "cuda"
            if scaler.is_enabled() and saved["scaler"]:
                scaler.load_state_dict(saved["scaler"])
            return saved["metrics"]

        if state_path.exists():
            last = json.loads(state_path.read_text(encoding="utf-8"))["round"]
        else:
            last = 0
            checkpoint, weights, _, _ = _paths(run, 0)
            if not checkpoint.exists():
                save_round(0, {"optimizer_steps": 0})
            arena.run_round(0, weights, device=str(device))
            write_json(state_path, {"round": 0})
        total_steps = restore(last)["optimizer_steps"]
        window, encoder = ReplayWindow(), ObservationEncoder()
        reports = []

        for round_number in range(last + 1, last + rounds + 1):
            began = time.perf_counter()
            checkpoint, weights, shard, metrics_path = _paths(run, round_number)
            recovered = checkpoint.exists()
            if recovered:
                metrics = restore(round_number)
                if not shard.is_file() or not weights.is_file():
                    raise ValueError(f"incomplete replay or weights for round {round_number}")
            else:
                rng = np.random.default_rng(np.random.SeedSequence([config.seed, round_number]))
                model.eval()
                if config.heuristic_guard and config.heuristic_weight:
                    history = [
                        json.loads(_paths(run, i)[3].read_text(encoding="utf-8"))["selfplay"]
                        for i in range(max(1, round_number - 2), round_number)
                    ]
                    weight, weight_decision = guarded_heuristic_weight(
                        config.heuristic_weight, config.heuristic_fade_rounds, history,
                    )
                else:
                    weight = heuristic_weight_for_round(
                        config.heuristic_weight, config.heuristic_fade_rounds, round_number,
                    )
                    weight_decision = "fixed_schedule" if config.heuristic_weight else "disabled"
                graph = None
                if config.inference_backend == "cuda-graph":
                    graph = CudaGraphEvaluator(model, amp, max_batch=min(config.games, config.parallel),
                                               bf16_weights=config.inference_weights == "bf16")

                def evaluate(planes, scalars, distances):
                    if graph is None:
                        with torch.autocast(device.type, dtype=amp, enabled=amp is not None):
                            logits, value = model.predict_live(planes, scalars, distances)
                    else:
                        logits, value = graph.run_prepared(len(planes))
                    return logits, mix_path_value(planes, value, weight) if weight else value

                if progress:
                    progress("round_start", round=round_number, games=config.games, simulations=config.simulations,
                             device=str(device), precision=str(amp or torch.float32),
                             inference_backend=config.inference_backend, heuristic_weight=weight)
                if device.type == "cuda":
                    torch.cuda.reset_peak_memory_stats(device)
                try:
                    replay, selfplay = collect_selfplay(
                        evaluate, config, seed=int(rng.integers(0, 2**63)), progress=progress,
                        buffers=graph.prepare if graph else None,
                    )
                    selfplay.update({
                        "inference_backend": config.inference_backend, "heuristic_weight": weight,
                        "heuristic_decision": weight_decision,
                        "inference_weights": config.inference_weights,
                        "graph_snapshot_seconds": graph.snapshot_seconds if graph else 0.0,
                        "graph_captures": graph.captures if graph else 0,
                        "graph_capture_seconds": graph.capture_seconds if graph else 0.0,
                        "graph_padded_rows": graph.padded_rows if graph else 0,
                        "cuda_peak_allocated_bytes": torch.cuda.max_memory_allocated(device)
                        if device.type == "cuda" else None,
                    })
                finally:
                    if graph is not None:
                        graph.close()
                        graph = None
                before = time.perf_counter()
                save_replay(shard, replay)
                window.open([_paths(run, i)[2] for i in range(max(1, round_number - config.replay_rounds + 1),
                                                               round_number + 1)])
                replay_seconds = time.perf_counter() - before
                updates = _updates_for_round(config, len(replay))
                training = _train(model, optimizer, scaler, window, encoder, rng, config, device, amp, updates)
                training["samples_per_fresh_position"] = updates * config.batch_size / len(replay)
                metrics = {
                    "round": round_number, "optimizer_steps": total_steps + training["steps"],
                    "device": str(device), "device_name": torch.cuda.get_device_name(device) if device.type == "cuda" else "CPU",
                    "precision": str(amp or torch.float32), "selfplay": selfplay, "training": training,
                    "replay_seconds": replay_seconds, "seconds_before_checkpoint": time.perf_counter() - began,
                }
                save_round(round_number, metrics)
            total_steps = metrics["optimizer_steps"]
            before = time.perf_counter()

            def arena_progress(data):
                if progress:
                    progress("arena_progress", round=round_number, **data)

            verdict = arena.run_round(round_number, weights, device=str(device), progress=arena_progress)
            metrics.update({
                "arena": {key: verdict[key] for key in ("status", "next_round", "gate", "champion_after")
                          if key in verdict},
                "champion_checkpoint": str(arena.champion_path()),
                "arena_seconds": time.perf_counter() - before, "recovered_checkpoint": recovered,
                "seconds": time.perf_counter() - began,
            })
            write_json(metrics_path, metrics)
            write_json(state_path, {"round": round_number})
            reports.append(metrics)
            if progress:
                progress("round_complete", round=round_number, seconds=round(metrics["seconds"], 2),
                         optimizer_steps=total_steps, arena=verdict["status"], report=str(metrics_path))
        return reports


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", type=Path, required=True)
    parser.add_argument("--rounds", type=int, default=1, help="number of additional rounds")
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--device", default="auto")
    parser.add_argument("--arena-book", type=Path)
    arena_keys = ("simulations", "parallel", "search_workers", "inference_backend", "inference_weights")
    for key in arena_keys:
        parser.add_argument("--arena-" + key.replace("_", "-"), type=type(getattr(ArenaConfig(), key)))
    defaults = asdict(TrainConfig())
    for key, value in defaults.items():
        parser.add_argument("--" + key.replace("_", "-"), type=type(value), default=None,
                            help=f"default for a new run: {value}")
    args = parser.parse_args()
    overrides = {key: getattr(args, key) for key in defaults if getattr(args, key) is not None}
    arena_options = {key: getattr(args, "arena_" + key) for key in arena_keys
                     if getattr(args, "arena_" + key) is not None}

    def log(event, **data):
        print(json.dumps({"event": event, **data}, ensure_ascii=False), file=sys.stderr, flush=True)

    reports = run_training(args.run, rounds=args.rounds, config=overrides, resume=args.resume,
                           device=args.device, arena_options=arena_options, book_path=args.arena_book, progress=log)
    last = reports[-1]
    print(json.dumps({"round": last["round"], "seconds": last["seconds"], "arena": last["arena"]["status"],
                      "champion_checkpoint": last["champion_checkpoint"]}, ensure_ascii=False))


if __name__ == "__main__":
    main()
