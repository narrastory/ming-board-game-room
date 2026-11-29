"""Replay CGLemon ICCS and CCPD Chinese-notation main lines through the native Xiangqi rules."""

from dataclasses import dataclass
import hashlib
import re
import zipfile

import numpy as np
import torch

from ming_xiangqi.network import ACTION_COUNT, Batch
from ming_xiangqi.rules import COLOR_SWAP, PIECE_LETTERS, START_FEN, Position, action_index, squares_of
from training.px0data import game_split


TAGS = re.compile(r'^\[(FEN|Result) "([^"]*)"\]\s*$', re.MULTILINE)
TAG_LINE = re.compile(r"^\[.*$", re.MULTILINE)
NORMALIZE = str.maketrans("一二三四五六七八九１２３４５６７８９車馬俥傌砲進後帅将车马", "123456789123456789车马车马炮进后帥將车马")
PIECE_TYPE = dict(zip("车仕士炮兵卒马相象帥將", "raacppnbbkk"))
MOVETEXT = re.compile(
    r"\{[^}]*\}|;[^\n]*|[()]|\b[A-I][0-9]-?[A-I][0-9]\b"
    r"|(?:[车仕士炮兵卒马相象帥將][1-9前中后]|[前中后1-9][车仕士炮兵卒马相象帥將])[进退平][1-9]",
    re.IGNORECASE,
)
# Literal game header used by the CGLemon PGN files.
PGN_GAME_TAG = '[Game "Chinese Chess"]'
FILES_MIRROR = str.maketrans("abcdefghi", "ihgfedcba")
RESULTS = {"1-0": 1, "1/2-1/2": 0, "0-1": -1}


@dataclass(frozen=True)
class GameText:
    fen: str
    moves: tuple[str, ...]
    result: int | None


@dataclass(frozen=True)
class Sample:
    board: bytes
    black: bool
    repetition: bool
    clock: int
    legal: tuple[int, ...]
    played: int


@dataclass
class GameRecord:
    key: str
    moves: tuple[str, ...]
    samples: list[Sample]
    result: int | None
    truncated: bool


def parse_game(text, *, allow_result=True):
    tags = dict(TAGS.findall(text))
    fen = tags.get("FEN") or START_FEN
    # FEN aliases from other Xiangqi exporters use H/E for horse/elephant.
    fen = fen.translate(str.maketrans("HEhe", "NBnb"))
    body = TAG_LINE.sub("", text).translate(NORMALIZE)
    moves = []
    variation = 0
    for match in MOVETEXT.finditer(body):
        token = match.group()
        if token == "(":
            variation += 1
        elif token == ")":
            variation = max(0, variation - 1)
        elif not variation and token[0] not in "{;":
            moves.append(token.lower().replace("-", ""))
    result = RESULTS.get(tags.get("Result")) if allow_result else None
    return GameText(fen, tuple(moves), result)


def chinese_move(position, token, legal):
    first, second, direction, number = token
    piece, selector = (first, second) if first in PIECE_TYPE else (second, first)
    letter = PIECE_TYPE[piece]
    code = PIECE_LETTERS.index(letter if position.black else letter.upper())
    number = int(number)
    sign = -1 if position.black else 1
    if first == piece and selector.isdigit():
        file = int(selector) - 1 if position.black else 9 - int(selector)
        sources = {index for index in range(file, 90, 9) if position.squares[index] == code}
    else:
        files = range(9) if position.black else range(8, -1, -1)
        stacks = [sorted((idx for idx in range(file, 90, 9) if position.squares[idx] == code),
                         reverse=not position.black) for file in files]
        stacks = [stack for stack in stacks if len(stack) > 1]
        if selector.isdigit():
            flattened = [square for stack in stacks for square in stack]
            sources = set(flattened[int(selector) - 1:int(selector)])
        elif selector == "中":
            sources = {stack[len(stack) // 2] for stack in stacks if len(stack) % 2}
        else:
            sources = {stack[0 if selector == "前" else -1] for stack in stacks}

    matches = []
    for move in legal:
        origin, target = squares_of(move)
        if origin not in sources:
            continue
        depth = sign * (target // 9 - origin // 9)
        verb = "进" if depth > 0 else "退" if depth < 0 else "平"
        if verb != direction:
            continue
        if depth and letter in "rcpk":
            destination = abs(depth)
        else:
            destination = target % 9 + 1 if position.black else 9 - target % 9
        if destination == number:
            matches.append(move)
    return matches[0] if len(matches) == 1 else None


def game_identity(fen, moves):
    grid, side = fen.split()[:2]
    mirrored = "/".join(rank[::-1] for rank in grid.split("/"))
    regular = f"{grid} {side} {' '.join(moves)}"
    reflected = f"{mirrored} {side} {' '.join(moves).translate(FILES_MIRROR)}"
    return hashlib.blake2b(min(regular, reflected).encode(), digest_size=16).hexdigest()


def replay_game(game):
    position = Position.from_fen(game.fen)
    start = position.fen
    moves, samples = [], []
    for token in game.moves:
        legal, terminal = position.rules()
        if terminal is not None:
            break
        move = token if token.isascii() else chinese_move(position, token, legal)
        if move not in legal:
            break
        indices = tuple(action_index(candidate, position.black) for candidate in legal)
        samples.append(Sample(position.squares, position.black, position.repeats > 0, position.clock,
                              indices, action_index(move, position.black)))
        moves.append(move)
        position = position.play(move)
    truncated = len(moves) < len(game.moves)
    result = game.result if not truncated else None
    if result is not None:
        _, terminal = position.rules()
        if terminal is not None and result != (-terminal[0] if position.black else terminal[0]):
            result = None
    return GameRecord(game_identity(start, moves), tuple(moves), samples, result, truncated)


def make_batch(samples, results):
    count = len(samples)
    pieces = np.empty((count, 1, 90), dtype=np.uint8)
    rules = np.empty((count, 3), dtype=np.float32)
    policy = np.full((count, ACTION_COUNT), -1, dtype=np.float32)
    wdl = np.zeros((count, 3), dtype=np.float32)
    for index, sample in enumerate(samples):
        board = sample.board.translate(COLOR_SWAP) if sample.black else sample.board
        grid = np.frombuffer(board, dtype=np.uint8).reshape(10, 9)
        pieces[index, 0] = (grid[::-1] if sample.black else grid).ravel()
        rules[index] = (sample.black, sample.repetition, sample.clock / 119.0)
        policy[index, list(sample.legal)] = 0
        policy[index, sample.played] = 1
        if results[index] is not None:
            result = -results[index] if sample.black else results[index]
            wdl[index, 1 - result] = 1
    return Batch(*(torch.from_numpy(value) for value in (pieces, rules[:, 1:2].astype(np.uint8), rules, policy, wdl)))


def record_texts(path):
    if path.suffix.lower() == ".zip":
        with zipfile.ZipFile(path) as archive:
            for member in archive.infolist():
                if member.filename.lower().endswith(".pgn"):
                    raw = archive.read(member)
                    try:
                        text = raw.decode("utf-8-sig")
                    except UnicodeDecodeError:
                        text = raw.decode("cp950", errors="replace")
                    yield member.filename, text, "/對局/" in member.filename
    else:
        with path.open(encoding="utf-8-sig") as source:
            block = []
            game_number = 0
            for line in source:
                if line.startswith(PGN_GAME_TAG) and block:
                    game_number += 1
                    yield str(game_number), "".join(block), True
                    block = []
                block.append(line)
            if block:
                yield str(game_number + 1), "".join(block), True


def record_batches(path, *, excluded, stats, batch_size, seed, limit=None):
    rng = np.random.default_rng(seed)
    buffered = []

    def flush(samples):
        indices = rng.permutation(len(samples))
        for start in range(0, len(indices), batch_size):
            rows, results = zip(*(samples[index] for index in indices[start:start + batch_size]))
            yield make_batch(rows, results)

    for index, (_, text, allow_result) in enumerate(record_texts(path)):
        if limit is not None and index >= limit:
            break
        stats["records"] += 1
        parsed = parse_game(text, allow_result=allow_result)
        try:
            record = replay_game(parsed)
        except (KeyError, ValueError, RuntimeError):
            stats["invalid_start"] += 1
            continue
        stats["truncated"] += record.truncated
        if not record.samples:
            stats["empty"] += 1
        elif any(record.moves[:len(prefix)] == prefix for prefix in excluded):
            stats["arena_holdout"] += 1
        elif game_split(record.key) == "train":
            stats["train_games"] += 1
            stats["train_positions"] += len(record.samples)
            stats["value_positions"] += len(record.samples) if record.result is not None else 0
            buffered.extend((sample, record.result) for sample in record.samples)
            if len(buffered) >= batch_size * 16:
                yield from flush(buffered)
                buffered.clear()
        else:
            stats["validation_games"] += 1
    if buffered:
        yield from flush(buffered)
