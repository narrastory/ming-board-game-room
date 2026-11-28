import { useId } from 'react';
import { BlockPanel, FigureArrow, FigureDefs } from '../components/Architecture';
import type { xiangqiLearnCopy } from '../i18n/xiangqi-learn';

type Labels = typeof xiangqiLearnCopy.en.diagram;

function Connector({ branch = false }: { branch?: boolean }) {
  const marker = useId();
  if (branch) return <svg viewBox="0 0 300 30" preserveAspectRatio="none" className="xiangqi-network-branch" aria-hidden="true">
    <FigureDefs marker={marker} />
    <path d="M150 0V10M75 10H225" className="fig-line" />
    <FigureArrow marker={marker} d="M75 10V29" />
    <FigureArrow marker={marker} d="M225 10V29" />
  </svg>;
  return <svg width="24" height="28" viewBox="0 0 24 28" className="xiangqi-network-link" aria-hidden="true">
    <FigureDefs marker={marker} />
    <FigureArrow marker={marker} d="M12 0V27" />
  </svg>;
}

export function XiangqiArchitecture({ labels }: { labels: Labels }) {
  return <figure className="paper-figure xiangqi-architecture">
    <div className="xiangqi-network">
      <div className="xiangqi-network-overview">
        <h3>{labels.overview}</h3>
        <div className="xiangqi-network-node">
          <strong>{labels.tokens}</strong>
          <span>{labels.embeddings}</span>
        </div>
        <Connector />
        <div className="xiangqi-network-node xiangqi-network-trunk">
          <strong>{labels.transformer}</strong>
          <span>{labels.width}</span>
          <span>{labels.bias}</span>
        </div>
        <Connector branch />
        <div className="xiangqi-network-heads">
          <div className="xiangqi-network-node">
            <strong>{labels.policy}</strong>
            <span>{labels.policyScore}</span>
            <span>{labels.actions}</span>
          </div>
          <div className="xiangqi-network-node">
            <strong>{labels.value}</strong>
            <span>{labels.pool}</span>
            <span>{labels.wdl}</span>
          </div>
        </div>
      </div>
      <BlockPanel title={labels.block} color="var(--fig-a)" skips={[[-1, 4], [4, 7]]} ops={[
        { label: 'LayerNorm' },
        { label: 'Linear → Q, K, V' },
        { label: <>softmax(QK<tspan className="sup" dy="-5">⊤</tspan><tspan dy="5">/√d + B) V</tspan></>, kind: 'core' },
        { label: 'Linear 192 → 192' },
        { label: '', kind: 'add' },
        { label: 'LayerNorm' },
        { label: labels.feedForward },
        { label: '', kind: 'add' },
      ]} />
    </div>
    <figcaption>{labels.caption}</figcaption>
  </figure>;
}
