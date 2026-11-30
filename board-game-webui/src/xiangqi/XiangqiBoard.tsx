import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { moveFrom, moveTo, squareName, type Move, type Square } from './actions';
import { inCheck, legalMoves, PIECES, type Position } from './board';
import '../styles/xiangqi.css';

const files = Array.from({ length: 9 }, (_, index) => index);
const ranks = Array.from({ length: 10 }, (_, index) => index);
const squares = ranks.flatMap(row => files.map(col => row * 9 + col));
const chineseFiles = '一二三四五六七八九';
const keys: Record<string, [number, number]> = {
  ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0],
};
const boardMarks = [
  [1, 2], [7, 2], [1, 7], [7, 7],
  ...[3, 6].flatMap(row => [0, 2, 4, 6, 8].map(file => [file, row])),
];

/** A candidate's score, written on its destination point. */
export interface XiangqiMark {
  move: Move;
  label: string;
  best: boolean;
  rank?: number;
  /** Faded while the moves of another piece are being inspected. */
  dim?: boolean;
}

export interface XiangqiPreview {
  square: Square;
  piece: number;
  step?: number;
}

interface Props {
  position: Position;
  flipped?: boolean;
  compact?: boolean;
  disabled?: boolean;
  onMove?: (move: Move) => void;
  allow?: (move: Move) => boolean;
  last?: Move | null;
  arrow?: Move;
  /** Several arrows at once. Overrides `arrow`. */
  arrows?: readonly Move[];
  marks?: readonly XiangqiMark[];
  preview?: readonly XiangqiPreview[];
  focus?: Square | null;
  targets?: readonly Square[];
  onHover?: (square: Square | null) => void;
}

export function XiangqiPiece({ piece, checked, ghost, step }: {
  piece: number; checked?: boolean; ghost?: boolean; step?: number;
}) {
  const { t } = useTranslation();
  const key = PIECES[piece];
  return <span className={'xiangqi-piece ' + (piece <= 7 ? 'red' : 'black') +
    (checked ? ' checked' : '') + (ghost ? ' ghost' : '')} title={t('xiangqi.pieceNames.' + key)} aria-hidden="true">
    {t('xiangqi.pieces.' + key)}
    {step !== undefined && <span className="xiangqi-step">{step}</span>}
  </span>;
}

function BoardLines() {
  return <svg className="xiangqi-lines" viewBox="0 0 9 10" aria-hidden="true">
    <g stroke="#5c3c23" strokeWidth="1" fill="none">
      <rect x=".3" y=".3" width="8.4" height="9.4" strokeWidth="2" vectorEffect="non-scaling-stroke" />
      {ranks.map(rank => <path key={rank} d={`M.5 ${rank + .5}H8.5`} vectorEffect="non-scaling-stroke" />)}
      {files.map(file => <path key={file} vectorEffect="non-scaling-stroke" d={file === 0 || file === 8
        ? `M${file + .5} .5V9.5`
        : `M${file + .5} .5V4.5 M${file + .5} 5.5V9.5`} />)}
      <path d="M3.5 .5l2 2 M5.5 .5l-2 2 M3.5 7.5l2 2 M5.5 7.5l-2 2" vectorEffect="non-scaling-stroke" />
      {boardMarks.map(([file, row]) => {
        const corners = (file === 0 ? [1] : file === 8 ? [-1] : [-1, 1]).flatMap(dx => [-1, 1].map(dy => {
          const x = file + .5 + dx * .08, y = row + .5 + dy * .08;
          return `M${x + dx * .16} ${y}H${x}v${dy * .16}`;
        }));
        return <path key={row * 9 + file} d={corners.join(' ')} vectorEffect="non-scaling-stroke" />;
      })}
    </g>
    <g className="xiangqi-river" fill="#5c3c23" fillOpacity=".7" fontSize=".46" textAnchor="middle"
      dominantBaseline="central" letterSpacing=".4">
      <text x="2.5" y="5">楚 河</text><text x="6.5" y="5">漢 界</text>
    </g>
  </svg>;
}

function pointAt(index: number, flipped: boolean) {
  const row = Math.floor(index / 9), col = index % 9;
  return flipped ? row * 9 + 8 - col : (9 - row) * 9 + col;
}

function screenPoint(square: Square, flipped: boolean) {
  const index = pointAt(square, flipped);
  return [index % 9 + .5, Math.floor(index / 9) + .5];
}

function Arrow({ move, flipped, end, rank }: { move: Move; flipped: boolean; end: 'piece' | 'mark' | 'empty'; rank?: number }) {
  const [x1, y1] = screenPoint(moveFrom(move), flipped);
  const [x2, y2] = screenPoint(moveTo(move), flipped);
  const length = Math.hypot(x2 - x1, y2 - y1);
  const dx = (x2 - x1) / length, dy = (y2 - y1) / length;
  const pieceInset = .46;
  // Stop at the piece's rim, or just short of a score written on an empty destination.
  const endInset = end === 'piece' ? pieceInset : end === 'mark' ? .28 : .16;
  const startX = x1 + dx * pieceInset, startY = y1 + dy * pieceInset;
  const tipX = x2 - dx * endInset, tipY = y2 - dy * endInset;
  // Keep the head within the space between the pieces on an adjacent capture.
  const headLength = Math.min(.26, (length - pieceInset - endInset) * .8);
  const headX = tipX - dx * headLength, headY = tipY - dy * headLength;
  const point = (x: number, y: number, offset: number) => [x - dy * offset, y + dx * offset].join(',');
  const points = [
    point(startX, startY, .047), point(headX, headY, .047), point(headX, headY, .15),
    point(tipX, tipY, 0),
    point(headX, headY, -.15), point(headX, headY, -.047), point(startX, startY, -.047),
  ];
  return <polygon className="xiangqi-arrow" data-move={move} data-hub-rank={rank}
    style={rank === undefined ? undefined : { '--hub-rank': rank } as CSSProperties} points={points.join(' ')} />;
}

export function XiangqiBoard({ position, flipped = false, compact = false, disabled = false, onMove, allow,
  last = position.moves.at(-1), arrow, arrows, marks, preview, focus, targets, onHover }: Props) {
  const { t, i18n } = useTranslation();
  const [tab, setTab] = useState<Square | null>(null);
  const [selection, setSelection] = useState<{ position: Position; square: Square } | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const prior = useRef(position);
  const interactive = Boolean(onMove && !disabled);
  const selected = selection?.position === position && interactive ? selection.square : null;
  const legal = useMemo(() => interactive ? legalMoves(position) : [], [interactive, position]);
  const homeMoves = new Map<Square, Move>();
  if (allow && preview) {
    for (const move of legal) {
      const to = moveTo(move);
      if (allow(move) && preview.some(item => item.square === to && item.step === undefined)) homeMoves.set(to, move);
    }
  }
  const selectedTargets = new Map<Square, Move>();
  for (const move of legal) {
    if (allow && !allow(move)) continue;
    if (moveFrom(move) === selected) selectedTargets.set(moveTo(move), move);
  }
  const checked = useMemo(() => inCheck(position) ? (position.turn === 'red' ? 7 : 14) : 0, [position]);
  const isChinese = i18n.resolvedLanguage?.startsWith('zh');
  const firstTab = tab ?? homeMoves.keys().next().value ?? 4;
  const shownArrows = arrows ?? (arrow === undefined ? [] : [arrow]);
  const occupied = (square: Square) => Boolean(position.cells[square] || preview?.some(piece => piece.square === square));
  // One mark per point: when two candidates share a destination, the higher-ranked one (listed first) is shown.
  const markAt = new Map<Square, XiangqiMark>();
  for (const mark of marks ?? []) if (!markAt.has(moveTo(mark.move))) markAt.set(moveTo(mark.move), mark);

  useLayoutEffect(() => {
    const previous = prior.current;
    prior.current = position;
    if (last == null || previous.moves.length + 1 !== position.moves.length ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const from = grid.current?.querySelector(`[data-point="${moveFrom(last)}"]`)?.getBoundingClientRect();
    const to = grid.current?.querySelector(`[data-point="${moveTo(last)}"]`);
    const piece = to?.querySelector('.xiangqi-piece');
    const destination = to?.getBoundingClientRect();
    if (from && destination && piece) {
      const animation = piece.animate([
        { transform: `translate(${from.x - destination.x}px, ${from.y - destination.y}px)` },
        { transform: 'translate(0, 0)' },
      ], { duration: 140, easing: 'ease-out' });
      return () => animation.cancel();
    }
  }, [last, position]);

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === 'Escape') {
      setSelection(null);
      return;
    }
    const offset = keys[event.key];
    if (!offset) return;
    event.preventDefault();
    const row = Math.min(9, Math.max(0, Math.floor(index / 9) + offset[0]));
    const col = Math.min(8, Math.max(0, index % 9 + offset[1]));
    grid.current?.querySelector<HTMLButtonElement>(`[data-point="${pointAt(row * 9 + col, flipped)}"]`)?.focus();
  }

  function labels(top: boolean) {
    const red = top ? flipped : !flipped;
    return <div className={'xiangqi-files ' + (top ? 'top' : 'bottom')} aria-hidden="true">
      {files.map(file => {
        const number = top ? file : 8 - file;
        return <span key={file}>{red && isChinese ? chineseFiles[number] : number + 1}</span>;
      })}
    </div>;
  }

  return <div className={'xiangqi-board' + (compact ? ' compact' : '') + (flipped ? ' flipped' : '')}>
    {!compact && labels(true)}
    <div className="xiangqi-wood">
      <div className="xiangqi-grid" ref={grid} role="group" aria-label={t('xiangqi.board')} onMouseLeave={() => onHover?.(null)}>
        <BoardLines />
        {/* Drawn before the points so pieces and score marks stay on top of the arrows. */}
        {shownArrows.length > 0 && <svg className="xiangqi-arrows" viewBox="0 0 9 10" aria-hidden="true">
          {shownArrows.map(move => <Arrow key={move} move={move} flipped={flipped}
            rank={compact ? marks?.find(mark => mark.move === move)?.rank : undefined}
            end={occupied(moveTo(move)) ? 'piece' : markAt.has(moveTo(move)) ? 'mark' : 'empty'} />)}
        </svg>}
        {squares.map(index => {
          const square = pointAt(index, flipped);
          const piece = position.cells[square];
          const name = squareName(square);
          const ghosts = preview?.filter(item => item.square === square) ?? [];
          const target = selectedTargets.has(square) || targets?.includes(square);
          const isLast = last != null && (moveFrom(last) === square || moveTo(last) === square);
          const own = piece > 0 && (piece <= 7) === (position.turn === 'red');
          const homeMove = homeMoves.get(square);
          const mark = markAt.get(square);
          const markStyle = mark?.rank === undefined ? undefined : { '--hub-rank': mark.rank } as CSSProperties;
          const active = allow && preview ? homeMove !== undefined : interactive && (own || selected !== null);
          const highlighted = focus === square || (homeMove !== undefined && moveFrom(homeMove) === focus);
          const className = 'xiangqi-point' + (selected === square ? ' selected' : '') + (target && piece ? ' capture' : '') +
            (isLast ? ' xiangqi-last-move' : '') + (highlighted ? ' focus' : '');
          const content = <>
            {piece > 0 && <XiangqiPiece piece={piece} checked={piece === checked} />}
            {!piece && target && <i className="xiangqi-target" aria-hidden="true" />}
            {ghosts.map(ghost => <XiangqiPiece key={ghost.step ?? 0} piece={ghost.piece} ghost step={ghost.step} />)}
            {mark && mark.best && !mark.dim && !piece && !ghosts.length && <i className="xiangqi-mark-ring"
              data-hub-rank={mark.rank} style={markStyle} aria-hidden="true" />}
            {mark && <span className={'xiangqi-mark' + (mark.best ? ' best' : '') + (mark.dim ? ' dim' : '') +
              (piece || ghosts.length ? ' on-piece' : '')} data-move={mark.move} data-hub-rank={mark.rank}
              style={markStyle} aria-hidden="true">{mark.label}</span>}
          </>;
          const ariaLabel = piece ? t('xiangqi.at', { point: name, piece: t('xiangqi.pieceNames.' + PIECES[piece]) }) : name;
          const hover = () => onHover?.(square);
          const common = { className, 'data-point': square, 'data-square': name, 'data-piece': piece || undefined };
          return onMove ? <button key={square} {...common} type="button" aria-label={ariaLabel} aria-disabled={!active}
            aria-pressed={homeMoves.size || !own ? undefined : selected === square} tabIndex={firstTab === square ? 0 : -1}
            onMouseEnter={hover} onFocus={() => { setTab(square); hover(); }} onBlur={() => onHover?.(null)}
            onKeyDown={event => onKeyDown(event, index)} onClick={() => {
              const move = homeMove ?? selectedTargets.get(square);
              if (move !== undefined) {
                setSelection(null);
                onMove(move);
              } else {
                setSelection(interactive && !(allow && preview) && square !== selected && own ? { position, square } : null);
              }
            }}>{content}</button> : <span key={square} {...common} aria-label={ariaLabel} role="img">{content}</span>;
        })}
      </div>
    </div>
    {!compact && labels(false)}
  </div>;
}
