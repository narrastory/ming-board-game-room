import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
import torch

from ming_quoridor._native import Board, ObservationEncoder
from training.arena import Arena
from ming_quoridor.network import Output
from training.replay import ReplayBatch, read_replay, save_replay
from training.train_alphazero import TrainConfig, _updates_for_round, collect_selfplay, losses, run_training


def advance_pawns(planes, _scalars, _distances):
    count = len(planes)
    logits = np.full((count, 209), -100, np.float32)
    squares = np.arange(81)
    logits[:, :81] = -(squares // 9) - abs(squares % 9 - 4) * 0.01
    return logits, np.zeros(count, np.float32)


class ReplayTests(unittest.TestCase):
    def test_fresh_and_reflected_observations_match_native_board(self):
        board = Board().play(13).play(145)
        snapshots = np.array([board.snapshot(), board.snapshot()], dtype=np.uint64)
        actual = ObservationEncoder().encode(snapshots, np.array([0, 1], dtype=np.uint8))
        expected = [board.observe(), board.mirrored().observe()]
        for i, array in enumerate(actual):
            np.testing.assert_array_equal(array, np.concatenate([item[i] for item in expected]))

    def test_selfplay_records_winners_and_excludes_truncation_from_value_targets(self):
        finished, stats = collect_selfplay(
            advance_pawns, TrainConfig(games=3, parallel=2, simulations=1, max_plies=30), seed=2,
        )
        self.assertEqual(stats["completed_games"], 3)
        self.assertEqual(stats["slot_refills"], 1)
        self.assertEqual(set(finished.values.tolist()), {0, 2})
        for name in ("network_rows", "inference_batches", "sweeps"):
            self.assertEqual(stats["full_slots"][name] + stats["tail"][name], stats[name])
        self.assertGreater(stats["tail"]["inference_batches"], 0)
        truncated, stats = collect_selfplay(
            advance_pawns, TrainConfig(games=2, parallel=2, simulations=1, max_plies=1), seed=2,
        )
        self.assertEqual(stats["truncated_games"], 2)
        self.assertEqual(truncated.values.tolist(), [-1, -1])
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "replay.npz"
            save_replay(path, finished)
            restored = read_replay(path)
        self.assertIsInstance(restored, ReplayBatch)
        for key in ("positions", "policy", "legal", "values"):
            np.testing.assert_array_equal(getattr(restored, key), getattr(finished, key))

    def test_masked_policy_and_all_truncated_minibatch(self):
        policy = torch.tensor([[2.0, -1.0, 100.0]], requires_grad=True)
        value = torch.zeros(1, 3, requires_grad=True)
        output = Output(policy, value)
        p_loss, v_loss = losses(
            output, torch.tensor([[1.0, 0.0, 0.0]]),
            torch.tensor([[True, True, False]]), torch.tensor([-1]),
        )
        (p_loss + v_loss).backward()
        self.assertAlmostEqual(float(p_loss.detach()), 0.0485873, places=6)
        self.assertEqual(float(v_loss.detach()), 0)
        self.assertEqual(float(policy.grad[0, 2]), 0)
        self.assertTrue(torch.equal(value.grad, torch.zeros_like(value)))


class TrainingTests(unittest.TestCase):
    def test_auto_updates_round_up_and_obey_the_cap(self):
        config = TrainConfig(updates=64, batch_size=512, replay_ratio=2.0)
        self.assertEqual(_updates_for_round(config, 1), 1)
        self.assertEqual(_updates_for_round(config, 513), 3)
        self.assertEqual(_updates_for_round(config, 100_000), 64)
        self.assertEqual(_updates_for_round(TrainConfig(), 1), 64)

    def test_round_checkpoint_restores_optimizer_and_replay(self):
        torch.set_num_threads(1)
        config = TrainConfig(games=2, parallel=2, simulations=1, max_plies=1,
                             updates=1, batch_size=2, replay_rounds=2, precision="fp32")
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)
            real_run_round = Arena.run_round

            def interrupt_after_checkpoint(arena, round_number, *args, **kwargs):
                if round_number == 1:
                    raise OSError("stopped after saving the candidate")
                return real_run_round(arena, round_number, *args, **kwargs)

            with patch.object(Arena, "run_round", interrupt_after_checkpoint), self.assertRaises(OSError):
                run_training(path, rounds=1, config=config, device="cpu")
            first = run_training(path, rounds=1, resume=True, device="cpu")
            protocol_path = path / "protocol.json"
            protocol = json.loads(protocol_path.read_text(encoding="utf-8"))
            for name in ("inference_backend", "heuristic_weight", "heuristic_fade_rounds",
                         "heuristic_guard", "inference_weights", "profile_search", "search_workers", "replay_ratio"):
                del protocol["training"][name]
            for name in ("search_workers", "inference_backend", "inference_weights"):
                del protocol["arena"][name]
            protocol_path.write_text(json.dumps(protocol), encoding="utf-8")
            second = run_training(path, rounds=1, resume=True, device="cpu")
            self.assertEqual(first[-1]["round"], 1)
            self.assertTrue(first[-1]["recovered_checkpoint"])
            self.assertEqual(second[-1]["round"], 2)
            self.assertEqual(second[-1]["training"]["replay_positions"], 4)
            self.assertEqual(second[-1]["optimizer_steps"], 2)
            self.assertEqual(second[-1]["arena"]["next_round"], 10)
            timing = second[-1]["training"]
            self.assertGreater(timing["first_update_seconds"], 0)
            self.assertEqual(timing["later_update_seconds"], 0)
            self.assertIsNone(timing["later_update_ms_mean"])
            self.assertTrue((path / "weights" / "round-00000002.pt").is_file())

    def test_tenth_round_runs_the_paired_arena_and_advances_schedule(self):
        torch.set_num_threads(1)
        config = TrainConfig(games=1, parallel=1, simulations=1, max_plies=1,
                             updates=1, batch_size=1, replay_rounds=1, precision="fp32")
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder)
            reports = run_training(path, rounds=10, config=config, device="cpu",
                                   arena_options={"simulations": 1, "max_plies": 1, "parallel": 16})
            self.assertTrue(all(report["arena"]["status"] == "not_due" for report in reports[:9]))
            self.assertEqual(reports[9]["arena"]["status"], "retained")
            self.assertEqual(reports[9]["arena"]["gate"]["games"], 48)
            self.assertEqual(reports[9]["arena"]["next_round"], 20)
            self.assertTrue((path / "arena" / "matches" / "round-00000010.json").is_file())


if __name__ == "__main__":
    unittest.main()
