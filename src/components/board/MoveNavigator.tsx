import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';

export function MoveNavigator({ cursor, total, onNavigate }: { cursor: number; total: number; onNavigate: (ply: number) => void }) {
  const { t } = useTranslation();
  return (
    <div className="move-navigator">
      <button className="button icon-button" type="button" aria-label={t('analysis.first')} disabled={cursor === 0} onClick={() => onNavigate(0)}><ChevronsLeft size={18} /></button>
      <button className="button icon-button" type="button" aria-label={t('analysis.previous')} disabled={cursor === 0} onClick={() => onNavigate(cursor - 1)}><ChevronLeft size={18} /></button>
      <span aria-live="polite" className="ply-label">{t('analysis.move', { current: cursor, total })}</span>
      <button className="button icon-button" type="button" aria-label={t('analysis.next')} disabled={cursor === total} onClick={() => onNavigate(cursor + 1)}><ChevronRight size={18} /></button>
      <button className="button icon-button" type="button" aria-label={t('analysis.last')} disabled={cursor === total} onClick={() => onNavigate(total)}><ChevronsRight size={18} /></button>
    </div>
  );
}
