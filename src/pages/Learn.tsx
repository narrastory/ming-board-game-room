import { ArrowRight } from 'lucide-react';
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
const benchmark = [
  [5, 173, 4, 23, '87.5%'],
  [10, 86, 13, 101, '46.3%'],
  [12, 71, 13, 116, '38.8%'],
  [15, 52, 14, 134, '29.5%'],
];

function RichText({ text }: { text: string }) {
  return text.split(/(\*\*[^*]+\*\*|\[[^\]]+\]\(https:\/\/[^)]+\)|\$B_\{c\(i,j\)\}\$)/g).map((part, index) => {
    if (part.startsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('$')) return <var key={index}>B<sub>c(i,j)</sub></var>;
    const link = /^\[([^\]]+)\]\((https:\/\/[^)]+)\)$/.exec(part);
    if (link) return <a key={index} className="text-link" href={link[2]} target="_blank" rel="noopener">{link[1]}</a>;
    return part;
  });
}

function RuleBoards({ copy }: { copy: typeof learnCopy.en }) {
  return (
    <div className="rule-boards">
      <figure><Board frame={before} /><figcaption>{copy.before}</figcaption></figure>
      <figure><Board frame={after} highlight={after.square !== null ? after.flipped : undefined} /><figcaption>{copy.after}</figcaption></figure>
    </div>
  );
}

function Rules({ copy }: { copy: typeof learnCopy.en }) {
  const { t } = useTranslation();
  return (
    <>
      <section className="panel learn-panel"><h2>{copy.introTitle}</h2><p><RichText text={copy.intro} /></p></section>
      <section className="panel learn-panel"><h2>{copy.howTitle}</h2>
        <ol className="rules-list">
          {copy.rules.map((rule, index) => <li key={rule}><RichText text={rule} />{index === 1 && <RuleBoards copy={copy} />}</li>)}
        </ol>
      </section>
      <section className="panel learn-panel"><h2>{copy.tipsTitle}</h2>
        <ul className="tips-list">{copy.tips.map(tip => <li key={tip}><RichText text={tip} /></li>)}</ul>
      </section>
      <Link className="button primary learn-cta" to="/ai">{t('learn.playNow')}<ArrowRight size={16} /></Link>
    </>
  );
}

function About({ language }: { language: keyof typeof learnCopy }) {
  const copy = learnCopy[language];
  return (
    <>
      <section className="panel learn-panel">
        <h2>{copy.overviewTitle}</h2>
        <p><RichText text={copy.overview} /></p>
        <div className="model-facts">
          <div><strong>838,998</strong><span>{copy.modelParams}</span></div>
          <div><strong>1.95 MB</strong><span>{copy.modelFile}</span></div>
          <div><span>{copy.modelExecution}</span></div>
        </div>
      </section>
      <section className="panel learn-panel">
        <h2>{copy.edaxTitle}</h2><p><RichText text={copy.edax} /></p>
        <table className="benchmark">
          <thead><tr>{copy.table.map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
          <tbody>{benchmark.map(([depth, wins, draws, losses, score]) => (
            <tr key={depth}><th scope="row">{depth}</th><td>{wins}</td><td>{draws}</td><td>{losses}</td><td>{score}</td></tr>
          ))}</tbody>
        </table>
        <p className="muted score-note">{copy.scoreNote}</p>
      </section>
      <section className="panel learn-panel">
        <h2>{copy.architectureTitle}</h2>
        <Architecture diagram={copy.diagram} title={copy.architectureTitle} />
        <p><RichText text={copy.architecture} /></p>
        <div className="formulas">
          {equations[language].map((svg, index) => (
            <figure className="formula" key={index}>
              <h3>{copy.formulaNames[index]}</h3>
              <div role="img" aria-label={copy.formulaNames[index]} dangerouslySetInnerHTML={{ __html: svg }} />
              <figcaption><RichText text={copy.formulaNotes[index]} /></figcaption>
            </figure>
          ))}
        </div>
      </section>
      <section className="panel learn-panel"><h2>{copy.searchTitle}</h2><p><RichText text={copy.search} /></p></section>
      <section className="panel learn-panel">
        <h2>{copy.thanksTitle}</h2>
        <p><RichText text={copy.thanks} /></p>
        <p className="source-line"><span>{copy.source}</span><SourceLink /></p>
      </section>
    </>
  );
}

export default function Learn() {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage === 'zh' ? 'zh' : 'en';
  return (
    <div className="page learn-page">
      <PageHeader>{t('home.learn')}</PageHeader>
      <Tabs.Root defaultValue="rules">
        <Tabs.List className="tabs-list learn-tabs" aria-label={t('home.learn')}>
          <Tabs.Trigger value="rules">{t('learn.rules')}</Tabs.Trigger>
          <Tabs.Trigger value="about">{t('learn.about')}</Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content className="learn-content" value="rules"><Rules copy={learnCopy[language]} /></Tabs.Content>
        <Tabs.Content className="learn-content" value="about"><About language={language} /></Tabs.Content>
      </Tabs.Root>
    </div>
  );
}
