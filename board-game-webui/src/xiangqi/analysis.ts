import { moveFrom, moveTo, parseIccs, squareName, type Move } from './actions';
import { fromFen, play, START_FEN, type Position } from './board';
import { formatMove } from './notation';
import type { SearchInfo, SearchOptions } from './search';
import type { XiangqiPreview } from './XiangqiBoard';

export const ANALYSIS_VISITS = 256;
export const analysisOptions = (limit: number): SearchOptions => ({
  sims: limit + 1, rootVisitLimit: limit, timeMs: Infinity, allCandidates: true,
});

export const positionKey = (position: Position) => position.moves.join(',');
export const sideName = (side: Position['turn']) => 'xiangqi.' + side;

type Evaluation = Pick<SearchInfo, 'value' | 'draw'>;

export function probabilities({ value, draw }: Evaluation): [number, number, number] {
  const draws = Math.max(0, Math.min(draw, 1 - Math.abs(value)));
  const win = (1 + value - draws) * 50;
  const loss = (1 - value - draws) * 50;
  const percentages = [win, draws * 100, loss];
  const rounded = percentages.map(Math.round) as [number, number, number];
  const largest = percentages.indexOf(Math.max(...percentages));
  rounded[largest] += 100 - rounded[0] - rounded[1] - rounded[2];
  return rounded;
}

export function candidateScore(evaluation: Evaluation) {
  const [wins, draws] = probabilities(evaluation);
  return Math.round(wins + draws / 2) + '%';
}

export function mergeAnalysisResult(results: Record<string, SearchInfo>, key: string, update: SearchInfo) {
  const cached = results[key];
  if (cached?.solved || (cached && !update.solved && cached.visits > update.visits)) return results;
  return { ...results, [key]: update };
}

export function pruneAnalysisResults(results: Record<string, SearchInfo>, frames: readonly Position[]) {
  const branch: Record<string, SearchInfo> = {};
  for (const frame of frames) {
    const key = positionKey(frame);
    if (results[key]) branch[key] = results[key];
  }
  return branch;
}

export function variation(position: Position, line: readonly Move[], language: string, limit: number) {
  const labels: string[] = [];
  const preview: XiangqiPreview[] = [];
  let board = position;
  for (const [index, move] of line.slice(0, limit + 1).entries()) {
    const next = play(board, move);
    if (!next) break;
    if (index > 0) {
      labels.push(formatMove(board, move, language));
      preview.push({ square: moveTo(move), piece: board.cells[moveFrom(move)], step: index + 1 });
    }
    board = next;
  }
  return { label: labels.join(' ') + (line.length > limit + 1 ? ' …' : ''), preview };
}

export function importRecord(input: string): Position[] {
  const text = input.trim();
  const [head, tail] = text.split(/\s+moves(?:\s+|$)/i, 2);
  const customFen = head.includes('/') || tail !== undefined;
  let first: Position;
  try {
    first = fromFen(customFen ? head : START_FEN);
  } catch {
    throw new Error('fen');
  }
  const moves = parseIccs(customFen ? tail ?? '' : head);
  const frames = [first];
  for (const [index, move] of moves.entries()) {
    const next = play(frames[frames.length - 1], move);
    if (!next) throw new Error(String(index + 1));
    frames.push(next);
  }
  return frames;
}

export function exportRecord(fen: string, moves: readonly Move[]) {
  const record = moves.map(move => squareName(moveFrom(move)) + squareName(moveTo(move))).join(' ');
  if (fen === START_FEN) return record;
  return record ? fen + ' moves ' + record : fen;
}
