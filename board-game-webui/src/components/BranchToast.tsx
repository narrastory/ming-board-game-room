import { useTranslation } from 'react-i18next';
import type { BranchNotice } from '../game/useBranchUndo';

export function BranchToast({ branch, onUndo }: { branch?: BranchNotice; onUndo: () => void }) {
  const { t } = useTranslation();
  if (!branch) return null;
  return <div className="board-toast action branch-toast">
    <p role="status">{t('analysis.branched', { n: branch.ply, m: branch.removed })}</p>
    <button className="btn" type="button" onClick={onUndo}>{t('analysis.undoBranch')}</button>
  </div>;
}
