import { useId } from 'react';
import { BlockPanel, FigureArrow, FigureDefs } from '../components/Architecture';

const labels = {
  zh: {
    overview: '(a) 整体结构',
    line: '(b) 棋线混合块 L',
    attention: '(c) 注意力块 W / SW / G',
    regions: '(d) 注意力覆盖范围',
    input: '当前方 / 对方',
    stem: '卷积入口',
    stage: '主干 · 3 个阶段，每阶段 4 块',
    policy: '策略头',
    value: '价值头',
    mask: '屏蔽已占点',
    pool: '拼接均值与最大值池化',
    lineKernel: '四方向深度卷积 · 9 采样点',
    regular: '常规窗口 W',
    shifted: '移位窗口 SW',
    global: '全盘注意力 G',
    shiftSize: '偏移 2 格',
    edgeMask: '屏蔽跨边界连接',
    globalSize: '225 个交叉点',
    caption: '图 1　GomokuNet 的网络结构。(a) 每个交叉点编码为一个 128 维 token，经过 12 个主干块后送入策略头和价值头。(b) L 将 128 个通道等分到横、竖和两条斜线方向。(c) 注意力使用 4 个头，每头 32 维。B 为相对位置偏置，M 为仅在 SW 中使用的边界掩码。⊕ 表示残差相加。(d) 三类注意力的覆盖范围，移位窗口按原始棋盘坐标绘制。',
  },
  en: {
    overview: '(a) Overview',
    line: '(b) Directional line mixing',
    attention: '(c) Attention block W / SW / G',
    regions: '(d) Attention regions',
    input: 'To move / opponent',
    stem: 'Stem',
    stage: 'Trunk · 3 stages of 4 blocks',
    policy: 'Policy head',
    value: 'Value head',
    mask: 'Mask occupied points',
    pool: 'Concatenate mean and max pools',
    lineKernel: '4 directions · 9 taps per channel',
    regular: 'Regular window W',
    shifted: 'Shifted window SW',
    global: 'Global attention G',
    shiftSize: 'Shift by 2 squares',
    edgeMask: 'Mask wraparound',
    globalSize: '225 intersections',
    caption: 'Figure 1. GomokuNet architecture. (a) Each intersection is encoded as a 128-dimensional token. Twelve trunk blocks feed the policy and value heads. (b) L splits the 128 channels equally across the horizontal, vertical and two diagonal directions. (c) Attention uses four heads of width 32. B is relative position bias, and M is the boundary mask used in SW only. ⊕ denotes residual addition. (d) Attention regions are shown in original board coordinates.',
  },
};

type Labels = typeof labels.en;
const blocks = [
  { name: 'L', fill: 'var(--fig-l)' },
  { name: 'W', fill: 'var(--fig-c)' },
  { name: 'SW', fill: '#bed6ce' },
  { name: 'G', fill: 'var(--fig-a)' },
];
const gridLines = Array.from({ length: 14 }, (_, i) => (i + 1) * 5);

function Grid({ cuts = [] }: { cuts?: number[] }) {
  return <>
    <rect width="75" height="75" className="fig-plane" />
    <g className="fig-grid">{gridLines.map(offset => <g key={offset}>
      <line x1={offset} x2={offset} y2="75" />
      <line y1={offset} y2={offset} x2="75" />
    </g>)}</g>
    {cuts.map(cut => <path key={cut} d={`M${cut * 5} 0v75M0 ${cut * 5}h75`} className="fig-line" />)}
  </>;
}

function Overview({ t }: { t: Labels }) {
  const marker = useId();
  return <svg viewBox="0 0 780 228" className="fig-svg wide" role="img" aria-label={t.overview}>
    <FigureDefs marker={marker} />
    <text y="16" className="fig-panel">{t.overview}</text>

    <g transform="translate(28 59)">
      <Grid />
      <circle cx="42.5" cy="17.5" r="2.2" className="fig-white" />
      <circle cx="47.5" cy="22.5" r="2.2" className="fig-white" />
    </g>
    <g transform="translate(17 83)">
      <Grid />
      <circle cx="37.5" cy="37.5" r="2.2" fill="var(--fig-ink)" />
      <circle cx="32.5" cy="32.5" r="2.2" fill="var(--fig-ink)" />
    </g>
    <text x="60" y="185" className="fig-label" textAnchor="middle">{t.input}</text>
    <text x="60" y="204" className="fig-math" textAnchor="middle">x ∈ {'{0,1}'}<tspan className="sup" dy="-6">2×15×15</tspan></text>
    <FigureArrow marker={marker} d="M104 117H130" />

    <rect x="132" y="80" width="88" height="74" rx="4" className="fig-box" />
    <text x="176" y="101" className="fig-label" textAnchor="middle">{t.stem}</text>
    <text x="176" y="121" className="fig-small" textAnchor="middle">Conv 3×3</text>
    <text x="176" y="140" className="fig-math" textAnchor="middle">2 → 128</text>
    <FigureArrow marker={marker} d="M220 117H246" />

    <text x="349" y="70" className="fig-math" textAnchor="middle">225 × 128</text>
    <path d="M248 117H448" className="fig-line" />
    {blocks.map(({ name, fill }, i) => {
      const x = 248 + i * 52;
      return <g key={name}>
        <rect x={x} y="80" width="44" height="74" rx="3" fill={fill} className="fig-block" />
        <text x={x + 22} y="123" className="fig-block-letter" textAnchor="middle">{name}</text>
      </g>;
    })}
    <path d="M248 165v7H448v-7" className="fig-thin" />
    <text x="348" y="193" className="fig-small" textAnchor="middle">{t.stage}</text>
    <FigureArrow marker={marker} d="M448 117H470" />
    <rect x="472" y="95" width="78" height="44" rx="4" className="fig-box" />
    <text x="511" y="122" className="fig-label" textAnchor="middle">LayerNorm</text>

    <path d="M550 117H566" className="fig-line" />
    <FigureArrow marker={marker} d="M566 117C584 117 579 72 599 72" />
    <FigureArrow marker={marker} d="M566 117C584 117 579 166 599 166" />
    <rect x="601" y="31" width="177" height="82" rx="4" className="fig-box" />
    <text x="690" y="49" className="fig-label" textAnchor="middle">{t.policy}</text>
    <text x="690" y="67" className="fig-math" textAnchor="middle">128 → 64 → 1</text>
    <text x="690" y="84" className="fig-small" textAnchor="middle">{t.mask}</text>
    <text x="690" y="102" className="fig-math" textAnchor="middle">logits ∈ ℝ<tspan className="sup" dy="-6">225</tspan></text>
    <rect x="601" y="125" width="177" height="82" rx="4" className="fig-box" />
    <text x="690" y="143" className="fig-label" textAnchor="middle">{t.value}</text>
    <text x="690" y="160" className="fig-small" textAnchor="middle">{t.pool}</text>
    <text x="690" y="177" className="fig-math" textAnchor="middle">256 → 128 → 3</text>
    <text x="690" y="195" className="fig-math" textAnchor="middle">softmax → (p<tspan className="sub" dy="4">W</tspan><tspan dy="-4">, p</tspan><tspan className="sub" dy="4">L</tspan><tspan dy="-4">, p</tspan><tspan className="sub" dy="4">D</tspan><tspan dy="-4">)</tspan></text>
  </svg>;
}

function AttentionRegions({ t }: { t: Labels }) {
  const regions = [
    { title: t.regular, details: ['9 × (5 × 5)'], cuts: [5, 10], fill: blocks[1].fill },
    { title: t.shifted, details: [t.shiftSize, t.edgeMask], cuts: [2, 7, 12], fill: blocks[2].fill },
    { title: t.global, details: [t.globalSize], cuts: [], fill: blocks[3].fill },
  ];
  return <svg viewBox="0 0 236 382" className="fig-svg panel" role="img" aria-label={t.regions}>
    <text y="16" className="fig-panel">{t.regions}</text>
    {regions.map(({ title, details, cuts, fill }, index) => <g key={title} transform={`translate(3 ${44 + index * 111})`}>
      <Grid cuts={cuts} />
      <rect x="88" y="23" width="9" height="9" fill={fill} className="fig-block" />
      <text x="104" y="32" className="fig-label">{title}</text>
      {details.map((detail, row) => <text key={detail} x="88" y={51 + 16 * row} className="fig-small">{detail}</text>)}
    </g>)}
  </svg>;
}

export function GomokuArchitecture({ language }: { language: keyof typeof labels }) {
  const t = labels[language];
  const mlp = 'MLP 128 → 256 → 128';
  return <figure className="paper-figure gomoku-architecture">
    <div className="fig-scroll" role="region" aria-label={t.overview} tabIndex={0}><Overview t={t} /></div>
    <div className="fig-panels">
      <BlockPanel title={t.line} color="var(--fig-l)" skips={[[-1, 5], [5, 8]]} ops={[
        { label: 'LayerNorm' }, { label: 'Reshape → 128 × 15 × 15' },
        { label: t.lineKernel, kind: 'core' }, { label: 'Flatten → 225 × 128' },
        { label: 'GELU · Linear 128 → 128' }, { label: '', kind: 'add' },
        { label: 'LayerNorm' }, { label: mlp }, { label: '', kind: 'add' },
      ]} />
      <BlockPanel title={t.attention} color="var(--fig-a)" skips={[[-1, 6], [6, 9]]} ops={[
        { label: 'LayerNorm' }, { label: 'Window partition' }, { label: 'Linear → Q, K, V' },
        { label: <>softmax(QK<tspan className="sup" dy="-5">⊤</tspan><tspan dy="5">/√d + B + M) V</tspan></>, kind: 'core' },
        { label: 'Linear 128 → 128' }, { label: 'Restore token order' }, { label: '', kind: 'add' },
        { label: 'LayerNorm' }, { label: mlp }, { label: '', kind: 'add' },
      ]} />
      <AttentionRegions t={t} />
    </div>
    <figcaption>{t.caption}</figcaption>
  </figure>;
}
