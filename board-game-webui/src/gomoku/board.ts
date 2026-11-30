export const SIZE = 15;
export const AREA = SIZE * SIZE;
export const CENTER = Math.floor(AREA / 2);
export type Side = 1 | 2;
export const other = (side: Side): Side => side === 1 ? 2 : 1;
export const squareName = (square: number) => String.fromCharCode(65 + square % SIZE) + (Math.floor(square / SIZE) + 1);
export const formatRecord = (moves: readonly number[]) => moves.map(squareName).join(' ');

export interface Position {
  cells: Uint8Array;
  moves: readonly number[];
  turn: Side;
  winner: Side | 0 | null;
  line: number[];
}

const directions = [[0, 1], [1, 0], [1, 1], [1, -1]];

function lineAt(cells: Uint8Array, square: number, side: Side): number[] {
  const r = Math.floor(square / SIZE), c = square % SIZE;
  for (const [dr, dc] of directions) {
    const line = [square];
    for (const direction of [-1, 1]) {
      let y = r + direction * dr, x = c + direction * dc;
      while (y >= 0 && y < SIZE && x >= 0 && x < SIZE && cells[y * SIZE + x] === side) {
        line.push(y * SIZE + x);
        y += direction * dr; x += direction * dc;
      }
    }
    if (line.length >= 5) return line;
  }
  return [];
}

export function isLegal(board: Position, square: number) {
  return board.winner === null && Number.isInteger(square) && square >= 0 && square < AREA && board.cells[square] === 0;
}

export function play(board: Position, square: number): Position | null {
  if (!isLegal(board, square)) return null;
  const cells = board.cells.slice();
  cells[square] = board.turn;
  const moves = [...board.moves, square];
  const line = moves.length >= 9 ? lineAt(cells, square, board.turn) : [];
  return { cells, moves, turn: other(board.turn), line,
    winner: line.length ? board.turn : moves.length === AREA ? 0 : null };
}

export function position(moves: readonly number[] = []): Position {
  let board: Position = { cells: new Uint8Array(AREA), moves: [], turn: 1, winner: null, line: [] };
  for (const square of moves) {
    const next = play(board, square);
    if (!next) throw new Error(String(board.moves.length + 1));
    board = next;
  }
  return board;
}

export function parseRecord(text: string) {
  const moves = text.trim().toUpperCase().split(/[\s,;]+/).filter(Boolean).map((token, i) => {
    const match = /^([A-O])(1[0-5]|[1-9])$/.exec(token);
    if (!match) throw new Error(String(i + 1));
    return (Number(match[2]) - 1) * SIZE + match[1].charCodeAt(0) - 65;
  });
  position(moves);
  return moves;
}

export function winningMoves(board: Position, side: Side) {
  const wins: number[] = [];
  if (board.winner !== null || board.moves.length < 7) return wins;
  for (let square = 0; square < AREA; square++) {
    if (!board.cells[square] && lineAt(board.cells, square, side).length) wins.push(square);
  }
  return wins;
}

export function encode(boards: readonly Position[]) {
  const result = new Float32Array(boards.length * 2 * AREA);
  boards.forEach(({ cells, turn }, i) => {
    const base = i * 2 * AREA;
    for (let square = 0; square < AREA; square++) {
      if (cells[square]) result[base + square + (cells[square] === turn ? 0 : AREA)] = 1;
    }
  });
  return result;
}
