"""Play paired Xiangqi games against Fairy-Stockfish and replay short checking-win tactics.

Reproduces the numbers in benchmarks/strength-report.zh-CN.md (see README, "Reproducing the benchmark").
Summarize the resulting games.jsonl with benchmarks/summarize_strength.py.
"""

import argparse
import hashlib
import json
from pathlib import Path
from queue import Empty, Queue
import re
import subprocess
import sys
from threading import Thread
from time import perf_counter

import torch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from ming_xiangqi.engine import STANDARD, STANDARD_OPTIONS, choose_move  # noqa: E402
from ming_xiangqi.network import DEFAULT_WEIGHTS  # noqa: E402
from ming_xiangqi.rules import MATE_AVAILABLE, NATIVE_LIBRARY, START_FEN, Position  # noqa: E402
from ming_xiangqi.search import Evaluator, Search  # noqa: E402


DATA = Path(__file__).resolve().parent / "data"
OPENINGS = DATA / "openings.json"
TACTICS = DATA / "tactical_cases.json"
GRAPH_SIZES = (1, 4, 8, 16)
MODEL_OPTIONS = STANDARD_OPTIONS
UCI_SQUARE = re.compile(r"([a-i])(10|[1-9])")
PROFILES = {"classical-3": (False, 3), "classical-6": (False, 6),
            "nnue-3": (True, 3), "nnue-5": (True, 5), "nnue-6": (True, 6)}


def replay(moves):
    position = Position.start()
    for move in moves:
        legal, outcome = position.rules()
        if outcome is not None or move not in legal:
            raise ValueError(f"Invalid recorded move {move} at {position.fen}")
        position = position.play(move)
    return position


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def to_uci_move(move):
    return f"{move[0]}{int(move[1]) + 1}{move[2]}{int(move[3]) + 1}"


class Fairy:
    def __init__(self, exe, nnue, depth):
        self.exe, self.nnue, self.depth = exe, nnue, depth
        self.lines = Queue()

    def __enter__(self):
        self.process = subprocess.Popen(
            [str(self.exe.resolve())], cwd=self.exe.parent, stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8",
        )
        Thread(target=self.read_output, daemon=True).start()
        try:
            lines = self.command("uci", "uciok")
            self.name = next(line.removeprefix("id name ") for line in lines if line.startswith("id name "))
            commands = ["setoption name UCI_Variant value xiangqi", "setoption name Threads value 1",
                        "setoption name Hash value 16", "setoption name UCI_LimitStrength value false",
                        f"setoption name Use NNUE value {str(self.nnue).lower()}", "isready"]
            self.command("\n".join(commands), "readyok")
        except BaseException:
            self.__exit__()
            raise
        return self

    def read_output(self):
        for line in self.process.stdout:
            self.lines.put(line.strip())
        self.lines.put(None)

    def command(self, command, expected):
        self.process.stdin.write(command + "\n")
        self.process.stdin.flush()
        lines = []
        try:
            while True:
                line = self.lines.get(timeout=20)
                if line is None:
                    raise RuntimeError(f"Fairy-Stockfish exited before {expected}: {lines}")
                lines.append(line)
                if line.split()[:1] == [expected]:
                    return lines
        except Empty as error:
            raise RuntimeError(f"Timed out waiting for {expected}: {lines}") from error

    def new_game(self):
        self.command("ucinewgame\nisready", "readyok")

    def move(self, moves):
        sequence = " ".join(map(to_uci_move, moves))
        lines = self.command(f"position fen {START_FEN} moves {sequence}\ngo depth {self.depth}", "bestmove")
        mode = "NNUE evaluation using" if self.nnue else "classical evaluation enabled"
        if not any(mode in line for line in lines):
            raise RuntimeError(f"Unexpected Fairy-Stockfish evaluation mode: {lines}")
        best = lines[-1].split()[1]
        if re.fullmatch(UCI_SQUARE.pattern * 2, best) is None:
            raise RuntimeError(f"Unexpected Fairy-Stockfish move: {best}")
        return UCI_SQUARE.sub(lambda square: square[1] + str(int(square[2]) - 1), best)

    def __exit__(self, *_):
        if self.process.poll() is None:
            try:
                self.process.stdin.write("quit\n")
                self.process.stdin.flush()
                self.process.wait(timeout=5)
            except (OSError, subprocess.TimeoutExpired):
                self.process.kill()
                self.process.wait()
        self.process.stdin.close()
        self.process.stdout.close()


def play_game(opening, model_black, evaluator, opponent, max_plies):
    opening_moves = opening["plies"]
    position = replay(opening_moves)
    if position.fen != opening["fen"]:
        raise RuntimeError(f"Stored opening FEN mismatch: {opening['game_id']}")
    search = Search(position, track_draws=True, solver=True)
    plies, search_ms, new_visits = [], [], []
    opponent.new_game()
    legal, outcome = position.rules()
    while outcome is None and len(plies) < max_plies:
        if position.black == model_black:
            before = search.root.visits
            start = perf_counter()
            move = choose_move(position, evaluator, search=search, **STANDARD, **MODEL_OPTIONS)
            search_ms.append(1000 * (perf_counter() - start))
            new_visits.append(search.root.visits - before)
        else:
            move = opponent.move(opening_moves + plies)
        if move not in legal:
            raise RuntimeError(f"Illegal move {move} at {position.fen}")
        plies.append(move)
        position = position.play(move)
        search.advance(move, position)
        legal, outcome = position.rules()
    if outcome is None:
        value, reason = None, "ply_cap"
    else:
        side_to_move_value, reason = outcome
        value = side_to_move_value if position.black == model_black else -side_to_move_value
    return {"opening_id": opening["game_id"], "model_color": "black" if model_black else "red",
            "model_value": value, "cause": reason, "plies": plies, "final_fen": position.fen,
            "model_search_ms": [round(ms, 3) for ms in search_ms], "model_new_visits": new_visits}


def tactics(evaluator):
    cases = json.loads(TACTICS.read_text(encoding="utf-8"))["positions"]
    modes = {"policy": (False, {"nodes": 1, "batch_size": 1}),
             "mcts": (False, STANDARD), "standard": (True, STANDARD)}
    for case in cases:
        position = Position.from_fen(case["fen"])
        for mode, (solver, budget) in modes.items():
            search = Search(position, track_draws=True, solver=solver)
            move = choose_move(position, evaluator, search=search, **budget, **MODEL_OPTIONS)
            if move not in position.rules()[0]:
                raise RuntimeError(f"Illegal tactical move {move} in {case['id']}")
            yield {"case": case["id"], "mode": mode, "move": move,
                   "hit": move in case["checking_win_moves"], "proof": search.root.proof_source}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", type=Path, help="Fairy-Stockfish executable with Xiangqi NNUE support")
    parser.add_argument("--weights", type=Path, default=DEFAULT_WEIGHTS)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--profiles", nargs="+", choices=PROFILES, default=[])
    parser.add_argument("--tactics", action="store_true")
    parser.add_argument("--opening-count", type=int, default=16)
    parser.add_argument("--max-plies", type=int, default=240)
    args = parser.parse_args()
    if (not (args.profiles or args.tactics) or (args.profiles and args.engine is None)
            or not 1 <= args.opening_count <= 16 or args.max_plies < 1):
        parser.error("Supply tactics or engine profiles and choose a valid opening count and ply cap")
    if not MATE_AVAILABLE:
        raise RuntimeError("The native checking-win solver is required for the standard profile")

    torch.set_num_threads(4)
    evaluator = Evaluator(args.weights, graph_sizes=GRAPH_SIZES)
    openings = json.loads(OPENINGS.read_text(encoding="utf-8"))["opening_book"][:args.opening_count]
    args.output.mkdir(parents=True)
    config = {"weight_sha256": sha256(args.weights), "native_sha256": sha256(NATIVE_LIBRARY),
              "torch": torch.__version__, "gpu": torch.cuda.get_device_name() if torch.cuda.is_available() else None,
              "graph_sizes": list(evaluator.graphs), "model_search": {**STANDARD, **MODEL_OPTIONS, "solver": True},
              "opening_ids": [opening["game_id"] for opening in openings], "max_plies": args.max_plies,
              "engine_sha256": sha256(args.engine) if args.engine else None,
              "profiles": {profile: dict(zip(("nnue", "depth"), PROFILES[profile])) for profile in args.profiles}}
    (args.output / "config.json").write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8")
    if args.tactics:
        rows = list(tactics(evaluator))
        (args.output / "tactics.json").write_text(json.dumps(rows, indent=2) + "\n", encoding="utf-8")
        print("Tactics:", {mode: sum(row["hit"] for row in rows if row["mode"] == mode)
                          for mode in ("policy", "mcts", "standard")}, flush=True)
    if args.profiles:
        with (args.output / "games.jsonl").open("x", encoding="utf-8") as log:
            for profile in args.profiles:
                start = perf_counter()
                with Fairy(args.engine, *PROFILES[profile]) as opponent:
                    for index, opening in enumerate(openings, start=1):
                        for model_black in (False, True):
                            row = play_game(opening, model_black, evaluator, opponent, args.max_plies)
                            row.update(profile=profile, engine=opponent.name)
                            log.write(json.dumps(row, separators=(",", ":")) + "\n")
                            log.flush()
                        print(f"{profile}: {index}/{len(openings)} opening pairs, "
                              f"{perf_counter() - start:.1f}s", flush=True)


if __name__ == "__main__":
    main()
