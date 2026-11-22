import { useId } from 'react';
import type { learnCopy } from '../i18n/learn-content';

const blocks = ['c', 'l', 'c', 'a', 'l', 'c', 'l', 'c', 'a'] as const;
const legend = ['c', 'l', 'a'] as const;

export function Architecture({ diagram, title }: { diagram: typeof learnCopy.en.diagram; title: string }) {
  const arrow = useId();
  return (
    <figure className="architecture">
      <svg viewBox="0 0 420 286" role="img" aria-label={title}>
        <defs>
          <marker id={arrow} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto">
            <path fill="var(--text-faint)" d="M0 0 8 4 0 8z" />
          </marker>
        </defs>
        <path className="architecture-lines" d="M380 174v15H210v12" />
        <g className="architecture-lines" markerEnd={'url(#' + arrow + ')'}>
          <path d="M210 60v16" /><path d="M210 116v8H28v10" /><path d="M210 201v18" />
          <path d="M210 201H71v18" /><path d="M210 201h139v18" />
          {blocks.slice(1).map((_, index) => {
            const start = 43 + index * 44;
            return <path key={index} d={'M' + start + ' 155h12'} />;
          })}
        </g>
        <rect className="diagram-box" x="7" y="5" width="406" height="55" rx="8" />
        <text x="210" y="27" className="diagram-heading">{diagram.input[0]}</text>
        <text x="210" y="46" className="diagram-small">{diagram.input[1]}</text>
        <rect className="diagram-box" x="7" y="77" width="406" height="39" rx="8" />
        <text x="210" y="102" className="diagram-heading">{diagram.stem}</text>
        {blocks.map((block, index) => (
          <g key={index} className={'block-' + block}>
            <rect x={13 + index * 44} y="136" width="30" height="38" rx="6" />
            <text x={28 + index * 44} y="161">{block}</text>
          </g>
        ))}
        {diagram.outputs.map(([first, second], index) => {
          const x = 7 + index * 139;
          return (
            <g key={first}>
              <rect className="diagram-box" x={x} y="222" width="128" height="59" rx="8" />
              <text x={x + 64} y="247" className="diagram-heading">{first}</text>
              <text x={x + 64} y="267" className="diagram-small">{second}</text>
            </g>
          );
        })}
      </svg>
      <figcaption>
        <ul className="legend">
          {legend.map((block, index) => <li key={block}><span className={'legend-key block-' + block}>{block}</span>{diagram.legend[index]}</li>)}
        </ul>
      </figcaption>
    </figure>
  );
}
