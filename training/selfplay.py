"""Inference and optional path estimates for self-play only."""

import time
from copy import deepcopy

import numpy as np
import torch

from ming_quoridor.network import BOARD_SIDE, PLANES, SCALARS, SQUARES


def heuristic_weight_for_round(initial, fade_rounds, round_number):
    return initial * max(0, fade_rounds - round_number + 1) / fade_rounds


def guarded_heuristic_weight(initial, fade_steps, history):
    if not history:
        return initial, "initial"
    latest = history[-1]
    weight = latest["heuristic_weight"]
    if len(history) < 2:
        return weight, "hold"
    previous = history[-2]
    truncate = latest["truncated_games"] / latest["games"]
    prior_truncate = previous["truncated_games"] / previous["games"]
    cycles = latest["cycle_fraction"]
    prior_cycles = previous["cycle_fraction"]
    prior_weight = previous["heuristic_weight"]
    if weight < prior_weight and (truncate - prior_truncate >= 0.10 or cycles - prior_cycles >= 0.05):
        return prior_weight, "restore"
    if (weight > 0 and weight == prior_weight and max(truncate, prior_truncate) <= 0.30
            and max(cycles, prior_cycles) <= 0.20):
        steps_left = round(weight * fade_steps / initial)
        return initial * max(0, steps_left - 1) / fade_steps, "fade"
    return weight, "hold"


def mix_path_value(planes, values, weight):
    own_square = planes[:, 0].reshape(len(planes), SQUARES).argmax(axis=1)
    opp_square = planes[:, 1].reshape(len(planes), SQUARES).argmax(axis=1)
    rows = np.arange(len(planes))
    own = planes[:, 6].reshape(len(planes), SQUARES)[rows, own_square]
    opponent = planes[:, 7].reshape(len(planes), SQUARES)[rows, opp_square]
    path_value = np.tanh(((opponent - own) * 80.0 + 0.5) / 3.0)
    return ((1 - weight) * values + weight * path_value).astype(np.float32, copy=False)


class _CapturedBatch:
    @torch.inference_mode()
    def __init__(self, model, amp, device, capacity):
        shapes = ((capacity, PLANES, BOARD_SIDE, BOARD_SIDE), (capacity, SCALARS),
                  (capacity, SQUARES, SQUARES))
        dtypes = (torch.float32, torch.float32, torch.uint8)
        self.inputs = tuple(torch.empty(shape, dtype=dtype, pin_memory=True)
                            for shape, dtype in zip(shapes, dtypes))
        self.host_inputs = tuple(tensor.numpy() for tensor in self.inputs)
        self.device_inputs = tuple(torch.zeros(shape, dtype=dtype, device=device)
                                   for shape, dtype in zip(shapes, dtypes))

        def forward():
            with torch.autocast("cuda", dtype=amp, enabled=amp is not None, cache_enabled=False):
                output = model(*self.device_inputs)
            return output.policy_logits.float(), output.value()

        stream = torch.cuda.Stream(device=device)
        self.stream = stream
        stream.wait_stream(torch.cuda.current_stream(device))
        with torch.cuda.stream(stream):
            for _ in range(3):
                forward()
        stream.synchronize()
        self.graph = torch.cuda.CUDAGraph()
        with torch.cuda.graph(self.graph, stream=stream):
            self.device_outputs = forward()
        self.outputs = tuple(torch.empty_like(tensor, device="cpu", pin_memory=True)
                             for tensor in self.device_outputs)
        self.host_outputs = tuple(tensor.numpy() for tensor in self.outputs)

    def replay(self, count, stream):
        for target, source in zip(self.device_inputs, self.inputs):
            target[:count].copy_(source[:count], non_blocking=True)
        self.graph.replay()
        for target, source in zip(self.outputs, self.device_outputs):
            target[:count].copy_(source[:count], non_blocking=True)
        stream.synchronize()
        return tuple(array[:count].copy() for array in self.host_outputs)


class CudaGraphEvaluator:
    """Synchronous C++ search callback for a model in eval mode with fixed weights."""

    def __init__(self, model, amp, *, max_batch, bf16_weights=False):
        self.device = model.stem.weight.device
        if self.device.type != "cuda" or model.training or max_batch < 1:
            raise ValueError("CUDA Graph needs an eval-mode CUDA model and positive batch capacity")
        before = time.perf_counter()
        if bf16_weights:
            with torch.cuda.device(self.device):
                if not torch.cuda.is_bf16_supported(including_emulation=False):
                    raise ValueError("BF16 inference weights require native CUDA BF16 support")
                model = deepcopy(model).requires_grad_(False).bfloat16()
        self.model = model
        self.amp = None if bf16_weights else amp
        self.snapshot_seconds = time.perf_counter() - before if bf16_weights else 0.0
        self.max_batch = max_batch
        self.buckets = {}
        self._prepared = None
        self.captures = 0
        self.capture_seconds = 0.0
        self.padded_rows = 0

    @torch.inference_mode()
    def prepare(self, count):
        if self.model.training:
            raise RuntimeError("CUDA Graph inference requires eval mode")
        if not 0 < count <= self.max_batch:
            raise ValueError("invalid CUDA Graph batch size")
        capacity = min(self.max_batch, max(8, 1 << (count - 1).bit_length()))
        with torch.cuda.device(self.device):
            if capacity not in self.buckets:
                before = time.perf_counter()
                self.buckets[capacity] = _CapturedBatch(self.model, self.amp, self.device, capacity)
                self.capture_seconds += time.perf_counter() - before
                self.captures += 1
        batch = self.buckets[capacity]
        self._prepared = (count, capacity, batch)
        return tuple(array[:count] for array in batch.host_inputs)

    @torch.inference_mode()
    def run_prepared(self, count):
        if self._prepared is None or self._prepared[0] != count:
            raise RuntimeError("prepare matching observation buffers before CUDA Graph replay")
        _, capacity, batch = self._prepared
        self._prepared = None
        with torch.cuda.device(self.device):
            result = batch.replay(count, torch.cuda.current_stream(self.device))
        self.padded_rows += capacity - count
        return result

    def __call__(self, planes, scalars, distances):
        count = len(planes)
        for destination, source in zip(self.prepare(count), (planes, scalars, distances)):
            np.copyto(destination, source)
        return self.run_prepared(count)

    def evaluate_prepared(self, planes, _scalars, _distances):
        return self.run_prepared(len(planes))

    def close(self):
        self._prepared = None
        self.buckets.clear()
