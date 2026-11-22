"""High-level engine: load the bundled weights, pick moves, analyse positions."""

from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch

from ._native import Board
from .network import MingNet
from .search import MCTS, search_params, solve_endgame

WEIGHTS = Path(__file__).with_name("weights") / "ming-reversi-high1.pt"


def square_name(square: int) -> str:
    """0 -> 'a1', 63 -> 'h8'."""
    return "abcdefgh"[square % 8] + str(square // 8 + 1)


def parse_square(name: str) -> int:
    name = name.strip().lower()
    if len(name) != 2 or name[0] not in "abcdefgh" or name[1] not in "12345678":
        raise ValueError(f"not a square: {name!r}")
    return (int(name[1]) - 1) * 8 + "abcdefgh".index(name[0])


def load_model(path=WEIGHTS, device=None) -> MingNet:
    """MingNet with the given weights, in eval mode; FP16 on GPUs."""
    if device is None:
        device = "cuda" if torch.cuda.is_available() else "cpu"
    saved = torch.load(path, map_location="cpu", weights_only=True)
    model = MingNet(**saved["config"])
    model.load_state_dict({k: v.float() for k, v in saved["state_dict"].items()})
    model = model.to(device).eval().requires_grad_(False)
    if torch.device(device).type == "cuda":
        model.half()
    return model


@dataclass
class MoveInfo:
    move: str
    visits: int
    value: float   # mean search value after this move, P(win) - P(loss) for the side to move


@dataclass
class Analysis:
    best: str
    value: float          # P(win) - P(loss) for the side to move; exact -1/0/+1 when solved
    exact: bool
    moves: list[MoveInfo]


class Engine:
    def __init__(self, model: MingNet, *, workers: int = 4):
        self.model = model
        self.workers = workers

    @classmethod
    def load(cls, path=WEIGHTS, device=None, workers: int = 4) -> "Engine":
        return cls(load_model(path, device), workers=workers)

    def analyze(self, board: Board, simulations: int = 400) -> Analysis:
        if board.is_terminal():
            raise ValueError("the game is over")
        result = MCTS([board], workers=self.workers).search(self.model, simulations=simulations)
        if result.solved[0]:
            optimal = np.flatnonzero(result.policy[0])
            moves = [MoveInfo(square_name(int(a)), 0, float(result.values[0])) for a in optimal]
            return Analysis(square_name(int(result.actions[0])), float(result.values[0]), True, moves)
        visits, sums = result.visits[0], result.value_sums[0]
        order = np.argsort(-visits)
        moves = [MoveInfo(square_name(int(a)), int(visits[a]), float(sums[a] / visits[a]))
                 for a in order if visits[a] > 0]
        return Analysis(square_name(int(result.actions[0])), float(result.values[0]), False, moves)

    def best_move(self, board: Board, simulations: int = 400) -> int:
        """Square index (0..63) of the engine's move."""
        return parse_square(self.analyze(board, simulations).best)


__all__ = ["Analysis", "Engine", "MoveInfo", "WEIGHTS", "load_model", "parse_square", "search_params",
           "solve_endgame", "square_name"]
