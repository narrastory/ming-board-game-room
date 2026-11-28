import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { ACTIONS, actionIndex, packMove, parseIccs, squareName } from '../src/xiangqi/actions';

import { formatLine, formatMove } from '../src/xiangqi/notation';
import { encode, fromFen, inCheck, legalMoves, moveActions, play, position, resultValue, START_FEN, toFen } from '../src/xiangqi/board';

const reference = JSON.parse(readFileSync(new URL('./fixtures/xiangqi-rules.json', import.meta.url), 'utf8'));

test('all 2062 model actions agree with Px0 and are closed under file reflection', () => {
  assert.equal(ACTIONS.length, 2062);
  assert.deepEqual(ACTIONS, reference.actions);
  const mirror = (square: number) => square - square % 9 + 8 - square % 9;
  for (const [index, [from, to]] of ACTIONS.entries()) {
    assert.equal(actionIndex(packMove(from, to), false), index);
    assert.ok(actionIndex(packMove(mirror(from), mirror(to)), false) >= 0);
  }
});

test('ICCS round-trips every archived legal move and orients black action indices', () => {
  for (const game of reference.games) {
    for (const entry of game.plies) {
      const black = entry.fen.split(' ')[1] === 'b';
      const moves = parseIccs(entry.legal.join(' '));
      for (const [index, move] of moves.entries()) {
        assert.equal(squareName(Math.floor(move / 90)) + squareName(move % 90), entry.legal[index]);
        assert.equal(actionIndex(move, black), entry.actions[index], entry.fen);
      }
    }
  }
  assert.deepEqual(parseIccs('H2-E2, h9g7; b0:c2'), parseIccs('h2e2 h9g7 b0c2'));
  assert.deepEqual(parseIccs(''), []);
  assert.throws(() => parseIccs('h2e2 z9z7'), { message: '2' });
  assert.throws(() => parseIccs('h2e2!'), { message: '1' });
});

test('opening notation follows the mover’s file numbers and piece movement', () => {
  const cases = [
    ['h2e2', 3, 'red', '炮二平五', 'C2.5'],
    ['h9g7', 12, 'black', '马8进7', 'H8+7'],
    ['b0c2', 5, 'red', '马八进七', 'H8+7'],
    ['c3c4', 4, 'red', '兵七进一', 'P7+1'],
    ['a0a1', 1, 'red', '车九进一', 'R9+1'],
    ['g0e2', 6, 'red', '相三进五', 'E3+5'],
    ['f0e1', 2, 'red', '仕四进五', 'A4+5'],
    ['b7b8', 10, 'black', '炮2退1', 'C2-1'],
  ] as const;
  for (const [iccs, piece, turn, cn, wxf] of cases) {
    const [move] = parseIccs(iccs);
    const cells = new Uint8Array(90);
    cells[Math.floor(move / 90)] = piece;
    assert.equal(formatMove({ cells, turn }, move, 'zh'), cn);
    assert.equal(formatMove({ cells, turn }, move, 'en'), wxf);
  }
});

test('front, rear and middle prefixes disambiguate pieces in the same file', () => {
  const cells = new Uint8Array(90);
  const locate = (iccs: string) => parseIccs(iccs)[0];
  for (const [square, piece] of [[25, 3], [52, 3], [47, 4], [56, 4], [65, 4]]) cells[square] = piece;
  const position = { cells, turn: 'red' } as const;
  for (const [iccs, cn, wxf] of [
    ['h5e5', '前炮平五', 'C+.5'],
    ['h2e2', '后炮平五', 'C-.5'],
    ['c7c8', '前兵进一', 'P++1'],
    ['c6d6', '中兵平六', 'P=.6'],
    ['c5c6', '后兵进一', 'P-+1'],
  ]) {
    assert.equal(formatMove(position, locate(iccs), 'zh'), cn);
    assert.equal(formatMove(position, locate(iccs), 'en'), wxf);
  }
  cells[74] = 4;
  assert.equal(formatMove(position, locate('c7d7'), 'zh'), '二兵平六');
  cells[47] = cells[56] = 0;
  cells[67] = 4;
  cells[76] = 4;
  assert.equal(formatMove(position, locate('c8c9'), 'zh'), '前七进一');
});
const iccs = (move: number) => squareName(Math.floor(move / 90)) + squareName(move % 90);

test('independent rules match each Px0 ply, including outcomes and model actions', () => {
  const causes = { 'long-check': 'perpetual_check', 'long-chase-red': 'perpetual_chase', 'long-chase-black': 'perpetual_chase' };
  for (const game of reference.games) {
    let board = fromFen(game.fen);
    const moves = parseIccs(game.moves.join(' '));
    for (const [index, expected] of game.plies.entries()) {
      const details = game.id + ' / ' + index + ' / ' + expected.fen;
      assert.equal(toFen(board), expected.fen, details);
      assert.equal(toFen(fromFen(expected.fen)), expected.fen, details);
      assert.equal(board.repeats, expected.repeats, details);
      assert.equal(board.clock, expected.clock, details);
      const legal = legalMoves(board).slice().sort((a, b) => iccs(a).localeCompare(iccs(b)));
      assert.deepEqual(legal.map(iccs), expected.legal, details);
      assert.deepEqual(Array.from(moveActions(board, legal)), expected.actions, details);
      const cause = board.outcome?.cause;
      const actual = cause ? [resultValue(board), cause.startsWith('perpetual') ? 'repetition' : cause] : null;
      assert.deepEqual(actual, expected.terminal, details);
      if (cause && game.id in causes) assert.equal(cause, causes[game.id as keyof typeof causes], details);
      if (index < moves.length) {
        const next = play(board, moves[index]);
        assert.ok(next, details);
        board = next;
      }
    }
    assert.deepEqual(board.moves, moves);
  }
});

test('browser model input matches PyTorch on archived red and black positions', () => {
  const fixtures = JSON.parse(readFileSync(new URL('./fixtures/xiangqi-model.json', import.meta.url), 'utf8')).positions;
  const boards = fixtures.map((entry: { fen: string; moves: string[] }) => position(entry.fen, parseIccs(entry.moves.join(' '))));
  assert.deepEqual(Array.from(encode(boards)), fixtures.flatMap((fixture: { states: number[] }) => fixture.states));
});

test('FEN validation, legal import and fullmove notation', () => {
  const start = fromFen(START_FEN);
  assert.equal(legalMoves(start).length, 44);
  assert.equal(legalMoves(start).reduce((count, move) => count + legalMoves(play(start, move)!).length, 0), 1920);
  assert.equal(inCheck(start), false);
  assert.throws(() => fromFen('9/9/9/9/9/9/9/9/9/9 w - - 0 1'), /FEN/);
  assert.throws(() => position(START_FEN, parseIccs('h2e2 h9h6')), { message: '2' });
  const moves = parseIccs('h2e2 h9g7');
  assert.equal(formatLine(start, moves, 'zh'), '炮二平五 马8进7');
  assert.equal(formatLine(start, moves, 'en'), 'C2.5 H8+7');
});

test('100,000 random legal plies stay under the rule engine budget', () => {
  const start = fromFen(START_FEN);
  let board = start;
  let random = 12345;
  const began = performance.now();
  for (let step = 0; step < 100_000; step++) {
    const legal = legalMoves(board);
    if (!legal.length) board = start;
    const moves = legal.length ? legal : legalMoves(start);
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    board = play(board, moves[random % moves.length])!;
  }
  const elapsed = performance.now() - began;
  assert.ok(elapsed < 2000, '100,000 plies took ' + elapsed.toFixed(1) + ' ms');
});
