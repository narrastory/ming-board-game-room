/// <reference lib="webworker" />
import { OrtRuntime } from '../engine/runtime';
import { position } from './board';
import { warmXiangqiEvaluator, XIANGQI_GPU_MIN_BATCH, xiangqiBatch } from './inference';
import { XiangqiSearch, type Evaluate, type SearchInfo, type SearchOptions, type XiangqiRequest } from './search';

type Request =
  | { type: 'init'; modelUrl: string; ortBase: string; preferGpu: boolean }
  | { type: 'search'; id: number; game: XiangqiRequest; opts: SearchOptions; cancel?: SharedArrayBuffer }
  | { type: 'eval'; id: number; game: XiangqiRequest }
  | { type: 'stop'; id: number };

const send = (payload: object) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(payload);
let runtime: OrtRuntime;
let evaluate: Evaluate;
let tree: XiangqiSearch | undefined;
const analysisTrees = new Map<string, XiangqiSearch>();
let current = -1;
let cancelled = -1;
let active: Promise<void> = Promise.resolve();

const analysisKey = ({ fen, moves }: XiangqiRequest) => fen + '|' + moves.join(',');

self.onmessage = ({ data }: MessageEvent<Request>) => {
  if (data.type === 'stop') {
    if (data.id === current) cancelled = data.id;
    return;
  }
  if (data.type === 'search') current = data.id;
  active = active.then(async () => {
    if (data.type === 'init') {
      runtime = await OrtRuntime.load(data.modelUrl, data.preferGpu, data.ortBase, XIANGQI_GPU_MIN_BATCH);
      evaluate = await warmXiangqiEvaluator(runtime);
      send({ type: 'ready', gpu: runtime.hasGpu, threads: runtime.threads });
    } else if (data.type === 'eval') {
      const [{ value }] = await evaluate([position(data.game.fen, data.game.moves)]);
      send({ type: 'evaluated', id: data.id, value, score: value });
    } else {
      const { id, cancel, game, opts } = data;
      const flag = cancel && new Int32Array(cancel);
      const stopped = () => id !== current || id === cancelled || Boolean(flag && Atomics.load(flag, 0));
      if (!stopped()) {
        const board = position(game.fen, game.moves);
        let search: XiangqiSearch;
        let progress: ((info: SearchInfo) => void) | undefined;
        if (opts.rootVisitLimit !== undefined) {
          const key = analysisKey(game);
          search = analysisTrees.get(key) ?? new XiangqiSearch(board, evaluate);
          analysisTrees.delete(key);
          analysisTrees.set(key, search);
          if (analysisTrees.size > 3) analysisTrees.delete(analysisTrees.keys().next().value!);
          progress = info => { if (!stopped()) send({ type: 'progress', id, info }); };
        } else {
          tree ??= new XiangqiSearch(board, evaluate);
          tree.reroot(board);
          search = tree;
        }
        const info = await search.run({ ...opts, batch: opts.batch ?? xiangqiBatch(runtime.hasGpu) }, stopped, progress);
        if (!stopped()) { send({ type: 'result', id, info }); return; }
      }
      send({ type: 'cancelled', id });
    }
  }).catch(error => {
    if (data.type === 'search' && data.opts.rootVisitLimit !== undefined) analysisTrees.delete(analysisKey(data.game));
    else tree = undefined;
    send({ type: 'error', id: 'id' in data ? data.id : undefined, message: String(error) });
  });
};
