/// <reference lib="webworker" />
import { OrtRuntime } from '../src/engine/runtime';
import { moveFrom, moveTo, parseIccs, squareName } from '../src/xiangqi/actions';
import { fromFen, play, position, START_FEN, toFen, type Position, type Side } from '../src/xiangqi/board';
import { createXiangqiEvaluator, XIANGQI_GPU_MIN_BATCH, xiangqiBatch } from '../src/xiangqi/inference';
import { XiangqiSearch, type SearchInfo, type SearchOptions } from '../src/xiangqi/search';

export type Mode = 'nodes' | 'time';
export type Variant = 'solver' | 'tree_reuse';
export interface ArenaFixture {
  opening_book: { game_id: number; plies: string[]; fen: string }[];
  positions: { id: string | number; fen: string; checking_win_moves: string[] }[];
  mate_budget: {
    root_depth: number; child_depth: number; turn_ms: number;
    root_nodes: number; child_nodes: number; turn_nodes: number;
  };
  nodes: number;
  time_ms: number;
  max_plies: number;
}
type Request = {
  fixture: ArenaFixture;
  model: string;
  ortBase: string;
  preferGpu: boolean;
  quick: boolean;
};
type SearchRecord = SearchInfo['stats'] & {
  variant: Variant; side: Side; move: string; ms: number; inheritedVisits: number; repeats: number; nextRepeats: number;
  proven?: SearchInfo['proven']; proofSource?: SearchInfo['proofSource'];
};
export type ArenaEvent =
  | { type: 'backend'; gpu: boolean; threads: number; batch: number; adapter: object | null }
  | { type: 'puzzle'; mode: Mode; id: string | number; hit: boolean; turn: SearchRecord }
  | { type: 'game'; mode: Mode; opening: number; solverColor: Side; outcome: NonNullable<Position['outcome']> | null; turns: SearchRecord[] }
  | { type: 'done' }
  | { type: 'error'; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
const send = (event: ArenaEvent) => scope.postMessage(event);
const name = (move: number) => squareName(moveFrom(move)) + squareName(moveTo(move));

async function arena({ fixture, model, ortBase, preferGpu, quick }: Request) {
  const runtime = await OrtRuntime.load(model, preferGpu, ortBase, XIANGQI_GPU_MIN_BATCH);
  const evaluate = createXiangqiEvaluator(runtime);
  const batch = xiangqiBatch(runtime.hasGpu);
  const start = fromFen();
  for (const size of [1, XIANGQI_GPU_MIN_BATCH, batch]) {
    await evaluate(Array<Position>(size).fill(start));
  }
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ info: object }> } }).gpu;
  const adapter = preferGpu ? (await gpu?.requestAdapter())?.info : null;
  send({ type: 'backend', gpu: runtime.hasGpu, threads: runtime.threads, batch, adapter: adapter ? {
    vendor: Reflect.get(adapter, 'vendor'), architecture: Reflect.get(adapter, 'architecture'),
    device: Reflect.get(adapter, 'device'), description: Reflect.get(adapter, 'description'),
  } : null });

  function options(mode: Mode, variant: Variant): SearchOptions {
    return {
      sims: mode === 'nodes' ? fixture.nodes : Infinity, timeMs: mode === 'time' ? fixture.time_ms : Infinity,
      batch, solver: variant === 'solver', avoidRepetition: true, drawPreference: 0,
      tactics: { rootDepth: fixture.mate_budget.root_depth, childDepth: fixture.mate_budget.child_depth,
        childPlyLimit: 1, timeMs: fixture.mate_budget.turn_ms },
    };
  }

  async function turn(search: XiangqiSearch, board: Position, mode: Mode, variant: Variant) {
    const info = await search.run(options(mode, variant));
    if (preferGpu && !runtime.hasGpu) throw new Error('WebGPU unavailable or fell back during timed search');
    if (info.best === null) throw new Error('No choice for ' + toFen(board));
    if (mode === 'nodes' && (info.stats.simulations > fixture.nodes ||
        (info.stats.simulations < fixture.nodes && (variant === 'tree_reuse' || !info.solved)))) {
      throw new Error('Unexpected simulation count ' + info.stats.simulations + ' (' + variant + ')');
    }
    if (variant === 'tree_reuse' && (info.solved || info.stats.tacticProofs || info.stats.tacticMs)) {
      throw new Error('Solver work in the baseline');
    }
    const next = play(board, info.best);
    if (!next) throw new Error('Illegal search move ' + name(info.best) + ' at ' + toFen(board));
    const record: SearchRecord = {
      ...info.stats, variant, side: board.turn, move: name(info.best), ms: info.elapsedMs,
      inheritedVisits: info.visits - info.stats.simulations, repeats: board.repeats, nextRepeats: next.repeats,
      proven: info.proven, proofSource: info.proofSource,
    };
    return { next, record };
  }

  const modes: Mode[] = ['nodes', 'time'];
  for (const mode of modes) {
    for (const [index, puzzle] of (quick ? fixture.positions.slice(0, 4) : fixture.positions).entries()) {
      const order: Variant[] = index % 2 ? ['tree_reuse', 'solver'] : ['solver', 'tree_reuse'];
      for (const variant of order) {
        const board = fromFen(puzzle.fen);
        const { record } = await turn(new XiangqiSearch(board, evaluate), board, mode, variant);
        const hit = puzzle.checking_win_moves.includes(record.move);
        if (record.proofSource === 'checking_win' && !hit) {
          throw new Error('Unverified checking win in puzzle ' + puzzle.id + ': ' + record.move);
        }
        send({ type: 'puzzle', mode, id: puzzle.id, hit, turn: record });
      }
    }
  }

  for (const mode of modes) {
    for (const opening of quick ? fixture.opening_book.slice(0, 1) : fixture.opening_book) {
      const first = position(START_FEN, parseIccs(opening.plies.join(' ')));
      if (toFen(first) !== opening.fen) throw new Error('Opening differs from archived history: ' + opening.game_id);
      for (const solverColor of ['red', 'black'] as const) {
        let board = first;
        const searches = { red: new XiangqiSearch(first, evaluate), black: new XiangqiSearch(first, evaluate) };
        const turns = [];
        while (!board.outcome && turns.length < (quick ? 6 : fixture.max_plies)) {
          const variant = board.turn === solverColor ? 'solver' : 'tree_reuse';
          const { next, record } = await turn(searches[board.turn], board, mode, variant);
          turns.push(record);
          board = next;
          searches.red.reroot(board);
          searches.black.reroot(board);
        }
        send({ type: 'game', mode, opening: opening.game_id, solverColor, outcome: board.outcome, turns });
      }
    }
  }
  send({ type: 'done' });
}

scope.onmessage = (event: MessageEvent<Request>) => {
  void arena(event.data).catch(error => send({ type: 'error', message: error instanceof Error ? error.stack ?? error.message : String(error) }));
};
