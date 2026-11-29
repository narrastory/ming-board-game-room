import type { ReactNode } from 'react';
import { BlockPanel } from '../components/Architecture';
import type { xiangqiLearnCopy } from '../i18n/xiangqi-learn';

type Labels = typeof xiangqiLearnCopy.en.diagram;
const files = Array.from({ length: 9 }, (_, i) => i);
const ranks = Array.from({ length: 10 }, (_, i) => i);

function IntersectionGrid() {
  return <svg className="xiangqi-figure-board" viewBox="0 0 76 84" aria-hidden="true">
    <g fill="none" stroke="var(--fig-muted)" strokeWidth=".65">
      {files.map(file => <path key={file} d={'M' + (file * 8 + 6) + ' 6v72'} />)}
      {ranks.map(rank => <path key={rank} d={'M6 ' + (rank * 8 + 6) + 'h64'} />)}
    </g>
    <circle cx="14" cy="22" r="3.2" fill="var(--xiangqi-policy-ink)" />
    <circle cx="54" cy="54" r="3.2" fill="var(--xiangqi-policy-ink)" />
    <circle cx="38" cy="70" r="3.2" fill="var(--xiangqi-value-ink)" />
  </svg>;
}

function OffsetLattice() {
  return <svg className="xiangqi-figure-offsets" viewBox="0 0 71 78" aria-hidden="true">
    <rect x="1" y="1" width="68" height="76" fill="var(--xiangqi-policy-bg)" />
    <rect x="33" y="37" width="4" height="4" fill="var(--xiangqi-policy-ink)" />
    <g fill="none" stroke="var(--fig-muted)" strokeOpacity=".55" strokeWidth=".45">
      {Array.from({ length: 18 }, (_, file) => <path key={file} d={'M' + (file * 4 + 1) + ' 1v76'} />)}
      {Array.from({ length: 20 }, (_, rank) => <path key={rank} d={'M1 ' + (rank * 4 + 1) + 'h68'} />)}
    </g>
  </svg>;
}

function TensorStep({ children, shape }: { children: ReactNode; shape: string }) {
  return <div className="xiangqi-figure-step">
    <span>{children}</span>
    <span className="xiangqi-figure-shape">{shape}</span>
  </div>;
}

function Encoder({ labels }: { labels: Labels }) {
  return <section className="xiangqi-figure-encoder">
    <h3>{labels.overview}</h3>
    <div className="xiangqi-token-flow">
      <div className="xiangqi-figure-input">
        <IntersectionGrid />
        <div className="xiangqi-figure-input-text">
          <strong>{labels.board}</strong>
          <span>{labels.perspective}</span>
          <span className="xiangqi-figure-shape">states ∈ ℝ<sup>1353</sup></span>
        </div>
      </div>
      <span className="xiangqi-figure-arrow" aria-hidden="true">→</span>
      <div className="xiangqi-figure-features">
        <TensorStep shape="90 × 15 → 90 × 192">{labels.pieceProjection}</TensorStep>
        <TensorStep shape="90 × 192">{labels.squareEmbedding}</TensorStep>
        <TensorStep shape="3 → 192">{labels.ruleProjection}</TensorStep>
      </div>
      <span className="xiangqi-figure-arrow" aria-hidden="true">→</span>
      <div className="xiangqi-figure-stack">
        <div className="xiangqi-figure-equation">H₀ = E + P + broadcast(R)</div>
        <div className="xiangqi-figure-trunk">
          <span>{labels.transformer}</span>
          <span className="xiangqi-figure-shape">90 × 192</span>
        </div>
        <TensorStep shape="H ∈ ℝ⁹⁰ˣ¹⁹²">{labels.finalNorm}</TensorStep>
      </div>
    </div>
  </section>;
}

function Transformer({ labels }: { labels: Labels }) {
  return <section className="xiangqi-figure-layer">
    <h3>{labels.block}</h3>
    <BlockPanel title="Hℓ → Hℓ₊₁" color="var(--xiangqi-policy-bg)" skips={[[-1, 5], [5, 8]]} ops={[
      { label: 'LayerNorm' },
      { label: 'Linear 192 → 576' },
      { label: 'Q, K, V · 6 × 90 × 32' },
      { label: <>softmax(QK<tspan className="sup" dy="-5">⊤</tspan><tspan dy="5"> / √32 + B) V</tspan></>, kind: 'core' },
      { label: 'Concat · Linear 192 → 192' },
      { label: '', kind: 'add' },
      { label: 'LayerNorm' },
      { label: 'GELU · 192 → 352 → 192' },
      { label: '', kind: 'add' },
    ]} />
    <div className="xiangqi-figure-relative">
      <OffsetLattice />
      <div>
        <strong>{labels.relativeBias}</strong>
        <div className="xiangqi-figure-shape">6 × 19 × 17 → 6 × 90 × 90</div>
        <div className="xiangqi-figure-equation">Bₕ(i, j) = Tₕ[Δr + 9, Δf + 8]</div>
        <div className="xiangqi-figure-note">{labels.offsets}</div>
      </div>
    </div>
  </section>;
}

function OutputHeads({ labels }: { labels: Labels }) {
  return <section className="xiangqi-figure-outputs">
    <h3>{labels.outputs}</h3>
    <div className="xiangqi-figure-head-input">
      <span>{labels.finalTokens}</span>
      <span className="xiangqi-figure-shape">90 × 192</span>
    </div>
    <div className="xiangqi-figure-heads">
      <div className="xiangqi-figure-head policy">
        <strong>{labels.policy}</strong>
        <TensorStep shape="192 → 128">{labels.policyProjection}</TensorStep>
        <TensorStep shape="90 × 64">{labels.startEnd}</TensorStep>
        <TensorStep shape="90 × 90">{labels.pairScores} · STᵀ / √64</TensorStep>
        <TensorStep shape="2,062 logits">{labels.actionGather}</TensorStep>
      </div>
      <div className="xiangqi-figure-head value">
        <strong>{labels.value}</strong>
        <TensorStep shape="90 × 192 → 192">{labels.pool}</TensorStep>
        <TensorStep shape="192 → 128 → 3">MLP · GELU</TensorStep>
        <TensorStep shape="p(W), p(D), p(L)">{labels.wdl}</TensorStep>
      </div>
    </div>
  </section>;
}

export function XiangqiArchitecture({ labels }: { labels: Labels }) {
  return <figure className="paper-figure xiangqi-architecture">
    <Encoder labels={labels} />
    <div className="xiangqi-figure-detail">
      <Transformer labels={labels} />
      <OutputHeads labels={labels} />
    </div>
    <figcaption>{labels.caption}</figcaption>
  </figure>;
}
