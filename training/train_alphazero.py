"""Generate one AlphaZero self-play round and fine-tune a GomokuNet checkpoint."""

import argparse
import json
import math
import random
import sys
import time
from collections import Counter
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path

import numpy as np
import torch

from ming_gomoku import WEIGHTS
from ming_gomoku._native import Board, Color, SearchConfig, SearchForest
from ming_gomoku.network import NUM_ACTIONS
from training.arena import choose_champion, load_player, read_book, run_gate, write_json
from training.train_supervised import log, loss_and_stats, metrics, prepare_batch, save_atomic, symmetry_table


DEFAULT_WEIGHTS = WEIGHTS
CENTER = NUM_ACTIONS // 2


def amp_dtype_for(device, precision):
    if device.type != "cuda":
        if precision not in ("auto", "fp32"):
            raise ValueError("FP16 and BF16 training require CUDA")
        return None
    if precision == "fp32":
        return None
    if precision == "fp16":
        return torch.float16
    if torch.cuda.is_bf16_supported(including_emulation=False):
        return torch.bfloat16
    if precision == "bf16":
        raise ValueError("This GPU does not support native BF16. Select --precision fp16 or fp32.")
    return torch.float16


@dataclass
class Game:
    number: int
    moves: list[int] = field(default_factory=lambda: [CENTER])
    positions: list[tuple[np.ndarray, np.ndarray]] = field(default_factory=list)
    black_result: int | None = None


def collect_games(evaluate, *, games, parallel, simulations, workers, seed, progress=None):
    slots = min(games, parallel)
    config = SearchConfig()
    config.solve_tree = config.skip_forced = True
    opening = Board()
    opening.play(CENTER)
    forest = SearchForest.from_boards([opening] * slots, workers=workers, seed=seed, config=config)
    active = {slot: Game(slot + 1) for slot in range(slots)}
    finished = []
    next_game = slots + 1
    counters = Counter()
    search_seconds = 0.0
    rounds = 0
    start = time.perf_counter()
    while active:
        before = time.perf_counter()
        report = forest.search(evaluate, simulations=simulations, self_play=True)
        search_seconds += time.perf_counter() - before
        rounds += 1
        for counter in ("network_rows", "batches", "proof_backups", "forced_skips"):
            counters[counter] += report[counter]

        actions = [None] * slots
        for slot, game in active.items():
            board = forest.root(slot)
            policy = report["policy"][slot].copy()
            if report["solved"][slot] and report["values"][slot] <= 0:
                policy.fill(0)
            action = int(report["actions"][slot])
            if not board.is_legal(action):
                raise RuntimeError(f"Search returned an illegal action in game {game.number}")
            game.positions.append((board.encode().reshape(2, NUM_ACTIONS), policy))
            game.moves.append(action)
            actions[slot] = action
        forest.advance(actions)

        replacements = []
        for slot in tuple(active):
            outcome = forest.root(slot).outcome_for(Color.BLACK)
            if outcome is None:
                continue
            game = active.pop(slot)
            game.black_result = outcome
            finished.append(game)
            if next_game <= games:
                active[slot] = Game(next_game)
                next_game += 1
                replacements.append(slot)
        if replacements:
            forest.replace(replacements, [opening] * len(replacements), seed=seed + next_game)
            counters["slot_refills"] += len(replacements)
        if progress and (rounds % 25 == 0 or not active):
            progress("self_play_progress", completed=len(finished), active=len(active),
                     search_rounds=rounds, elapsed_seconds=round(time.perf_counter() - start, 2))

    return finished, {
        "seconds": time.perf_counter() - start,
        "search_seconds": search_seconds,
        "positions": sum(len(game.positions) for game in finished),
        "peak_active_games": slots,
        "slot_refills": counters["slot_refills"],
        **{name: counters[name] for name in ("network_rows", "batches", "proof_backups", "forced_skips")},
    }


def split_games(games, rng):
    order = rng.permutation(len(games))
    held_out = max(1, len(games) // 6)
    return [games[i] for i in order[held_out:]], [games[i] for i in order[:held_out]]


def replay_batch(games, max_positions, rng):
    states, policies, outcomes = [], [], []
    outcome_index = {1: 0, -1: 1, 0: 2}
    for game in games:
        indices = range(len(game.positions))
        if max_positions is not None and len(indices) > max_positions:
            indices = sorted(rng.choice(len(indices), max_positions, replace=False))
        for index in indices:
            state, policy = game.positions[index]
            # The first recorded position is white to move, after the scripted H8.
            result = -game.black_result if index % 2 == 0 else game.black_result
            states.append(state)
            policies.append(policy)
            outcomes.append(outcome_index[result])
    return (torch.from_numpy(np.stack(states)), torch.from_numpy(np.stack(policies)),
            torch.nn.functional.one_hot(torch.tensor(outcomes), num_classes=3).float())


@torch.inference_mode()
def evaluate_replay(model, data, device, amp_dtype, batch_size):
    model.eval()
    totals = torch.zeros(4, device=device)
    log_probs = []
    rows = len(data[0])
    for start in range(0, rows, batch_size):
        states, policy, wld = prepare_batch(tuple(x[start:start + batch_size] for x in data), device, None)
        with torch.autocast(device.type, dtype=amp_dtype, enabled=amp_dtype is not None):
            output = model(states)
        _, stats = loss_and_stats(output, states, policy, wld)
        totals += stats
        occupied = states.ne(0).any(dim=1).flatten(1)
        log_probs.append(output.logits.float().log_softmax(dim=1).masked_fill(occupied, 0).cpu())
    return metrics(totals, rows), torch.cat(log_probs)


def train_epoch(model, data, device, amp_dtype, args, on_step=None):
    heads = list(model.policy.parameters()) + list(model.outcome.parameters())
    head_ids = {id(parameter) for parameter in heads}
    trunk = [parameter for parameter in model.parameters() if id(parameter) not in head_ids]
    optimizer = torch.optim.AdamW(
        [{"params": trunk, "lr": args.trunk_lr}, {"params": heads, "lr": args.head_lr}],
        weight_decay=0.015, fused=device.type == "cuda",
    )
    scaler = torch.amp.GradScaler("cuda", init_scale=1024.0, enabled=amp_dtype == torch.float16)
    symmetry = symmetry_table(device)
    model.train()
    totals = torch.zeros(4, device=device)
    rows = len(data[0])
    steps = 0
    overflow_retries = 0
    grad_norms = []
    for indices in torch.randperm(rows).split(args.batch_size):
        states, policy, wld = prepare_batch(tuple(x[indices] for x in data), device, symmetry)
        for _ in range(8):
            optimizer.zero_grad(set_to_none=True)
            with torch.autocast(device.type, dtype=amp_dtype, enabled=amp_dtype is not None):
                output = model(states)
            loss, stats = loss_and_stats(output, states, policy, wld)
            scaler.scale(loss).backward()
            scaler.unscale_(optimizer)
            norm = torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0,
                                                  error_if_nonfinite=not scaler.is_enabled())
            scale = scaler.get_scale()
            scaler.step(optimizer)
            scaler.update()
            if scaler.get_scale() >= scale:
                break
            overflow_retries += 1
        else:
            raise FloatingPointError("FP16 gradients still overflow after eight loss scale reductions")
        totals += stats
        grad_norms.append(norm.detach())
        steps += 1
        if on_step is not None:
            on_step(steps)
    return {**metrics(totals, rows), "steps": steps, "rows": rows, "overflow_retries": overflow_retries,
            "max_gradient_norm_before_clip": float(torch.stack(grad_norms).max().item())}


@contextmanager
def lock_arena_state(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    lock = path.with_suffix(path.suffix + ".lock")
    # Exclusive creation serializes training rounds that share a champion pointer.
    with lock.open("x", encoding="utf-8"):
        pass
    try:
        yield
    finally:
        lock.unlink()


def load_arena_state(args):
    openings, digest = read_book(args.arena_book)
    if not 0 < args.arena_screen_pairs <= args.arena_final_pairs <= len(openings):
        raise ValueError(f"Arena requests {args.arena_final_pairs} pairs from a book with {len(openings)} openings")
    config = {
        "book_sha256": digest, "every_steps": args.arena_every_steps,
        "screen_pairs": args.arena_screen_pairs, "final_pairs": args.arena_final_pairs,
        "simulations": args.arena_simulations,
    }
    if args.arena_state.is_file():
        state = json.loads(args.arena_state.read_text(encoding="utf-8"))
        if state["config"] != config:
            raise ValueError("Arena book or gate settings differ from the saved state")
        return openings, state
    initial = str(args.weights.resolve())
    return openings, {"config": config, "step": 0, "champion_step": 0,
                      "champion": initial, "learner": initial, "last_match": None}


def arena_due(start_step, end_step, interval):
    return end_step // interval > start_step // interval


def advance_arena(args, openings, state, model, device, amp_dtype, candidate_path, updates, seed):
    next_step = state["step"] + updates
    state_update = {**state, "step": next_step, "learner": str(candidate_path.resolve())}
    if not arena_due(state["step"], next_step, args.arena_every_steps):
        return state_update, None

    order = list(openings)
    random.Random(seed + next_step).shuffle(order)
    incumbent_path = Path(state["champion"])
    incumbent = load_player(incumbent_path, device)
    log("arena_start", step=next_step, incumbent=state["champion"], candidate=state_update["learner"])
    with torch.autocast(device.type, dtype=amp_dtype, enabled=amp_dtype is not None):
        result = run_gate(
            order, (model.eval(), incumbent), simulations=args.arena_simulations,
            screen_pairs=args.arena_screen_pairs, final_pairs=args.arena_final_pairs,
            parallel=args.parallel, workers=args.workers, seed=seed, progress=log,
        )
    champion = choose_champion(incumbent_path, candidate_path.resolve(), result["gate"])
    result.update(step=next_step, incumbent_weights=str(incumbent_path),
                  candidate_weights=state_update["learner"], best_weights=str(champion),
                  book_sha256=state["config"]["book_sha256"])
    report_path = args.run / f"arena-step-{next_step:08d}.json"
    write_json(report_path, result)
    state_update.update(champion=str(champion), last_match=str(report_path.resolve()))
    if result["gate"]["promote"]:
        state_update["champion_step"] = next_step
    log("arena_complete", step=next_step, seconds=result["seconds"], **result["gate"])
    return state_update, result["gate"]


def run_round(args, arena=None):
    start = time.perf_counter()
    device = torch.device(args.device or ("cuda" if torch.cuda.is_available() else "cpu"))
    amp_dtype = amp_dtype_for(device, args.precision)
    precision = {None: "float32", torch.float16: "fp16", torch.bfloat16: "bf16"}[amp_dtype]
    args.run.mkdir(parents=True, exist_ok=False)
    torch.set_num_threads(args.workers)
    openings, state = arena if arena else (None, None)
    seed = (args.seed + (state["step"] if state else 0)) % 2**32
    torch.manual_seed(seed)
    rng = np.random.default_rng(seed)
    learner_path = Path(state["learner"]) if state else args.weights.resolve()
    self_play_path = Path(state["champion"]) if state else learner_path
    model = load_player(self_play_path, device)
    device_name = torch.cuda.get_device_name(device) if device.type == "cuda" else str(device)
    timings = {"initialize": time.perf_counter() - start}
    log("start", device=device_name, games=args.games, parallel=args.parallel, precision=precision,
        simulations=args.simulations, weights=str(self_play_path), run=str(args.run))

    with torch.autocast(device.type, dtype=amp_dtype, enabled=amp_dtype is not None):
        games, collection = collect_games(model, games=args.games, parallel=args.parallel,
                                          simulations=args.simulations, workers=args.workers,
                                          seed=seed, progress=log)
    timings["self_play"] = collection["seconds"]
    log("self_play_complete", **collection)

    before = time.perf_counter()
    if learner_path != self_play_path:
        model = load_player(learner_path, device)
    training_games, validation_games = split_games(games, rng)
    training = replay_batch(training_games, args.positions_per_game, rng)
    validation = replay_batch(validation_games, args.positions_per_game, rng)
    timings["prepare_replay"] = time.perf_counter() - before
    before = time.perf_counter()
    baseline, baseline_logp = evaluate_replay(model, validation, device, amp_dtype, args.batch_size)
    timings["validate_before"] = time.perf_counter() - before
    start_step = state["step"] if arena else 0
    checkpoints = []
    snapshot_seconds = 0.0

    def snapshot(local_step):
        nonlocal snapshot_seconds
        step = start_step + local_step
        if step % args.arena_every_steps:
            return
        before = time.perf_counter()
        path = args.run / f"weights-step-{step:08d}.pt"
        save_atomic({key: value.cpu() for key, value in model.state_dict().items()}, path)
        checkpoints.append((step, path))
        snapshot_seconds += time.perf_counter() - before

    before = time.perf_counter()
    trained = train_epoch(model, training, device, amp_dtype, args, on_step=snapshot if arena else None)
    timings["fine_tune"] = time.perf_counter() - before - snapshot_seconds
    trained["rows_per_second"] = trained["rows"] / timings["fine_tune"]
    log("fine_tune_complete", seconds=timings["fine_tune"], **trained)

    before = time.perf_counter()
    candidate, candidate_logp = evaluate_replay(model, validation, device, amp_dtype, args.batch_size)
    kl = (baseline_logp.exp() * (baseline_logp - candidate_logp)).sum(dim=1).clamp_min(0)
    drift = {
        "mean": kl.mean().item(),
        "p95": kl.quantile(0.95).item(),
        "threshold": args.kl_limit,
    }
    drift["within_limit"] = drift["mean"] <= drift["threshold"]
    timings["validate_after"] = time.perf_counter() - before
    before = time.perf_counter()
    weights = args.run / "weights.pt"
    save_atomic({key: value.cpu() for key, value in model.state_dict().items()}, weights)
    timings["save_weights"] = time.perf_counter() - before
    matches = []
    if arena:
        timings["save_arena_checkpoints"] = snapshot_seconds
        before = time.perf_counter()
        final_step = start_step + trained["steps"]
        for step, path in checkpoints:
            player = model if step == final_step else load_player(path, device)
            state, gate = advance_arena(args, openings, state, player, device, amp_dtype, path,
                                        step - state["step"], seed)
            matches.append({"step": step, "gate": gate, "report": state["last_match"]})
        state.update(step=final_step, learner=str(weights.resolve()))
        timings["arena"] = time.perf_counter() - before
    timings["total"] = time.perf_counter() - start
    result = {
        "initial_weights": str(learner_path),
        "self_play_weights": str(self_play_path),
        "candidate_weights": str(weights.resolve()),
        "device": device_name, "precision": precision, "seed": seed,
        "config": {
            "games": args.games, "parallel": args.parallel, "simulations": args.simulations,
            "batch_size": args.batch_size, "workers": args.workers,
            "trunk_lr": args.trunk_lr, "head_lr": args.head_lr,
            "positions_per_game": args.positions_per_game, "epochs": 1,
        },
        "seconds": timings, "self_play": collection, "training": trained, "policy_kl_nats": drift,
        "validation": {"before": baseline, "after": candidate, "rows": len(validation[0]),
                       "games": [g.number for g in validation_games]},
        "outcomes_for_black": {str(k): v for k, v in Counter(g.black_result for g in games).items()},
        "games": [{"id": g.number, "moves": g.moves, "black_result": g.black_result}
                  for g in sorted(games, key=lambda g: g.number)],
    }
    report_path = args.run / "metrics.json"
    if arena:
        result["arena"] = {"step": state["step"], "champion_step": state["champion_step"],
                           "champion": state["champion"], "matches": matches}
    write_json(report_path, result)
    if arena:
        write_json(args.arena_state, state)
    log("complete", seconds=timings, policy_kl_nats=drift, report=str(report_path))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--weights", type=Path, default=DEFAULT_WEIGHTS)
    parser.add_argument("--run", type=Path, required=True, help="New output directory for this round")
    parser.add_argument("--games", type=int, default=24)
    parser.add_argument("--parallel", type=int, default=24)
    parser.add_argument("--simulations", type=int, default=64)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--batch-size", type=int, default=256)
    parser.add_argument("--positions-per-game", type=int, default=64)
    parser.add_argument("--trunk-lr", type=float, default=1e-5)
    parser.add_argument("--head-lr", type=float, default=3e-5)
    parser.add_argument("--kl-limit", type=float, default=0.02)
    parser.add_argument("--seed", type=int, default=2026)
    parser.add_argument("--device", help="Defaults to CUDA when available")
    parser.add_argument("--precision", choices=("auto", "fp32", "fp16", "bf16"), default="auto")
    parser.add_argument("--arena-state", type=Path, help="Persistent learner and champion pointer shared by training rounds")
    parser.add_argument("--arena-book", type=Path)
    parser.add_argument("--arena-every-steps", type=int, default=100)
    parser.add_argument("--arena-screen-pairs", type=int, default=24)
    parser.add_argument("--arena-final-pairs", type=int, default=48)
    parser.add_argument("--arena-simulations", type=int, default=64)
    args = parser.parse_args()
    if args.games < 2 or min(args.parallel, args.workers, args.batch_size, args.positions_per_game) < 1:
        parser.error("at least two finished games and positive limits are required")
    if not 1 <= args.simulations <= 64 or not 0 <= args.seed < 2**32:
        parser.error("simulations must be in [1, 64] and seed in [0, 2**32)")
    if not all(math.isfinite(x) and x > 0 for x in (args.trunk_lr, args.head_lr, args.kl_limit)):
        parser.error("learning rates and the KL limit must be finite and positive")
    if bool(args.arena_state) != bool(args.arena_book):
        parser.error("--arena-state and --arena-book must be used together")
    if args.arena_state and (args.arena_every_steps < 1 or not 1 <= args.arena_simulations <= 64):
        parser.error("arena step interval must be positive and simulations must be in [1, 64]")
    if args.arena_state and args.run.resolve() in args.arena_state.resolve().parents:
        parser.error("arena state must be outside the output directory for this round")
    if not (args.arena_state and args.arena_state.is_file()) and not args.weights.is_file():
        parser.error(f"weights not found: {args.weights}")
    if args.run.exists():
        parser.error(f"run directory already exists: {args.run}")
    if args.arena_state:
        with lock_arena_state(args.arena_state):
            run_round(args, load_arena_state(args))
    else:
        run_round(args)


if __name__ == "__main__":
    main()
