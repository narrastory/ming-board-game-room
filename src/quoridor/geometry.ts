import { HORIZONTAL, VERTICAL, anchorOf, isHorizontal, type Action, type Player } from './actions';

export function screenOf(square: number, bottom: Player): [number, number] {
  const r = Math.floor(square / 9), c = square % 9;
  return bottom === 'south' ? [r, c] : [8 - r, 8 - c];
}

export function squareAt(y: number, x: number, bottom: Player): number {
  return bottom === 'south' ? y * 9 + x : (8 - y) * 9 + 8 - x;
}

export function wallAt(k: number, j: number, horizontal: boolean, bottom: Player): Action {
  const i = bottom === 'south' ? k * 8 + j : (7 - k) * 8 + 7 - j;
  return (horizontal ? HORIZONTAL : VERTICAL) + i;
}

export function wallRect(a: Action, bottom: Player) {
  const anchor = anchorOf(a), r = anchor >> 3, c = anchor & 7;
  const k = bottom === 'south' ? r : 7 - r, j = bottom === 'south' ? c : 7 - c;
  return isHorizontal(a)
    ? { x: 5 * j + 0.15, y: 5 * k + 4.1, width: 8.7, height: 0.8, rx: 0.3 }
    : { x: 5 * j + 4.1, y: 5 * k + 0.15, width: 0.8, height: 8.7, rx: 0.3 };
}

export function hitTest(u: number, v: number, lastHorizontal: boolean, coarse: boolean, bottom: Player): Action | null {
  if (u < 0 || u > 44 || v < 0 || v > 44) return null;
  const gap = (value: number) => Math.min(7, Math.max(0, Math.round((value - 4.5) / 5)));
  const j = gap(u), k = gap(v), gx = Math.abs(u - (4.5 + 5 * j)), gy = Math.abs(v - (4.5 + 5 * k));
  if (Math.min(gx, gy) > (coarse ? 1.7 : 1.3)) return squareAt(Math.floor(v / 5), Math.floor(u / 5), bottom);
  return wallAt(k, j, gx < 0.6 && gy < 0.6 ? lastHorizontal : gy < gx, bottom);
}
