"""Paired Quoridor matches and resumable champion promotion."""

import argparse
import hashlib
import json
import os
import re
import sys
import tempfile
import time
from collections import Counter, deque
from contextlib import ExitStack, contextmanager
from dataclasses import asdict, dataclass, field
from pathlib import Path

from ming_quoridor.notation import action_index  # noqa: F401  (re-exported)

DEFAULT_BOOK = Path(__file__).resolve().parent / "presets.json"
SIDES = ("north", "south")
STAGES = ("opening", "middle", "endgame")
SCHEMA = 1
LEGACY_EXECUTION = {"search_workers": 1, "inference_backend": "eager", "inference_weights": "fp32"}


@dataclass(frozen=True)
class ArenaConfig:
    interval: int = 5
    simulations: int = 64
    max_plies: int = 256
    parallel: int = 16
    min_score: float = 0.55
    alpha: float = 0.05
    search_workers: int = 1
    inference_backend: str = "eager"
    inference_weights: str = "fp32"

    def __post_init__(self):
        for name in ("interval", "simulations", "max_plies", "parallel", "search_workers"):
            if type(getattr(self, name)) is not int or getattr(self, name) < 1:
                raise ValueError(f"{name} must be a positive integer")
        if not 0.5 < self.min_score <= 1 or not 0 < self.alpha < 1:
            raise ValueError("require 0.5 < min_score <= 1 and 0 < alpha < 1")
        if self.inference_backend not in ("eager", "cuda-graph"):
            raise ValueError("inference_backend must be eager or cuda-graph")
        if self.inference_weights not in ("fp32", "bf16"):
            raise ValueError("inference_weights must be fp32 or bf16")
        if self.inference_weights == "bf16" and self.inference_backend != "cuda-graph":
            raise ValueError("BF16 inference weights require cuda-graph")


@dataclass(frozen=True)
class Preset:
    id: str
    stage: str
    moves: tuple[str, ...]
    board: object


@dataclass(frozen=True)
class OpeningBook:
    presets: tuple[Preset, ...]
    digest: str


def _canonical_key(board, other):
    bitboards = []
    for base, bits in ((81, board.horizontal_walls), (145, board.vertical_walls)):
        mapped = 0
        while bits:
            lowest = bits & -bits
            mapped |= 1 << (board.canonical_action(base + lowest.bit_length() - 1) - base)
            bits ^= lowest
        bitboards.append(mapped)
    own, enemy = board.to_move, other(board.to_move)
    return (
        board.canonical_action(board.pawn(own)), board.canonical_action(board.pawn(enemy)),
        board.walls_left(own), board.walls_left(enemy), *bitboards,
    )


def read_book(path=DEFAULT_BOOK):
    from ming_quoridor._native import Board, Player

    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(data, dict) or data.get("version") != 1 or not isinstance(data.get("presets"), list):
        raise ValueError("expected a version 1 arena book")
    presets, keys, ids = [], set(), set()

    def other(player):
        return Player.SOUTH if player == Player.NORTH else Player.NORTH

    for row in data["presets"]:
        if not isinstance(row, dict):
            raise ValueError("each preset must be an object")
        name, stage, moves = row.get("id"), row.get("stage"), row.get("moves")
        if not isinstance(name, str) or not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", name) or name in ids:
            raise ValueError(f"invalid or duplicate preset id: {name!r}")
        if stage not in STAGES or not isinstance(moves, list):
            raise ValueError(f"{name}: expected a stage and a list of moves")
        board = Board()
        for ply, move in enumerate(moves, start=1):
            try:
                board = board.play(action_index(move))
            except ValueError as error:
                raise ValueError(f"{name}: illegal preset move {ply}: {move!r}") from error
        if board.winner is not None:
            raise ValueError(f"{name}: terminal preset")
        key = min(_canonical_key(board, other), _canonical_key(board.mirrored(), other))
        if key in keys:
            raise ValueError(f"{name}: equivalent preset position")
        ids.add(name)
        keys.add(key)
        presets.append(Preset(name, stage, tuple(moves), board))
    if not presets:
        raise ValueError("arena book must contain at least one preset")
    normalized = [(p.id, p.stage, p.moves) for p in presets]
    digest = hashlib.sha256(json.dumps(normalized, separators=(",", ":")).encode()).hexdigest()
    return OpeningBook(tuple(presets), digest)


@dataclass(frozen=True)
class GameResult:
    preset_id: str
    candidate_side: str
    winner: str | None
    moves: tuple[int, ...]


@dataclass(frozen=True)
class MatchResult:
    games: tuple[GameResult, ...]
    seconds: float
    search: dict


def paired_pvalue(margins):
    # Under a within-pair label swap, the statistic changes by -2 times
    # the sum of the swapped margins. Count subsets whose sum is <= zero.
    subsets = Counter({0: 1})
    for margin in margins:
        if margin:
            subsets.update({subtotal + margin: count for subtotal, count in subsets.items()})
    return sum(count for subtotal, count in subsets.items() if subtotal <= 0) / sum(subsets.values())


def _scores(games):
    count = len(games)
    wins = sum(game.winner == game.candidate_side for game in games)
    truncated = sum(game.winner is None for game in games)
    losses = count - wins - truncated
    return {
        "games": count, "wins": wins, "losses": losses, "truncated": truncated,
        "score_lower": wins / count if count else None,
        "score_upper": (wins + truncated) / count if count else None,
    }


def evaluate_gate(games, preset_ids, config):
    games, ids = tuple(games), tuple(preset_ids)
    if not ids or len(set(ids)) != len(ids):
        raise ValueError("gate requires distinct presets")
    expected = {(id_, side) for id_ in ids for side in SIDES}
    observed = {(game.preset_id, game.candidate_side): game for game in games}
    if observed.keys() != expected or len(observed) != len(games):
        raise ValueError("gate requires exactly two opposite-side games per preset")
    if any(game.winner not in (*SIDES, None) for game in games):
        raise ValueError("invalid game outcome")
    margins = [
        sum(1 if observed[id_, side].winner == side else -1 for side in SIDES)
        for id_ in ids
    ]
    summary = _scores(games)
    pvalue = paired_pvalue(margins)
    if summary["score_lower"] < config.min_score:
        reason = "below_conservative_score"
    elif pvalue > config.alpha:
        reason = "insufficient_paired_evidence"
    else:
        reason = "promote"
    return {
        **summary, "pairs": len(ids), "paired_pvalue": pvalue,
        "positive_pairs": sum(margin > 0 for margin in margins),
        "negative_pairs": sum(margin < 0 for margin in margins),
        "reason": reason, "promote": reason == "promote",
    }


@dataclass
class _Game:
    preset: Preset
    candidate_side: str
    moves: list[int] = field(default_factory=list)


def play_match(book, players, config, progress=None):
    from ming_quoridor._native import Player, SearchConfig, SearchForest

    jobs = deque(_Game(preset, side) for preset in book.presets for side in SIDES)
    total = len(jobs)
    slots = min(config.parallel, total)
    active = {slot: jobs.popleft() for slot in range(slots)}
    boards = [game.preset.board for game in active.values()]
    settings = SearchConfig()
    settings.workers = config.search_workers
    forests = [SearchForest(boards, config=settings), SearchForest(boards, config=settings)]
    callbacks = [(player.evaluate_prepared, player.prepare) if hasattr(player, "prepare") else (player, None)
                 for player in players]
    records = []
    search_stats = [Counter(), Counter()]
    begin = time.perf_counter()
    sweep = 0
    while active:
        actions = [None] * slots
        turns = [[], []]
        for slot, game in active.items():
            side = "north" if boards[slot].to_move == Player.NORTH else "south"
            turns[int(side != game.candidate_side)].append(slot)
        for actor, playing in enumerate(turns):
            if not playing:
                continue
            budgets = [0] * slots
            for slot in playing:
                budgets[slot] = config.simulations
            start = time.perf_counter()
            evaluate, buffers = callbacks[actor]
            report = forests[actor].search_with_budgets(evaluate, budgets, self_play=False, buffers=buffers)
            search_stats[actor]["seconds"] += time.perf_counter() - start
            search_stats[actor]["moves"] += len(playing)
            for name in ("network_rows", "inference_batches", "cycle_backups"):
                search_stats[actor][name] += getattr(report, name)
            results = report.roots
            for slot in playing:
                action = results[slot].action
                if action < 0:
                    raise RuntimeError(f"{active[slot].preset.id}: search returned no move for a live board")
                actions[slot] = action
                active[slot].moves.append(action)
        for forest in forests:
            forest.advance(actions)
        finished_before = len(records)
        for slot in tuple(active):
            game = active[slot]
            boards[slot] = board = forests[0].root(slot)
            if board.winner is None and len(game.moves) < config.max_plies:
                continue
            winner = None
            if board.winner is not None:
                winner = "north" if board.winner == Player.NORTH else "south"
            records.append(GameResult(game.preset.id, game.candidate_side, winner, tuple(game.moves)))
            del active[slot]
            if jobs:
                queued = active[slot] = jobs.popleft()
                boards[slot] = queued.preset.board
                for forest in forests:
                    forest.replace(slot, queued.preset.board)
        sweep += 1
        if progress and (len(records) != finished_before or sweep % 25 == 0):
            progress({"completed": len(records), "games": total, "active": len(active), "sweep": sweep})
    order = {preset.id: index for index, preset in enumerate(book.presets)}
    records.sort(key=lambda game: (order[game.preset_id], game.candidate_side))
    return MatchResult(tuple(records), time.perf_counter() - begin, {
        name: dict(stats) for name, stats in zip(("candidate", "champion"), search_stats)
    })


def load_player(checkpoint, device, *, backend="eager", weights="fp32", max_batch=None):
    import torch

    from ming_quoridor.network import QuoridorNet

    target = ("cuda" if torch.cuda.is_available() else "cpu") if device == "auto" else device
    data = torch.load(checkpoint, map_location="cpu", weights_only=True)
    if isinstance(data, dict):
        data = data.get("state_dict", data)
    model = QuoridorNet()
    model.load_state_dict(data, strict=True)
    if backend == "cuda-graph":
        from .selfplay import CudaGraphEvaluator

        model.to(target, memory_format=torch.channels_last).eval()
        return CudaGraphEvaluator(model, None, max_batch=max_batch, bf16_weights=weights == "bf16")
    return model.to(target).eval().predict_live


@contextmanager
def atomic_output(path):
    staging = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=f".{path.name}.", delete=False) as stream:
            staging = Path(stream.name)
            yield stream
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(staging, path)
    finally:
        if staging is not None:
            staging.unlink(missing_ok=True)


def _atomic_bytes(path, data):
    with atomic_output(path) as stream:
        stream.write(data)


def write_json(path, data):
    contents = json.dumps(data, indent=2, ensure_ascii=False, allow_nan=False) + "\n"
    _atomic_bytes(path, contents.encode("utf-8"))


@contextmanager
def _lock(path):
    with path.open("a+b") as stream:
        # The OS releases the lock if the benchmark process exits unexpectedly.
        if os.name == "nt":
            import msvcrt

            if os.fstat(stream.fileno()).st_size == 0:
                stream.write(b"\0")
                stream.flush()
            stream.seek(0)
            try:
                msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError as error:
                raise RuntimeError("arena directory is already in use") from error
            try:
                yield
            finally:
                stream.seek(0)
                msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl

            try:
                fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as error:
                raise RuntimeError("arena directory is already in use") from error
            try:
                yield
            finally:
                fcntl.flock(stream, fcntl.LOCK_UN)


class Arena:
    """Call run_round with the immutable candidate checkpoint after completing a training round."""

    def __init__(self, directory, book, config=ArenaConfig()):
        self.directory = Path(directory).resolve()
        self.book = book
        self.config = config
        self.protocol = {"version": SCHEMA, "book_sha256": book.digest, **asdict(config)}
        self.state = self.directory / "state.json"
        self.checkpoints = self.directory / "checkpoints"
        self.matches = self.directory / "matches"
        self.checkpoints.mkdir(parents=True, exist_ok=True)
        self.matches.mkdir(exist_ok=True)

    def _read_state(self):
        state = json.loads(self.state.read_text(encoding="utf-8"))
        if not self._same_protocol(state.get("protocol")):
            raise ValueError("arena book or settings changed; use a new arena directory")
        return state

    def _same_protocol(self, saved):
        # Defaults preserve eager, single-worker behavior for previously saved arenas.
        return isinstance(saved, dict) and (LEGACY_EXECUTION | saved) == self.protocol

    def _checkpoint_path(self, record):
        digest = record["sha256"]
        if not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise ValueError("invalid arena checkpoint digest")
        path = self.checkpoints / f"{digest}.pt"
        if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            raise ValueError(f"arena checkpoint content does not match its digest: {path}")
        return path

    def _snapshot(self, candidate, round_number):
        data = Path(candidate).read_bytes()
        if not data:
            raise ValueError("candidate checkpoint is empty")
        digest = hashlib.sha256(data).hexdigest()
        record = {"round": round_number, "sha256": digest}
        path = self.checkpoints / f"{digest}.pt"
        if not path.exists():
            _atomic_bytes(path, data)
        return record, self._checkpoint_path(record)

    def champion_path(self):
        return self._checkpoint_path(self._read_state()["champion"])

    def _report_path(self, round_number):
        return self.matches / f"round-{round_number:08d}.json"

    def _commit(self, report):
        write_json(self.state, {
            "protocol": self.protocol,
            "champion": report["champion_after"],
            "last_round": report["round"],
            "next_round": report["next_round"],
        })

    def _recover(self, state):
        last_round = state["last_round"] if state else -1
        pending = []
        for path in self.matches.glob("round-*.json"):
            match = re.fullmatch(r"round-(\d+)\.json", path.name)
            if match and int(match[1]) > last_round:
                pending.append((path, int(match[1])))
        if not pending:
            return state
        if len(pending) != 1:
            raise ValueError("multiple uncommitted arena reports")
        path, round_number = pending[0]
        report = json.loads(path.read_text(encoding="utf-8"))
        incumbent = state["champion"] if state else None
        if (not self._same_protocol(report.get("protocol")) or report.get("round") != round_number or
                report.get("next_round") != round_number + self.config.interval or
                report.get("champion_before") != incumbent or
                (state is not None and round_number < state["next_round"])):
            raise ValueError("uncommitted report does not match the current arena state")
        self._checkpoint_path(report["champion_after"])
        self._commit(report)
        return self._read_state()

    def run_round(self, round_number, candidate, *, device="auto", progress=None):
        if type(round_number) is not int or round_number < 0:
            raise ValueError("round must be a nonnegative integer")
        with _lock(self.directory / "arena.lock"):
            state = self._recover(self._read_state() if self.state.exists() else None)
            report_path = self._report_path(round_number)
            if state:
                if round_number == state["last_round"]:
                    return json.loads(report_path.read_text(encoding="utf-8"))
                if round_number < state["last_round"]:
                    raise ValueError("round predates the last processed arena round")
                if round_number < state["next_round"]:
                    return {"status": "not_due", "round": round_number, "next_round": state["next_round"]}

            record, candidate_path = self._snapshot(candidate, round_number)
            incumbent = state["champion"] if state else None
            gate, match, breakdown = None, None, None
            if incumbent is None:
                load_player(candidate_path, "cpu")
                status, champion = "initialized", record
            elif incumbent["sha256"] == record["sha256"]:
                status, champion = "same_checkpoint", incumbent
            else:
                champion_path = self._checkpoint_path(incumbent)
                options = {"backend": self.config.inference_backend, "weights": self.config.inference_weights,
                           "max_batch": min(self.config.parallel, 2 * len(self.book.presets))}
                with ExitStack() as resources:
                    players = []
                    for path in (candidate_path, champion_path):
                        player = load_player(path, device, **options)
                        if self.config.inference_backend == "cuda-graph":
                            resources.callback(player.close)
                        players.append(player)
                    match = play_match(self.book, players, self.config, progress)
                gate = evaluate_gate(match.games, (preset.id for preset in self.book.presets), self.config)
                stages = {preset.id: preset.stage for preset in self.book.presets}
                breakdown = {
                    "by_stage": {stage: _scores([g for g in match.games if stages[g.preset_id] == stage])
                                 for stage in STAGES},
                    "by_candidate_side": {side: _scores([g for g in match.games if g.candidate_side == side])
                                          for side in SIDES},
                }
                status, champion = ("promoted", record) if gate["promote"] else ("retained", incumbent)

            report = {
                "protocol": self.protocol, "round": round_number,
                "next_round": round_number + self.config.interval,
                "candidate": record, "champion_before": incumbent, "champion_after": champion,
                "device_requested": device, "status": status, "gate": gate, "breakdown": breakdown,
                "match": {
                    "games": [asdict(game) for game in match.games],
                    "seconds": match.seconds, "search": match.search,
                } if match else None,
                "presets": [{"id": p.id, "stage": p.stage, "moves": p.moves} for p in self.book.presets],
            }
            # The report is the journal. A retry can commit it if writing state fails.
            write_json(report_path, report)
            self._commit(report)
            return json.loads(report_path.read_text(encoding="utf-8"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--round", dest="round_number", type=int, required=True)
    parser.add_argument("--candidate", type=Path, required=True)
    parser.add_argument("--arena-dir", type=Path, default=Path("runs/arena"))
    parser.add_argument("--book", type=Path, default=DEFAULT_BOOK)
    parser.add_argument("--device", default="auto")
    defaults = ArenaConfig()
    for name, default in asdict(defaults).items():
        parser.add_argument("--" + name.replace("_", "-"), default=default, type=type(default))
    args = parser.parse_args()
    config = ArenaConfig(**{name: getattr(args, name) for name in asdict(defaults)})
    arena = Arena(args.arena_dir, read_book(args.book), config)

    def progress(message):
        print(json.dumps(message), file=sys.stderr, flush=True)

    report = arena.run_round(args.round_number, args.candidate, device=args.device, progress=progress)
    print(json.dumps({key: report[key] for key in ("status", "round", "next_round")}))
    if "champion_after" in report:
        print(arena.champion_path())


if __name__ == "__main__":
    main()
