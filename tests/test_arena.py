import unittest
from tempfile import TemporaryDirectory
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import numpy as np
import torch

from training.arena import (
    Opening, choose_champion, gate_decision, opening_key, paired_delta, paired_pvalue,
    play_pairs, score_rows,
)
from training.train_alphazero import advance_arena


def games_with_results(*pairs):
    return [
        {"opening_id": str(i), "candidate_color": color, "black_result": result}
        for i, pair in enumerate(pairs)
        for color, result in zip(("black", "white"), pair)
    ]


class ArenaTest(unittest.TestCase):
    def test_black_sweep_is_a_tie_for_models(self):
        games = games_with_results((1, 1), (1, 1))
        self.assertEqual(paired_delta(games), [0, 0])
        self.assertEqual(score_rows(games)["by_color"]["black"]["wins"], 4)
        self.assertEqual(gate_decision(games, 2)["reason"], "screen_not_ahead")
        self.assertEqual(choose_champion(Path("old.pt"), Path("new.pt"), gate_decision(games, 2)),
                         Path("old.pt"))

    def test_true_sweep_advances_only_after_the_full_gate(self):
        games = games_with_results(*[(1, -1)] * 8)
        self.assertEqual(paired_pvalue([2] * 8), 1 / 256)
        self.assertFalse(gate_decision(games[:8], 8)["promote"])
        decision = gate_decision(games, 8)
        self.assertTrue(decision["promote"])
        self.assertEqual(choose_champion(Path("old.pt"), Path("new.pt"), decision), Path("new.pt"))

    def test_score_alone_does_not_promote(self):
        games = games_with_results(*([(1, -1)] * 3 + [(1, 1)] * 5))
        decision = gate_decision(games, 8)
        self.assertGreater(decision["score"], 0.55)
        self.assertEqual(decision["pvalue"], 0.125)
        self.assertFalse(decision["promote"])

    def test_opening_key_deduplicates_reflections_and_move_order(self):
        self.assertEqual(opening_key((112, 113, 97, 83, 126)),
                         opening_key((112, 81, 128, 111, 97)))

    def test_match_keeps_the_opening_and_changes_model_colors(self):
        opening = Opening("test", (112, 0, 113, 2, 114))

        def evaluator(first_white):
            def predict(states):
                priors = np.full((len(states), 225), 1e-12, dtype=np.float32)
                for row, state in enumerate(states):
                    priors[row, first_white if state.sum() == 5 else 115] = 1
                return priors, np.zeros(len(states), np.float32)
            return predict

        match = play_pairs([opening], (evaluator(4), evaluator(6)), (1, 1), parallel=2)
        self.assertEqual(paired_delta(match["games"]), [0])
        for row in match["games"]:
            self.assertEqual(row["moves"][:5], list(opening.moves))
            self.assertEqual(row["moves"][5], 4 if row["candidate_color"] == "white" else 6)
            self.assertEqual(row["black_result"], 1)

    def test_training_step_promotes_champion_only_on_pass(self):
        with TemporaryDirectory() as root:
            run = Path(root)
            candidate = run / "new.pt"
            champion = str(run / "old.pt")
            state = {"step": 98, "champion_step": 0, "champion": champion,
                     "config": {"book_sha256": "test"}}
            args = SimpleNamespace(run=run, arena_every_steps=100, arena_simulations=64,
                                   arena_screen_pairs=4, arena_final_pairs=8, parallel=24, workers=4)
            with (patch("training.train_alphazero.load_player"), patch("training.train_alphazero.log"),
                  patch("training.train_alphazero.run_gate") as gate):
                args_device = torch.device("cpu")
                waiting, decision = advance_arena(args, [], state, Mock(), args_device, None, candidate, 1, 10)
                self.assertIsNone(decision)
                self.assertEqual(waiting["step"], 99)
                gate.assert_not_called()

                for promote, pairs in ((False, [(1, 1)] * 8), (True, [(1, -1)] * 8)):
                    gate.return_value = {"gate": gate_decision(games_with_results(*pairs), 8), "seconds": 0}
                    advanced, decision = advance_arena(args, [], waiting, Mock(), args_device, None,
                                                       candidate, 1, 10)
                    self.assertEqual(decision["promote"], promote)
                    self.assertEqual(Path(advanced["champion"]), candidate if promote else Path(champion))
                    self.assertEqual(advanced["champion_step"], 100 if promote else 0)
                    self.assertTrue(Path(advanced["last_match"]).is_file())


if __name__ == "__main__":
    unittest.main()
