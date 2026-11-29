import { useId, type ReactNode } from 'react';

/* A paper-style figure of the MingNet architecture: (a) the whole network, (b–d) one panel per block type.
   Drawn in SVG on an ivory "page" with serif type, the way it would appear as Figure 1 of a paper. */

type Lang = 'zh' | 'en';
const text = {
  zh: {
    caption: '图 1　MingNet H1 网络结构。(a) 棋盘卷积特征与 6 个全局标量的线性投影相加，经 9 个主干块后送入策略、价值和归属头。价值头同时预测胜和负与终局子差。(b)–(d) 三类主干块，⊕ 表示残差相加。',
    a: '(a) 整体结构', b: '(b) 卷积块 C', c: '(c) 棋线混合块 L', d: '(d) 注意力块 A',
    input: '输入', stem: '输入投影', trunk: '主干：9 个块，宽度 80', policy: '策略头', value: '价值头', owner: '归属头',
    shape: '80 × 8 × 8',
  },
  en: {
    caption: 'Figure 1. MingNet H1. (a) The stem adds a projection of six global scalars to the board features. Nine trunk blocks feed the policy, value and ownership heads. The value head predicts the outcome distribution and final disc margin. (b)–(d) The three block types. ⊕ denotes residual addition.',
    a: '(a) Overview', b: '(b) Convolution block C', c: '(c) Line-mixing block L', d: '(d) Attention block A',
    input: 'Input', stem: 'Stem', trunk: 'Trunk: 9 blocks, width 80', policy: 'Policy head', value: 'Value head', owner: 'Ownership head',
    shape: '80 × 8 × 8',
  },
};

const blocks = ['C', 'L', 'C', 'A', 'L', 'C', 'L', 'C', 'A'] as const;
const fill = { C: 'var(--fig-c)', L: 'var(--fig-l)', A: 'var(--fig-a)' };

export function FigureArrow({ d, marker }: { d: string; marker: string }) {
  return <path d={d} className="fig-line" markerEnd={`url(#${marker})`} />;
}

export function FigureDefs({ marker }: { marker: string }) {
  return (
    <defs>
      <marker id={marker} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
        <path d="M0 1.5 9 5 0 8.5z" fill="var(--fig-ink)" />
      </marker>
    </defs>
  );
}

function Overview({ t }: { t: typeof text.en }) {
  const marker = useId();
  const x0 = 236, w = 30, gap = 8;
  const trunkEnd = x0 + blocks.length * w + (blocks.length - 1) * gap;
  const heads = [
    { y: 34, name: t.policy, out: <>logits ∈ ℝ<tspan className="sup" dy="-6">64</tspan></> },
    { y: 104, name: t.value, out: <>(p<tspan className="sub" dy="4">W</tspan><tspan dy="-4">, p</tspan><tspan className="sub" dy="4">D</tspan><tspan dy="-4">, p</tspan><tspan className="sub" dy="4">L</tspan><tspan dy="-4">), ŝ</tspan></> },
    { y: 174, name: t.owner, out: <>ô ∈ [−1, 1]<tspan className="sup" dy="-6">64</tspan></> },
  ];
  return (
    <svg viewBox="0 0 780 250" className="fig-svg wide" role="img" aria-label={t.a}>
      <FigureDefs marker={marker} />
      <text x="0" y="16" className="fig-panel">{t.a}</text>
      {/* input: four 8×8 planes */}
      {[3, 2, 1, 0].map(k => (
        <g key={k} transform={`translate(${24 + k * 7} ${86 - k * 7})`}>
          <rect width="72" height="72" className="fig-plane" />
          {k === 0 && Array.from({ length: 7 }, (_, i) => (
            <g key={i} className="fig-grid">
              <line x1={(i + 1) * 9} y1="0" x2={(i + 1) * 9} y2="72" /><line x1="0" y1={(i + 1) * 9} x2="72" y2={(i + 1) * 9} />
            </g>
          ))}
        </g>
      ))}
      <circle cx={24 + 3 * 9 + 4.5} cy={86 + 3 * 9 + 4.5} r="3.2" fill="var(--fig-ink)" />
      <circle cx={24 + 4 * 9 + 4.5} cy={86 + 4 * 9 + 4.5} r="3.2" fill="var(--fig-ink)" />
      <circle cx={24 + 4 * 9 + 4.5} cy={86 + 3 * 9 + 4.5} r="3.2" className="fig-white" />
      <circle cx={24 + 3 * 9 + 4.5} cy={86 + 4 * 9 + 4.5} r="3.2" className="fig-white" />
      <text x="66" y="186" className="fig-label" textAnchor="middle">{t.input}</text>
      <text x="66" y="206" className="fig-math" textAnchor="middle">x ∈ {'{0,1}'}<tspan className="sup" dy="-6">4×8×8</tspan></text>
      <text x="66" y="228" className="fig-math" textAnchor="middle">s ∈ ℝ<tspan className="sup" dy="-6">6</tspan></text>

      <FigureArrow marker={marker} d="M118 122H146" />
      <rect x="148" y="92" width="66" height="60" rx="4" className="fig-box" />
      <text x="181" y="110" className="fig-label" textAnchor="middle">{t.stem}</text>
      <text x="181" y="127" className="fig-small" textAnchor="middle">Conv 3×3</text>
      <text x="181" y="142" className="fig-small" textAnchor="middle">+ Linear(s)</text>
      <FigureArrow marker={marker} d="M214 122H234" />

      {/* trunk */}
      <text x={(x0 + trunkEnd) / 2} y="70" className="fig-math" textAnchor="middle">{t.shape}</text>
      <line x1={x0} y1="122" x2={trunkEnd} y2="122" className="fig-line" />
      {blocks.map((b, i) => {
        const x = x0 + i * (w + gap);
        return (
          <g key={i}>
            <rect x={x} y="82" width={w} height="80" rx="3" fill={fill[b]} className="fig-block" />
            <text x={x + w / 2} y="128" className="fig-block-letter" textAnchor="middle">{b}</text>
          </g>
        );
      })}
      <path d={`M${x0} 176v6H${trunkEnd}v-6`} className="fig-thin" />
      <text x={(x0 + trunkEnd) / 2} y="202" className="fig-small" textAnchor="middle">{t.trunk}</text>

      {/* heads */}
      <line x1={trunkEnd} y1="122" x2={trunkEnd + 26} y2="122" className="fig-line" />
      {heads.map(h => (
        <g key={h.y}>
          <FigureArrow marker={marker} d={`M${trunkEnd + 26} 122C${trunkEnd + 44} 122 ${trunkEnd + 38} ${h.y + 22} ${trunkEnd + 58} ${h.y + 22}`} />
          <rect x={trunkEnd + 60} y={h.y} width="146" height="44" rx="4" className="fig-box" />
          <text x={trunkEnd + 133} y={h.y + 18} className="fig-label" textAnchor="middle">{h.name}</text>
          <text x={trunkEnd + 133} y={h.y + 36} className="fig-math" textAnchor="middle">{h.out}</text>
        </g>
      ))}
    </svg>
  );
}

/* One block panel: a vertical flow of operations with residual connections drawn on the right. */
type Op = { label: ReactNode; kind?: 'op' | 'core' | 'add' };
export function BlockPanel({ title, ops, skips, color }: { title: string; ops: Op[]; skips: [number, number][]; color: string }) {
  const marker = useId();
  const top = 46, step = 34, cx = 104, bw = 168;
  const y = (i: number) => top + 20 + i * step;
  const height = y(ops.length - 1) + 44;
  return (
    <svg viewBox={`0 0 236 ${height}`} className="fig-svg panel" role="img" aria-label={title}>
      <FigureDefs marker={marker} />
      <text x="0" y="16" className="fig-panel">{title}</text>
      <FigureArrow marker={marker} d={`M${cx} ${top - 14}V${y(0) - 12}`} />
      {ops.map((op, i) => (
        <g key={i}>
          {i > 0 && <FigureArrow marker={marker} d={`M${cx} ${y(i - 1) + (ops[i - 1].kind === 'add' ? 9 : 12)}V${y(i) - (op.kind === 'add' ? 10 : 12)}`} />}
          {op.kind === 'add' ? (
            <g className="fig-add">
              <circle cx={cx} cy={y(i)} r="9" />
              <path d={`M${cx - 5} ${y(i)}h10M${cx} ${y(i) - 5}v10`} />
            </g>
          ) : (
            <>
              <rect x={cx - bw / 2} y={y(i) - 12} width={bw} height="24" rx="3"
                className={op.kind === 'core' ? 'fig-core' : 'fig-box'} style={op.kind === 'core' ? { fill: color } : undefined} />
              <text x={cx} y={y(i) + 4.5} className={op.kind === 'core' ? 'fig-core-text' : 'fig-op'} textAnchor="middle">{op.label}</text>
            </>
          )}
        </g>
      ))}
      <FigureArrow marker={marker} d={`M${cx} ${y(ops.length - 1) + (ops[ops.length - 1].kind === 'add' ? 9 : 12)}V${height - 4}`} />
      {skips.map(([from, to], k) => {
        const x = cx + bw / 2 + 12;
        // Branch off the main path just below the source (or from the input arrow above the first op).
        const startY = from < 0 ? top - 6 : y(from) + step / 2;
        return <FigureArrow key={k} marker={marker} d={`M${cx} ${startY}H${x}V${y(to)}H${cx + 11}`} />;
      })}
    </svg>
  );
}

export function Architecture({ language }: { language: Lang }) {
  const t = text[language];
  const qk = <>softmax(QK<tspan className="sup" dy="-5">⊤</tspan><tspan dy="5">/√d + B) V</tspan></>;
  return (
    <figure className="paper-figure">
      <div className="fig-scroll" role="region" aria-label={t.a} tabIndex={0}><Overview t={t} /></div>
      <div className="fig-panels">
        <BlockPanel title={t.b} color="var(--fig-c)" skips={[[-1, 5]]} ops={[
          { label: 'Conv 3×3' }, { label: 'GroupNorm · ReLU' }, { label: 'Global pooling bias', kind: 'core' },
          { label: 'Conv 3×3' }, { label: 'GroupNorm' }, { label: '', kind: 'add' }, { label: 'ReLU' },
        ]} />
        <BlockPanel title={t.c} color="var(--fig-l)" skips={[[-1, 5], [5, 8]]} ops={[
          { label: 'GroupNorm' }, { label: 'Gather 4 × 15 lines', kind: 'core' }, { label: <>Line mix M<tspan className="sup" dy="-5">(d,g)</tspan><tspan dy="5"> ∈ ℝ</tspan><tspan className="sup" dy="-5">8×8</tspan></>, kind: 'core' },
          { label: 'GELU · Conv 1×1' }, { label: 'Global pooling bias' }, { label: '', kind: 'add' },
          { label: 'GroupNorm' }, { label: 'MLP (1×1, ×2)' }, { label: '', kind: 'add' },
        ]} />
        <BlockPanel title={t.d} color="var(--fig-a)" skips={[[-1, 4], [4, 7]]} ops={[
          { label: 'LayerNorm' }, { label: 'Linear → Q, K, V' }, { label: qk, kind: 'core' },
          { label: 'Linear' }, { label: '', kind: 'add' }, { label: 'LayerNorm' }, { label: 'MLP (×2)' }, { label: '', kind: 'add' },
        ]} />
      </div>
      <figcaption>{t.caption}</figcaption>
    </figure>
  );
}
