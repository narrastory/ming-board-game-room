"""Export the bundled GomokuNet weights to ONNX (FP32) and check PyTorch/ONNX agreement.

    python tools/export_onnx.py ming_gomoku/weights/ming-gomoku-v1.onnx [--weights path.pt]

Input  `states` float32 [B,2,15,15]: plane 0 = stones of the side to move, plane 1 = opponent stones.
Output `policy` [B,225] move probabilities (occupied points are 0), row-major index row * 15 + col.
       `wdl`    [B,3] outcome probabilities for the side to move in the order win, loss, draw
                (the fs15x label order; the name is kept for compatibility with the web UI).
Batch size is dynamic; opset 17. The bundled ming-gomoku-v1.onnx was produced this way.
"""

import argparse
import sys
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ming_gomoku import WEIGHTS, GomokuNet  # noqa: E402


class BrowserModel(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, states):
        result = self.model(states)
        occupied = states.ne(0).any(dim=1).flatten(1)
        return result.logits.softmax(dim=1).masked_fill(occupied, 0), result.outcomes.softmax(dim=1)


def export(weights: Path, output: Path) -> BrowserModel:
    model = GomokuNet()
    model.load_state_dict(torch.load(weights, weights_only=True, map_location="cpu"))
    wrapped = BrowserModel(model.eval()).eval()
    example = torch.zeros(2, 2, 15, 15)
    example[1, 1, 7, 7] = 1
    output.parent.mkdir(parents=True, exist_ok=True)
    with torch.no_grad():
        torch.onnx.export(wrapped, (example,), output, dynamo=False, opset_version=17,
                          input_names=["states"], output_names=["policy", "wdl"],
                          dynamic_axes={name: {0: "batch"} for name in ("states", "policy", "wdl")})
    return wrapped


def verify(wrapped: BrowserModel, output: Path) -> None:
    import onnx
    import onnxruntime as ort

    onnx.checker.check_model(str(output))
    session = ort.InferenceSession(str(output), providers=["CPUExecutionProvider"])
    rng = np.random.default_rng(2026)
    for count in (1, 8):
        boards = np.zeros((count, 2, 225), dtype=np.float32)
        for i in range(count):
            moves = rng.choice(225, 2 + 4 * i, replace=False)
            boards[i, 0, moves[::2]] = boards[i, 1, moves[1::2]] = 1
        boards = boards.reshape(count, 2, 15, 15)
        actual = session.run(None, {"states": boards})
        with torch.inference_mode():
            expected = wrapped(torch.from_numpy(boards))
        for value, reference in zip(actual, expected):
            np.testing.assert_allclose(value, reference.numpy(), atol=2e-5, rtol=1e-4)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("output", type=Path)
    parser.add_argument("--weights", type=Path, default=WEIGHTS)
    args = parser.parse_args()
    torch.set_num_threads(4)
    wrapped = export(args.weights, args.output)
    verify(wrapped, args.output)
    print(f"Verified {args.output} at batches 1 and 8, {args.output.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
