"""Analyse a position given as a move list, e.g.  python examples/analyze.py f5d6c3d3c4"""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ming_reversi import Board, Engine, parse_square  # noqa: E402

moves = sys.argv[1] if len(sys.argv) > 1 else ""
board = Board()
for i in range(0, len(moves), 2):
    board.play(parse_square(moves[i:i + 2]))
analysis = Engine.load().analyze(board, simulations=1000)
print(f"best {analysis.best}, value {analysis.value:+.3f}{' (exact)' if analysis.exact else ''}")
for m in analysis.moves[:8]:
    print(f"  {m.move}  visits {m.visits:5d}  value {m.value:+.3f}")
