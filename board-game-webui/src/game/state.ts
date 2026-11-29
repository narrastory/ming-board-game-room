import { BLACK, gameLegal, initialGame, isTerminal, play, squareName, type Game } from '../engine/board';

export const stoneColor = (side: number) => side === BLACK ? 'black' : 'white';

export interface Move {
  square: number;
  side: number;
  flipped: number[];
  passed: boolean;
}
export type Frame = { game: Game; terminal: boolean } & (Move | { square: null });
export interface GameState { frames: Frame[]; cursor: number }

export function beginGame(): GameState {
  return { frames: [{ game: initialGame(), square: null, terminal: false }], cursor: 0 };
}

export function move(state: GameState, square: number): GameState {
  const { frames, cursor } = state;
  const { game } = frames[cursor];
  if (!gameLegal(game).includes(square)) return state;
  if (frames[cursor + 1]?.square === square) return navigate(state, cursor + 1);
  const next = play(game, square);
  return {
    frames: [
      ...frames.slice(0, cursor + 1),
      { ...next, square, side: game.toPlay, terminal: isTerminal(next.game) },
    ],
    cursor: cursor + 1,
  };
}

export function navigate(state: GameState, cursor: number): GameState {
  cursor = Math.max(0, Math.min(cursor, state.frames.length - 1));
  return cursor === state.cursor ? state : { ...state, cursor };
}

function truncate(state: GameState, cursor: number): GameState {
  return { frames: state.frames.slice(0, cursor + 1), cursor };
}

export function undo(state: GameState): GameState {
  return state.cursor ? truncate(state, state.cursor - 1) : state;
}

export function previousTurn(state: GameState, side: number): number {
  for (let i = state.cursor - 1; i >= 0; i--) {
    if (state.frames[i].game.toPlay === side) return i;
  }
  return -1;
}

export function undoToSide(state: GameState, side: number): GameState {
  const cursor = previousTurn(state, side);
  return cursor < 0 ? state : truncate(state, cursor);
}

export function exportRecord(state: GameState): string {
  return state.frames.map(frame => frame.square === null ? '' : squareName(frame.square)).join('');
}

export function importRecord(text: string): { state: GameState } | { error: number } {
  const record = text.toLowerCase().replace(/\s/g, '');
  let state = beginGame();
  for (let i = 0; i < record.length; i += 2) {
    const coord = record.slice(i, i + 2);
    if (!/^[a-h][1-8]$/.test(coord)) return { error: state.cursor + 1 };
    const next = move(state, (Number(coord[1]) - 1) * 8 + coord.charCodeAt(0) - 97);
    if (next === state) return { error: state.cursor + 1 };
    state = next;
  }
  return { state };
}
