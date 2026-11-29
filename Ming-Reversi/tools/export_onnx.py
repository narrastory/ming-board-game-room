"""Export the bundled weights to ONNX (FP16 weights), e.g. for onnxruntime-web in the browser.

    python tools/export_onnx.py ming_reversi/weights/ming-reversi-h1.onnx

Input  `states` float32 [B,4,8,8] (own, opponent, own legal, opponent legal).
Output `policy` [B,64] probabilities over legal moves, `wdl` [B,3] (loss, draw, win),
       `score` [B] final disc difference / 64, `ownership` [B,64].
"""
import argparse
import os
from pathlib import Path
import sys

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
import onnxruntime as ort
import torch
from torch import nn

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ming_reversi import load_model  # noqa: E402
from ming_reversi.network import LineMixBlock  # noqa: E402


class Wrapped(nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, states):
        out = self.model(states)
        return out.logits.softmax(-1), out.wdl.softmax(-1), out.score, out.ownership


def compact(model: onnx.ModelProto) -> onnx.ModelProto:
    """FP16 weights and int8 integer tables, cast back to their original type in the graph."""
    g = model.graph
    nodes = []
    for node in g.node:
        if node.op_type == "Constant" and node.attribute and node.attribute[0].name == "value":
            arr = numpy_helper.to_array(node.attribute[0].t)
            target = {np.dtype(np.float32): TensorProto.FLOAT, np.dtype(np.int64): TensorProto.INT64}.get(arr.dtype)
            if (target is not None and arr.size >= 1024 and np.all(arr == np.round(arr))
                    and arr.min() >= -128 and arr.max() <= 127):
                small = node.output[0] + "_int8"
                nodes.append(helper.make_node("Constant", [], [small],
                                              value=numpy_helper.from_array(arr.astype(np.int8), small)))
                nodes.append(helper.make_node("Cast", [small], [node.output[0]], to=target))
                continue
        nodes.append(node)
    casts, keep = [], []
    for init in g.initializer:
        arr = numpy_helper.to_array(init)
        if arr.dtype == np.float32 and arr.size >= 16:
            half = numpy_helper.from_array(arr.astype(np.float16), init.name + "_fp16")
            keep.append(half)
            casts.append(helper.make_node("Cast", [half.name], [init.name], to=TensorProto.FLOAT))
        else:
            keep.append(init)
    del g.initializer[:]
    g.initializer.extend(keep)
    del g.node[:]
    g.node.extend(casts + nodes)
    return model


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    a = ap.parse_args()
    model = load_model(device="cpu").float()
    for block in model.trunk:
        if isinstance(block, LineMixBlock):
            block.dense_index = block.dense_index_map()   # MatMul form: much faster in ONNX runtimes
    w = Wrapped(model)
    x = torch.zeros(2, 4, 8, 8)
    x[:, 0, 3, 4] = x[:, 0, 4, 3] = x[:, 1, 3, 3] = x[:, 1, 4, 4] = 1
    x[:, 2, 2, 3] = x[:, 2, 3, 2] = x[:, 2, 4, 5] = x[:, 2, 5, 4] = 1
    x[:, 3, 2, 4] = x[:, 3, 4, 2] = x[:, 3, 3, 5] = x[:, 3, 5, 3] = 1
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(w, (x,), a.out, input_names=["states"], output_names=["policy", "wdl", "score", "ownership"],
                      dynamic_axes={k: {0: "batch"} for k in ["states", "policy", "wdl", "score", "ownership"]},
                      opset_version=17, dynamo=False, do_constant_folding=False)
    m = compact(onnx.load(a.out))
    onnx.checker.check_model(m)
    onnx.save(m, a.out)
    got = ort.InferenceSession(a.out, providers=["CPUExecutionProvider"]).run(None, {"states": x.numpy()})
    with torch.no_grad():
        ref = w(x)
    err = max(float(np.abs(g - r.numpy()).max()) for g, r in zip(got, ref))
    print(f"{a.out}: {os.path.getsize(a.out) / 1e6:.2f} MB, max abs difference to PyTorch {err:.1e}")


if __name__ == "__main__":
    main()
