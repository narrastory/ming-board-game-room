import { useTranslation } from 'react-i18next';
import { BLACK, WHITE, counts } from '../../engine/board';
import { stoneColor, type Frame } from '../../game/state';
import { Board } from './Board';
import type { ComponentProps, ReactNode } from 'react';

interface Props extends ComponentProps<typeof Board> { passedSide?: number }

/** The playing board plus the transient "X passes" notice. */
export function GameBoard({ passedSide, ...props }: Props) {
  const { t } = useTranslation();
  return <Board {...props} overlay={passedSide === undefined ? props.overlay :
    <div className="board-toast" role="status">{t('common.pass', { side: t('common.' + stoneColor(passedSide)) })}</div>} />;
}

/** Disc counts as large numerals; the side to move is underlined in mint. */
export function Scoreboard({ frame, status, names }: { frame: Frame; status?: ReactNode; names?: [string, string] }) {
  const { t } = useTranslation();
  const { game, terminal } = frame;
  const totals = counts(game);
  const turn = (
    terminal ? t('common.gameOver') : t('common.toMove', { side: t('common.' + stoneColor(game.toPlay)) })
  );
  return (
    <div className="scoreboard">
      {[BLACK, WHITE].map((side, i) => (
        <div key={side} className={'tally ' + stoneColor(side) + (!terminal && game.toPlay === side ? ' to-move' : '')}>
          <span className={'disc ' + stoneColor(side)} aria-hidden="true" />
          <strong className="num" aria-label={t('common.' + stoneColor(side)) + ' ' + totals[i]}>{totals[i]}</strong>
          <span className="tally-name">{names?.[i] ?? t('common.' + stoneColor(side))}</span>
        </div>
      ))}
      <p className="turn" aria-live="polite">{status ?? turn}</p>
    </div>
  );
}

/** The game record written the traditional Othello way: each move's number in the square it was played. */
export function Scoresheet({ frames, cursor, onSelect }: {
  frames: Frame[]; cursor: number; onSelect?: (ply: number) => void;
}) {
  const { t } = useTranslation();
  const played = new Map<number, { ply: number; side: number }>();
  frames.forEach((frame, ply) => { if (frame.square !== null) played.set(frame.square, { ply, side: frame.side }); });
  const start: Record<number, number> = { 27: WHITE, 28: BLACK, 35: BLACK, 36: WHITE };
  return (
    <div className="sheet" role="group" aria-label={t('common.history')}>
      {Array.from({ length: 64 }, (_, square) => {
        const entry = played.get(square);
        if (!entry) {
          return <span key={square} className="sheet-sq">{start[square] && <i className={'disc ' + stoneColor(start[square])} />}</span>;
        }
        const future = entry.ply > cursor;
        const content = <i className={'disc ' + stoneColor(entry.side)}>{entry.ply}</i>;
        const className = 'sheet-sq' + (entry.ply === cursor ? ' current' : '') + (future ? ' future' : '');
        return onSelect
          ? <button key={square} type="button" className={className} aria-label={t('analysis.goTo', { n: entry.ply })} onClick={() => onSelect(entry.ply)}>{content}</button>
          : <span key={square} className={className}>{content}</span>;
      })}
    </div>
  );
}
