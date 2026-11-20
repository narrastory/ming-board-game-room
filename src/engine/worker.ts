/// <reference lib="webworker" />
// Engine worker: owns the ONNX session and the search tree.
import { relative, type Game } from "./board";
import { MCTS, type SearchInfo, type SearchOptions, type Pos4 } from "./mcts";
import { Net } from "./net";

let net: Net | null = null;
let tree: MCTS | null = null;
let stopped = -1; // id of the search a stop request targeted
let current = 0;
let active: Promise<unknown> = Promise.resolve();

export type EngineRequest =
  | { type: "init"; modelUrl: string; ortBase: string; preferGpu: boolean }
  | { type: "search"; id: number; game: Game; opts: Partial<SearchOptions> }
  | { type: "eval"; id: number; game: Game }
  | { type: "stop" };

export type EngineResponse =
  | { type: "ready"; backend: string; threads: number }
  | { type: "error"; message: string }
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
      post({ type: "ready", backend: net.backend, threads: net.threads });
    } else if (m.type === "stop") {
      stopped = current;
    } else if (m.type === "eval") {
      const p = relative(m.game);
      const [ev] = await net!.evaluate([[p.pl, p.ph, p.ol, p.oh]], false);
      post({ type: "evaluated", id: m.id, value: ev.value, score: ev.score });
    } else if (m.type === "search") {
      current = m.id;
      await active; // let the previous search unwind (it stops because current changed)
      if (current !== m.id) return;
      const p = relative(m.game);
      const pos: Pos4 = [p.pl, p.ph, p.ol, p.oh];
      const evaluator = (ps: Pos4[]) => net!.evaluate(ps);
      if (!tree) tree = new MCTS(pos, evaluator);
      else tree.reroot(pos);
      const id = m.id;
      const job = tree.run({
        ...DEFAULTS, ...m.opts,
        shouldStop: () => stopped === id || current !== id,
        onProgress: (i) => post({ type: "progress", id, info: i }),
      });
      active = job.catch(() => undefined);
      post({ type: "result", id, info: await job });
    }
  } catch (err) {
    post({ type: "error", message: String(err instanceof Error ? err.stack || err.message : err) });
  }
};
