"""Px0Data V6 records: decoding, whole-game train/validation split and bounded CPU streaming.

Px0Data (https://www.kaggle.com/datasets/pikacat/px0data) is a ZIP whose ``data.bin`` is a TAR
stream of gzip-compressed self-play games (``./run1/training.*.gz``), each a sequence of
10,256-byte V6 records.
"""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing, contextmanager
from dataclasses import dataclass
import gzip
import hashlib
from itertools import islice
import tarfile
import zipfile

import numpy as np
import torch

from ming_xiangqi.network import ACTION_COUNT, Batch


RECORD_SIZE = 10256
RECORD = np.dtype({
    "names": ["version", "format", "policy", "planes", "side", "clock", "q", "draw"],
    "formats": ["<u4", "<u4", ("<f4", ACTION_COUNT), ("u1", (8, 15, 16)), "u1", "u1", "<f4", "<f4"],
    "offsets": [0, 4, 8, 8256, 10176, 10177, 10208, 10212],
    "itemsize": RECORD_SIZE,
})


def game_split(name):
    label = hashlib.blake2b(name.encode(), digest_size=8, person=b"px0-12mb").digest()
    return "val" if int.from_bytes(label, "little") % 10 == 0 else "train"


def decode_game(rows, *, history=True):
    frames = rows["planes"] if history else rows["planes"][:, :1]
    occupancy = np.unpackbits(frames, axis=-1, bitorder="little")[..., :90]
    occupied = occupancy[:, :, :14, :]
    pieces = np.where(occupied.any(axis=2), occupied.argmax(axis=2) + 1, 0).astype(np.uint8)
    repetitions = occupancy[:, :, 14, 0].copy()
    rules = np.column_stack((rows["side"], repetitions[:, 0], rows["clock"] / 119.0)).astype(np.float32)
    policy = rows["policy"].copy()
    q, draw = rows["q"], rows["draw"]
    outcome = np.column_stack(((1 - draw + q) / 2, draw, (1 - draw - q) / 2))
    return pieces, repetitions, rules, policy, outcome


def sample_game_indices(game_count, skip_games, sample_stop, seed):
    if game_count <= 0 or skip_games < 0:
        raise ValueError("Game count must be positive and skip count nonnegative")
    if sample_stop is None:
        return range(skip_games, skip_games + game_count)
    if sample_stop - skip_games < game_count:
        raise ValueError("Sampling window contains fewer blocks than requested")
    rng = np.random.default_rng(seed)
    return sorted((rng.choice(sample_stop - skip_games, game_count, replace=False) + skip_games).tolist())


def load_sample(path, game_count, positions_per_game, seed, device, *, skip_games=0, sample_stop=None):
    grouped = {"train": [], "val": []}
    rng = np.random.default_rng(seed)
    selection = iter(sample_game_indices(game_count, skip_games, sample_stop, seed))
    wanted = next(selection)
    selected = 0
    with zipfile.ZipFile(path) as bundle, bundle.open("data.bin") as stream:
        with tarfile.open(fileobj=stream, mode="r|", bufsize=512 * 1024) as tar:
            games = (item for item in tar if item.isfile() and item.name.endswith(".gz"))
            for index, game in enumerate(games):
                if index != wanted:
                    continue
                data = tar.extractfile(game).read()
                rows = np.frombuffer(gzip.decompress(data), dtype=RECORD)
                split = game_split(game.name)
                sampled = rng.choice(len(rows), min(positions_per_game, len(rows)), replace=False)
                rows = rows[sampled]
                if not ((rows["version"] == 6) & (rows["format"] == 1)).all():
                    raise ValueError(f"Unexpected input format in {game.name}")
                grouped[split].append(decode_game(rows))
                selected += 1
                if selected % 2500 == 0:
                    print(f"sampled {selected}/{game_count} games through archive block {index + 1}", flush=True)
                wanted = next(selection, None)
                if wanted is None:
                    break

    if selected != game_count:
        raise ValueError(f"Archive ended after sampling {selected} of {game_count} requested games")

    batches, sizes = {}, {}
    for split, games in grouped.items():
        columns = [np.concatenate(field) for field in zip(*games)]
        policy, outcome = columns[-2:]
        if not np.isfinite(policy).all() or not ((policy == -1) | (policy >= 0)).all():
            raise ValueError(f"Invalid candidate probabilities in {split}")
        if not np.allclose(np.maximum(policy, 0).sum(axis=1), 1, atol=1e-5):
            raise ValueError(f"Policy probabilities do not sum to one in {split}")
        if not np.isin(outcome, [0, 1]).all() or not np.all(outcome.sum(axis=1) == 1):
            raise ValueError(f"Invalid outcome labels in {split}")
        sizes[split] = {"games": len(games), "positions": len(outcome)}
        batches[split] = Batch(*(torch.from_numpy(c).to(device) for c in columns))
    return batches, sizes


@dataclass(frozen=True)
class GameBlock:
    index: int
    name: str
    compressed: bytes


def iter_game_blocks(path, *, split, skip_games=0, stop_games=None, max_games=None):
    emitted, index = 0, -1
    with zipfile.ZipFile(path) as bundle, bundle.open("data.bin") as stream:
        with tarfile.open(fileobj=stream, mode="r|", bufsize=512 * 1024) as tar:
            while (member := tar.next()) is not None:
                # Python 3.10 retains headers even with r|. Only the current
                # header is needed, since members are read via TarInfo.
                tar.members.clear()
                if not member.isfile() or not member.name.endswith(".gz"):
                    continue
                index += 1
                if stop_games is not None and index >= stop_games:
                    break
                if index < skip_games or game_split(member.name) != split:
                    continue
                with tar.extractfile(member) as payload:
                    data = payload.read()
                yield GameBlock(index, member.name, data)
                emitted += 1
                if emitted == max_games:
                    break
    if max_games is not None and emitted < max_games:
        raise ValueError(f"Requested {max_games} {split} games, found {emitted}")


def decode_block(block, positions_per_game, seed):
    try:
        rows = np.frombuffer(gzip.decompress(block.compressed), dtype=RECORD)
        if not len(rows):
            raise ValueError("empty training block")
        if positions_per_game is not None:
            rng = np.random.default_rng(np.random.SeedSequence([seed, block.index]))
            rows = rows[rng.choice(len(rows), min(positions_per_game, len(rows)), replace=False)]
        if not ((rows["version"] == 6) & (rows["format"] == 1)).all():
            raise ValueError("expected V6 input format 1")
        return decode_game(rows, history=False)
    except (OSError, EOFError, ValueError) as error:
        raise ValueError(f"{block.name}: {error}") from error


def windows(blocks, *, positions_per_game, buffer_games, workers, seed):
    with closing(blocks), ThreadPoolExecutor(max_workers=workers) as decoder:
        while group := list(islice(blocks, buffer_games)):
            decoded = list(decoder.map(lambda block: decode_block(block, positions_per_game, seed), group))
            fields = tuple(np.concatenate(column) for column in zip(*decoded))
            policy, outcome = fields[-2:]
            if not np.isfinite(policy).all() or not ((policy == -1) | (policy >= 0)).all():
                raise ValueError("Invalid policy probabilities in a streamed batch window")
            if not np.allclose(np.maximum(policy, 0).sum(axis=1), 1, atol=1e-5):
                raise ValueError("Policy probabilities do not sum to one in a streamed batch window")
            if not np.isin(outcome, [0, 1]).all() or not (outcome.sum(axis=1) == 1).all():
                raise ValueError("Invalid WDL labels in a streamed batch window")
            yield fields


def shuffle_and_batch(source, *, batch_size, seed):
    rng = np.random.default_rng(seed)
    # Only one window is prefetched. Closing early waits for that window and
    # then releases the decoder threads and both archive streams.
    with ThreadPoolExecutor(max_workers=1) as staging:
        pending = staging.submit(next, source, None)
        while (fields := pending.result()) is not None:
            pending = staging.submit(next, source, None)
            perm = rng.permutation(len(fields[0]))
            for offset in range(0, len(perm), batch_size):
                indices = perm[offset:offset + batch_size]
                yield Batch(*(torch.from_numpy(column[indices]) for column in fields))


@contextmanager
def stream_batches(path, *, split, batch_size, positions_per_game, buffer_games, workers, seed,
                   skip_games=0, stop_games=None, max_games=None):
    if (split not in ("train", "val") or min(batch_size, buffer_games, workers) <= 0
            or (positions_per_game is not None and positions_per_game <= 0)):
        raise ValueError("Choose train/val and positive batch, sample, buffer and worker counts")
    blocks = iter_game_blocks(path, split=split, skip_games=skip_games, stop_games=stop_games,
                              max_games=max_games)
    source = windows(blocks, positions_per_game=positions_per_game, buffer_games=buffer_games,
                     workers=workers, seed=seed)
    with closing(source), closing(shuffle_and_batch(source, batch_size=batch_size, seed=seed)) as batches:
        yield batches
