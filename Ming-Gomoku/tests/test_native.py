import unittest

import numpy as np
import torch

from ming_gomoku import Board, Color, SearchForest
from ming_gomoku import GomokuNet


class NativeSearchTest(unittest.TestCase):
    def test_create_forest_from_model_planes(self):
        planes = np.zeros((2, 2, 15, 15), dtype=np.uint8)
        planes[0, 0, 7, 7] = 1
        planes[1, 1, 0, 14] = 1
        forest = SearchForest.from_planes(planes, [Color.WHITE, Color.WHITE], workers=2)
        self.assertEqual(forest.root(0).at(112), Color.WHITE)
        self.assertEqual(forest.root(1).at(14), Color.BLACK)
        np.testing.assert_array_equal(forest.root(1).encode(), planes[1])

    def test_model_callback_and_board_reuse(self):
        torch.set_num_threads(2)
        model = GomokuNet().eval()
        forest = SearchForest(2, workers=2, seed=42)
        report = forest.search(model, simulations=2)
        self.assertEqual(report["visits"].shape, (2, 225))
        self.assertEqual(report["visits"].sum(axis=1).tolist(), [2, 2])
        self.assertGreater(report["network_rows"], report["batches"])
        np.testing.assert_allclose(report["policy"].sum(axis=1), 1, atol=1e-6, rtol=0)

        move = int(report["actions"][0])
        forest.advance([move, None])
        played = forest.root(0)
        self.assertEqual(played.to_play, Color.WHITE)
        self.assertEqual(played.encode().reshape(2, 225)[1, move], 1)
        self.assertEqual(forest.root(1).ply, 0)
        forest.replace([0], [Board()], seed=99)
        self.assertEqual(forest.root(0).ply, 0)

    def test_ownership_of_batches_and_callback_error(self):
        forest = SearchForest(2, workers=2)
        cached = []

        def evaluate(states):
            self.assertEqual(states.dtype, np.uint8)
            with self.assertRaisesRegex(RuntimeError, "already in use"):
                forest.root(0)
            cached.append(states)
            return np.ones((len(states), 225), np.float32), np.zeros(len(states), np.float32)

        def fail(_):
            raise ValueError("evaluator failure")

        with self.assertRaisesRegex(ValueError, "evaluator failure"):
            forest.search(fail, simulations=2)
        forest.search(evaluate, simulations=2)
        self.assertFalse(cached[0].any())
        self.assertTrue(cached[1].any())


if __name__ == "__main__":
    unittest.main()
