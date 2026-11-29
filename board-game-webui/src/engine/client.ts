import type { Game } from './board';
import type { SearchInfo, SearchOptions } from './mcts';
import type { EngineRequest, EngineResponse } from './worker';

export type SearchParams = Partial<Omit<SearchOptions, 'onProgress' | 'shouldStop' | 'solveRoot'>> & { reuseTree?: boolean; treeKey?: number; rootVisitLimit?: number };

interface Pending<Info> {
  resolve: (value: never) => void;
  reject: (error: Error) => void;
  progress?: (info: Info) => void;
  cancel?: Int32Array<SharedArrayBuffer>;
}

type Request<Position, Options> = Exclude<EngineRequest, { type: 'search' | 'eval' }>
  | { type: 'search'; id: number; game: Position; opts: Options; cancel?: SharedArrayBuffer }
  | { type: 'eval'; id: number; game: Position };
type Response<Info> = Exclude<EngineResponse, { type: 'progress' | 'result' }>
  | { type: 'progress' | 'result'; id: number; info: Info };

export class Engine<Position = Game, Info = SearchInfo, Options = SearchParams> {
  private worker: Worker;
  private nextId = 1;
  private currentSearch?: number;
  private pending = new Map<number, Pending<Info>>();
  private failure?: Error;
  ready: Promise<string>;
  gpu = false;
  threads = 1;

  constructor(modelUrl: string, preferGpu = true, worker?: Worker) {
    this.worker = worker ?? new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    let readyResolve!: (backend: string) => void;
    let readyReject!: (error: Error) => void;
    this.ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });

    this.worker.onmessage = (event: MessageEvent<Response<Info>>) => {
      const message = event.data;
      if (message.type === 'ready') {
        this.gpu = message.gpu;
        this.threads = message.threads;
        readyResolve(this.gpu ? 'WebGPU + WASM ×' + this.threads : 'WASM ×' + this.threads);
        return;
      }
      if (message.type === 'error' && message.id === undefined) {
        const error = new Error(message.message);
        this.fail(error);
        readyReject(error);
        return;
      }
      if (message.id === undefined) return;
      const entry = this.pending.get(message.id);
      if (message.type === 'progress') {
        entry?.progress?.(message.info);
        return;
      }
      this.pending.delete(message.id);
      if (message.type === 'result') entry?.resolve(message.info as never);
      if (message.type === 'evaluated') entry?.resolve({ value: message.value, score: message.score } as never);
      if (message.type === 'cancelled') entry?.reject(new DOMException('Search cancelled', 'AbortError'));
      if (message.type === 'error') entry?.reject(new Error(message.message));
    };
    this.worker.onerror = event => {
      event.preventDefault();
      const error = new Error(event.message);
      this.fail(error);
      readyReject(error);
    };
    this.post({ type: 'init', modelUrl, ortBase: new URL('../ort/', modelUrl).href, preferGpu });
  }

  private post(message: Request<Position, Options>) { this.worker.postMessage(message); }

  private fail(error: Error) {
    this.failure = error;
    for (const request of this.pending.values()) request.reject(error);
    this.pending.clear();
  }

  search(game: Position, opts: Options, progress?: (info: Info) => void) {
    this.stop();
    const id = this.nextId++;
    if (this.failure) return { id, promise: Promise.reject<Info>(this.failure) };
    this.currentSearch = id;
    // The shared flag lets a synchronous exact solve notice cancellation between deadline checks.
    const cancel = self.crossOriginIsolated && typeof SharedArrayBuffer === 'function' ? new Int32Array(new SharedArrayBuffer(4)) : undefined;
    const promise = new Promise<Info>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, progress, cancel });
    });
    this.post({ type: 'search', id, game, opts, cancel: cancel?.buffer });
    return { id, promise };
  }

  evaluate(game: Position): Promise<{ value: number; score: number }> {
    if (this.failure) return Promise.reject(this.failure);
    const id = this.nextId++;
    const promise = new Promise<{ value: number; score: number }>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
    this.post({ type: 'eval', id, game });
    return promise;
  }

  stop(id = this.currentSearch) {
    if (id === undefined) return;
    const entry = this.pending.get(id);
    if (!entry) return;
    if (entry.cancel) Atomics.store(entry.cancel, 0, 1);
    this.post({ type: 'stop', id });
  }

  dispose() {
    this.worker.terminate();
    this.fail(new DOMException('Engine closed', 'AbortError'));
  }
}
