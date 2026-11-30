import { Copy, Pause, Play, RotateCcw, Upload } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { Engine } from '../engine/client';
import { counts, squareName } from '../engine/board';
import type { MoveStat, SearchInfo } from '../engine/mcts';
import { blackWinRate, candidateLabel, signedScore, variationText } from '../game/analysis';
import { exportRecord, importRecord, type Frame, type GameState } from '../game/state';
import type { usePositionAnalysis } from '../game/usePositionAnalysis';
import { useBackendLabel } from '../engine/loader';
import { CandidatePanel, CandidateStats, ScoreNumber, ScorePanel } from './AnalysisSections';
import { MoveTable } from './board/GameBoard';
import { Modal } from './ui/Modal';

/** Black's chance as two numerals over a split bar (ink for black, ivory for white). */
export function WinBar({ frame, info, previousPly, currentPly }: {
  frame: Frame; info?: SearchInfo; previousPly?: number; currentPly: number;
}) {
  const { t } = useTranslation();
  const { game, terminal } = frame;
  const [black, white] = terminal ? counts(game) : [0, 0];
  const difference = terminal ? black - white : info?.exact ? info.score * game.toPlay : undefined;
  const rate = difference !== undefined ? difference > 0 ? 100 : difference < 0 ? 0 : 50
    : info ? blackWinRate(info.value, game.toPlay) : undefined;
  const verdict = difference === undefined ? rate === undefined ? t('analysis.empty') : undefined : (
    <span className="verdict">
      <strong>{difference === 0 ? t('analysis.exactDraw') : t(difference > 0 ? 'analysis.exactBlack' : 'analysis.exactWhite', { score: signedScore(Math.abs(difference)) })}</strong>
      {' · '}{t(terminal ? 'common.gameOver' : 'analysis.exactNote')}
    </span>
  );
  const label = rate === undefined ? undefined : t('common.black') + ' ' + rate + '%, ' + t('common.white') + ' ' + (100 - rate) + '%';
  return (
    <ScorePanel note={verdict ?? t('analysis.drawHalf')} previousPly={previousPly} currentPly={currentPly}>
      <div className="odds num">
        <span><i className="disc black" aria-hidden="true" /><ScoreNumber value={rate ?? '—'} />{rate !== undefined && '%'}</span>
        <span><ScoreNumber value={rate === undefined ? '—' : 100 - rate} />{rate !== undefined && '%'}<i className="disc white" aria-hidden="true" /></span>
      </div>
      <div className="odds-bar" data-pending={!label || undefined} role={label ? 'img' : undefined} aria-label={label}>
        {rate !== undefined && <span style={{ width: rate + '%' }} />}
      </div>
    </ScorePanel>
  );
}

export function CandidateList({ moves, best, onHover, onMove, pending, previousPly }: {
  moves: MoveStat[]; best?: number; onHover: (square: number | null) => void;
  onMove: (square: number) => void; pending: boolean; previousPly?: number;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const ordered = [...moves].sort((a, b) => a.exact !== undefined || b.exact !== undefined
    ? Number(b.exact !== undefined) - Number(a.exact !== undefined) : b.visits - a.visits);
  const maxVisits = Math.max(0, ...ordered.filter(move => move.exact === undefined).map(move => move.visits));
  return (
    <CandidatePanel previousPly={moves.length ? previousPly : undefined} sorted={ordered.some(move => move.exact === undefined)}
      controls={ordered.length > 4 ? <button className="btn" type="button" onClick={() => setExpanded(!expanded)}>
        {t(expanded ? 'analysis.showTop' : 'analysis.showAll', { n: ordered.length })}
      </button> : null}>
      {moves.length ? (
        <ol className="candidates">
          {ordered.slice(0, expanded ? undefined : 4).map(move => (
            <li className={move.sq === best ? 'top' : undefined} key={move.sq} onMouseEnter={() => onHover(move.sq)} onMouseLeave={() => onHover(null)}>
              <button className="candidate-move" type="button" onClick={() => onMove(move.sq)}
                onFocus={() => onHover(move.sq)} onBlur={() => onHover(null)}>
                <strong className="cand-sq">{squareName(move.sq)}</strong>
                <span className="cand-value num">{candidateLabel(move)}</span>
                <span className="cand-line" title={variationText(move, Infinity)}>{variationText(move)}</span>
                <CandidateStats visits={move.visits} maxVisits={maxVisits} exact={move.exact !== undefined} />
              </button>
            </li>
          ))}
        </ol>
      ) : <p className="muted">{t(pending ? 'analysis.empty' : 'analysis.noCandidates')}</p>}
    </CandidatePanel>
  );
}

export function EngineStatus({ engine, analysis, terminal, retryEngine }: {
  engine: Engine; analysis: ReturnType<typeof usePositionAnalysis>; terminal: boolean; retryEngine: () => Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const backend = useBackendLabel(engine);
  const { result, status, toggle } = analysis;
  const format = new Intl.NumberFormat(i18n.resolvedLanguage);
  const onAction = () => {
    if (status === 'failed') void retryEngine();
    toggle();
  };
  const speed = status === 'running' && result.info?.elapsedMs
    ? Math.round(result.info.sims * 1000 / result.info.elapsedMs) : 0;
  return (
    <section className="section engine">
      <div className="engine-row">
        <p className={'run ' + status}><i aria-hidden="true" />{t('analysis.' + status)}</p>
        <button className="btn" type="button" onClick={onAction} disabled={terminal || result.info?.exact}>
          {status === 'running' ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
          {t(status === 'failed' ? 'loader.retry' : status === 'running' ? 'analysis.pause' : 'analysis.resume')}
        </button>
      </div>
      <p className="engine-numbers num">
        <span>{t('analysis.searches', { n: format.format(result.sims) })}</span>
        {speed > 0 && <span>{t('analysis.speed', { n: format.format(speed) })}</span>}
      </p>
      <p className="hint-text">{backend}</p>
    </section>
  );
}

export function MoveRecord({ state, navigate, replace, reset }: {
  state: GameState; navigate: (ply: number) => void; replace: (state: GameState) => void; reset: () => void;
}) {
  const { t } = useTranslation();
  const [copy, setCopy] = useState<{ text: string; outcome: 'copied' | 'copyError' }>();
  const exported = exportRecord(state);
  const feedback = copy?.text === exported ? copy.outcome : undefined;
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState<number>();
  async function copyMoves() {
    try {
      await navigator.clipboard.writeText(exported);
      setCopy({ text: exported, outcome: 'copied' });
    } catch {
      setCopy({ text: exported, outcome: 'copyError' });
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const record = importRecord(text);
    if ('error' in record) { setError(record.error); return; }
    replace(record.state);
    setOpen(false);
    setCopy(undefined);
  }
  return (
    <>
      <section className="section">
        <h2>{t('analysis.moves')}</h2>
        <MoveTable frames={state.frames} cursor={state.cursor} onSelect={navigate} />
        <div className="btn-row record-actions">
          <button className="btn" type="button" disabled={state.frames.length === 1} onClick={() => void copyMoves()}><Copy size={15} aria-hidden="true" />{t('analysis.' + (feedback ?? 'copy'))}</button>
          <button className="btn" type="button" onClick={() => { setText(''); setError(undefined); setOpen(true); }}><Upload size={15} aria-hidden="true" />{t('analysis.import')}</button>
        </div>
        <button className="btn quiet reset" type="button" onClick={() => { setCopy(undefined); reset(); }}><RotateCcw size={15} aria-hidden="true" />{t('analysis.reset')}</button>
      </section>
      <Modal open={open} onOpenChange={setOpen} title={t('analysis.import')}>
        <form className="import" onSubmit={submit}>
          <label htmlFor="move-record" className="muted">{t('analysis.importLabel')}</label>
          <p id="record-help" className="hint-text">{t('analysis.recordHelp')}</p>
          <textarea id="move-record" value={text} placeholder="f5d6c3d3c4" rows={3} spellCheck={false} autoCapitalize="off"
            aria-invalid={error !== undefined} aria-describedby={error !== undefined ? 'record-help import-error' : 'record-help'}
            onChange={event => { setError(undefined); setText(event.target.value); }} />
          {error !== undefined && <p id="import-error" className="error" role="alert">{t('analysis.importError', { n: error })}</p>}
          <div className="btn-row">
            <button type="button" className="btn" onClick={() => setOpen(false)}>{t('common.cancel')}</button>
            <button type="submit" className="btn primary">{t('analysis.import')}</button>
          </div>
        </form>
      </Modal>
    </>
  );
}
