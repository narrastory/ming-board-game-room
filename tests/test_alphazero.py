import unittest

import numpy as np

from training.train_alphazero import collect_games, replay_batch, split_games


def scripted_evaluator(states):
    # Push black towards a horizontal open four while white plays spaced stones.
    actions = [0, 0, 113, 2, 114, 4, 115, 6, 116]
    priors = np.full((len(states), 225), 1e-12, dtype=np.float32)
    for row, state in enumerate(states):
        ply = int(state.sum())
        if ply < len(actions):
            priors[row, actions[ply]] = 1
    return priors, np.zeros(len(states), dtype=np.float32)


class SelfPlayTest(unittest.TestCase):
    def test_center_opening_slot_refill_and_terminal_labels(self):
        games, stats = collect_games(scripted_evaluator, games=5, parallel=2, simulations=1, workers=2, seed=9)
        self.assertEqual(sorted(game.number for game in games), [1, 2, 3, 4, 5])
        self.assertEqual(stats["peak_active_games"], 2)
        self.assertEqual(stats["slot_refills"], 3)
        for game in games:
            self.assertEqual(game.moves[0], 112)
            self.assertEqual(game.black_result, 1)
            self.assertEqual(len(game.positions), 8)

        states, policy, wld = replay_batch(games[:1], None, np.random.default_rng(1))
        self.assertEqual(states[0].sum().item(), 1)
        self.assertEqual(states[0, 1, 112].item(), 1)
        self.assertEqual(wld.argmax(dim=1).tolist(), [1, 0] * 4)
        self.assertEqual(float(policy[6].sum()), 0.0)
        self.assertAlmostEqual(float(policy[7].sum()), 1.0)

        train, validation = split_games(games, np.random.default_rng(2))
        self.assertFalse({g.number for g in train} & {g.number for g in validation})
        self.assertEqual(len(replay_batch(train, 3, np.random.default_rng(3))[0]), 3 * len(train))


if __name__ == "__main__":
    unittest.main()
