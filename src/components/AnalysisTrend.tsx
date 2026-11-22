import { Area, AreaChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useTranslation } from 'react-i18next';

export interface TrendPoint { ply: number; winRate: number | null }

export default function AnalysisTrend({ points, cursor, navigate }: {
  points: TrendPoint[]; cursor: number; navigate: (ply: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <section className="panel trend-panel">
      <h2>{t('analysis.trend')}</h2>
      <div className="eval-chart">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <AreaChart
            data={points}
            margin={{ top: 8, right: 12, bottom: 0, left: 0 }}
            onClick={({ activeLabel }) => {
              if (activeLabel !== undefined && Number.isFinite(Number(activeLabel))) navigate(Number(activeLabel));
            }}
          >
            <XAxis dataKey="ply" tick={{ fill: 'var(--text-muted)', fontSize: 11 }} axisLine={false} tickLine={false} />
            <YAxis width={39} domain={[0, 100]} ticks={[0, 50, 100]} tickFormatter={rate => rate + '%'} tick={{ fill: 'var(--text-muted)', fontSize: 11 }} axisLine={false} tickLine={false} />
            <Tooltip trigger="click" cursor={false} content={() => null} />
            <ReferenceLine y={50} stroke="var(--text-faint)" strokeDasharray="4 4" />
            <ReferenceLine x={cursor} stroke="var(--text-muted)" />
            <Area type="monotone" dataKey="winRate" stroke="var(--primary)" strokeWidth={2} fill="var(--primary-soft)"
              fillOpacity={1} isAnimationActive={false} connectNulls={false} dot={{ r: 2, strokeWidth: 0, fill: 'var(--primary)' }} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}
