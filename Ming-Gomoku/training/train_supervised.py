"""Supervised policy-value distillation from the ModelScope fs15x NPZ shards."""

import argparse
import hashlib
import json
import math
import time
import zipfile
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch
from torch.utils.data import DataLoader, IterableDataset, get_worker_info

from ming_gomoku.network import BOARD_SIZE, NUM_ACTIONS, GomokuNet


@dataclass(frozen=True)
class Shard:
    path: Path
    rows: int


def discover_shards(directory: Path, limit: int = 0) -> list[Shard]:
    shards = []
    for path in sorted(directory.glob("data*.npz"), key=lambda p: int(p.stem[4:])):
        with zipfile.ZipFile(path) as archive, archive.open("policyTargetsNCMove.npy") as meta:
            version = np.lib.format.read_magic(meta)
            if version == (1, 0):
                shape, _, _ = np.lib.format.read_array_header_1_0(meta)
            elif version == (2, 0):
                shape, _, _ = np.lib.format.read_array_header_2_0(meta)
            else:
                raise ValueError(f"Unsupported NPY header {version} in {path}")
        if shape[1:] != (2, NUM_ACTIONS + 1) or shape[0] < 1:
            raise ValueError(f"Unexpected policy shape {shape} in {path}")
        rows = min(shape[0], limit) if limit else shape[0]
        shards.append(Shard(path, rows))
        if limit:
            limit -= rows
            if not limit:
                break
    if not shards:
        raise FileNotFoundError(f"No fs15x shards in {directory}")
    return shards


class Positions(IterableDataset):
    """Each worker reads separate shards and yields already assembled mini-batches."""

    def __init__(self, shards: list[Shard], batch_size: int, seed: int = 0, epoch: int = 0,
                 shuffle: bool = False):
        super().__init__()
        self.shards = shards
        self.batch_size = batch_size
        self.seed = seed
        self.epoch = epoch
        self.shuffle = shuffle

    def __iter__(self):
        order = np.arange(len(self.shards))
        if self.shuffle:
            np.random.default_rng([self.seed, self.epoch]).shuffle(order)
        worker = get_worker_info()
        if worker:
            order = order[worker.id::worker.num_workers]

        for index in order:
            shard = self.shards[index]
            with np.load(shard.path, allow_pickle=False) as source:
                packed = source["binaryInputNCHWPacked"][:shard.rows, 1:3]
                raw_policy = source["policyTargetsNCMove"][:shard.rows, 0, :NUM_ACTIONS].copy()
                outcomes = source["globalTargetsNC"][:shard.rows, :3].copy()
            if (packed.shape != (shard.rows, 2, (NUM_ACTIONS + 7) // 8) or packed.dtype != np.uint8
                    or raw_policy.dtype != np.int16 or outcomes.shape != (shard.rows, 3)):
                raise ValueError(f"Unexpected tensor layout in {shard.path}")
            if raw_policy.min() < 0 or not np.isfinite(outcomes).all() or np.any(outcomes < 0):
                raise ValueError(f"Negative or non-finite label in {shard.path}")
            if np.any(outcomes.sum(axis=1) <= 0):
                raise ValueError(f"Empty outcome label in {shard.path}")
            board = np.unpackbits(packed, axis=2, count=NUM_ACTIONS, bitorder="big")
            rows = np.arange(shard.rows)
            if self.shuffle:
                np.random.default_rng([self.seed, self.epoch, int(index)]).shuffle(rows)
            for start in range(0, shard.rows, self.batch_size):
                selection = rows[start:start + self.batch_size]
                yield (
                    torch.from_numpy(board[selection]),
                    torch.from_numpy(raw_policy[selection]),
                    torch.from_numpy(outcomes[selection]),
                )


def make_loader(shards, args, cuda, epoch=0, shuffle=False):
    workers = min(args.workers, len(shards))
    dataset = Positions(shards, args.batch_size, args.seed, epoch, shuffle)
    options = {"prefetch_factor": 3} if workers else {}
    return DataLoader(dataset, batch_size=None, num_workers=workers, pin_memory=cuda,
                      generator=torch.Generator().manual_seed(args.seed + epoch), **options)


def symmetry_table(device):
    grid = np.arange(NUM_ACTIONS).reshape(BOARD_SIZE, BOARD_SIZE)
    patterns = []
    for k in range(4):
        rotated = np.rot90(grid, k)
        patterns.extend((rotated.ravel(), np.fliplr(rotated).ravel()))
    return torch.as_tensor(np.stack(patterns), device=device)


def prepare_batch(batch, device, symmetries):
    states, policy, outcomes = (array.to(device, non_blocking=True) for array in batch)
    if symmetries is not None:
        transform = torch.randint(8, (states.shape[0],), device=device)
        order = symmetries[transform]
        states = states.gather(2, order[:, None, :].expand(-1, 2, -1))
        policy = policy.gather(1, order)
    states = states.reshape(-1, 2, BOARD_SIZE, BOARD_SIZE).contiguous(memory_format=torch.channels_last)
    return states, policy, outcomes


def soft_targets(states, policy, outcomes):
    occupied = states.ne(0).any(dim=1).flatten(1)
    target_policy = policy.float().masked_fill(occupied, 0)
    weight = target_policy.sum(dim=1, keepdim=True)
    target_policy = target_policy / weight.clamp_min(1)
    target_wld = outcomes.float()
    target_wld = target_wld / target_wld.sum(dim=1, keepdim=True)
    return target_policy, target_wld, weight.squeeze(1) > 0


def loss_and_stats(output, states, policy, outcomes):
    target_policy, target_wld, valid = soft_targets(states, policy, outcomes)
    policy_logp = output.logits.float().log_softmax(dim=1)
    policy_logp = policy_logp.masked_fill(states.ne(0).any(dim=1).flatten(1), 0)
    policy_total = -(target_policy * policy_logp).sum()
    wld_logp = output.outcomes.float().log_softmax(dim=1)
    wld_total = -(target_wld * wld_logp).sum()
    valid_count = valid.sum()
    loss = policy_total / valid_count.clamp_min(1) + wld_total / len(states)
    with torch.no_grad():
        matches = (output.logits.argmax(dim=1) == target_policy.argmax(dim=1)) & valid
        stats = torch.stack((policy_total, wld_total, valid_count, matches.sum())).detach()
    return loss, stats


def metrics(totals, rows):
    policy, wld, valid, matches = totals.tolist()
    if not math.isfinite(policy + wld):
        raise FloatingPointError("Non-finite training or validation loss")
    return {
        "policy_loss": round(policy / max(1, valid), 5),
        "wld_loss": round(wld / max(1, rows), 5),
        "policy_top1": round(matches / max(1, valid), 5),
        "policy_examples": int(valid),
    }


def log(event, **values):
    print(json.dumps({"event": event, "time": time.strftime("%Y-%m-%dT%H:%M:%S%z"), **values}), flush=True)


def save_atomic(value, destination):
    temporary = destination.with_suffix(".tmp")
    torch.save(value, temporary)
    temporary.replace(destination)


def training(run_args):
    args = run_args
    device = torch.device(args.device)
    cuda = device.type == "cuda"
    if cuda and not torch.cuda.is_bf16_supported():
        raise RuntimeError("This CUDA training configuration requires BF16 support")
    torch.set_num_threads(max(1, min(4, torch.get_num_threads())))
    torch.manual_seed(args.seed)
    torch.set_float32_matmul_precision("high")
    train = discover_shards(args.data / "train")
    validation = [] if args.profile_steps else discover_shards(args.data / "val", args.val_rows)
    epoch_rows = sum(shard.rows for shard in train)
    steps_per_epoch = sum(math.ceil(shard.rows / args.batch_size) for shard in train)
    total_steps = args.epochs * steps_per_epoch
    warmup = min(2000, max(1, total_steps // 10))
    signature = hashlib.sha256("\n".join(
        f"{shard.path.name}:{shard.path.stat().st_size}:{shard.rows}" for shard in train
    ).encode()).hexdigest()
    config = {
        "dataset": signature, "batch_size": args.batch_size, "workers": args.workers,
        "seed": args.seed, "epochs": args.epochs, "lr": args.lr,
    }
    model = GomokuNet().to(device=device, memory_format=torch.channels_last)
    optimizer = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=0.015, fused=cuda)
    symmetries = symmetry_table(device)
    epoch_start, batches_done, step, samples = 0, 0, 0, 0
    args.run.mkdir(parents=True, exist_ok=True)
    checkpoint = args.run / "checkpoint.pt"
    if args.resume:
        state = torch.load(checkpoint, map_location="cpu", weights_only=True)
        if state["config"] != config:
            raise ValueError("Dataset or training settings changed since the checkpoint")
        model.load_state_dict(state["model"])
        optimizer.load_state_dict(state["optimizer"])
        torch.set_rng_state(state["cpu_rng"])
        if cuda:
            torch.cuda.set_rng_state(state["cuda_rng"])
        epoch_start, batches_done, step, samples = (state[k] for k in ("epoch", "batches", "step", "samples"))
    elif checkpoint.exists() and not args.profile_steps:
        raise FileExistsError(f"{checkpoint} exists; use --resume or choose another run directory")

    def save(epoch, batches):
        save_atomic({
            "model": model.state_dict(), "optimizer": optimizer.state_dict(), "config": config,
            "epoch": epoch, "batches": batches, "step": step, "samples": samples,
            "cpu_rng": torch.get_rng_state(), "cuda_rng": torch.cuda.get_rng_state() if cuda else None,
        }, checkpoint)

    label = torch.cuda.get_device_name(device) if cuda else str(device)
    log("start", device=label, batch_size=args.batch_size, workers=args.workers, epochs=args.epochs,
        epoch_rows=epoch_rows, steps_per_epoch=steps_per_epoch, val_rows=sum(shard.rows for shard in validation),
        precision="bf16" if cuda else "float32", resumed_at_step=step)
    for epoch in range(epoch_start, args.epochs):
        model.train()
        totals = torch.zeros(4, device=device)
        rows_since_log = 0
        timer = time.perf_counter()
        skip = batches_done if epoch == epoch_start else 0
        for iteration, batch in enumerate(make_loader(train, args, cuda, epoch, shuffle=True), 1):
            if iteration <= skip:
                timer = time.perf_counter()
                continue
            states, policy, outcomes = prepare_batch(batch, device, symmetries)
            if step < warmup:
                multiplier = (step + 1) / warmup
            else:
                phase = (step - warmup) / max(1, total_steps - warmup)
                multiplier = 0.1 + 0.9 * (1 + math.cos(math.pi * phase)) / 2
            optimizer.param_groups[0]["lr"] = args.lr * multiplier
            optimizer.zero_grad(set_to_none=True)
            with torch.autocast(device_type=device.type, dtype=torch.bfloat16, enabled=cuda):
                output = model(states)
            loss, stats = loss_and_stats(output, states, policy, outcomes)
            loss.backward()
            optimizer.step()
            totals += stats
            step += 1
            samples += len(states)
            rows_since_log += len(states)
            profiling_done = args.profile_steps and step >= args.profile_steps
            if step % args.log_every == 0 or iteration == steps_per_epoch or profiling_done:
                values = metrics(totals, rows_since_log)
                elapsed = time.perf_counter() - timer
                speed = rows_since_log / max(1e-9, elapsed)
                log("train", epoch=epoch + 1, step=step, batch=iteration, samples=samples,
                    samples_per_s=round(speed, 1), eta_seconds=round(max(0, args.epochs * epoch_rows - samples) / speed),
                    peak_cuda_gib=round(torch.cuda.max_memory_reserved(device) / 1024**3, 2) if cuda else None,
                    **values)
                totals.zero_()
                rows_since_log = 0
                timer = time.perf_counter()
            if profiling_done:
                log("profile_complete", steps=step)
                return
            if not args.profile_steps and step % args.save_every == 0:
                save(epoch, iteration)

        if args.profile_steps:
            continue
        model.eval()
        totals = torch.zeros(4, device=device)
        rows = 0
        with torch.inference_mode():
            for batch in make_loader(validation, args, cuda):
                states, policy, outcomes = prepare_batch(batch, device, None)
                with torch.autocast(device_type=device.type, dtype=torch.bfloat16, enabled=cuda):
                    output = model(states)
                _, stats = loss_and_stats(output, states, policy, outcomes)
                totals += stats
                rows += len(states)
        log("validation", epoch=epoch + 1, rows=rows, **metrics(totals, rows))
        save_atomic(model.state_dict(), args.run / "weights.pt")
        save(epoch + 1, 0)
    log("complete", steps=step, samples=samples)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", required=True, type=Path, help="fs15x_label28b directory containing train and val")
    parser.add_argument("--run", required=True, type=Path)
    parser.add_argument("--epochs", type=int, default=2)
    parser.add_argument("--batch-size", type=int, default=256)
    parser.add_argument("--workers", type=int, default=8)
    parser.add_argument("--lr", type=float, default=0.0003)
    parser.add_argument("--seed", type=int, default=2026)
    parser.add_argument("--device", default="cuda")
    parser.add_argument("--val-rows", type=int, default=131072, help="0 uses all of the validation set")
    parser.add_argument("--log-every", type=int, default=100)
    parser.add_argument("--save-every", type=int, default=500)
    parser.add_argument("--profile-steps", type=int, default=0, help="stop after this many steps, without checkpoints")
    parser.add_argument("--resume", action="store_true")
    args = parser.parse_args()
    if min(args.epochs, args.batch_size, args.log_every, args.save_every) < 1 or min(
        args.workers, args.val_rows, args.seed, args.profile_steps
    ) < 0 or not (math.isfinite(args.lr) and args.lr > 0):
        parser.error("invalid training configuration")
    if args.resume and args.profile_steps:
        parser.error("--resume and --profile-steps cannot be combined")
    training(args)


if __name__ == "__main__":
    main()
