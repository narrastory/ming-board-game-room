import type { Level } from '../engine/levels';
import { canonicalAction, isWall, type Action } from './actions';
import { goalDistance, legalActions, pawnMoves, playLegal, type Position } from './board';
import { solveRace } from './solver';

export interface QuoridorRequest { moves: readonly Action[] }
export interface Evaluation { logits: Float32Array; value: number }
export type Evaluate = (boards: readonly Position[]) => Promise<readonly Evaluation[]>;
export interface Candidate { action: Action; visits: number; value: number; line: Action[]; exact?: boolean }
export interface SearchStats {
  simulations: number; networkEvaluations: number; inferenceBatches: number; cycleBackups: number;
}
export interface SearchInfo {
  best: Action | null; value: number; visits: number; elapsedMs: number; solved: boolean;
  moves: Candidate[]; policy?: { action: Action; prior: number }[]; stats: SearchStats;
}
export interface SearchOptions {
  sims: number; timeMs: number; batch?: number; rootVisitLimit?: number; includePolicy?: boolean; master?: boolean;
  solver?: boolean;
}

type NodeState = 'fresh' | 'awaiting' | 'waiting' | 'ready' | 'exact';
interface Edge { action: Action; logPrior: number; prior: number; visits: number; pending: number; sum: number; child?: Node }
interface Node { board: Position; state: NodeState; edges: Edge[]; visits: number; pending: number; value: number }
interface Descent { leaf: Node; path: [Node, Edge][]; repeatedValue?: number }

const makeNode = (board: Position): Node => ({ board, state: 'fresh', edges: [], visits: 0, pending: 0, value: 0 });
const makeEdge = (action: Action): Edge => ({ action, logPrior: 0, prior: 0, visits: 0, pending: 0, sum: 0 });
const maxIndex = (scores: readonly number[]) => {
  let best = 0;
  for (let i = 1; i < scores.length; i++) if (scores[i] > scores[best]) best = i;
  return best;
};

function prepare(node: Node) {
  if (node.state !== 'fresh') return;
  if (node.board.winner) {
    node.state = 'exact';
    node.value = node.board.winner === node.board.turn ? 1 : -1;
    return;
  }
  const goal = node.board.turn === 'north' ? 8 : 0;
  const winning = pawnMoves(node.board).filter(move => Math.floor(move / 9) === goal);
  if (winning.length) {
    node.edges = winning.map(makeEdge);
    node.value = 1;
    node.state = 'exact';
  } else {
    node.edges = legalActions(node.board).map(makeEdge);
    node.state = 'awaiting';
  }
}

function assignEvaluation(node: Node, { logits, value }: Evaluation) {
  if (!Number.isFinite(value) || Math.abs(value) > 1) throw new Error('Invalid Quoridor network value');
  let max = -Infinity;
  for (const edge of node.edges) {
    edge.logPrior = logits[canonicalAction(edge.action, node.board.turn)];
    if (!Number.isFinite(edge.logPrior)) throw new Error('Invalid legal Quoridor policy logit');
    max = Math.max(max, edge.logPrior);
  }
  let sum = 0;
  for (const edge of node.edges) sum += Math.exp(edge.logPrior - max);
  const logSum = Math.log(sum);
  for (const edge of node.edges) {
    edge.logPrior = edge.logPrior - max - logSum;
    edge.prior = Math.exp(edge.logPrior);
  }
  node.value = Math.fround(value);
  node.state = 'ready';
}

function improvedLogits(node: Node, pending = false) {
  let weighted = 0, weight = 0, mostVisited = 0;
  const visits = node.visits + (pending ? node.pending : 0);
  const totals = node.edges.map(edge => edge.visits + (pending ? edge.pending : 0));
  for (const [i, edge] of node.edges.entries()) if (totals[i]) {
    const prior = Math.max(edge.prior, 1e-12);
    weighted += prior * edge.sum / totals[i];
    weight += prior;
    mostVisited = Math.max(mostVisited, totals[i]);
  }
  const mixed = weight ? (node.value + visits * weighted / weight) / (1 + visits) : node.value;
  const scores = node.edges.map((edge, i) => totals[i] ? edge.sum / totals[i] : mixed);
  const minimum = Math.min(...scores), maximum = Math.max(...scores);
  const scale = (50 + mostVisited) * 0.1 / Math.max(maximum - minimum, 1e-8);
  return scores.map((score, i) => node.edges[i].logPrior + scale * (score - minimum));
}

function innerAction(node: Node) {
  const logits = improvedLogits(node, true), max = Math.max(...logits);
  const policy = logits.map(logit => Math.exp(logit - max));
  const sum = policy.reduce((total, p) => total + p, 0);
  const denominator = 1 + node.visits + node.pending;
  return node.edges[maxIndex(policy.map((p, i) => p / sum - (node.edges[i].visits + node.edges[i].pending) / denominator))];
}

class RootRound {
  remaining: number;
  private candidates: number[];
  private readonly budget: number;
  private readonly phases: number;
  private readonly visits: Uint32Array;
  private phaseBudget = 0;
  private phaseVisits = 0;

  constructor(root: Node, budget: number) {
    this.budget = this.remaining = root.edges.length === 1 ? 1 : budget;
    this.candidates = root.edges.map((_, i) => i);
    this.visits = new Uint32Array(root.edges.length);
    this.rank(root.edges.map(edge => edge.logPrior));
    this.candidates.length = Math.min(this.candidates.length, 16, this.budget);
    this.phases = Math.max(1, Math.ceil(Math.log2(this.candidates.length)));
    this.beginPhase();
  }

  private rank(logits: readonly number[]) {
    this.candidates.sort((a, b) => logits[b] - logits[a]);
  }

  private beginPhase() {
    const count = this.candidates.length;
    this.phaseVisits = 0;
    this.phaseBudget = count === 1 ? this.remaining : count * Math.max(1, Math.floor(this.budget / this.phases / count));
  }

  capacity(batch: number) {
    return Math.min(this.remaining, this.phaseBudget - this.phaseVisits, batch);
  }

  next(offset = 0) {
    return this.candidates[(this.phaseVisits + offset) % this.candidates.length];
  }

  record(root: Node) {
    this.visits[this.next()]++;
    this.phaseVisits++;
    if (--this.remaining && this.phaseVisits === this.phaseBudget) {
      this.rank(improvedLogits(root));
      this.candidates.length = Math.ceil(this.candidates.length / 2);
      this.beginPhase();
    }
  }

  best(logits: readonly number[]): number {
    let best = this.candidates[0];
    for (const i of this.candidates) {
      if (this.visits[i] > this.visits[best] || (this.visits[i] === this.visits[best] && logits[i] > logits[best])) best = i;
    }
    return best;
  }
}

function samePosition(a: Position, b: Position) {
  return a.turn === b.turn && a.pawns[0] === b.pawns[0] && a.pawns[1] === b.pawns[1] &&
    a.wallKey === b.wallKey && a.stock[0] === b.stock[0] && a.stock[1] === b.stock[1];
}

function descend(root: Node, first: number): Descent {
  const path: Descent['path'] = [];
  let leaf = root, edge = root.edges[first];
  for (;;) {
    const parent = leaf;
    edge.child ??= makeNode(playLegal(parent.board, edge.action));
    leaf = edge.child;
    path.push([parent, edge]);
    if (!isWall(edge.action)) {
      const repeated = path.find(([ancestor]) => samePosition(ancestor.board, leaf.board));
      if (repeated) return { leaf, path, repeatedValue: repeated[0].value };
    }
    prepare(leaf);
    if (leaf.state !== 'ready') return { leaf, path };
    edge = innerAction(leaf);
  }
}

function reserve(descent: Descent, delta: number) {
  for (const [node, edge] of descent.path) {
    node.pending += delta;
    edge.pending += delta;
  }
}

function backup(descent: Descent) {
  let value = descent.repeatedValue ?? descent.leaf.value;
  for (let i = descent.path.length - 1; i >= 0; i--) {
    const [node, edge] = descent.path[i];
    value = -value;
    node.visits++;
    edge.visits++;
    edge.sum += value;
  }
}

function variation(edge: Edge) {
  const line = [edge.action];
  let node = edge.child;
  while (node && line.length < 8) {
    if (!node.edges.length) break;
    const top = node.edges[maxIndex(node.edges.map(child => child.visits))];
    if (!top.visits && node.state !== 'exact') break;
    line.push(top.action);
    node = top.child;
  }
  return line;
}

export class QuoridorSearch {
  private root: Node;
  private evaluate: Evaluate;
  private lastBest: Action | null = null;

  constructor(board: Position, evaluate: Evaluate) {
    this.root = makeNode(board);
    this.evaluate = evaluate;
  }

  reroot(board: Position) {
    const previous = this.root.board.moves, moves = board.moves;
    if (moves.length >= previous.length && moves.length <= previous.length + 2 &&
        previous.every((action, i) => action === moves[i])) {
      let node: Node | undefined = this.root;
      for (let i = previous.length; node && i < moves.length; i++) {
        node = node.edges.find(edge => edge.action === moves[i])?.child;
      }
      if (node && samePosition(node.board, board)) {
        if (node !== this.root) this.lastBest = null;
        this.root = node;
        return;
      }
    }
    this.root = makeNode(board);
    this.lastBest = null;
  }

  /** Native RootResult's visit-weighted value, used for parity checks. */
  rootAverageValue() {
    const root = this.root;
    return root.visits ? Math.fround(root.edges.reduce((sum, edge) => sum + edge.sum, 0) / root.visits) : root.value;
  }

  async run(opts: SearchOptions, stopped = () => false, progress?: (info: SearchInfo) => void): Promise<SearchInfo> {
    const root = this.root, started = performance.now();
    const deadline = started + opts.timeMs;
    let lastYield = started, lastReport = started;
    const stats: SearchStats = { simulations: 0, networkEvaluations: 0, inferenceBatches: 0, cycleBackups: 0 };
    const evaluate = async (nodes: Node[]) => {
      if (!nodes.length) return;
      const outputs = await this.evaluate(nodes.map(node => node.board));
      if (outputs.length !== nodes.length) throw new Error('Quoridor network batch mismatch');
      nodes.forEach((node, i) => assignEvaluation(node, outputs[i]));
      stats.networkEvaluations += nodes.length;
      stats.inferenceBatches++;
    };
    prepare(root);
    if (opts.solver && root.state !== 'exact' && !stopped()) {
      const proof = solveRace(root.board, Math.min(30, deadline - performance.now()));
      if (proof) {
        root.edges = [makeEdge(proof.best)];
        root.value = proof.value;
        root.state = 'exact';
      }
    }
    if (root.state === 'awaiting' && !stopped()) await evaluate([root]);
    const budget = Math.max(0, Math.trunc(opts.rootVisitLimit === undefined ? opts.sims : opts.rootVisitLimit - root.visits));
    const round = root.state === 'ready' && budget ? new RootRound(root, budget) : undefined;
    const result = (): SearchInfo => {
      const solved = root.state === 'exact';
      const scores = solved ? [] : improvedLogits(root);
      const order = root.edges.map((_, i) => i).sort((a, b) => root.edges[b].visits - root.edges[a].visits || scores[b] - scores[a]);
      const remembered = root.edges.findIndex(edge => edge.action === this.lastBest);
      const first = solved ? order[0] : round?.best(scores) ?? (remembered < 0 ? order[0] : remembered);
      const best = root.edges[first]?.action ?? null;
      const ordered = first === undefined ? [] : [first, ...order.filter(i => i !== first)];
      const moves = ordered.filter(i => root.edges[i].visits > 0 || i === first || solved).map(i => {
        const edge = root.edges[i];
        return { action: edge.action, visits: edge.visits, value: edge.visits ? edge.sum / edge.visits : root.value,
          line: variation(edge), exact: solved || edge.child?.state === 'exact' };
      });
      const policy = opts.includePolicy ? root.edges.map(edge => ({
        action: edge.action, prior: solved ? 1 / root.edges.length : edge.prior,
      })).sort((a, b) => b.prior - a.prior).slice(0, 16) : undefined;
      return { best, value: moves[0]?.value ?? root.value, moves, visits: root.visits, solved, policy,
        elapsedMs: performance.now() - started, stats: { ...stats } };
    };
    while (round?.remaining && !stopped() && performance.now() < deadline) {
      const selections: Descent[] = [], pending: Node[] = [];
      const capacity = round.capacity(Math.max(1, opts.batch ?? 1));
      for (let i = 0; i < capacity; i++) {
        const selection = descend(root, round.next(i));
        const { leaf, repeatedValue } = selection;
        if (repeatedValue === undefined && leaf.state === 'waiting') break;
        if (repeatedValue === undefined && leaf.state === 'awaiting') {
          leaf.state = 'waiting';
          pending.push(leaf);
        }
        reserve(selection, 1);
        selections.push(selection);
      }
      try {
        await evaluate(pending);
      } finally {
        for (const selection of selections) reserve(selection, -1);
        for (const leaf of pending) if (leaf.state === 'waiting') leaf.state = 'awaiting';
      }
      if (stopped()) break;
      for (const selection of selections) {
        backup(selection);
        round.record(root);
        stats.simulations++;
        if (selection.repeatedValue !== undefined) stats.cycleBackups++;
      }
      const now = performance.now();
      if (progress && now - lastReport >= 150) {
        progress(result());
        lastReport = now;
      }
      if (now - lastYield >= 25) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        lastYield = performance.now();
      }
    }
    const info = result();
    if (!stopped()) this.lastBest = info.best;
    return info;
  }
}

export function masterBudget(positionsPerSecond: number, seconds: number) {
  return Math.max(64, Math.min(4096, Math.floor(positionsPerSecond * seconds * 0.8)));
}

export function playSearchOptions(level: Level, seconds: number): SearchOptions {
  const oneEvaluation = level === 'beginner' || level === 'easy';
  return {
    sims: oneEvaluation ? 0 : level === 'medium' ? 32 : level === 'hard' ? 128 : 64,
    timeMs: seconds * 1000, includePolicy: oneEvaluation, master: level === 'master',
  };
}

export function choosePlayMove(board: Position, info: SearchInfo, level: Level, random = Math.random): Action | null {
  const { best } = info;
  if (best === null || info.solved) return best;
  if (level === 'beginner' || level === 'easy') {
    const beginner = level === 'beginner';
    if (beginner && random() < 0.2) {
      const moves = pawnMoves(board);
      const distances = moves.map(move => goalDistance(playLegal(board, move), board.turn));
      const min = Math.min(...distances), shortest = moves.filter((_, i) => distances[i] === min);
      if (shortest.length) return shortest[Math.floor(random() * shortest.length)];
    }
    const legal = legalActions(board);
    const choices = info.policy?.slice(0, beginner ? 8 : 4).filter(move => move.prior > 0 && legal.includes(move.action));
    if (!choices?.length) return best;
    const weights = choices.map(move => move.prior ** (beginner ? 1 : 2));
    let roll = random() * weights.reduce((sum, weight) => sum + weight, 0);
    for (let i = 0; i < weights.length; i++) {
      roll -= weights[i];
      if (roll < 0) return choices[i].action;
    }
    return choices.at(-1)!.action;
  }
  const opening = level === 'medium' ? 6 : level === 'hard' ? 4 : 0;
  const lead = info.moves[0];
  if (board.moves.length < opening && lead?.visits && !lead.exact) {
    const alternatives = info.moves.slice(1).filter(item => item.visits >= lead.visits / 2 && Math.abs(item.value - lead.value) <= 0.05);
    if (alternatives.length) {
      const roll = random();
      if (roll < 0.25) return alternatives[Math.floor(roll / 0.25 * alternatives.length)].action;
    }
  }
  return best;
}
