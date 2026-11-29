// PUCT Monte-Carlo tree search with batched neural evaluations and exact endgame leaves.
import { flipH, flipL, flips, legalMoves, movesH, movesL, popcount, squares } from "./board";
import { emptiesOf, solve, solveBest, solveMoves, Timeout } from "./solver";

export const PASS = 64;

export interface Evaluation {
  policy: Float32Array; // 64 probabilities over squares (legal only)
  value: number;        // W - L expectation, side to move
  score: number;        // predicted final disc difference, side to move (discs)
}
export type Evaluator = (positions: Pos4[]) => Promise<Evaluation[]>;
export type Pos4 = [number, number, number, number];

class Node {
  moves: number[] = [];
  priors: number[] = [];
  children: (Node | null)[] = [];
  N = 0;         // visits
  W = 0;         // summed value, from the perspective of the player who moved INTO this node
  S = 0;         // summed score, same perspective
  virtual = 0;
  expanded = false;
  terminal = false;
  exact: number | null = null; // exact disc score from this node's side to move
  netValue = 0;
  netScore = 0;
  pl: number; ph: number; ol: number; oh: number;
  constructor(pl: number, ph: number, ol: number, oh: number) { this.pl = pl; this.ph = ph; this.ol = ol; this.oh = oh; }
}

function child(n: Node, sq: number): Node {
  if (sq === PASS) return new Node(n.ol, n.oh, n.pl, n.ph);
  flips(n.pl, n.ph, n.ol, n.oh, sq);
  let nl = n.pl | flipL, nh = n.ph | flipH;
  if (sq < 32) nl |= 1 << sq; else nh |= 1 << (sq - 32);
  return new Node(n.ol & ~flipL, n.oh & ~flipH, nl, nh);
}

export interface MoveStat {
  sq: number; visits: number; q: number; score: number; prior: number; exact?: number; pv?: number[];
}
export interface SearchInfo {
  moves: MoveStat[];
  value: number;   // root W-L expectation for the side to move
  score: number;   // root expected disc difference for the side to move
  best: number;
  pv: number[];
  sims: number;
  exact: boolean;
  elapsedMs: number;
  rootVisits: number;
}

export interface SearchOptions {
  sims: number;
  timeMs: number;
  batch: number;
  cpuct: number;
  exactLeaf: number;
  exactRoot: number;
  exactRootMs: number;
  exactAll?: boolean; // solve the outcome of each root move
  solveRoot?: (pos: Pos4, all: boolean, timeMs: number) => Promise<Map<number, number>>;
  onProgress?: (info: SearchInfo) => void;
  shouldStop?: () => boolean;
}

// Yield to the event loop (macrotask) so the worker can receive stop / new-search messages.
const channel = typeof MessageChannel !== "undefined" ? new MessageChannel() : null;
const yieldMacrotask = () => new Promise<void>((resolve) => {
  if (!channel) { setTimeout(resolve, 0); return; }
  channel.port1.onmessage = () => resolve();
  channel.port2.postMessage(0);
});

const nodeValue = (sign: number) => (sign > 0 ? 1 : sign < 0 ? -1 : 0);

export class MCTS {
  root: Node;
  private evaluate: Evaluator;
  constructor(pos: Pos4, evaluate: Evaluator) {
    this.evaluate = evaluate;
    this.root = new Node(...pos);
  }

  /** Reuse a subtree (up to two plies deep) whose position equals pos; otherwise start fresh. */
  reroot(pos: Pos4) {
    const same = (n: Node) => n.pl === pos[0] && n.ph === pos[1] && n.ol === pos[2] && n.oh === pos[3];
    let frontier: Node[] = [this.root];
    for (let depth = 0; depth < 4; depth++) {
      const hit = frontier.find(same);
      if (hit) { this.root = hit; return; }
      frontier = frontier.flatMap((n) => n.children.filter((c): c is Node => c !== null));
    }
    this.root = new Node(...pos);
  }

  private prepare(n: Node): boolean {
    // Sets moves; returns true if the node is terminal.
    legalMoves(n.pl, n.ph, n.ol, n.oh);
    let ms = squares(movesL, movesH);
    if (!ms.length) {
      legalMoves(n.ol, n.oh, n.pl, n.ph);
      if (!(movesL | movesH)) {
        n.terminal = true;
        n.exact = popcount(n.pl) + popcount(n.ph) - popcount(n.ol) - popcount(n.oh);
        return true;
      }
      ms = [PASS];
    }
    n.moves = ms;
    n.children = ms.map(() => null);
    n.priors = ms.map(() => 1 / ms.length);
    return false;
  }

  private select(n: Node, cpuct: number): number {
    const sqrtN = Math.sqrt(Math.max(1, n.N + n.virtual));
    // First-play urgency: parent's value minus a reduction.
    const parentQ = n.N > 0 ? -n.W / n.N : 0;
    const fpu = parentQ - 0.2;
    let best = 0, bestU = -Infinity;
    for (let i = 0; i < n.moves.length; i++) {
      const c = n.children[i];
      let q = fpu, nv = 0;
      if (c) {
        nv = c.N + c.virtual;
        q = nv > 0 ? (c.W - c.virtual) / nv : fpu;
        if (c.exact !== null) q = -nodeValue(c.exact);
      }
      const u = q + cpuct * n.priors[i] * sqrtN / (1 + nv);
      if (u > bestU) { bestU = u; best = i; }
    }
    return best;
  }

  async run(opt: SearchOptions): Promise<SearchInfo> {
    const root = this.root;
    const t0 = performance.now();
    const elapsed = () => performance.now() - t0;
    const remaining = () => opt.timeMs - elapsed();
    const e = emptiesOf(root.pl, root.ph, root.ol, root.oh);
    if (!root.expanded && !root.terminal) this.prepare(root);
    if (root.terminal) return this.info(true, 0, elapsed());
    const reserve = Math.min(300, opt.timeMs * 0.15);
    const exactMs = Math.min(opt.exactRootMs, remaining() - reserve);
    if (e <= opt.exactRoot && root.moves[0] !== PASS && exactMs > 0 && !opt.shouldStop?.()) {
      try {
        const all = opt.exactAll || e <= 14;
        if (opt.solveRoot || all) {
          const pos: Pos4 = [root.pl, root.ph, root.ol, root.oh];
          const vals = opt.solveRoot
            ? await opt.solveRoot(pos, all, exactMs)
            : solveMoves(...pos, exactMs, opt.shouldStop);
          const variationBudget = opt.exactAll ? (opt.solveRoot ? 25 : 300) : 0;
          const variationDeadline = Math.min(t0 + exactMs, performance.now() + variationBudget);
          return this.exactInfo(vals, t0, variationDeadline, opt.shouldStop);
        }
        const best = solveBest(root.pl, root.ph, root.ol, root.oh, exactMs, opt.shouldStop);
        return this.exactInfo(new Map([[best.move, best.score]]), t0, 0, opt.shouldStop);
      } catch (err) {
        if (!(err instanceof Timeout)) throw err;
      }
    }
    let sims = 0, lastReport = t0, lastYield = t0;
    while (sims < opt.sims && remaining() > 0) {
      if (performance.now() - lastYield > 25) { await yieldMacrotask(); lastYield = performance.now(); }
      if (opt.shouldStop?.()) break;
      const leaves: { path: Node[]; leaf: Node }[] = [];
      const want = Math.min(opt.batch, opt.sims - sims);
      for (let k = 0; k < want && remaining() > 0 && !opt.shouldStop?.(); k++) {
        const path: Node[] = [root];
        let n = root;
        while (n.expanded && !n.terminal && n.exact === null) {
          const i = this.select(n, opt.cpuct);
          if (!n.children[i]) n.children[i] = child(n, n.moves[i]);
          n = n.children[i]!;
          path.push(n);
        }
        for (const p of path) p.virtual++;
        if (!n.expanded && !n.terminal && n.exact === null) {
          if (this.prepare(n)) { /* terminal */ }
          else if (emptiesOf(n.pl, n.ph, n.ol, n.oh) <= opt.exactLeaf) {
            try {
              n.exact = solve(n.pl, n.ph, n.ol, n.oh, -64, 64, remaining(), opt.shouldStop);
            } catch (err) {
              if (!(err instanceof Timeout)) throw err;
            }
          }
        }
        if (n.terminal || n.exact !== null) {
          this.backup(path, nodeValue(n.exact!), n.exact!);
          sims++;
          continue;
        }
        if (leaves.some((l) => l.leaf === n)) { // collision: undo virtual loss and stop batching
          for (const p of path) p.virtual--;
          break;
        }
        leaves.push({ path, leaf: n });
      }
      if (leaves.length) {
        let evals: Evaluation[];
        try {
          evals = await this.evaluate(leaves.map(({ leaf }) => [leaf.pl, leaf.ph, leaf.ol, leaf.oh]));
        } catch (error) {
          for (const { path } of leaves) for (const node of path) node.virtual--;
          throw error;
        }
        leaves.forEach(({ path, leaf }, j) => {
          const ev = evals[j];
          if (leaf.moves[0] === PASS) leaf.priors = [1];
          else {
            let total = 0;
            leaf.priors = leaf.moves.map((m) => { const p = ev.policy[m] + 1e-6; total += p; return p; });
            leaf.priors = leaf.priors.map((p) => p / total);
          }
          leaf.netValue = ev.value; leaf.netScore = ev.score;
          leaf.expanded = true;
          this.backup(path, ev.value, ev.score);
          sims++;
        });
      }
      if (opt.onProgress && performance.now() - lastReport > 150) {
        lastReport = performance.now();
        opt.onProgress(this.info(false, sims, elapsed()));
      }
    }
    return this.info(false, sims, elapsed());
  }

  // value/score are from the leaf's side to move.
  private backup(path: Node[], value: number, score: number) {
    let v = -value, s = -score; // perspective of the player who moved into the leaf
    for (let i = path.length - 1; i >= 0; i--) {
      const n = path[i];
      n.virtual--;
      n.N++; n.W += v; n.S += s;
      v = -v; s = -s;
    }
  }

  private exactInfo(values: Map<number, number>, started: number, deadline: number, shouldStop?: () => boolean): SearchInfo {
    const moves: MoveStat[] = [...values]
      .sort((a, b) => b[1] - a[1])
      .map(([sq, score]) => ({
        sq, visits: 0, q: nodeValue(score), score, prior: 0, exact: score,
        pv: this.exactVariation(sq, deadline, shouldStop),
      }));
    const best = moves[0];
    return { moves, value: best.q, score: best.score, best: best.sq, pv: best.pv!, sims: 0, exact: true,
      elapsedMs: performance.now() - started, rootVisits: this.root.N };
  }

  private exactVariation(square: number, deadline: number, shouldStop?: () => boolean): number[] {
    const pv = [square];
    let position = this.root;
    for (let next = square, placements = 1; placements < 6 && performance.now() < deadline && !shouldStop?.();) {
      position = child(position, next);
      if (this.prepare(position)) break;
      if (position.moves[0] === PASS) {
        next = PASS;
      } else {
        try {
          const { pl, ph, ol, oh } = position;
          next = solveBest(pl, ph, ol, oh, deadline - performance.now(), shouldStop).move;
          placements++;
        } catch (err) {
          if (!(err instanceof Timeout)) throw err;
          break;
        }
      }
      pv.push(next);
    }
    return pv;
  }

  info(exact: boolean, sims = 0, elapsedMs = 0): SearchInfo {
    const r = this.root;
    if (r.terminal) return { moves: [], value: nodeValue(r.exact!), score: r.exact!, best: -1, pv: [], sims, exact: true, elapsedMs, rootVisits: r.N };
    const moves: MoveStat[] = r.moves.map((sq, i) => {
      const c = r.children[i];
      const n = c?.N ?? 0;
      return { sq, visits: n, q: c && c.exact !== null ? -nodeValue(c.exact) : n ? c!.W / n : NaN,
        score: c && c.exact !== null ? -c.exact : n ? c!.S / n : NaN, prior: r.priors[i],
        exact: c && c.exact !== null ? -c.exact : undefined, pv: [sq, ...this.variation(c, 11)] };
    });
    let best = 0;
    moves.forEach((m, i) => {
      const b = moves[best];
      if (m.visits > b.visits || (m.visits === b.visits && m.prior > b.prior)) best = i;
    });
    return {
      moves, best: moves[best]?.sq ?? -1, pv: moves[best]?.pv ?? [], sims, exact, elapsedMs, rootVisits: r.N,
      value: r.N ? -r.W / r.N : r.netValue, score: r.N ? -r.S / r.N : r.netScore,
    };
  }

  private variation(start: Node | null, depth: number): number[] {
    const pv: number[] = [];
    let n = start;
    while (n && n.moves.length && pv.length < depth) {
      let bi = -1, bn = 0;
      n.children.forEach((c, i) => { if (c && c.N > bn) { bn = c.N; bi = i; } });
      if (bi < 0) break;
      pv.push(n.moves[bi]);
      n = n.children[bi];
    }
    return pv;
  }
}
