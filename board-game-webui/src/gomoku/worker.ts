/// <reference lib="webworker" />
import { OrtRuntime } from '../engine/runtime';
import { AREA, CENTER, encode, position, type Position } from './board';
import { GomokuSearch, type SearchInfo, type SearchOptions } from './search';

type Request =
  | { type: 'init'; modelUrl: string; ortBase: string; preferGpu: boolean }
  | { type: 'search'; id: number; game: readonly number[]; opts: SearchOptions; cancel?: SharedArrayBuffer }
  | { type: 'eval'; id: number; game: readonly number[] }
  | { type: 'stop'; id: number };

const send = (payload: object) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(payload);
let runtime: OrtRuntime;
let tree: GomokuSearch | undefined;
const analysisTrees = new Map<string, GomokuSearch>();
let current = -1;
let cancelled = -1;
let active: Promise<void> = Promise.resolve();
// The Gomoku model is faster on WebGPU even at batch 8 and peaks near 32 on the measured adapter.
const gpuMinBatch = 8;

async function evaluate(boards: Position[]) {
  const out = await runtime.run(encode(boards), [boards.length, 2, 15, 15]);
  const policies = out.policy.data as Float32Array;
  const wdl = out.wdl.data as Float32Array;
  return boards.map((_, i) => ({
    policy: policies.subarray(i * AREA, (i + 1) * AREA),
    value: wdl[i * 3] - wdl[i * 3 + 1],
  }));
}

self.onmessage = ({ data }: MessageEvent<Request>) => {
  if (data.type === 'stop') { cancelled = data.id; return; }
  if (data.type === 'search') current = data.id;
  active = active.then(async () => {
    if (data.type === 'init') {
      runtime = await OrtRuntime.load(data.modelUrl, data.preferGpu, data.ortBase, gpuMinBatch);
      await evaluate([position([CENTER])]);
      send({ type: 'ready', gpu: runtime.hasGpu, threads: runtime.threads });
    } else if (data.type === 'eval') {
      const [result] = await evaluate([position(data.game)]);
      send({ type: 'evaluated', id: data.id, value: result.value, score: result.value });
    } else {
      const { id, cancel } = data;
      const flag = cancel && new Int32Array(cancel);
      const stopped = () => id !== current || id === cancelled || Boolean(flag && Atomics.load(flag, 0));
      if (!stopped()) {
        const board = position(data.game);
        let search: GomokuSearch;
        if (data.opts.rootVisitLimit !== undefined) {
          const key = data.game.join(',');
          search = analysisTrees.get(key) ?? new GomokuSearch(board, evaluate);
          analysisTrees.delete(key);
          analysisTrees.set(key, search);
          if (analysisTrees.size > 3) analysisTrees.delete(analysisTrees.keys().next().value!);
        } else {
          tree ??= new GomokuSearch(board, evaluate);
          tree.reroot(board);
          search = tree;
        }
        const batch = data.opts.batch ?? Math.min(runtime.hasGpu ? 32 : 8, data.opts.sims);
        const progress = data.opts.rootVisitLimit === undefined ? undefined : (info: SearchInfo) => {
          if (!stopped()) send({ type: 'progress', id, info });
        };
        const info = await search.run({ ...data.opts, batch }, stopped, progress);
        if (!stopped()) { send({ type: 'result', id, info }); return; }
      }
      send({ type: 'cancelled', id });
    }
  }).catch(error => {
    if (data.type === 'search' && data.opts.rootVisitLimit !== undefined) analysisTrees.delete(data.game.join(','));
    else tree = undefined;
    send({ type: 'error', id: 'id' in data ? data.id : undefined, message: String(error) });
  });
};
