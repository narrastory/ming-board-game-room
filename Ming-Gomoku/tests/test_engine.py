import unittest
from unittest.mock import Mock

import numpy as np
import torch

from ming_gomoku import WEIGHTS, Board, Color, Engine, GomokuNet, load_model, parse_square, square_name


class SquareNameTest(unittest.TestCase):
    def test_round_trip(self):
        self.assertEqual(square_name(0), "a1")
        self.assertEqual(square_name(112), "h8")
        self.assertEqual(square_name(224), "o15")
        for action in range(225):
            self.assertEqual(parse_square(square_name(action)), action)
        for bad in ("p1", "a0", "a16", "h", "88"):
            with self.assertRaises(ValueError):
                parse_square(bad)


class EngineTest(unittest.TestCase):
    def engine_with_priors(self, preferred_block):
        engine = Engine(GomokuNet().eval(), workers=1)
        priors = np.zeros((1, 225), dtype=np.float32)
        priors[0, [0, preferred_block]] = [0.8, 0.2]
        engine.model = Mock(predict_live=Mock(return_value=(priors, np.zeros(1, dtype=np.float32))))
        return engine

    def board(self, moves):
        board = Board()
        for move in moves:
            self.assertTrue(board.play(move))
        return board

    def test_blocks_one_of_two_winning_points_even_when_defeat_is_proven(self):
        for moves, preferred_block in (
            ([112, 127, 113, 141, 114, 144, 115], 116),
            ([0, 112, 127, 113, 141, 114, 144, 115], 111),
        ):
            with self.subTest(moves=moves):
                engine = self.engine_with_priors(preferred_block)
                self.assertEqual(engine.best_move(self.board(moves), simulations=2), preferred_block)
                self.assertEqual(engine.model.predict_live.call_count, 1)

    def test_wins_immediately_instead_of_blocking_two_enemy_threats(self):
        engine = self.engine_with_priors(116)
        move = engine.best_move(self.board([112, 157, 113, 158, 114, 159, 115, 160, 0]), simulations=2)
        self.assertIn(move, (156, 161))
        self.assertEqual(engine.model.predict_live.call_count, 0)

    def test_bundled_weights_search_from_empty_board(self):
        torch.set_num_threads(2)
        engine = Engine(load_model(WEIGHTS, device="cpu"), workers=2)
        analysis = engine.analyze(Board(), simulations=16)
        self.assertFalse(analysis.solved)
        self.assertEqual(sum(move.visits for move in analysis.moves), 16)
        self.assertEqual(analysis.best, square_name(analysis.action))
        self.assertTrue(-1 <= analysis.value <= 1)
        board = Board()
        self.assertTrue(board.play(analysis.action))
        self.assertEqual(board.to_play, Color.WHITE)


if __name__ == "__main__":
    unittest.main()
