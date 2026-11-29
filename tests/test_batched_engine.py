"""Checks the C++ engine against the Python rule wrapper and reference algorithms."""

import math
import random

import unittest

import numpy as np

from ming_xiangqi import batched as xe
from ming_xiangqi.rules import TERMINAL_CAUSES, Position, action_index, encode_position


def test_encoding_and_legal_moves_match_python_rules():
    rng = random.Random(20261129)
    lines = [["h0g2", "h9g7", "g2h0", "g7h9"] * 3]  # forced repetitions
    lines += [None] * 24
    for script in lines:
        position, moves = Position.start(), []
        for ply in range(140 if script is None else len(script) + 1):
            legal, outcome = position.rules()
            pieces, rules, actions, absolute, count = xe.debug_position(moves)
            if outcome is not None:
                assert count == -2 - TERMINAL_CAUSES.index(outcome[1])
                break
            py_pieces, _, py_rules = encode_position(position, frames=1)
            assert np.array_equal(pieces, py_pieces[0])
            assert np.allclose(rules, py_rules)
            names = sorted(xe.square_name(a // 90) + xe.square_name(a % 90) for a in absolute)
            assert names == sorted(legal)
            assert sorted(actions.tolist()) == sorted(action_index(m, position.black) for m in legal)
            if script is not None and ply == len(script):
                break
            move = script[ply] if script is not None else rng.choice(legal)
            moves.append(move)
            position = position.play(move)
    # The scripted line really produced repeated positions.
    assert xe.debug_position(lines[0][:8])[1][1] == 1.0


def reference_sequence(m, n):
    if m <= 1:
        return list(range(n))
    log2max = math.ceil(math.log2(m))
    seq, visits, considered = [], [0] * m, m
    while len(seq) < n:
        extra = max(1, n // (log2max * considered))
        for _ in range(extra):
            seq.extend(visits[:considered])
            for i in range(considered):
                visits[i] += 1
        considered = max(2, considered // 2)
    return seq[:n]


def check_sequential_halving(m, n):
    seq, phases = xe.sequence_of_visits(m, n)
    assert seq.tolist() == reference_sequence(m, n)
    assert (np.diff(phases) >= 0).all()


def run(pool, networks):
    xe.drive([pool], networks, nets=sorted(networks))
    return pool.drain_records(), pool.drain_samples()


MATES = [("4k4/4a3R/9/9/9/9/9/9/4K4/9 w - - 0 1", "i8i9", 1),
         ("9/4k4/9/9/9/9/9/9/4A3r/4K4 b - - 0 1", "i1i0", -1)]


def check_mate_in_one(player, fen, move, red_value):
    player = dict(player, mate_nodes=0)
    config = xe.pool_config([player, player], mode=1, concurrent=1, max_plies=4, threads=1)
    records, _ = run(xe.Pool(config, [f"{fen};"], [(0, 0)], pin=False), {0: xe.UniformNetwork()})
    assert len(records) == 1
    assert records[0]["moves"][0] == move
    assert (records[0]["red_value"], records[0]["cause"]) == (red_value, "mate")


def check_mate_proof(fen, move, red_value):
    config = xe.pool_config([dict(sims=8)], mode=0, concurrent=1, total_games=1, threads=1)
    records, samples = run(xe.Pool(config, [f"{fen};"], pin=False), {0: xe.UniformNetwork()})
    assert records[0]["cause"] == "mate_proof" and records[0]["red_value"] == red_value
    assert records[0]["moves"] == [move]
    assert len(samples["z"]) == 1
    assert samples["z"][0].tolist() == [1.0, 0.0, 0.0]  # the mover wins
    assert samples["policy_count"][0] == 1 and samples["policy_prob"][0, 0] == 1.0


def check_selfplay_samples(records, samples, openings):
    by_game = {}
    for i, game in enumerate(samples["meta"][:, 0]):
        by_game.setdefault(int(game), []).append(i)
    assert sorted(by_game) == sorted(r["game"] for r in records)
    for record in records:
        rows = by_game[record["game"]]
        assert len(rows) == record["plies"]
        position = Position.start()
        for move in openings[record["opening"]].split():
            position = position.play(move)
        for ply, (row, move) in enumerate(zip(rows, record["moves"])):
            assert samples["meta"][row, 1] == ply
            pieces, _, rules = encode_position(position, frames=1)
            assert np.array_equal(samples["pieces"][row], pieces[0])
            assert np.allclose(samples["rules"][row], rules)
            black = bool(samples["meta"][row, 3])
            assert black == position.black
            count = samples["policy_count"][row]
            last = ply == len(rows) - 1
            if last and record["cause"] in ("mate_proof", "solved"):
                # Proven results: exact value target; a proven win has the proving move as one-hot policy.
                mover_value = record["red_value"] * (-1 if black else 1)
                assert samples["root_wdl"][row].tolist() == [float(mover_value == 1), float(mover_value == 0),
                                                             float(mover_value == -1)]
                if mover_value == 1:
                    assert count == 1 and samples["policy_idx"][row, 0] == action_index(move, position.black)
                else:
                    assert count == 0
                assert move in position.rules()[0]
            elif count:
                assert abs(samples["policy_prob"][row, :count].sum() - 1) < 1e-4
                legal, _ = position.rules()
                assert sorted(samples["policy_idx"][row, :count].tolist()) == sorted(
                    action_index(m, position.black) for m in legal)
            if record["red_value"] is None:
                assert samples["z_known"][row] == 0
            else:
                value = -record["red_value"] if black else record["red_value"]
                assert samples["z"][row].tolist() == [float(value == 1), float(value == 0), float(value == -1)]
            assert abs(samples["root_wdl"][row].sum() - 1) < 1e-4
            position = position.play(move)


def check_selfplay(player):
    # Odd-length openings make black the first mover after the opening.
    openings = ["", "h2e2", "h2e2 h9g7 b0c2"]
    config = xe.pool_config([player], mode=0, concurrent=6, total_games=9, leaves_per_game=4, max_plies=50,
                            threads=4, seed=5)
    records, samples = run(xe.Pool(config, openings, pin=False), {0: xe.UniformNetwork()})
    assert len(records) == 9
    assert {r["cause"] for r in records} <= {"ply_cap", "mate", "stalemate", "repetition", "material",
                                            "no_capture", "mate_proof", "resign", "solved"}
    check_selfplay_samples(records, samples, openings)


def check_solver_proves_root(fen, move, red_value):
    player = dict(algorithm=xe.PUCT, sims=4000, mate_nodes=0, mate_child_nodes=0, solver=1)
    config = xe.pool_config([player, player], mode=1, concurrent=1, max_plies=4, threads=1)
    pool = xe.Pool(config, [f"{fen};"], [(0, 0)], pin=False)
    xe.drive([pool], {0: xe.UniformNetwork()})
    stats = pool.stats()
    record = pool.drain_records()[0]
    assert record["moves"][0] == move and record["red_value"] == red_value
    assert stats["solved_roots"] >= 1
    # The proof stops the search long before the 4000-simulation budget.
    assert stats["simulations"] < 4000


def test_arena_alternates_players_and_colours():
    players = [dict(algorithm=xe.GUMBEL, sims=16, net=0), dict(algorithm=xe.PUCT, sims=16, net=1)]
    config = xe.pool_config(players, mode=1, concurrent=4, max_plies=30, leaves_per_game=2, threads=2)
    schedule = [(0, 0), (0, 1), (1, 0), (1, 1)]
    pool = xe.Pool(config, ["", "h2e2 h9g7"], schedule, pin=False)
    records, samples = run(pool, {0: xe.UniformNetwork(), 1: xe.UniformNetwork()})
    assert sorted((r["opening"], r["red_player"]) for r in records) == schedule
    assert len(samples["z"]) == 0
    for record in records:
        position = Position.start()
        for move in ["", "h2e2 h9g7"][record["opening"]].split() + record["moves"]:
            legal, outcome = position.rules()
            assert outcome is None and move in legal
            position = position.play(move)


class EngineTests(unittest.TestCase):
    def test_encoding_and_legal_moves(self):
        test_encoding_and_legal_moves_match_python_rules()

    def test_sequential_halving(self):
        for m, n in [(1, 5), (2, 7), (4, 16), (16, 32), (16, 64), (16, 200), (8, 3), (32, 100)]:
            with self.subTest(m=m, n=n):
                check_sequential_halving(m, n)

    def test_mate_in_one(self):
        for player in (dict(algorithm=xe.PUCT, sims=96), dict(algorithm=xe.GUMBEL, sims=96, gumbel_m=192)):
            for fen, move, value in MATES:
                with self.subTest(player=player, fen=fen):
                    check_mate_in_one(player, fen, move, value)

    def test_solver_proves_root(self):
        for fen, move, value in MATES:
            with self.subTest(fen=fen):
                check_solver_proves_root(fen, move, value)

    def test_mate_in_one_without_solver(self):
        for fen, move, value in MATES:
            with self.subTest(fen=fen):
                check_mate_in_one(dict(algorithm=xe.PUCT, sims=96, solver=0), fen, move, value)

    def test_mate_proof(self):
        for fen, move, value in MATES:
            with self.subTest(fen=fen):
                check_mate_proof(fen, move, value)

    def test_selfplay(self):
        for player in (dict(algorithm=xe.GUMBEL, sims=16, sims_fast=4, p_full=0.5, gumbel_m=8, gumbel_noise=1),
                       dict(algorithm=xe.PUCT, sims=24, dirichlet_alpha=0.3, dirichlet_frac=0.25, temp_plies=20),
                       dict(algorithm=xe.GUMBEL, sims=64, gumbel_m=16, gumbel_noise=1, mate_nodes=0),
                       dict(algorithm=xe.PUCT, sims=24, solver=0, mate_child_nodes=0)):
            with self.subTest(player=player):
                check_selfplay(player)

    def test_arena(self):
        test_arena_alternates_players_and_colours()


if __name__ == "__main__":
    unittest.main()