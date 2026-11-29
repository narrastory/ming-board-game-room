import { AREA, SIZE, isLegal, other, play, winningMoves, type Position } from './board';
import type { Level } from '../engine/levels';
import { forcingWin } from './tactics';

export interface Evaluation { policy: Float32Array; value: number }
export interface Candidate { square: number; visits: number; value: number; line: number[]; exact?: boolean }
interface PolicyMove { square: number; prior: number }
export interface SearchInfo {
  best: number | null; value: number; visits: number; elapsedMs: number; solved: boolean; moves: Candidate[];
  policy?: PolicyMove[];
}
export interface SearchOptions {
  sims: number; timeMs: number; batch?: number; localOpening?: boolean; allCandidates?: boolean; rootVisitLimit?: number;
  includePolicy?: boolean;
}

const playBudgets: Record<Level, number> = { beginner: 4, easy: 12, medium: 32, hard: 64, master: Infinity };

export function playSearchOptions(level: Level, seconds: number): SearchOptions {
  return { sims: playBudgets[level], timeMs: seconds * 1000, localOpening: true,
    includePolicy: level === 'beginner' || level === 'easy' };
}

export function choosePlayMove(board: Position, info: SearchInfo, level: Level, random = Math.random): number | null {
  const { best } = info;
  if (best === null || info.solved) return best;
  if (winningMoves(board, other(board.turn)).length) return best;

  if (level === 'beginner' || level === 'easy') {
    const beginner = level === 'beginner';
    const choices = info.policy?.filter(move => move.prior > 0 && isLegal(board, move.square))
      .slice(0, beginner ? 12 : 6);
    if (!choices?.length) return best;
    if (beginner && random() < 0.15) return choices[Math.floor(random() * choices.length)].square;
    const weights = choices.map(move => move.prior ** (beginner ? 1 : 1 / 0.55));
    let remaining = random() * weights.reduce((sum, weight) => sum + weight, 0);
    for (let i = 0; i < weights.length; i++) {
      remaining -= weights[i];
      if (remaining < 0) return choices[i].square;
    }
    return choices.at(-1)!.square;
  }
  if (board.moves.length >= 12) return best;
  const leader = info.moves.find(candidate => candidate.square === best);
  if (!leader?.visits || leader.exact) return best;
  // A signed value difference of 0.06 is three points of expected score.
  const alternatives = info.moves.filter(candidate =>
    candidate.square !== best && !candidate.exact && isLegal(board, candidate.square) &&
    candidate.visits >= leader.visits / 2 && candidate.value >= leader.value - 0.06,
  ).slice(0, 2);
  if (!alternatives.length) return best;

  const variation = 0.25;
  const sample = random();
  return sample < variation ? alternatives[Math.floor(sample / variation * alternatives.length)].square : best;
}

interface Edge { square: number; prior: number; visits: number; sum: number; pending: number; child?: SearchNode }
interface SearchNode {
  board: Position; value: number; visits: number; edges?: Edge[]; solved?: number;
  proof?: number; waiting?: boolean; needsDefensePolicy?: boolean; checkedRootTactics?: boolean;
}
type Path = [SearchNode, Edge][];
type Evaluate = (boards: Position[]) => Promise<Evaluation[]>;
const node = (board: Position): SearchNode => ({ board, value: 0, visits: 0 });
const edge = (square: number, prior: number): Edge => ({ square, prior, visits: 0, sum: 0, pending: 0 });

function whiteOpeningCandidates(board: Position) {
  const radius = board.moves.length === 1 ? 1 : 2;
  const squares = new Set<number>();
  for (let i = 0; i < board.moves.length; i += 2) {
    const row = Math.floor(board.moves[i] / SIZE), col = board.moves[i] % SIZE;
    for (let y = Math.max(0, row - radius); y <= Math.min(SIZE - 1, row + radius); y++) {
      for (let x = Math.max(0, col - radius); x <= Math.min(SIZE - 1, col + radius); x++) {
        const square = y * SIZE + x;
        if (isLegal(board, square)) squares.add(square);
      }
    }
  }
  return squares;
}

function score(edge: Edge) {
  return edge.child?.solved === undefined ? (edge.visits ? edge.sum / edge.visits : 0) : -edge.child.solved;
}

function ranked(node: SearchNode): Edge[] {
  return (node.edges ?? []).slice().sort((a, b) =>
    Number(b.square === node.proof) - Number(a.square === node.proof) ||
    b.visits - a.visits || b.prior - a.prior || a.square - b.square);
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

export class GomokuSearch {
  private root: SearchNode;
  private evaluate: Evaluate;

  constructor(board: Position, evaluate: Evaluate) {
    this.root = node(board);
    this.evaluate = evaluate;
  }

  reroot(board: Position) {
    let next = this.root;
    const previous = next.board.moves;
    if (previous.length <= board.moves.length && previous.every((square, i) => square === board.moves[i])) {
      for (const square of board.moves.slice(previous.length)) {
        const child = next.edges?.find(candidate => candidate.square === square)?.child;
        if (!child) { this.root = node(board); return; }
        next = child;
      }
      this.root = next;
    } else {
      this.root = node(board);
    }
  }

  private proveForcingWin(current: SearchNode, threats: readonly number[], attacks: number) {
    const attack = forcingWin(current.board, threats, attacks);
    if (attack === undefined) return false;
    current.solved = 1;
    current.proof = attack;
    current.edges ??= [edge(attack, 1)];
    return true;
  }

  private tactics(current: SearchNode, attacks: number) {
    const { board } = current;
    if (attacks > 1) current.checkedRootTactics = true;
    const win = winningMoves(board, board.turn);
    if (board.winner !== null || win.length) {
      current.solved = board.winner === null || board.winner === board.turn ? 1 : board.winner === 0 ? 0 : -1;
      current.proof = win[0];
      current.edges = win.map(square => ({
        ...edge(square, 1 / win.length),
        child: { ...node(play(board, square)!), solved: -1 },
      }));
      return;
    }
    const threats = winningMoves(board, other(board.turn));
    if (threats.length > 1) {
      current.solved = -1;
      current.proof = threats[0];
      current.needsDefensePolicy = true;
      current.edges = threats.map(square => edge(square, 1 / threats.length));
    } else if (!this.proveForcingWin(current, threats, attacks) && threats.length) {
      current.edges = [edge(threats[0], 1)];
    }
  }

  private pick(current: SearchNode, opening?: ReadonlySet<number>) {
    let best: Edge | undefined;
    let highest = -Infinity;
    const exploration = 1.55 * Math.sqrt(1 + current.visits);
    const edges = current.edges ?? [];
    const candidates = opening ? edges.filter(candidate => opening.has(candidate.square)) : edges;
    const mass = opening ? candidates.reduce((total, candidate) => total + candidate.prior, 0) : 1;
    for (const candidate of candidates) {
      if (candidate.child?.waiting) continue;
      const q = candidate.visits || candidate.child?.solved !== undefined ? score(candidate) : current.value;
      const prior = mass > 0 ? candidate.prior / mass : 1 / candidates.length;
      const priority = q + exploration * prior / (1 + candidate.visits + candidate.pending) - .3 * candidate.pending;
      if (priority > highest) { highest = priority; best = candidate; }
    }
    return best;
  }

  private backup(path: Path, value: number, reserved: boolean) {
    for (let i = path.length - 1; i >= 0; i--) {
      const [parent, move] = path[i];
      const child = move.child!;
      value = -(child.solved ?? value);
      if (reserved) move.pending--;
      move.visits++;
      parent.visits++;
      move.sum += value;
      if (child.solved === -1) {
        parent.solved = 1;
        parent.proof = move.square;
      } else if (child.solved !== undefined && parent.edges!.every(e => e.child?.solved !== undefined)) {
        const best = parent.edges!.reduce((a, b) => score(a) >= score(b) ? a : b);
        parent.solved = score(best);
        parent.proof = best.square;
      }
      value = parent.solved ?? value;
    }
  }

  private result(start: number, opening?: ReadonlySet<number>, allCandidates = false, includePolicy = false): SearchInfo {
    const root = this.root;
    const candidates = ranked(root);
    const eligible = opening && root.solved === undefined
      ? candidates.filter(candidate => opening.has(candidate.square)) : candidates;
    const visible = allCandidates ? eligible.filter(candidate => candidate.visits > 0 || root.solved === -1 ||
      candidate.square === root.proof || candidate.child?.solved !== undefined) : eligible.slice(0, 8);
    const moves = visible.map(candidate => {
      const line = [candidate.square];
      let current = candidate.child;
      while (current && line.length < 8) {
        const next = ranked(current)[0];
        if (!next || (!next.visits && current.proof !== next.square)) break;
        line.push(next.square);
        current = next.child;
      }
      const proof = root.solved === -1 ? -1 : candidate.square === root.proof ? root.solved : undefined;
      return { square: candidate.square, visits: candidate.visits, value: proof ?? score(candidate),
        line, exact: proof !== undefined || candidate.child?.solved !== undefined };
    });
    const policy = includePolicy && root.solved === undefined ? eligible
      .filter(candidate => candidate.prior > 0 && candidate.child?.solved !== 1)
      .sort((a, b) => b.prior - a.prior).slice(0, 12)
      .map(({ square, prior }) => ({ square, prior })) : undefined;
    const recommended = moves[0];
    return { best: root.proof ?? recommended?.square ?? null, moves, policy, solved: root.solved !== undefined,
      value: root.solved ?? (recommended && (recommended.visits || recommended.exact) ? recommended.value : root.value), visits: root.visits,
      elapsedMs: performance.now() - start };
  }

  async run(options: SearchOptions, stopped = () => false, progress?: (info: SearchInfo) => void) {
    const start = performance.now();
    let used = 0;
    let lastProgress = -Infinity;
    let lastYield = start;
    const batch = Math.max(1, options.batch ?? 8);
    const root = this.root, board = root.board;
    const visitLimit = options.rootVisitLimit ?? Infinity;
    if (root.edges && root.solved === undefined && !root.checkedRootTactics && !stopped()) {
      root.checkedRootTactics = true;
      this.proveForcingWin(root, winningMoves(board, other(board.turn)), 6);
    }
    // Keep all legal root edges for proof propagation while limiting human-game opening choices.
    const opening = options.localOpening && board.turn === 2 && board.moves.length <= 3
      ? whiteOpeningCandidates(board) : undefined;
    while (used < options.sims && this.root.visits < visitLimit && !stopped() &&
      (!used || performance.now() - start < options.timeMs)) {
      if (this.root.solved !== undefined) break;
      const queue: { leaf: SearchNode; path: Path }[] = [];
      let queuedVisits = 0;
      for (let i = 0; i < batch && used < options.sims && this.root.solved === undefined &&
        this.root.visits + queuedVisits < visitLimit; i++) {
        let leaf = this.root;
        const path: Path = [];
        while (true) {
          if (!leaf.edges && !leaf.waiting) this.tactics(leaf, path.length ? 1 : 6);
          if (leaf.solved !== undefined || leaf.waiting || !leaf.edges) break;
          const move = this.pick(leaf, path.length ? undefined : opening);
          if (!move) break;
          if (!move.child) move.child = node(play(leaf.board, move.square)!);
          path.push([leaf, move]);
          leaf = move.child;
        }
        if (leaf.solved !== undefined) {
          if (!path.length) break;
          this.backup(path, leaf.solved, false);
          used++;
        } else if (!leaf.edges && !leaf.waiting) {
          for (const [, move] of path) move.pending++;
          leaf.waiting = true;
          queue.push({ leaf, path });
          if (path.length) queuedVisits++;
          used++;
        } else {
          break;
        }
      }
      if (queue.length) {
        let completed = 0;
        try {
          const evaluation = await this.evaluate(queue.map(item => item.leaf.board));
          queue.forEach(({ leaf, path }, i) => {
            const { policy, value } = evaluation[i];
            leaf.value = value;
            leaf.edges = [];
            for (let square = 0; square < AREA; square++) {
              if (isLegal(leaf.board, square)) leaf.edges.push(edge(square, policy[square]));
            }
            this.backup(path, value, true);
            completed++;
          });
        } finally {
          for (const { path } of queue.slice(completed)) for (const [, move] of path) move.pending--;
          for (const { leaf } of queue) leaf.waiting = false;
        }
      }
      const now = performance.now();
      if (progress && !this.root.needsDefensePolicy && now - lastProgress >= 150 && !stopped()) {
        lastProgress = now;
        progress(this.result(start, opening, options.allCandidates));
      }
      if (this.root.solved === undefined && used < options.sims && this.root.visits < visitLimit &&
        now - start < options.timeMs && now - lastYield >= 25 && !stopped()) {
        await yieldSearch();
        lastYield = performance.now();
      }
    }
    if (root.needsDefensePolicy && !stopped()) {
      try {
        const [{ policy }] = await this.evaluate([root.board]);
        if (!stopped()) {
          const defenses = root.edges!;
          for (const defense of defenses) defense.prior = policy[defense.square];
          root.proof = defenses.reduce((best, defense) => defense.prior > best.prior ? defense : best).square;
          root.needsDefensePolicy = false;
        }
      } catch {
        // The tactical check already supplied a playable block.
      }
    }
    return this.result(start, opening, options.allCandidates, options.includePolicy);
  }
}
