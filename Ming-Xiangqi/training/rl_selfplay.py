"""Gumbel self-play reinforcement learning loop on the C++ engine.

Each generation:
  1. self-play with the current weights until ``--samples-per-gen`` positions finish
     (pools persist across generations, so no game is cut short and the GPU stays busy);
  2. train on a replay window of recent self-play mixed with streamed Px0Data
     (policy: Gumbel improved policy over legal moves; value: mix of game result and root search WDL);
  3. export ``gen_XXXX.safetensors``, hot-swap the self-play network, and every ``--eval-every``
     generations play a paired arena match against the previous evaluated checkpoint.

Resume with the same ``--run`` directory.
"""

import argparse
from collections import Counter
from contextlib import ExitStack
from dataclasses import asdict
import hashlib
import json
import math
from pathlib import Path
import random
import re
import sys
from time import perf_counter

import numpy as np
import torch
from torch.nn import functional as F
from safetensors import safe_open
from safetensors.torch import load_file

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # repository root

from benchmarks.arena import load_openings, play_match, summarize  # noqa: E402
from ming_xiangqi import batched as xe  # noqa: E402
from ming_xiangqi.network import (ACTION_COUNT, DEFAULT_WEIGHTS, Batch, ModelConfig,  # noqa: E402
                                  export_weights, initialize_model, mirror_indices)
from training.px0data import stream_batches  # noqa: E402
from training.train_stream import atomic_json  # noqa: E402

DATA = Path("data")
ARCHIVE = DATA / "px0data-v727.zip"
DPXQ = DATA / "cglemon-dpxq-99813.pgns"
ICCS = re.compile(r"\b([A-I][0-9])-([A-I][0-9])\b")
# Literal game header used by the CGLemon PGN files.
PGN_GAME_TAG = '[Game "Chinese Chess"]'
SAMPLE_KEYS = ("pieces", "rules", "policy_idx", "policy_prob", "policy_count", "z", "z_known", "root_wdl", "meta")


# ------------------------------------------------------------------ openings

def build_openings(path, source, count, seed, *, max_plies=14, start_fraction=0.1):
    """Random-length prefixes of human games (DPXQ; the arena uses WXF openings)."""
    rng = random.Random(seed)
    blocks = source.read_text(encoding="utf-8-sig", errors="replace").split(PGN_GAME_TAG)[1:]
    rng.shuffle(blocks)
    lines, seen = [], set()
    for block in blocks:
        if len(lines) >= count * (1 - start_fraction):
            break
        if f'[FEN "{xe.START_FEN}"]' not in block or '[Format "ICCS"]' not in block:
            continue
        moves = [(a + b).lower() for a, b in ICCS.findall(block.split('[Format "ICCS"]', 1)[1])]
        moves = moves[:rng.randint(1, max_plies)]
        valid = []
        for move in moves:
            _, _, _, absolute, legal_count = xe.debug_position(valid)
            if legal_count <= 0 or move not in {xe.square_name(a // 90) + xe.square_name(a % 90) for a in absolute}:
                break
            valid.append(move)
        if not valid or xe.debug_position(valid)[4] <= 0:
            continue
        key = " ".join(valid)
        if key not in seen:
            seen.add(key)
            lines.append(key)
    lines += [""] * (count - len(lines))
    rng.shuffle(lines)
    path.write_text("\n".join(line or "-" for line in lines) + "\n", encoding="utf-8")
    return lines


def read_openings(path):
    return [("" if line.strip() == "-" else line.strip()) for line in path.read_text(encoding="utf-8").splitlines()]


# ------------------------------------------------------------------ replay

class Replay:
    """Recent self-play positions on the GPU; holdout games (serial % 20 == 0) kept apart."""

    def __init__(self, capacity, device):
        self.capacity, self.device = capacity, device
        self.shards = []  # (generation, dict of tensors)

    @staticmethod
    def to_tensors(data, device):
        width = max(1, int(data["policy_count"].max(initial=0)))
        return {
            "pieces": torch.from_numpy(data["pieces"]).to(device),
            "rules": torch.from_numpy(data["rules"]).to(device),
            "policy_idx": torch.from_numpy(data["policy_idx"][:, :width].astype(np.int64)).to(device),
            "policy_prob": torch.from_numpy(data["policy_prob"][:, :width].astype(np.float32)).to(device),
            "policy_count": torch.from_numpy(data["policy_count"].astype(np.int64)).to(device),
            "z": torch.from_numpy(data["z"]).to(device),
            "z_known": torch.from_numpy(data["z_known"].astype(bool)).to(device),
            "root_wdl": torch.from_numpy(data["root_wdl"]).to(device),
        }

    def add(self, generation, data):
        tensors = self.to_tensors(data, self.device)
        self.shards.append((generation, tensors))
        while sum(len(s["z"]) for _, s in self.shards) - len(self.shards[0][1]["z"]) >= self.capacity:
            self.shards.pop(0)

    def __len__(self):
        return sum(len(s["z"]) for _, s in self.shards)

    def sample(self, size, generator):
        sizes = torch.tensor([len(s["z"]) for _, s in self.shards])
        picks = torch.randint(int(sizes.sum()), (size,), generator=generator)
        bounds = torch.cumsum(sizes, 0)
        shard_of = torch.searchsorted(bounds, picks, right=True)
        parts = []
        for index in shard_of.unique().tolist():
            local = picks[shard_of == index] - (bounds[index] - sizes[index])
            parts.append(take(self.shards[index][1], local.to(self.device)))
        return {key: torch.cat([p[key] for p in parts]) if key not in ("policy_idx", "policy_prob")
                else pad_cat([p[key] for p in parts]) for key in parts[0]}


def take(data, index):
    return {key: value[index] for key, value in data.items()}


def pad_cat(tensors):
    width = max(t.shape[1] for t in tensors)
    return torch.cat([F.pad(t, (0, width - t.shape[1])) for t in tensors])


def selfplay_batch(data, value_mix):
    """Dense Batch with policy -1 on non-candidates; rows without a policy target are all -1."""
    count = data["policy_count"]
    size, width = data["policy_idx"].shape
    valid = torch.arange(width, device=count.device)[None] < count[:, None]
    index = torch.where(valid, data["policy_idx"], ACTION_COUNT)
    policy = torch.full((size, ACTION_COUNT + 1), -1.0, device=count.device)
    policy.scatter_(1, index, torch.where(valid, data["policy_prob"], -1.0))
    z_known = data["z_known"][:, None]
    outcome = torch.where(z_known, (1 - value_mix) * data["z"] + value_mix * data["root_wdl"], data["root_wdl"])
    return Batch(data["pieces"][:, None], data["rules"][:, 1:2].to(torch.uint8), data["rules"],
                 policy[:, :ACTION_COUNT].contiguous(), outcome)


def weighted_losses(policy_logits, value_logits, batch):
    candidates = batch.policy >= 0
    has_policy = candidates.any(dim=1)
    logits = policy_logits.float().masked_fill(~candidates, -1.0e9)
    policy_ce = -(F.log_softmax(logits, dim=1) * batch.policy.clamp_min(0)).sum(dim=1)
    value_ce = -(F.log_softmax(value_logits.float(), dim=1) * batch.outcome).sum(dim=1)
    policy_loss = (policy_ce * has_policy).sum() / has_policy.sum().clamp_min(1)
    return policy_loss, value_ce.mean(), policy_ce, value_ce, has_policy


@torch.inference_mode()
def evaluate_batches(model, batches):
    model.eval()
    totals = Counter()
    for batch in batches:
        with torch.autocast("cuda", dtype=torch.bfloat16):
            policy, value = model(batch)
        _, _, policy_ce, value_ce, has_policy = weighted_losses(policy, value, batch)
        totals["policy_ce"] += float((policy_ce * has_policy).sum())
        totals["policy_rows"] += int(has_policy.sum())
        totals["value_ce"] += float(value_ce.sum())
        totals["rows"] += len(value_ce)
    model.train()
    return {"policy_ce": totals["policy_ce"] / max(1, totals["policy_rows"]),
            "value_ce": totals["value_ce"] / max(1, totals["rows"]), "positions": totals["rows"]}


# ------------------------------------------------------------------ Px0 data

def px0_holdout(args, device):
    cache_path = args.run / "px0_val.npz"
    if cache_path.is_file():
        with np.load(cache_path) as cache:
            columns = [cache[name] for name in ("pieces", "repetitions", "rules", "policy", "outcome")]
    else:
        print("building Px0 holdout cache (one-time)", flush=True)
        parts = []
        with stream_batches(args.archive, split="val", batch_size=4096, positions_per_game=4, buffer_games=256,
                            workers=6, seed=777, skip_games=66000, max_games=1024) as batches:
            for batch in batches:
                parts.append(batch)
        columns = [torch.cat([getattr(b, name) for b in parts]).numpy()
                   for name in ("pieces", "repetitions", "rules", "policy", "outcome")]
        np.savez(cache_path, **dict(zip(("pieces", "repetitions", "rules", "policy", "outcome"), columns)))
    full = Batch(*(torch.from_numpy(c).to(device) for c in columns))
    return [full.take(slice(i, i + 1024)) for i in range(0, len(full.policy), 1024)]


class Px0Source:
    """An endless shuffled stream of Px0Data training batches."""

    def __init__(self, args, batch_size, seed):
        self.args, self.batch_size, self.seed = args, batch_size, seed
        self.stack = ExitStack()
        self.batches = None
        self.passes = 0

    def _open(self):
        self.stack.close()
        self.stack = ExitStack()
        self.batches = self.stack.enter_context(stream_batches(
            self.args.archive, split="train", batch_size=self.batch_size, positions_per_game=12,
            buffer_games=256, workers=6, seed=self.seed + self.passes))
        self.passes += 1

    def next(self):
        if self.batches is None:
            self._open()
        batch = next(self.batches, None)
        while batch is None or len(batch.policy) < self.batch_size:
            self._open()
            batch = next(self.batches, None)
        return batch

    def close(self):
        self.stack.close()


# ------------------------------------------------------------------ main loop

def selfplay_player(args):
    return dict(algorithm=xe.GUMBEL, sims=args.sims, sims_fast=args.sims_fast, p_full=args.p_full,
                gumbel_m=args.gumbel_m, gumbel_noise=1, gumbel_interior=0, gumbel_c_scale=args.gumbel_c_scale,
                fpu_reduction=0.3, fpu_reduction_root=0.3, tree_reuse=1, mate_nodes=args.mate_nodes, mate_depth=7)


def game_stats(records):
    causes = Counter(r["cause"] for r in records)
    results = Counter("none" if r["red_value"] is None else str(r["red_value"]) for r in records)
    disabled = [r for r in records if r["resign_disabled"] and r["would_resign_ply"] >= 0]
    false_resign = sum(r["red_value"] != r["would_resign_red_value"] for r in disabled)
    return {"games": len(records), "causes": dict(causes), "red_results": dict(results),
            "mean_plies": float(np.mean([r["plies"] for r in records])) if records else 0.0,
            "resign_checked_games": len(disabled),
            "resign_false_positive_rate": false_resign / len(disabled) if disabled else None}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", type=Path, required=True)
    parser.add_argument("--initialize-from", type=Path, default=DEFAULT_WEIGHTS)
    parser.add_argument("--archive", type=Path, default=ARCHIVE)
    parser.add_argument("--openings-source", type=Path, default=DPXQ, help="CGLemon DPXQ ICCS PGN file")
    parser.add_argument("--generations", type=int, default=20)
    parser.add_argument("--samples-per-gen", type=int, default=100_000)
    parser.add_argument("--replay", type=int, default=500_000)
    parser.add_argument("--reuse", type=float, default=4.0, help="Self-play exposures per new sample")
    parser.add_argument("--sp-batch", type=int, default=768)
    parser.add_argument("--px0-batch", type=int, default=256, help="Px0Data rows per step (0 disables)")
    parser.add_argument("--lr", type=float, default=5e-5)
    parser.add_argument("--warmup-steps", type=int, default=200)
    parser.add_argument("--value-mix", type=float, default=0.5, help="Weight of root search WDL in value targets")
    parser.add_argument("--sims", type=int, default=128)
    parser.add_argument("--sims-fast", type=int, default=32)
    parser.add_argument("--p-full", type=float, default=0.25)
    parser.add_argument("--gumbel-m", type=int, default=16)
    parser.add_argument("--gumbel-c-scale", type=float, default=0.1)
    parser.add_argument("--mate-nodes", type=int, default=640)
    parser.add_argument("--max-plies", type=int, default=300)
    parser.add_argument("--resign", type=float, default=-0.9)
    parser.add_argument("--resign-plies", type=int, default=3)
    parser.add_argument("--resign-disable", type=float, default=0.1)
    parser.add_argument("--pools", type=int, default=2)
    parser.add_argument("--concurrent", type=int, default=256)
    parser.add_argument("--leaves", type=int, default=4)
    parser.add_argument("--threads", type=int, default=16)
    parser.add_argument("--eval-every", type=int, default=2)
    parser.add_argument("--eval-openings", type=int, default=64)
    parser.add_argument("--eval-sims", type=int, default=128)
    parser.add_argument("--seed", type=int, default=20261201)
    args = parser.parse_args()

    torch.set_num_threads(4)
    device = torch.device("cuda")
    run = args.run
    run.mkdir(parents=True, exist_ok=True)
    state_path = run / "state.pt"
    report_path = run / "report.json"
    openings_path = run / "openings.txt"
    openings = read_openings(openings_path) if openings_path.is_file() else build_openings(openings_path, args.openings_source, 20000, args.seed)
    report = json.loads(report_path.read_text(encoding="utf-8")) if report_path.is_file() else {
        "config": {k: str(v) if isinstance(v, Path) else v for k, v in vars(args).items()},
        "initial_weights_sha256": hashlib.sha256(args.initialize_from.read_bytes()).hexdigest(),
        "generations": []}

    with safe_open(args.initialize_from, framework="pt", device="cpu") as source:
        config = ModelConfig(**json.loads(source.metadata()["config"]))
    model = initialize_model(config, args.seed, args.initialize_from).to(device).train()
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=0.01)
    generation, steps = 0, 0
    current = args.initialize_from
    best = {"path": str(args.initialize_from), "elo": 0.0}
    if state_path.is_file():
        state = torch.load(state_path, map_location=device, weights_only=False)
        model.load_state_dict(state["model"])
        optimizer.load_state_dict(state["optimizer"])
        generation, steps, best = state["generation"], state["steps"], state["best"]
        current = run / f"gen_{generation:04d}.safetensors"
        print(f"resumed at generation {generation}", flush=True)

    replay = Replay(args.replay, device)
    for shard in sorted(run.glob("selfplay_*.npz"))[-math.ceil(args.replay / args.samples_per_gen) - 1:]:
        with np.load(shard) as data:
            train_rows = (data["meta"][:, 0] % 20) != 0
            replay.add(int(shard.stem.split("_")[1]), {k: data[k][train_rows] for k in SAMPLE_KEYS})
    holdout = px0_holdout(args, device)
    px0 = Px0Source(args, args.px0_batch, args.seed) if args.px0_batch else None
    squares, actions = mirror_indices(device)
    generator = torch.Generator().manual_seed(args.seed + generation)
    mirrors = torch.Generator(device=device).manual_seed(args.seed + 1 + generation)

    player = selfplay_player(args)
    rows = args.concurrent * args.leaves
    network = xe.Network(current, rows, weights_dtype=torch.bfloat16)
    pools = [xe.Pool(xe.pool_config([player], mode=0, concurrent=args.concurrent, total_games=0,
                                    leaves_per_game=args.leaves, max_plies=args.max_plies,
                                    resign_threshold=args.resign, resign_plies=args.resign_plies,
                                    resign_disable_frac=args.resign_disable, threads=args.threads,
                                    seed=args.seed * 31 + generation * 7 + i), openings)
             for i in range(args.pools)]

    try:
        while generation < args.generations:
            generation += 1
            gen_report = {"generation": generation, "weights_in": str(current)}
            # ---------------- self-play
            collected, records = [], []
            count = [0]
            began = perf_counter()
            base = {k: sum(p.stats()[k] for p in pools) for k in ("moves", "simulations", "evaluations")}

            def drain():
                for pool in pools:
                    data = pool.drain_samples()
                    if len(data["z"]):
                        collected.append(data)
                        count[0] += len(data["z"])
                    records.extend(pool.drain_records())

            def tick(elapsed, _stats):
                drain()
                print(f"gen {generation} self-play {elapsed:6.1f}s samples {count[0]}/{args.samples_per_gen} "
                      f"games {len(records)}", flush=True)

            for pool in pools:
                pool.pending = None
            xe.drive(pools, {0: network}, on_tick=tick, tick_seconds=5,
                     stop=lambda: (drain() or count[0] >= args.samples_per_gen))
            drain()
            seconds = perf_counter() - began
            totals = {k: sum(p.stats()[k] for p in pools) - base[k] for k in base}
            data = {k: np.concatenate([d[k] for d in collected]) for k in SAMPLE_KEYS}
            np.savez(run / f"selfplay_{generation:04d}.npz", **data)
            with (run / f"games_{generation:04d}.jsonl").open("w", encoding="utf-8") as log:
                for record in records:
                    log.write(json.dumps(record, separators=(",", ":")) + "\n")
            holdout_rows = (data["meta"][:, 0] % 20) == 0
            replay.add(generation, {k: v[~holdout_rows] for k, v in data.items()})
            sp_holdout = selfplay_batch(Replay.to_tensors({k: v[holdout_rows] for k, v in data.items()}, device),
                                        args.value_mix)
            gen_report["selfplay"] = {
                "seconds": seconds, "samples": len(data["z"]), "samples_per_s": len(data["z"]) / seconds,
                "moves_per_s": totals["moves"] / seconds, "simulations_per_s": totals["simulations"] / seconds,
                "evaluations_per_s": totals["evaluations"] / seconds,
                "policy_rows": int((data["policy_count"] > 0).sum()), **game_stats(records)}
            print("self-play", json.dumps(gen_report["selfplay"]), flush=True)

            # ---------------- training
            began = perf_counter()
            train_steps = math.ceil(args.reuse * len(data["z"]) / args.sp_batch)
            sp_val_before = evaluate_batches(model, [sp_holdout])
            sums = Counter()
            for _ in range(train_steps):
                batch = selfplay_batch(replay.sample(args.sp_batch, generator), args.value_mix)
                if px0 is not None:
                    other = px0.next().to(device)
                    batch = Batch(*(torch.cat((getattr(batch, f), getattr(other, f).to(getattr(batch, f).dtype)))
                                    for f in ("pieces", "repetitions", "rules", "policy", "outcome")))
                size = len(batch.policy)
                batch = batch.mirror(torch.rand(size, device=device, generator=mirrors) < 0.5, squares, actions)
                optimizer.param_groups[0]["lr"] = args.lr * min(1.0, (steps + 1) / max(1, args.warmup_steps))
                optimizer.zero_grad(set_to_none=True)
                with torch.autocast("cuda", dtype=torch.bfloat16):
                    policy_logits, value_logits = model(batch)
                policy_loss, value_loss, *_ = weighted_losses(policy_logits, value_logits, batch)
                (policy_loss + value_loss).backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                optimizer.step()
                steps += 1
                sums["policy"] += float(policy_loss)
                sums["value"] += float(value_loss)
            weights = run / f"gen_{generation:04d}.safetensors"
            export_weights(model, config, weights, steps)
            gen_report["train"] = {
                "seconds": perf_counter() - began, "steps": train_steps, "total_steps": steps,
                "replay_positions": len(replay), "mean_policy_loss": sums["policy"] / train_steps,
                "mean_value_loss": sums["value"] / train_steps,
                "selfplay_holdout_before": sp_val_before,
                "selfplay_holdout_after": evaluate_batches(model, [sp_holdout]),
                "px0_holdout": evaluate_batches(model, holdout)}
            print("train", json.dumps(gen_report["train"]), flush=True)
            network.model.load_state_dict(load_file(weights), strict=True)  # in place: graphs stay valid
            current = weights

            # ---------------- evaluation
            if args.eval_every and generation % args.eval_every == 0:
                began = perf_counter()
                eval_openings = load_openings(args.eval_openings)
                eval_player = dict(algorithm=xe.PUCT, sims=args.eval_sims, fpu_reduction=0.3, fpu_reduction_root=0.3)
                previous = xe.Network(best["path"], 2 * args.eval_openings * 4, weights_dtype=torch.bfloat16)
                match, _, _ = play_match({0: network, 1: previous}, [dict(eval_player, net=0), dict(eval_player, net=1)],
                                         eval_openings, max_plies=240, concurrent=256, leaves=4,
                                         threads=args.threads, seed=args.seed + generation)
                del previous
                result = summarize(match, eval_openings)
                result["opponent"] = best["path"]
                result["cumulative_elo"] = best["elo"] + result["elo"]
                result["seconds"] = perf_counter() - began
                gen_report["arena"] = result
                best = {"path": str(weights), "elo": result["cumulative_elo"]}
                print("arena", json.dumps(result), flush=True)

            report["generations"].append(gen_report)
            atomic_json(report_path, report)
            torch.save({"model": model.state_dict(), "optimizer": optimizer.state_dict(), "generation": generation,
                        "steps": steps, "best": best}, state_path)
    finally:
        if px0 is not None:
            px0.close()
        for pool in pools:
            pool.close()


if __name__ == "__main__":
    main()
