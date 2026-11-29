import {
  ACTIONS, ANCHORS, HORIZONTAL, INPUT_SIZE, SQUARES, VERTICAL,
  canonicalAction, isValidAction, isWall, other, sideIndex, verticalFlip, type Action, type Player,
} from './actions';

export interface Position {
  pawns: readonly [number, number];
  stock: readonly [number, number];
  h: Uint8Array;
  v: Uint8Array;
  turn: Player;
  winner: Player | null;
  moves: readonly Action[];
  wallKey: string;
}

interface Topology {
  adjacency: Uint8Array;
  goals: readonly [Int8Array, Int8Array];
  distances?: Uint8Array;
}

export type WallStatus = 'ok' | 'overlap' | 'blocks-north' | 'blocks-south' | 'no-walls' | 'game-over';

const UP = 0, RIGHT = 1, DOWN = 2, LEFT = 3;
const neighbors = new Int8Array(SQUARES * 4);
const emptyAdjacency = new Uint8Array(SQUARES);
for (let square = 0; square < SQUARES; square++) {
  const r = Math.floor(square / 9), c = square % 9;
  const edges = [r ? square - 9 : -1, c < 8 ? square + 1 : -1, r < 8 ? square + 9 : -1, c ? square - 1 : -1];
  for (let dir = 0; dir < 4; dir++) {
    neighbors[square * 4 + dir] = edges[dir];
    if (edges[dir] >= 0) emptyAdjacency[square] |= 1 << dir;
  }
}

const walls = Array.from({ length: 2 * ANCHORS }, (_, i) => {
  const anchor = i % ANCHORS;
  const r = anchor >> 3, c = anchor & 7;
  const horizontal = i < ANCHORS;
  const first = r * 9 + c, second = first + (horizontal ? 1 : 9);
  const step = horizontal ? 1 : 8, span = horizontal ? c : r;
  return {
    anchor, horizontal, first, second, direction: horizontal ? DOWN : RIGHT,
    before: span ? anchor - step : -1, after: span < 7 ? anchor + step : -1,
  };
});
type Wall = (typeof walls)[number];

const cache = new Map<string, Topology>();

function block(edges: Uint8Array, wall: Wall) {
  const dir = wall.direction;
  const firstPeer = neighbors[wall.first * 4 + dir], secondPeer = neighbors[wall.second * 4 + dir];
  const mask = ~(1 << dir), reverse = ~(1 << ((dir + 2) & 3));
  edges[wall.first] &= mask;
  edges[wall.second] &= mask;
  edges[firstPeer] &= reverse;
  edges[secondPeer] &= reverse;
}

function fillDistances(edges: Uint8Array, distance: Int8Array, queue: Uint8Array, tail: number, stop = -1) {
  for (let head = 0; head < tail; head++) {
    const square = queue[head];
    if (square === stop) break;
    const mask = edges[square], offset = square * 4, nextDistance = distance[square] + 1;
    for (let dir = UP; dir <= LEFT; dir++) {
      if (!(mask & (1 << dir))) continue;
      const next = neighbors[offset + dir];
      if (distance[next] < 0) {
        distance[next] = nextDistance;
        queue[tail++] = next;
      }
    }
  }
}

function goalBfs(edges: Uint8Array, side: number, stop = -1) {
  const distance = new Int8Array(SQUARES).fill(-1);
  const queue = new Uint8Array(SQUARES);
  const start = side === 0 ? 72 : 0;
  for (let col = 0; col < 9; col++) {
    distance[start + col] = 0;
    queue[col] = start + col;
  }
  fillDistances(edges, distance, queue, 9, stop);
  return distance;
}

export function topology(p: Position): Topology {
  let result = cache.get(p.wallKey);
  if (result) {
    cache.delete(p.wallKey);
  } else {
    const adjacency = emptyAdjacency.slice();
    for (let a = 0; a < ANCHORS; a++) {
      if (p.h[a]) block(adjacency, walls[a]);
      if (p.v[a]) block(adjacency, walls[a + ANCHORS]);
    }
    result = { adjacency, goals: [goalBfs(adjacency, 0), goalBfs(adjacency, 1)] };
    if (cache.size === 2048) {
      const oldest = cache.keys().next();
      if (!oldest.done) cache.delete(oldest.value);
    }
  }
  cache.set(p.wallKey, result);
  return result;
}

function allDistances(t: Topology): Uint8Array {
  if (!t.distances) {
    const distances = new Uint8Array(SQUARES * SQUARES);
    const queue = new Uint8Array(SQUARES), distance = new Int8Array(SQUARES);
    for (let from = 0; from < SQUARES; from++) {
      distance.fill(-1);
      distance[from] = 0;
      queue[0] = from;
      fillDistances(t.adjacency, distance, queue, 1);
      const row = from * SQUARES;
      for (let to = 0; to < SQUARES; to++) distances[row + to] = distance[to] < 0 ? 25 : Math.min(distance[to], 24);
    }
    t.distances = distances;
  }
  return t.distances;
}

export function initial(): Position {
  return {
    pawns: [4, 76], stock: [10, 10], h: new Uint8Array(ANCHORS), v: new Uint8Array(ANCHORS),
    turn: 'north', winner: null, moves: [], wallKey: '',
  };
}

export function position(moves: readonly Action[]): Position {
  let p = initial();
  for (let i = 0; i < moves.length; i++) {
    const next = play(p, moves[i]);
    if (!next) throw new Error(String(i + 1));
    p = next;
  }
  return p;
}

function availablePawnMoves(p: Position, edges: Uint8Array): Action[] {
  const mover = sideIndex(p.turn);
  const from = p.pawns[mover], opponent = p.pawns[1 - mover], result: Action[] = [];
  for (let dir = UP; dir <= LEFT; dir++) {
    if (!(edges[from] & (1 << dir))) continue;
    const next = neighbors[from * 4 + dir];
    if (next !== opponent) {
      result.push(next);
    } else if (edges[opponent] & (1 << dir)) {
      result.push(neighbors[opponent * 4 + dir]);
    } else {
      for (const side of [(dir + 1) & 3, (dir + 3) & 3]) {
        if (edges[opponent] & (1 << side)) result.push(neighbors[opponent * 4 + side]);
      }
    }
  }
  return result;
}

export function pawnMoves(p: Position): Action[] {
  return p.winner ? [] : availablePawnMoves(p, topology(p).adjacency);
}

function fits(p: Position, wall: Wall) {
  if (p.h[wall.anchor] || p.v[wall.anchor]) return false;
  const line = wall.horizontal ? p.h : p.v;
  return !line[wall.before] && !line[wall.after];
}

function goalStep(adjacency: Uint8Array, distance: Int8Array, square: number) {
  for (let dir = UP; dir <= LEFT; dir++) {
    const next = neighbors[square * 4 + dir];
    if ((adjacency[square] & (1 << dir)) && distance[next] === distance[square] - 1) return dir;
  }
  throw new Error('No step on the goal path');
}

function pathEdges(t: Topology, side: number, start: number) {
  const path = new Uint8Array(SQUARES);
  const distance = t.goals[side];
  let current = start;
  while (distance[current] > 0) {
    const dir = goalStep(t.adjacency, distance, current);
    const next = neighbors[current * 4 + dir];
    path[current] |= 1 << dir;
    path[next] |= 1 << ((dir + 2) & 3);
    current = next;
  }
  return path;
}

function wallResult(p: Position, t: Topology, wall: Wall, north: Uint8Array, south: Uint8Array): WallStatus {
  if (!fits(p, wall)) return 'overlap';
  const mask = 1 << wall.direction;
  const checkNorth = (north[wall.first] | north[wall.second]) & mask;
  const checkSouth = (south[wall.first] | south[wall.second]) & mask;
  if (!checkNorth && !checkSouth) return 'ok';
  const edges = t.adjacency.slice();
  block(edges, wall);
  if (checkNorth && goalBfs(edges, 0, p.pawns[0])[p.pawns[0]] < 0) return 'blocks-north';
  if (checkSouth && goalBfs(edges, 1, p.pawns[1])[p.pawns[1]] < 0) return 'blocks-south';
  return 'ok';
}

export function wallStatus(p: Position, a: Action): WallStatus {
  if (p.winner) return 'game-over';
  if (!p.stock[sideIndex(p.turn)]) return 'no-walls';
  if (!isWall(a) || !isValidAction(a)) return 'overlap';
  const t = topology(p);
  return wallResult(p, t, walls[a - HORIZONTAL], pathEdges(t, 0, p.pawns[0]), pathEdges(t, 1, p.pawns[1]));
}

export function legalActions(p: Position): Action[] {
  if (p.winner) return [];
  const t = topology(p);
  const legal = availablePawnMoves(p, t.adjacency).sort((a, b) => a - b);
  if (!p.stock[sideIndex(p.turn)]) return legal;
  const north = pathEdges(t, 0, p.pawns[0]), south = pathEdges(t, 1, p.pawns[1]);
  for (let a = HORIZONTAL; a < ACTIONS; a++) {
    if (wallResult(p, t, walls[a - HORIZONTAL], north, south) === 'ok') legal.push(a);
  }
  return legal;
}

export function play(p: Position, a: Action): Position | null {
  if (p.winner || !isValidAction(a)) return null;
  const allowed = isWall(a) ? wallStatus(p, a) === 'ok' : pawnMoves(p).includes(a);
  return allowed ? playLegal(p, a) : null;
}

export function playLegal(p: Position, a: Action): Position {
  const mover = sideIndex(p.turn);
  const turn = other(p.turn);
  const moves = [...p.moves, a];
  if (!isWall(a)) {
    const pawns: [number, number] = [...p.pawns];
    pawns[mover] = a;
    const winner = Math.floor(a / 9) === (mover === 0 ? 8 : 0) ? p.turn : null;
    return { ...p, pawns, turn, moves, winner };
  }
  const wall = walls[a - HORIZONTAL];
  const h = wall.horizontal ? p.h.slice() : p.h, v = wall.horizontal ? p.v : p.v.slice();
  (wall.horizontal ? h : v)[wall.anchor] = 1;
  const stock: [number, number] = [...p.stock];
  stock[mover]--;
  const layout: number[] = [];
  for (let i = 0; i < ANCHORS; i++) if (h[i]) layout.push(i + HORIZONTAL);
  for (let i = 0; i < ANCHORS; i++) if (v[i]) layout.push(i + VERTICAL);
  return { ...p, stock, h, v, turn, moves, wallKey: layout.join(',') };
}

export function goalDistance(p: Position, player: Player): number {
  const side = sideIndex(player);
  return topology(p).goals[side][p.pawns[side]];
}

export function shortestPath(p: Position, player: Player): number[] {
  const t = topology(p);
  const side = sideIndex(player), distance = t.goals[side], path = [];
  let square = p.pawns[side];
  while (distance[square] > 0) {
    square = neighbors[square * 4 + goalStep(t.adjacency, distance, square)];
    path.push(square);
  }
  return path;
}

export function canonicalLegal(p: Position, actions: readonly Action[]): Int32Array {
  return Int32Array.from(actions, a => canonicalAction(a, p.turn));
}

export function encode(positions: readonly Position[]): Float32Array {
  const states = new Float32Array(positions.length * INPUT_SIZE);
  for (let i = 0; i < positions.length; i++) {
    const p = positions[i], t = topology(p), distance = allDistances(t);
    const base = i * INPUT_SIZE, mover = sideIndex(p.turn), flip = mover === 0;
    const view = flip ? verticalFlip : (x: number) => x;
    states[base + view(p.pawns[mover])] = 1;
    states[base + 81 + view(p.pawns[1 - mover])] = 1;
    states[base + 648] = p.stock[mover] / 10;
    states[base + 649] = p.stock[1 - mover] / 10;
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
      const src = (flip ? 7 - r : r) * 8 + c, target = base + r * 9 + c;
      states[target + 162] = p.h[src];
      states[target + 243] = p.v[src];
    }
    for (let sq = 0; sq < SQUARES; sq++) {
      const src = view(sq), edge = t.adjacency[src], target = base + sq;
      states[target + 324] = (edge >> (flip ? UP : DOWN)) & 1;
      states[target + 405] = (edge >> RIGHT) & 1;
      const own = t.goals[mover][src], opp = t.goals[1 - mover][src];
      states[target + 486] = own < 0 ? -1 : own / 80;
      states[target + 567] = opp < 0 ? -1 : opp / 80;
      if (flip) {
        const row = src * SQUARES, out = base + 650 + sq * SQUARES;
        for (let k = 0; k < 9; k++) {
          const from = row + (8 - k) * 9;
          for (let j = 0; j < 9; j++) states[out + k * 9 + j] = distance[from + j];
        }
      }
    }
    if (!flip) states.set(distance, base + 650);
  }
  return states;
}
