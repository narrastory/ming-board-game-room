"""Opening-paired matches between Ming-Gomoku and Gomocup (Piskvork protocol) engines.

Reproduces the matches behind benchmarks/strength-report.zh-CN.md: the 12 Gomocup 2026 freestyle 15x15
openings, each played twice with colours swapped; engines get `timeout_turn` milliseconds per move;
the model uses the native search with a fixed simulation budget (default 128).

    python -m benchmarks.gomocup_match model:rapfi=path/to/pbrain-rapfi.exe --output benchmarks/results/run
    python -m benchmarks.gomocup_match yixin=path/to/pbrain-Yixin2018.exe:carbon=path/to/pbrain-carbon.exe ...

Each match is written as <left>-vs-<right>-<ms>ms-<sims>sim.json in the output directory, in the
format consumed by benchmarks/analyze_strength.py. Engines are not bundled; see the README.
"""

import argparse
import hashlib
import json
import queue
import re
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from dataclasses import dataclass, field
from pathlib import Path

import torch

from benchmarks.openings import OPENINGS
from ming_gomoku import WEIGHTS, GomokuNet
from ming_gomoku._native import Board, Color, SearchForest

MOVE = re.compile(r"(\d+),(\d+)")


class PBrain:
    """A Piskvork 'pbrain' engine process. `incremental` sends TURN after the first BOARD."""

    def __init__(self, executable: Path, milliseconds: int, incremental: bool = False):
        self.incremental = incremental
        self.position = None
        self.process = subprocess.Popen(
            [str(executable)], cwd=executable.parent, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace",
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), bufsize=1,
        )
        self.lines = queue.Queue()
        self.notes = []
        threading.Thread(target=self.read, daemon=True).start()
        try:
            self.send("ABOUT")
            self.about = self.receive(lambda line: line.startswith("name="))
            self.send("START 15")
            self.receive(lambda line: line == "OK")
            self.send(f"INFO rule 0\nINFO timeout_turn {milliseconds}\n"
                      "INFO timeout_match 1800000\nINFO max_memory 67108864")
        except BaseException:
            self.close()
            raise

    def read(self):
        for line in self.process.stdout:
            line = line.strip()
            if line.startswith("MESSAGE name ="):  # Some engines answer ABOUT as a MESSAGE.
                line = line.removeprefix("MESSAGE ").replace("name =", "name=", 1)
            self.lines.put(line)
        self.lines.put(None)

    def send(self, message):
        self.process.stdin.write(message + "\n")
        self.process.stdin.flush()

    def receive(self, wanted):
        deadline = time.monotonic() + 30
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError(f"Engine reply timeout. Last messages: {self.notes[-5:]}")
            try:
                line = self.lines.get(timeout=remaining)
            except queue.Empty as error:
                raise TimeoutError(f"Engine reply timeout. Last messages: {self.notes[-5:]}") from error
            if line is None:
                raise RuntimeError(f"Engine closed its output. Last messages: {self.notes[-5:]}")
            if wanted(line):
                return line
            if line.startswith(("ERROR", "UNKNOWN")):
                raise RuntimeError(f"Engine protocol error: {line}")
            if line and len(self.notes) < 30:
                self.notes.append(line)

    def move(self, moves, black):
        if self.incremental and self.position is not None:
            assert tuple(moves[:-1]) == self.position
            row, column = divmod(moves[-1], 15)
            self.send(f"INFO time_left 1800000\nTURN {column},{row}")
        else:
            stones = []
            for index, action in enumerate(moves):
                row, column = divmod(action, 15)
                stones.append(f"{column},{row},{1 if (index % 2 == 0) == black else 2}")
            self.send("INFO time_left 1800000\nBOARD\n" + "\n".join(stones) + "\nDONE")
        reply = self.receive(lambda line: MOVE.fullmatch(line) is not None)
        column, row = map(int, reply.split(","))
        if not (column < 15 and row < 15):
            raise ValueError(f"Engine played outside the board: {reply}")
        action = row * 15 + column
        self.position = (*moves, action)
        return action

    def close(self):
        if self.process.poll() is None:
            try:
                self.send("END")
                self.process.wait(timeout=2)
            except (OSError, subprocess.TimeoutExpired):
                self.process.kill()
                self.process.wait()
        self.process.stdin.close()
        self.process.stdout.close()


@dataclass
class Game:
    opening: int
    model_color: Color  # colour of the first-named player
    moves: list[int]
    board: Board = field(default_factory=Board)
    opening_plies: int = field(init=False)

    def __post_init__(self):
        self.opening_plies = len(self.moves)
        for action in self.moves:
            if not self.board.play(action):
                raise ValueError(f"Illegal opening action {action}")

    def play(self, action):
        if not self.board.play(action):
            raise ValueError(f"Illegal action {action} at opening {self.opening}: {self.moves}")
        self.moves.append(action)


def engine_round(games, engines, threads):
    turns = {
        index: threads.submit(engines[index].move, game.moves, game.board.to_play == Color.BLACK)
        for index, game in enumerate(games)
        if not game.board.is_terminal() and game.board.to_play != game.model_color
    }
    actions = [None] * len(games)
    for index, result in turns.items():
        actions[index] = result.result()
        games[index].play(actions[index])
    return actions


def model_match(model, games, engines, simulations, use_amp, workers=4):
    """All games in parallel: one batched SearchForest for the model, one engine process per game."""
    durations, rows = [], 0
    with ThreadPoolExecutor(max_workers=len(games)) as threads:
        engine_round(games, engines, threads)
        forest = SearchForest.from_boards([game.board for game in games], workers=workers, seed=2026)
        while any(not game.board.is_terminal() for game in games):
            start = time.perf_counter()
            with torch.autocast(device_type="cuda", dtype=torch.bfloat16, enabled=use_amp):
                report = forest.search(model, simulations=simulations, self_play=False)
            durations.append(time.perf_counter() - start)
            rows += report["network_rows"]
            actions = [None if game.board.is_terminal() else int(action)
                       for game, action in zip(games, report["actions"])]
            for game, action in zip(games, actions):
                if action is not None:
                    game.play(action)
            forest.advance(actions)
            forest.advance(engine_round(games, engines, threads))
    return durations, rows


def engine_match(games, pairs):
    def play(index, game):
        first, second = pairs[index]
        while not game.board.is_terminal():
            color = game.board.to_play
            engine = first if color == game.model_color else second
            game.play(engine.move(game.moves, color == Color.BLACK))

    with ThreadPoolExecutor(max_workers=len(games)) as pool:
        list(pool.map(play, range(len(games)), games))


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def parse_player(text):
    name, _, path = text.partition("=")
    return name, (Path(path).resolve() if path else None)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("match", nargs="+",
                        help="left:right pairs; 'model' is Ming-Gomoku, engines are name=path/to/pbrain.exe")
    parser.add_argument("--output", type=Path, required=True, help="directory for the match JSON files")
    parser.add_argument("--weights", type=Path, default=WEIGHTS)
    parser.add_argument("--ms", type=int, default=200, help="engine timeout_turn in milliseconds")
    parser.add_argument("--sims", type=int, default=128, help="model simulations per move")
    parser.add_argument("--openings", type=int, default=len(OPENINGS))
    args = parser.parse_args()
    if not 1 <= args.openings <= len(OPENINGS) or min(args.ms, args.sims) < 1:
        parser.error("invalid number of openings or budget")
    openings = OPENINGS[:args.openings]
    args.output.mkdir(parents=True, exist_ok=True)

    model = None
    use_amp = torch.cuda.is_available() and torch.cuda.is_bf16_supported()
    for pair in args.match:
        left_text, right_text = pair.split(":")
        (left, left_path), (right, right_path) = parse_player(left_text), parse_player(right_text)
        target = args.output / f"{left}-vs-{right}-{args.ms}ms-{args.sims}sim.json"
        if target.exists():
            print(f"Existing {target.name}", flush=True)
            continue
        if left == "model" and model is None:
            torch.set_num_threads(2)
            model = GomokuNet()
            model.load_state_dict(torch.load(args.weights, map_location="cpu", weights_only=True))
            model = model.to("cuda" if torch.cuda.is_available() else "cpu").eval()
        games = [Game(i, color, list(moves)) for i, moves in enumerate(openings, 1)
                 for color in (Color.BLACK, Color.WHITE)]
        start = time.perf_counter()
        with ExitStack() as stack:
            def engine(name, path):
                # Rapfi accepts full BOARD updates; older engines are more reliable with TURN.
                instance = PBrain(path, args.ms, incremental=name != "rapfi")
                stack.callback(instance.close)
                return instance

            if left == "model":
                engines = [engine(right, right_path) for _ in games]
                about = {right: engines[0].about}
                paths = {right: right_path}
                durations, rows = model_match(model, games, engines, args.sims, use_amp)
            else:
                pairs = [(engine(left, left_path), engine(right, right_path)) for _ in games]
                about = {left: pairs[0][0].about, right: pairs[0][1].about}
                paths = {left: left_path, right: right_path}
                engine_match(games, pairs)
                durations, rows = [], 0
        result = {
            "players": [left, right], "engine_about": about,
            "engine_sha256": {name: sha(path) for name, path in paths.items()},
            "piskvork_turn_ms": args.ms, "model_simulations": args.sims if left == "model" else None,
            "weights_sha256": sha(args.weights) if left == "model" else None,
            "elapsed_s": round(time.perf_counter() - start, 3),
            "network_rows": rows, "model_batch_durations_s": durations,
            "games": [
                {"opening": g.opening, "first_color": "black" if g.model_color == Color.BLACK else "white",
                 "result": g.board.outcome_for(g.model_color), "plies": len(g.moves),
                 "opening_plies": g.opening_plies, "moves": g.moves}
                for g in games
            ],
        }
        target.write_text(json.dumps(result, separators=(",", ":")) + "\n", encoding="utf-8")
        print(f"Wrote {target.name} in {result['elapsed_s']} s", flush=True)


if __name__ == "__main__":
    main()
