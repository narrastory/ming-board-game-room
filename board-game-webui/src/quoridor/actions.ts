export const SQUARES = 81, ANCHORS = 64, HORIZONTAL = 81, VERTICAL = 145, ACTIONS = 209;
export const INPUT_SIZE = 7211;
export type Player = 'north' | 'south';
export type Action = number;

export const other = (side: Player): Player => side === 'north' ? 'south' : 'north';
export const sideIndex = (side: Player) => side === 'north' ? 0 : 1;
export const isValidAction = (a: Action) => Number.isInteger(a) && a >= 0 && a < ACTIONS;
export const isWall = (a: Action) => a >= HORIZONTAL;
export const isHorizontal = (a: Action) => a >= HORIZONTAL && a < VERTICAL;
export const anchorOf = (a: Action) => a - (a < VERTICAL ? HORIZONTAL : VERTICAL);
export const verticalFlip = (square: number) => (8 - Math.floor(square / 9)) * 9 + square % 9;

export function canonicalAction(a: Action, turn: Player): Action {
  if (turn === 'south') return a;
  if (!isWall(a)) return verticalFlip(a);
  const anchor = anchorOf(a);
  return a - anchor + (7 - (anchor >> 3)) * 8 + (anchor & 7);
}

export function localizedActionName(action: Action, wallDirection?: (horizontal: boolean) => string) {
  const name = actionName(action);
  return wallDirection && isWall(action) ? name.slice(0, 2) + ' ' + wallDirection(isHorizontal(action)) : name;
}

export function actionName(a: Action): string {
  if (!isValidAction(a)) throw new RangeError(`Invalid action ${a}`);
  if (!isWall(a)) return `${'abcdefghi'[a % 9]}${9 - Math.floor(a / 9)}`;
  const anchor = anchorOf(a);
  return `${'abcdefgh'[anchor & 7]}${8 - (anchor >> 3)}${isHorizontal(a) ? 'h' : 'v'}`;
}

export function parseAction(text: string): Action {
  const move = text.trim().toLowerCase();
  const file = move.charCodeAt(0) - 97;
  const rank = Number(move[1]);
  if (/^[a-i][1-9]$/.test(move)) return (9 - rank) * 9 + file;
  if (/^[a-h][1-8][hv]$/.test(move)) return (move[2] === 'h' ? HORIZONTAL : VERTICAL) + (8 - rank) * 8 + file;
  throw new Error('token:' + text);
}

export function parseRecord(text: string): Action[] {
  return text.split(/[\s,]+/).filter(token => token && !/^\d+\.$/.test(token)).map(parseAction);
}

export function formatRecord(actions: readonly Action[]): string {
  return actions.map(actionName).join(' ');
}
