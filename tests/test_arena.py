import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

from ming_quoridor._native import Board, SearchForest
from training.arena import (
    DEFAULT_BOOK, Arena, ArenaConfig, GameResult, MatchResult, OpeningBook, evaluate_gate,
    play_match, read_book,
)


class GateTests(unittest.TestCase):
    def setUp(self):
        self.ids = tuple(f"preset-{index}" for index in range(24))

    def rows(self, result):
        return tuple(
            GameResult(preset, side, side if result == "win" else "north" if result == "north" else None, ())
            for preset in self.ids for side in ("north", "south")
        )

    def test_color_advantage_and_unfinished_games_do_not_promote(self):
        tied = evaluate_gate(self.rows("north"), self.ids, ArenaConfig())
        self.assertEqual(tied["score_lower"], 0.5)
        self.assertEqual(tied["paired_pvalue"], 1)
        self.assertFalse(tied["promote"])
        truncated = evaluate_gate(self.rows("truncation"), self.ids, ArenaConfig())
        self.assertEqual((truncated["score_lower"], truncated["score_upper"]), (0, 1))
        self.assertFalse(truncated["promote"])

    def test_champion_can_be_beaten_and_incomplete_pair_is_rejected(self):
        games = self.rows("win")
        self.assertTrue(evaluate_gate(games, self.ids, ArenaConfig())["promote"])
        with self.assertRaises(ValueError):
            evaluate_gate(games[:-1], self.ids, ArenaConfig())


class ArenaTests(unittest.TestCase):
    def setUp(self):
        self.book = read_book(DEFAULT_BOOK)
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name)
        self.arena = Arena(self.path / "arena", self.book, ArenaConfig())
        self.candidate = self.path / "candidate.pt"

    def match(self, promote):
        games = tuple(
            GameResult(preset.id, side, side if promote else "north", ())
            for preset in self.book.presets for side in ("north", "south")
        )
        return MatchResult(games, 0.0, {})

    @patch("training.arena.load_player")
    @patch("training.arena.play_match")
    def test_round_schedule_and_promotion(self, play, _load):
        self.candidate.write_bytes(b"initial")
        initial = self.arena.run_round(0, self.candidate)
        self.assertEqual(initial["status"], "initialized")
        skipped = self.arena.run_round(4, self.path / "missing.pt")
        self.assertEqual(skipped["status"], "not_due")
        play.assert_not_called()
        self.candidate.write_bytes(b"round-five")
        play.return_value = self.match(promote=False)
        rejected = self.arena.run_round(5, self.candidate)
        self.assertEqual(rejected["status"], "retained")
        self.assertEqual(self.arena.champion_path().read_bytes(), b"initial")
        self.assertEqual(self.arena.run_round(5, self.candidate), rejected)
        self.assertEqual(play.call_count, 1)
        self.candidate.write_bytes(b"round-ten")
        play.return_value = self.match(promote=True)
        promoted = self.arena.run_round(10, self.candidate)
        self.assertEqual(promoted["status"], "promoted")
        self.assertEqual(self.arena.champion_path().read_bytes(), b"round-ten")

    @patch("training.arena.load_player")
    @patch("training.arena.play_match")
    def test_saved_report_recovers_failed_champion_commit(self, play, _load):
        from training.arena import write_json

        self.candidate.write_bytes(b"initial")
        self.arena.run_round(0, self.candidate)
        self.candidate.write_bytes(b"better")
        play.return_value = self.match(promote=True)

        def fail_state(path, data):
            if path.name == "state.json":
                raise OSError("interrupted state write")
            write_json(path, data)

        with patch("training.arena.write_json", side_effect=fail_state), self.assertRaises(OSError):
            self.arena.run_round(5, self.candidate)
        self.assertEqual(self.arena.champion_path().read_bytes(), b"initial")
        following = self.arena.run_round(6, self.path / "missing.pt")
        self.assertEqual(following["status"], "not_due")
        self.assertEqual(self.arena.run_round(5, self.candidate)["status"], "promoted")
        self.assertEqual(self.arena.champion_path().read_bytes(), b"better")
        self.assertEqual(play.call_count, 1)


class BatchTests(unittest.TestCase):
    def test_match_refills_slots_and_moves_both_models(self):
        book = read_book(DEFAULT_BOOK)
        small = OpeningBook(book.presets[:2], book.digest)

        def evaluate(planes, _scalars, _distances):
            count = len(planes)
            logits = np.full((count, 209), -100, np.float32)
            squares = np.arange(81)
            logits[:, :81] = -(squares // 9) - abs(squares % 9 - 4) * 0.01
            return logits, np.zeros(count, np.float32)

        config = ArenaConfig(simulations=1, parallel=2, max_plies=48)
        match = play_match(small, (evaluate, evaluate), config)
        self.assertEqual(len(match.games), 4)
        self.assertTrue(all(game.winner is not None and game.moves for game in match.games))
        self.assertEqual(evaluate_gate(match.games, [p.id for p in small.presets], config)["score_lower"], 0.5)
        self.assertGreater(match.search["candidate"]["moves"], 0)
        self.assertGreater(match.search["champion"]["moves"], 0)

    def test_inactive_slot_stays_unevaluated(self):
        forest = SearchForest([Board(), Board()])
        batch_sizes = []

        def evaluate(planes, _scalars, _distances):
            batch_sizes.append(len(planes))
            return np.zeros((len(planes), 209), np.float32), np.zeros(len(planes), np.float32)

        report = forest.search_with_budgets(evaluate, [1, 0])
        self.assertTrue(all(size == 1 for size in batch_sizes))
        self.assertGreaterEqual(report.roots[0].action, 0)
        self.assertEqual(report.roots[1].action, -1)
        self.assertEqual(sum(report.roots[1].visits), 0)


if __name__ == "__main__":
    unittest.main()
