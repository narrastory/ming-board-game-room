"""Compact round shards and uniform replay sampling."""

from dataclasses import dataclass
from pathlib import Path

import numpy as np

from .arena import atomic_output

NUM_ACTIONS = 209
MASK_BYTES = (NUM_ACTIONS + 7) // 8
FIELDS = ("positions", "policy", "legal", "values")
REPLAY_VERSION = 1


def _action_reflection(axis):
    return np.concatenate([
        np.flip(np.arange(offset, offset + side * side).reshape(side, side), axis=axis).ravel()
        for offset, side in ((0, 9), (81, 8), (145, 8))
    ])


NORTH_VIEW = _action_reflection(0)
MIRROR = _action_reflection(1)


@dataclass(frozen=True)
class ReplayBatch:
    positions: np.ndarray  # [N,7] absolute snapshots
    policy: np.ndarray  # [N,209] canonical search targets
    legal: np.ndarray  # [N,27] packed canonical legal masks
    values: np.ndarray  # [N] WDL indices, -1 for truncations

    def __len__(self):
        return len(self.values)

    def check(self):
        rows = len(self)
        for name, shape, dtype in (
            ("positions", (rows, 7), np.uint64),
            ("policy", (rows, NUM_ACTIONS), np.float16),
            ("legal", (rows, MASK_BYTES), np.uint8),
            ("values", (rows,), np.int8),
        ):
            array = getattr(self, name)
            if array.shape != shape or array.dtype != dtype:
                raise ValueError(f"invalid replay {name} shape or dtype")
        if not rows or not np.isin(self.values, [-1, 0, 1, 2]).all():
            raise ValueError("empty replay or invalid outcome label")
        if not np.isfinite(self.policy).all() or np.any(self.policy < 0):
            raise ValueError("invalid replay policy")
        legal = np.unpackbits(self.legal, axis=1, count=NUM_ACTIONS, bitorder="little")
        if np.any((self.policy > 0) & (legal == 0)) or np.any(self.policy.sum(axis=1) <= 0):
            raise ValueError("replay policy must have positive legal mass only")


def save_replay(path, batch):
    batch.check()
    path = Path(path)
    with atomic_output(path) as stream:
        np.savez_compressed(stream, version=np.int64(REPLAY_VERSION),
                            **{name: getattr(batch, name) for name in FIELDS})


def read_replay(path):
    with np.load(path, allow_pickle=False) as data:
        if data["version"].item() != REPLAY_VERSION:
            raise ValueError(f"unsupported replay shard: {path}")
        batch = ReplayBatch(*(data[name] for name in FIELDS))
    batch.check()
    return batch


class ReplayWindow:
    def __init__(self):
        self.shards = {}
        self.ends = np.array([], dtype=np.int64)

    def open(self, paths):
        self.shards = {
            path: self.shards[path] if path in self.shards else read_replay(path) for path in paths
        }
        self.ends = np.cumsum([len(shard) for shard in self.shards.values()], dtype=np.int64)

    def __len__(self):
        return int(self.ends[-1]) if self.ends.size else 0

    def sample(self, rng, size):
        positions = rng.choice(len(self), size=size, replace=len(self) < size)
        which = np.searchsorted(self.ends, positions, side="right")
        batches = list(self.shards.values())
        arrays = [
            np.empty((size, *getattr(batches[0], name).shape[1:]), dtype=getattr(batches[0], name).dtype)
            for name in FIELDS
        ]
        for index in np.unique(which):
            chosen = which == index
            rows = positions[chosen] - (self.ends[index - 1] if index else 0)
            for dest, name in zip(arrays, FIELDS):
                dest[chosen] = getattr(batches[index], name)[rows]
        return ReplayBatch(*arrays)
