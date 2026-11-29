"""Export the single-frame Xiangqi model and check its browser ONNX interface."""

import argparse
from importlib import import_module
from pathlib import Path
import sys

import numpy as np
import torch


INPUT_SIZE = 1353
ACTION_COUNT = 2062


def use_project(project):
    """Make the Ming-Xiangqi repository root (which contains the ming_xiangqi package) importable."""
    root = str(Path(project).resolve())
    if root not in sys.path:
        sys.path.insert(0, root)


def default_weights(project):
    return Path(project) / "ming_xiangqi" / "weights" / "ming-xiangqi-v1.safetensors"


def load_reference(project, weights=None):
    use_project(project)
    from ming_xiangqi.network import load_model, read_config

    weights = weights or default_weights(project)
    if read_config(weights).history:
        raise ValueError("Browser export requires a single-frame checkpoint")
    return load_model(weights)


def inputs(positions):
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
def reference_values(model, states, pieces, repeats):
    from ming_xiangqi.network import Batch

    batch = Batch(torch.from_numpy(pieces), torch.from_numpy(repeats),
                  torch.from_numpy(states[:, 1350:]), None, None)
    policy, wdl = model(batch)
    return policy.numpy(), wdl.softmax(dim=1).numpy()


class BrowserModel(torch.nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, states):
        model = self.model
        onehot = states[:, :1350].reshape(-1, 90, 15)
        rules = states[:, 1350:]
        tokens = onehot @ model.piece.weight + model.position + model.rules(rules)[:, None]
        for block in model.blocks:
            tokens = block(tokens, model.offsets)
        tokens = model.norm(tokens)
        source, target = model.policy(tokens).chunk(2, dim=-1)
        pairs = (source @ target.transpose(1, 2)) * model.policy_scale
        policy = pairs.flatten(1).index_select(1, model.move_indices)
        return policy, model.value(tokens.mean(dim=1)).softmax(dim=1)


def validate(path, model, positions):
    import onnx
    import onnxruntime as ort

    onnx.checker.check_model(str(path))
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    session = ort.InferenceSession(str(path), sess_options=options, providers=["CPUExecutionProvider"])
    assert [value.name for value in session.get_inputs()] == ["states"]
    assert [value.name for value in session.get_outputs()] == ["policy", "wdl"]
    assert session.get_inputs()[0].shape == ["batch", INPUT_SIZE]
    assert [value.shape for value in session.get_outputs()] == [["batch", ACTION_COUNT], ["batch", 3]]
    states, pieces, repeats = inputs(positions)
    expected = reference_values(model, states, pieces, repeats)
    for batch_size in (1, 8, 32):
        maxima = [0.0, 0.0]
        for start in range(0, len(states), batch_size):
            batch = slice(start, start + batch_size)
            actual = session.run(None, {"states": states[batch]})
            for index, (value, reference, tolerance) in enumerate(zip(actual, expected, (1e-3, 1e-4))):
                np.testing.assert_allclose(value, reference[batch], atol=tolerance, rtol=0)
                maxima[index] = max(maxima[index], float(np.max(np.abs(value - reference[batch]))))
        print(f"Batch {batch_size:2} ({len(states)} positions): policy {maxima[0]:.3g}, WDL {maxima[1]:.3g}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path, help="Ming-Xiangqi repository root (contains the ming_xiangqi package)")
    parser.add_argument("weights", type=Path, nargs="?",
                        help="Safetensors checkpoint (default: ming_xiangqi/weights/ming-xiangqi-v1.safetensors)")
    parser.add_argument("--output", type=Path, default=Path("public/models/ming-xiangqi-v1.onnx"))
    parser.add_argument("--verify", type=Path, metavar="ONNX",
                        help="Only check an existing ONNX file against the checkpoint; nothing is written")
    args = parser.parse_args()

    torch.set_num_threads(4)
    model = load_reference(args.project, args.weights)
    sample_positions = import_module("xiangqi-fixtures").sample_positions
    positions = [item[2] for item in sample_positions(args.project, 64)]
    if args.verify is not None:
        validate(args.verify, model, positions)
        print(f"Verified {args.verify}, {args.verify.stat().st_size:,} bytes")
        return
    args.output.parent.mkdir(parents=True, exist_ok=True)
    pending = args.output.with_suffix(".onnx.tmp")
    try:
        example = torch.from_numpy(inputs(positions[:2])[0])
        with torch.no_grad():
            torch.onnx.export(
                BrowserModel(model).eval(), (example,), str(pending),
                dynamo=False, opset_version=17, do_constant_folding=False,
                input_names=["states"], output_names=["policy", "wdl"],
                dynamic_axes={name: {0: "batch"} for name in ("states", "policy", "wdl")},
            )
        validate(pending, model, positions)
        pending.replace(args.output)
    finally:
        pending.unlink(missing_ok=True)
    print(f"Verified {args.output}, {args.output.stat().st_size:,} bytes")


if __name__ == "__main__":
    main()
