"""Xiangqi rules through the native Px0 bridge, plus the network input encoding.

The rules library (``ming_xiangqi/native/xiangqi_rules.dll`` or ``libxiangqi_rules.so``) is built
by ``build_native.py`` from ``cpp/rules_bridge.cc`` and the Px0 sources.  Set ``MING_XIANGQI_RULES``
to load a library from another location.
"""

import ctypes
from dataclasses import dataclass
from functools import lru_cache
import os
from pathlib import Path
import re
import sys

import numpy as np

from .network import action_table


NATIVE_DIR = Path(__file__).resolve().parent / "native"
_DEFAULT_LIBRARY = NATIVE_DIR / ("xiangqi_rules.dll" if sys.platform == "win32" else "libxiangqi_rules.so")
NATIVE_LIBRARY = Path(os.environ.get("MING_XIANGQI_RULES", _DEFAULT_LIBRARY)).resolve()
if not NATIVE_LIBRARY.is_file():
    raise ImportError(f"Native rules library not found: {NATIVE_LIBRARY}. Run `python build_native.py` first.")
START_FEN = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1"
PIECES = {letter: index + 1 for index, letter in enumerate("RACPNBKracpnbk")}
PIECE_LETTERS = ".RACPNBKracpnbk"
COLOR_SWAP = bytes.maketrans(bytes(range(1, 15)), bytes(range(8, 15)) + bytes(range(1, 8)))
RANK_FLIP = tuple((9 - rank) * 9 + file for rank in range(10) for file in range(9))
ACTION_INDEX = {pair: index for index, pair in enumerate(action_table())}
SQUARE_NAMES = tuple(f"{file}{rank}" for rank in range(10) for file in "abcdefghi")
TERMINAL_CAUSES = ("", "mate", "stalemate", "repetition", "material", "no_capture")


_native = ctypes.CDLL(str(NATIVE_LIBRARY))
_native.px0_arena_error.restype = ctypes.c_char_p
_native.px0_arena_init.argtypes = []
_native.px0_arena_init.restype = ctypes.c_int
_native.px0_arena_create.argtypes = [ctypes.c_char_p]
_native.px0_arena_create.restype = ctypes.c_void_p
_native.px0_arena_free.argtypes = [ctypes.c_void_p]
_native.px0_arena_free.restype = None
_int_pointer = ctypes.POINTER(ctypes.c_int)
_native.px0_arena_play.argtypes = [ctypes.c_void_p, ctypes.c_uint8, ctypes.c_uint8,
                                  _int_pointer, _int_pointer]
_native.px0_arena_play.restype = ctypes.c_void_p
_native.px0_arena_rules.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint16),
                                   _int_pointer, _int_pointer]
_native.px0_arena_rules.restype = ctypes.c_int
MATE_AVAILABLE = hasattr(_native, "px0_arena_mate")
if MATE_AVAILABLE:
    _native.px0_arena_mate.argtypes = [
        ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
        ctypes.POINTER(ctypes.c_uint16), _int_pointer,
    ]
    _native.px0_arena_mate.restype = ctypes.c_int
    _native.px0_arena_in_check.argtypes = [ctypes.c_void_p]
    _native.px0_arena_in_check.restype = ctypes.c_int


def native_error():
    return RuntimeError(_native.px0_arena_error().decode(errors="replace"))


if _native.px0_arena_init() != 0:
    raise native_error()


@dataclass(frozen=True, slots=True)
class CheckingWin:
    proved: bool
    move: "str | None"
    nodes: int


class NativeHistory:
    __slots__ = ("handle",)
    _free = _native.px0_arena_free

    def __init__(self, handle):
        self.handle = handle
        if not handle:
            raise native_error()

    def __del__(self):
        if self.handle:
            self._free(self.handle)

    def play(self, source, target):
        clock = ctypes.c_int()
        repeats = ctypes.c_int()
        handle = _native.px0_arena_play(self.handle, source, target,
                                       ctypes.byref(clock), ctypes.byref(repeats))
        return NativeHistory(handle), clock.value, repeats.value

    def rules(self):
        buffer = (ctypes.c_uint16 * 8100)()
        value, cause = ctypes.c_int(), ctypes.c_int()
        count = _native.px0_arena_rules(self.handle, buffer, ctypes.byref(value), ctypes.byref(cause))
        if count < 0:
            raise native_error()
        if cause.value:
            return (), (value.value, TERMINAL_CAUSES[cause.value])
        return tuple(SQUARE_NAMES[move // 90] + SQUARE_NAMES[move % 90] for move in buffer[:count]), None

    def checking_win(self, attacker_black, depth, nodes, microseconds):
        packed, used = ctypes.c_uint16(), ctypes.c_int()
        result = _native.px0_arena_mate(self.handle, attacker_black, depth, nodes, microseconds,
                                      ctypes.byref(packed), ctypes.byref(used))
        if result < 0:
            raise native_error()
        move = None if packed.value == 65535 else SQUARE_NAMES[packed.value // 90] + SQUARE_NAMES[packed.value % 90]
        return CheckingWin(bool(result), move, used.value)

    def in_check(self):
        return bool(_native.px0_arena_in_check(self.handle))


@lru_cache(maxsize=4096)
def squares_of(move):
    return (int(move[1]) * 9 + ord(move[0]) - ord("a"),
            int(move[3]) * 9 + ord(move[2]) - ord("a"))


def action_index(move, black):
    source, target = squares_of(move)
    if black:
        source, target = RANK_FLIP[source], RANK_FLIP[target]
    return ACTION_INDEX[source, target]


@dataclass(frozen=True, slots=True)
class Position:
    squares: bytes
    black: bool
    clock: int
    fullmove: int
    native: NativeHistory
    repeats: int = 0
    parent: "Position | None" = None

    @classmethod
    def start(cls):
        return cls.from_fen(START_FEN)

    @classmethod
    def from_fen(cls, fen):
        setup, side, _, _, clock, fullmove = fen.split()
        squares = bytearray()
        for rank in reversed(setup.split("/")):
            for char in rank:
                if char.isdigit():
                    squares.extend(bytes(int(char)))
                else:
                    squares.append(PIECES[char])
        if len(squares) != 90 or side not in ("w", "b"):
            raise ValueError(f"Invalid Xiangqi FEN: {fen}")
        native = NativeHistory(_native.px0_arena_create(fen.encode()))
        return cls(bytes(squares), side == "b", int(clock), int(fullmove), native)

    @property
    def fen(self):
        ranks = []
        for rank in range(9, -1, -1):
            text = "".join(PIECE_LETTERS[x] for x in self.squares[9 * rank:9 * (rank + 1)])
            ranks.append(re.sub(r"\.+", lambda match: str(len(match[0])), text))
        return f"{'/'.join(ranks)} {'b' if self.black else 'w'} - - {self.clock} {self.fullmove}"

    def play(self, move):
        source, target = squares_of(move)
        native, clock, repeats = self.native.play(source, target)
        squares = bytearray(self.squares)
        squares[target] = squares[source]
        squares[source] = 0
        return Position(bytes(squares), not self.black, clock, self.fullmove + self.black,
                        native, repeats, self)

    def rules(self):
        return self.native.rules()

    def checking_win(self, *, depth, nodes, microseconds, attacker_black=None):
        attacker = self.black if attacker_black is None else attacker_black
        return self.native.checking_win(attacker, depth, nodes, microseconds)

    def in_check(self):
        return self.native.in_check()


def encode_position(position, frames=8):
    pieces = np.zeros((frames, 90), dtype=np.uint8)
    repeats = np.zeros(frames, dtype=np.uint8)
    # The checkpoint receives all frames from the current player's perspective.
    frame = position
    for index in range(frames):
        board = frame.squares
        if position.black:
            board = board.translate(COLOR_SWAP)
            pieces[index] = np.frombuffer(board, dtype=np.uint8).reshape(10, 9)[::-1].ravel()
        else:
            pieces[index] = np.frombuffer(board, dtype=np.uint8)
        repeats[index] = frame.repeats > 0
        if frame.parent is None:
            break
        frame = frame.parent
    rules = np.asarray((position.black, repeats[0], position.clock / 119.0), dtype=np.float32)
    return pieces, repeats, rules
