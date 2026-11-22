"""Ming-Reversi: a 1.7 MB Othello engine (MingNet policy-value network + Gumbel MCTS)."""

from ._native import Board, Color, TurnEvent
from .engine import Analysis, Engine, MoveInfo, load_model, parse_square, square_name
from .network import MingNet
from .search import MCTS, search_params, solve_endgame

__version__ = "1.0.0"
__all__ = ["Analysis", "Board", "Color", "Engine", "MCTS", "MingNet", "MoveInfo", "TurnEvent",
           "load_model", "parse_square", "search_params", "solve_endgame", "square_name"]
