/// <reference lib="webworker" />
// Engine worker: owns the ONNX session and the search tree.
import { relative, type Game } from "./board";
import { MCTS, type SearchInfo, type SearchOptions, type Pos4 } from "./mcts";
import { Net } from "./net";
import { solveAsync } from "./solveAsync";
import type { SearchParams } from "./client";

let net: Net | null = null;
let tree: MCTS | null = null;
const analysisTrees = new Map<number, MCTS>();
let stopped = -1; // id of the search a stop request targeted
let current = 0;
let active: Promise<unknown> = Promise.resolve();

export type EngineRequest =
  | { type: "init"; modelUrl: string; ortBase: string; preferGpu: boolean }
  | { type: "search"; id: number; game: Game; opts: SearchParams; cancel?: SharedArrayBuffer }
  | { type: "eval"; id: number; game: Game }
  | { type: "stop"; id: number };

export type EngineResponse =
  | { type: "ready"; gpu: boolean; threads: number }
  | { type: "error"; message: string; id?: number }
  | { type: "cancelled"; id: number }
  | { type: "progress"; id: number; info: SearchInfo }
  | { type: "result"; id: number; info: SearchInfo }
  | { type: "evaluated"; id: number; value: number; score: number };

const post = (m: EngineResponse) => (self as unknown as Worker).postMessage(m);

const DEFAULTS: SearchOptions = {
  sims: 400, timeMs: 3000, batch: 8, cpuct: 1.6, exactLeaf: 8, exactRoot: 14, exactRootMs: 4000,
};

self.onmessage = async (e: MessageEvent<EngineRequest>) => {
  const m = e.data;
  try {
    if (m.type === "init") {
      net = await Net.load(m.modelUrl, m.preferGpu, m.ortBase);
      await net.evaluate([[0x10000000, 0x8, 0x8000000, 0x10]]); // warm-up
      post({ type: "ready", gpu: net.hasGpu, threads: net.threads });
    } else if (m.type === "stop") {
      stopped = m.id;
    } else if (m.type === "eval") {
      const p = relative(m.game);
      const [ev] = await net!.evaluate([[p.pl, p.ph, p.ol, p.oh]], false);
      post({ type: "evaluated", id: m.id, value: ev.value, score: ev.score });
    } else if (m.type === "search") {
      const { id, opts, cancel } = m;
      const flag = cancel ? new Int32Array(cancel) : undefined;
      current = id;
      const shouldStop = () => stopped === id || current !== id || (flag !== undefined && Atomics.load(flag, 0) !== 0);
      await active; // let the previous search unwind before touching its tree
      if (shouldStop()) { post({ type: "cancelled", id }); return; }
      const p = relative(m.game);
      const pos: Pos4 = [p.pl, p.ph, p.ol, p.oh];
      const evaluator = (ps: Pos4[]) => net!.evaluate(ps);
      let searchTree: MCTS;
      if (opts.treeKey !== undefined) {
        searchTree = analysisTrees.get(opts.treeKey) ?? new MCTS(pos, evaluator);
        analysisTrees.delete(opts.treeKey);
        analysisTrees.set(opts.treeKey, searchTree);
        // Bound memory independently of the number of historical positions.
        if (analysisTrees.size > 3) analysisTrees.delete(analysisTrees.keys().next().value!);
      } else {
        if (!tree || opts.reuseTree === false) tree = new MCTS(pos, evaluator);
        else tree.reroot(pos);
        searchTree = tree;
      }
      const sims = Math.min(opts.sims ?? DEFAULTS.sims, (opts.rootVisitLimit ?? Infinity) - searchTree.root.N);
      const job = searchTree.run({
        ...DEFAULTS, ...opts, sims,
        shouldStop,
        solveRoot: flag ? undefined : (position, all, timeMs) => solveAsync({ position, all, timeMs }, shouldStop),
        onProgress: (i) => post({ type: "progress", id, info: i }),
      });
      active = job.catch(() => undefined);
      post({ type: "result", id, info: await job });
    }
  } catch (err) {
    post({ type: "error", id: "id" in m ? m.id : undefined, message: err instanceof Error ? err.message : String(err) });
  }
};
