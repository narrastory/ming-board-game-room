import { BlockPanel } from '../components/Architecture';
import type { quoridorLearnCopy } from '../i18n/quoridor-learn';

const trunk = [...'RRTRTRTRTT'];

type Labels = typeof quoridorLearnCopy.en.diagram;

function Overview({ labels }: { labels: Labels }) {
  return <div>
    <h3>{labels.overview}</h3>
    <div className="quoridor-network">
      <div className="quoridor-network-input">
        <div className="quoridor-plane-stack" aria-hidden="true"><span /></div>
        <dl>
          <div><dt>{labels.planes}</dt><dd>8 × 9 × 9</dd></div>
          <div><dt>{labels.stock}</dt><dd>2</dd></div>
        </dl>
      </div>
      <span className="quoridor-network-arrow" aria-hidden="true">→</span>
      <div className="quoridor-stem">
        <strong>{labels.stem}</strong>
        <span>Conv 3 × 3</span>
        <span>+ Linear(s)</span>
        <span>BatchNorm · ReLU</span>
      </div>
      <span className="quoridor-network-arrow" aria-hidden="true">→</span>
      <div className="quoridor-network-trunk">
        <span className="quoridor-shape">64 × 9 × 9</span>
        <ol className="quoridor-blocks" aria-label={labels.trunk}>
          {trunk.map((kind, index) => <li key={index} data-kind={kind}>{kind}</li>)}
        </ol>
        <span className="quoridor-trunk-label">{labels.trunk}</span>
      </div>
      <span className="quoridor-network-arrow quoridor-output-arrow" aria-hidden="true">→</span>
      <dl className="quoridor-output">
        <div><dt>{labels.policy} <span>209</span></dt><dd>{labels.policyShape}</dd></div>
        <div><dt>{labels.value} <span>3</span></dt><dd>{labels.wdl}</dd><dd>{labels.valueFeatures}</dd></div>
      </dl>
    </div>
  </div>;
}

function GraphBias({ labels }: { labels: Labels }) {
  return <div className="quoridor-graph-panel">
    <h3>{labels.attention}</h3>
    <div className="quoridor-passage">
      <div className="quoridor-passage-board" aria-hidden="true">
        <span className="quoridor-passage-wall" />
        <span className="quoridor-passage-path" />
        <i>i</i><i>j</i>
      </div>
      <p>{labels.example}</p>
    </div>
    <div className="quoridor-bias-formula" aria-label={labels.formula}>
      <span><var>B</var><sub>ij</sub> = <var>b</var><sub>geo</sub>(Δr, |Δc|)</span>
      <span>+ <var>b</var><sub>graph</sub>(β(<var>d</var><sub>ij</sub>))</span>
    </div>
    <dl className="quoridor-bias-key">
      <div><dt>{labels.geometry}</dt><dd>{labels.geometryDetail}</dd></div>
      <div><dt>{labels.distances}</dt><dd>{labels.distanceDetail}</dd></div>
    </dl>
  </div>;
}

export function QuoridorArchitecture({ labels }: { labels: Labels }) {
  const attention = <>softmax(QK<tspan className="sup" dy="-5">⊤</tspan><tspan dy="5">/√16 + B) V</tspan></>;
  return <figure className="paper-figure quoridor-architecture">
    <Overview labels={labels} />
    <div className="fig-panels">
      <BlockPanel title={labels.residual} color="var(--fig-c)" skips={[[-1, 5]]} ops={[
        { label: 'Conv 3 × 3' }, { label: 'BatchNorm · ReLU' },
        { label: labels.poolBias, kind: 'core' },
        { label: 'Conv 3 × 3' }, { label: 'BatchNorm' },
        { label: '', kind: 'add' }, { label: 'ReLU' },
      ]} />
      <BlockPanel title={labels.transformer} color="var(--fig-a)" skips={[[-1, 4], [4, 7]]} ops={[
        { label: 'LayerNorm' }, { label: 'Q, K, V · 4 × 81 × 16' },
        { label: attention, kind: 'core' }, { label: 'Linear 64 → 64' },
        { label: '', kind: 'add' }, { label: 'LayerNorm' },
        { label: 'MLP 64 → 128 → 64' }, { label: '', kind: 'add' },
      ]} />
      <GraphBias labels={labels} />
    </div>
    <figcaption>{labels.caption}</figcaption>
  </figure>;
}
