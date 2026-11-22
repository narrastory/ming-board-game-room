import { useTranslation } from 'react-i18next';
import { BLACK, counts, type Game } from '../engine/board';
import { Modal } from './ui/Modal';

export function GameOverDialog({ open, game, side, onClose, onAgain }: {
  open: boolean; game: Game; side?: number; onClose: () => void; onAgain: () => void;
}) {
  const { t } = useTranslation();
  const [black, white] = counts(game);
  const title = black === white ? 'draw' : side === undefined ? (black > white ? 'blackWins' : 'whiteWins')
    : (side === BLACK) === (black > white) ? 'youWin' : 'youLose';
  return (
    <Modal open={open} onOpenChange={value => !value && onClose()} title={t('over.' + title)}>
      <div className="final-score">
        <span className="score-stone black" aria-label={t('common.black')} />
        <strong>{black} : {white}</strong>
        <span className="score-stone white" aria-label={t('common.white')} />
      </div>
      <div className="button-row modal-actions">
        <button className="button primary" type="button" onClick={onAgain}>{t('over.again')}</button>
        <button className="button" type="button" onClick={onClose}>{t('over.view')}</button>
      </div>
    </Modal>
  );
}
