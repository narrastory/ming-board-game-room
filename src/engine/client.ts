// Promise-based client for the engine worker.
import type { Game } from "./board";
import type { SearchInfo, SearchOptions } from "./mcts";
import type { EngineRequest, EngineResponse } from "./worker";

export type SearchParams = Partial<Omit<SearchOptions, "onProgress" | "shouldStop">>;

export class Engine {
  private worker: Worker;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: never) => void; reject: (e: Error) => void; progress?: (i: SearchInfo) => void }>();
  ready: Promise<string>;
  gpu = false;
  threads = 1;

  constructor(modelUrl: string, preferGpu = true) {
    this.worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    let readyResolve!: (b: string) => void, readyReject!: (e: Error) => void;
    this.ready = new Promise((res, rej) => { readyResolve = res; readyReject = rej; });
    this.worker.onmessage = (e: MessageEvent<EngineResponse>) => {
      const m = e.data;
      if (m.type === "ready") { this.gpu = m.gpu; this.threads = m.threads; readyResolve(m.gpu ? `WebGPU + WASM ×${m.threads}` : `WASM ×${m.threads}`); }
      else if (m.type === "error") {
        readyReject(new Error(m.message));
        for (const p of this.pending.values()) p.reject(new Error(m.message));
        this.pending.clear();
      } else if (m.type === "progress") this.pending.get(m.id)?.progress?.(m.info);
      else if (m.type === "result") {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        p?.resolve(m.info as never);
      } else if (m.type === "evaluated") {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        p?.resolve({ value: m.value, score: m.score } as never);
      }
    };
    this.worker.onerror = (event) => { event.preventDefault(); readyReject(new Error(event.message)); };
    this.post({ type: "init", modelUrl, ortBase: new URL("../ort/", modelUrl).href, preferGpu });
  }

  private post(m: EngineRequest) { this.worker.postMessage(m); }

  search(game: Game, opts: SearchParams, progress?: (i: SearchInfo) => void): { id: number; promise: Promise<SearchInfo> } {
    const id = this.nextId++;
    const promise = new Promise<SearchInfo>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: never) => void, reject, progress });
    });
    this.post({ type: "search", id, game, opts });
    return { id, promise };
  }

  evaluate(game: Game): Promise<{ value: number; score: number }> {
    const id = this.nextId++;
    const promise = new Promise<{ value: number; score: number }>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: never) => void, reject });
    });
    this.post({ type: "eval", id, game });
    return promise;
  }

  stop() { this.post({ type: "stop" }); }
  dispose() { this.worker.terminate(); }
}
