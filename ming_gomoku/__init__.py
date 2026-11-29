"""Ming-Gomoku: 15x15 freestyle Gomoku engine (GomokuNet policy-value network + native MCTS).

The network (``ming_gomoku.network``) is pure PyTorch. Board, search and Engine come from the
compiled ``ming_gomoku._native`` extension and are imported lazily, so the network and the
bundled weights can be used (e.g. for ONNX export) without building the extension.
"""

from importlib import import_module
from pathlib import Path

from .network import BOARD_SIZE, NUM_ACTIONS, GomokuNet, GomokuOutput

__version__ = "1.0.0"
WEIGHTS = Path(__file__).with_name("weights") / "ming-gomoku-v1.pt"

_LAZY = {
    "Board": "._native", "Color": "._native", "Outcome": "._native",
    "SearchConfig": "._native", "SearchForest": "._native",
    "Analysis": ".engine", "Engine": ".engine", "MoveInfo": ".engine",
    "load_model": ".engine", "parse_square": ".engine", "square_name": ".engine",
}
__all__ = ["BOARD_SIZE", "NUM_ACTIONS", "WEIGHTS", "GomokuNet", "GomokuOutput", *_LAZY]


def __getattr__(name):
    if name in _LAZY:
        value = getattr(import_module(_LAZY[name], __name__), name)
        globals()[name] = value
        return value
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
