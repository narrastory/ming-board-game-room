import { BLACK, counts, gameLegal, play, squareName, type Game } from '../engine/board';
import type { SearchParams } from '../engine/client';
import type { MoveStat, SearchInfo } from '../engine/mcts';
import type { Frame } from './state';

export const ANALYSIS_VISITS = 30_000;
export const analysisOptions = (limit: number, gpu: boolean, treeKey: number): SearchParams => ({
  sims: limit, rootVisitLimit: limit, treeKey,
  timeMs: Infinity, batch: gpu ? 64 : 8,
  exactRoot: 16, exactRootMs: 6000, exactLeaf: 8, exactAll: true,
});

export const winRate = (value: number) => Math.round((Math.max(-1, Math.min(1, value)) + 1) * 50);
export const blackWinRate = (value: number, side: number) => side === BLACK ? winRate(value) : 100 - winRate(value);
export const signedScore = (score: number) => score > 0 ? '+' + score : score < 0 ? '−' + Math.abs(score) : '0';

export function toBlackTrend(frame: Frame, info?: SearchInfo) {
  if (frame.terminal) {
    const [black, white] = counts(frame.game);
    return black === white ? 50 : black > white ? 100 : 0;
  }
  return info ? blackWinRate(info.value, frame.game.toPlay) : null;
}

export function precedingAnalysis<T>(ply: number, read: (ply: number) => T | undefined) {
  for (let previous = ply - 1; previous >= 0; previous--) {
    const info = read(previous);
    if (info !== undefined) return { ply: previous, info };
  }
}

export function rankedMoves(info: SearchInfo | undefined): MoveStat[] {
  if (!info) return [];
  return info.moves
    .filter(move => move.sq < 64 && (move.exact !== undefined || Number.isFinite(move.q) && move.visits > 0))
    .sort((a, b) => {
      if (a.sq === info.best) return -1;
      if (b.sq === info.best) return 1;
      if (info.exact) return (b.exact ?? -Infinity) - (a.exact ?? -Infinity);
      return b.visits - a.visits || b.prior - a.prior;
    });
}

export function showBoardMark(move: MoveStat, info: SearchInfo | undefined) {
  return move.exact !== undefined || move.visits >= (info?.rootVisits ?? 0) * 0.02;
}

export function candidateLabel(move: MoveStat) {
  return move.exact === undefined ? winRate(move.q) + '%' : signedScore(move.exact);
}

export function variationText(move: MoveStat, limit = 5) {
  return (move.pv ?? [move.sq]).filter(square => square < 64).slice(0, limit).map(squareName).join(' ');
}

export function previewLine(game: Game, move: MoveStat | undefined) {
  const result: { square: number; side: number; number: number }[] = [];
  for (const square of move?.pv ?? []) {
    if (square === 64) continue; // The public board API has already applied the pass.
    if (!gameLegal(game).includes(square)) break;
    result.push({ square, side: game.toPlay, number: result.length + 1 });
    if (result.length === 6) break;
    game = play(game, square).game;
  }
  return result;
}
