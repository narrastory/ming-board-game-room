"""Python side of the C++ batched MCTS engine (``cpp/batched_engine.cc``).

The DLL plays many games at once (rules, search trees, Gumbel/PUCT selection,
sample bookkeeping).  Python only evaluates leaf batches on the GPU:

    rows = pool.collect(net)          # C++ writes encoded leaves into pinned buffers
    event = network.launch(pool, rows)  # async H2D copy, CUDA graph replay, gather, D2H copy
    event.synchronize(); pool.apply(rows)

``drive`` interleaves two or more pools so that CPU tree work of one pool
overlaps with GPU inference of the other.
"""

import ctypes
from dataclasses import dataclass, field, fields
import json
import os
from pathlib import Path
import sys
from time import perf_counter

import numpy as np
import torch

from .network import Batch, load_model, read_config

NATIVE_DIR = Path(__file__).resolve().parent / "native"
_DEFAULT_LIBRARY = NATIVE_DIR / ("xiangqi_engine.dll" if sys.platform == "win32" else "libxiangqi_engine.so")
LIBRARY = Path(os.environ.get("MING_XIANGQI_ENGINE", _DEFAULT_LIBRARY)).resolve()
if not LIBRARY.is_file():
    raise ImportError(f"Native engine library not found: {LIBRARY}. Run `python build_native.py` first.")
_lib = ctypes.CDLL(str(LIBRARY))
_lib.xq_error.restype = ctypes.c_char_p
_lib.xq_pool_create.restype = ctypes.c_void_p
_lib.xq_pool_create.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_void_p, ctypes.c_int]
_lib.xq_pool_free.argtypes = [ctypes.c_void_p]
_lib.xq_pool_active.argtypes = [ctypes.c_void_p]
_lib.xq_pool_collect.argtypes = [ctypes.c_void_p, ctypes.c_int] + [ctypes.c_void_p] * 5
_lib.xq_pool_apply.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_int]
_lib.xq_pool_stats.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
_lib.xq_pool_sample_count.argtypes = [ctypes.c_void_p]
_lib.xq_pool_sample_count.restype = ctypes.c_int64
_lib.xq_pool_drain_samples.argtypes = [ctypes.c_void_p, ctypes.c_int64] + [ctypes.c_void_p] * 9
_lib.xq_pool_drain_records.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int64]
_lib.xq_pool_drain_records.restype = ctypes.c_int64
_lib.xq_debug_sequence.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_void_p, ctypes.c_void_p]
_lib.xq_debug_position.argtypes = [ctypes.c_char_p, ctypes.c_char_p] + [ctypes.c_void_p] * 4


def _check(result, failure=-1):
    if result == failure or result is None:
        raise RuntimeError(_lib.xq_error().decode(errors="replace"))
    return result


_check(_lib.xq_init())
MAX_LEGAL = _lib.xq_max_legal()
OUT_STRIDE = MAX_LEGAL + 3
START_FEN = "rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1"
STAT_KEYS = ("running", "started", "finished", "moves", "simulations", "evaluations", "pending_samples",
             "collisions", "mate_proofs", "mate_nodes", "child_proofs", "solved_roots")


class PlayerConfig(ctypes.Structure):
    _fields_ = [
        ("algorithm", ctypes.c_int32), ("sims", ctypes.c_int32), ("sims_fast", ctypes.c_int32),
        ("p_full", ctypes.c_float), ("cpuct", ctypes.c_float), ("cpuct_base", ctypes.c_float),
        ("cpuct_factor", ctypes.c_float), ("fpu_reduction", ctypes.c_float),
        ("fpu_reduction_root", ctypes.c_float), ("policy_temp", ctypes.c_float),
        ("gumbel_m", ctypes.c_int32), ("gumbel_c_visit", ctypes.c_float), ("gumbel_c_scale", ctypes.c_float),
        ("gumbel_noise", ctypes.c_int32), ("gumbel_interior", ctypes.c_int32),
        ("dirichlet_alpha", ctypes.c_float), ("dirichlet_frac", ctypes.c_float),
        ("temp_plies", ctypes.c_int32), ("tree_reuse", ctypes.c_int32),
        ("mate_nodes", ctypes.c_int32), ("mate_depth", ctypes.c_int32), ("fpu_absolute", ctypes.c_int32),
        ("solver", ctypes.c_int32), ("mate_child_nodes", ctypes.c_int32), ("mate_child_depth", ctypes.c_int32),
        ("net", ctypes.c_int32),
    ]


class PoolConfig(ctypes.Structure):
    _fields_ = [
        ("players", PlayerConfig * 2), ("mode", ctypes.c_int32), ("concurrent", ctypes.c_int32),
        ("total_games", ctypes.c_int32), ("leaves_per_game", ctypes.c_int32), ("max_plies", ctypes.c_int32),
        ("resign_threshold", ctypes.c_float), ("resign_plies", ctypes.c_int32),
        ("resign_disable_frac", ctypes.c_float), ("threads", ctypes.c_int32), ("seed", ctypes.c_uint64),
    ]


_sizes = (ctypes.c_int(), ctypes.c_int())
_lib.xq_config_sizes(ctypes.byref(_sizes[0]), ctypes.byref(_sizes[1]))
if (_sizes[0].value, _sizes[1].value) != (ctypes.sizeof(PlayerConfig), ctypes.sizeof(PoolConfig)):
    raise RuntimeError("native engine configuration layout does not match the Python bindings; rebuild it")

GUMBEL, PUCT = 1, 0
PLAYER_DEFAULTS = dict(
    algorithm=GUMBEL, sims=64, sims_fast=0, p_full=1.0, cpuct=1.5, cpuct_base=19652.0, cpuct_factor=0.0,
    fpu_reduction=0.3, fpu_reduction_root=0.3, policy_temp=1.0, gumbel_m=16, gumbel_c_visit=50.0,
    gumbel_c_scale=0.1, gumbel_noise=0, gumbel_interior=1, dirichlet_alpha=0.0, dirichlet_frac=0.0,
    temp_plies=0, tree_reuse=1, mate_nodes=640, mate_depth=7, fpu_absolute=0, solver=1,
    mate_child_nodes=96, mate_child_depth=5, net=0,
)


def player_config(**overrides):
    unknown = set(overrides) - set(PLAYER_DEFAULTS)
    if unknown:
        raise TypeError(f"Unknown player options: {sorted(unknown)}")
    return {**PLAYER_DEFAULTS, **overrides}


def pool_config(players, *, mode, concurrent, total_games=0, leaves_per_game=4, max_plies=320,
                resign_threshold=-2.0, resign_plies=3, resign_disable_frac=0.1, threads=None, seed=0):
    config = PoolConfig()
    for slot, player in enumerate(players if len(players) == 2 else (players[0], players[0])):
        for key, value in player_config(**player).items():
            setattr(config.players[slot], key, value)
    config.mode, config.concurrent, config.total_games = mode, concurrent, total_games
    config.leaves_per_game, config.max_plies = leaves_per_game, max_plies
    config.resign_threshold, config.resign_plies = resign_threshold, resign_plies
    config.resign_disable_frac = resign_disable_frac
    config.threads = threads or max(1, min(16, (os.cpu_count() or 2) // 2))
    config.seed = seed
    return config


def _ptr(tensor_or_array):
    if isinstance(tensor_or_array, torch.Tensor):
        return ctypes.c_void_p(tensor_or_array.data_ptr())
    return tensor_or_array.ctypes.data_as(ctypes.c_void_p)


class Pool:
    """A batch of concurrently played games inside the DLL."""

    def __init__(self, config, openings=(), schedule=None, *, pin=True):
        self.config = config
        # One line per opening: "moves" or "FEN;moves"; ";" is the standard start position.
        lines = [line.strip() or ";" for line in openings]
        if any("\n" in line for line in lines):
            raise ValueError("Openings must be single lines")
        text = "\n".join(lines).encode()
        if schedule is not None:
            schedule = np.ascontiguousarray(np.asarray(schedule, dtype=np.int32).reshape(-1, 2))
        self._schedule = schedule
        handle = _lib.xq_pool_create(ctypes.byref(config), text,
                                     None if schedule is None else _ptr(schedule),
                                     0 if schedule is None else len(schedule))
        self.handle = _check(handle, None)
        rows = config.concurrent * config.leaves_per_game
        self.capacity = rows
        pinned = pin and torch.cuda.is_available()
        empty = lambda shape, dtype: torch.empty(shape, dtype=dtype, pin_memory=pinned)
        self.pieces = empty((rows, 1, 90), torch.uint8)
        self.rep = empty((rows, 1), torch.uint8)
        self.rules = empty((rows, 3), torch.float32)
        self.idx = empty((rows, MAX_LEGAL), torch.int64)
        self.count = np.zeros(rows, dtype=np.int32)
        self.out = empty((rows, OUT_STRIDE), torch.float32)
        self.pending = None
        self.next_net = 0

    def close(self):
        if self.handle:
            _lib.xq_pool_free(self.handle)
            self.handle = None

    def __del__(self):
        self.close()

    def active(self):
        return bool(_check(_lib.xq_pool_active(self.handle)))

    def collect(self, net=0):
        return _check(_lib.xq_pool_collect(self.handle, net, _ptr(self.pieces), _ptr(self.rep), _ptr(self.rules),
                                           _ptr(self.idx), _ptr(self.count)))

    def apply(self, rows):
        _check(_lib.xq_pool_apply(self.handle, _ptr(self.out), rows))

    def stats(self):
        values = np.zeros(len(STAT_KEYS), dtype=np.int64)
        _check(_lib.xq_pool_stats(self.handle, _ptr(values)))
        return dict(zip(STAT_KEYS, values.tolist()))

    def drain_samples(self):
        n = _lib.xq_pool_sample_count(self.handle)
        data = {
            "pieces": np.empty((n, 90), np.uint8), "rules": np.empty((n, 3), np.float32),
            "policy_idx": np.empty((n, MAX_LEGAL), np.int16), "policy_prob": np.empty((n, MAX_LEGAL), np.float32),
            "policy_count": np.empty(n, np.int16), "z": np.empty((n, 3), np.float32),
            "z_known": np.empty(n, np.int32), "root_wdl": np.empty((n, 3), np.float32),
            "meta": np.empty((n, 4), np.int32),
        }
        if n:
            _check(_lib.xq_pool_drain_samples(self.handle, n, *(_ptr(a) for a in data.values())))
        return data

    def drain_records(self):
        size = _lib.xq_pool_drain_records(self.handle, None, 0)
        if not size:
            return []
        buffer = ctypes.create_string_buffer(size + 1)
        _lib.xq_pool_drain_records(self.handle, buffer, size + 1)
        return [json.loads(line) for line in buffer.value.decode().splitlines() if line]


class Network:
    """A checkpoint evaluated through CUDA graphs on gathered legal-move logits."""

    def __init__(self, path, max_rows, *, min_bucket=16, weights_dtype=None):
        self.path = Path(path)
        if read_config(self.path).history:
            raise ValueError("The engine encodes single-frame inputs only")
        self.model = load_model(self.path, "cuda")
        self.weights_dtype = weights_dtype
        if weights_dtype is not None:
            self.model.to(weights_dtype)
        self.stream = torch.cuda.current_stream()
        self.graphs = {}
        size = min_bucket
        while True:
            self.graphs[size] = self._capture(size)
            if size >= max_rows:
                break
            size *= 2

    def _forward(self, pieces, rep, rules, idx):
        batch = Batch(pieces, rep, rules if self.weights_dtype is None else rules.to(self.weights_dtype), None, None)
        if self.weights_dtype is None:
            with torch.autocast("cuda", dtype=torch.bfloat16, cache_enabled=False):
                policy, wdl = self.model(batch)
        else:
            policy, wdl = self.model(batch)
        return torch.cat((policy.float().gather(1, idx), wdl.float().softmax(dim=1)), dim=1)

    @torch.inference_mode()
    def _capture(self, size):
        inputs = (torch.zeros((size, 1, 90), device="cuda", dtype=torch.uint8),
                  torch.zeros((size, 1), device="cuda", dtype=torch.uint8),
                  torch.zeros((size, 3), device="cuda", dtype=torch.float32),
                  torch.zeros((size, MAX_LEGAL), device="cuda", dtype=torch.int64))
        side = torch.cuda.Stream()
        side.wait_stream(torch.cuda.current_stream())
        with torch.cuda.stream(side):
            for _ in range(3):
                self._forward(*inputs)
        torch.cuda.current_stream().wait_stream(side)
        graph = torch.cuda.CUDAGraph()
        with torch.cuda.graph(graph, stream=side, capture_error_mode="thread_local"):
            output = self._forward(*inputs)
        torch.cuda.synchronize()
        return graph, inputs, output

    @torch.inference_mode()
    def launch(self, pool, rows):
        size = next((s for s in self.graphs if s >= rows), None)
        if size is None:
            raise ValueError(f"Batch of {rows} rows exceeds the captured graphs")
        graph, inputs, output = self.graphs[size]
        for target, source in zip(inputs, (pool.pieces, pool.rep, pool.rules, pool.idx)):
            target[:rows].copy_(source[:rows], non_blocking=True)
        graph.replay()
        pool.out[:rows].copy_(output[:rows], non_blocking=True)
        event = torch.cuda.Event()
        event.record()
        return event

    @torch.inference_mode()
    def evaluate_into(self, pool, rows):
        self.launch(pool, rows).synchronize()


class UniformNetwork:
    """CPU stand-in for tests: uniform policy and a draw-ish value."""

    def __init__(self, value=0.0):
        self.value = value

    def launch(self, pool, rows):
        out = pool.out[:rows]
        out.zero_()
        out[:, MAX_LEGAL] = (1 + self.value) / 2
        out[:, MAX_LEGAL + 2] = (1 - self.value) / 2
        return None


@dataclass
class DriveStats:
    seconds: float = 0.0
    batches: int = 0
    rows: int = 0
    gpu_wait_seconds: float = 0.0
    cpu_seconds: float = 0.0
    extra: dict = field(default_factory=dict)


def drive(pools, networks, *, nets=(0,), on_tick=None, tick_seconds=10.0, stop=None):
    """Runs pools to completion, overlapping one pool's CPU work with another's GPU work."""
    stats = DriveStats()
    start = perf_counter()
    next_tick = start + tick_seconds
    idle_rounds = 0
    while True:
        any_active = False
        launched = False
        for pool in pools:
            if pool.pending is not None:
                event, rows = pool.pending
                began = perf_counter()
                if event is not None:
                    event.synchronize()
                stats.gpu_wait_seconds += perf_counter() - began
                began = perf_counter()
                pool.apply(rows)
                stats.cpu_seconds += perf_counter() - began
                pool.pending = None
            if stop is not None and stop():
                continue
            if not pool.active():
                continue
            any_active = True
            for _ in range(len(nets)):
                net = nets[pool.next_net % len(nets)]
                pool.next_net += 1
                began = perf_counter()
                rows = pool.collect(net)
                stats.cpu_seconds += perf_counter() - began
                if rows:
                    pool.pending = (networks[net].launch(pool, rows), rows)
                    stats.batches += 1
                    stats.rows += rows
                    launched = True
                    break
        if not any_active and all(pool.pending is None for pool in pools):
            break
        idle_rounds = 0 if launched else idle_rounds + 1
        if idle_rounds > 10_000:
            raise RuntimeError("Engine made no progress")
        now = perf_counter()
        if on_tick is not None and now >= next_tick:
            on_tick(now - start, stats)
            next_tick = now + tick_seconds
    stats.seconds = perf_counter() - start
    return stats


def sequence_of_visits(m, n):
    out = np.zeros(n, np.float32)
    phases = np.zeros(n, np.int32)
    _check(_lib.xq_debug_sequence(m, n, _ptr(out), _ptr(phases)))
    return out, phases


def debug_position(moves=(), fen=START_FEN):
    pieces = np.zeros(90, np.uint8)
    rules = np.zeros(3, np.float32)
    actions = np.zeros(MAX_LEGAL, np.int64)
    absolute = np.zeros(MAX_LEGAL, np.int32)
    count = _lib.xq_debug_position(fen.encode(), " ".join(moves).encode(), _ptr(pieces), _ptr(rules),
                                   _ptr(actions), _ptr(absolute))
    if count == -1:
        _check(count)
    return pieces, rules, actions[:max(count, 0)], absolute[:max(count, 0)], count


def square_name(index):
    return "abcdefghi"[index % 9] + str(index // 9)
