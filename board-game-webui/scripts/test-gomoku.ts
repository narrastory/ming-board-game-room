import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { CENTER, position, play, squareName, parseRecord, winningMoves } from '../src/gomoku/board';
import { analysisCandidates, candidateScore, formatExpectedScore, mergeAnalysisResult, pruneAnalysisResults } from '../src/gomoku/analysis';
import { GomokuSearch, choosePlayMove, playSearchOptions, type SearchInfo } from '../src/gomoku/search';

test('H8 and freestyle overlines, including imported records', () => {
  assert.equal(squareName(CENTER), 'H8');
  const moves = parseRecord('F8 A1 G8 C1 I8 E1 J8 G1 K8 I1 H8');
  const ended = position(moves);
  assert.equal(ended.winner, 1);
  assert.equal(ended.line.length, 6);
  assert.equal(play(ended, 0), null);
  assert.throws(() => parseRecord('H8 H8'));
});

test('search serves an immediate win without the model', async () => {
  const board = position(parseRecord('H8 A1 I8 C1 J8 E1 K8 G1'));
  assert.deepEqual(winningMoves(board, 1), [111, 116]);
  const search = new GomokuSearch(board, async () => { throw new Error('unnecessary inference'); });
  const info = await search.run({ sims: 8, timeMs: 100 });
  assert.ok(info.best === 111 || info.best === 116);
  assert.equal(info.value, 1);
});

test('search proves an open four from an opening three without network inference', async () => {
  const board = position(parseRecord('H8 A1 I8 C1 J8 E1'));
  const search = new GomokuSearch(board, async () => { throw new Error('unnecessary inference'); });
  const result = await search.run({ sims: 8, timeMs: 100 });
  assert.ok(parseRecord('G8 K8').includes(result.best!));
  assert.equal(result.solved, true);
  assert.equal(result.value, 1);
});

test('search proves a forcing sequence of closed four, mandatory defense, and open four', async () => {
  const board = position(parseRecord('H8 G8 I8 A1 J8 C1 K6 E1 K7 A3'));
  const search = new GomokuSearch(board, async () => { throw new Error('unnecessary inference'); });
  const result = await search.run({ sims: 8, timeMs: 100 });
  assert.equal(squareName(result.best!), 'K8');
  assert.equal(result.value, 1);
  assert.equal(result.solved, true);
});

test('forcing search does not ignore an opponent immediate win', async () => {
  const board = position(parseRecord('H8 A1 I8 B1 J8 C1 A3 D1'));
  const policy = new Float32Array(225).fill(1 / 225);
  const search = new GomokuSearch(board, async boards => boards.map(() => ({ policy, value: 0 })));
  const result = await search.run({ sims: 1, timeMs: 100 });
  assert.equal(squareName(result.best!), 'E1');
  assert.equal(result.solved, false);
});

test('search ranks only the real blocks when the board is already lost', async () => {
  const board = position(parseRecord('H8 I9 I7 J6 H10 H9 J9 I8 G10 I10 I11 G8 J11 F7 E6 H11 J12 G9 J10'));
  const [firstBlock, preferredBlock] = parseRecord('J8 J13');
  const policy = new Float32Array(225);
  policy[0] = 0.8;
  policy[firstBlock] = 0.05;
  policy[preferredBlock] = 0.15;
  let evaluations = 0;
  const search = new GomokuSearch(board, async () => {
    evaluations++;
    return [{ policy, value: 0 }];
  });

  for (let i = 0; i < 2; i++) {
    const info = await search.run({ sims: 8, timeMs: 100 });
    assert.equal(info.best, preferredBlock);
    assert.equal(info.solved, true);
    assert.equal(info.value, -1);
    assert.deepEqual(info.moves.map(move => [move.square, move.value, move.exact]),
      [[preferredBlock, -1, true], [firstBlock, -1, true]]);
  }
  assert.equal(evaluations, 1);
});

test('search can still block one of the threats if policy inference fails', async () => {
  const board = position(parseRecord('H8 H9 I8 G10 J8 J10 K8'));
  const search = new GomokuSearch(board, async () => { throw new Error('inference unavailable'); });
  const info = await search.run({ sims: 8, timeMs: 100 });
  assert.ok(parseRecord('G8 L8').includes(info.best!));
  assert.equal(info.value, -1);
});

test('human opening keeps the first two white moves in contact with black', async () => {
  for (const [record, remote, close] of [['H8', 'E11', 'H9'], ['H8 E11 G7', 'G11', 'H9'], ['A1', 'O15', 'B2']]) {
    const board = position(parseRecord(record));
    const [away, nearby] = parseRecord(remote + ' ' + close);
    const policy = new Float32Array(225);
    policy[away] = 0.99;
    policy[nearby] = 0.01;
    const evaluate = async (boards: typeof board[]) => boards.map(() => ({ policy, value: -0.99 }));
    const options = { sims: 2, timeMs: 100 };

    const local = await new GomokuSearch(board, evaluate).run({ ...options, localOpening: true });
    assert.equal(local.best, nearby);
    assert.ok(local.moves.every(move => move.square !== away));
    const analysis = await new GomokuSearch(board, evaluate).run(options);
    assert.equal(analysis.best, away);
  }
});

test('human play occasionally chooses between well-searched opening moves', () => {
  const board = position([CENTER]);
  const [best, weak, lightlySearched, second, third] = parseRecord('H9 H7 I7 G8 I8');
  const info: SearchInfo = {
    best, visits: 50, elapsedMs: 4, value: 0.2, solved: false,
    moves: [
      [best, 14, 0.2], [weak, 13, -0.3], [lightlySearched, 2, 0.2],
      [second, 12, 0.18], [third, 9, 0.15], [CENTER, 8, 0.2],
    ].map(([square, visits, value]) => ({ square, visits, value, line: [square] })),
  };
  assert.equal(choosePlayMove(board, info, 'master', () => 0), second);
  assert.equal(choosePlayMove(board, info, 'master', () => 0.2), third);
  assert.equal(choosePlayMove(board, info, 'master', () => 0.8), best);
});

test('human play preserves a forced block, proven result, and later moves', () => {
  const forced = position(parseRecord('H8 G8 I8 A1 J8 C1 K8'));
  const [best, tempting] = parseRecord('L8 F8');
  assert.deepEqual(winningMoves(forced, 1), [best]);
  const info: SearchInfo = {
    best, visits: 5, elapsedMs: 4, value: -0.9, solved: false,
    moves: [best, tempting].map(square => ({ square, visits: 2, value: -0.9, line: [square] })),
  };
  assert.equal(choosePlayMove(forced, info, 'beginner', () => 0), best);
  assert.equal(choosePlayMove(position([CENTER]), { ...info, solved: true }, 'easy', () => 0), best);
  const later = position(parseRecord('H8 I9 I7 J6 H10 H9 J9 I8 G10 I10 I11 G8'));
  assert.equal(choosePlayMove(later, info, 'medium', () => 0), best);
});

test('beginner and easy sample legal policy with different temperatures beyond the opening', () => {
  const board = position(parseRecord('H8 I9 I7 J6 H10 H9 J9 I8 G10 I10 I11 G8'));
  const [best, alternative] = parseRecord('M8 M9');
  const info: SearchInfo = { best, visits: 8, elapsedMs: 10, value: 0, solved: false, moves: [],
    policy: [{ square: best, prior: 0.8 }, { square: alternative, prior: 0.2 }] };
  assert.equal(choosePlayMove(board, info, 'beginner', () => 0.88), alternative);
  assert.equal(choosePlayMove(board, info, 'easy', () => 0.88), best);
  assert.equal(choosePlayMove(board, info, 'easy', () => 0.98), alternative);
  const random = [0, 0.9].values();
  assert.equal(choosePlayMove(board, info, 'beginner', () => random.next().value!), alternative);
});

test('master search obeys the deadline with no fixed simulation cap', async () => {
  const options = playSearchOptions('master', 0.035);
  assert.equal(options.sims, Infinity);
  assert.equal(playSearchOptions('easy', 2).sims, 12);
  const board = position([CENTER]);
  const policy = new Float32Array(225).fill(1 / 224);
  const search = new GomokuSearch(board, async boards => {
    await new Promise(resolve => setTimeout(resolve, 2));
    return boards.map(() => ({ policy, value: 0 }));
  });
  const info = await search.run(options);
  assert.ok(info.visits > 0);
  assert.ok(info.elapsedMs >= options.timeMs);
});

test('analysis keeps the leading candidate and its visits when grouping symmetric moves', () => {
  const moves = parseRecord('E11 K5 H9 G8 J8 J10').map(square => ({ square, visits: 2, value: -0.99, line: [square] }));
  const board = position([CENTER]);
  const summary = analysisCandidates(board, moves);
  assert.deepEqual(summary.map(move => [squareName(move.square), move.visits, move.equivalents]),
    [['E11', 2, 4], ['H9', 2, 4], ['J8', 2, 4], ['J10', 2, 4]]);
  assert.equal(candidateScore(summary[0]), '<1%');
  assert.equal(candidateScore(summary[2]), '<1%');
  assert.equal(analysisCandidates(board, moves, true).length, 6);
  const asymmetric = position(parseRecord('H8 E11 G7'));
  const [k5, k11] = parseRecord('K5 K11').map(square => ({ square, visits: 2, value: 0, line: [square] }));
  assert.equal(analysisCandidates(asymmetric, [k5, k11]).length, 2);
});

test('position evaluation follows the recommended move when search visits weaker moves too', async () => {
  const board = position([CENTER]);
  const [best, weaker] = parseRecord('H9 I9');
  const policy = new Float32Array(225);
  policy[best] = .55;
  policy[weaker] = .45;
  const search = new GomokuSearch(board, async boards => boards.map(leaf => {
    const expected = leaf.moves[1] === best ? .2 : -.2;
    return { policy, value: leaf.turn === board.turn ? expected : -expected };
  }));
  const info = await search.run({ sims: 64, timeMs: 1000, batch: 1, allCandidates: true });
  assert.equal(info.best, best);
  assert.equal(info.solved, false);
  assert.ok(info.moves.some(move => move.square === weaker && move.visits > 0 && move.value < 0));
  assert.equal(info.value, info.moves[0].value);
  assert.equal(candidateScore(analysisCandidates(board, info.moves)[0]), candidateScore(info.moves[0]));
});

test('analysis shows eight distinct evaluated candidates by default', () => {
  const board = position([CENTER]);
  const moves = parseRecord('D1 H9 G6 K8 E11 F4 H4 G3 A1 B1 C1').map((square, index) =>
    ({ square, visits: index ? 1 : 0, value: -0.85, line: [square] }));
  const compact = analysisCandidates(board, moves);
  assert.equal(compact.length, 8);
  assert.equal(squareName(compact[0].square), 'H9');
  assert.equal(analysisCandidates(board, moves, true).length, 10);
});

test('estimates reserve exact endpoints for proven results', () => {
  assert.equal(formatExpectedScore(0.004, false), '<1%');
  assert.equal(formatExpectedScore(0.997, false), '>99%');
  assert.equal(formatExpectedScore(0, true), '0%');
  assert.equal(formatExpectedScore(1, true), '100%');
});

test('expanded analysis receives more than the compact search list', async () => {
  const board = position([CENTER]);
  const policy = new Float32Array(225).fill(1 / 224);
  const search = new GomokuSearch(board, async boards => boards.map(() => ({ policy, value: 0 })));
  const info = await search.run({ sims: 32, timeMs: 500, allCandidates: true });
  assert.ok(info.moves.length > 8);
  assert.ok(info.moves.every(move => move.visits > 0 || move.exact));
});

test('analysis retains a deeper search when the visit limit is lowered', async () => {
  const board = position([CENTER]);
  const policy = new Float32Array(225).fill(1 / 224);
  let evaluations = 0;
  const search = new GomokuSearch(board, async boards => {
    evaluations += boards.length;
    return boards.map(() => ({ policy, value: 0 }));
  });
  const options = { sims: 128, timeMs: 1000, batch: 8 };

  assert.equal((await search.run({ ...options, rootVisitLimit: 13 })).visits, 13);
  assert.equal(evaluations, 14);
  assert.equal((await search.run({ ...options, rootVisitLimit: 27 })).visits, 27);
  assert.equal(evaluations, 28);
  assert.equal((await search.run({ ...options, rootVisitLimit: 27 })).visits, 27);
  assert.equal(evaluations, 28);
  assert.equal((await search.run({ ...options, rootVisitLimit: 9 })).visits, 27);
  assert.equal(evaluations, 28);
});

test('search batches report throttled progress and still reach the final visit target', async () => {
  const board = position([CENTER]);
  const policy = new Float32Array(225).fill(1 / 224);
  const events: number[] = [];
  const search = new GomokuSearch(board, async boards => boards.map(() => ({ policy, value: 0 })));
  const info = await search.run({ sims: 42, timeMs: 1000, batch: 1 }, () => false,
    update => events.push(update.elapsedMs));
  assert.equal(info.visits, 41);
  assert.ok(events.length >= 1);
  assert.ok(events.slice(1).every((time, i) => time - events[i] >= 149));
});

test('analysis retains deeper or proven results and removes replaced variations', () => {
  const deep: SearchInfo = { best: 112, visits: 512, solved: false, value: 0.2, elapsedMs: 20, moves: [] };
  const cached = { '112': deep, '112,128': deep, '112,128,96': deep };
  assert.equal(mergeAnalysisResult(cached, '112,128', { ...deep, visits: 8 }), cached);
  const proof = { ...deep, visits: 9, solved: true, value: -1 };
  const updated = mergeAnalysisResult(cached, '112,128', proof);
  assert.equal(updated['112,128'], proof);
  assert.equal(mergeAnalysisResult(updated, '112,128', deep), updated);
  assert.deepEqual(pruneAnalysisResults(updated, [112, 113]), { '112': deep });
});
