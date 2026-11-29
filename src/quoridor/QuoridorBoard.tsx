import { RotateCw } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ACTIONS, HORIZONTAL, actionName, anchorOf, isHorizontal, isWall, other, type Action, type Player } from './actions';
import { goalDistance, pawnMoves, playLegal, shortestPath, wallStatus, type Position, type WallStatus } from './board';
import { hitTest, screenOf, squareAt, wallAt, wallRect } from './geometry';
import '../styles/quoridor.css';

type Distances = [number, number];
export type Intent =
  | { kind: 'wall'; action: Action; status: WallStatus; before: Distances; after: Distances | null }
  | { kind: 'move'; action: Action };
export interface Mark { action: Action; label?: string; kind: 'best' | 'other' }
export interface PreviewStep { action: Action; step: number; side?: Player }

interface Props {
  position: Position;
  bottom: Player;
  compact?: boolean;
  onAction?: (action: Action) => void;
  allow?: (action: Action) => boolean;
  disabled?: boolean;
  last?: Action | null;
  paths?: boolean | Player;
  marks?: readonly Mark[];
  preview?: readonly PreviewStep[];
  focusAction?: Action | null;
  targets?: Action[];
  demoWall?: { action: Action; legal: boolean } | null;
  onIntent?: (intent: Intent | null) => void;
}

const squares = Array.from({ length: 81 }, (_, i) => i);
const wallActions = Array.from({ length: ACTIONS - HORIZONTAL }, (_, i) => i + HORIZONTAL);
const players = ['north', 'south'] as const;
const color = (side: Player) => side === 'north' ? 'black' : 'white';
const distances = (board: Position): Distances => [goalDistance(board, 'north'), goalDistance(board, 'south')];
const rotated = (action: Action) => action + (isHorizontal(action) ? 64 : -64);
const arrows: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };

type WallIntent = Extract<Intent, { kind: 'wall' }>;

export function WallIntentText({ intent, turn }: { intent: WallIntent; turn: Player }) {
  const { t } = useTranslation();
  if (intent.status === 'overlap') return t('quoridor.intent.overlap');
  if (intent.status === 'no-walls') return t('quoridor.intent.empty', { side: t('quoridor.' + color(turn)) });
  if (intent.status === 'blocks-north' || intent.status === 'blocks-south') {
    return t('quoridor.intent.blocks', { side: t('quoridor.' + (intent.status === 'blocks-north' ? 'black' : 'white')) });
  }
  if (!intent.after) return null;
  const [b0, w0] = intent.before, [b1, w1] = intent.after, wall = actionName(intent.action);
  if (b0 === b1 && w0 === w1) return t('quoridor.intent.same', { wall });
  const text = t('quoridor.intent.change', { wall, b0, w0, b1: '#black#', w1: '#white#' });
  return <>{text.split(/(#black#|#white#)/).map((chunk, i) => {
    if (chunk === '#black#') return b1 > b0 ? <strong className="thinking" key={i}>{b1}</strong> : b1;
    if (chunk === '#white#') return w1 > w0 ? <strong className="thinking" key={i}>{w1}</strong> : w1;
    return chunk;
  })}</>;
}

interface Preview { board: Position; action: Action; type: 'mouse' | 'touch' | 'keyboard' }

export function QuoridorBoard({
  position, bottom, compact, onAction, allow, disabled, last = position.moves.at(-1) ?? null, paths,
  marks, preview, focusAction, targets, demoWall, onIntent,
}: Props) {
  const { t } = useTranslation();
  const [pending, setPending] = useState<Preview | null>(null);
  const [focus, setFocus] = useState<number | null>(null);
  const [touchUsed, setTouchUsed] = useState(false);
  const [notice, setNotice] = useState('');
  const grid = useRef<HTMLDivElement>(null);
  const direction = useRef(true);
  const dragged = useRef<{ id: number; x: number; y: number; before: Action | null; moved: boolean } | null>(null);
  const lastInput = useRef<'mouse' | 'touch'>('mouse');
  const previous = useRef<{ board: Position; bottom: Player } | null>(null);
  const gradient = `quoridor-wall-fill-${useId()}`;
  const active = Boolean(onAction && !disabled && !position.winner);
  const current = active && pending?.board === position ? pending : null;
  const pawnTargets = useMemo(() => active ? pawnMoves(position).filter(move => !allow || allow(move)) : [], [active, allow, position]);
  const displayedTargets = targets ?? pawnTargets;
  const focused = focus ?? position.pawns[position.turn === 'north' ? 0 : 1];
  const wallPreview = useMemo(() => {
    if (!current || !isWall(current.action)) return null;
    const a = current.action, status = wallStatus(position, a);
    const after = status === 'ok' ? playLegal(position, a) : null;
    const intent: WallIntent = { kind: 'wall', action: a, status, before: distances(position),
      after: after && distances(after) };
    return { intent, after };
  }, [current, position]);
  const intent = useMemo<Intent | null>(() => wallPreview?.intent ??
    (current ? { kind: 'move', action: current.action } : null), [wallPreview, current]);
  useEffect(() => { onIntent?.(intent); }, [intent, onIntent]);

  function updatePreview(action: Action | null, type: Preview['type']) {
    if (!active || action === null || (allow && !allow(action)) || (!isWall(action) && !pawnTargets.includes(action))) {
      setPending(null);
      return;
    }
    if (isWall(action)) direction.current = isHorizontal(action);
    setPending(before => before?.board === position && before.action === action && before.type === type
      ? before : { board: position, action, type });
  }

  function commit(action: Action) {
    if (!active || (allow && !allow(action))) return;
    if (isWall(action) ? wallStatus(position, action) !== 'ok' : !pawnTargets.includes(action)) return;
    setPending(null);
    setNotice(actionName(action));
    onAction?.(action);
  }

  function pointerAction(clientX: number, clientY: number, coarse: boolean) {
    const bounds = grid.current?.getBoundingClientRect();
    if (!bounds) return null;
    return hitTest((clientX - bounds.left) / bounds.width * 44, (clientY - bounds.top) / bounds.height * 44,
      direction.current, coarse, bottom);
  }

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    lastInput.current = event.pointerType === 'touch' ? 'touch' : 'mouse';
    if (!active || lastInput.current !== 'touch') return;
    setTouchUsed(true);
    const before = current?.type === 'touch' ? current.action : null;
    dragged.current = { id: event.pointerId, x: event.clientX, y: event.clientY, before, moved: false };
    if (before !== null) event.currentTarget.setPointerCapture(event.pointerId);
  }

  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!active) return;
    if (event.pointerType !== 'touch') {
      updatePreview(pointerAction(event.clientX, event.clientY, false), 'mouse');
      return;
    }
    const touch = dragged.current;
    if (!touch || touch.id !== event.pointerId || touch.before === null) return;
    if (Math.hypot(event.clientX - touch.x, event.clientY - touch.y) > 4) touch.moved = true;
    const move = pointerAction(event.clientX, event.clientY, true);
    if (touch.moved && move !== null && isWall(move)) updatePreview(move, 'touch');
  }

  function pointerUp(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType !== 'touch') return;
    const touch = dragged.current;
    dragged.current = null;
    if (!active || !touch || touch.id !== event.pointerId || touch.moved) return;
    const move = pointerAction(event.clientX, event.clientY, true);
    if (move !== null && isWall(move)) {
      if (move === touch.before) commit(move);
      else updatePreview(move, 'touch');
    } else if (touch.before !== null) {
      setPending(null);
    } else if (move !== null) commit(move);
  }

  function keydown(event: KeyboardEvent<HTMLDivElement>) {
    if (!active || event.ctrlKey || event.altKey || event.metaKey) return;
    const key = event.key.toLowerCase(), shift = arrows[event.key];
    const keyboard = current?.type === 'keyboard' && isWall(current.action);
    if (keyboard) {
      const a = current.action;
      if (key === 'escape') setPending(null);
      else if (key === 'enter' || key === ' ') commit(a);
      else if (key === 'r') updatePreview(rotated(a), 'keyboard');
      else if (shift) {
        const i = anchorOf(a), r = i >> 3, c = i & 7;
        const [dy, dx] = shift;
        const clamp = (n: number) => Math.min(7, Math.max(0, n));
        updatePreview(wallAt(clamp((bottom === 'south' ? r : 7 - r) + dy),
          clamp((bottom === 'south' ? c : 7 - c) + dx), isHorizontal(a), bottom), 'keyboard');
      } else return;
      event.preventDefault();
      return;
    }
    const [y, x] = screenOf(focused, bottom);
    if (key === 'w') {
      event.preventDefault();
      updatePreview(wallAt(Math.min(y, 7), Math.min(x, 7), true, bottom), 'keyboard');
    } else if (shift) {
      event.preventDefault();
      const clamp = (n: number) => Math.min(8, Math.max(0, n));
      const square = squareAt(clamp(y + shift[0]), clamp(x + shift[1]), bottom);
      grid.current?.querySelector<HTMLButtonElement>(`[data-square="${square}"]`)?.focus();
    }
  }

  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = { board: position, bottom };
    if (!last || isWall(last) || !old || old.bottom !== bottom || old.board.moves.length + 1 !== position.moves.length ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const side = position.turn === 'north' ? 1 : 0, from = old.board.pawns[side], to = position.pawns[side];
    const [y0, x0] = screenOf(from, bottom), [y1, x1] = screenOf(to, bottom);
    const size = (grid.current?.getBoundingClientRect().width ?? 0) * 5 / 44;
    const pawn = grid.current?.querySelector(`[data-square="${to}"] .quoridor-pawn:not(.ghost)`);
    pawn?.animate([{ transform: `translate(${(x0 - x1) * size}px, ${(y0 - y1) * size}px)` },
      { transform: 'translate(0, 0)' }], { duration: 160, easing: 'ease-out' });
  }, [position, last, bottom]);

  let from: number | undefined;
  if (last !== null && !isWall(last)) {
    const i = position.moves.length - 1, side = other(position.turn);
    from = side === 'north' ? 4 : 76;
    for (let j = i - 2; j >= 0; j -= 2) {
      if (!isWall(position.moves[j])) { from = position.moves[j]; break; }
    }
  }
  const beforePaths = players.map(side => shortestPath(position, side));
  const afterPaths = wallPreview?.after ? players.map(side => shortestPath(wallPreview.after!, side)) : beforePaths;
  const changed = afterPaths.map((route, i) => route.length !== beforePaths[i].length || route.some((square, j) => square !== beforePaths[i][j]));
  const homeFocus = focusAction ?? (allow ? intent?.action : null);
  const touch = current?.type === 'touch' && wallPreview;
  const fixedPreview = wallPreview ? { action: wallPreview.intent.action, legal: wallPreview.intent.status === 'ok' } : demoWall;
  const gridClass = 'quoridor-grid' + (touch ? ' pending' : '');
  return <div className={'quoridor-board' + (compact ? ' compact' : '')}>
    <div className="quoridor-frame">
      {!compact && <div className="quoridor-ranks" aria-hidden="true">{Array.from({ length: 17 }, (_, i) =>
        <span key={i}>{i % 2 ? '·' : bottom === 'south' ? 9 - i / 2 : 1 + i / 2}</span>)}</div>}
      <div className="quoridor-wood">
        <span className={'quoridor-goal top ' + color(bottom)} />
        <span className={'quoridor-goal bottom ' + color(other(bottom))} />
        <div className={gridClass} role="group" aria-label={t('quoridor.board')} ref={grid}
          onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp}
          onPointerCancel={() => { dragged.current = null; }}
          onPointerLeave={() => { if (current?.type === 'mouse') setPending(null); }} onKeyDown={keydown}
          onClick={event => {
            if (event.detail === 0 || lastInput.current === 'touch') return;
            const a = pointerAction(event.clientX, event.clientY, false);
            if (a !== null) { updatePreview(a, 'mouse'); commit(a); }
          }}>
          {squares.map(square => {
            const [y, x] = screenOf(square, bottom), name = actionName(square);
            const pawn = position.pawns[0] === square ? 'north' : position.pawns[1] === square ? 'south' : null;
            const target = displayedTargets.includes(square);
            const ghost = preview?.find(step => step.action === square);
            const label = pawn ? t('quoridor.pawnAt', { point: name, side: t('quoridor.' + color(pawn)) })
              : target ? t('quoridor.legalAt', { point: name }) : name;
            const className = 'quoridor-cell' + (last === square ? ' quoridor-last' : '') + (from === square ? ' from' : '') +
              (current?.action === square ? ' hover' : '');
            return <button key={square} type="button" className={className} data-square={square}
              style={{ gridColumn: 2 * x + 1, gridRow: 2 * y + 1 }}
              aria-label={label} aria-disabled={!active || !pawnTargets.includes(square)} tabIndex={active && focused === square ? 0 : -1}
              onFocus={() => { setFocus(square); if (allow && pawnTargets.includes(square)) updatePreview(square, 'keyboard'); }}
              onBlur={() => { if (allow && current?.action === square) setPending(null); }}
              onClick={event => { if (event.detail === 0) commit(square); }}>
              {target && !ghost && <span className="quoridor-target" />}
              {pawn && <span className={'quoridor-pawn ' + color(pawn)} data-side={pawn} />}
              {ghost && <span className={'quoridor-pawn ghost ' + color(ghost.side ?? position.turn) +
                (!ghost.step ? ' home-choice' : '') + (square === homeFocus ? ' active' : '')} />}
              {ghost && ghost.step > 0 && <span className="quoridor-step">{ghost.step}</span>}
            </button>;
          })}
          <svg className="quoridor-overlay" viewBox="0 0 44 44" aria-hidden="true"
            style={{ '--quoridor-wall-fill': `url(#${gradient})` } as CSSProperties}>
            <defs><linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#6e4628" /><stop offset="1" stopColor="#3f2716" />
            </linearGradient></defs>
            {players.map((side, i) => (changed.some(Boolean) || paths === true || paths === side) &&
              afterPaths[i].filter(square => !position.pawns.includes(square)).map(square => {
                const [y, x] = screenOf(square, bottom), overlap = afterPaths[1 - i].includes(square);
                return <circle key={side + square} cx={5 * x + 2 + (overlap ? i ? 0.7 : -0.7 : 0)} cy={5 * y + 2} r=".55"
                  className={`quoridor-path ${color(side)}${changed[i] ? ' changed' : ''}`} />;
              }))}
            {wallActions.filter(a => (isHorizontal(a) ? position.h : position.v)[anchorOf(a)]).map(a =>
              <rect key={a} {...wallRect(a, bottom)} className={'quoridor-wall' + (a === last ? ' quoridor-last drop' : '')} data-wall={actionName(a)} />)}
            {marks?.slice(0, 3).map(mark => {
              const a = mark.action, rect = isWall(a) ? wallRect(a, bottom) : null;
              const [y, x] = rect ? [rect.y + rect.height / 2, rect.x + rect.width / 2] : screenOf(a, bottom).map(n => 5 * n + 2);
              return <g key={a} data-mark={actionName(a)}>
                {rect ? <rect {...rect} className={`quoridor-wall quoridor-mark ${mark.kind}`} /> :
                  <circle cx={x} cy={y} r="1.45" className={`quoridor-mark ${mark.kind}`} />}
                {rect && mark.label && <rect x={x - 1.6} y={y - 0.9} width="3.2" height="1.8" rx=".9" fill="#f9dfb0" />}
                {mark.label && <text x={x} y={y} className="quoridor-mark-label">{mark.label}</text>}
              </g>;
            })}
            {preview?.filter(step => isWall(step.action)).map(({ action, step }) => {
              const rect = wallRect(action, bottom), x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
              return <g key={action + ':' + step}>
                <rect {...rect} className={'quoridor-wall ghost' + (!step ? ' home-choice' : '') + (homeFocus === action ? ' preview active' : '')} />
                {step > 0 && <><circle cx={x} cy={y} r=".9" fill="#1c232e" />
                  <text x={x} y={y} className="quoridor-step-label">{step}</text></>}
              </g>;
            })}
            {fixedPreview && <rect {...wallRect(fixedPreview.action, bottom)}
              className={'quoridor-wall ' + (fixedPreview.legal ? 'preview' : 'invalid')} data-preview-wall={actionName(fixedPreview.action)} />}
          </svg>
        </div>
      </div>
    </div>
    {!compact && <div className="quoridor-files" aria-hidden="true">{Array.from({ length: 17 }, (_, i) =>
      <span key={i}>{i % 2 ? '·' : (bottom === 'south' ? 'abcdefghi' : 'ihgfedcba')[i / 2]}</span>)}</div>}
    {onAction && !compact && !allow && <div className={'quoridor-touch-area' + (touchUsed ? ' touch-used' : '')}>
      {touch ? <div className="quoridor-wall-bar" role="group" aria-label={t('quoridor.wallBar')}>
        <button type="button" className="btn icon quiet" aria-label={t('quoridor.rotate')}
          onClick={() => updatePreview(rotated(touch.intent.action), 'touch')}><RotateCw size={18} /></button>
        <span className="quoridor-wall-bar-text"><WallIntentText intent={touch.intent} turn={position.turn} /></span>
        <button type="button" className="btn quiet" onClick={() => setPending(null)}>{t('common.cancel')}</button>
        <button type="button" className="btn primary" disabled={touch.intent.status !== 'ok'}
          onClick={() => commit(touch.intent.action)}>{t('quoridor.place')}</button>
      </div> : <p className="hint-text">{t('quoridor.touchHint')}</p>}
    </div>}
    <span className="quoridor-sr" aria-live="polite">
      {wallPreview && wallPreview.intent.status !== 'ok'
        ? <WallIntentText intent={wallPreview.intent} turn={position.turn} /> : notice}
    </span>
  </div>;
}
