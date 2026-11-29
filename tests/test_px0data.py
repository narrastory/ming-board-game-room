from collections import Counter
import gzip
from io import BytesIO
from pathlib import Path
import tarfile
from tempfile import TemporaryDirectory
import unittest
import zipfile

import numpy as np
import torch

from ming_xiangqi.network import mirror_indices
from training.px0data import RECORD, game_split, stream_batches


def write_test_archive(path):
    names = []
    for split in ("train", "val"):
        names.extend(next(name for i in range(start, start + 100)
                          if game_split(name := f"./run1/game.{i}.gz") == split)
                     for start in (0, 100, 200))
    packed = BytesIO()
    with tarfile.open(fileobj=packed, mode="w") as tar:
        for index, name in enumerate(names):
            rows = np.zeros(4, dtype=RECORD)
            rows["version"], rows["format"] = 6, 1
            rows["clock"] = index + 1
            rows["policy"].fill(-1)
            rows["policy"][:, 0] = 1
            rows["draw"] = 1
            rows["planes"][:, 0, 0, 0] = 1
            data = gzip.compress(rows.tobytes())
            member = tarfile.TarInfo(name)
            member.size = len(data)
            tar.addfile(member, BytesIO(data))
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("data.bin", packed.getvalue())
    return names


class StreamTrainingTests(unittest.TestCase):
    def test_full_position_mode_keeps_all_records(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "px0.zip"
            write_test_archive(path)
            with stream_batches(path, split="train", batch_size=7, positions_per_game=None,
                                buffer_games=2, workers=1, seed=9) as batches:
                self.assertEqual(sum(len(batch.policy) for batch in batches), 12)

    def test_splits_whole_games_and_batches_stay_on_cpu(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "px0.zip"
            names = write_test_archive(path)
            expected = {split: Counter({i + 1: 3 for i, name in enumerate(names) if game_split(name) == split})
                        for split in ("train", "val")}
            for split in expected:
                clocks = Counter()
                with stream_batches(path, split=split, batch_size=4, positions_per_game=3,
                                    buffer_games=2, workers=2, seed=9) as batches:
                    for batch in batches:
                        self.assertEqual(batch.policy.device.type, "cpu")
                        self.assertEqual(batch.pieces.shape[1:], (1, 90))
                        self.assertLessEqual(len(batch.policy), 4)
                        clocks.update(round(x * 119) for x in batch.rules[:, 2].tolist())
                self.assertEqual(clocks, expected[split])

    def test_stop_reading_after_a_batch(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "px0.zip"
            write_test_archive(path)
            with stream_batches(path, split="train", batch_size=2, positions_per_game=3,
                                buffer_games=1, workers=1, seed=9) as batches:
                first = next(batches)
            self.assertEqual(len(first.policy), 2)

    def test_mirror_matches_board_action_and_keeps_result(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "px0.zip"
            write_test_archive(path)
            with stream_batches(path, split="train", batch_size=2, positions_per_game=3,
                                buffer_games=1, workers=1, seed=9) as batches:
                batch = next(batches)
        squares, actions = mirror_indices(torch.device("cpu"))
        transformed = batch.mirror(torch.tensor([True, False]), squares, actions)
        self.assertEqual(transformed.pieces[0, 0, 8].item(), 1)
        self.assertEqual(transformed.pieces[0, 0, 0].item(), 0)
        self.assertEqual(transformed.policy[0].argmax().item(), actions[0].item())
        self.assertTrue(torch.equal(transformed.policy[1], batch.policy[1]))
        self.assertTrue(torch.equal(transformed.outcome, batch.outcome))


if __name__ == "__main__":
    unittest.main()
