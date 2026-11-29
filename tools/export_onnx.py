"""Export the single-frame network to ONNX and check it against PyTorch.

The ONNX graph takes one input, ``states`` (float32 [batch, 1353]):
  * 1,350 values: one-hot piece codes for the 90 intersections (90 x 15, side-to-move view),
  * 3 values: black to move, current position repeated, no-capture plies / 119.
It returns ``policy`` (logits over the 2,062 Px0 actions) and ``wdl`` (win/draw/loss probabilities).
The shipped ming-xiangqi-v1.onnx was produced with this graph (opset 17, FP32).

    pip install -e ".[onnx]"
    python tools/export_onnx.py ming_xiangqi/weights/ming-xiangqi-v1.onnx
"""

import argparse
from pathlib import Path
import random
import sys

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from ming_xiangqi.network import ACTION_COUNT, DEFAULT_WEIGHTS, Batch, load_model, read_config  # noqa: E402

INPUT_SIZE = 90 * 15 + 3


def states_of(positions):
    """Flat ONNX inputs plus the equivalent PyTorch Batch fields for ``positions``."""
    from ming_xiangqi.rules import encode_position

    states = np.zeros((len(positions), INPUT_SIZE), dtype=np.float32)
    pieces = np.zeros((len(positions), 1, 90), dtype=np.uint8)
    repeats = np.zeros((len(positions), 1), dtype=np.uint8)
    for index, position in enumerate(positions):
        pieces[index], repeats[index], rules = encode_position(position, frames=1)
        states[index, np.arange(90) * 15 + pieces[index, 0]] = 1
        states[index, 1350:] = rules
    return states, pieces, repeats


@torch.inference_mode()
def reference(model, states, pieces, repeats):
    batch = Batch(torch.from_numpy(pieces), torch.from_numpy(repeats), torch.from_numpy(states[:, 1350:]), None, None)
    policy, wdl = model(batch)
    return policy.numpy(), wdl.softmax(dim=1).numpy()


class OnnxModel(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, states):
        model = self.model
        onehot = states[:, :1350].reshape(-1, 90, 15)
        tokens = onehot @ model.piece.weight + model.position + model.rules(states[:, 1350:])[:, None]
        for block in model.blocks:
            tokens = block(tokens, model.offsets)
        tokens = model.norm(tokens)
        source, target = model.policy(tokens).chunk(2, dim=-1)
        pairs = (source @ target.transpose(1, 2)) * model.policy_scale
        policy = pairs.flatten(1).index_select(1, model.move_indices)
        return policy, model.value(tokens.mean(dim=1)).softmax(dim=1)


def sample_positions(count, seed=20261128):
    """Random playouts from the start position (opening, middlegame and endgame plies)."""
    from ming_xiangqi.rules import Position

    rng = random.Random(seed)
    positions = []
    while len(positions) < count:
        position, plies = Position.start(), rng.randrange(0, 160)
        for _ in range(plies):
            legal, outcome = position.rules()
            if outcome is not None:
                break
            position = position.play(rng.choice(legal))
        if position.rules()[1] is None:
            positions.append(position)
    return positions


def validate(path, model, positions):
    import onnx
    import onnxruntime as ort

    onnx.checker.check_model(str(path))
    session = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
    assert [value.name for value in session.get_inputs()] == ["states"]
    assert [value.name for value in session.get_outputs()] == ["policy", "wdl"]
    assert session.get_inputs()[0].shape == ["batch", INPUT_SIZE]
    assert [value.shape for value in session.get_outputs()] == [["batch", ACTION_COUNT], ["batch", 3]]
    states, pieces, repeats = states_of(positions)
    expected = reference(model, states, pieces, repeats)
    for batch_size in (1, 8, 32):
        worst = [0.0, 0.0]
        for start in range(0, len(states), batch_size):
            rows = slice(start, start + batch_size)
            actual = session.run(None, {"states": states[rows]})
            for index, (value, target, tolerance) in enumerate(zip(actual, expected, (1e-3, 1e-4))):
                np.testing.assert_allclose(value, target[rows], atol=tolerance, rtol=0)
                worst[index] = max(worst[index], float(np.max(np.abs(value - target[rows]))))
        print(f"batch {batch_size:2} ({len(states)} positions): max |diff| policy {worst[0]:.3g}, WDL {worst[1]:.3g}")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("output", type=Path, nargs="?")
    parser.add_argument("--weights", type=Path, default=DEFAULT_WEIGHTS)
    parser.add_argument("--check", type=Path, help="Only verify an existing ONNX file against --weights")
    parser.add_argument("--positions", type=int, default=64)
    args = parser.parse_args()
    if (args.output is None) == (args.check is None):
        parser.error("Give an output path, or --check an existing file")
    if read_config(args.weights).history:
        parser.error("ONNX export supports single-frame checkpoints only")

    torch.set_num_threads(4)
    model = load_model(args.weights)
    positions = sample_positions(args.positions)
    if args.check is not None:
        validate(args.check, model, positions)
        print(f"Verified {args.check}")
        return
    args.output.parent.mkdir(parents=True, exist_ok=True)
    pending = args.output.with_suffix(".onnx.tmp")
    try:
        example = torch.from_numpy(states_of(positions[:2])[0])
        with torch.no_grad():
            torch.onnx.export(
                OnnxModel(model).eval(), (example,), str(pending),
                dynamo=False, opset_version=17, do_constant_folding=False,
                input_names=["states"], output_names=["policy", "wdl"],
                dynamic_axes={name: {0: "batch"} for name in ("states", "policy", "wdl")},
            )
        validate(pending, model, positions)
        pending.replace(args.output)
    finally:
        pending.unlink(missing_ok=True)
    print(f"Wrote {args.output}, {args.output.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
