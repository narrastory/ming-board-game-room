"""Export the bundled weights to the packed FP32 ONNX interface used by the browser build.

    python tools/export_onnx.py ming_quoridor/weights/ming-quoridor-v1.onnx

Input  `states` float32 [B, 7211]: the native observation flattened and concatenated,
       648 board planes (8x9x9) + 2 wall-stock scalars + 6561 graph-distance buckets (81x81, 0..25).
Output `policy` [B, 209] canonical-action logits (mask illegal actions before softmax),
       `wdl` [B, 3] win/draw/loss probabilities for the side to move.

The graph is validated against PyTorch on the 24 arena presets plus random positions at batch sizes 1, 8 and 32.
"""
import argparse
from pathlib import Path
import random
import sys

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from ming_quoridor import WEIGHTS, Board, load_model  # noqa: E402
from ming_quoridor.network import BOARD_SIDE, HEADS, SQUARES, WIDTH  # noqa: E402
from training.arena import read_book  # noqa: E402

PLANES = 8 * SQUARES
INPUT_SIZE = PLANES + 2 + SQUARES * SQUARES


def _pooled(board):
    return torch.cat((board.mean(dim=(2, 3)), board.amax(dim=(2, 3))), dim=1)


class BrowserModel(nn.Module):
    """QuoridorNet with a single packed input; geometry biases are precomputed constants."""

    def __init__(self, model, one_hot=False):
        super().__init__()
        self.model = model
        self.one_hot = one_hot
        transformers = [block for block in model.trunk if hasattr(block, "graph_bias")]
        for i, block in enumerate(transformers):
            self.register_buffer(f"geometry_{i}", block.geometry_bias(model.offsets).permute(2, 0, 1).detach())
        if one_hot:
            self.register_buffer("buckets", torch.arange(26, dtype=torch.float32))
            self.register_buffer("graph_table",
                                 torch.cat([block.graph_bias.weight.detach() for block in transformers], dim=1))

    def forward(self, states):
        model = self.model
        planes = states[:, :PLANES].reshape(-1, 8, BOARD_SIDE, BOARD_SIDE)
        scalars = states[:, PLANES:PLANES + 2]
        distances = states[:, PLANES + 2:].reshape(-1, SQUARES, SQUARES)
        if self.one_hot:
            graph = (distances[..., None] == self.buckets).float() @ self.graph_table
        else:
            distances = distances.to(torch.int64)
        board = F.relu(model.norm(model.stem(planes) + model.scalars(scalars)[:, :, None, None]))
        i = 0
        for block in model.trunk:
            if not hasattr(block, "graph_bias"):
                board = block(board)
                continue
            tokens = board.flatten(2).transpose(1, 2)
            qkv = block.qkv(block.norm1(tokens)).reshape(-1, SQUARES, 3, HEADS, WIDTH // HEADS)
            query, key, value = qkv.permute(2, 0, 3, 1, 4).unbind(0)
            bias = graph[..., i * HEADS:(i + 1) * HEADS] if self.one_hot else block.graph_bias(distances)
            scores = ((query @ key.transpose(-2, -1)) * (WIDTH // HEADS) ** -0.5
                      + getattr(self, f"geometry_{i}") + bias.permute(0, 3, 1, 2))
            attended = (scores.softmax(dim=-1) @ value).transpose(1, 2).reshape(-1, SQUARES, WIDTH)
            tokens = tokens + block.project(attended)
            tokens = tokens + block.ffn(block.norm2(tokens))
            board = tokens.transpose(1, 2).reshape(-1, WIDTH, BOARD_SIDE, BOARD_SIDE)
            i += 1
        policy = torch.cat((model.move_head(board).flatten(1), model.wall_head(board).flatten(1)), dim=1)
        pawn_features = (board.flatten(2) @ planes[:, :2].flatten(2).transpose(1, 2)).transpose(1, 2)
        combined = torch.cat((_pooled(board), pawn_features.flatten(1), scalars), dim=1)
        return policy, model.value_head(combined).softmax(dim=1)


def sample_positions(count=72, seed=2026):
    boards = [preset.board for preset in read_book().presets]
    rng = random.Random(seed)
    while len(boards) < 24 + count:
        board = Board()
        for _ in range(rng.randrange(1, 60)):
            legal = [a for a, ok in enumerate(board.legal_actions()) if ok]
            board = board.play(rng.choice(legal))
            if board.winner is not None:
                break
        if board.winner is None:
            boards.append(board)
    return boards


def pack(boards):
    planes, scalars, distances = (np.concatenate(group) for group in zip(*(b.observe() for b in boards)))
    states = np.concatenate((planes.reshape(-1, PLANES), scalars, distances.reshape(-1, SQUARES * SQUARES)), axis=1)
    return states.astype(np.float32), planes, scalars, distances


def validate(path, model, boards):
    import onnx
    import onnxruntime as ort

    onnx.checker.check_model(str(path))
    session = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
    states, planes, scalars, distances = pack(boards)
    with torch.inference_mode():
        out = model(*(torch.from_numpy(x) for x in (planes, scalars, distances)))
    expected = out.policy_logits.numpy(), out.wdl_logits.softmax(dim=1).numpy()
    for batch_size in (1, 8, 32):
        maxima = [0.0, 0.0]
        for start in range(0, len(states), batch_size):
            rows = slice(start, start + batch_size)
            for i, (got, ref, tol) in enumerate(zip(session.run(None, {"states": states[rows]}), expected,
                                                    (1e-4, 1e-5))):
                np.testing.assert_allclose(got, ref[rows], atol=tol, rtol=0)
                maxima[i] = max(maxima[i], float(np.abs(got - ref[rows]).max()))
        print(f"batch {batch_size:2} ({len(states)} positions): max |policy diff| {maxima[0]:.3g}, "
              f"max |WDL diff| {maxima[1]:.3g}")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("out", type=Path)
    parser.add_argument("--weights", type=Path, default=WEIGHTS)
    parser.add_argument("--one-hot-distances", action="store_true",
                        help="replace the embedding gather with a one-hot matmul (WebGPU compatibility)")
    args = parser.parse_args()
    torch.set_num_threads(4)
    model = load_model(args.weights, device="cpu")
    boards = sample_positions()
    args.out.parent.mkdir(parents=True, exist_ok=True)
    pending = args.out.with_suffix(".onnx.tmp")
    try:
        states, *_ = pack(boards[:2])
        with torch.no_grad():
            torch.onnx.export(
                BrowserModel(model, args.one_hot_distances).eval(), (torch.from_numpy(states),), str(pending),
                dynamo=False, opset_version=17, input_names=["states"], output_names=["policy", "wdl"],
                dynamic_axes={name: {0: "batch"} for name in ("states", "policy", "wdl")},
            )
        validate(pending, model, boards)
        pending.replace(args.out)
    finally:
        pending.unlink(missing_ok=True)
    print(f"{args.out}: {args.out.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
