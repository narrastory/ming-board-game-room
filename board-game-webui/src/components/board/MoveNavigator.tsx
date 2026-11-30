import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { useEffect, useEffectEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

// oxlint-disable-next-line react/only-export-components -- The shortcuts share the navigator's controls.
export function useMoveShortcuts(cursor: number, total: number, onNavigate: (ply: number) => void, enabled = true) {
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey ||
        (event.target as Element | null)?.closest?.('input,textarea,select,[contenteditable],[role=dialog],[role=tablist],[role=slider]') ||
        document.querySelector('[role=dialog][data-state=open]')) return;
    const ply = { ArrowLeft: cursor - 1, ArrowRight: cursor + 1, Home: 0, End: total }[event.key];
    if (typeof ply !== 'number') return;
    event.preventDefault();
    onNavigate(ply);
  });
  useEffect(() => {
    if (!enabled) return;
    const handle = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  }, [enabled]);
}

export function MoveNavigator({ cursor, total, onNavigate, endAction }: {
  cursor: number; total: number; onNavigate: (ply: number) => void; endAction?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="navigator">
      <button className="btn icon quiet" type="button" aria-label={t('analysis.first')} title={t('analysis.firstTitle')} disabled={cursor === 0} onClick={() => onNavigate(0)}><ChevronsLeft size={18} /></button>
      <button className="btn icon" type="button" aria-label={t('analysis.previous')} title={t('analysis.previousTitle')} disabled={cursor === 0} onClick={() => onNavigate(cursor - 1)}><ChevronLeft size={18} /></button>
      <span aria-live="polite" className="ply num">{cursor === 0
        ? t(total ? 'analysis.startOf' : 'analysis.start', { total }) : t('analysis.move', { current: cursor, total })}</span>
      <button className="btn icon" type="button" aria-label={t('analysis.next')} title={t('analysis.nextTitle')} disabled={cursor === total} onClick={() => onNavigate(cursor + 1)}><ChevronRight size={18} /></button>
      <button className="btn icon quiet" type="button" aria-label={t('analysis.last')} title={t('analysis.lastTitle')} disabled={cursor === total} onClick={() => onNavigate(total)}><ChevronsRight size={18} /></button>
      {endAction && <div className="navigator-end">{endAction}</div>}
    </div>
  );
}
