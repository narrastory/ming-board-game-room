import { Tabs } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import { GAME_ENGINES, XIANGQI_MODEL_SIZE_MB } from '../config';
import { Link } from 'react-router';
import { EngineOverview } from '../components/EngineOverview';
import { PageHeader } from '../components/layout/AppShell';
import { xiangqiLearnCopy } from '../i18n/xiangqi-learn';
import { moveFrom, moveTo } from './actions';
import { fromFen, legalMoves } from './board';
import { XiangqiArchitecture } from './XiangqiArchitecture';
import { XiangqiBoard, XiangqiPiece } from './XiangqiBoard';
import '../styles/learn.css';
import '../styles/xiangqi-learn.css';

type Copy = typeof xiangqiLearnCopy.en;
const pieces = [
  ['general', 7], ['advisor', 2], ['elephant', 6], ['horse', 5],
  ['chariot', 1], ['cannon', 3], ['soldier', 4],
] as const;

const examples = [
  { id: 'horse', fen: '3k5/9/9/9/4P4/4N4/9/9/9/4K4 w - - 0 1', source: 4 * 9 + 4 },
  { id: 'cannon', fen: '3k5/9/9/4r4/9/4P4/9/4C4/9/4K4 w - - 0 1', source: 2 * 9 + 4 },
  { id: 'generals', fen: '4k4/9/9/9/4P4/9/9/9/9/4K4 w - - 0 1', source: 5 * 9 + 4 },
] as const;

const demonstrations = examples.map(({ id, fen, source }) => {
  const position = fromFen(fen);
  const destinations = legalMoves(position).filter(move => moveFrom(move) === source).map(moveTo);
  const targets = id === 'cannon' ? destinations.filter(square => position.cells[square] !== 0) : destinations;
  return { id, position, source, targets };
});

const references = [
  ['A. Vaswani et al', 'Attention Is All You Need', '2017', 'https://arxiv.org/abs/1706.03762'],
  ['D. Silver et al', 'Mastering Chess and Shogi by Self-Play with a General Reinforcement Learning Algorithm', '2017', 'https://arxiv.org/abs/1712.01815'],
  ['M. H. M. Winands, Y. Björnsson, J.-T. Saito', 'Monte-Carlo Tree Search Solver', 'Computers and Games, 2008', 'https://link.springer.com/chapter/10.1007/978-3-540-87608-3_3'],
  ['official-pikafish', 'Px0', 'GitHub', 'https://github.com/official-pikafish/px0'],
] as const;

const inferenceRows = [
  ['1', '7.30', '12.25'], ['4', '22.21', '11.34'], ['8', '42.01', '11.46'],
  ['16', '81.70', '12.03'], ['32', '159.07', '14.68'], ['64', '332.78', '58.33'],
];

const validationRows = [
  ['2.68828', '0.82157', '30.41%', '59.44%'],
  ['2.28802', '0.78828', '43.53%', '60.59%'],
];

function Rules({ copy }: { copy: Copy }) {
  const { t } = useTranslation();
  return <article className="prose xiangqi-rules">
    <h2>{copy.goalTitle}</h2><p>{copy.goal}</p>

    <h2>{copy.movesTitle}</h2>
    <table className="xiangqi-piece-table">
      <thead><tr><th scope="col">{copy.pieceColumn}</th><th scope="col">{copy.moveColumn}</th></tr></thead>
      <tbody>{pieces.map(([id, piece]) => {
        const [name, movement] = copy.pieces[id];
        return <tr key={id}>
          <th scope="row"><span className="xiangqi-piece-name">
            <span className="xiangqi-rule-pieces" aria-hidden="true"><XiangqiPiece piece={piece} /><XiangqiPiece piece={piece + 7} /></span>
            {name}
          </span></th>
          <td>{movement}</td>
        </tr>;
      })}</tbody>
    </table>

    <h2>{copy.examplesTitle}</h2>
    <div className="xiangqi-rule-examples">
      {demonstrations.map(({ id, position, source, targets }) => {
        const [title, explanation] = copy.examples[id];
        return <figure key={id} className="xiangqi-rule-example">
          <XiangqiBoard position={position} focus={source} targets={targets} compact last={null} />
          <figcaption><strong>{title}</strong><span>{explanation}</span></figcaption>
        </figure>;
      })}
    </div>

    <h2>{copy.outcomesTitle}</h2>
    <ol className="rules">{copy.outcomes.map(([label, description]) => <li key={label}><strong>{label}</strong> {description}</li>)}</ol>
    <p className="muted xiangqi-repetition-note">{copy.repetition}{' '}
      <a className="link" href="https://www.wxf-xiangqi.org/images/wxf-rules/2018_World_XiangQi_Rules_English2018.pdf" target="_blank" rel="noopener noreferrer">{copy.federationRules}</a>
    </p>
    <Link className="btn primary cta" to="/xiangqi/ai">{t('learn.playNow')}</Link>
  </article>;
}

function Citation({ index }: { index: number }) {
  const reference = references[index];
  return <a className="link" href={reference[3]} aria-label={reference[1]} target="_blank" rel="noopener noreferrer">[{index + 1}]</a>;
}

function ResultsTable({ caption, columns, rows }: { caption: string; columns: string[]; rows: string[][] }) {
  return <div className="table-wrap">
    <table className="bench num">
      <caption>{caption}</caption>
      <thead><tr>{columns.map(column => <th scope="col" key={column}>{column}</th>)}</tr></thead>
      <tbody>{rows.map(([label, ...values]) => <tr key={label}>
        <th scope="row">{label}</th>
        {values.map((value, index) => <td key={columns[index + 1]}>{value}</td>)}
      </tr>)}</tbody>
    </table>
  </div>;
}

function About({ copy, language }: { copy: Copy; language: keyof typeof xiangqiLearnCopy }) {
  return <article className="prose engine-about xiangqi-paper">
    <p className="about-intro">{copy.aboutIntro}</p>
    <EngineOverview title={copy.paperTitle} summary={copy.abstract} facts={[
      [copy.parameters, GAME_ENGINES.xiangqi.parameters.toLocaleString(language)], [copy.modelSize, `${XIANGQI_MODEL_SIZE_MB} MB`],
    ]} />

    <h2>{copy.architectureTitle}</h2>
    <XiangqiArchitecture labels={copy.diagram} />
    <p>{copy.architectureText}</p>
    <p>{copy.transformerText} <Citation index={0} /></p>

    <h2>{copy.trainTitle}</h2>
    <p>{copy.trainText}</p>
    <p className="muted small">{copy.trainSource}</p>

    <h2>{copy.searchTitle}</h2>
    <p>{copy.searchText} <Citation index={1} /></p>
    <p>{copy.solverText} <Citation index={2} /> <Citation index={3} /></p>
    <ResultsTable caption={copy.inferenceCaption} columns={copy.inferenceColumns} rows={inferenceRows} />
    <p className="muted small table-note">{copy.inferenceSource}</p>

    <h2>{copy.resultsTitle}</h2>
    <p>{copy.strength}</p>
    <p>{copy.resultsText}</p>
    <ResultsTable caption={copy.resultsCaption} columns={copy.resultsColumns} rows={validationRows.map((row, index) => [copy.checkpoints[index], ...row])} />
    <p className="muted small table-note">{copy.resultsSource}</p>

    <h2>{copy.references}</h2>
    <ol className="references">{references.map(([author, title, venue, href], index) => <li key={href}>
      <span className="ref-n">[{index + 1}]</span>
      <span>{author}. <a className="link" href={href} target="_blank" rel="noopener noreferrer">{title}</a>. {venue}.</span>
    </li>)}</ol>
  </article>;
}

export default function XiangqiLearn() {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage === 'zh' ? 'zh' : 'en';
  const copy = xiangqiLearnCopy[language];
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
