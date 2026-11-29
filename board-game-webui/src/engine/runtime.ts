import type * as Ort from 'onnxruntime-web';

export class OrtRuntime {
  private ort: typeof Ort;
  private wasm: Ort.InferenceSession;
  private webgpu: Ort.InferenceSession | null;
  private pending: Promise<unknown> = Promise.resolve();
  private gpuMinBatch: number;
  readonly threads: number;

  private constructor(ort: typeof Ort, wasm: Ort.InferenceSession, webgpu: Ort.InferenceSession | null, gpuMinBatch: number) {
    this.ort = ort;
    this.wasm = wasm;
    this.webgpu = webgpu;
    this.gpuMinBatch = gpuMinBatch;
    this.threads = ort.env.wasm.numThreads as number;
  }

  get hasGpu() { return this.webgpu !== null; }

  static async load(url: string, preferGpu: boolean, base: string, gpuMinBatch = 24) {
    let adapter: unknown;
    if (preferGpu && 'gpu' in navigator) {
      try { adapter = await (navigator as Navigator & { gpu: { requestAdapter(): Promise<unknown> } }).gpu.requestAdapter(); }
      catch { adapter = null; }
    }
    const ort: typeof Ort = adapter ? await import('onnxruntime-web/webgpu') : await import('onnxruntime-web/wasm');
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
    const flavor = adapter ? 'ort-wasm-simd-threaded.asyncify' : 'ort-wasm-simd-threaded';
    ort.env.wasm.wasmPaths = { mjs: base + flavor + '.mjs', wasm: base + flavor + '.wasm' };
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Model download failed (${response.status})`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const wasm = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    let gpu: Ort.InferenceSession | null = null;
    if (adapter) {
      try {
        gpu = await ort.InferenceSession.create(bytes, { executionProviders: ['webgpu'], graphOptimizationLevel: 'all' });
      } catch (error) {
        console.warn('WebGPU session failed, using WASM', error);
      }
    }
    return new OrtRuntime(ort, wasm, gpu, gpuMinBatch);
  }

  run(input: Float32Array, shape: number[]) {
    const request = this.pending.then(async () => {
      const feeds = { states: new this.ort.Tensor('float32', input, shape) };
      if (this.webgpu && shape[0] >= this.gpuMinBatch) {
        try { return await this.webgpu.run(feeds); }
        catch (error) {
          console.warn('WebGPU evaluation failed, using WASM', error);
          await this.webgpu.release().catch(() => undefined);
          this.webgpu = null;
        }
      }
      return this.wasm.run(feeds);
    });
    this.pending = request.catch(() => undefined);
    return request;
  }
}
