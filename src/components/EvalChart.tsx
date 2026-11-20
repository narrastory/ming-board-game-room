import { Area, AreaChart, CartesianGrid, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export interface EvalPoint {
  ply: number;
  winrate: number | null; // black win probability, 0..100
  score: number | null;   // black disc lead
}

interface Props {
  data: EvalPoint[];
  metric: "winrate" | "score";
  current: number;
  onSelect: (ply: number) => void;
}

export function EvalChart({ data, metric, current, onSelect }: Props) {
  const domain: [number, number] = metric === "winrate" ? [0, 100] : [-64, 64];
  const mid = metric === "winrate" ? 50 : 0;
  return (
    <div className="chart">
      <ResponsiveContainer width="100%" height={170}>
        <AreaChart
          data={data}
          margin={{ top: 8, right: 8, bottom: 0, left: -18 }}
          onClick={(s) => {
            const i = Number(s?.activeLabel);
            if (Number.isFinite(i)) onSelect(i);
          }}
        >
          <ReferenceArea y1={domain[0]} y2={domain[1]} fill="#e9e7de" fillOpacity={0.9} ifOverflow="hidden" />
          <CartesianGrid strokeDasharray="3 3" stroke="var(--grid)" vertical={false} />
          <XAxis dataKey="ply" tick={{ fontSize: 11, fill: "var(--muted)" }} interval="preserveStartEnd" />
          <YAxis domain={domain} ticks={metric === "winrate" ? [0, 25, 50, 75, 100] : [-64, -32, 0, 32, 64]}
            tick={{ fontSize: 11, fill: "var(--muted)" }} />
          <ReferenceLine y={mid} stroke="#8a8a80" strokeDasharray="4 3" />
          <ReferenceLine x={current} stroke="#e0b341" strokeWidth={2} />
          <Tooltip
            formatter={(v) => (metric === "winrate" ? [`${Number(v).toFixed(1)}%`, "黑方胜率"] : [Number(v).toFixed(1), "黑方子差"])}
            labelFormatter={(l) => `第 ${l} 手后`}
            contentStyle={{ background: "var(--panel)", border: "1px solid var(--line)", fontSize: 12 }}
          />
          <Area type="monotone" dataKey={metric} baseValue={domain[0]} stroke="#2e9d55" strokeWidth={2}
            fill="#17191a" fillOpacity={0.92} connectNulls isAnimationActive={false} dot={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
