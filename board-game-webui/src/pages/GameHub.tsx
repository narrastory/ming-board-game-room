import { ArrowUpRight } from 'lucide-react';
import { useEffect, type CSSProperties } from 'react';
import { Link } from 'react-router';
import { Trans, useTranslation } from 'react-i18next';
import { GAME_ENGINES } from '../config';
import { GomokuBoard, type BoardMark as GomokuMark } from '../gomoku/GomokuBoard';
import { parseRecord, position, squareName as gomokuSquareName } from '../gomoku/board';
import { preloadEngineRuntime } from '../engine/loader';
import { BLACK, cell, initialGame, squareName as reversiSquareName } from '../engine/board';
import { importRecord } from '../game/state';
import { parseIccs, position as xiangqiPosition, START_FEN } from '../xiangqi/board';
import { formatMove } from '../xiangqi/notation';
import { XiangqiBoard } from '../xiangqi/XiangqiBoard';
import { QuoridorBoard, type Mark as QuoridorMark } from '../quoridor/QuoridorBoard';
import { position as quoridorPosition } from '../quoridor/board';
import { isWall, localizedActionName, parseRecord as quoridorRecord } from '../quoridor/actions';
import hubMarks from '../generated/hub-marks.json';
import { HUB_SAMPLES } from './hub-samples';
import '../styles/gomoku.css';
import '../styles/hub.css';

const gomoku = position(parseRecord(HUB_SAMPLES.gomoku));
const reversiRecord = importRecord(HUB_SAMPLES.reversi);
const reversi = 'state' in reversiRecord ? reversiRecord.state.frames[reversiRecord.state.cursor].game : initialGame();
const xiangqi = xiangqiPosition(START_FEN, parseIccs(HUB_SAMPLES.xiangqi));
const quoridor = quoridorPosition(quoridorRecord(HUB_SAMPLES.quoridor));
const quoridorLastWall = quoridor.moves.filter(isWall).at(-1) ?? null;
type Game = keyof typeof GAME_ENGINES;
const entries = Object.keys(GAME_ENGINES) as Game[];
const engines = Object.values(GAME_ENGINES);
const totalParams = engines.reduce((total, { parameters }) => total + parameters, 0);
const totalMB = Math.round(engines.reduce((total, { bytes }) => total + bytes, 0) / 1e6);
const maxParams = Math.max(...engines.map(({ parameters }) => parameters));
const ratio = Math.round(7e9 / totalParams / 100) * 100;

const reversiMarks = new Map(hubMarks.reversi.marks.map(mark => [mark.move, mark]));
const gomokuMarks = new Map<number, GomokuMark>(hubMarks.gomoku.marks.map(({ move, label, rank }) =>
  [move, { value: label, description: label, kind: 'estimate', rank }]));
const xiangqiMarks = hubMarks.xiangqi.marks.map(mark => ({ ...mark, best: mark.rank === 0 }));
const quoridorMarks = hubMarks.quoridor.marks.map<QuoridorMark>(({ move, label, rank }) =>
  ({ action: move, label, rank, kind: rank === 0 ? 'best' : 'other' }));

function HubBoard({ game }: { game: Game }) {
  switch (game) {
    case 'gomoku': return <GomokuBoard board={gomoku} compact showLast={false} marks={gomokuMarks} />;
    case 'xiangqi': return <XiangqiBoard position={xiangqi} compact last={null} marks={xiangqiMarks} arrow={hubMarks.xiangqi.best} />;
    case 'quoridor': return <QuoridorBoard position={quoridor} bottom="north" compact last={quoridorLastWall} marks={quoridorMarks} />;
    case 'reversi': return <div className="reversi-sample">{Array.from({ length: 64 }, (_, i) => {
      const side = cell(reversi, i);
      const mark = reversiMarks.get(i);
      return <span key={i} className={(i + Math.floor(i / 8)) % 2 ? 'dark' : undefined}>
        {side !== 0 && <i className={'disc ' + (side === BLACK ? 'black' : 'white')} />}
        {mark && <span className="mark" data-hub-rank={mark.rank} style={{ '--hub-rank': mark.rank } as CSSProperties}>{mark.label}</span>}
      </span>;
    })}</div>;
  }
}

export default function GameHub() {
  const { t, i18n } = useTranslation();
  useEffect(() => {
    void preloadEngineRuntime().catch(() => { /* AI routes retry on demand. */ });
  }, []);
  const language = i18n.resolvedLanguage ?? 'en';
  const compact = new Intl.NumberFormat(language, { notation: 'compact', maximumSignificantDigits: 3 });
  const integer = new Intl.NumberFormat(language);
  const paramParts = new Intl.NumberFormat(language, { notation: 'compact', maximumSignificantDigits: 2 }).formatToParts(totalParams);
  const figures = [
    { label: 'figModels', value: integer.format(engines.length) },
    { label: 'figParams', value: paramParts.filter(part => part.type !== 'compact').map(part => part.value).join('').trim(),
      unit: paramParts.find(part => part.type === 'compact')?.value },
    { label: 'figSize', value: integer.format(totalMB), unit: 'MB' },
    { label: 'figUploads', value: integer.format(0) },
  ];
  const recommendations = {
    reversi: reversiSquareName(hubMarks.reversi.best),
    gomoku: gomokuSquareName(hubMarks.gomoku.best),
    xiangqi: formatMove(xiangqi, hubMarks.xiangqi.best, language),
    quoridor: localizedActionName(hubMarks.quoridor.best, language.startsWith('zh') ?
      horizontal => t(horizontal ? 'quoridor.horizontal' : 'quoridor.vertical') : undefined),
  };
  return <div className="game-hub">
    <h1>{t('hub.name')}</h1>
    <section className="hub-hero">
      <p className="hub-thesis"><Trans i18nKey="hub.thesis" components={{ em: <em /> }} /></p>
      <p className="hub-sub">{t('hub.sub')}</p>
      <div className="hub-figures">
        {figures.map(({ label, value, unit }) => <div key={label}>
          <strong className="hub-amount num">{value}{unit && <small>{unit}</small>}</strong>
          <span>{t('hub.' + label)}</span>
        </div>)}
      </div>
      <p className="hub-scale"><Trans i18nKey="hub.scaleNote" values={{ ratio: integer.format(ratio) }} components={{ b: <b /> }} /></p>
    </section>
    <div className="game-entries">
      {entries.map(game => {
        const { name, parameters, bytes } = GAME_ENGINES[game];
        const title = t('hub.' + game);
        const descriptionId = 'hub-detail-' + game;
        const side = hubMarks[game].toMove;
        const sideName = game === 'xiangqi' ? t('xiangqi.' + side) : t('common.' + side);
        return <Link className="game-entry" key={game} to={'/' + game} aria-label={title} aria-describedby={descriptionId}>
          <div className="entry-board" aria-hidden="true"><HubBoard game={game} /></div>
          <div className="entry-caption">
            <h2>{title}</h2><ArrowUpRight size={22} aria-hidden="true" />
            <div className="entry-description" id={descriptionId}>
              <p>{t('hub.' + game + 'Detail')}</p>
              <p className="entry-modes">{t('hub.modes')}</p>
              <div className="entry-model">
                <div className="entry-model-id num">
                  <span className="entry-model-name">{name}</span><span className="entry-model-dot" aria-hidden="true">·</span>
                  <span>{t('hub.params', { n: compact.format(parameters) })}</span><span className="entry-model-dot" aria-hidden="true">·</span>
                  <span>{t('hub.size', { n: (bytes / 1e6).toFixed(1) })}</span>
                </div>
                <div className="entry-param-bar" title={t('hub.barTitle')} aria-hidden="true">
                  <i style={{ width: 100 * parameters / maxParams + '%' }} />
                </div>
                <p className="entry-ai-pick">{t('hub.aiPick', { side: sideName, move: recommendations[game] })}</p>
              </div>
            </div>
          </div>
        </Link>;
      })}
    </div>
  </div>;
}
