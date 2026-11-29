import assert from 'node:assert/strict';
import { test } from 'node:test';
import { levels, levelOptions, chooseMove } from '../src/engine/levels';

test('five AI levels share the selected deadline and use their configured solver and batch', () => {
  assert.deepEqual(levels.map(level => levelOptions(level, 1, true).sims), [1, 1, 64, 800, Infinity]);
  assert.deepEqual(levels.map(level => levelOptions(level, 1, true).exactRoot), [0, 8, 12, 16, 18]);
  assert.ok(levels.every(level => levelOptions(level, 1, true).exactRootMs <= 1000));
  assert.equal(levelOptions('master', 5, true).batch, 64);
  assert.equal(levelOptions('master', 5, false).batch, 8);
});

test('beginner samples network probabilities and sometimes chooses uniformly', () => {
  const moves = [{ sq: 19, prior: 0.9, q: NaN, visits: 0, score: NaN }, { sq: 26, prior: 0.1, q: NaN, visits: 0, score: NaN }];
  const info = { best: 19, exact: false, moves, value: 0, score: 0, sims: 1, rootVisits: 1, elapsedMs: 5, pv: [19] };
  const weighted = [0.35, 0.66];
  assert.equal(chooseMove('beginner', info, [19, 26], () => weighted.shift()!), 19);
  const uniform = [0.1, 0.66];
  assert.equal(chooseMove('beginner', info, [19, 26], () => uniform.shift()!), 26);
  assert.equal(chooseMove('easy', info, [19, 26]), 19);
  assert.equal(chooseMove('master', undefined, [19, 26]), 19);
});
