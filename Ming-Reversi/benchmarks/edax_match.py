"""Match Ming-Reversi against Edax (https://github.com/abulmo/edax-reversi) over the NBoard protocol.

Edax is not bundled (GPL-3.0): download a release and its eval.dat, then pass --edax.
Openings: fixed random 8-move lines (seeded), each played twice with colours swapped. Edax runs
at a fixed depth, single-threaded, opening book off; one Edax process per worker thread.

    python benchmarks/edax_match.py --edax path/to/wEdax-x86-64-v3.exe --depth 10 --pairs 100
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
from random import Random
import subprocess
import sys
from time import perf_counter

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ming_reversi import MCTS, Board, Color, load_model, search_params  # noqa: E402


def opening(seed, pair, plies):
    rng = Random((seed << 32) + pair)
    while True:
        board = Board()
        for _ in range(plies):
            legal = board.legal_moves()
            if not legal:
                break
            board.play(rng.choice([n for n in range(64) if legal >> n & 1]))
        if not board.is_terminal() and 64 - sum(board.counts()) == 60 - plies:
            return board


class Edax:
    def __init__(self, exe, depth):
        exe = Path(exe).resolve()
        self.p = subprocess.Popen([str(exe), "-nboard", "-q", "-n", "1", "-book-usage", "off"], cwd=exe.parent,
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                  text=True, bufsize=1)
        self.send("nboard 1")
        self.send(f"set depth {depth}")
        self.send("ping 0")
        self.until("pong 0")

    def send(self, line):
        self.p.stdin.write(line + "\n")
        self.p.stdin.flush()

    def until(self, prefix):
        while True:
            line = self.p.stdout.readline()
            if not line:
                raise RuntimeError("Edax exited")
            if line.startswith(prefix):
                return line.strip()

    def move(self, board):
        black, white, turn = board.snapshot()
        cells = "".join("*" if black >> s & 1 else "O" if white >> s & 1 else "-" for s in range(64))
        self.send(f"set game (;GM[Othello]PC[NBoard]TY[8]BO[8 {cells} {'*' if turn == Color.BLACK else 'O'}];)")
        self.send("go")
        reply = self.until("===").split()[1].lower()
        return (int(reply[1]) - 1) * 8 + "abcdefgh".index(reply[0])

    def close(self):
        try:
            self.send("quit")
            self.p.wait(5)
        except Exception:
            self.p.kill()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--edax", required=True, help="path to the Edax executable (eval.dat in its data/ folder)")
    ap.add_argument("--depth", type=int, default=10)
    ap.add_argument("--pairs", type=int, default=100, help="openings; each is played with both colours")
    ap.add_argument("--simulations", type=int, default=400)
    ap.add_argument("--edax-processes", type=int, default=16)
    ap.add_argument("--workers", type=int, default=8, help="Ming-Reversi search threads")
    ap.add_argument("--seed", type=int, default=4242)
    a = ap.parse_args()
    model = load_model()
    engines = [Edax(a.edax, a.depth) for _ in range(a.edax_processes)]
    boards, ours = [], []
    for pair in range(a.pairs):
        b = opening(a.seed, pair, 8)
        boards += [b, Board.from_snapshot(*b.snapshot())]
        ours += [Color.BLACK, Color.WHITE]
    t0 = perf_counter()
    our_moves = our_time = edax_moves = edax_time = 0
    with ThreadPoolExecutor(len(engines)) as pool:
        while live := [i for i, b in enumerate(boards) if not b.is_terminal()]:
            mine = [i for i in live if boards[i].to_play == ours[i]]
            theirs = [i for i in live if boards[i].to_play != ours[i]]
            if mine:
                t = perf_counter()
                result = MCTS([boards[i] for i in mine], workers=a.workers, params=search_params()).search(
                    model, simulations=a.simulations)
                for i, action in zip(mine, result.actions):
                    boards[i].play(int(action))
                our_time += perf_counter() - t
                our_moves += len(mine)
            if theirs:
                t = perf_counter()
                chunks = [theirs[k::len(engines)] for k in range(len(engines))]
                for moves in pool.map(lambda k: [(i, engines[k].move(boards[i])) for i in chunks[k]],
                                      range(len(engines))):
                    for i, square in moves:
                        if not boards[i].is_legal(square):
                            raise RuntimeError(f"Edax played an illegal move {square}")
                        boards[i].play(square)
                edax_time += perf_counter() - t
                edax_moves += len(theirs)
    for e in engines:
        e.close()
    wins = draws = losses = 0
    margins = []
    for b, c in zip(boards, ours):
        result = b.outcome_for(c)
        nb, nw = b.counts()
        margin = (nb - nw) if c == Color.BLACK else (nw - nb)
        assert (margin > 0) == (result == 1) and (margin < 0) == (result == -1)
        wins, draws, losses = wins + (result == 1), draws + (result == 0), losses + (result == -1)
        margins.append(margin)
    n = len(boards)
    print(json.dumps({"edax_depth": a.depth, "simulations": a.simulations, "games": n, "wins": wins,
                      "draws": draws, "losses": losses, "score": (wins + draws / 2) / n,
                      "mean_disc_margin": sum(margins) / n,
                      "median_disc_margin": sorted(margins)[n // 2],
                      "seconds": round(perf_counter() - t0)}))


if __name__ == "__main__":
    main()
