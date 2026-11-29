"""High-level engine: load the bundled weights, analyse positions, pick moves."""

from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch

from ._native import Board, SearchConfig, SearchForest
from .network import QuoridorNet
from .notation import action_name

WEIGHTS = Path(__file__).with_name("weights") / "ming-quoridor-v1.pt"


def load_model(path=WEIGHTS, device=None) -> QuoridorNet:
    """QuoridorNet with the given weights (a plain or wrapped ``state_dict``), in eval mode."""
    if device is None:
        device = "cuda" if torch.cuda.is_available() else "cpu"
    data = torch.load(path, map_location="cpu", weights_only=True)
    if isinstance(data, dict) and "state_dict" in data:
        data = data["state_dict"]
    model = QuoridorNet()
    model.load_state_dict(data, strict=True)
    return model.to(device).eval().requires_grad_(False)


@dataclass
class MoveInfo:
    move: str
    visits: int
    policy: float  # Gumbel improved-policy probability at the root


@dataclass
class Analysis:
    best: str
    action: int
    value: float  # P(win) - P(loss) for the side to move
    solved: bool  # the side to move can reach its goal row immediately
    moves: list[MoveInfo]


class Engine:
    def __init__(self, model: QuoridorNet, *, workers: int = 1):
        self.model = model
        self.workers = workers

    @classmethod
    def load(cls, path=WEIGHTS, device=None, workers: int = 1) -> "Engine":
        return cls(load_model(path, device), workers=workers)

    def analyze(self, board: Board, simulations: int = 128) -> Analysis:
        if board.winner is not None:
            raise ValueError("the game is over")
        config = SearchConfig()
        config.workers = self.workers
        root = SearchForest([board], config=config).search(
            self.model.predict_live, simulations, self_play=False).roots[0]
        visits = np.asarray(root.visits)
        policy = np.asarray(root.policy)
        order = np.argsort(-visits, kind="stable")
        moves = [MoveInfo(action_name(int(a)), int(visits[a]), float(policy[a])) for a in order if visits[a]]
        return Analysis(action_name(root.action), root.action, float(root.value), bool(root.solved), moves)

    def best_move(self, board: Board, simulations: int = 128) -> int:
        """Engine action index (0..208) for the side to move."""
        return self.analyze(board, simulations).action


__all__ = ["Analysis", "Engine", "MoveInfo", "WEIGHTS", "load_model"]
