import { actionIndex, INPUT_SIZE, moveFrom, moveTo, packMove, SQUARES, type Move, type Square } from './actions';

export { parseIccs, squareName, type Move, type Square } from './actions';
export type Side = 'red' | 'black';
export const START_FEN = 'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1';
export const PIECES = '.RACPNBKracpnbk';
type Cause = 'mate' | 'stalemate' | 'perpetual_check' | 'perpetual_chase' | 'repetition' | 'material' | 'no_capture';
export interface Outcome { winner: Side | null; cause: Cause }

type Color = 0 | 1;
type Jump = readonly [target: Square, blocker: Square];
const ROOK = 1, ADVISOR = 2, CANNON = 3, SOLDIER = 4, HORSE = 5, ELEPHANT = 6, GENERAL = 7;
const kind = (piece: number) => piece > 7 ? piece - 7 : piece;
const color = (piece: number): Color => piece > 7 ? 1 : 0;
const colorOf = (side: Side): Color => side === 'red' ? 0 : 1;
const sideOf = (side: Color): Side => side === 0 ? 'red' : 'black';
const other = (side: Color): Color => side === 0 ? 1 : 0;
const onBoard = (file: number, rank: number) => file >= 0 && file < 9 && rank >= 0 && rank < 10;
const at = (file: number, rank: number) => rank * 9 + file;
const palace = (file: number, rank: number, side: Color) =>
  file >= 3 && file <= 5 && (side === 0 ? rank <= 2 : rank >= 7);
const crossed = (rank: number, side: Color) => side === 0 ? rank >= 5 : rank <= 4;
const orthogonal = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const diagonal = [[1, 1], [-1, 1], [1, -1], [-1, -1]];
const squares = Array.from({ length: SQUARES }, (_, square) => square);

const rays = squares.map(square => orthogonal.map(([dx, dy]) => {
  const line = [];
  for (let file = square % 9 + dx, rank = Math.floor(square / 9) + dy;
    onBoard(file, rank); file += dx, rank += dy) line.push(at(file, rank));
  return line;
}));

const horse = squares.map(square => {
  const jumps: Jump[] = [];
  const file = square % 9, rank = Math.floor(square / 9);
  for (const [dx, dy] of diagonal) {
    if (onBoard(file + 2 * dx, rank + dy)) jumps.push([at(file + 2 * dx, rank + dy), at(file + dx, rank)]);
    if (onBoard(file + dx, rank + 2 * dy)) jumps.push([at(file + dx, rank + 2 * dy), at(file, rank + dy)]);
  }
  return jumps;
});
const horseOrigins: Jump[][] = squares.map(() => []);
for (const from of squares) {
  for (const [to, leg] of horse[from]) horseOrigins[to].push([from, leg]);
}

const colors: readonly Color[] = [0, 1];
const elephant = colors.map(side => squares.map(square => {
  const jumps: Jump[] = [];
  const file = square % 9, rank = Math.floor(square / 9);
  for (const [dx, dy] of diagonal) {
    const x = file + 2 * dx, y = rank + 2 * dy;
    if (onBoard(x, y) && !crossed(y, side)) jumps.push([at(x, y), at(file + dx, rank + dy)]);
  }
  return jumps;
}));
const palaceSteps = (directions: number[][]) => colors.map(side => squares.map(square => {
  const file = square % 9, rank = Math.floor(square / 9);
  return directions.map(([dx, dy]) => [file + dx, rank + dy])
    .filter(([x, y]) => onBoard(x, y) && palace(x, y, side)).map(([x, y]) => at(x, y));
}));
const advisor = palaceSteps(diagonal);
const general = palaceSteps(orthogonal);
const soldier = colors.map(side => squares.map(square => {
  const targets = [];
  const file = square % 9, rank = Math.floor(square / 9);
  const forward = rank + (side === 0 ? 1 : -1);
  if (onBoard(file, forward)) targets.push(at(file, forward));
  if (crossed(rank, side)) {
    if (file > 0) targets.push(square - 1);
    if (file < 8) targets.push(square + 1);
  }
  return targets;
}));
const soldierOrigins: Square[][][] = colors.map(() => squares.map(() => []));
for (const side of colors) {
  for (const from of squares) for (const to of soldier[side][from]) soldierOrigins[side][to].push(from);
}

function attacked(cells: Uint8Array, square: Square, attacker: Color): boolean {
  const offset = attacker * 7;
  const lines = rays[square];
  for (let direction = 0; direction < 4; direction++) {
    let screened = false;
    for (const target of lines[direction]) {
      const piece = cells[target];
      if (!piece) continue;
      if (screened) {
        if (piece === offset + CANNON) return true;
        break;
      }
      if (piece === offset + ROOK || (direction >= 2 && piece === offset + GENERAL)) return true;
      screened = true;
    }
  }
  for (const [from, leg] of horseOrigins[square]) {
    if (cells[from] === offset + HORSE && !cells[leg]) return true;
  }
  for (const from of soldierOrigins[attacker][square]) {
    if (cells[from] === offset + SOLDIER) return true;
  }
  // Advisors and elephants cannot reach the opposite palace.
  return false;
}

function generate(cells: Uint8Array, side: Color, king: Square, capturesOnly = false): Move[] {
  const moves: Move[] = [];
  const enemy = other(side);
  const record = (from: Square, to: Square, piece: number, captured: number) => {
    if ((capturesOnly && !captured) || (captured && (color(captured) === side || kind(captured) === GENERAL))) return;
    cells[to] = piece;
    cells[from] = 0;
    const safe = !attacked(cells, kind(piece) === GENERAL ? to : king, enemy);
    cells[from] = piece;
    cells[to] = captured;
    if (safe) moves.push(packMove(from, to));
  };

  for (let from = 0; from < SQUARES; from++) {
    const piece = cells[from];
    if (!piece || color(piece) !== side) continue;
    const type = kind(piece);
    if (type === ROOK || type === CANNON) {
      for (const line of rays[from]) {
        let screened = false;
        for (const to of line) {
          const target = cells[to];
          if (type === ROOK) {
            record(from, to, piece, target);
            if (target) break;
          } else if (screened) {
            if (target) {
              record(from, to, piece, target);
              break;
            }
          } else if (target) {
            screened = true;
          } else if (!capturesOnly) {
            record(from, to, piece, 0);
          }
        }
      }
    } else if (type === HORSE || type === ELEPHANT) {
      const jumps = type === HORSE ? horse[from] : elephant[side][from];
      for (const [to, blocker] of jumps) if (!cells[blocker]) record(from, to, piece, cells[to]);
    } else {
      const targets = type === SOLDIER ? soldier[side][from] : type === ADVISOR ? advisor[side][from] : general[side][from];
      for (const to of targets) record(from, to, piece, cells[to]);
    }
  }
  return moves;
}

let seed = 0x85ebca6b;
const emptyIdentity = SQUARES;
const hashKeys = squares.map(() => Array.from({ length: SQUARES + 1 }, (_, identity) => {
  seed ^= seed << 13;
  seed ^= seed >>> 17;
  seed ^= seed << 5;
  return identity === emptyIdentity ? 0 : seed;
}));
const emptyMoves: readonly Move[] = [];

interface Snapshot {
  readonly cells: Uint8Array;
  readonly turn: Side;
  readonly clock: number;
  readonly fullmove: number;
  readonly kings: readonly [Square, Square];
  readonly identities: Uint8Array;
  readonly hash: number;
  readonly matingMaterial: boolean;
  readonly checks: readonly [number, number];
  readonly freeCheck: boolean;
  readonly captureAge: number;
}

export class Position {
  readonly cells: Uint8Array;
  readonly turn: Side;
  readonly clock: number;
  readonly fullmove: number;
  readonly kings: readonly [Square, Square];
  readonly identities: Uint8Array;
  readonly hash: number;
  readonly matingMaterial: boolean;
  readonly checks: readonly [number, number];
  readonly freeCheck: boolean;
  readonly captureAge: number;
  readonly ply: number;
  readonly startFen: string;
  readonly parent: Position | null;
  readonly move: Move | null;
  readonly repeats: number;
  private repeated: Position | null = null;
  private movesCache?: Move[];
  private legalCache?: Move[];
  private outcomeCache?: Outcome | null;
  private checked?: boolean;

  constructor(state: Snapshot, parent: Position | null = null, move: Move | null = null, checked?: boolean) {
    this.cells = state.cells;
    this.turn = state.turn;
    this.clock = state.clock;
    this.fullmove = state.fullmove;
    this.kings = state.kings;
    this.identities = state.identities;
    this.hash = state.hash;
    this.matingMaterial = state.matingMaterial;
    this.checks = state.checks;
    this.freeCheck = state.freeCheck;
    this.captureAge = state.captureAge;
    this.ply = parent ? parent.ply + 1 : 0;
    this.startFen = parent?.startFen ?? toFen(state);
    this.parent = parent;
    this.move = move;
    this.checked = checked;
    // A capture is irreversible, so it also bounds the repetition lookup.
    let earlier = parent?.parent?.parent?.parent ?? null;
    for (let distance = 4; earlier && distance <= state.captureAge; distance += 2) {
      if (earlier.hash === state.hash &&
          earlier.identities.every((identity, square) => state.identities[square] === identity)) {
        this.repeated = earlier;
        break;
      }
      earlier = earlier.parent?.parent ?? null;
    }
    this.repeats = this.repeated ? this.repeated.repeats + 1 : 0;
  }

  get moves(): readonly Move[] {
    if (!this.movesCache) {
      const moves = new Array<Move>(this.ply);
      if (this.move !== null) moves[this.ply - 1] = this.move;
      for (let cursor = this.parent; cursor?.parent; cursor = cursor.parent) moves[cursor.ply - 1] = cursor.move!;
      this.movesCache = moves;
    }
    return this.movesCache;
  }

  get outcome(): Outcome | null {
    if (this.outcomeCache !== undefined) return this.outcomeCache;
    const moves = this.rawMoves();
    if (!moves.length) return this.outcomeCache = { winner: sideOf(other(colorOf(this.turn))), cause: this.inCheck() ? 'mate' : 'stalemate' };
    if (this.repeats >= 2) return this.outcomeCache = repeatOutcome(this, this.repeated!.repeated!);
    if (!this.matingMaterial) return this.outcomeCache = { winner: null, cause: 'material' };
    if (this.clock >= 120) return this.outcomeCache = { winner: null, cause: 'no_capture' };
    return this.outcomeCache = null;
  }

  inCheck(): boolean {
    const side = colorOf(this.turn);
    return this.checked ??= attacked(this.cells, this.kings[side], other(side));
  }

  rawMoves(): readonly Move[] {
    const side = colorOf(this.turn);
    return this.legalCache ??= generate(this.cells, side, this.kings[side]);
  }
}

function hasMatingMaterial(cells: Uint8Array): boolean {
  const cannons = [0, 0], advisors = [0, 0], elephants = [0, 0];
  for (const piece of cells) {
    const type = kind(piece);
    if (type === ROOK || type === HORSE || type === SOLDIER) return true;
    if (type === CANNON) cannons[color(piece)]++;
    if (type === ADVISOR) advisors[color(piece)]++;
    if (type === ELEPHANT) elephants[color(piece)]++;
  }
  return colors.some(side => cannons[side] >= 2 || (cannons[side] !== 0 &&
    (advisors[side] !== 0 || (elephants[side] !== 0 && advisors[other(side)] === 2))));
}

function parseFen(fen: string) {
  const [diagram, turn, castling, passant, clock, fullmove, extra] = fen.trim().split(/\s+/);
  const ranks = diagram.split('/');
  if (extra || (turn !== 'w' && turn !== 'b') || castling !== '-' || passant !== '-' ||
      !/^\d+$/.test(clock ?? '') || !/^\d+$/.test(fullmove ?? '') || ranks.length !== 10 ||
      !Number.isSafeInteger(+clock) || !Number.isSafeInteger(+fullmove) || +fullmove < 1) throw new Error('Invalid Xiangqi FEN');
  const cells = new Uint8Array(SQUARES);
  const identities = new Uint8Array(SQUARES).fill(emptyIdentity);
  const kings: [Square, Square] = [-1, -1];
  const count = new Uint8Array(15);
  const limits = [0, 2, 2, 2, 5, 2, 2, 1];
  let hash = 0;
  for (let rank = 0; rank < 10; rank++) {
    let file = 0;
    for (const letter of ranks[9 - rank]) {
      if (letter >= '1' && letter <= '9') {
        file += Number(letter);
        continue;
      }
      const symbol = ({ H: 'N', h: 'n', E: 'B', e: 'b' } as Record<string, string>)[letter] ?? letter;
      const piece = PIECES.indexOf(symbol);
      if (piece <= 0 || file >= 9 || ++count[piece] > limits[kind(piece)]) throw new Error('Invalid Xiangqi FEN');
      const square = at(file++, rank);
      const side = color(piece);
      if (kind(piece) === GENERAL) {
        if (!palace(square % 9, rank, side)) throw new Error('Invalid Xiangqi FEN');
        kings[side] = square;
      }
      if (kind(piece) === ADVISOR &&
          (!palace(square % 9, rank, side) || (square % 9 + rank) % 2 !== 1 - side)) throw new Error('Invalid Xiangqi FEN');
      if (kind(piece) === ELEPHANT) {
        const near = side === 0 ? square : at(square % 9, 9 - rank);
        if (![2, 6, 18, 22, 26, 38, 42].includes(near)) throw new Error('Invalid Xiangqi FEN');
      }
      if (kind(piece) === SOLDIER && !crossed(rank, side)) {
        const homeRank = side === 0 ? rank : 9 - rank;
        if (homeRank < 3 || (square % 9) % 2) throw new Error('Invalid Xiangqi FEN');
      }
      hash ^= hashKeys[square][square];
      identities[square] = square;
      cells[square] = piece;
    }
    if (file !== 9) throw new Error('Invalid Xiangqi FEN');
  }
  const side: Color = turn === 'w' ? 0 : 1;
  if (kings.includes(-1) || (kings[0] % 9 === kings[1] % 9 &&
      rays[kings[0]][2].find(square => cells[square] !== 0) === kings[1])) throw new Error('Invalid Xiangqi FEN');
  return { cells, turn: sideOf(side), clock: +clock, fullmove: +fullmove, kings, hash, identities };
}

export function toFen(position: Pick<Position, 'cells' | 'turn' | 'clock' | 'fullmove'>): string {
  const ranks = [];
  for (let rank = 9; rank >= 0; rank--) {
    let empty = 0, line = '';
    for (let file = 0; file < 9; file++) {
      const piece = position.cells[at(file, rank)];
      if (!piece) empty++;
      else {
        if (empty) line += empty;
        line += PIECES[piece];
        empty = 0;
      }
    }
    ranks.push(line + (empty || ''));
  }
  return ranks.join('/') + (position.turn === 'red' ? ' w' : ' b') + ' - - ' + position.clock + ' ' + position.fullmove;
}

export function fromFen(fen = START_FEN): Position {
  const initial = parseFen(fen);
  return new Position({
    ...initial, matingMaterial: hasMatingMaterial(initial.cells), checks: [0, 0], freeCheck: false, captureAge: 0,
  });
}

export function legalMoves(position: Position): readonly Move[] {
  return position.outcome ? emptyMoves : position.rawMoves();
}

export function isLegal(position: Position, move: Move): boolean {
  return legalMoves(position).includes(move);
}

export function inCheck(position: Position): boolean {
  return position.inCheck();
}

export function resultValue(position: Position): -1 | 0 | 1 | undefined {
  const result = position.outcome;
  return result ? result.winner === null ? 0 : result.winner === position.turn ? 1 : -1 : undefined;
}

export function play(position: Position, move: Move): Position | null {
  return isLegal(position, move) ? playLegal(position, move) : null;
}

// The caller already selected the move from legalMoves(position).
export function playLegal(position: Position, move: Move): Position {
  const from = moveFrom(move), to = moveTo(move);
  const cells = position.cells.slice();
  const identities = position.identities.slice();
  const piece = cells[from], captured = cells[to];
  const identity = identities[from];
  const taken = identities[to];
  cells[to] = piece;
  cells[from] = 0;
  identities[to] = identity;
  identities[from] = emptyIdentity;
  const side = colorOf(position.turn);
  const nextSide = other(side);
  let kings = position.kings;
  if (kind(piece) === GENERAL) kings = side === 0 ? [to, kings[1]] : [kings[0], to];
  const hash = position.hash ^ hashKeys[from][identity] ^ hashKeys[to][identity] ^ hashKeys[to][taken];
  const checked = attacked(cells, kings[nextSide], side);
  const checks: [number, number] = captured ? [0, 0] : [...position.checks];
  if (checked) checks[side]++;
  // Once a player has given ten checks in the current capture-free segment,
  // further checks and their replies are excluded from the 120-ply count.
  const freeCheck = checked && checks[side] > 10;
  const clock = captured ? 0 : position.clock + Number(!freeCheck && !position.freeCheck);
  return new Position({
    cells, turn: sideOf(nextSide), clock, fullmove: position.fullmove + side, kings, identities, hash,
    matingMaterial: captured ? hasMatingMaterial(cells) : position.matingMaterial, checks, freeCheck,
    captureAge: captured ? 0 : position.captureAge + 1,
  }, position, move, checked);
}

export function position(fen = START_FEN, moves: readonly Move[] = []): Position {
  let board = fromFen(fen);
  for (let index = 0; index < moves.length; index++) {
    const child = play(board, moves[index]);
    if (!child) throw new Error(String(index + 1));
    board = child;
  }
  return board;
}

export function encode(positions: readonly Position[]): Float32Array {
  const data = new Float32Array(positions.length * INPUT_SIZE);
  for (let index = 0; index < positions.length; index++) {
    const board = positions[index];
    const offset = index * INPUT_SIZE;
    const black = board.turn === 'black';
    for (let rank = 0; rank < 10; rank++) {
      for (let file = 0; file < 9; file++) {
        let piece = board.cells[at(file, black ? 9 - rank : rank)];
        if (black && piece) piece += piece > 7 ? -7 : 7;
        data[offset + at(file, rank) * 15 + piece] = 1;
      }
    }
    data[offset + 1350] = Number(black);
    data[offset + 1351] = Number(board.repeats > 0);
    data[offset + 1352] = board.clock / 119;
  }
  return data;
}

export function moveActions(position: Position, moves: readonly Move[]): Int32Array {
  return Int32Array.from(moves, move => actionIndex(move, position.turn === 'black'));
}

// World Xiangqi Rules, Arts. 19–20. This automatic adjudicator uses the
// platform's threefold trigger and checks real (legal) captures and recaptures.
function chasedSquares(position: Position, attacker: Color): Set<Square> {
  const cells = position.cells;
  const defender = other(attacker);
  const captures = generate(cells, attacker, position.kings[attacker], true);
  const targets = new Set<Square>();
  let counterCaptures: Set<Move> | undefined;
  for (const move of captures) {
    const from = moveFrom(move), to = moveTo(move);
    const piece = cells[from], prey = cells[to];
    const type = kind(piece), victim = kind(prey);
    if (targets.has(to) || type === GENERAL || type === SOLDIER ||
        (victim === SOLDIER && !crossed(Math.floor(to / 9), defender))) continue;
    if (type === victim) {
      counterCaptures ??= new Set(generate(cells, defender, position.kings[defender], true));
      if (counterCaptures.has(packMove(to, from))) continue;
    }
    if (victim === ROOK && (type === CANNON || type === HORSE)) {
      targets.add(to);
      continue;
    }
    cells[from] = 0;
    cells[to] = piece;
    const protectedTarget = generate(cells, defender, position.kings[defender], true).some(reply => moveTo(reply) === to);
    cells[from] = piece;
    cells[to] = prey;
    if (!protectedTarget) targets.add(to);
  }
  return targets;
}

function repeatOutcome(current: Position, oldest: Position): Outcome {
  const line: Position[] = [];
  for (let node = current; node !== oldest; node = node.parent!) line.push(node);
  const checking = [true, true];
  for (const move of line) {
    if (!move.inCheck()) checking[other(colorOf(move.turn))] = false;
  }
  if (checking[0] !== checking[1]) return { winner: checking[0] ? 'black' : 'red', cause: 'perpetual_check' };
  if (checking[0]) return { winner: null, cause: 'repetition' };

  const chases: [Set<number> | undefined, Set<number> | undefined] = [undefined, undefined];
  for (const after of line.reverse()) {
    const before = after.parent!;
    const side = colorOf(before.turn);
    if (chases[side]?.size === 0) continue;
    const oldTargets = chasedSquares(before, side);
    const targets = chasedSquares(after, side);
    const common = chases[side];
    const next = new Set<number>();
    for (const square of targets) {
      const identity = after.identities[square];
      if (!oldTargets.has(square) && (!common || common.has(identity))) next.add(identity);
    }
    chases[side] = next;
  }
  const red = Boolean(chases[0]?.size), black = Boolean(chases[1]?.size);
  return red !== black
    ? { winner: red ? 'black' : 'red', cause: 'perpetual_chase' }
    : { winner: null, cause: 'repetition' };
}
