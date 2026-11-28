import { moveFrom, moveTo, type Move } from './actions';
import { play, type Position } from './board';

type NotationPosition = { cells: Uint8Array; turn: 'red' | 'black' };

const chineseDigits = '〇一二三四五六七八九';
const redPieces = '车仕炮兵马相帅';
const blackPieces = '车士炮卒马象将';
const wxfPieces = 'RACPHEK';

function positionPrefix(count: number, index: number, chinese: boolean) {
  if (count === 2) return chinese ? (index === 0 ? '前' : '后') : (index === 0 ? '+' : '-');
  if (count === 3) return (chinese ? '前中后' : '+=-')[index];
  return chinese ? chineseDigits[index + 1] : String(index + 1);
}

export function formatMove(position: NotationPosition, move: Move, language: string): string {
  const { cells, turn } = position;
  const from = moveFrom(move);
  const to = moveTo(move);
  const piece = cells[from];
  if (!piece) throw new Error('Cannot format a move from an empty square');
  const kind = (piece - 1) % 7;
  const red = turn === 'red';
  const chinese = language.toLowerCase().startsWith('zh');
  const file = from % 9;
  const destinationFile = to % 9;
  const fileNumber = (column: number) => red ? 9 - column : column + 1;
  const digits = (value: number) => red && chinese ? chineseDigits[value] : String(value);
  const name = chinese ? (red ? redPieces : blackPieces)[kind] : wxfPieces[kind];

  const sameFile = [];
  for (let rank = 0; rank < 10; rank++) {
    const square = file + 9 * (red ? 9 - rank : rank);
    if (cells[square] === piece) sameFile.push(square);
  }
  let prefix = name + digits(fileNumber(file));
  if (sameFile.length > 1) {
    const order = positionPrefix(sameFile.length, sameFile.indexOf(from), chinese);
    if (chinese && kind === 3) {
      const counts = new Uint8Array(9);
      for (const [square, occupant] of cells.entries()) {
        if (occupant === piece) counts[square % 9]++;
      }
      prefix = order + (counts.filter(count => count > 1).length > 1 ? digits(fileNumber(file)) : name);
    } else {
      prefix = chinese ? order + name : name + order;
    }
  }

  const ranks = Math.floor(to / 9) - Math.floor(from / 9);
  const forward = red ? ranks > 0 : ranks < 0;
  const action = ranks === 0 ? (chinese ? '平' : '.') : forward ? (chinese ? '进' : '+') : (chinese ? '退' : '-');
  const target = file === destinationFile && ranks !== 0 ? Math.abs(ranks) : fileNumber(destinationFile);
  return prefix + action + digits(target);
}

export function formatLine(position: Position, moves: readonly Move[], language: string): string {
  const notation: string[] = [];
  for (const move of moves) {
    const next = play(position, move);
    if (!next) break;
    notation.push(formatMove(position, move, language));
    position = next;
  }
  return notation.join(' ');
}
