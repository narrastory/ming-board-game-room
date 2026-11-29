// Exact endgame solver: negamax alpha-beta over relative bitboards. Scores are final disc
// differences (own - opponent, empties uncounted) from the side to move.
import { flipL, flipH, flips, legalMoves, movesH, movesL, popcount } from "./board";

export let nodes = 0;

function finalScore(pl: number, ph: number, ol: number, oh: number): number {
  return popcount(pl) + popcount(ph) - popcount(ol) - popcount(oh);
}

function lowBits(l: number, h: number, out: number[]): number {
  let n = 0;
  while (l) { const b = l & -l; out[n++] = 31 - Math.clz32(b); l ^= b; }
  while (h) { const b = h & -h; out[n++] = 63 - Math.clz32(b); h ^= b; }
  return n;
}

const moveBuf: number[][] = Array.from({ length: 64 }, () => new Array(32).fill(0));
const keyBuf: number[][] = Array.from({ length: 64 }, () => new Array(32).fill(0));
// Corner-first static order used near the leaves.
const SQUARE_RANK = new Int8Array(64);
{
  const w = [
    9, 2, 7, 6, 6, 7, 2, 9,
    2, 0, 3, 4, 4, 3, 0, 2,
    7, 3, 5, 5, 5, 5, 3, 7,
    6, 4, 5, 1, 1, 5, 4, 6,
  ];
  for (let s = 0; s < 64; s++) SQUARE_RANK[s] = w[(s >> 3 < 4 ? s >> 3 : 7 - (s >> 3)) * 8 + (s & 7)];
}

let deadline = Infinity;
let cancelled: (() => boolean) | undefined;
export class Timeout extends Error {}

function negamax(pl: number, ph: number, ol: number, oh: number, alpha: number, beta: number,
  empties: number, passed: boolean): number {
  if ((++nodes & 0xffff) === 0 && (performance.now() > deadline || cancelled?.())) throw new Timeout();
  legalMoves(pl, ph, ol, oh);
  const ml = movesL, mh = movesH;
  if (!(ml | mh)) {
    if (passed) return finalScore(pl, ph, ol, oh);
    return -negamax(ol, oh, pl, ph, -beta, -alpha, empties, true);
  }
  const moves = moveBuf[empties], keys = keyBuf[empties];
  const n = lowBits(ml, mh, moves);
  if (empties > 6) {
    // Fastest-first: fewest opponent replies, corners as tie-break.
    for (let i = 0; i < n; i++) {
      const sq = moves[i];
      flips(pl, ph, ol, oh, sq);
      let nl = pl | flipL, nh = ph | flipH;
      if (sq < 32) nl |= 1 << sq; else nh |= 1 << (sq - 32);
      legalMoves(ol & ~flipL, oh & ~flipH, nl, nh);
      keys[i] = (popcount(movesL) + popcount(movesH)) * 16 - SQUARE_RANK[sq];
    }
  } else {
    for (let i = 0; i < n; i++) keys[i] = -SQUARE_RANK[moves[i]];
  }
  for (let i = 1; i < n; i++) { // insertion sort by key
    const m = moves[i], k = keys[i];
    let j = i - 1;
    while (j >= 0 && keys[j] > k) { moves[j + 1] = moves[j]; keys[j + 1] = keys[j]; j--; }
    moves[j + 1] = m; keys[j + 1] = k;
  }
  let best = -65;
  for (let i = 0; i < n; i++) {
    const sq = moves[i];
    flips(pl, ph, ol, oh, sq);
    let nl = pl | flipL, nh = ph | flipH;
    if (sq < 32) nl |= 1 << sq; else nh |= 1 << (sq - 32);
    const v = -negamax(ol & ~flipL, oh & ~flipH, nl, nh, -beta, -alpha, empties - 1, false);
    if (v > best) {
      best = v;
      if (v > alpha) { alpha = v; if (alpha >= beta) break; }
    }
  }
  return best;
}

export function emptiesOf(pl: number, ph: number, ol: number, oh: number): number {
  return 64 - popcount(pl | ol) - popcount(ph | oh);
}

/** Exact score of the position (side to move). Throws Timeout past timeLimitMs. */
export function solve(pl: number, ph: number, ol: number, oh: number, alpha = -64, beta = 64,
  timeLimitMs = Infinity, shouldStop?: () => boolean): number {
  deadline = performance.now() + timeLimitMs;
  cancelled = shouldStop;
  return negamax(pl, ph, ol, oh, alpha, beta, emptiesOf(pl, ph, ol, oh), false);
}

/** Exact value of every legal move (from the mover's view). */
export function solveMoves(pl: number, ph: number, ol: number, oh: number,
  timeLimitMs = Infinity, shouldStop?: () => boolean): Map<number, number> {
  deadline = performance.now() + timeLimitMs;
  cancelled = shouldStop;
  legalMoves(pl, ph, ol, oh);
  const list: number[] = [];
  const n = lowBits(movesL, movesH, list);
  const out = new Map<number, number>();
  const e = emptiesOf(pl, ph, ol, oh);
  for (let i = 0; i < n; i++) {
    const sq = list[i];
    flips(pl, ph, ol, oh, sq);
    let nl = pl | flipL, nh = ph | flipH;
    if (sq < 32) nl |= 1 << sq; else nh |= 1 << (sq - 32);
    out.set(sq, -negamax(ol & ~flipL, oh & ~flipH, nl, nh, -64, 64, e - 1, false));
  }
  return out;
}

/** Best move and exact score, using a null-window sweep after the first move. */
export function solveBest(pl: number, ph: number, ol: number, oh: number,
  timeLimitMs = Infinity, shouldStop?: () => boolean): { move: number; score: number } {
  deadline = performance.now() + timeLimitMs;
  cancelled = shouldStop;
  legalMoves(pl, ph, ol, oh);
  const list: number[] = [];
  const n = lowBits(movesL, movesH, list);
  const e = emptiesOf(pl, ph, ol, oh);
  // Order by mobility once.
  const keyed = list.slice(0, n).map((sq) => {
    flips(pl, ph, ol, oh, sq);
    let nl = pl | flipL, nh = ph | flipH;
    if (sq < 32) nl |= 1 << sq; else nh |= 1 << (sq - 32);
    const cl = ol & ~flipL, ch = oh & ~flipH;
    legalMoves(cl, ch, nl, nh);
    return { sq, nl, nh, cl, ch, k: popcount(movesL) + popcount(movesH) };
  }).sort((a, b) => a.k - b.k);
  let best = keyed[0].sq;
  let alpha = -negamax(keyed[0].cl, keyed[0].ch, keyed[0].nl, keyed[0].nh, -64, 64, e - 1, false);
  for (let i = 1; i < keyed.length; i++) {
    const c = keyed[i];
    let v = -negamax(c.cl, c.ch, c.nl, c.nh, -alpha - 1, -alpha, e - 1, false);
    if (v > alpha) {
      v = -negamax(c.cl, c.ch, c.nl, c.nh, -64, -alpha, e - 1, false);
      alpha = v; best = c.sq;
    }
  }
  return { move: best, score: alpha };
}
