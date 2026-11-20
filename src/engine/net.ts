// Neural evaluator: onnxruntime-web session, D4-randomized inputs, batched runs.
import type * as Ort from "onnxruntime-web";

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
  private ort: typeof Ort;
  private cpu: Ort.InferenceSession;
  private gpu: Ort.InferenceSession | null;
  threads = 1;
  calls = 0;
  rows = 0;
  private constructor(ort: typeof Ort, cpu: Ort.InferenceSession, gpu: Ort.InferenceSession | null) {
    this.ort = ort; this.cpu = cpu; this.gpu = gpu;
  }
  get hasGpu() { return this.gpu !== null; }

  /** WASM session always; plus a WebGPU session when the browser exposes a usable adapter. */
  static async load(url: string, preferGpu: boolean, base: string): Promise<Net> {
    let adapter: unknown = null;
    if (preferGpu && "gpu" in navigator) {
      try { adapter = await (navigator as unknown as { gpu: { requestAdapter(): Promise<unknown> } }).gpu.requestAdapter(); } catch { adapter = null; }
    }
    // The WebGPU build (JSEP) also contains the CPU kernels, so one runtime serves both sessions.
    const ort: typeof Ort = adapter ? await import("onnxruntime-web/webgpu") : await import("onnxruntime-web/wasm");
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
    // ORT glue + wasm are served as static files so its pthread workers can be spawned from them.
    const flavor = adapter ? "ort-wasm-simd-threaded.asyncify" : "ort-wasm-simd-threaded";
    ort.env.wasm.wasmPaths = { mjs: base + flavor + ".mjs", wasm: base + flavor + ".wasm" };
    const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
    const cpu = await ort.InferenceSession.create(bytes, { executionProviders: ["wasm"], graphOptimizationLevel: "all" });
    let gpu: Ort.InferenceSession | null = null;
    if (adapter) {
      try {
        gpu = await ort.InferenceSession.create(bytes, { executionProviders: ["webgpu"], graphOptimizationLevel: "all" });
      } catch (e) { console.warn("WebGPU session failed, using WASM only", e); }
    }
    const net = new Net(ort, cpu, gpu);
    net.threads = ort.env.wasm.numThreads as number;
    return net;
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
    const session = this.gpu && b >= GPU_MIN_BATCH ? this.gpu : this.cpu;
    const out = await session.run({ states: new this.ort.Tensor("float32", input, [b, 4, 8, 8]) });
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
