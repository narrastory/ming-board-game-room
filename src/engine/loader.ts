import { useEffect, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Engine } from './client';
import { ensureServiceWorker } from './serviceWorker';

type State =
  | { phase: 'waiting' | 'preparing' | 'starting' }
  | { phase: 'downloading'; loaded: number; total: number }
  | { phase: 'ready'; engine: Engine }
  | { phase: 'failed'; error: string; file?: string };

interface Manifest { files: Record<string, { bytes: number }> }
let state: State = { phase: 'waiting' };
const listeners = new Set<() => void>();

function publish(next: State) {
  state = next;
  listeners.forEach(listener => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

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

async function start() {
  if (state.phase !== 'waiting' && state.phase !== 'failed') return;
  publish({ phase: 'preparing' });
  let engine: Engine | undefined;
  try {
    await ensureServiceWorker();
    const manifestFile = 'engine-manifest.json';
    const [response, gpu] = await Promise.all([fetch(manifestFile), gpuAvailable()]);
    if (!response.ok) throw new DownloadError(manifestFile);
    const manifest: Manifest = await response.json();
    const model = 'models/model.onnx';
    const runtime = 'ort/ort-wasm-simd-threaded' + (gpu ? '.asyncify' : '');
    const files = [model, runtime + '.mjs', runtime + '.wasm'];
    const total = files.reduce((bytes, file) => bytes + manifest.files[file].bytes, 0);
    const abort = new AbortController();
    let loaded = 0;
    publish({ phase: 'downloading', loaded, total });
    try {
      await Promise.all(files.map(file => download(file, abort.signal, bytes => {
        if (abort.signal.aborted) return;
        loaded += bytes;
        publish({ phase: 'downloading', loaded, total });
      })));
    } finally {
      abort.abort();
    }
    publish({ phase: 'starting' });
    engine = new Engine(new URL(model, document.baseURI).href, gpu);
    await engine.ready;
    publish({ phase: 'ready', engine });
  } catch (error) {
    engine?.dispose();
    publish(error instanceof DownloadError
      ? { phase: 'failed', error: 'loader.requestFailed', file: error.file }
      : { phase: 'failed', error: 'loader.workerFailed' });
  }
}

export function useBackendLabel(engine: Engine) {
  const { t } = useTranslation();
  return t(engine.gpu ? 'backend.gpu' : engine.threads === 1 ? 'backend.single' : 'backend.cpu', { n: engine.threads });
}

function retry() {
  if (state.phase === 'ready') {
    state.engine.dispose();
    publish({ phase: 'waiting' });
  }
  return start();
}

export function useEngine() {
  const snapshot = useSyncExternalStore(subscribe, () => state);
  useEffect(() => { if (state.phase === 'waiting') void start(); }, []);
  return { state: snapshot, retry };
}
