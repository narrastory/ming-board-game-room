import { BLACK, counts, gameLegal, play, squareName, type Game } from '../engine/board';
import type { MoveStat, SearchInfo } from '../engine/mcts';
import type { Frame } from './state';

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

export function variationText(move: MoveStat) {
  return (move.pv ?? [move.sq]).filter(square => square < 64).slice(0, 5).map(squareName).join(' ');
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
