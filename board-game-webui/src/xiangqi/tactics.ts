import type { Move } from './actions';
import { inCheck, legalMoves, playLegal, type Position } from './board';

interface Probe {
  line?: Move[];
  nodes: number;
  exhausted: boolean;
}

/** Prove a win using only checking attacks and every legal reply. */
export function probeCheckingWin(
  position: Position, maxDepth: number, maxNodes: number, deadline: number, stopped = () => false,
): Probe {
  const attacker = position.turn;
  let nodes = 0;
  let exhausted = false;
  const outOfTime = () => exhausted ||= stopped() || performance.now() >= deadline;
  const spend = () => {
    if (outOfTime() || nodes >= maxNodes) { exhausted = true; return false; }
    nodes++;
    return true;
  };

  function prove(board: Position, depth: number): Move[] | undefined {
    if (outOfTime()) return;
    if (board.outcome) return board.outcome.winner === attacker ? [] : undefined;
    if (!depth) return;
    const attack = board.turn === attacker;
    let longest: Move[] = [];
    for (const move of legalMoves(board)) {
      if (!spend()) return;
      const child = playLegal(board, move);
      if (attack && !inCheck(child)) continue;
      const reply = prove(child, depth - 1);
      if (exhausted) return;
      if (attack) {
        if (reply) return [move, ...reply];
      } else {
        if (!reply) return;
        if (reply.length >= longest.length) longest = [move, ...reply];
      }
    }
    return attack ? undefined : longest;
  }

  if (maxDepth < 1 || outOfTime() || position.outcome) return { nodes, exhausted };
  // Cache the first check positions so each deeper pass starts from the same legal attacks.
  const checks: { move: Move; child: Position }[] = [];
  for (const move of legalMoves(position)) {
    if (!spend()) return { nodes, exhausted };
    const child = playLegal(position, move);
    if (!inCheck(child)) continue;
    if (child.outcome?.winner === attacker) return { line: [move], nodes, exhausted };
    if (!child.outcome) checks.push({ move, child });
  }
  for (let depth = 3; depth <= maxDepth && checks.length; depth += 2) {
    for (const { move, child } of checks) {
      const reply = prove(child, depth - 1);
      if (exhausted) return { nodes, exhausted };
      if (reply) return { line: [move, ...reply], nodes, exhausted };
    }
  }
  return { nodes, exhausted };
}
