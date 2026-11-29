from threading import Event
import unittest

from ming_xiangqi.rules import Position, action_index, encode_position
from ming_xiangqi.search import Edge, Node, Search, complete_batch, run_search


class XiangqiRulesTests(unittest.TestCase):
    def test_start_perft_two(self):
        position = Position.start()
        moves, result = position.rules()
        self.assertIsNone(result)
        self.assertEqual(len(moves), 44)
        self.assertEqual(sum(len(position.play(move).rules()[0]) for move in moves), 1920)

    def test_black_history_uses_current_side_perspective(self):
        p = Position.start().play("h2e2")
        pieces, repetitions, rules = encode_position(p)
        self.assertTrue(p.black)
        self.assertEqual(pieces[0, 4], 7)
        self.assertEqual(pieces[0, 9 * 7 + 4], 10)
        self.assertEqual(pieces[1, 9 * 7 + 7], 10)
        self.assertEqual(repetitions.tolist(), [0] * 8)
        self.assertAlmostEqual(rules[2], 1 / 119)
        self.assertEqual(action_index("b9c7", black=True), action_index("b0c2", black=False))

    def test_capture_resets_clock_pawn_advance_does_not(self):
        p = Position.start()
        self.assertEqual(p.play("a3a4").clock, 1)
        self.assertEqual(p.play("h2h9").clock, 0)

    def test_plain_repeat_draw_and_perpetual_check_loses(self):
        p = Position.start()
        for move in ["b0c2", "b9c7", "c2b0", "c7b9"]:
            p = p.play(move)
        self.assertEqual(p.repeats, 1)
        self.assertIsNone(p.rules()[1])
        for move in ["b0c2", "b9c7", "c2b0", "c7b9"]:
            p = p.play(move)
        self.assertEqual(p.rules()[1], (0, "repetition"))

        p = Position.from_fen("4k4/5R3/9/9/9/9/9/9/9/3K5 w - - 0 1")
        for move in ["f8e8", "e9f9", "e8f8", "f9e9"] * 2:
            self.assertIn(move, p.rules()[0])
            p = p.play(move)
        self.assertEqual(p.rules()[1], (-1, "repetition"))

    def test_no_capture_clock_matches_120_ply(self):
        p = Position.from_fen(Position.start().fen.replace("0 1", "119 1"))
        self.assertIsNone(p.rules()[1])
        self.assertEqual(p.play("a0a1").rules()[1], (0, "no_capture"))

    def test_perpetual_chase_loses_for_either_color(self):
        # Adapted from the two Px0 PositionHistory chase test fixtures.
        cases = (
            ("3k5/9/9/6c2/9/9/9/6R2/9/5K3 b - - 2 30",
             ("g6h6", "g2h2", "h6g6", "h2g2"), 1),
            ("3k5/9/7r1/9/9/9/9/6C2/9/5K3 b - - 2 30",
             ("h7g7", "g2h2", "g7h7", "h2g2"), -1),
        )
        for fen, cycle, value in cases:
            with self.subTest(fen=fen):
                p = Position.from_fen(fen)
                for move in cycle * 2:
                    self.assertIn(move, p.rules()[0])
                    p = p.play(move)
                self.assertEqual(p.rules()[1], (value, "repetition"))


class SearchTests(unittest.TestCase):
    class UniformEvaluator:
        def __init__(self):
            self.batch_sizes = []

        def evaluate(self, requests):
            self.batch_sizes.append(len(requests))
            for request in requests:
                yield [1 / len(request.node.moves)] * len(request.node.moves), 0.0

    def test_virtual_visits_keep_batch_leaves_distinct_and_out_of_real_counts(self):
        search = Search(Position.start())
        evaluator = self.UniformEvaluator()
        complete_batch(evaluator, [(search, search.request())])
        batch = [search.request() for _ in range(8)]
        self.assertEqual(len({id(request.node) for request in batch}), 8)
        self.assertEqual(search.root.pending, 8)
        self.assertEqual(search.root.visits, 1)
        complete_batch(evaluator, [(search, request) for request in batch])
        self.assertEqual(search.root.pending, 0)
        self.assertEqual(search.root.visits, 9)
        self.assertEqual(evaluator.batch_sizes, [1, 8])

    def test_batch_search_honors_budget_and_flushes_partial_batch(self):
        search = Search(Position.start())
        evaluator = self.UniformEvaluator()
        move = run_search(search, evaluator, nodes=20, batch_size=8)
        self.assertIn(move, search.root.position.rules()[0])
        self.assertEqual(search.root.visits, 20)
        self.assertEqual(search.root.pending, 0)
        self.assertEqual(evaluator.batch_sizes, [1, 8, 8, 3])

    def test_follows_the_played_child_and_adds_the_full_next_budget(self):
        position = Position.start()
        search = Search(position)
        evaluator = self.UniformEvaluator()
        move = run_search(search, evaluator, nodes=32, batch_size=8)
        retained = next(edge.child for edge in search.root.edges if edge.move == move)
        stats = retained.visits, retained.value_sum, retained.evaluated_depth
        self.assertGreater(stats[0], 0)
        actual = position.play(move)
        search.advance(move, actual)
        self.assertIs(search.root, retained)
        self.assertIs(search.game_position, actual)
        self.assertEqual((search.root.visits, search.root.value_sum, search.root.evaluated_depth), stats)
        self.assertEqual(search.network_evaluations, 0)
        run_search(search, evaluator, nodes=17, batch_size=8)
        self.assertEqual(search.root.visits, stats[0] + 17)
        self.assertGreaterEqual(search.root.evaluated_depth, stats[2])

    def test_retains_repetition_history_and_rejects_same_fen_from_another_history(self):
        position = Position.start()
        for move in ["b0c2", "b9c7", "c2b0", "c7b9", "b0c2", "b9c7", "c2b0"]:
            position = position.play(move)
        search = Search(position)
        root = search.request()
        search.complete(root, [float(move == "c7b9") for move in root.node.moves], 0.0)
        self.assertIsNone(search.request())
        actual = position.play("c7b9")
        search.advance("c7b9", actual)
        self.assertEqual(search.root.visits, 1)
        self.assertEqual(search.root.position.repeats, 2)
        self.assertEqual(search.root.position.rules()[1], (0, "repetition"))
        rebuilt = Position.from_fen(actual.fen)
        search.advance("c7b9", rebuilt)
        self.assertIs(search.root.position, rebuilt)
        self.assertEqual(search.root.visits, 0)
        self.assertEqual(search.root.position.repeats, 0)
        self.assertIsNone(search.root.position.rules()[1])

    def test_advancing_a_move_with_outstanding_virtual_visits_is_rejected(self):
        position = Position.start()
        search = Search(position)
        request = search.request()
        with self.assertRaisesRegex(ValueError, "pending"):
            search.advance("h2e2", position.play("h2e2"))
        self.assertIs(search.root, request.node)
        search.release(request)
        search.advance("h2e2", position.play("h2e2"))
        self.assertEqual(search.root.pending, 0)
        self.assertEqual(search.root.visits, 0)

    def test_failed_evaluation_releases_reservation(self):
        class BrokenEvaluator:
            def evaluate(self, requests):
                raise RuntimeError("GPU test failure")

        search = Search(Position.start())
        request = search.request()
        with self.assertRaisesRegex(RuntimeError, "GPU test failure"):
            complete_batch(BrokenEvaluator(), [(search, request)])
        self.assertEqual(search.root.pending, 0)
        self.assertEqual(search.root.visits, 0)
        self.assertIsNotNone(search.request())

    def test_collection_backtracks_from_an_occupied_subtree(self):
        position = Position.start()
        search = Search(position)
        preferred = Node(position.play("a0a1"), visits=5, edges=[Edge("a9a8", 1.0)])
        search.root.visits = 6
        search.root.edges = [Edge("a0a1", 0.99, preferred), Edge("b0c2", 0.01)]
        deep = search.request()
        other = search.request()
        self.assertIs(deep.path[1], preferred)
        self.assertIs(other.node, search.root.edges[1].child)
        self.assertIsNone(search.request())
        search.release(deep)
        search.release(other)
        self.assertEqual(search.root.pending, 0)
        self.assertEqual(search.root.visits, 6)

    def test_cancel_keeps_a_settled_batch_and_returns_no_move(self):
        canceled = Event()

        class CancelAfterRoot(self.UniformEvaluator):
            def evaluate(self, requests):
                yield from super().evaluate(requests)
                canceled.set()

        search = Search(Position.start())
        self.assertIsNone(run_search(search, CancelAfterRoot(), nodes=128, batch_size=16, cancel=canceled))
        self.assertEqual(search.root.pending, 0)
        self.assertEqual(search.root.visits, 1)

    def cycle_options(self, *, other_value, behind=False):
        p = Position.start()
        for move in ["b0c2", "b9c7", "c2b0", "c7b9", "b0c2", "b9c7", "c2b0"]:
            p = p.play(move)
        search = Search(p, avoid_repetition=True)
        repeated = p.play("c7b9")
        self.assertEqual(repeated.rules()[1], (0, "repetition"))
        alternative = "a9a8"
        self.assertIn(alternative, p.rules()[0])
        self.assertEqual(p.play(alternative).repeats, 0)
        search.root.edges = [
            Edge("c7b9", 0.9, Node(repeated, visits=8, outcome=(0, "repetition"))),
            Edge(alternative, 0.1, Node(p.play(alternative), visits=3, value_sum=-3 * other_value)),
        ]
        search.root.visits = 12
        search.root.value_sum = -3.0 if behind else 0.0
        return search

    def test_probes_alternative_inside_budget_and_prefers_near_equal_move(self):
        search = self.cycle_options(other_value=-0.01)
        request = search.request()
        self.assertEqual(search.repetition_probes, 1)
        self.assertIs(request.path[1], search.root.edges[1].child)
        search.complete(request, [1 / len(request.node.moves)] * len(request.node.moves), 0.01)
        self.assertEqual(search.root.visits, 13)
        self.assertEqual(search.choice(), "a9a8")
        self.assertTrue(search.avoided_repetition)

    def test_preserves_repetition_draw_when_alternatives_lose_or_root_is_behind(self):
        for value, behind in ((-0.30, False), (-0.01, True)):
            with self.subTest(value=value, behind=behind):
                search = self.cycle_options(other_value=value, behind=behind)
                self.assertEqual(search.choice(), "c7b9")
                self.assertFalse(search.avoided_repetition)

    def test_draw_preference_changes_root_utility_without_changing_true_value(self):
        search = Search(Position.start(), draw_preference=0.10)
        first = search.request()
        priors = [0.5 if move in ("a0a1", "b0c2") else 0 for move in first.node.moves]
        search.complete(first, priors, 0.2, 0.5)
        edges = {edge.move: edge for edge in search.root.edges}
        for move, draw_sum in (("a0a1", 4.0), ("b0c2", 0.0)):
            edges[move].child = Node(search.root.position.play(move), visits=4, value_sum=-0.4,
                                     draw_sum=draw_sum)
        search.root.visits = 9
        self.assertIs(search.request().path[1], edges["b0c2"].child)
        self.assertAlmostEqual(search.root.value_sum, 0.2)
        self.assertAlmostEqual(search.root.draw_sum, 0.5)
        self.assertEqual(search.choice(), "b0c2")

    def test_opponent_replies_with_draw_when_it_lowers_the_ai_utility(self):
        search = Search(Position.start(), draw_preference=0.10)
        first = search.request()
        search.complete(first, [float(move == "a0a1") for move in first.node.moves], 0.2, 0.5)
        reply = search.request()
        search.complete(reply, [0.5, 0.5] + [0] * (len(reply.node.moves) - 2), -0.2, 0.5)
        for edge, draw_sum in zip(reply.node.edges[:2], (0.0, 4.0)):
            edge.child = Node(reply.node.position.play(edge.move), visits=4, draw_sum=draw_sum)
        reply.node.visits = 9
        search.root.visits = 10
        self.assertIs(search.request().path[2], reply.node.edges[1].child)

    def test_draw_preference_relaxes_when_model_evaluates_root_as_behind(self):
        search = Search(Position.start(), draw_preference=0.14)
        first = search.request()
        search.complete(first, [1 / len(first.node.moves)] * len(first.node.moves), -0.3, 0.6)
        self.assertEqual(search.draw_preference, 0.0)
        self.assertAlmostEqual(search.root.value_sum, -0.3)

    def test_forced_mate_returns_positive_root_value_at_exact_budget(self):
        p = Position.from_fen("4k4/4a3R/9/9/9/9/9/9/4K4/9 w - - 0 1")
        search = Search(p)
        first = search.request()
        self.assertIsNotNone(first)
        self.assertIn("i8i9", first.node.moves)
        priors = [float(move == "i8i9") for move in first.node.moves]
        search.complete(first, priors, 0)
        for _ in range(7):
            self.assertIsNone(search.request())
        self.assertEqual(search.root.visits, 8)
        self.assertEqual(search.choice(), "i8i9")
        self.assertAlmostEqual(search.root.value_sum, 7.0)


if __name__ == "__main__":
    unittest.main()
