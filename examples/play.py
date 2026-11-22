"""Play Ming-Reversi in the terminal.

    python examples/play.py                 # you are black
    python examples/play.py --white --simulations 800
"""
import argparse
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ming_reversi import Board, Color, Engine, parse_square, square_name  # noqa: E402


def show(board):
    grid = board.to_grid()
    legal = board.legal_moves()
    print("\n    a b c d e f g h")
    for r in range(8):
        cells = []
        for c in range(8):
            v = grid[r, c]
            cells.append("●" if v == 1 else "○" if v == -1 else "·" if legal >> (r * 8 + c) & 1 else " ")
        print(f"  {r + 1} " + " ".join(cells))
    b, w = board.counts()
    print(f"  ● {b}   ○ {w}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--white", action="store_true", help="play white (the engine moves first)")
    ap.add_argument("--simulations", type=int, default=400)
    a = ap.parse_args()
    engine = Engine.load()
    me = Color.WHITE if a.white else Color.BLACK
    board = Board()
    while not board.is_terminal():
        show(board)
        if board.to_play == me:
            try:
                move = parse_square(input("your move (e.g. d3): "))
            except ValueError as e:
                print(e)
                continue
            if not board.is_legal(move):
                print("illegal move")
                continue
        else:
            analysis = engine.analyze(board, a.simulations)
            move = parse_square(analysis.best)
            note = "exact" if analysis.exact else f"{analysis.value:+.2f}"
            print(f"engine plays {analysis.best} ({note})")
        board.play(move)
    show(board)
    b, w = board.counts()
    print("draw" if b == w else ("black" if b > w else "white") + " wins")


if __name__ == "__main__":
    main()
