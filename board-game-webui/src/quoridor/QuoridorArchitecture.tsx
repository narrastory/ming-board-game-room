import { useId } from 'react';
import { BlockPanel, FigureArrow, FigureDefs } from '../components/Architecture';
import type { quoridorLearnCopy } from '../i18n/quoridor-learn';

const trunk = [...'RRTRTRTRTT'];

export function QuoridorArchitecture({ labels }: { labels: typeof quoridorLearnCopy.en.diagram }) {
  const marker = useId();
  return <figure className="paper-figure quoridor-architecture">
    <div className="fig-scroll">
      <svg viewBox="0 0 820 225" className="fig-svg wide" role="img" aria-label={labels.overview}>
        <FigureDefs marker={marker} />
        <text x="0" y="17" className="fig-panel">{labels.overview}</text>
        <rect x="4" y="58" width="168" height="102" rx="4" className="fig-box" />
        <g className="fig-small" textAnchor="middle">
          <text x="88" y="84">{labels.planes} · 8 × 9 × 9</text>
          <text x="88" y="110">{labels.stock} · 2</text>
          <text x="88" y="136">{labels.distances} · 81 × 81</text>
        </g>
        <FigureArrow marker={marker} d="M172 109H191" />
        <rect x="194" y="77" width="108" height="64" rx="4" className="fig-box" />
        <text x="248" y="103" className="fig-label" textAnchor="middle">{labels.stem}</text>
        <text x="248" y="124" className="fig-small" textAnchor="middle">Conv 3 × 3</text>
        <FigureArrow marker={marker} d="M302 109H324" />
        <text x="468" y="61" className="fig-label" textAnchor="middle">{labels.trunk}</text>
        {trunk.map((block, i) => <g key={i}>
          <rect x={326 + i * 28} y="77" width="24" height="64" rx="3" className="fig-block"
            fill={block === 'R' ? 'var(--fig-c)' : 'var(--fig-a)'} />
          <text x={338 + i * 28} y="115" textAnchor="middle" className="fig-block-letter">{block}</text>
        </g>)}
        <FigureArrow marker={marker} d="M602 109C626 109 613 62 638 62" />
        <FigureArrow marker={marker} d="M602 109C626 109 613 166 638 166" />
        <rect x="640" y="33" width="178" height="58" rx="4" className="fig-box quoridor-figure-policy" />
        <rect x="640" y="133" width="178" height="66" rx="4" className="fig-box quoridor-figure-value" />
        <g textAnchor="middle">
          <text x="729" y="56" className="fig-label">{labels.policy}</text>
          <text x="729" y="77" className="fig-small">{labels.policyShape}</text>
          <text x="729" y="153" className="fig-label">{labels.value}</text>
          <text x="729" y="173" className="fig-small">{labels.pawnFeatures}</text>
          <text x="729" y="188" className="fig-small">{labels.wdl}</text>
        </g>
      </svg>
    </div>
    <div className="fig-panels">
      <BlockPanel title={labels.residual} color="var(--fig-c)" skips={[[-1, 5]]} ops={[
        { label: 'Conv 3 × 3' }, { label: 'BatchNorm · ReLU' }, { label: labels.poolBias, kind: 'core' },
        { label: 'Conv 3 × 3' }, { label: 'BatchNorm' }, { label: '', kind: 'add' }, { label: 'ReLU' },
      ]} />
      <BlockPanel title={labels.transformer} color="var(--fig-a)" skips={[[-1, 4], [4, 7]]} ops={[
        { label: 'LayerNorm' }, { label: 'Q, K, V · 81 tokens' }, { label: labels.attention, kind: 'core' },
        { label: 'Linear' }, { label: '', kind: 'add' }, { label: 'LayerNorm' }, { label: 'MLP (×2)' }, { label: '', kind: 'add' },
      ]} />
    </div>
    <figcaption>{labels.caption}</figcaption>
  </figure>;
}
