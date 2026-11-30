import { AREA, SIZE, type Position } from './board';
import type { Candidate, SearchInfo, SearchOptions } from './search';

export const ANALYSIS_VISITS = 512;
export const analysisOptions = (limit: number): SearchOptions => ({
  sims: limit + 1, rootVisitLimit: limit, timeMs: Infinity, allCandidates: true,
});

const symmetries = Array.from({ length: 8 }, (_, transform) =>
  Array.from({ length: AREA }, (_, square) => {
    let row = Math.floor(square / SIZE), col = square % SIZE;
    if (transform & 1) [row, col] = [col, row];
    if (transform & 2) row = SIZE - 1 - row;
    if (transform & 4) col = SIZE - 1 - col;
    return row * SIZE + col;
  }));
const defaultCandidateCount = 8;

export interface AnalysisCandidate extends Candidate { equivalents: number }

export function mergeAnalysisResult(results: Record<string, SearchInfo>, key: string, update: SearchInfo) {
  const cached = results[key];
  if (cached?.solved || (cached && !update.solved && cached.visits > update.visits)) return results;
  return { ...results, [key]: update };
}

export function pruneAnalysisResults(results: Record<string, SearchInfo>, moves: readonly number[]) {
  const line: Record<string, SearchInfo> = {};
  let key = '';
  for (const move of moves) {
    key = key ? key + ',' + move : String(move);
    if (results[key]) line[key] = results[key];
  }
  return line;
}

export function analysisCandidates(board: Position, moves: readonly Candidate[], all = false): AnalysisCandidate[] {
  const visited = moves.filter(move => move.visits > 0 || move.exact);
  if (all) return visited.map(move => ({ ...move, equivalents: 1 }));

  const matching = symmetries.filter(map => board.cells.every((color, square) => color === board.cells[map[square]]));
  const groups = new Map<number, AnalysisCandidate>();
  for (const move of visited) {
    const orbit = new Set(matching.map(map => map[move.square]));
    const key = Math.min(...orbit);
    if (!groups.has(key)) groups.set(key, { ...move, equivalents: orbit.size });
    if (groups.size === defaultCandidateCount) break;
  }
  return [...groups.values()];
}

export function formatExpectedScore(score: number, exact: boolean) {
  if (!exact && score < .01) return '<1%';
  if (!exact && score > .99) return '>99%';
  return Math.round(100 * score) + '%';
}

export function candidateScore(move: Candidate) {
  return formatExpectedScore((1 + move.value) / 2, Boolean(move.exact));
}
