import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { BLACK, WHITE, gameLegal, initialGame, isTerminal, play } from '../src/engine/board'
import { beginGame, move, navigate, undo, undoToSide, exportRecord, importRecord } from '../src/game/state'
import { findTurningPoint, smoothTrend } from '../src/game/trend'
import { isLegal as isGomokuLegal, parseRecord as parseGomoku, position as gomokuPosition } from '../src/gomoku/board'
import { HUB_SAMPLES } from '../src/pages/hub-samples'
import { importRecord as importQuoridor } from '../src/quoridor/analysis'
import { legalActions } from '../src/quoridor/board'
import { importRecord as importXiangqi } from '../src/xiangqi/analysis'
import { legalMoves as xiangqiLegal } from '../src/xiangqi/board'

test('hub recommendations match the sample records, turns, and legal moves', () => {
  const generated = JSON.parse(readFileSync(new URL('../src/generated/hub-marks.json', import.meta.url), 'utf8'))
  const reversiRecord = importRecord(HUB_SAMPLES.reversi)
  assert.ok('state' in reversiRecord)
  const reversi = reversiRecord.state.frames[reversiRecord.state.cursor].game
  const gomoku = gomokuPosition(parseGomoku(HUB_SAMPLES.gomoku))
  const xiangqi = importXiangqi(HUB_SAMPLES.xiangqi).at(-1)!
  const quoridor = importQuoridor(HUB_SAMPLES.quoridor).at(-1)!
  const reversiMoves = gameLegal(reversi)
  const xiangqiMoves = xiangqiLegal(xiangqi)
  const quoridorMoves = legalActions(quoridor)

  const samples = {
    reversi: { turn: reversi.toPlay === BLACK ? 'black' : 'white', isLegal: (move: number) => reversiMoves.includes(move) },
    gomoku: { turn: gomoku.turn === 1 ? 'black' : 'white', isLegal: (move: number) => isGomokuLegal(gomoku, move) },
    xiangqi: { turn: xiangqi.turn, isLegal: (move: number) => xiangqiMoves.includes(move) },
    quoridor: { turn: quoridor.turn === 'north' ? 'black' : 'white', isLegal: (move: number) => quoridorMoves.includes(move) },
  }
  for (const game of Object.keys(samples) as (keyof typeof samples)[]) {
    const { turn, isLegal } = samples[game]
    const { record, toMove, best, marks } = generated[game]
    assert.equal(record, HUB_SAMPLES[game], `${game}: regenerate the changed sample`)
    assert.equal(toMove, turn, `${game}: wrong side to move`)
    assert.ok(marks.length > 0, `${game}: no recommendations`)
    assert.equal(best, marks[0].move, `${game}: best move must be first`)
    for (const [rank, { move, rank: storedRank }] of marks.entries()) {
      assert.equal(storedRank, rank, `${game}: incorrect rank for move ${move}`)
      assert.ok(isLegal(move), `${game}: illegal move ${move}`)
    }
  }
})

test('review finds the largest raw change across adjacent analysed moves', () => {
  const points = [48, 61, 40, null, 100, 82, 82].map((winRate, ply) => ({ ply, winRate }))
  assert.equal(findTurningPoint(points), 2)
  assert.equal(findTurningPoint(points.slice(0, 2)), undefined)
  assert.equal(findTurningPoint([{ ply: 1, winRate: 10 }, { ply: 3, winRate: 90 }]), undefined)
  assert.equal(findTurningPoint([{ ply: 1, winRate: 10 }, { ply: 2, winRate: 25 }]), 2)
})

test('the trend settles alternating estimates while retaining their raw values', () => {
  const points = [90, 10, 90, 10, 90].map((winRate, ply) => ({ ply, winRate }))
  const display = smoothTrend(points)
  assert.deepEqual(display.map(point => point.trend), [90, 50, 50, 50, 90])
  assert.deepEqual(display.map(point => point.winRate), points.map(point => point.winRate))
})

test('the trend keeps proven results and gaps outside the smoothing window', () => {
  const points = [
    { ply: 1, winRate: 80 }, { ply: 2, winRate: 100, exact: true }, { ply: 3, winRate: 30 },
    { ply: 4, winRate: null }, { ply: 5, winRate: 45 }, { ply: 6, winRate: 70 }, { ply: 8, winRate: 20 },
  ]
  assert.deepEqual(smoothTrend(points).map(point => point.trend), [80, 100, 30, null, 45, 70, 20])
})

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
