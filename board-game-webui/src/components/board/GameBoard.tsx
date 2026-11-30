import { useTranslation } from 'react-i18next';
import { useEffect, useRef } from 'react';
import { BLACK, WHITE, counts, squareName } from '../../engine/board';
import { stoneColor, type Frame } from '../../game/state';
import { Board } from './Board';
import type { ComponentProps, ReactNode } from 'react';

interface Props extends ComponentProps<typeof Board> { passedSide?: number; humanSide?: number }

/** The playing board plus the transient "X passes" notice. */
export function GameBoard({ passedSide, humanSide, ...props }: Props) {
  const { t } = useTranslation();
  return <Board {...props} overlay={<>
    {props.overlay}
    {passedSide !== undefined && <div className="board-toast" role="status">
      {humanSide === undefined ? t('common.pass', { side: t('common.' + stoneColor(passedSide)) })
        : t(passedSide === humanSide ? 'ai.youPass' : 'ai.aiPass')}
    </div>}
  </>} />;
}

/** Disc counts as large numerals; the side to move is underlined in brass. */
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

/** The game record as a plain table: move number, side, square, discs flipped. Newest move kept in view. */
export function MoveTable({ frames, cursor, onSelect }: {
  frames: Frame[]; cursor: number; onSelect?: (ply: number) => void;
}) {
  const { t } = useTranslation();
  const body = useRef<HTMLDivElement>(null);
  const moves = frames.flatMap((frame, ply) => frame.square === null ? [] : [{ ply, frame }]);
  useEffect(() => {
    const row = body.current?.querySelector<HTMLElement>('[aria-current="step"]');
    const box = body.current;
    if (!row || !box) return;
    // Scroll only the table, never the page.
    if (row.offsetTop < box.scrollTop) box.scrollTop = row.offsetTop - 34;
    else if (row.offsetTop + row.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = row.offsetTop + row.offsetHeight - box.clientHeight;
  }, [cursor, moves.length]);
  if (!moves.length) return <p className="muted">{t('analysis.noMoves')}</p>;
  return (
    <div className="moves-table" ref={body}>
      <table className="num">
        <thead><tr><th scope="col">#</th><th scope="col">{t('moves.side')}</th><th scope="col">{t('moves.square')}</th><th scope="col">{t('moves.flips')}</th></tr></thead>
        <tbody>
          {moves.map(({ ply, frame }) => frame.square !== null && (
            <tr key={ply} aria-current={ply === cursor ? 'step' : undefined} className={ply > cursor ? 'future' : undefined}>
              <td>{ply}</td>
              <td><i className={'disc ' + stoneColor(frame.side)} aria-label={t('common.' + stoneColor(frame.side))} /></td>
              <td>{onSelect
                ? <button type="button" className="move-link" aria-label={t('analysis.goTo', { n: ply })} onClick={() => onSelect(ply)}>{squareName(frame.square)}</button>
                : squareName(frame.square)}{frame.passed && <span className="pass-note">{t('moves.passNote')}</span>}</td>
              <td>{frame.flipped.length}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
