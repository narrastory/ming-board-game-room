import { Tabs } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { EngineOverview } from '../components/EngineOverview';
import { PageHeader } from '../components/layout/AppShell';
import { GAME_ENGINES } from '../config';
import { gomokuLearnCopy } from '../i18n/gomoku-learn';
import { parseRecord, position } from './board';
import { GomokuArchitecture } from './GomokuArchitecture';
import { GomokuBoard } from './GomokuBoard';
import '../styles/gomoku.css';
import '../styles/learn.css';
import '../styles/gomoku-learn.css';

type Copy = typeof gomokuLearnCopy.en;
const historyLinks = [
  'https://renju.se/rif/proof/Go-Moku.pdf',
  'https://gomoku.renju.net/wc/',
  'https://cdn.aaai.org/Symposia/Fall/1993/FS-93-02/FS93-02-001.pdf',
  'https://gomocup.org/detail-information/',
];
const references = [
  ['L. V. Allis et al.', 'Go-Moku Solved by New Search Techniques', 'AAAI Fall Symposium, 1993', historyLinks[2]],
  ['Z. Liu et al.', 'Swin Transformer: Hierarchical Vision Transformer Using Shifted Windows', 'ICCV, 2021', 'https://openaccess.thecvf.com/content/ICCV2021/html/Liu_Swin_Transformer_Hierarchical_Vision_Transformer_Using_Shifted_Windows_ICCV_2021_paper.html'],
  ['D. Silver et al.', 'Mastering Chess and Shogi by Self-Play with a General Reinforcement Learning Algorithm', '2017', 'https://arxiv.org/abs/1712.01815'],
  ['sigmoid', 'katago-gomoku-distill-2025.5', 'ModelScope · fs15x', 'https://www.modelscope.cn/datasets/sigmoid/katago-gomoku-distill-2025.5'],
];
const rows = [
  ['1', '1.86064', '0.48370', '67.48%'],
  ['2', '1.81104', '0.46090', '69.38%'],
];
const winExample = position(parseRecord('F8 F9 G8 G9 H8 H9 I8 I9 J8'));

function Rules({ copy }: { copy: Copy }) {
  const { t } = useTranslation();
  return <article className="prose gomoku-rules">
    <h2>{t('gomoku.ruleTitle')}</h2>
    <ol className="rules">
      <li>{t('gomoku.nextMove')}</li><li>{t('gomoku.lineRule')}</li><li>{t('gomoku.drawRule')}</li>
    </ol>
    <p className="hint-text">{t('gomoku.openingRule')}</p>
    <figure className="gomoku-rule-example">
      <GomokuBoard board={winExample} showLast={false} />
      <figcaption>{t('gomoku.ruleExample')}</figcaption>
    </figure>
    <h2>{copy.historyTitle}</h2>
    <ol className="gomoku-history-notes">{copy.history.map(([title, description, source], index) => <li key={title}>
      <h3>{title}</h3><p>{description}</p>
      <div className="gomoku-history-links">
        <a className="link small" href={historyLinks[index]} target="_blank" rel="noopener noreferrer">{source}</a>
        {index === 1 && <a className="link small" href="https://mail.renju.net/rifrules/" target="_blank" rel="noopener noreferrer">{copy.renjuRules}</a>}
      </div>
    </li>)}</ol>
    <Link className="btn primary cta" to="/gomoku/ai">{t('learn.playNow')}</Link>
  </article>;
}

function About({ copy, language }: { copy: Copy; language: keyof typeof gomokuLearnCopy }) {
  return <article className="prose engine-about">
    <p className="about-intro">{copy.aboutIntro}</p>
    <EngineOverview title={copy.paperTitle} summary={copy.abstract} facts={[
      [copy.parameters, GAME_ENGINES.gomoku.parameters.toLocaleString(language)],
      [copy.modelSize, (GAME_ENGINES.gomoku.bytes / 1e6).toFixed(2) + ' MB'],
    ]} />

    <h2>{copy.architecture}</h2>
    <GomokuArchitecture language={language} />
    <p>{copy.lineText}</p><p>{copy.attentionText} <a className="link" href={references[1][3]} target="_blank" rel="noopener noreferrer">[2]</a></p>

    <h2>{copy.trainTitle}</h2>
    <p>{copy.trainText} <a className="link" href={references[3][3]} target="_blank" rel="noopener noreferrer">[4]</a></p>
    <figure className="formula">
      <figcaption><strong>{copy.lossLabel}</strong></figcaption>
      <div className="formula-math gomoku-equation"><var>ℒ</var> = <var>H</var>(π<sub>teacher</sub>, π<sub>model</sub>) + <var>H</var>(<var>q</var><sub>teacher</sub>, <var>q</var><sub>model</sub>)</div>
      <p className="muted small">{copy.lossText}</p>
    </figure>
    <p>{copy.selfPlay} <a className="link" href={references[2][3]} target="_blank" rel="noopener noreferrer">[3]</a></p>

    <h2>{copy.searchTitle}</h2>
    <p>{copy.searchText}</p>
    <figure className="formula">
      <figcaption><strong>{copy.valueLabel}</strong></figcaption>
      <div className="formula-math gomoku-equation"><var>v</var> = <var>p</var><sub>W</sub> − <var>p</var><sub>L</sub>
        <span><var>s</var> = (1 + <var>v</var>) / 2 = <var>p</var><sub>W</sub> + ½<var>p</var><sub>D</sub></span></div>
    </figure>

    <h2>{copy.resultsTitle}</h2>
    <p>{copy.strength}</p>
    <div className="table-wrap">
      <table className="bench num">
        <caption>{copy.tableCaption}</caption>
        <thead><tr>{copy.columns.map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
        <tbody>{rows.map(([epoch, policy, value, top]) => <tr key={epoch}><th scope="row">{epoch}</th>
          <td>{policy}</td><td>{value}</td><td className="score">{top}</td></tr>)}</tbody>
      </table>
    </div>
    <p className="muted small table-note">{copy.resultsText}</p>

    <h2>{copy.references}</h2>
    <ol className="references">{references.map(([author, title, venue, href], index) => <li key={href}>
      <span className="ref-n">[{index + 1}]</span>
      <span>{author}. <a className="link" href={href} target="_blank" rel="noopener noreferrer">{title}</a>. {venue}.</span>
    </li>)}</ol>
  </article>;
}

export default function GomokuLearn() {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage === 'zh' ? 'zh' : 'en';
  const copy = gomokuLearnCopy[language];
  return <div className="page learn">
    <PageHeader>{t('home.learn')}</PageHeader>
    <Tabs.Root defaultValue="rules">
      <Tabs.List className="tabs" aria-label={t('home.learn')}>
        <Tabs.Trigger value="rules">{t('learn.rules')}</Tabs.Trigger>
        <Tabs.Trigger value="about">{t('learn.about')}</Tabs.Trigger>
      </Tabs.List>
      <Tabs.Content value="rules"><Rules copy={copy} /></Tabs.Content>
      <Tabs.Content value="about"><About copy={copy} language={language} /></Tabs.Content>
    </Tabs.Root>
  </div>;
}
