"""Stage 1-2: train single-frame / history Transformer variants on a fixed Px0Data sample.

Used for the architecture comparison (run01: three variants from scratch, 3,200 archive blocks,
4 epochs) and its continuation (run02: 10,000 further blocks, 2 epochs, ``--initialize-from``).
"""

import argparse
from dataclasses import asdict
import hashlib
import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))  # repository root
from time import perf_counter

import numpy as np
import torch
from torch import nn
from safetensors import safe_open
from safetensors.torch import load_file, save_file

from ming_xiangqi.network import (MODEL_MAX_BYTES, ModelConfig, XiangqiNet, initialize_model, losses,
                                  mirror_indices)
from training.px0data import load_sample


@torch.inference_mode()
def evaluate(model, data, batch_size, amp):
    model.eval()
    sums = torch.zeros(4, device=data.pieces.device)
    positions = len(data.pieces)
    for start in range(0, positions, batch_size):
        batch = data.take(slice(start, start + batch_size))
        with torch.autocast(data.pieces.device.type, dtype=amp, enabled=data.pieces.is_cuda):
            policy, value = model(batch)
        p, v, masked = losses(policy, value, batch)
        sums += torch.stack((p.sum(), v.sum(),
                             (masked.argmax(dim=1) == batch.policy.argmax(dim=1)).sum(),
                             (value.argmax(dim=1) == batch.outcome.argmax(dim=1)).sum()))
    return dict(zip(("policy_ce", "wdl_ce", "policy_top1", "wdl_accuracy"), (sums / positions).tolist()))


@torch.inference_mode()
def measure_inference(model, data, amp):
    result = {}
    for size, iterations in [(1, 100), (128, 40)]:
        batch = data.take(slice(0, size))
        torch.cuda.synchronize()
        with torch.autocast("cuda", dtype=amp):
            for _ in range(30):
                model(batch)
            torch.cuda.synchronize()
            start = perf_counter()
            for _ in range(iterations):
                model(batch)
            torch.cuda.synchronize()
        elapsed = perf_counter() - start
        result[f"batch_{size}"] = {
            "ms_per_batch": elapsed * 1000 / iterations,
            "positions_per_second": size * iterations / elapsed,
        }
    return result


def train_one(name, cfg, data, args, device):
    model = initialize_model(cfg, args.seed, args.initialize_from).to(device)
    count = sum(p.numel() for p in model.parameters())
    optimizer = torch.optim.AdamW(model.parameters(), lr=3.0e-4, weight_decay=1.0e-2)
    rng = torch.Generator(device=device).manual_seed(args.seed + 1)
    train, val = data["train"], data["val"]
    steps = math.ceil(len(train.pieces) / args.batch_size) * args.epochs
    scheduler = torch.optim.lr_scheduler.OneCycleLR(
        optimizer, max_lr=3.0e-4, total_steps=steps, pct_start=0.08
    )
    device_mirror_squares, mirror_actions = mirror_indices(device)
    amp = torch.bfloat16
    path = args.output / f"{name}.safetensors"
    curves = [dict(epoch=0, **evaluate(model, val, args.batch_size, amp))]
    print(name, count, "parameters, initial:", curves[0], flush=True)
    best, best_epoch = float("inf"), None
    start = perf_counter()
    for epoch in range(1, args.epochs + 1):
        model.train()
        indices = torch.randperm(len(train.pieces), generator=rng, device=device)
        for index in indices.split(args.batch_size):
            mirrored = torch.rand(len(index), generator=rng, device=device) < 0.5
            batch = train.take(index).mirror(mirrored, device_mirror_squares, mirror_actions)
            optimizer.zero_grad(set_to_none=True)
            with torch.autocast("cuda", dtype=amp):
                policy, value = model(batch)
            p, v, _ = losses(policy, value, batch)
            loss = p.mean() + v.mean()
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), max_norm=1)
            optimizer.step()
            scheduler.step()

        current = evaluate(model, val, args.batch_size, amp)
        curves.append(dict(epoch=epoch, **current))
        print(name, "epoch", epoch, current, flush=True)
        score = current["policy_ce"] + current["wdl_ce"]
        if score < best:
            best, best_epoch = score, epoch
            state = {key: tensor.detach().cpu().contiguous() for key, tensor in model.state_dict().items()}
            save_file(state, path, metadata={"config": json.dumps(asdict(cfg)), "epoch": str(epoch)})
    elapsed = perf_counter() - start
    size = path.stat().st_size
    if size > MODEL_MAX_BYTES:
        raise ValueError(f"{path} is {size:,} bytes, above the {MODEL_MAX_BYTES:,}-byte budget")

    with safe_open(path, framework="pt", device="cpu") as artifact:
        restored = XiangqiNet(ModelConfig(**json.loads(artifact.metadata()["config"]))).to(device)
    restored.load_state_dict(load_file(path), strict=True)
    reloaded_metrics = evaluate(restored, val, args.batch_size, amp)
    for key, measured in reloaded_metrics.items():
        expected = curves[best_epoch][key]
        if not math.isclose(measured, expected, abs_tol=2.0e-5):
            raise RuntimeError(f"{name}: export changed {key} from {expected} to {measured}")
    repeated = val.repetitions[:, 0].bool()
    by_repetition = {}
    for group, mask in (("repeated", repeated), ("other", ~repeated)):
        count_in_group = int(mask.sum())
        if count_in_group:
            by_repetition[group] = {"positions": count_in_group,
                                    **evaluate(restored, val.take(mask), args.batch_size, amp)}
    return {
        "config": asdict(cfg), "parameter_count": count, "weight_file": path.name, "bytes": size,
        "best_epoch": best_epoch, "validation": reloaded_metrics, "learning_curve": curves,
        "train_seconds": elapsed, "validation_by_repetition": by_repetition,
        "inference_bf16_forward_only": measure_inference(restored, val, amp),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, default=Path("data/px0data-v727.zip"))
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--games", type=int, default=3200)
    parser.add_argument("--positions-per-game", type=int, default=12)
    parser.add_argument("--epochs", type=int, default=4)
    parser.add_argument("--batch-size", type=int, default=128)
    parser.add_argument("--seed", type=int, default=2026)
    parser.add_argument("--models", nargs="+", choices=("absolute", "relative", "relative_history"),
                        default=("absolute", "relative", "relative_history"))
    parser.add_argument("--skip-games", type=int, default=0)
    parser.add_argument("--sample-stop", type=int, help="Exclusive upper archive block index for spread sampling")
    parser.add_argument("--initialize-from", type=Path, help="Shared starting single-frame checkpoint")
    args = parser.parse_args()
    if args.initialize_from is not None and "absolute" in args.models:
        parser.error("--initialize-from with relative weights requires relative models")
    if min(args.positions_per_game, args.batch_size, args.epochs) <= 0:
        parser.error("Sample, batch and epoch sizes must be positive")
    torch.set_num_threads(4)
    if not torch.cuda.is_available() or not torch.cuda.is_bf16_supported():
        raise RuntimeError("This experiment requires a CUDA GPU with BF16 support")
    device = torch.device("cuda")
    args.output.mkdir(parents=True, exist_ok=False)

    batches, sizes = load_sample(args.archive, args.games, args.positions_per_game, args.seed, device,
                                 skip_games=args.skip_games, sample_stop=args.sample_stop)
    print("GPU:", torch.cuda.get_device_name(), "samples:", sizes, flush=True)
    reference = batches["val"].policy.ge(0).sum(dim=1).float().log().mean().item()
    outcome_prior = batches["train"].outcome.float().mean(dim=0)
    wdl_prior_ce = -(batches["val"].outcome * outcome_prior.clamp_min(1e-8).log()).sum(dim=1).mean().item()
    report = {
        "device": torch.cuda.get_device_name(), "torch": torch.__version__, "seed": args.seed,
        "archive": str(args.archive), "epochs": args.epochs, "batch_size": args.batch_size,
        "sampling": {"archive_games_sampled": args.games, "skip_games": args.skip_games,
                     "sample_stop": args.sample_stop, "max_positions_per_game": args.positions_per_game,
                     "split": "stable filename hash, validation residue 0 modulo 10"},
        "initial_checkpoint": ({"path": str(args.initialize_from),
                                "sha256": hashlib.sha256(args.initialize_from.read_bytes()).hexdigest()}
                               if args.initialize_from else None),
        "samples": sizes, "validation_uniform_candidate_policy_ce": reference,
        "validation_training_prior_wdl_ce": wdl_prior_ce,
        "max_weight_file_bytes": MODEL_MAX_BYTES, "variants": {},
    }
    for name, config in [
        ("absolute", ModelConfig(relative=False, history=False)),
        ("relative", ModelConfig(relative=True, history=False)),
        ("relative_history", ModelConfig(relative=True, history=True)),
    ]:
        if name not in args.models:
            continue
        report["variants"][name] = train_one(name, config, batches, args, device)
        (args.output / "results.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
        print(name, "verified export", report["variants"][name]["bytes"], "bytes", flush=True)


if __name__ == "__main__":
    main()
