import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { BLACK, cell, gameLegal, squareName, type Game } from '../../engine/board';
import type { Frame } from '../../game/state';
import './board.css';

export const stoneColor = (side: number) => side === BLACK ? 'black' : 'white';
const columns = 'abcdefgh'.split('');
const rows = Array.from({ length: 8 }, (_, i) => i + 1);
const squares = Array.from({ length: 64 }, (_, i) => i);

type Preview = { square: number; side: number; number: number };
export interface BoardMark { value: string; exact?: boolean; best?: boolean; faint?: boolean }

interface BoardProps {
  frame: Frame;
  animated?: Frame | null;
  onMove?: (square: number) => void;
  onHover?: (square: number | null) => void;
  onWheelStep?: (step: number) => void;
  marks?: Map<number, BoardMark>;
  preview?: Preview[];
  highlight?: number[];
  locked?: boolean;
  overlay?: ReactNode;
}

export function Board({ frame, animated, onMove, onHover, onWheelStep, marks, preview, highlight, locked, overlay }: BoardProps) {
  const { t } = useTranslation();
  const grid = useRef<HTMLDivElement>(null);
  const lastWheel = useRef(-Infinity);
  const { game } = frame;
  const legal = gameLegal(game);
  const changed = animated === frame && frame.square !== null ? frame : null;

  useEffect(() => {
    const node = grid.current;
    if (!node || !onWheelStep) return;
    function wheel(event: WheelEvent) {
      if (event.ctrlKey || !event.deltaY) return;
      event.preventDefault();
      const now = performance.now();
      if (now - lastWheel.current < 80) return;
      lastWheel.current = now;
      onWheelStep?.(Math.sign(event.deltaY));
    }
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, [onWheelStep]);

  return (
    <div className="board-wrap">
      <div className="board-columns" aria-hidden="true">{columns.map(col => <span key={col}>{col}</span>)}</div>
      <div className="board-rows" aria-hidden="true">{rows.map(row => <span key={row}>{row}</span>)}</div>
      <div className="board-grid" ref={grid} role="group" aria-label={t('common.board')} onMouseLeave={() => onHover?.(null)}>
        {squares.map(square => {
          const side = cell(game, square);
          const isLegal = Boolean(onMove && legal.includes(square));
          const playable = isLegal && !locked;
          const last = frame.square === square;
          const flipIndex = changed?.flipped.indexOf(square) ?? -1;
          const mark = marks?.get(square);
          const ghost = preview?.find(disc => disc.square === square);
          const pale = ((square >> 3) + (square & 7)) % 2 === 0;
          const label = squareName(square);
          return (
            <button type="button" key={square} className={'board-cell' + (pale ? ' pale' : '') + (mark?.best ? ' best' : '')}
              aria-label={label} disabled={!onMove} aria-disabled={!playable} data-legal={playable || undefined}
              onClick={() => playable && onMove?.(square)}
              onMouseEnter={() => onHover?.(isLegal ? square : null)}>
              {side !== 0 && (
                <span aria-hidden="true"
                  key={flipIndex >= 0 || changed?.square === square ? 'move-' + frame.square : 'still'}
                  className={['stone', stoneColor(side), flipIndex >= 0 ? 'flip' : '', changed?.square === square ? 'placed' : '', highlight?.includes(square) ? 'highlight' : ''].join(' ')}
                  style={flipIndex >= 0 ? { '--flip-delay': (flipIndex * 25) + 'ms' } as CSSProperties : undefined}>
                  {flipIndex >= 0 && <span className={'before-flip ' + stoneColor(-side)} />}
                  {last && <span className="last-move" />}
                </span>
              )}
              {ghost ? <span className={'stone ghost ' + stoneColor(ghost.side)}>{ghost.number}</span> :
                mark ? <span className={'board-mark' + (mark.faint ? ' faint' : '')}>{mark.value}{mark.exact && <small>{t('analysis.exact')}</small>}</span> :
                isLegal && <span className={'legal-dot ' + stoneColor(game.toPlay)} aria-hidden="true" />}
            </button>
          );
        })}
      </div>
      {overlay}
    </div>
  );
}

export function describeSide(game: Game) {
  return 'common.' + stoneColor(game.toPlay);
}
