"""Export Ming-Gomoku's GomokuNet and check PyTorch/ONNX agreement at two batch sizes.

    python scripts/export-gomoku.py /path/to/Ming-Gomoku [weights.pt] [--output public/models/ming-gomoku-v1.onnx]

Without a weights argument the bundled ming_gomoku/weights/ming-gomoku-v1.pt is exported.
"""

import argparse
import sys
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
import torch


class BrowserModel(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, states):
        result = self.model(states)
        occupied = states.ne(0).any(dim=1).flatten(1)
        return result.logits.softmax(dim=1).masked_fill(occupied, 0), result.outcomes.softmax(dim=1)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path, help="Ming-Gomoku repository (contains the ming_gomoku package)")
    parser.add_argument("weights", type=Path, nargs="?", help="defaults to ming_gomoku/weights/ming-gomoku-v1.pt")
    parser.add_argument("--output", type=Path, default=Path("public/models/ming-gomoku-v1.onnx"))
    args = parser.parse_args()
    sys.path.insert(0, str(args.project.resolve()))
    from ming_gomoku import WEIGHTS, GomokuNet
    args.weights = args.weights or WEIGHTS

    torch.set_num_threads(4)
    model = GomokuNet()
    model.load_state_dict(torch.load(args.weights, weights_only=True, map_location="cpu"))
    export = BrowserModel(model.eval()).eval()
    example = torch.zeros(2, 2, 15, 15)
    example[1, 1, 7, 7] = 1
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with torch.no_grad():
        torch.onnx.export(export, (example,), args.output, dynamo=False, opset_version=17,
                          input_names=["states"], output_names=["policy", "wdl"],
                          dynamic_axes={name: {0: "batch"} for name in ("states", "policy", "wdl")})
    onnx.checker.check_model(str(args.output))
    sess = ort.InferenceSession(str(args.output), providers=["CPUExecutionProvider"])
    rng = np.random.default_rng(2026)
    for count in (1, 8):
        boards = np.zeros((count, 2, 225), dtype=np.float32)
        for i in range(count):
            moves = rng.choice(225, 2 + 4 * i, replace=False)
            boards[i, 0, moves[::2]] = boards[i, 1, moves[1::2]] = 1
        boards = boards.reshape(count, 2, 15, 15)
        actual = sess.run(None, {"states": boards})
        with torch.inference_mode():
            expected = export(torch.from_numpy(boards))
        for value, reference in zip(actual, expected):
            np.testing.assert_allclose(value, reference.numpy(), atol=2e-5, rtol=1e-4)
    print(f"Verified {args.output} at batches 1 and 8, {args.output.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
