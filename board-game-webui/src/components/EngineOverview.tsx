import type { ReactNode } from 'react';

export function EngineOverview({ title, summary, facts }: {
  title: string;
  summary: ReactNode;
  facts: readonly (readonly [label: string, value: string])[];
}) {
  return <header className="engine-overview">
    <h2>{title}</h2>
    <p>{summary}</p>
    <dl className="engine-facts num">
      {facts.map(([label, value]) => <div key={label}>
        <dt>{label}</dt><dd>{value}</dd>
      </div>)}
    </dl>
  </header>;
}
