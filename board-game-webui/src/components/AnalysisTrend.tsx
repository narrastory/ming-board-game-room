import { Area, AreaChart, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useTranslation } from 'react-i18next';
import { findTurningPoint, smoothTrend, type TrendPoint } from '../game/trend';

/** Win rate by move. Clicking a point opens the position and shows its original value. */
export default function AnalysisTrend({ points, cursor, navigate, review }: {
  points: TrendPoint[]; cursor: number; navigate: (ply: number) => void; review?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const format = new Intl.NumberFormat(i18n.resolvedLanguage, { maximumFractionDigits: 1 });
  const chart = smoothTrend(points);
  const turningPly = review ? findTurningPoint(points) : undefined;
  const turning = turningPly === undefined ? undefined : chart.find(point => point.ply === turningPly);
  return (
    <ResponsiveContainer width="100%" height="100%" minWidth={0}>
      <AreaChart data={chart} margin={{ top: turning ? 22 : 6, right: 4, bottom: 0, left: 0 }}
        onClick={({ activeLabel }) => {
          if (activeLabel !== undefined && Number.isFinite(Number(activeLabel))) navigate(Number(activeLabel));
        }}>
        <XAxis dataKey="ply" tick={{ fill: 'var(--mist-2)', fontSize: 11 }} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={24} />
        <YAxis width={34} domain={[0, 100]} ticks={[0, 50, 100]} tickFormatter={rate => rate + '%'} tick={{ fill: 'var(--mist-2)', fontSize: 11 }} axisLine={false} tickLine={false} />
        <Tooltip trigger="click" cursor={false} content={({ active, payload }) => {
          const value = payload?.[0]?.payload?.winRate;
          return active && typeof value === 'number'
            ? <div className="trend-tooltip">{t('analysis.trendRaw', { n: format.format(value) })}</div> : null;
        }} />
        <ReferenceLine y={50} stroke="var(--rule)" />
        <ReferenceLine x={cursor} stroke="var(--brass)" strokeWidth={1.5} />
        <Area type="linear" dataKey="trend" baseValue={0} stroke="var(--ivory)" strokeWidth={1.5} fill="var(--ivory)" fillOpacity={0.07}
          isAnimationActive={false} connectNulls={false} dot={{ r: 1.6, fill: 'var(--ivory)', strokeWidth: 0 }} activeDot={{ r: 3, fill: 'var(--brass)', strokeWidth: 0 }} />
        {turning && turning.trend !== null && <ReferenceDot x={turning.ply} y={turning.trend} r={5}
          fill="var(--alarm)" stroke="none" label={{ value: t('analysis.turningPoint'), position: 'top', className: 'trend-turning-label' }}
          onClick={() => navigate(turning.ply)} />}
      </AreaChart>
    </ResponsiveContainer>
  );
}
