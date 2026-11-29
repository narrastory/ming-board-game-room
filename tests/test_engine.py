from threading import Event
import unittest

from ming_xiangqi.engine import choose_move
from ming_xiangqi.rules import Position


class MateEvaluator:
    def evaluate(self, requests):
        for request in requests:
            yield [float(move == "i8i9") for move in request.node.moves], 0


class ChooseMoveTests(unittest.TestCase):
    def test_uses_search_and_handles_terminal_positions(self):
        position = Position.from_fen("4k4/4a3R/9/9/9/9/9/9/4K4/9 w - - 0 1")
        evaluator = MateEvaluator()
        move = choose_move(position, evaluator, nodes=8)
        self.assertEqual(move, "i8i9")
        self.assertIsNone(choose_move(position.play(move), evaluator, nodes=8))

    def test_canceled_search_does_not_play_a_move(self):
        canceled = Event()
        canceled.set()
        self.assertIsNone(choose_move(Position.start(), MateEvaluator(), nodes=8, cancel=canceled))


if __name__ == "__main__":
    unittest.main()
