import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BLACK, WHITE, gameLegal, initialGame, isTerminal, play } from '../src/engine/board'
import { beginGame, move, navigate, undo, undoToSide, exportRecord, importRecord } from '../src/game/state'

test('legal moves record flips and an undo restores the original board', () => {
  const start = beginGame()
  const next = move(start, 19)
  assert.deepEqual(next.frames[1].flipped, [27])
  assert.equal(next.frames[1].side, BLACK)
  assert.equal(next.frames[1].game.toPlay, WHITE)
  assert.equal(move(next, 19), next)
  assert.deepEqual(undo(next), start)
})

test('replaying history preserves the line until a different move is played', () => {
  const result = importRecord('D3 c3')
  assert.ok('state' in result)
  const before = navigate(result.state, 0)
  assert.equal(move(before, 19).frames, result.state.frames)
  assert.equal(exportRecord(move(before, 26)), 'c4')
  assert.deepEqual(undoToSide(result.state, BLACK), beginGame())
})

test('exports and checks a full game including automatic passes', () => {
  let state = beginGame()
  let game = initialGame()
  let passes = 0
  while (!isTerminal(game)) {
    const sq = gameLegal(game)[0]
    const next = play(game, sq)
    if (next.passed) passes++
    state = move(state, sq)
    game = next.game
    assert.deepEqual(state.frames[state.cursor].game, game)
  }
  assert.ok(passes > 0)
  assert.deepEqual(importRecord(exportRecord(state)), { state })
  assert.deepEqual(importRecord('d3d3'), { error: 2 })
  assert.deepEqual(importRecord('d3x'), { error: 2 })
})
