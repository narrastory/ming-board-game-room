import { formatRecord, parseRecord, type Action, type Player } from './actions';
import { initial, play, type Position } from './board';
import type { SearchInfo, SearchOptions } from './search';

export const ANALYSIS_VISITS = 512;
export const analysisOptions = (limit: number): SearchOptions => ({
  sims: limit, rootVisitLimit: limit, timeMs: Infinity,
});

export const positionKey = (p: Position) => p.moves.join(',');
export const winRate = (value: number) => Math.round(50 * (1 + Math.max(-1, Math.min(1, value))));
export const candidateLabel = (value: number) => winRate(value) + '%';
export const exportRecord = formatRecord;

export function importRecord(text: string): Position[] {
  const moves = parseRecord(text);
  const frames = [initial()];
  for (let i = 0; i < moves.length; i++) {
    const next = play(frames[i], moves[i]);
    if (!next) throw new Error(String(i + 1));
    frames.push(next);
  }
  return frames;
}

export function mergeAnalysisResult(results: Record<string, SearchInfo>, key: string, info: SearchInfo) {
  const old = results[key];
  if (old && (old.solved || !info.solved && info.visits < old.visits)) return results;
  return { ...results, [key]: info };
}

export function pruneAnalysisResults(results: Record<string, SearchInfo>, frames: readonly Position[]) {
  const keys = new Set(frames.map(positionKey));
  return Object.fromEntries(Object.entries(results).filter(([key]) => keys.has(key)));
}

export function variation(board: Position, line: readonly Action[], limit: number) {
  const steps: { action: Action; side: Player; step: number }[] = [];
  let current = board;
  for (const [i, action] of line.slice(0, limit + 1).entries()) {
    const next = play(current, action);
    if (!next) break;
    if (i > 0) steps.push({ action, side: current.turn, step: i + 1 });
    current = next;
  }
  return steps;
}
