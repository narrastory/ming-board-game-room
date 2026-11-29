from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import torch
from safetensors.torch import save_file

from ming_xiangqi.network import ModelConfig, XiangqiNet, initialize_model
from training.px0data import sample_game_indices


class PairedTrainingTests(unittest.TestCase):
    def test_spread_sample_excludes_warm_start_games(self):
        result = sample_game_indices(100, 300, 1900, 17)
        self.assertEqual(len(result), 100)
        self.assertEqual(result, sorted(set(result)))
        self.assertTrue(all(300 <= index < 1900 for index in result))
        self.assertEqual(result, sample_game_indices(100, 300, 1900, 17))

    def test_original_prefix_sampling_stays_available(self):
        self.assertEqual(list(sample_game_indices(3, 0, None, 17)), [0, 1, 2])

    def test_warm_start_copies_shared_weights_and_zeroes_history(self):
        config = ModelConfig(relative=True, history=False, width=24, heads=3, layers=1, ffn_width=32)
        base = XiangqiNet(config)
        with TemporaryDirectory() as dirname:
            checkpoint = Path(dirname) / "start.safetensors"
            save_file(base.state_dict(), checkpoint)
            frame_model = initialize_model(config, 1, checkpoint)
            history_config = ModelConfig(**{**vars(config), "history": True})
            history_model = initialize_model(history_config, 1, checkpoint)
        for name, tensor in base.state_dict().items():
            self.assertTrue(torch.equal(tensor, frame_model.state_dict()[name]))
            self.assertTrue(torch.equal(tensor, history_model.state_dict()[name]))
        self.assertEqual(int(torch.count_nonzero(history_model.history.weight)), 0)


if __name__ == "__main__":
    unittest.main()
