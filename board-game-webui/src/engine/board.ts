// 8x8 Othello bitboards as pairs of 32-bit halves (square = row * 8 + col, A1 = 0, H8 = 63).
// Positions are relative to the side to move: (pl, ph) own discs, (ol, oh) opponent discs.

export interface Pos {
  pl: number; ph: number; ol: number; oh: number;
}

export const BLACK = 1;
export const WHITE = -1;

export interface Game {
  black: [number, number];
  white: [number, number];
  toPlay: number; // BLACK or WHITE
}

let rl = 0, rh = 0; // scratch results of the shift helpers

const NOT_A = 0xfefefefe | 0; // excludes column 0 (A)
const NOT_H = 0x7f7f7f7f | 0; // excludes column 7 (H)
const ALL = -1;

// [shift, left?, mask after shift]
const DIRS: Array<[number, boolean, number]> = [
  [1, true, NOT_A], [8, true, ALL], [9, true, NOT_A], [7, true, NOT_H],
  [1, false, NOT_H], [8, false, ALL], [9, false, NOT_H], [7, false, NOT_A],
];

function shift(l: number, h: number, n: number, left: boolean) {
  if (left) { rh = (h << n) | (l >>> (32 - n)); rl = l << n; }
  else { rl = (l >>> n) | (h << (32 - n)); rh = h >>> n; }
}

export let movesL = 0, movesH = 0;

/** Legal moves of the side to move, written to movesL / movesH. */
export function legalMoves(pl: number, ph: number, ol: number, oh: number): void {
  const el = ~(pl | ol), eh = ~(ph | oh);
  let ml = 0, mh = 0;
  for (let d = 0; d < 8; d++) {
    const [n, left, mask] = DIRS[d];
    const oml = ol & mask, omh = oh & mask;
    shift(pl, ph, n, left);
    let tl = rl & oml, th = rh & omh;
    for (let k = 0; k < 5; k++) {
      shift(tl, th, n, left);
      tl |= rl & oml; th |= rh & omh;
    }
    shift(tl, th, n, left);
    ml |= rl & mask & el; mh |= rh & mask & eh;
  }
  movesL = ml; movesH = mh;
}

export function popcount(x: number): number {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

export function bit(l: number, h: number, sq: number): number {
  return sq < 32 ? (l >>> sq) & 1 : (h >>> (sq - 32)) & 1;
}

// Rays from every square in the 8 directions, as square lists.
const RAYS: number[][][] = [];
for (let sq = 0; sq < 64; sq++) {
  const r0 = sq >> 3, c0 = sq & 7, rays: number[][] = [];
  for (const [dr, dc] of [[0, 1], [1, 0], [1, 1], [1, -1], [0, -1], [-1, 0], [-1, -1], [-1, 1]]) {
    const ray: number[] = [];
    for (let r = r0 + dr, c = c0 + dc; r >= 0 && r < 8 && c >= 0 && c < 8; r += dr, c += dc) ray.push(r * 8 + c);
    if (ray.length >= 2) rays.push(ray);
  }
  RAYS.push(rays);
}

export let flipL = 0, flipH = 0;

/** Discs flipped by the side to move playing sq (written to flipL / flipH). */
export function flips(pl: number, ph: number, ol: number, oh: number, sq: number): void {
  let fl = 0, fh = 0;
  const rays = RAYS[sq];
  for (let d = 0; d < rays.length; d++) {
    const ray = rays[d];
    let k = 0;
    while (k < ray.length && bit(ol, oh, ray[k])) k++;
    if (k > 0 && k < ray.length && bit(pl, ph, ray[k])) {
      for (let j = 0; j < k; j++) {
        const s = ray[j];
        if (s < 32) fl |= 1 << s; else fh |= 1 << (s - 32);
      }
    }
  }
  flipL = fl; flipH = fh;
}

/** Iterate set bits: returns squares of a 64-bit mask. */
export function squares(l: number, h: number): number[] {
  const out: number[] = [];
  while (l) { const b = l & -l; out.push(31 - Math.clz32(b)); l ^= b; }
  while (h) { const b = h & -h; out.push(63 - Math.clz32(b)); h ^= b; }
  return out;
}

export function initialGame(): Game {
  // White D4 (27), E5 (36); black E4 (28), D5 (35). Black moves first.
  return { black: [(1 << 28), 1 << (35 - 32)], white: [(1 << 27), 1 << (36 - 32)], toPlay: BLACK };
}

export function relative(g: Game): Pos {
  const [own, opp] = g.toPlay === BLACK ? [g.black, g.white] : [g.white, g.black];
  return { pl: own[0], ph: own[1], ol: opp[0], oh: opp[1] };
}

export function gameLegal(g: Game): number[] {
  const p = relative(g);
  legalMoves(p.pl, p.ph, p.ol, p.oh);
  return squares(movesL, movesH);
}

export function counts(g: Game): [number, number] {
  return [popcount(g.black[0]) + popcount(g.black[1]), popcount(g.white[0]) + popcount(g.white[1])];
}

export function isTerminal(g: Game): boolean {
  const p = relative(g);
  legalMoves(p.pl, p.ph, p.ol, p.oh);
  if (movesL | movesH) return false;
  legalMoves(p.ol, p.oh, p.pl, p.ph);
  return !(movesL | movesH);
}

/** Play sq for the side to move; handles the forced pass of the opponent. Returns flipped squares. */
export function play(g: Game, sq: number): { game: Game; flipped: number[]; passed: boolean } {
  const p = relative(g);
  flips(p.pl, p.ph, p.ol, p.oh, sq);
  if (!(flipL | flipH) || bit(p.pl | p.ol, p.ph | p.oh, sq)) throw new Error(`illegal move ${sq}`);
  const fl = flipL, fh = flipH;
  let nl = p.pl | fl, nh = p.ph | fh;
  if (sq < 32) nl |= 1 << sq; else nh |= 1 << (sq - 32);
  const own: [number, number] = [nl, nh];
  const opp: [number, number] = [p.ol & ~fl, p.oh & ~fh];
  const next: Game = g.toPlay === BLACK
    ? { black: own, white: opp, toPlay: WHITE } : { black: opp, white: own, toPlay: BLACK };
  let passed = false;
  const q = relative(next);
  legalMoves(q.pl, q.ph, q.ol, q.oh);
  if (!(movesL | movesH)) {
    legalMoves(q.ol, q.oh, q.pl, q.ph);
    if (movesL | movesH) { next.toPlay = -next.toPlay; passed = true; }
  }
  return { game: next, flipped: squares(fl, fh), passed };
}

export function cell(g: Game, sq: number): number {
  if (bit(g.black[0], g.black[1], sq)) return BLACK;
  if (bit(g.white[0], g.white[1], sq)) return WHITE;
  return 0;
}

export const squareName = (sq: number) => (sq === 64 ? "弃权" : "abcdefgh"[sq & 7] + String((sq >> 3) + 1));
