import type { SearchParams } from './client';
import type { SearchInfo } from './mcts';

export const levels = ['beginner', 'easy', 'medium', 'hard', 'master'] as const;
export type Level = typeof levels[number];

const presets = {
  beginner: { sims: 1, exactRoot: 0, exactLeaf: 0 },
  easy: { sims: 1, exactRoot: 8, exactLeaf: 0 },
  medium: { sims: 64, exactRoot: 12, exactLeaf: 8 },
  hard: { sims: 800, exactRoot: 16, exactLeaf: 8 },
  master: { sims: Infinity, exactRoot: 18, exactLeaf: 8 },
};

export function levelOptions(level: Level, seconds: number, gpu: boolean): SearchParams {
  const timeMs = seconds * 1000;
  const batch = level === 'master' && gpu ? 64 : Math.min(8, presets[level].sims);
  return { ...presets[level], timeMs, exactRootMs: timeMs, batch, reuseTree: false };
}

export function chooseMove(level: Level, info: SearchInfo | undefined, legal: number[], random = Math.random): number {
  if (level !== 'beginner') return info && legal.includes(info.best) ? info.best : legal[0];
  const policy = info?.moves.filter(move => legal.includes(move.sq)) ?? [];
  const total = policy.reduce((sum, move) => sum + move.prior, 0);
  const uniform = () => legal[Math.floor(random() * legal.length)];
  if (!total || random() < 0.15) return uniform();
  // Temperature 1 leaves the legal network priors unchanged.
  let sample = random() * total;
  for (const move of policy) {
    sample -= move.prior;
    if (sample < 0) return move.sq;
  }
  return policy[policy.length - 1].sq;
}
