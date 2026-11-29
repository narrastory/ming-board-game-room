"""Export Quoridor to the browser's packed FP32 ONNX interface."""

import argparse
from importlib import import_module
from pathlib import Path

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F

fixtures = import_module("quoridor-fixtures")

SQUARES = 81
PLANES = 648
INPUT_SIZE = 7211
WIDTH = 64
HEADS = 4


def pooled(board):
    return torch.cat((board.mean(dim=(2, 3)), board.amax(dim=(2, 3))), dim=1)


class BrowserModel(nn.Module):
    def __init__(self, model, one_hot=False):
        super().__init__()
        self.model = model
        self.one_hot = one_hot
        transformers = [block for block in model.trunk if hasattr(block, "graph_bias")]
        for i, block in enumerate(transformers):
            bias = block.geometry_bias(model.offsets).permute(2, 0, 1).detach()
            self.register_buffer(f"geometry_{i}", bias)
        if one_hot:
            self.register_buffer("buckets", torch.arange(26, dtype=torch.float32))
            self.register_buffer("graph_table", torch.cat([block.graph_bias.weight.detach() for block in transformers], dim=1))

    def forward(self, states):
        model = self.model
        planes = states[:, :PLANES].reshape(-1, 8, 9, 9)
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
            board = tokens.transpose(1, 2).reshape(-1, WIDTH, 9, 9)
            i += 1
        policy = torch.cat((model.move_head(board).flatten(1), model.wall_head(board).flatten(1)), dim=1)
        pawn_features = (board.flatten(2) @ planes[:, :2].flatten(2).transpose(1, 2)).transpose(1, 2)
        combined = torch.cat((pooled(board), pawn_features.flatten(1), scalars), dim=1)
        return policy, model.value_head(combined).softmax(dim=1)


def validate(path, model, positions):
    import onnx
    import onnxruntime as ort

    onnx.checker.check_model(str(path))
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    session = ort.InferenceSession(str(path), sess_options=options, providers=["CPUExecutionProvider"])
    assert [(item.name, item.type, item.shape) for item in session.get_inputs()] == [
        ("states", "tensor(float)", ["batch", INPUT_SIZE])]
    assert [(item.name, item.type, item.shape) for item in session.get_outputs()] == [
        ("policy", "tensor(float)", ["batch", 209]), ("wdl", "tensor(float)", ["batch", 3])]
    states, *tensors = fixtures.inputs(positions)
    expected = fixtures.reference_values(model, *tensors)
    for batch_size in (1, 8, 32):
        maxima = [0.0, 0.0]
        for start in range(0, len(states), batch_size):
            batch = slice(start, start + batch_size)
            actual = session.run(None, {"states": states[batch]})
            for i, (value, reference, tolerance) in enumerate(zip(actual, expected, (1e-4, 1e-5))):
                np.testing.assert_allclose(value, reference[batch], atol=tolerance, rtol=0)
                maxima[i] = max(maxima[i], float(np.max(np.abs(value - reference[batch]))))
        print(f"Batch {batch_size:2} ({len(states)} positions): policy {maxima[0]:.3g}, WDL {maxima[1]:.3g}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path)
    parser.add_argument("weights", type=Path, nargs="?", help="Default: the project's ming-quoridor-v1.pt")
    parser.add_argument("--output", type=Path, default=Path("public/models/ming-quoridor-v1.onnx"))
    parser.add_argument("--one-hot-distances", action="store_true", help="Compatibility path for WebGPU")
    args = parser.parse_args()
    torch.set_num_threads(4)
    *_, Model = fixtures.load_project(args.project)
    model = fixtures.load_model(Model, args.weights or fixtures.default_weights(args.project))
    positions = [board for _, board in fixtures.sample_positions(args.project)]
    args.output.parent.mkdir(parents=True, exist_ok=True)
    pending = args.output.with_suffix(".onnx.tmp")
    try:
        states, *_ = fixtures.inputs(positions[:2])
        with torch.no_grad():
            torch.onnx.export(
                BrowserModel(model, args.one_hot_distances).eval(), (torch.from_numpy(states),), str(pending),
                dynamo=False, opset_version=17, input_names=["states"], output_names=["policy", "wdl"],
                dynamic_axes={name: {0: "batch"} for name in ("states", "policy", "wdl")},
            )
        validate(pending, model, positions)
        pending.replace(args.output)
    finally:
        pending.unlink(missing_ok=True)
    print(f"Verified {args.output}, {args.output.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
