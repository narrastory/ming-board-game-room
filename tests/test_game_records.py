import unittest

from torch import equal, tensor

from ming_xiangqi.rules import START_FEN, action_index
from training.game_records import make_batch, parse_game, replay_game


class GameRecordTests(unittest.TestCase):
    def test_chinese_and_iccs_share_game_identity_and_policy(self):
        header = f'[FEN "{START_FEN}"]\n[Result "1-0"]\n\n'
        chinese = header + "1. 炮二平五 {旁注：炮八平五} 馬８進７ (炮８平５)"
        iccs = header + "1. H2-E2 H9-G7"
        first = replay_game(parse_game(chinese))
        second = replay_game(parse_game(iccs))
        self.assertEqual(first.key, second.key)
        batch = make_batch(first.samples, [first.result] * len(first.samples))
        self.assertEqual(batch.pieces.shape, (2, 1, 90))
        self.assertEqual(batch.policy[0].argmax().item(), action_index("h2e2", False))
        self.assertEqual(batch.policy[1].argmax().item(), action_index("h9g7", True))
        self.assertEqual(batch.policy[0].ge(0).sum().item(), 44)
        self.assertTrue(equal(batch.outcome, tensor([[1., 0., 0.], [0., 0., 1.]])))

    def test_missing_result_and_invalid_continuation_mask_value(self):
        unknown = replay_game(parse_game("1. H2-E2"))
        invalid = replay_game(parse_game('[Result "1-0"]\n\n1. H2-E2 A0-A9'))
        self.assertTrue(invalid.truncated)
        for game in (unknown, invalid):
            self.assertEqual(len(game.samples), 1)
            self.assertEqual(make_batch(game.samples, [game.result]).outcome.sum().item(), 0)

    def test_black_to_move_and_front_piece(self):
        game = replay_game(parse_game(
            '[FEN "4kab2/4a4/2R1b1P2/9/p3p4/5p3/P3P1c2/N2Cr4/4A4/3AK4 b - - 0 1"]\n\n'
            '1. 車５平８'
        ))
        self.assertEqual(game.moves, ("e2h2",))
        self.assertEqual(make_batch(game.samples, [game.result]).rules[0, 0].item(), 1)
        front = replay_game(parse_game(
            '[FEN "4k4/9/9/9/4P4/9/R8/R8/9/4K4 w - - 0 1"]\n\n1. 前車進一'
        ))
        self.assertEqual(front.moves, ("a3a4",))
