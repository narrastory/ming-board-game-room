"""Released weights: format, size, parameter count and a short search from the start position."""

import unittest

import torch

from ming_xiangqi import DEFAULT_WEIGHTS, Engine, Position, load_model
from ming_xiangqi.network import ModelConfig, read_config


class ReleasedWeightsTests(unittest.TestCase):
    def test_config_size_and_parameters(self):
        self.assertEqual(read_config(DEFAULT_WEIGHTS), ModelConfig(relative=True, history=False))
        self.assertEqual(DEFAULT_WEIGHTS.stat().st_size, 11_762_620)
        model = load_model(DEFAULT_WEIGHTS)
        self.assertEqual(sum(p.numel() for p in model.parameters()), 2_937_527)

    def test_short_search_from_start_position(self):
        engine = Engine.load(device="cpu")
        position = Position.start()
        search = engine.new_search(position)
        move = engine.best_move(position, search=search, nodes=32)
        self.assertIn(move, position.rules()[0])
        self.assertGreaterEqual(search.root.visits, 32)
        self.assertEqual(search.network_evaluations > 0 or search.inference_batches > 0, True)


if __name__ == "__main__":
    unittest.main()
