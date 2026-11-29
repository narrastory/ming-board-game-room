"""High-level engine: load the bundled weights, pick moves, analyse positions."""

from contextlib import nullcontext
from dataclasses import dataclass

import numpy as np
import torch

from . import WEIGHTS
from ._native import Board, Color, SearchConfig, SearchForest
from .network import BOARD_SIZE, GomokuNet

COLUMNS = "abcdefghijklmno"


def square_name(action: int) -> str:
    """Row-major action index -> name: 0 -> 'a1', 112 -> 'h8', 224 -> 'o15'."""
    if not 0 <= action < BOARD_SIZE * BOARD_SIZE:
        raise ValueError(f"not an action: {action}")
    row, col = divmod(action, BOARD_SIZE)
    return f"{COLUMNS[col]}{row + 1}"


def parse_square(name: str) -> int:
    """'h8' -> 112. Columns a-o, rows 1-15; the index is (row - 1) * 15 + column."""
    name = name.strip().lower()
    if len(name) < 2 or name[0] not in COLUMNS or not name[1:].isdigit() or not 1 <= int(name[1:]) <= BOARD_SIZE:
        raise ValueError(f"not a square: {name!r}")
    return (int(name[1:]) - 1) * BOARD_SIZE + COLUMNS.index(name[0])


def load_model(path=WEIGHTS, device=None) -> GomokuNet:
    """GomokuNet (FP32 parameters) with the given state dict, in eval mode."""
    if device is None:
        device = "cuda" if torch.cuda.is_available() else "cpu"
    model = GomokuNet()
    model.load_state_dict(torch.load(path, map_location="cpu", weights_only=True))
    return model.to(device).eval().requires_grad_(False)


@dataclass
class MoveInfo:
    move: str
    action: int
    visits: int
    value: float   # mean search value after this move, P(win) - P(loss) for the side to move


@dataclass
class Analysis:
    best: str
    action: int
    value: float   # P(win) - P(loss) for the side to move; -1/+1 when the search proved the result
    solved: bool
    moves: list[MoveInfo]


class Engine:
    """GomokuNet + native MCTS. On CUDA GPUs with BF16 support, inference runs under BF16 autocast."""

    def __init__(self, model: GomokuNet, *, workers: int = 4, config: SearchConfig | None = None):
        self.model = model
        self.workers = workers
        self.config = config if config is not None else SearchConfig()
        device = next(model.parameters()).device
        self.bf16 = device.type == "cuda" and torch.cuda.is_bf16_supported()
        self.device_type = device.type

    @classmethod
    def load(cls, path=WEIGHTS, device=None, workers: int = 4, config: SearchConfig | None = None) -> "Engine":
        return cls(load_model(path, device), workers=workers, config=config)

    def _autocast(self):
        if self.bf16:
            return torch.autocast(device_type=self.device_type, dtype=torch.bfloat16)
        return nullcontext()

    def search(self, board: Board, simulations: int = 128, seed: int = 0) -> dict:
        """Raw native search report for one position (see ``SearchForest.search``)."""
        if board.is_terminal():
            raise ValueError("the game is over")
        forest = SearchForest.from_boards([board], workers=self.workers, seed=seed, config=self.config)
        with self._autocast():
            return forest.search(self.model, simulations=simulations, self_play=False)

    def analyze(self, board: Board, simulations: int = 128) -> Analysis:
        report = self.search(board, simulations)
        action, value, solved = int(report["actions"][0]), float(report["values"][0]), bool(report["solved"][0])
        visits, sums = report["visits"][0], report["value_sums"][0]
        order = np.argsort(-visits, kind="stable")
        moves = [MoveInfo(square_name(int(a)), int(a), int(visits[a]), float(sums[a] / visits[a]))
                 for a in order if visits[a] > 0]
        return Analysis(square_name(action), action, value, solved, moves)

    def best_move(self, board: Board, simulations: int = 128) -> int:
        """Action index (row * 15 + column) of the engine's move."""
        report = self.search(board, simulations)
        if report["solved"][0] and report["values"][0] < 0:
            # Proven loss: still block the opponent's most likely five instead of resigning arbitrarily.
            opponent = Color.WHITE if board.to_play == Color.BLACK else Color.BLACK
            blocks = board.winning_moves(opponent)
            if len(blocks) > 1:
                with self._autocast():
                    priors, _ = self.model.predict_live(board.encode()[None])
                return max(blocks, key=lambda action: priors[0, action])
        return int(report["actions"][0])
