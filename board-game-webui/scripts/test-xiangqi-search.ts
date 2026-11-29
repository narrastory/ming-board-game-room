import assert from 'node:assert/strict';
import test from 'node:test';
import { ACTION_COUNT, actionIndex, parseIccs } from '../src/xiangqi/actions';
import { START_FEN, inCheck, legalMoves, playLegal, position, toFen } from '../src/xiangqi/board';
import type { OrtRuntime } from '../src/engine/runtime';
import { warmXiangqiEvaluator } from '../src/xiangqi/inference';
import { choosePlayMove, playSearchOptions, XiangqiSearch, type Evaluate } from '../src/xiangqi/search';
import { probeCheckingWin } from '../src/xiangqi/tactics';

const move = (iccs: string) => parseIccs(iccs)[0];
const generous = { timeMs: Infinity, batch: 4 };
const flat: Evaluate = async boards => boards.map(() => ({ policy: new Float32Array(ACTION_COUNT), value: 0.2, draw: 0.4 }));
const rejectModel: Evaluate = async () => { throw new Error('Unexpected network evaluation'); };
const mates = [
  ['4k4/4a3R/9/9/9/9/9/9/4K4/9 w - - 0 1', 'i8i9'],
  ['9/4k4/9/9/9/9/9/9/4A3r/4K4 b - - 0 1', 'i1i0'],
  ['1nb2a3/3ka4/4b4/9/9/3C5/9/4C4/3pArn1c/4K4 w - - 2 4', 'e2d2'],
] as const;

test('worker readiness warms the available GPU path before advertising it', async () => {
  for (const initiallyGpu of [false, true]) {
    const batches: number[] = [];
    const runtime = {
      hasGpu: initiallyGpu,
      async run(input: Float32Array, [count, width]: number[]) {
        assert.equal(width, 1353);
        assert.equal(input.length, count * width);
        batches.push(count);
        // Simulate a WebGPU forward failure followed by the runtime's WASM retry.
        if (count >= 4) this.hasGpu = false;
        return { policy: { data: new Float32Array(ACTION_COUNT * count) }, wdl: { data: new Float32Array(3 * count) } };
      },
    };
    await warmXiangqiEvaluator(runtime as Pick<OrtRuntime, 'run' | 'hasGpu'>);
    assert.deepEqual(batches, initiallyGpu ? [1, 4] : [1]);
    assert.equal(runtime.hasGpu, false);
  }
});

test('stopping an obsolete worker request does not undo cancellation of the current request', async () => {
  const messages: { type: string; id: number }[] = [];
  const scope = {
    onmessage: undefined as ((event: { data: object }) => void) | undefined,
    postMessage: (message: { type: string; id: number }) => messages.push(message),
  };
  const globals = globalThis as typeof globalThis & { self?: unknown };
  const existing = Object.getOwnPropertyDescriptor(globals, 'self');
  Object.defineProperty(globals, 'self', { value: scope, configurable: true });
  try {
    await import('../src/xiangqi/worker');
    const search = { type: 'search', game: { fen: START_FEN, moves: [] }, opts: { sims: 128, timeMs: 80 } };
    scope.onmessage!({ data: { ...search, id: 1 } });
    scope.onmessage!({ data: { ...search, id: 2 } });
    scope.onmessage!({ data: { type: 'stop', id: 2 } });
    scope.onmessage!({ data: { type: 'stop', id: 1 } });
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(messages, [{ type: 'cancelled', id: 1 }, { type: 'cancelled', id: 2 }]);
  } finally {
    if (existing) Object.defineProperty(globals, 'self', existing);
    else Reflect.deleteProperty(globals, 'self');
  }
});

test('one-ply checkmates and already terminal positions require no model evaluation', async () => {
  for (const [fen, iccs] of mates) {
    const board = position(fen, []);
    const search = new XiangqiSearch(board, rejectModel);
    const result = await search.run({ ...generous, sims: 16 });
    assert.equal(result.best, move(iccs));
    assert.equal(result.proven, 1);
    assert.equal(result.proofSource, 'checking_win');
    assert.equal(result.draw, 0);
    assert.equal(result.stats.tacticProofs, 1);
    assert.deepEqual(result.moves[0].line, [move(iccs)]);
    search.reroot(playLegal(board, result.best!));
    const end = await search.run({ ...generous, sims: 16 });
    assert.equal(end.best, null);
    assert.equal(end.proven, -1);
    assert.equal(end.proofSource, 'terminal');
    assert.equal(end.stats.networkEvaluations, 0);
  }
});

test('three-ply checking wins prove every defense and give a legal principal variation', async () => {
  for (const [fen, attack] of [
    ['1nb2a3/3k5/3ab4/9/9/6C2/9/4C4/3pArn1c/4K4 w - - 0 3', 'g4d4'],
    ['1nbk2C2/R3a4/b2a5/9/9/9/9/4C4/3pArn1c/4K4 w - - 2 3', 'a8d8'],
  ]) {
    const board = position(fen, []);
    assert.equal(probeCheckingWin(board, 1, 640, Infinity).line, undefined);
    const result = await new XiangqiSearch(board, rejectModel).run({ ...generous, sims: 16 });
    assert.equal(result.proven, 1);
    assert.equal(result.best, move(attack));
    assert.equal(result.moves[0].line.length, 3);
    const first = playLegal(board, result.best!);
    assert.ok(inCheck(first));
    for (const defense of legalMoves(first)) {
      const child = playLegal(first, defense);
      const win = probeCheckingWin(child, 1, 640, Infinity).line;
      assert.equal(win?.length, 1);
      assert.equal(playLegal(child, win![0]).outcome?.winner, board.turn);
    }
  }
});

test('escapable checks and unfinished probes leave the position unknown', () => {
  const board = position('1n1k1a3/R8/b2ab4/2R6/9/6C2/9/4C4/3pArn1c/4K4 w - - 0 1', []);
  assert.ok(inCheck(playLegal(board, move('e2d2'))));
  assert.equal(probeCheckingWin(board, 5, 640, Infinity).line, undefined);
  const mate = position(mates[0][0], []);
  const exhausted = probeCheckingWin(mate, 5, 1, Infinity);
  assert.equal(exhausted.line, undefined);
  assert.equal(exhausted.exhausted, true);
  assert.equal(probeCheckingWin(mate, 5, 640, Infinity, () => true).line, undefined);
});

test('a proved losing move is discarded despite an overwhelming network prior', async () => {
  const board = position('4k4/4a3R/9/p4R3/9/9/9/9/4K4/9 b - - 0 1', []);
  const losing = move('a6a5');
  const biased: Evaluate = async boards => boards.map(p => {
    const policy = new Float32Array(ACTION_COUNT);
    if (p === board) policy[actionIndex(losing, true)] = 10;
    return { policy, value: 0, draw: 0.2 };
  });
  const info = await new XiangqiSearch(board, biased).run({ ...generous, sims: 12, allCandidates: true });
  assert.equal(info.best, move('e9d9'));
  assert.equal(info.moves.find(candidate => candidate.square === losing)?.exact, true);
  assert.equal(info.moves.find(candidate => candidate.square === losing)?.value, -1);
});

test('batch reservations complete the visit budget and rerooting retains only matching history', async () => {
  const board = position(START_FEN, []);
  const search = new XiangqiSearch(board, flat);
  const options = { ...generous, sims: 65, solver: false };
  const result = await search.run(options);
  assert.equal(result.visits, 65);
  assert.equal(result.stats.simulations, 65);
  assert.equal(result.stats.networkEvaluations, 65);
  assert.ok(result.stats.inferenceBatches < 65);
  assert.ok(result.stats.maxEvaluatedDepth > 0);
  const leader = result.moves[0];
  assert.equal(result.best, leader.square);
  assert.equal(result.value, leader.value);
  assert.equal(result.draw, leader.draw);
  assert.ok(Math.abs(result.draw - 0.4) < 1e-8);
  const next = position(START_FEN, [leader.square]);
  search.reroot(next);
  assert.equal((await search.run({ ...options, sims: 0 })).visits, leader.visits);
  search.reroot(position(toFen(next), []));
  assert.equal((await search.run({ ...options, sims: 0 })).visits, 0);
});

test('a cancelled batch releases pending work and can be retried on the same tree', async () => {
  let cancelled = false;
  let shouldCancel = true;
  const search = new XiangqiSearch(position(START_FEN, []), async boards => {
    if (shouldCancel && boards.length > 1) cancelled = true;
    return flat(boards);
  });
  const options = { ...generous, sims: 10, solver: false };
  const partial = await search.run(options, () => cancelled);
  assert.equal(partial.visits, 1);
  shouldCancel = false;
  cancelled = false;
  const retry = await search.run(options, () => cancelled);
  assert.equal(retry.visits, 11);
  assert.equal(retry.stats.simulations, 10);
});

test('repetition probes prefer a similarly valued non-repeating move', async () => {
  const board = position(START_FEN, parseIccs('b0c2 b9c7 c2b0'));
  const repeating = move('c7b9');
  const alternative = move('h9g7');
  assert.equal(playLegal(board, repeating).repeats, 1);
  assert.equal(playLegal(board, alternative).repeats, 0);
  const evaluate: Evaluate = async boards => boards.map(p => {
    const policy = new Float32Array(ACTION_COUNT);
    if (p === board) {
      policy.fill(-10);
      policy[actionIndex(repeating, true)] = 1;
      policy[actionIndex(alternative, true)] = 0.8;
    }
    return { policy, value: p.turn === board.turn ? 0.2 : -0.2, draw: 0.1 };
  });
  const options = { ...generous, sims: 128, solver: false };
  const baseline = await new XiangqiSearch(board, evaluate).run(options);
  const avoided = await new XiangqiSearch(board, evaluate).run({ ...options, avoidRepetition: true });
  assert.equal(baseline.best, repeating);
  assert.equal(avoided.best, alternative);
  assert.equal(avoided.moves[0].square, alternative);
  assert.equal(avoided.stats.avoidedRepetition, true);
  assert.equal(avoided.stats.simulations, 128);
  assert.ok(avoided.stats.repetitionProbes > 0);
});

test('draw preference influences exploration and preserves draws from worse positions', async () => {
  const board = position();
  const [drawish, alternative] = legalMoves(board);
  const evaluate = (value: number): Evaluate => async boards => boards.map(p => {
    const policy = new Float32Array(ACTION_COUNT);
    if (p === board) {
      policy.fill(-10);
      policy[actionIndex(drawish, false)] = 1;
      policy[actionIndex(alternative, false)] = 0.9;
    }
    return { policy, value: p.turn === board.turn ? value : -value, draw: p.moves[0] === alternative ? 0.01 : 0.7 };
  });
  const options = { ...generous, sims: 65, solver: false };
  const baseline = await new XiangqiSearch(board, evaluate(0.1)).run(options);
  const avoidDraw = await new XiangqiSearch(board, evaluate(0.1)).run({ ...options, drawPreference: 0.5 });
  const preserveDraw = await new XiangqiSearch(board, evaluate(-0.2)).run({ ...options, drawPreference: 0.5 });
  assert.equal(baseline.best, drawish);
  assert.equal(avoidDraw.best, alternative);
  assert.ok(Math.abs(avoidDraw.draw - 0.01) < 1e-8);
  assert.ok(Math.abs(avoidDraw.value - baseline.value) < 1e-8);
  assert.equal(preserveDraw.best, drawish);
});

test('one-inference difficulty samples legal policy moves and can sample the full opening', async () => {
  const board = position(START_FEN, [move('h2e2')]);
  const moves = legalMoves(board);
  const best = moves.at(-1)!;
  const info = await new XiangqiSearch(board, async () => {
    const policy = new Float32Array(ACTION_COUNT).fill(-12);
    policy[actionIndex(best, true)] = 5;
    const actions = new Set(moves.map(candidate => actionIndex(candidate, true)));
    const illegal = policy.findIndex((_, index) => !actions.has(index));
    assert.ok(illegal >= 0);
    policy[illegal] = 99;
    return [{ policy, value: 0.3, draw: 0.2 }];
  }).run(playSearchOptions('easy', 3));
  assert.equal(info.stats.networkEvaluations, 1);
  assert.equal(info.best, best);
  assert.equal(info.policy?.[0].square, best);
  assert.equal(choosePlayMove(board, info, 'easy', () => 0.2), best);
  const draws = [0.01, 0];
  assert.equal(choosePlayMove(board, info, 'beginner', () => draws.shift()!), moves[0]);
});

test('opening variation is bounded by the chosen level and skipped after proofs', () => {
  const board = position(START_FEN, []);
  const [first, second] = legalMoves(board);
  const info = {
    best: first, value: 0.3, draw: 0, elapsedMs: 0, visits: 25, solved: false,
    moves: [
      { square: first, value: 0.3, draw: 0, visits: 15, line: [first] },
      { square: second, value: 0.26, draw: 0, visits: 10, line: [second] },
    ],
    stats: { simulations: 25, networkEvaluations: 25, inferenceBatches: 10, maxEvaluatedDepth: 2,
      tacticMs: 0, tacticProofs: 0, repetitionProbes: 0, avoidedRepetition: false },
  };
  assert.equal(choosePlayMove(board, info, 'medium', () => 0.1), second);
  assert.equal(choosePlayMove(board, info, 'master', () => 0.1), first);
  assert.equal(choosePlayMove(board, { ...info, solved: true }, 'medium', () => 0.1), first);
});
