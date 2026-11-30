import { useTranslation } from 'react-i18next';
import { BLACK, counts, type Game } from '../engine/board';
import { Modal } from './ui/Modal';

export function GameOverDialog({ open, game, side, onClose, onAgain, onReview }: {
  open: boolean; game: Game; side?: number; onClose: () => void; onAgain: () => void; onReview?: () => void;
}) {
  const { t } = useTranslation();
  const [black, white] = counts(game);
  const title = black === white ? 'draw' : side === undefined ? (black > white ? 'blackWins' : 'whiteWins')
    : (side === BLACK) === (black > white) ? 'youWin' : 'youLose';
  return (
    <Modal open={open} onOpenChange={value => !value && onClose()} title={t('over.' + title)}>
      <div className="final" aria-label={t('common.black') + ' ' + black + ', ' + t('common.white') + ' ' + white}>
        <span><i className="disc black" /><strong className="num">{black}</strong></span>
        <span className="final-sep" aria-hidden="true">:</span>
        <span><strong className="num">{white}</strong><i className="disc white" /></span>
      </div>
      <div className="btn-row over-actions">
        <button className="btn" type="button" onClick={onClose}>{t('over.view')}</button>
        {onReview && <button className="btn" type="button" onClick={onReview}>
          <ChartLine size={16} aria-hidden="true" />{t('over.review')}
        </button>}
        <button className="btn primary" type="button" onClick={onAgain}>{t('over.again')}</button>
      </div>
    </Modal>
  );
}
import { ChartLine } from 'lucide-react';
