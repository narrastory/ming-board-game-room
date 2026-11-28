import type { Level } from '../engine/levels';
import type { Move } from './actions';
import { legalMoves, moveActions, playLegal, resultValue, type Position } from './board';
import { probeCheckingWin } from './tactics';

export interface XiangqiRequest { fen: string; moves: readonly Move[] }
export interface Evaluation { policy: Float32Array; value: number; draw: number }
export type Evaluate = (boards: Position[]) => Promise<Evaluation[]>;
export interface Candidate {
  square: Move; visits: number; value: number; draw: number; line: Move[]; exact?: boolean;
}
interface PolicyMove { square: Move; prior: number }
interface SearchStats {
  simulations: number; networkEvaluations: number; inferenceBatches: number; maxEvaluatedDepth: number;
  tacticMs: number; tacticProofs: number; repetitionProbes: number; avoidedRepetition: boolean;
}
type Proven = -1 | 0 | 1;
export interface SearchInfo {
  best: Move | null; value: number; draw: number; visits: number; elapsedMs: number;
  solved: boolean; proven?: Proven; proofSource?: 'checking_win' | 'terminal' | 'tree';
  moves: Candidate[]; policy?: PolicyMove[]; stats: SearchStats;
}
export interface SearchOptions {
  sims: number; timeMs: number; batch?: number; rootVisitLimit?: number;
  allCandidates?: boolean; includePolicy?: boolean; solver?: boolean;
  avoidRepetition?: boolean; drawPreference?: number; repetitionMinValue?: number; repetitionValueMargin?: number;
  tactics?: { rootDepth?: number; childDepth?: number; childPlyLimit?: number; timeMs?: number };
}

const playBudgets: Record<Level, number> = { beginner: 1, easy: 1, medium: 48, hard: 256, master: Infinity };
const preserveDrawBelow = -0.12;
const repetitionMinVisits = 3;
const repetitionValueMargin = 0.025;

export function playSearchOptions(level: Level, seconds: number): SearchOptions {
  const includePolicy = level === 'beginner' || level === 'easy';
  return {
    sims: playBudgets[level], timeMs: seconds * 1000,
    includePolicy, allCandidates: !includePolicy, avoidRepetition: !includePolicy, repetitionMinValue: 0.15,
    repetitionValueMargin: 0.03,
    tactics: includePolicy ? { rootDepth: 1 } : undefined,
  };
}

export function choosePlayMove(board: Position, info: SearchInfo, level: Level, random = Math.random): Move | null {
  const { best } = info;
  if (best === null || info.solved) return best;
  if (level === 'beginner' || level === 'easy') {
    const beginner = level === 'beginner';
    const legal = legalMoves(board);
    if (beginner && legal.length && random() < 0.1) return legal[Math.floor(random() * legal.length)];
    const choices = info.policy?.slice(0, beginner ? 10 : 5).filter(move => move.prior > 0 && legal.includes(move.square));
    if (!choices?.length) return best;
    const weights = choices.map(move => move.prior ** (beginner ? 1 : 2));
    let remaining = random() * weights.reduce((sum, weight) => sum + weight, 0);
    for (let i = 0; i < weights.length; i++) {
      remaining -= weights[i];
      if (remaining < 0) return choices[i].square;
    }
    return choices.at(-1)!.square;
  }
  if (board.moves.length >= (level === 'medium' ? 10 : level === 'hard' ? 6 : 0)) return best;
  if (info.stats.avoidedRepetition) return best;
  const leader = info.moves.find(candidate => candidate.square === best);
  if (!leader?.visits || leader.exact) return best;
  const legal = legalMoves(board);
  const alternatives = info.moves.filter(candidate => candidate.square !== best && !candidate.exact &&
    candidate.visits >= leader.visits / 2 && Math.abs(candidate.value - leader.value) <= 0.06 &&
    legal.includes(candidate.square) && (info.value <= 0.15 || !playLegal(board, candidate.square).repeats));
  if (!alternatives.length) return best;
  const sample = random();
  return sample < 0.25 ? alternatives[Math.floor(sample / 0.25 * alternatives.length)].square : best;
}

interface Edge { square: Move; prior: number; child?: SearchNode }
interface SearchNode {
  board: Position; visits: number; pending: number; sum: number; drawSum: number; repetitionDraws: number;
  value?: number; draw?: number; edges?: Edge[]; proven?: Proven; proof?: Edge; tacticLine?: Move[];
  waiting?: boolean; checkedDepth?: number;
}
interface Selection { path: SearchNode[]; repetitionProbe: boolean }
const node = (board: Position): SearchNode => ({ board, visits: 0, pending: 0, sum: 0, drawSum: 0, repetitionDraws: 0 });
const visits = (move: Edge) => move.child?.visits ?? 0;
const proven = (move: Edge) => move.child?.proven;

function estimate(move: Edge, parent: SearchNode) {
  const child = move.child;
  if (child?.proven !== undefined) return { value: -child.proven || 0, draw: Number(child.proven === 0) };
  if (child?.visits) return { value: -child.sum / child.visits || 0, draw: child.drawSum / child.visits };
  return { value: parent.value ?? 0, draw: parent.draw ?? 0 };
}

function repeats(move: Edge) {
  const child = move.child;
  if (!child) return false;
  if (child.board.outcome) return child.board.outcome.cause === 'repetition';
  return child.board.repeats > 0 || child.repetitionDraws >= 2 && 2 * child.repetitionDraws >= child.visits;
}

function repeatAlternatives(root: SearchNode, edges: Edge[], leader: Edge, minimum: number) {
  if (visits(leader) < repetitionMinVisits || !repeats(leader) ||
    root.sum / root.visits < preserveDrawBelow || estimate(leader, root).value <= minimum) return [];
  return edges.filter(move => move !== leader && !repeats(move) &&
    (!move.child?.board.outcome || resultValue(move.child.board) === -1));
}

function utility(move: Edge, parent: SearchNode, drawCost: number) {
  const { value, draw } = estimate(move, parent);
  return value - drawCost * draw;
}

function compareMoves(a: Edge, b: Edge, parent: SearchNode, drawCost: number) {
  return visits(b) - visits(a) ||
    (drawCost ? utility(b, parent, drawCost) - utility(a, parent, drawCost) : 0) ||
    b.prior - a.prior || a.square - b.square;
}

function leader(edges: Edge[], parent: SearchNode, drawCost: number) {
  return edges.reduce((best, move) => compareMoves(move, best, parent, drawCost) < 0 ? move : best);
}

function makeEdges(board: Position, policy?: Float32Array): Edge[] {
  const moves = legalMoves(board);
  if (!policy) return moves.map(square => ({ square, prior: 1 / moves.length }));
  const indices = moveActions(board, moves);
  let max = -Infinity;
  for (const index of indices) max = Math.max(max, policy[index]);
  const priors = new Float64Array(indices.length);
  let mass = 0;
  for (let i = 0; i < moves.length; i++) {
    priors[i] = Math.exp(policy[indices[i]] - max);
    mass += priors[i];
  }
  return moves.map((square, i) => ({ square, prior: mass > 0 ? priors[i] / mass : 1 / moves.length }));
}

function select(root: SearchNode, options: SearchOptions, drawCost: number, stopped: () => boolean): Selection | undefined {
  const path = [root];
  const blocked = new Set<SearchNode>();
  let repetitionProbe = false;
  while (path.length && !stopped()) {
    const parent = path.at(-1)!;
    if (!parent.edges && !parent.waiting) return { path, repetitionProbe };
    const edges = parent.edges ?? [];
    let available = edges.filter(move => !move.child || !move.child.waiting && !blocked.has(move.child) &&
      (options.solver === false || proven(move) === undefined));
    if (parent === root) {
      repetitionProbe = false;
      if (options.avoidRepetition && edges.length && (root.visits + root.pending) % 3 === 0) {
        const alternatives = repeatAlternatives(root, available, leader(edges, root, drawCost),
          options.repetitionMinValue ?? -Infinity);
        if (alternatives.length) { available = alternatives; repetitionProbe = true; }
      }
    }
    if (!available.length) { blocked.add(path.pop()!); continue; }
    const cost = parent.board.turn === root.board.turn ? drawCost : -drawCost;
    const exploration = 1.5 * Math.sqrt(Math.max(1, parent.visits + parent.pending));
    const fpu = (parent.value ?? 0) - 0.2 - cost * (parent.draw ?? 0);
    let best = available[0];
    let highest = -Infinity;
    for (const move of available) {
      const child = move.child;
      const total = child ? child.visits + child.pending : 0;
      const q = total && child ? (-child.sum - cost * child.drawSum - child.pending) / total : fpu;
      const score = q + exploration * move.prior / (1 + total);
      if (score > highest) { highest = score; best = move; }
    }
    best.child ??= node(playLegal(parent.board, best.square));
    path.push(best.child);
  }
}

function updateProof(current: SearchNode) {
  if (current.proven !== undefined || !current.edges?.length) return;
  let best: Edge | undefined;
  let unresolved = false;
  for (const move of current.edges) {
    const outcome = proven(move);
    if (outcome === undefined) { unresolved = true; continue; }
    if (outcome === -1) { best = move; break; }
    if (!best || outcome < proven(best)! || outcome === proven(best) && visits(move) > visits(best)) best = move;
  }
  if (best && (!unresolved || proven(best) === -1)) {
    current.proof = best;
    current.proven = proven(best) === 0 ? 0 : proven(best) === 1 ? -1 : 1;
  }
}

function backup(path: SearchNode[], value: number, draw: number, solver: boolean, repetition = false) {
  for (let i = path.length - 1; i >= 0; i--) {
    const current = path[i];
    current.visits++;
    current.sum += value;
    current.drawSum += draw;
    current.repetitionDraws += Number(repetition);
    if (solver) updateProof(current);
    value = -value;
  }
}

function reserve(path: SearchNode[], pending: boolean) {
  path.at(-1)!.waiting = pending;
  for (const current of path) current.pending += pending ? 1 : -1;
}

function yieldSearch(): Promise<void> {
  if (typeof MessageChannel === 'undefined') return new Promise(resolve => setTimeout(resolve, 0));
  const channel = new MessageChannel();
  return new Promise(resolve => {
    channel.port1.onmessage = () => {
      channel.port1.close();
      channel.port2.close();
      resolve();
    };
    channel.port2.postMessage(0);
  });
}

export class XiangqiSearch {
  private root: SearchNode;
  private evaluate: Evaluate;
  private running = false;
  private solver?: boolean;

  constructor(board: Position, evaluate: Evaluate) {
    this.root = node(board);
    this.evaluate = evaluate;
  }

  reroot(board: Position) {
    if (this.running) throw new Error('Cannot reroot a running Xiangqi search');
    let next = this.root;
    const before = next.board.moves;
    const after = board.moves;
    if (next.board.startFen === board.startFen && before.length <= after.length &&
      before.every((move, i) => move === after[i])) {
      for (const move of after.slice(before.length)) {
        const child = next.edges?.find(edge => edge.square === move)?.child;
        if (!child) { this.root = node(board); return; }
        next = child;
      }
      this.root = next;
    } else {
      this.root = node(board);
    }
  }

  private result(start: number, options: SearchOptions, stats: SearchStats, cancelled = false): SearchInfo {
    const root = this.root;
    const outcome = resultValue(root.board);
    const cost = (root.value ?? 0) >= preserveDrawBelow ? options.drawPreference ?? 0 : 0;
    const candidates = (root.edges ?? (outcome === undefined && !cancelled ? makeEdges(root.board) : []))
      .slice().sort((a, b) => compareMoves(a, b, root, cost));
    const viable = candidates.filter(move => proven(move) !== 1);
    let best = root.proof ?? viable[0] ?? candidates[0];
    let avoidedRepetition = false;
    if (best && !root.proof) {
      const draws = viable.filter(move => proven(move) === 0);
      if (draws.length && utility(best, root, cost) < -cost) best = draws[0];
      if (options.avoidRepetition) {
        const leaderValue = estimate(best, root).value;
        const margin = options.repetitionValueMargin ?? repetitionValueMargin;
        const alternatives = repeatAlternatives(root, viable, best, options.repetitionMinValue ?? -Infinity)
          .filter(move => visits(move) >= repetitionMinVisits && estimate(move, root).value >= leaderValue - margin)
          .sort((a, b) => utility(b, root, cost) - utility(a, root, cost) || compareMoves(a, b, root, cost));
        if (alternatives.length) { best = alternatives[0]; avoidedRepetition = true; }
      }
    }
    // Show the same recommendation and W/D/L in the position summary and the leading candidate.
    const ordered = best ? [best, ...candidates.filter(move => move !== best)] : candidates;
    const visible = options.allCandidates
      ? ordered.filter(move => move === best || visits(move) > 0 || proven(move) !== undefined) : ordered.slice(0, 8);
    const moves = visible.map(move => {
      const line = [move.square];
      let current = move.child;
      while (current && line.length < 8) {
        if (current.tacticLine) {
          line.push(...current.tacticLine.slice(0, 8 - line.length));
          break;
        }
        const choices = current.edges?.filter(next => visits(next) > 0);
        const next = current.proof ?? (choices?.length ? leader(choices, current, 0) : undefined);
        if (!next) break;
        line.push(next.square);
        current = next.child;
      }
      const proof = move === root.proof ? root.proven : undefined;
      const scores = proof === undefined ? estimate(move, root) : { value: proof, draw: Number(proof === 0) };
      return { square: move.square, visits: visits(move), ...scores,
        line: move === root.proof && root.tacticLine ? root.tacticLine : line,
        exact: proof !== undefined || proven(move) !== undefined };
    });
    const policy = options.includePolicy && root.edges && root.proven === undefined ? viable
      .slice().sort((a, b) => b.prior - a.prior || a.square - b.square).slice(0, 10)
      .map(({ square, prior }) => ({ square, prior })) : undefined;
    const value = outcome ?? moves[0]?.value ?? root.value ?? 0;
    const draw = outcome !== undefined ? Number(outcome === 0) : moves[0]?.draw ?? root.draw ?? 0;
    const proofSource = outcome !== undefined ? 'terminal' : root.tacticLine ? 'checking_win' : root.proof ? 'tree' : undefined;
    return { best: best?.square ?? null, value, draw, visits: root.visits, elapsedMs: performance.now() - start,
      solved: outcome !== undefined || root.proven !== undefined, proven: outcome ?? root.proven, proofSource, moves, policy,
      stats: { ...stats, avoidedRepetition } };
  }

  async run(options: SearchOptions, stopped = () => false, progress?: (info: SearchInfo) => void): Promise<SearchInfo> {
    if (this.running) throw new Error('Xiangqi search is already running');
    const solver = options.solver !== false;
    const drawPreference = options.drawPreference ?? 0;
    if (!(drawPreference >= 0 && drawPreference <= 1)) throw new RangeError('Draw preference must be in [0, 1]');
    if (this.solver !== undefined && this.solver !== solver) this.root = node(this.root.board);
    this.solver = solver;
    const root = this.root;
    const start = performance.now();
    const deadline = start + options.timeMs;
    const batch = Math.max(1, Math.floor(options.batch ?? 4));
    const target = Math.min(root.visits + options.sims, options.rootVisitLimit ?? Infinity);
    const stats: SearchStats = { simulations: 0, networkEvaluations: 0, inferenceBatches: 0, maxEvaluatedDepth: 0,
      tacticMs: 0, tacticProofs: 0, repetitionProbes: 0, avoidedRepetition: false };
    let tacticNodes = 0;
    let lastProgress = -Infinity;
    let lastYield = start;
    let evaluationMs = 0;

    const probe = (current: SearchNode, rootProbe: boolean) => {
      const began = performance.now();
      const maxDepth = rootProbe ? options.tactics?.rootDepth ?? 5 : options.tactics?.childDepth ?? 1;
      const nodes = Math.min(1024 - tacticNodes, rootProbe ? 640 : 96);
      const budget = Math.min(30, options.tactics?.timeMs ?? 30) - stats.tacticMs;
      if ((current.checkedDepth ?? 0) >= maxDepth || nodes <= 0 || budget <= 0 || began >= deadline) return;
      const { line, exhausted, nodes: visited } =
        probeCheckingWin(current.board, maxDepth, nodes, Math.min(began + budget, deadline), stopped);
      stats.tacticMs += performance.now() - began;
      tacticNodes += visited;
      if (!exhausted) current.checkedDepth = maxDepth;
      if (!line?.length) return;
      stats.tacticProofs++;
      current.proven = 1;
      current.tacticLine = line;
      current.edges ??= [{ square: line[0], prior: 1 }];
      current.proof = current.edges.find(move => move.square === line[0]);
    };

    const stopSelection = () => stopped() || performance.now() >= deadline;
    this.running = true;
    try {
      if (resultValue(root.board) !== undefined || stopped()) return this.result(start, options, stats, stopped());
      if (solver && root.proven === undefined && target > root.visits) probe(root, true);
      while (root.visits < target && root.proven === undefined && !stopSelection()) {
        if (root.edges && performance.now() + evaluationMs >= deadline) break;
        const queue: Selection[] = [];
        const previous = root.visits;
        try {
          const drawCost = (root.value ?? 0) >= preserveDrawBelow ? drawPreference : 0;
          for (let i = 0; i < batch && root.visits + queue.length < target &&
            root.proven === undefined && !stopSelection(); i++) {
            const selected = select(root, options, drawCost, stopSelection);
            if (!selected) break;
            const leaf = selected.path.at(-1)!;
            const outcome = resultValue(leaf.board);
            if (solver && outcome === undefined && leaf !== root &&
              selected.path.length - 1 <= (options.tactics?.childPlyLimit ?? Infinity)) probe(leaf, false);
            if (outcome !== undefined || leaf.proven !== undefined) {
              if (solver && outcome !== undefined) leaf.proven = outcome;
              const value = outcome ?? leaf.proven!;
              backup(selected.path, value, Number(value === 0), solver, leaf.board.outcome?.cause === 'repetition');
              stats.repetitionProbes += Number(selected.repetitionProbe);
            } else {
              reserve(selected.path, true);
              queue.push(selected);
            }
          }
          if (queue.length && root.proven === undefined && !stopSelection()) {
            const began = performance.now();
            const evaluations = await this.evaluate(queue.map(({ path }) => path.at(-1)!.board));
            evaluationMs = performance.now() - began;
            if (evaluations.length !== queue.length) throw new Error('Incomplete Xiangqi evaluation batch');
            stats.networkEvaluations += evaluations.length;
            stats.inferenceBatches++;
            for (const [i, { path, repetitionProbe }] of queue.entries()) {
              stats.maxEvaluatedDepth = Math.max(stats.maxEvaluatedDepth, path.length - 1);
              if (stopped()) continue;
              const leaf = path.at(-1)!;
              const { policy, value, draw } = evaluations[i];
              leaf.value = value;
              leaf.draw = draw;
              leaf.edges = makeEdges(leaf.board, policy);
              backup(path, value, draw, solver);
              stats.repetitionProbes += Number(repetitionProbe);
            }
          }
        } finally {
          for (const { path } of queue) reserve(path, false);
        }
        stats.simulations += root.visits - previous;
        if (root.visits === previous) break;
        const now = performance.now();
        if (progress && now - lastProgress >= 150 && !stopped()) {
          lastProgress = now;
          progress(this.result(start, options, stats));
        }
        if (now - lastYield >= 25 && !stopped()) {
          await yieldSearch();
          lastYield = performance.now();
        }
      }
      return this.result(start, options, stats, stopped());
    } finally {
      this.running = false;
    }
  }
}
