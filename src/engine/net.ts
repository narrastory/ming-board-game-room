// Neural evaluator: onnxruntime-web session, D4-randomized inputs, batched runs.
import * as ort from "onnxruntime-web/wasm";
import { legalMoves, movesH, movesL } from "./board";
import type { Evaluation, Pos4 } from "./mcts";

// GATHER[s][j]: destination square j of symmetry s reads source square GATHER[s][j] (numpy rot90/fliplr).
const GATHER: Int32Array[] = [];
{
  let g: number[][] = Array.from({ length: 8 }, (_, r) => Array.from({ length: 8 }, (_, c) => r * 8 + c));
  const rot = (a: number[][]) => a.map((_, i) => a.map((_, j) => a[j][7 - i]));
  const flip = (a: number[][]) => a.map((row) => [...row].reverse());
  for (let k = 0; k < 4; k++) {
    GATHER.push(Int32Array.from(g.flat()));
    GATHER.push(Int32Array.from(flip(g).flat()));
    g = rot(g);
  }
}

function setBits(out: Float32Array, offset: number, l: number, h: number, order: Int32Array) {
  for (let j = 0; j < 64; j++) {
    const s = order[j];
    out[offset + j] = s < 32 ? (l >>> s) & 1 : (h >>> (s - 32)) & 1;
  }
}

export class Net {
  private session: ort.InferenceSession;
  backend: string;
  threads = 1;
  private constructor(session: ort.InferenceSession, backend: string) { this.session = session; this.backend = backend; }
  calls = 0;
  rows = 0;

  static async load(url: string, preferGpu: boolean, base: string): Promise<Net> {
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
    // ORT glue + wasm are served as static files so its pthread workers can be spawned from them.
    ort.env.wasm.wasmPaths = { mjs: base + "ort-wasm-simd-threaded.mjs", wasm: base + "ort-wasm-simd-threaded.wasm" };
    const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
    const tries: string[][] = preferGpu && "gpu" in navigator ? [["webgpu"], ["wasm"]] : [["wasm"]];
    let last: unknown;
    for (const providers of tries) {
      try {
        const s = await ort.InferenceSession.create(bytes, { executionProviders: providers, graphOptimizationLevel: "all" });
        const net = new Net(s, providers[0]);
        net.threads = ort.env.wasm.numThreads as number;
        return net;
      } catch (e) { last = e; }
    }
    throw last;
  }

  private queue: Promise<unknown> = Promise.resolve();

  /** Serialized: onnxruntime-web sessions must not run concurrently. */
  evaluate(positions: Pos4[], randomSymmetry = true): Promise<Evaluation[]> {
    const job = this.queue.then(() => this.run(positions, randomSymmetry));
    this.queue = job.catch(() => undefined);
    return job;
  }

  private async run(positions: Pos4[], randomSymmetry: boolean): Promise<Evaluation[]> {
    const b = positions.length;
    const input = new Float32Array(b * 256);
    const orders: Int32Array[] = [];
    positions.forEach(([pl, ph, ol, oh], i) => {
      const order = GATHER[randomSymmetry ? (Math.random() * 8) | 0 : 0];
      orders.push(order);
      legalMoves(pl, ph, ol, oh);
      const ml = movesL, mh = movesH;
      legalMoves(ol, oh, pl, ph);
      setBits(input, i * 256, pl, ph, order);
      setBits(input, i * 256 + 64, ol, oh, order);
      setBits(input, i * 256 + 128, ml, mh, order);
      setBits(input, i * 256 + 192, movesL, movesH, order);
    });
    const out = await this.session.run({ states: new ort.Tensor("float32", input, [b, 4, 8, 8]) });
    this.calls++; this.rows += b;
    const pol = out.policy.data as Float32Array, wdl = out.wdl.data as Float32Array, score = out.score.data as Float32Array;
    return positions.map((_, i) => {
      const policy = new Float32Array(64);
      const order = orders[i];
      for (let j = 0; j < 64; j++) policy[order[j]] = pol[i * 64 + j];
      return { policy, value: wdl[i * 3 + 2] - wdl[i * 3], score: score[i] * 64 };
    });
  }
}
