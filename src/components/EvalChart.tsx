import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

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
  const off = (() => {
    // Gradient split at the midline so black-favoured is dark, white-favoured is light.
    const span = domain[1] - domain[0];
    return (domain[1] - mid) / span;
  })();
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
          <defs>
            <linearGradient id="evalFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset={0} stopColor="#1d1f1c" stopOpacity={0.85} />
              <stop offset={off} stopColor="#1d1f1c" stopOpacity={0.55} />
              <stop offset={off} stopColor="#f4f1e8" stopOpacity={0.55} />
              <stop offset={1} stopColor="#f4f1e8" stopOpacity={0.85} />
            </linearGradient>
          </defs>
          <CartesianGrid strokeDasharray="3 3" stroke="var(--grid)" vertical={false} />
          <XAxis dataKey="ply" tick={{ fontSize: 11, fill: "var(--muted)" }} interval="preserveStartEnd" />
          <YAxis domain={domain} ticks={metric === "winrate" ? [0, 25, 50, 75, 100] : [-64, -32, 0, 32, 64]}
            tick={{ fontSize: 11, fill: "var(--muted)" }} />
          <ReferenceLine y={mid} stroke="var(--muted)" />
          <ReferenceLine x={current} stroke="#e0b341" strokeWidth={2} />
          <Tooltip
            formatter={(v) => (metric === "winrate" ? [`${Number(v).toFixed(1)}%`, "黑方胜率"] : [Number(v).toFixed(1), "黑方子差"])}
            labelFormatter={(l) => `第 ${l} 手后`}
            contentStyle={{ background: "var(--panel)", border: "1px solid var(--line)", fontSize: 12 }}
          />
          <Area type="monotone" dataKey={metric} baseValue={mid} stroke="#7cc47f" strokeWidth={2}
            fill="url(#evalFill)" connectNulls isAnimationActive={false} dot={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
