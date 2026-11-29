import unittest
from collections import deque

import numpy as np
import torch

from ming_quoridor._native import Board, ObservationEncoder, SearchConfig, SearchForest
from ming_quoridor.network import QuoridorNet
from training.selfplay import (
    CudaGraphEvaluator, guarded_heuristic_weight, heuristic_weight_for_round, mix_path_value,
)


class DistanceTests(unittest.TestCase):
    def test_all_pairs_matches_queue_bfs_on_canonical_edges(self):
        isolated_corner = Board().play(81 + 8).play(145 + 1)
        maze = Board()
        for row in (1, 3, 5, 7):
            offset = int(row in (3, 7))
            for col in range(offset, 8, 2):
                maze = maze.play(81 + row * 8 + col)
        for board in (Board(), isolated_corner, maze, maze.play(13), maze.mirrored()):
            planes, _, buckets = board.observe()
            down = planes[0, 4].ravel()
            right = planes[0, 5].ravel()
            edges = [[] for _ in range(81)]
            for source in range(81):
                for stride, allowed in ((9, down[source]), (1, right[source])):
                    if allowed:
                        edges[source].append(source + stride)
                        edges[source + stride].append(source)
            expected = np.full((81, 81), 25, dtype=np.uint8)
            for source in range(81):
                queue = deque([(source, 0)])
                seen = {source}
                while queue:
                    square, distance = queue.popleft()
                    expected[source, square] = min(distance, 24)
                    for neighbor in edges[square]:
                        if neighbor not in seen:
                            seen.add(neighbor)
                            queue.append((neighbor, distance + 1))
            np.testing.assert_array_equal(buckets[0], expected)
        self.assertIn(25, isolated_corner.observe()[2])
        self.assertIn(24, maze.observe()[2])


class SearchDiagnosticsTests(unittest.TestCase):
    def test_simulation_counter_excludes_the_free_root_evaluation(self):
        forest = SearchForest([Board(), Board()])

        def evaluate(planes, _scalars, _distances):
            return np.zeros((len(planes), 209), np.float32), np.zeros(len(planes), np.float32)

        report = forest.search_with_budgets(evaluate, [3, 0])
        self.assertEqual(report.completed_simulations, 3)
        self.assertEqual(report.network_rows, 4)

    def test_parallel_search_preserves_outputs_for_the_same_evaluator(self):
        boards = [Board(), Board().play(13), Board().play(81), Board().play(153)]
        serial = SearchForest(boards, seed=33)
        config = SearchConfig()
        config.workers = 3
        config.profile = True
        parallel = SearchForest(boards, seed=33, config=config)

        def evaluate(planes, _scalars, _distances):
            count = len(planes)
            return (np.broadcast_to(np.arange(209, dtype=np.float32) / 209, (count, 209)),
                    planes[:, 6, 5, 4].copy())

        old = serial.search_with_budgets(evaluate, [8, 7, 0, 7], self_play=True)
        new = parallel.search_with_budgets(evaluate, [8, 7, 0, 7], self_play=True)
        self.assertEqual(old.network_rows, new.network_rows)
        self.assertEqual(old.completed_simulations, new.completed_simulations)
        self.assertGreater(new.profile["all_pairs_bfs_cpu_seconds"], 0)
        self.assertGreater(new.profile["wall_legality_cpu_seconds"], 0)
        for a, b in zip(old.roots, new.roots):
            self.assertEqual((a.action, a.visits, a.policy), (b.action, b.visits, b.policy))

    def test_native_binding_writes_to_supplied_buffers(self):
        forest = SearchForest([Board()])
        buffers = (np.empty((2, 8, 9, 9), np.float32), np.empty((2, 2), np.float32),
                   np.empty((2, 81, 81), np.uint8))
        received = []

        def provide(count):
            return tuple(array[:count] for array in buffers)

        def evaluate(planes, scalars, distances):
            for result, storage in zip((planes, scalars, distances), buffers):
                self.assertTrue(np.shares_memory(result, storage))
            received.append(tuple(array.copy() for array in (planes, scalars, distances)))
            return np.zeros((len(planes), 209), np.float32), np.zeros(len(planes), np.float32)

        forest.search_with_budgets(evaluate, [1], buffers=provide)
        for a, b in zip(received[0], Board().observe()):
            np.testing.assert_array_equal(a, b)

    def test_native_binding_rejects_read_only_buffers_and_can_retry(self):
        forest = SearchForest([Board()])
        inputs = Board().observe()
        inputs[0].setflags(write=False)

        def evaluate(planes, _scalars, _distances):
            return np.zeros((len(planes), 209), np.float32), np.zeros(len(planes), np.float32)

        with self.assertRaisesRegex(ValueError, "writable and C-contiguous"):
            forest.search_with_budgets(evaluate, [1], buffers=lambda _: inputs)
        self.assertEqual(forest.search_with_budgets(evaluate, [1]).completed_simulations, 1)


class PathValueTests(unittest.TestCase):
    def test_round_one_gets_full_weight_and_fade_reaches_zero(self):
        self.assertEqual([heuristic_weight_for_round(0.5, 4, r) for r in range(1, 6)],
                         [0.5, 0.375, 0.25, 0.125, 0.0])

    def test_guard_holds_then_fades_and_restores_after_regression(self):
        stable = {"heuristic_weight": 0.5, "games": 100, "truncated_games": 20, "cycle_fraction": 0.10}
        weak = stable | {"heuristic_weight": 0.45, "truncated_games": 33}
        self.assertEqual(guarded_heuristic_weight(0.5, 10, []), (0.5, "initial"))
        self.assertEqual(guarded_heuristic_weight(0.5, 10, [stable]), (0.5, "hold"))
        self.assertEqual(guarded_heuristic_weight(0.5, 10, [stable, stable]), (0.45, "fade"))
        self.assertEqual(guarded_heuristic_weight(0.5, 10, [stable, weak]), (0.5, "restore"))
        self.assertEqual(guarded_heuristic_weight(0.5, 10, [weak, weak]), (0.45, "hold"))

    def test_value_mix_reads_both_pawns_in_canonical_coordinates(self):
        planes = np.zeros((2, 8, 9, 9), dtype=np.float32)
        planes[:, 0, 8, 4] = planes[:, 1, 0, 4] = 1
        planes[:, 6, 8, 4] = [5/80, 8/80]
        planes[:, 7, 0, 4] = [8/80, 5/80]
        values = np.array([0.2, -0.4], dtype=np.float32)
        actual = mix_path_value(planes, values, 0.5)
        expected = 0.5*values + 0.5*np.tanh(np.array([3.5, -2.5]) / 3)
        np.testing.assert_allclose(actual, expected, atol=1e-7)
        self.assertEqual(actual.dtype, np.float32)


@unittest.skipUnless(torch.cuda.is_available(), "requires CUDA Graph support")
class GraphTests(unittest.TestCase):
    def test_batched_outputs_match_eager_and_do_not_alias_next_call(self):
        torch.manual_seed(2026)
        model = QuoridorNet().to("cuda", memory_format=torch.channels_last).eval()
        boards = [Board(), Board().play(81), Board().play(13)]
        snapshots = np.array([board.snapshot() for board in boards], dtype=np.uint64)
        encoder = ObservationEncoder()
        batch = encoder.encode(snapshots, np.zeros(3, dtype=np.uint8))
        amp = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
        with torch.autocast("cuda", dtype=amp):
            expected = model.predict_live(*batch)
        evaluator = CudaGraphEvaluator(model, amp, max_batch=16)
        output = evaluator(*batch)
        retained = tuple(array.copy() for array in output)
        evaluator(*(array[::-1] for array in batch))
        evaluator.close()
        for actual, before, reference, tolerance in zip(output, retained, expected, (0.032, 0.004)):
            np.testing.assert_array_equal(actual, before)
            np.testing.assert_allclose(actual, reference, rtol=0, atol=tolerance)

    def test_bf16_snapshot_and_prepared_inputs(self):
        if not torch.cuda.is_bf16_supported():
            self.skipTest("requires BF16 support")
        model = QuoridorNet().to("cuda", memory_format=torch.channels_last).eval()
        evaluator = CudaGraphEvaluator(model, torch.bfloat16, max_batch=2, bf16_weights=True)
        source = Board().play(13).observe()
        baseline = evaluator(*source)
        slots = evaluator.prepare(1)
        for dest, original in zip(slots, source):
            np.copyto(dest, original)
        replayed = evaluator.run_prepared(1)
        evaluator.close()
        self.assertEqual(model.stem.weight.dtype, torch.float32)
        self.assertEqual(evaluator.model.stem.weight.dtype, torch.bfloat16)
        for a, b in zip(baseline, replayed):
            np.testing.assert_array_equal(a, b)


if __name__ == "__main__":
    unittest.main()
