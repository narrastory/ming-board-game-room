import { AREA, SIZE, other, play, winningMoves, type Position } from './board';

const fiveWindows: number[][] = [];
for (const [dy, dx] of [[0, 1], [1, 0], [1, 1], [1, -1]]) {
  for (let square = 0; square < AREA; square++) {
    const y = Math.floor(square / SIZE) + 4 * dy, x = square % SIZE + 4 * dx;
    if (y >= 0 && y < SIZE && x >= 0 && x < SIZE) {
      fiveWindows.push(Array.from({ length: 5 }, (_, offset) => square + offset * (dy * SIZE + dx)));
    }
  }
}

function fourThreats(board: Position, blocks: readonly number[]) {
  const threats = new Map<number, Set<number>>();
  const add = (attack: number, finish: number) => {
    if (blocks.length && attack !== blocks[0]) return;
    const replies = threats.get(attack);
    if (replies) replies.add(finish);
    else threats.set(attack, new Set([finish]));
  };
  for (const window of fiveWindows) {
    let first = -1, second = -1;
    for (const square of window) {
      const stone = board.cells[square];
      if (stone === board.turn) continue;
      if (stone || second >= 0) { second = -1; break; }
      if (first < 0) first = square; else second = square;
    }
    if (second >= 0) {
      add(first, second);
      add(second, first);
    }
  }
  return threats;
}

// Only a found sequence is a proof. The opponent can always take an immediate win before blocking.
export function forcingWin(
  board: Position, blocks: readonly number[], attacks: number, budget = { remaining: 96 },
): number | undefined {
  if (board.winner !== null || board.moves.length < 6 || blocks.length > 1 || budget.remaining <= 0) return;
  const options = fourThreats(board, blocks);
  for (const [attack, finishes] of options) if (finishes.size > 1) return attack;
  if (attacks <= 1) return;
  for (const [attack, finishes] of options) {
    if (budget.remaining-- <= 0) return;
    const defense = play(play(board, attack)!, finishes.values().next().value!)!;
    if (winningMoves(defense, defense.turn).length ||
      forcingWin(defense, winningMoves(defense, other(defense.turn)), attacks - 1, budget) !== undefined) return attack;
  }
}
