// Neural evaluator: onnxruntime-web session, D4-randomized inputs, batched runs.
import { OrtRuntime } from "./runtime";

// Batches at least this large go to the GPU session when one exists.
export const GPU_MIN_BATCH = 24;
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
  private runtime: OrtRuntime;
  calls = 0;
  rows = 0;
  private constructor(runtime: OrtRuntime) {
    this.runtime = runtime;
  }
  get hasGpu() { return this.runtime.hasGpu; }
  get threads() { return this.runtime.threads; }

  /** WASM session always; plus a WebGPU session when the browser exposes a usable adapter. */
  static async load(url: string, preferGpu: boolean, base: string): Promise<Net> {
    return new Net(await OrtRuntime.load(url, preferGpu, base, GPU_MIN_BATCH));
  }

  async evaluate(positions: Pos4[], randomSymmetry = true): Promise<Evaluation[]> {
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
    const out = await this.runtime.run(input, [b, 4, 8, 8]);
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
