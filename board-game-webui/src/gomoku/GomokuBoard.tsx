import { useState, type CSSProperties, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { AREA, CENTER, SIZE, isLegal, squareName, type Position } from './board';

const points = Array.from({ length: AREA }, (_, i) => i);
const labels = points.slice(0, SIZE);
const stars = new Set([48, 56, CENTER, 168, 176]);
const offsets: Record<string, [number, number]> = {
  ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0],
};

export interface BoardMark {
  value: string;
  description: string;
  kind: 'opening' | 'estimate' | 'proof';
  rank?: number;
}

interface Props {
  board: Position;
  onMove?: (square: number) => void;
  allow?: (square: number) => boolean;
  focus?: number | null;
  onHover?: (square: number | null) => void;
  marks?: ReadonlyMap<number, BoardMark | string>;
  preview?: { square: number; side: number; number?: number }[];
  compact?: boolean;
  showLast?: boolean;
}

export function GomokuBoard({ board, onMove, allow, focus, onHover, marks, preview, compact, showLast = true }: Props) {
  const { t } = useTranslation();
  const [tab, setTab] = useState(CENTER);
  const last = showLast ? board.moves.at(-1) : undefined;
  const lineStart = Math.min(...board.line), lineEnd = Math.max(...board.line);
  const dx = lineEnd % SIZE - lineStart % SIZE, dy = Math.floor(lineEnd / SIZE) - Math.floor(lineStart / SIZE);

  function moveFocus(event: KeyboardEvent<HTMLButtonElement>, square: number) {
    const offset = offsets[event.key];
    if (!offset) return;
    event.preventDefault();
    const row = Math.min(SIZE - 1, Math.max(0, Math.floor(square / SIZE) + offset[0]));
    const col = Math.min(SIZE - 1, Math.max(0, square % SIZE + offset[1]));
    const next = row * SIZE + col;
    event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`[data-point="${next}"]`)?.focus();
  }

  return (
    <div className={'gomoku-board' + (compact ? ' compact' : '')}>
      {!compact && <>
        <div className="gomoku-cols" aria-hidden="true">{labels.map(i => <span key={i}>{String.fromCharCode(65 + i)}</span>)}</div>
        <div className="gomoku-rows" aria-hidden="true">{labels.map(i => <span key={i}>{i + 1}</span>)}</div>
      </>}
      <div className="gomoku-wood">
        <div className="gomoku-grid" role="group" aria-label={t('gomoku.board')} onMouseLeave={() => onHover?.(null)}>
          {points.map(square => {
            const side = board.cells[square];
            const legal = Boolean(onMove && isLegal(board, square) && (!allow || allow(square)));
            const ghost = preview?.find(item => item.square === square);
            const mark = marks?.get(square);
            const label = side ? t('gomoku.at', { point: squareName(square), stone: t(side === 1 ? 'common.black' : 'common.white') }) : squareName(square);
            const className = 'gomoku-point' + (focus === square ? ' focus' : '');
            const piece = side ? <span className={'gomoku-stone ' + (side === 1 ? 'black' : 'white') + (last === square ? ' last' : '')} />
              : ghost ? <span className={'gomoku-stone ghost ' + (ghost.side === 1 ? 'black' : 'white')}>{ghost.number}</span>
              : typeof mark === 'string' ? <span className="gomoku-mark-plain">{mark}</span>
              : mark ? <span className="gomoku-mark" data-kind={mark.kind} data-hub-rank={mark.rank}
                style={mark.rank === undefined ? undefined : { '--hub-rank': mark.rank } as CSSProperties}
                aria-hidden="true">{mark.value}</span>
              : stars.has(square) ? <i className="gomoku-star" /> : null;
            return onMove
              ? <button type="button" key={square} className={className} data-point={square} data-stone={side || undefined}
                aria-label={label} aria-description={typeof mark === 'object' ? mark.description : undefined}
                title={typeof mark === 'object' ? mark.description : undefined}
                aria-disabled={!legal} tabIndex={tab === square ? 0 : -1}
                onFocus={() => setTab(square)} onClick={() => { if (legal) onMove(square); }}
                onKeyDown={event => moveFocus(event, square)} onMouseEnter={() => onHover?.(square)}>
                {piece}
              </button>
              : <span key={square} className={className} aria-hidden="true">{piece}</span>;
          })}
          {board.line.length > 0 && <span aria-hidden="true" className="gomoku-win-line" style={{
            '--line-x': (lineStart % SIZE + .5) / SIZE * 100 + '%',
            '--line-y': (Math.floor(lineStart / SIZE) + .5) / SIZE * 100 + '%',
            '--line-length': Math.hypot(dx, dy) / SIZE * 100 + '%',
            '--line-angle': Math.atan2(dy, dx) + 'rad',
          } as CSSProperties} />}
        </div>
      </div>
    </div>
  );
}
