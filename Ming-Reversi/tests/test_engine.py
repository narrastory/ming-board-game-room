import random

import numpy as np
import pytest
import torch

import ming_reversi as mr
from ming_reversi.network import GATHER


def random_board(rng, plies):
    b = mr.Board()
    for _ in range(plies):
        legal = b.legal_moves()
        if not legal:
            break
        b.play(rng.choice([n for n in range(64) if legal >> n & 1]))
    return b


def brute_legal(own, opp):
    legal = 0
    for sq in range(64):
        if (own | opp) >> sq & 1:
            continue
        r, c = divmod(sq, 8)
        for dr, dc in [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)]:
            rr, cc, seen = r + dr, c + dc, 0
            while 0 <= rr < 8 and 0 <= cc < 8 and opp >> (rr * 8 + cc) & 1:
                rr, cc, seen = rr + dr, cc + dc, seen + 1
            if seen and 0 <= rr < 8 and 0 <= cc < 8 and own >> (rr * 8 + cc) & 1:
                legal |= 1 << sq
                break
    return legal


def test_opening():
    b = mr.Board()
    assert b.counts() == (2, 2) and b.to_play == mr.Color.BLACK
    assert sorted(mr.square_name(s) for s in range(64) if b.legal_moves() >> s & 1) == ["c4", "d3", "e6", "f5"]
    b.play(mr.parse_square("d3"))
    assert b.counts() == (4, 1) and b.to_play == mr.Color.WHITE


def test_legal_moves_match_brute_force():
    rng = random.Random(0)
    for _ in range(300):
        b = random_board(rng, rng.randint(0, 58))
        if b.is_terminal():
            continue
        black, white, turn = b.snapshot()
        own, opp = (black, white) if turn == mr.Color.BLACK else (white, black)
        assert b.legal_moves() == brute_legal(own, opp)


def test_endgame_solver_matches_minimax():
    def minimax(board):
        if board.is_terminal():
            return board.outcome_for(board.to_play)
        best = -2
        for sq in range(64):
            if board.legal_moves() >> sq & 1:
                child = board.after(sq)
                v = child.outcome_for(board.to_play) if child.is_terminal() else (
                    minimax(child) * (1 if child.to_play == board.to_play else -1))
                best = max(best, v)
        return best
    rng = random.Random(1)
    checked = 0
    while checked < 25:
        b = random_board(rng, 52)
        if b.is_terminal():
            continue
        value, _ = mr.solve_endgame(b)
        assert value == minimax(b)
        checked += 1


@pytest.fixture(scope="module")
def model():
    return mr.load_model(device="cpu").float()


def test_model_shapes_and_masking(model):
    b = mr.Board()
    out = model(torch.from_numpy(b.encode()[None]))
    p = out.logits.softmax(-1)[0]
    assert out.wdl.shape == (1, 3) and out.score.shape == (1,) and out.ownership.shape == (1, 64)
    legal = [s for s in range(64) if b.legal_moves() >> s & 1]
    assert abs(float(p[legal].sum()) - 1) < 1e-5


def test_model_is_nearly_symmetric(model):
    rng = random.Random(2)
    b = random_board(rng, 20)
    x = torch.from_numpy(b.encode()[None]).repeat(8, 1, 1, 1)
    g = torch.from_numpy(GATHER)
    xs = torch.stack([x[s].flatten(1)[:, g[s]].reshape(4, 8, 8) for s in range(8)])
    with torch.no_grad():
        out = model(xs)
    values = out.value()
    assert float(values.max() - values.min()) < 0.2


def test_engine_plays_legal_moves():
    engine = mr.Engine(mr.load_model(device="cpu"))
    b = mr.Board()
    for _ in range(6):
        move = engine.best_move(b, simulations=32)
        assert b.is_legal(move)
        b.play(move)


def test_engine_solves_endgames_exactly():
    engine = mr.Engine(mr.load_model(device="cpu"))
    rng = random.Random(3)
    while True:
        b = random_board(rng, 50)
        if not b.is_terminal():
            break
    analysis = engine.analyze(b, simulations=16)
    value, optimal = mr.solve_endgame(b)
    assert analysis.exact and analysis.value == value
    assert optimal >> mr.parse_square(analysis.best) & 1
