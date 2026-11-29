/// <reference lib="webworker" />
import { OrtRuntime } from '../engine/runtime';
import { position } from './board';
import { QUORIDOR_GPU_MIN_BATCH, quoridorBatch, warmQuoridorEvaluator } from './inference';
import { masterBudget, QuoridorSearch, type Evaluate, type QuoridorRequest, type SearchInfo, type SearchOptions } from './search';

type Request =
  | { type: 'init'; modelUrl: string; ortBase: string; preferGpu: boolean }
  | { type: 'search'; id: number; game: QuoridorRequest; opts: SearchOptions; cancel?: SharedArrayBuffer }
  | { type: 'eval'; id: number; game: QuoridorRequest }
  | { type: 'stop'; id: number };

const send = (payload: object) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(payload);
let runtime: OrtRuntime;
let evaluate: Evaluate;
let tree: QuoridorSearch | undefined;
let evaluationsPerSecond = 0;
let current = -1, cancelled = -1;
let active: Promise<void> = Promise.resolve();
const analysisTrees = new Map<string, QuoridorSearch>();

self.onmessage = ({ data }: MessageEvent<Request>) => {
  if (data.type === 'stop') {
    if (data.id === current) cancelled = data.id;
    return;
  }
  if (data.type === 'search') current = data.id;
  active = active.then(async () => {
    if (data.type === 'init') {
      runtime = await OrtRuntime.load(data.modelUrl, data.preferGpu, data.ortBase, QUORIDOR_GPU_MIN_BATCH);
      evaluate = await warmQuoridorEvaluator(runtime);
      evaluationsPerSecond = runtime.hasGpu ? 1580 : runtime.threads > 1 ? 799 : 251;
      send({ type: 'ready', gpu: runtime.hasGpu, threads: runtime.threads });
      return;
    }
    const board = position(data.game.moves);
    if (data.type === 'eval') {
      const [{ value }] = await evaluate([board]);
      send({ type: 'evaluated', id: data.id, value, score: value });
      return;
    }
    const { id, cancel, opts } = data;
    const flag = cancel && new Int32Array(cancel);
    const stopped = () => id !== current || id === cancelled || Boolean(flag && Atomics.load(flag, 0));
    if (!stopped()) {
      let search: QuoridorSearch;
      let progress: ((info: SearchInfo) => void) | undefined;
      if (opts.rootVisitLimit !== undefined) {
        const key = board.moves.join(',');
        search = analysisTrees.get(key) ?? new QuoridorSearch(board, evaluate);
        analysisTrees.delete(key);
        analysisTrees.set(key, search);
        if (analysisTrees.size > 3) analysisTrees.delete(analysisTrees.keys().next().value!);
        progress = info => { if (!stopped()) send({ type: 'progress', id, info }); };
      } else {
        tree ??= new QuoridorSearch(board, evaluate);
        tree.reroot(board);
        search = tree;
      }
      const sims = opts.master ? masterBudget(evaluationsPerSecond, opts.timeMs / 1000) : opts.sims;
      const info = await search.run({ ...opts, sims, solver: true, batch: opts.batch ?? quoridorBatch(runtime.hasGpu) }, stopped, progress);
      if (!stopped()) {
        if (info.stats.networkEvaluations >= 8 && info.elapsedMs > 0) {
          const speed = 1000 * info.stats.networkEvaluations / info.elapsedMs;
          evaluationsPerSecond = evaluationsPerSecond * 0.75 + speed * 0.25;
        }
        send({ type: 'result', id, info });
        return;
      }
    }
    send({ type: 'cancelled', id });
  }).catch(error => {
    if (data.type === 'search' && data.opts.rootVisitLimit !== undefined) analysisTrees.delete(data.game.moves.join(','));
    else tree = undefined;
    send({ type: 'error', id: 'id' in data ? data.id : undefined, message: String(error) });
  });
};
