import { useTranslation } from 'react-i18next';
import { BLACK, WHITE, counts } from '../../engine/board';
import { stoneColor } from '../../game/state';
import { Board } from './Board';
import type { ComponentProps } from 'react';

interface Props extends ComponentProps<typeof Board> { thinking?: boolean; passedSide?: number }

export function GameBoard({ thinking, passedSide, ...props }: Props) {
  const { t } = useTranslation();
  const { game, terminal } = props.frame;
  const totals = counts(game);
  return (
    <>
      <div className="score-bar">
        {[BLACK, WHITE].map((side, i) => (
          <div key={side} className={'score-side ' + stoneColor(side) + '-score' + (!terminal && game.toPlay === side ? ' active' : '')}>
            <span className={'score-stone ' + stoneColor(side)} aria-hidden="true" />
            <span>{t('common.' + stoneColor(side))}</span><strong>{totals[i]}</strong>
          </div>
        ))}
        <span className="score-turn" aria-live="polite">
          {terminal ? t('common.gameOver') : thinking ? <>{t('ai.thinking')}<span className="thinking-dots" aria-hidden="true"><i>.</i><i>.</i><i>.</i></span></> : t('common.toMove', { side: t('common.' + stoneColor(game.toPlay)) })}
        </span>
      </div>
      <Board {...props} overlay={passedSide === undefined ? props.overlay :
        <div className="pass-toast" role="status">{t('common.pass', { side: t('common.' + stoneColor(passedSide)) })}</div>} />
    </>
  );
}
