export type Square = number;
export type Move = number;

export const SQUARES = 90;
export const INPUT_SIZE = 1353;
export const ACTION_COUNT = 2062;

export function packMove(from: Square, to: Square): Move {
  return from * SQUARES + to;
}

export function moveFrom(move: Move): Square {
  return Math.floor(move / SQUARES);
}

export function moveTo(move: Move): Square {
  return move % SQUARES;
}

function squareAt(file: number, rank: number): Square {
  return rank * 9 + file;
}

function reflectRanks(square: Square): Square {
  return squareAt(square % 9, 9 - Math.floor(square / 9));
}

function buildActions() {
  const coords = [];
  for (let file = 0; file < 9; file++) {
    for (let rank = 0; rank < 10; rank++) coords.push({ file, rank, square: squareAt(file, rank) });
  }
  const advisorPoints = new Set([3, 5, 13, 21, 23]);
  const elephantPoints = new Set([2, 6, 18, 22, 26, 38, 42]);
  const moves: [Square, Square][] = [];
  for (const from of coords) {
    for (const to of coords) {
      const files = Math.abs(from.file - to.file);
      const ranks = Math.abs(from.rank - to.rank);
      const straight = (files === 0) !== (ranks === 0);
      const horse = files * ranks === 2;
      const advisor = files === 1 && ranks === 1 && advisorPoints.has(from.square) && advisorPoints.has(to.square);
      const elephant = files === 2 && ranks === 2 && elephantPoints.has(from.square) && elephantPoints.has(to.square);
      if (straight || horse || advisor || elephant) moves.push([from.square, to.square]);
    }
  }
  if (moves.length !== ACTION_COUNT) throw new Error('Incorrect Xiangqi action count');
  return moves;
}

export const ACTIONS: readonly (readonly [Square, Square])[] = buildActions();
const indices = new Int16Array(SQUARES * SQUARES).fill(-1);
for (const [action, [from, to]] of ACTIONS.entries()) indices[packMove(from, to)] = action;

export function actionIndex(move: Move, black: boolean): number {
  const candidate = black ? packMove(reflectRanks(moveFrom(move)), reflectRanks(moveTo(move))) : move;
  return indices[candidate] ?? -1;
}

export function squareName(square: Square): string {
  return 'abcdefghi'[square % 9] + Math.floor(square / 9);
}

const iccs = /([a-i])([0-9])(?:[-:]|\s+)?([a-i])([0-9])/iy;
const separator = /[\s,;]+/y;

export function parseIccs(text: string): Move[] {
  const moves: Move[] = [];
  let start = 0;
  while (start < text.length) {
    separator.lastIndex = start;
    if (separator.exec(text)) start = separator.lastIndex;
    if (start >= text.length) break;
    iccs.lastIndex = start;
    const coordinates = iccs.exec(text);
    if (!coordinates || (iccs.lastIndex < text.length && !/[\s,;]/.test(text[iccs.lastIndex]))) {
      throw new Error(String(moves.length + 1));
    }
    const from = squareAt(coordinates[1].toLowerCase().charCodeAt(0) - 97, Number(coordinates[2]));
    const to = squareAt(coordinates[3].toLowerCase().charCodeAt(0) - 97, Number(coordinates[4]));
    moves.push(packMove(from, to));
    start = iccs.lastIndex;
  }
  return moves;
}
