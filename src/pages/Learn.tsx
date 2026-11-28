import { Tabs } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Architecture } from '../components/Architecture';
import { Board } from '../components/board/Board';
import { PageHeader, SourceLink } from '../components/layout/AppShell';
import { beginGame, move } from '../game/state';
import { equations } from '../generated/math';
import { learnCopy } from '../i18n/learn-content';
import '../styles/learn.css';

const opening = beginGame();
const before = opening.frames[0];
const after = move(opening, 19).frames[1];
/* Raw results (benchmarks/results/edax-h1.jsonl in Ming-Reversi); score, interval and Elo are derived. */
const results = [[5, 173, 4, 23], [10, 86, 13, 101], [12, 71, 13, 116], [15, 52, 14, 134]] as const;
const minus = (text: string) => text.replace('-', '−');
const benchmark = results.map(([depth, w, d, l]) => {
  const n = w + d + l, score = (w + d / 2) / n;
  const half = 1.96 * Math.sqrt(score * (1 - score) / n);
  const elo = Math.round(-400 * Math.log10(1 / score - 1));
  return { depth, w, d, l, score: (100 * score).toFixed(1) + '%', ci: '±' + (100 * half).toFixed(1) + '%', elo: elo > 0 ? '+' + elo : minus(String(elo)) };
});

const references = [
  'D. Silver, T. Hubert, J. Schrittwieser, et al. A general reinforcement learning algorithm that masters chess, shogi, and Go through self-play. Science, 362(6419):1140–1144, 2018.',
  'I. Danihelka, A. Guez, J. Schrittwieser, D. Silver. Policy improvement by planning with Gumbel. In International Conference on Learning Representations (ICLR), 2022.',
  'D. J. Wu. Accelerating self-play learning in Go. arXiv:1902.10565, 2019.',
  'R. Delorme. Edax: a strong Othello program. https://github.com/abulmo/edax-reversi.',
];

function RichText({ text }: { text: string }) {
  return text.split(/(\*\*[^*]+\*\*|\[[^\]]+\]\(https:\/\/[^)]+\)|\$B_\{c\(i,j\)\}\$)/g).map((part, index) => {
    if (part.startsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('$')) return <var key={index}>B<sub>c(i,j)</sub></var>;
    const link = /^\[([^\]]+)\]\((https:\/\/[^)]+)\)$/.exec(part);
    if (link) return <a key={index} className="link" href={link[2]} target="_blank" rel="noopener">{link[1]}</a>;
    return part;
  });
}

function Rules({ copy }: { copy: typeof learnCopy.en }) {
  const { t } = useTranslation();
  return (
    <article className="prose">
      <h2>{copy.introTitle}</h2>
      <p className="intro"><RichText text={copy.intro} /></p>
      <h2>{copy.howTitle}</h2>
      <ol className="rules">
        {copy.rules.map((rule, index) => (
          <li key={rule}>
            <RichText text={rule} />
            {index === 1 && (
              <div className="rule-boards">
                <figure><Board frame={before} size="small" /><figcaption>{copy.before}</figcaption></figure>
                <figure><Board frame={after} size="small" highlight={after.square !== null ? after.flipped : undefined} /><figcaption>{copy.after}</figcaption></figure>
              </div>
            )}
          </li>
        ))}
      </ol>
      <h2>{copy.tipsTitle}</h2>
      <ul className="tips">{copy.tips.map(tip => <li key={tip}><RichText text={tip} /></li>)}</ul>
      <Link className="btn primary cta" to="/reversi/ai">{t('learn.playNow')}</Link>
    </article>
  );
}

function About({ language }: { language: keyof typeof learnCopy }) {
  const copy = learnCopy[language];
  return (
    <article className="prose">
      <h2>{copy.overviewTitle}</h2>
      <p><RichText text={copy.overview} /></p>
      <dl className="facts">
        <div><dt>{copy.modelParams}</dt><dd className="num">838,998</dd></div>
        <div><dt>{copy.modelFile}</dt><dd className="num">1.95 MB</dd></div>
      </dl>
      <p className="muted">{copy.modelExecution}</p>

      <h2>{copy.edaxTitle}</h2>
      <p><RichText text={copy.edax} /></p>
      <div className="table-wrap">
        <table className="bench num">
          <caption>{copy.tableTitle}</caption>
          <thead><tr>{[...copy.table, ...copy.tableColumns].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
          <tbody>{benchmark.map(row => (
            <tr key={row.depth}>
              <th scope="row">{row.depth}</th><td>{row.w}</td><td>{row.d}</td><td>{row.l}</td>
              <td className="score">{row.score}</td><td>{row.ci}</td><td>{row.elo}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <p className="muted small table-note">{copy.tableNote}</p>

      <h2>{copy.architectureTitle}</h2>
      <Architecture language={language} />
      <p><RichText text={copy.architecture} /></p>
      <div className="formulas">
        {equations[language].map((svg, index) => (
          <figure className="formula" key={index}>
            <figcaption><strong>{copy.formulaNames[index]}</strong></figcaption>
            <div className="formula-math" role="img" aria-label={copy.formulaNames[index]} dangerouslySetInnerHTML={{ __html: svg }} />
            <p className="muted small"><RichText text={copy.formulaNotes[index]} /></p>
          </figure>
        ))}
      </div>

      <h2>{copy.searchTitle}</h2>
      <p><RichText text={copy.search} /></p>

      <h2>{copy.thanksTitle}</h2>
      <p><RichText text={copy.thanks} /></p>
      <p className="source">{copy.source} <SourceLink /></p>

      <h2>{copy.referencesTitle}</h2>
      <ol className="references">{references.map((ref, i) => <li key={i}><span className="ref-n">[{i + 1}]</span>{ref}</li>)}</ol>
    </article>
  );
}

export default function Learn() {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage === 'zh' ? 'zh' : 'en';
  return (
    <div className="page learn">
      <PageHeader>{t('home.learn')}</PageHeader>
      <Tabs.Root defaultValue="rules">
        <Tabs.List className="tabs" aria-label={t('home.learn')}>
          <Tabs.Trigger value="rules">{t('learn.rules')}</Tabs.Trigger>
          <Tabs.Trigger value="about">{t('learn.about')}</Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="rules"><Rules copy={learnCopy[language]} /></Tabs.Content>
        <Tabs.Content value="about"><About language={language} /></Tabs.Content>
      </Tabs.Root>
    </div>
  );
}
