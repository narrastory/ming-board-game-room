import { parseAction } from './actions';
import { initial, pawnMoves, playLegal, type Position } from './board';

function diagram(pawns: Position['pawns'], walls: readonly string[]) {
  let board = { ...initial(), pawns };
  for (const name of walls) board = playLegal(board, parseAction(name));
  return { ...board, turn: 'north' as const, moves: [] };
}

const examples = [
  { id: 'pawn', board: diagram([40, 76], ['e4v']) },
  { id: 'jump', board: diagram([40, 49], []) },
  { id: 'diagonal', board: diagram([40, 49], ['e3h']) },
] as const;

export const ruleDiagrams = [
  ...examples.map(({ id, board }) => ({ id, board, targets: pawnMoves(board), wall: null })),
  { id: 'blocked' as const, board: diagram([4, 40], ['d5h', 'e4h', 'e5v']), targets: [],
    wall: { action: parseAction('d4v'), legal: false } },
];
