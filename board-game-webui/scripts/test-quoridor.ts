import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ACTIONS, actionName, canonicalAction, formatRecord, parseAction, parseRecord, type Player } from '../src/quoridor/actions';
import { encode, goalDistance, initial, legalActions, pawnMoves, play, playLegal, position, wallStatus, type Position } from '../src/quoridor/board';
import { hitTest, screenOf, squareAt, wallAt, wallRect } from '../src/quoridor/geometry';
import { ruleDiagrams } from '../src/quoridor/examples';

interface Ply {
  pawns: [number, number];
  stock: [number, number];
  h: string;
  v: string;
  turn: Player;
  winner: Player | null;
  pawnMoves: number[];
  legal: string;
  canonical: string;
  goalDistance: [number, number];
}

const read = (name: string) => JSON.parse(readFileSync(new URL('./fixtures/quoridor-' + name + '.json', import.meta.url), 'utf8'));
const rules = read('rules') as {
  actionEncoding: string;
  games: { moves: number[]; plies: Ply[] }[];
  manual: Ply[];
  presets: string[][];
  wallChecks: { moves: number[]; action: number; status: string }[];
};

function assertPly(board: Position, expected: Ply) {
  const bitboard = (arr: Uint8Array) => Array.from(arr).reduce((bits, occupied, i) => bits | BigInt(occupied) << BigInt(i), 0n).toString();
  assert.deepEqual(board.pawns, expected.pawns);
  assert.deepEqual(board.stock, expected.stock);
  assert.equal(bitboard(board.h), expected.h);
  assert.equal(bitboard(board.v), expected.v);
  assert.equal(board.turn, expected.turn);
  assert.equal(board.winner, expected.winner);
  assert.deepEqual(pawnMoves(board), expected.pawnMoves);
  const legal = legalActions(board);
  assert.deepEqual(legal, [...Buffer.from(expected.legal, 'base64')]);
  assert.deepEqual(legal.map(action => canonicalAction(action, board.turn)), [...Buffer.from(expected.canonical, 'base64')]);
  assert.deepEqual([goalDistance(board, 'north'), goalDistance(board, 'south')], expected.goalDistance);
}

test('all Quoridor actions round-trip and both canonical maps are involutions', () => {
  for (let action = 0; action < ACTIONS; action++) {
    assert.equal(parseAction(actionName(action)), action);
    assert.equal(canonicalAction(canonicalAction(action, 'north'), 'north'), action);
    assert.equal(canonicalAction(action, 'south'), action);
  }
  assert.deepEqual(parseRecord('1. E8 e2\n2. e6H,d2'), [13, 67, 101, 66]);
  assert.equal(formatRecord(parseRecord('E8,E2,E6H')), 'e8 e2 e6h');
  assert.throws(() => parseRecord('1. e8 q9'), /token:q9/);
  assert.throws(() => position(parseRecord('e8 e9')), /^Error: 2$/);
  for (const record of rules.presets) assert.deepEqual(position(parseRecord(record.join(' '))).moves, record.map(parseAction));
});

test('Quoridor rule snapshots match the native engine including jump order', () => {
  assert.equal(rules.actionEncoding, 'base64-u8');
  for (const game of rules.games) {
    let board = initial();
    for (let i = 0; i < game.plies.length; i++) {
      assertPly(board, game.plies[i]);
      if (i < game.moves.length) {
        const next = play(board, game.moves[i]);
        assert.ok(next, `expected legal move ${i + 1}`);
        board = next;
      }
    }
  }
  for (const expected of rules.manual) {
    const bits = (text: string) => Uint8Array.from({ length: 64 }, (_, i) => Number(BigInt(text) >> BigInt(i) & 1n));
    const h = bits(expected.h), v = bits(expected.v);
    const wallKey = [
      ...Array.from(h, (x, i) => x ? 81 + i : 0), ...Array.from(v, (x, i) => x ? 145 + i : 0),
    ].filter(Boolean).join(',');
    const board = { ...initial(), ...expected, h, v, wallKey };
    assertPly(board, expected);
  }
});

test('wall status distinguishes overlap, crossing, insufficient walls and blocked players', () => {
  const board = position([parseAction('e6h')]);
  assert.equal(wallStatus(board, parseAction('d6h')), 'overlap');
  assert.equal(wallStatus(board, parseAction('e6v')), 'overlap');
  assert.equal(wallStatus({ ...board, stock: [9, 0] }, parseAction('a1h')), 'no-walls');
  for (const { moves, action, status } of rules.wallChecks) {
    assert.equal(wallStatus(position(moves), action), status);
  }
});

test('Quoridor input matches every float and distance bucket in native observations', () => {
  const { positions } = read('model') as { positions: { moves: number[]; states: number[]; distances: string }[] };
  const actual = encode(positions.map(item => position(item.moves)));
  const expected = Float32Array.from(positions.flatMap(item => [...item.states, ...[...item.distances].map(c => parseInt(c, 26))]));
  assert.deepEqual(actual, expected);
});

test('board projection and all wall anchors invert in both orientations', () => {
  for (const bottom of ['north', 'south'] as const) {
    for (let a = 0; a < 81; a++) {
      const [y, x] = screenOf(a, bottom);
      assert.equal(squareAt(y, x, bottom), a);
    }
    for (let a = 81; a < ACTIONS; a++) {
      const { x, y, width, height } = wallRect(a, bottom);
      assert.equal(hitTest(x + width / 2, y + height / 2, a < 145, false, bottom), a);
    }
  }
  assert.equal(hitTest(4.5, 4.5, true, false, 'south'), wallAt(0, 0, true, 'south'));
  assert.equal(hitTest(4.5, 4.5, false, true, 'south'), wallAt(0, 0, false, 'south'));
  assert.equal(hitTest(2, 2, true, false, 'south'), 0);
});

test('the rules diagrams show all legal squares and a wall that would close White’s last exit', () => {
  assert.deepEqual(ruleDiagrams.map(diagram => diagram.targets), [
    [31, 49, 39], [31, 41, 58, 39], [31, 41, 48, 50, 39], [],
  ]);
  const blocked = ruleDiagrams[3];
  assert.equal(wallStatus(blocked.board, blocked.wall!.action), 'blocks-south');
});

test('20,000 legal plies and 1,000 new distance layouts meet the browser budgets', () => {
  let state = 5427;
  const nextRandom = (n: number) => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 8) % n;
  const layouts = new Map<string, Position>();
  let board = initial();
  const start = performance.now();
  for (let ply = 0; ply < 20_000; ply++) {
    if (board.winner || board.moves.length === 96) board = initial();
    const legal = legalActions(board);
    board = playLegal(board, legal[nextRandom(legal.length)]);
    if (layouts.size < 1000) layouts.set(board.wallKey, board);
  }
  const rulesMs = performance.now() - start;
  assert.equal(layouts.size, 1000);
  const beforeEncode = performance.now();
  for (const item of layouts.values()) encode([item]);
  const encodeMs = performance.now() - beforeEncode;
  console.log(`Quoridor 20,000 plies: ${rulesMs.toFixed(1)}ms; 1,000 distance layouts: ${encodeMs.toFixed(1)}ms`);
  assert.ok(rulesMs < 2000, `rules took ${rulesMs}ms`);
  assert.ok(encodeMs < 1500, `encoding took ${encodeMs}ms`);
});
