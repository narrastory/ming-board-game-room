/// <reference lib="webworker" />
import { solveBest, solveMoves, Timeout } from './solver';
import type { Pos4 } from './mcts';

export interface ExactRequest { position: Pos4; all: boolean; timeMs: number }
export type ExactResponse = { moves: Map<number, number> } | { timeout: true } | { error: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
scope.onmessage = ({ data }: MessageEvent<ExactRequest>) => {
  const { position, all, timeMs } = data;
  const reply = (result: ExactResponse) => scope.postMessage(result);
  try {
    if (all) {
      reply({ moves: solveMoves(...position, timeMs) });
    } else {
      const best = solveBest(...position, timeMs);
      reply({ moves: new Map([[best.move, best.score]]) });
    }
  } catch (error) {
    reply(error instanceof Timeout ? { timeout: true } : { error: String(error) });
  }
};
