import { useEffect, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Engine } from './client';
import { ensureServiceWorker } from './serviceWorker';
import type { SearchInfo, SearchOptions } from '../gomoku/search';
import type { SearchInfo as XiangqiInfo, SearchOptions as XiangqiOptions, XiangqiRequest } from '../xiangqi/search';
import type { SearchInfo as QuoridorInfo, SearchOptions as QuoridorOptions, QuoridorRequest } from '../quoridor/search';

interface Backend { gpu: boolean; threads: number }
interface Loadable extends Backend { ready: Promise<string>; dispose(): void }
type State<T = Backend> =
  | { phase: 'waiting' | 'preparing' | 'starting' }
  | { phase: 'downloading'; loaded: number; total: number }
  | { phase: 'ready'; engine: T }
  | { phase: 'failed'; error: string; file?: string };

interface Manifest { files: Record<string, { bytes: number }> }
interface EngineAssets { manifest: Manifest; gpu: boolean; runtimeFiles: string[] }
interface RuntimeDownload {
  loaded: number;
  done: boolean;
  promise: Promise<void>;
  listeners: Set<() => void>;
}
export interface EngineLoadView { state: State; retry: () => Promise<void> }

let engineAssets: Promise<EngineAssets> | undefined;
let runtimeDownload: RuntimeDownload | undefined;

async function gpuAvailable() {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
  try { return Boolean(await gpu?.requestAdapter()); }
  catch { return false; }
}

class DownloadError extends Error {
  file: string;
  constructor(file: string) { super(file); this.file = file; }
}

async function download(file: string, signal: AbortSignal, advance: (bytes: number) => void) {
  try {
    const response = await fetch(file, { signal });
    if (!response.ok || !response.body) throw new Error();
    const reader = response.body.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        advance(value.byteLength);
      }
    } finally {
      reader.releaseLock();
    }
  } catch {
    throw new DownloadError(file);
  }
}

function getEngineAssets() {
  return engineAssets ??= (async () => {
    await ensureServiceWorker();
    const manifestFile = 'engine-manifest.json';
    const [response, gpu] = await Promise.all([fetch(manifestFile), gpuAvailable()]);
    if (!response.ok) throw new DownloadError(manifestFile);
    const manifest: Manifest = await response.json();
    const runtime = 'ort/ort-wasm-simd-threaded' + (gpu ? '.asyncify' : '');
    return { manifest, gpu, runtimeFiles: [runtime + '.mjs', runtime + '.wasm'] };
  })().catch(error => {
    engineAssets = undefined;
    throw error;
  });
}

function getRuntimeDownload(files: string[]) {
  if (runtimeDownload) return runtimeDownload;
  const abort = new AbortController();
  const transfer: RuntimeDownload = {
    loaded: 0,
    done: false,
    listeners: new Set(),
    promise: Promise.all(files.map(file => download(file, abort.signal, bytes => {
      transfer.loaded += bytes;
      transfer.listeners.forEach(listener => listener());
    }))).then(() => {
      transfer.done = true;
    }, error => {
      abort.abort();
      runtimeDownload = undefined;
      throw error;
    }),
  };
  return runtimeDownload = transfer;
}

export async function preloadEngineRuntime() {
  await ensureServiceWorker();
  // Without a controlling service worker the download cannot reliably warm our shared cache.
  if (!navigator.serviceWorker?.controller) return;
  const { runtimeFiles } = await getEngineAssets();
  await getRuntimeDownload(runtimeFiles).promise;
}

function createEngineLoader<T extends Loadable>(model: string, create: (url: string, gpu: boolean) => T) {
  let state: State<T> = { phase: 'waiting' };
  let consumers = 0;
  let releaseTimer: number | undefined;
  const listeners = new Set<() => void>();
  function publish(next: State<T>) {
    state = next;
    listeners.forEach(listener => listener());
  }
  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }
  function releaseWhenIdle() {
    if (consumers || state.phase !== 'ready' || releaseTimer !== undefined) return;
    releaseTimer = window.setTimeout(() => {
      releaseTimer = undefined;
      if (consumers || state.phase !== 'ready') return;
      state.engine.dispose();
      publish({ phase: 'waiting' });
    }, 250);
  }
  async function start() {
    if (state.phase !== 'waiting' && state.phase !== 'failed') return;
    publish({ phase: 'preparing' });
    let engine: T | undefined;
    try {
      const { manifest, gpu, runtimeFiles } = await getEngineAssets();
      const runtime = getRuntimeDownload(runtimeFiles);
      const includeRuntime = !runtime.done;
      const runtimeBytes = includeRuntime ? runtimeFiles.reduce((bytes, file) => bytes + manifest.files[file].bytes, 0) : 0;
      const total = manifest.files[model].bytes + runtimeBytes;
      const abort = new AbortController();
      let modelBytes = 0;
      const report = () => {
        if (!abort.signal.aborted) publish({
          phase: 'downloading', loaded: modelBytes + (includeRuntime ? runtime.loaded : 0), total,
        });
      };
      if (includeRuntime) runtime.listeners.add(report);
      report();
      try {
        await Promise.all([runtime.promise, download(model, abort.signal, bytes => {
          modelBytes += bytes;
          report();
        })]);
      } finally {
        runtime.listeners.delete(report);
        abort.abort();
      }
      publish({ phase: 'starting' });
      engine = create(new URL(model, document.baseURI).href, gpu);
      await engine.ready;
      publish({ phase: 'ready', engine });
      releaseWhenIdle();
    } catch (error) {
      engine?.dispose();
      publish(error instanceof DownloadError
        ? { phase: 'failed', error: 'loader.requestFailed', file: error.file }
        : { phase: 'failed', error: 'loader.workerFailed' });
    }
  }

  function retry() {
    if (state.phase === 'ready') {
      state.engine.dispose();
      publish({ phase: 'waiting' });
    }
    return start();
  }
  return function useLoader(enabled = true) {
    const snapshot = useSyncExternalStore(subscribe, () => state);
    useEffect(() => {
      if (!enabled) return;
      consumers++;
      window.clearTimeout(releaseTimer);
      releaseTimer = undefined;
      if (state.phase === 'waiting') void start();
      return () => {
        consumers--;
        releaseWhenIdle();
      };
    }, [enabled]);
    return { state: snapshot, retry };
  };
}

export const useEngine = createEngineLoader('models/ming-reversi-h1.onnx', (url, gpu) => new Engine(url, gpu));
export const useGomokuEngine = createEngineLoader('models/ming-gomoku-v1.onnx', (url, gpu) =>
  new Engine<readonly number[], SearchInfo, SearchOptions>(url, gpu,
    new Worker(new URL('../gomoku/worker.ts', import.meta.url), { type: 'module' })));
export const useXiangqiEngine = createEngineLoader('models/ming-xiangqi-v1.onnx', (url, gpu) =>
  new Engine<XiangqiRequest, XiangqiInfo, XiangqiOptions>(url, gpu,
    new Worker(new URL('../xiangqi/worker.ts', import.meta.url), { type: 'module' })));
export const useQuoridorEngine = createEngineLoader('models/ming-quoridor-v1.onnx', (url, gpu) =>
  new Engine<QuoridorRequest, QuoridorInfo, QuoridorOptions>(url, gpu,
    new Worker(new URL('../quoridor/worker.ts', import.meta.url), { type: 'module' })));

export function useBackendLabel(engine: Backend) {
  const { t } = useTranslation();
  return t(engine.gpu ? 'backend.gpu' : engine.threads === 1 ? 'backend.single' : 'backend.cpu', { n: engine.threads });
}
