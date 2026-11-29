import unittest

from ming_xiangqi.rules import MATE_AVAILABLE, Position
from ming_xiangqi.search import Edge, Node, Search, run_search


RED_MATE = "4k4/4a3R/9/9/9/9/9/9/4K4/9 w - - 0 1"
BLACK_MATE = "9/4k4/9/9/9/9/9/9/4A3r/4K4 b - - 0 1"


@unittest.skipUnless(MATE_AVAILABLE, "Checking-win bridge is not loaded")
class NativeMateTests(unittest.TestCase):
    def test_proves_mate_for_both_colors_without_mutating_history(self):
        for fen, move in ((RED_MATE, "i8i9"), (BLACK_MATE, "i1i0")):
            with self.subTest(fen=fen):
                position = Position.from_fen(fen)
                original = position.fen, position.rules()
                proof = position.checking_win(depth=1, nodes=256, microseconds=500_000)
                self.assertTrue(proof.proved)
                self.assertEqual(proof.move, move)
                self.assertLessEqual(proof.nodes, 256)
                self.assertEqual((position.fen, position.rules()), original)
                self.assertEqual(position.play(move).rules()[1], (-1, "mate"))

    def test_exhaustion_is_unknown(self):
        position = Position.from_fen(RED_MATE)
        for depth, nodes, time in ((7, 1, 500_000), (0, 256, 500_000), (7, 256, 0)):
            with self.subTest(depth=depth, nodes=nodes, time=time):
                proof = position.checking_win(depth=depth, nodes=nodes, microseconds=time)
                self.assertFalse(proof.proved)
                self.assertIsNone(proof.move)
                self.assertLessEqual(proof.nodes, nodes)

    def test_rule_proof_ends_search_without_a_gpu_evaluation(self):
        class UnusedEvaluator:
            def evaluate(self, requests):
                raise AssertionError("No GPU evaluation is needed for a proven root win")

        search = Search(Position.from_fen(RED_MATE), solver=True)
        self.assertEqual(run_search(search, UnusedEvaluator(), nodes=128), "i8i9")
        self.assertEqual(search.root.proven, 1)
        self.assertEqual(search.network_evaluations, 0)
        self.assertGreater(search.mate_nodes, 0)


class SolverTests(unittest.TestCase):
    def test_rules_mate_propagates_without_averaging_the_win(self):
        position = Position.from_fen(RED_MATE)
        search = Search(position, solver=True)
        first = search.request()
        search.complete(first, [float(move == "i8i9") for move in first.node.moves], -0.7)
        self.assertIsNone(search.request())
        self.assertEqual(search.root.proven, 1)
        self.assertEqual(search.choice(), "i8i9")
        self.assertEqual(search.root.visits, 2)

    def test_loss_and_draw_proofs_require_all_siblings(self):
        position = Position.start()
        for second, expected in ((1, -1), (0, 0)):
            with self.subTest(second=second):
                search = Search(position, solver=True)
                safe = Edge("b0c2", 0.1, Node(position.play("b0c2")))
                bad = Edge("a0a1", 0.9, Node(position.play("a0a1"), proven=1))
                search.root.edges = [bad, safe]
                search.update_proofs([search.root])
                self.assertIsNone(search.root.proven)
                self.assertEqual(search.choice(), safe.move)
                safe.child.proven = second
                search.update_proofs([search.root])
                self.assertEqual(search.root.proven, expected)
                if second == 0:
                    self.assertEqual(search.choice(), safe.move)


if __name__ == "__main__":
    unittest.main()
