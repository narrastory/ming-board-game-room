import { sideIndex, type Action } from './actions';
import { goalDistance, pawnMoves, playLegal, topology, type Position } from './board';

interface Proof { best: Action; value: 1 | -1 }

/** Prove a pawn race on a fixed wall layout. Depth and timeout return unknown. */
export function solveRace(board: Position, timeMs = 30): Proof | null {
  if (board.winner || board.stock[0] || board.stock[1] || timeMs <= 0) return null;
  const deadline = performance.now() + timeMs;
  const depthLimit = 2 * Math.max(goalDistance(board, 'north'), goalDistance(board, 'south')) + 6;
  const goal = topology(board).goals;
  const known = new Map<number, 1 | 0 | -1>();
  let expired = false;
  const ordered = (p: Position) => pawnMoves(p).sort((a, b) => {
    const d = goal[sideIndex(p.turn)];
    return d[a] - d[b];
  });
  const visit = (p: Position, depth: number): 1 | 0 | -1 => {
    if (p.winner) return p.winner === p.turn ? 1 : -1;
    if (performance.now() >= deadline) expired = true;
    if (expired || !depth) return 0;
    const key = ((depth * 2 + sideIndex(p.turn)) * 81 + p.pawns[0]) * 81 + p.pawns[1];
    const cached = known.get(key);
    if (cached !== undefined) return cached;
    let value: 1 | 0 | -1 = -1;
    for (const move of ordered(p)) {
      const reply = visit(playLegal(p, move), depth - 1);
      if (expired) return 0;
      if (reply === -1) { value = 1; break; }
      if (reply === 0) value = 0;
    }
    known.set(key, value);
    return value;
  };
  const moves = ordered(board);
  for (let depth = 1; depth <= depthLimit; depth++) {
    let allLose = true;
    for (const best of moves) {
      const reply = visit(playLegal(board, best), depth - 1);
      if (expired) return null;
      if (reply === -1) return { best, value: 1 };
      if (reply === 0) allLose = false;
    }
    if (allLose && moves.length) return { best: moves[0], value: -1 };
  }
  return null;
}
