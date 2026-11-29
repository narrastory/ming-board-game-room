import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ACTIONS, canonicalAction, other, parseAction, sideIndex } from '../src/quoridor/actions';
import { goalDistance, initial, legalActions, pawnMoves, playLegal, position, type Position } from '../src/quoridor/board';
import { QuoridorSearch, choosePlayMove, playSearchOptions, type Evaluate } from '../src/quoridor/search';
import { solveRace } from '../src/quoridor/solver';

const fake: Evaluate = async boards => boards.map(board => {
  const side = sideIndex(board.turn);
  const own = canonicalAction(board.pawns[side], board.turn);
  const opp = canonicalAction(board.pawns[1 - side], board.turn);
  return {
    logits: Float32Array.from({ length: ACTIONS }, (_, i) => ((i * 37 + own * 11 + opp * 5) % 23) / 6),
    value: Math.fround(Math.tanh((goalDistance(board, other(board.turn)) - goalDistance(board, board.turn)) / 5)),
  };
});

interface NativeRow {
  simulations: number;
  action: number;
  visits: [number, number][];
  value: number;
  solved: boolean;
}
const { positions } = JSON.parse(readFileSync(new URL('./fixtures/quoridor-search.json', import.meta.url), 'utf8')) as {
  positions: { moves: number[]; results: NativeRow[] }[];
};

test('single-leaf Gumbel search agrees with every native root', async () => {
  for (const fixture of positions) {
    const board = position(fixture.moves);
    for (const expected of fixture.results) {
      const trace = fixture.moves.join(',') + ' budget ' + expected.simulations;
      const engine = new QuoridorSearch(board, fake);
      const result = await engine.run({ sims: expected.simulations, batch: 1, timeMs: Infinity });
      assert.equal(result.best, expected.action, trace);
      assert.equal(result.solved, expected.solved, trace);
      assert.deepEqual(result.moves.filter(m => m.visits).map(m => [m.action, m.visits]).sort((a, b) => a[0] - b[0]), expected.visits, trace);
      assert.ok(Math.abs(engine.rootAverageValue() - expected.value) <= 1e-6, trace);
      assert.equal(result.value, result.moves[0]?.value ?? result.value, trace);
    }
  }
});

test('batched searches consume their budget without visiting a pending leaf twice', async () => {
  let topThree = 0, eligible = 0;
  for (const fixture of positions) {
    const board = position(fixture.moves);
    for (const { simulations, solved, visits } of fixture.results) {
      const options = { sims: simulations, timeMs: Infinity };
      const batch = await new QuoridorSearch(board, fake).run({ ...options, batch: 8 });
      assert.equal(batch.visits, visits.reduce((sum, [, count]) => sum + count, 0));
      assert.equal(batch.solved, solved);
      assert.ok(batch.best !== null && legalActions(board).includes(batch.best));
      const serial = await new QuoridorSearch(board, fake).run({ ...options, batch: 1 });
      if (!solved) {
        eligible++;
        if (serial.moves.slice(0, 3).some(move => move.action === batch.best)) topThree++;
      }
    }
  }
  assert.equal(topThree, eligible, `top-three agreement: ${topThree}/${eligible}`);
});

test('a winning pawn step takes no network call', async () => {
  const board = { ...initial(), pawns: [67, 8] as const };
  const tree = new QuoridorSearch(board, async () => { throw new Error('model should not run'); });
  const info = await tree.run({ sims: 64, timeMs: 500 });
  assert.equal(info.best, 76);
  assert.equal(info.value, 1);
  assert.equal(info.solved, true);
  assert.equal(info.stats.networkEvaluations, 0);
});

test('a finished game returns a solved loss for the side to move and no actions', async () => {
  const board = playLegal({ ...initial(), pawns: [67, 8] as const }, 76);
  const tree = new QuoridorSearch(board, async () => { throw new Error('A finished game must not invoke ONNX'); });
  const info = await tree.run({ sims: 64, timeMs: 500, includePolicy: true });
  assert.equal(info.solved, true);
  assert.equal(info.value, -1);
  assert.equal(info.best, null);
  assert.deepEqual(info.moves, []);
  assert.deepEqual(info.policy, []);
});

test('the no-wall solver proves three jump races and leaves a timed-out race unproven', async () => {
  function brute(board: Position, depth: number): number {
    if (board.winner) return -1;
    if (!depth) return 0;
    return Math.max(...pawnMoves(board).map(move => -brute(playLegal(board, move), depth - 1)));
  }
  for (const pawns of [[58, 67], [22, 13], [49, 58]] as const) {
    const board = { ...initial(), pawns, stock: [0, 0] as const };
    const expected = brute(board, 5);
    assert.notEqual(expected, 0);
    const proof = solveRace(board, 30);
    assert.ok(proof);
    assert.equal(proof.value, expected);
    assert.equal(-brute(playLegal(board, proof.best), 4), expected);
  }
  const stillRacing = { ...initial(), pawns: [49, 58] as const, stock: [0, 0] as const };
  assert.equal(solveRace(stillRacing, 0), null);
  const root = new QuoridorSearch(stillRacing, async () => { throw new Error('Solved races must not invoke ONNX'); });
  assert.equal((await root.run({ sims: 64, timeMs: 500, solver: true })).solved, true);
});

test('reroot keeps visits, and time-limited or cancelled searches leave legal reusable trees', async () => {
  const board = initial();
  const tree = new QuoridorSearch(board, fake);
  assert.ok((await tree.run({ sims: 64, timeMs: Infinity })).visits > 0);
  const root = await tree.run({ sims: 0, timeMs: Infinity });
  assert.notEqual(root.best, null);
  const later = playLegal(board, root.best!);
  tree.reroot(later);
  const inherited = await tree.run({ sims: 0, timeMs: Infinity });
  assert.ok(inherited.visits > 0);
  const start = performance.now();
  const expired = await tree.run({ sims: 4096, batch: 8, timeMs: 0 });
  assert.equal(expired.visits, inherited.visits);
  assert.ok(performance.now() - start < 250);
  assert.ok(expired.best !== null && legalActions(later).includes(expired.best));
  const previous = await tree.run({ sims: 4096, timeMs: Infinity, batch: 8 }, () => true);
  assert.equal(previous.stats.simulations, 0);
  assert.equal((await tree.run({ sims: 3, timeMs: Infinity, batch: 8 })).stats.simulations, 3);
});

test('one-evaluation levels and opening variation use their specified policy and windows', async () => {
  const board = initial();
  const first = new QuoridorSearch(board, fake);
  const policy = await first.run(playSearchOptions('beginner', 1));
  assert.equal(policy.stats.networkEvaluations, 1);
  const values = [0.15, 0];
  assert.equal(choosePlayMove(board, policy, 'beginner', () => values.shift()!), parseAction('e8'));
  assert.ok(policy.policy?.slice(0, 4).some(item => item.action === choosePlayMove(board, policy, 'easy', () => 0.25)));
  const info = { ...policy, best: 13, moves: [
    { action: 13, visits: 8, value: 0.2, line: [13] },
    { action: 3, visits: 4, value: 0.16, line: [3] },
  ] };
  assert.equal(choosePlayMove(board, info, 'medium', () => 0.01), 3);
  assert.equal(choosePlayMove({ ...board, moves: [0, 0, 0, 0, 0, 0] }, info, 'medium', () => 0), 13);
});
