import { Tabs } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { QUORIDOR_MODEL_SIZE_MB } from '../config';
import { PageHeader } from '../components/layout/AppShell';
import { quoridorLearnCopy } from '../i18n/quoridor-learn';
import { ruleDiagrams } from './examples';
import { QuoridorArchitecture } from './QuoridorArchitecture';
import { QuoridorBoard } from './QuoridorBoard';
import '../styles/learn.css';
import '../styles/quoridor-learn.css';

type Copy = typeof quoridorLearnCopy.en;
const references = [
  ['D. Silver et al.', 'Mastering Chess and Shogi by Self-Play with a General Reinforcement Learning Algorithm', '2017', 'https://arxiv.org/abs/1712.01815'],
  ['I. Danihelka et al.', 'Policy Improvement by Planning with Gumbel', 'ICLR 2022', 'https://openreview.net/forum?id=bERaNdoegnO'],
  ['A. Vaswani et al.', 'Attention Is All You Need', '2017', 'https://arxiv.org/abs/1706.03762'],
] as const;

function Citation({ index }: { index: number }) {
  const [, title, , url] = references[index];
  return <a className="link" href={url} aria-label={title} target="_blank" rel="noopener noreferrer">[{index + 1}]</a>;
}

function Rules({ copy }: { copy: Copy }) {
  const { t } = useTranslation();
  return <article className="prose quoridor-rules">
    <h2>{copy.rulesTitle}</h2>
    <ol className="rules">{copy.rules.map(([title, rule]) => <li key={title}><strong>{title}</strong> {rule}</li>)}</ol>
    <h2>{copy.examplesTitle}</h2>
    <div className="quoridor-rule-examples">
      {ruleDiagrams.map(({ id, board, targets, wall }) => {
        const [title, explain] = copy.examples[id];
        return <figure key={id} className="quoridor-rule-example">
          <QuoridorBoard position={board} compact bottom="south" last={null} targets={targets} demoWall={wall} />
          <figcaption><strong>{title}</strong><span>{explain}</span></figcaption>
        </figure>;
      })}
    </div>
    <Link className="btn primary cta" to="/quoridor/ai">{t('learn.playNow')}</Link>
  </article>;
}

function About({ copy }: { copy: Copy }) {
  return <article className="prose quoridor-paper">
    <header><h2>{copy.paperTitle}</h2></header>
    <h2>{copy.abstractTitle}</h2><p>{copy.abstract}</p>
    <dl className="facts">
      <div><dt>{copy.parameters}</dt><dd className="num">631,010</dd></div>
      <div><dt>{copy.modelSize}</dt><dd className="num">{QUORIDOR_MODEL_SIZE_MB} MB</dd></div>
      <div><dt>{copy.input}</dt><dd>{copy.inputShape}</dd></div>
      <div><dt>{copy.searchMethod}</dt><dd>{copy.halving}</dd></div>
    </dl>
    <h2>1. {copy.architectureTitle}</h2>
    <QuoridorArchitecture labels={copy.diagram} />
    <p>{copy.architectureText}</p>
    <p>{copy.attentionText} <Citation index={2} /></p>
    <h2>2. {copy.trainTitle}</h2>
    <p>{copy.trainText} <Citation index={0} /></p>
    <p className="muted small table-note">{copy.trainSource}</p>
    <h2>3. {copy.searchTitle}</h2>
    <p>{copy.searchText} <Citation index={1} /></p>
    <h2>4. {copy.resultsTitle}</h2>
    <p>{copy.resultsText}</p>
    <div className="table-wrap">
      <table className="bench num">
        <thead><tr>{copy.resultColumns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead>
        <tbody>
          <tr><th scope="row">1</th><td>216</td><td>40</td></tr>
          <tr><th scope="row">150</th><td>255</td><td>1</td></tr>
        </tbody>
      </table>
    </div>
    <p className="muted small table-note">{copy.resultsSource}</p>
    <h2>{copy.references}</h2>
    <ol className="references">{references.map(([authors, title, year, url], index) => <li key={url}>
      <span className="ref-n">[{index + 1}]</span>
      <span>{authors} <a className="link" href={url} target="_blank" rel="noopener noreferrer">{title}</a>. {year}.</span>
    </li>)}</ol>
  </article>;
}

export default function QuoridorLearn() {
  const { t, i18n } = useTranslation();
  const copy = quoridorLearnCopy[i18n.resolvedLanguage === 'zh' ? 'zh' : 'en'];
  return <div className="page quoridor-learn">
    <PageHeader>{t('home.learn')}</PageHeader>
    <Tabs.Root defaultValue="rules">
      <Tabs.List className="tabs" aria-label={t('home.learn')}>
        <Tabs.Trigger value="rules">{t('learn.rules')}</Tabs.Trigger>
        <Tabs.Trigger value="about">{t('learn.about')}</Tabs.Trigger>
      </Tabs.List>
      <Tabs.Content value="rules"><Rules copy={copy} /></Tabs.Content>
      <Tabs.Content value="about"><About copy={copy} /></Tabs.Content>
    </Tabs.Root>
  </div>;
}
