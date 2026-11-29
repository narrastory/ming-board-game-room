import tempfile
import unittest
from pathlib import Path

import numpy as np
import torch

from training.train_supervised import Positions, discover_shards, prepare_batch, soft_targets


class DistillationDataTest(unittest.TestCase):
    def test_packed_position_pass_and_wld(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            board = np.zeros((3, 22, 225), dtype=np.uint8)
            board[:, 1, 224] = 1
            board[:, 2, 0] = 1
            policy = np.zeros((3, 2, 226), dtype=np.int16)
            policy[:, 0, [2, 3, 224, 225]] = [3, 1, 6, 90]
            wld = np.zeros((3, 64), dtype=np.float32)
            wld[:, :3] = [6, 3, 1]
            np.savez_compressed(
                directory / "data0.npz",
                binaryInputNCHWPacked=np.packbits(board, axis=2),
                policyTargetsNCMove=policy,
                globalTargetsNC=wld,
            )
            dataset = Positions(discover_shards(directory), batch_size=2)
            first, last = list(dataset)
            self.assertEqual((len(first[0]), len(last[0])), (2, 1))
            first = prepare_batch(first, torch.device("cpu"), None)
            states, policy, wld = first
            self.assertEqual(states.shape, (2, 2, 15, 15))
            self.assertTrue(states[:, 0, 14, 14].all())
            target_policy, target_wld, usable = soft_targets(states, policy, wld)
            torch.testing.assert_close(target_policy[:, 2:4], torch.tensor([[.75, .25], [.75, .25]]))
            self.assertTrue((target_policy[:, 224] == 0).all())
            torch.testing.assert_close(target_wld, torch.tensor([[.6, .3, .1], [.6, .3, .1]]))
            self.assertTrue(usable.all())


if __name__ == "__main__":
    unittest.main()
