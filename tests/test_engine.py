import hashlib
import unittest

import numpy as np
import torch

from ming_quoridor import WEIGHTS, Board, Engine, QuoridorNet, action_index, action_name, load_model

RELEASE_SHA256 = "ba40f4ba6f6c8965f0e22ad8e93ea6f44bae12bb71620bf0fdbb9a703fdf4c6f"


class NotationTests(unittest.TestCase):
    def test_round_trip_and_examples(self):
        for action in range(209):
            self.assertEqual(action_index(action_name(action)), action)
        self.assertEqual(action_name(4), "e9")
        self.assertEqual(action_name(76), "e1")
        self.assertEqual(action_index("a8h"), 81)
        self.assertEqual(action_index("h1v"), 208)
        with self.assertRaises(ValueError):
            action_index("j1")


class BundledWeightsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.model = load_model(device="cpu")

    def test_release_weights_are_round_980(self):
        self.assertEqual(hashlib.sha256(WEIGHTS.read_bytes()).hexdigest(), RELEASE_SHA256)
        parameters = sum(p.numel() for p in self.model.parameters())
        self.assertEqual(parameters, 631_010)
        self.assertEqual(parameters, sum(p.numel() for p in QuoridorNet().parameters()))

    def test_forward_on_start_position(self):
        planes, scalars, distances = Board().observe()
        self.assertEqual((planes.shape, scalars.shape, distances.shape), ((1, 8, 9, 9), (1, 2), (1, 81, 81)))
        logits, values = self.model.predict_live(planes, scalars, distances)
        self.assertEqual(logits.shape, (1, 209))
        self.assertTrue(np.isfinite(logits).all() and -1 <= values[0] <= 1)

    def test_search_returns_a_legal_move(self):
        engine = Engine(self.model)
        board = Board()
        analysis = engine.analyze(board, simulations=32)
        self.assertTrue(board.is_legal(analysis.action))
        self.assertEqual(analysis.best, action_name(analysis.action))
        self.assertEqual(sum(move.visits for move in analysis.moves), 32)
        board = board.play(analysis.action)
        self.assertTrue(board.is_legal(engine.best_move(board, simulations=16)))


if __name__ == "__main__":
    torch.set_num_threads(2)
    unittest.main()
