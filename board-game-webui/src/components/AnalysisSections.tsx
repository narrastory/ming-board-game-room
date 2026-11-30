import { lazy, Suspense, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TrendPoint } from '../game/trend';

const TrendChart = lazy(() => import('./AnalysisTrend'));

export function ScorePanel({ children, note, previousPly, currentPly, title = 'analysis.score', empty }: {
  children?: ReactNode; note?: ReactNode; previousPly?: number; currentPly?: number;
  title?: string; empty?: ReactNode;
}) {
  const { t } = useTranslation();
  return <section className="section analysis-score" data-previous-ply={previousPly}>
    <h2>{t(title)}</h2>
    {empty !== undefined ? <div className="analysis-score-opening"><p className="hint-text">{empty}</p></div> : <>
      {children}
      <div className="analysis-score-note hint-text" role="status">
        {previousPly === undefined ? note : t('analysis.previousScore', { current: currentPly, n: previousPly })}
      </div>
    </>}
  </section>;
}

export function ScoreNumber({ value }: { value: number | string }) {
  return <strong key={value}>{value}</strong>;
}

export function CandidatePanel({ children, perspective, controls, previousPly, sorted }: {
  children: ReactNode; perspective?: string; controls?: ReactNode; previousPly?: number; sorted?: boolean;
}) {
  const { t } = useTranslation();
  const stale = previousPly !== undefined;
  return <section className="section analysis-candidates" data-previous-ply={previousPly}>
    <h2>{t('analysis.candidates')}
      {stale ? <span className="candidate-source">{t('analysis.previousCandidates', { n: previousPly })}</span>
        : sorted && <span className="candidate-sort">{t('analysis.sortedByVisits')}</span>}
    </h2>
    {perspective && <p className="candidate-perspective">{perspective}</p>}
    <div className={'candidate-window' + (perspective ? '' : ' compact')}
      inert={stale} tabIndex={0} role="region" aria-label={t('analysis.candidates')}>
      {children}
    </div>
    <div className="candidate-controls" inert={stale}>{controls}</div>
  </section>;
}

export function CandidateStats({ visits, maxVisits, exact }: { visits: number; maxVisits: number; exact?: boolean }) {
  const { t, i18n } = useTranslation();
  if (exact) return <span className="cand-stats cand-proven">{t('analysis.proven')}</span>;
  const width = Math.max(2, maxVisits > 0 ? Math.min(100, 100 * visits / maxVisits) : 0);
  const count = new Intl.NumberFormat(i18n.resolvedLanguage).format(visits);
  return <span className="cand-stats">
    <span className="cand-stat-track" aria-hidden="true"><span style={{ width: width + '%' }} /></span>
    <span className="num cand-visits" data-visits={visits}>{t('analysis.visits', { n: count })}</span>
  </span>;
}

export function TrendPanel({ title = 'analysis.trendTitle', points, cursor, navigate, review }: {
  title?: string; points: TrendPoint[]; cursor: number; navigate: (ply: number) => void; review?: boolean;
}) {
  const { t } = useTranslation();
  const ready = points.filter(point => point.winRate !== null).length >= 2;
  return <section className="section analysis-trend">
    <h2>{t(title)}</h2>
    {ready ? <>
      <div className="trend">
        <Suspense fallback={null}><TrendChart points={points} cursor={cursor} navigate={navigate} review={review} /></Suspense>
      </div>
      <p className="hint-text">{t('analysis.trendNote')}</p>
    </> : <p className="hint-text">{t('analysis.trendEmpty')}</p>}
  </section>;
}
