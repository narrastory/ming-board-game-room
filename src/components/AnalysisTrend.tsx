import { Area, AreaChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useTranslation } from 'react-i18next';

export interface TrendPoint { ply: number; winRate: number | null }

/** Black's win rate move by move; click to jump to that move. */
export default function AnalysisTrend({ points, cursor, navigate, title = 'analysis.trendTitle' }: {
  points: TrendPoint[]; cursor: number; navigate: (ply: number) => void; title?: string;
}) {
  const { t } = useTranslation();
  return (
    <section className="section">
      <h2>{t(title)}</h2>
      <div className="trend">
        <ResponsiveContainer width="100%" height="100%" minWidth={0}>
          <AreaChart data={points} margin={{ top: 6, right: 4, bottom: 0, left: 0 }}
            onClick={({ activeLabel }) => {
              if (activeLabel !== undefined && Number.isFinite(Number(activeLabel))) navigate(Number(activeLabel));
            }}>
            <XAxis dataKey="ply" tick={{ fill: 'var(--mist-2)', fontSize: 11 }} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={24} />
            <YAxis width={34} domain={[0, 100]} ticks={[0, 50, 100]} tickFormatter={rate => rate + '%'} tick={{ fill: 'var(--mist-2)', fontSize: 11 }} axisLine={false} tickLine={false} />
            {/* Invisible, but Recharts only reports the clicked point (activeLabel) when a tooltip exists. */}
            <Tooltip trigger="click" cursor={false} content={() => null} />
            <ReferenceLine y={50} stroke="var(--rule)" />
            <ReferenceLine x={cursor} stroke="var(--brass)" strokeWidth={1.5} />
            <Area type="linear" dataKey="winRate" baseValue={0} stroke="var(--ivory)" strokeWidth={1.5} fill="var(--ivory)" fillOpacity={0.07}
              isAnimationActive={false} connectNulls={false} dot={{ r: 1.6, fill: 'var(--ivory)', strokeWidth: 0 }} activeDot={{ r: 3, fill: 'var(--brass)', strokeWidth: 0 }} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}
