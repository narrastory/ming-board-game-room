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
import { Modal } from './ui/Modal';

export function WinBar({ frame, info }: { frame: Frame; info?: SearchInfo }) {
  const { t } = useTranslation();
  const { game, terminal } = frame;
  const [black, white] = terminal ? counts(game) : [0, 0];
  const difference = terminal ? black - white : info?.exact ? info.score * game.toPlay : undefined;
  const rate = info ? blackWinRate(info.value, game.toPlay) : 50;
  return (
    <section className="panel win-panel">
      <h2>{t('analysis.winrate')}</h2>
      {difference !== undefined ? (
        <div className="exact-result">
          <span className={'score-stone ' + (difference > 0 ? 'black' : 'white')} hidden={difference === 0} />
          <strong>{difference === 0 ? t('analysis.exactDraw') : t(difference > 0 ? 'analysis.exactBlack' : 'analysis.exactWhite', { score: signedScore(Math.abs(difference)) })}</strong>
          <span className="exact-tag">{t('analysis.exact')}</span>
        </div>
      ) : info ? (
        <>
          <div className="win-caption">
            <span><i className="score-stone black" />{t('common.black')} <strong>{rate}%</strong></span>
            <span><strong>{100 - rate}%</strong> {t('common.white')}<i className="score-stone white" /></span>
          </div>
          <div className="win-bar" role="img" aria-label={t('common.black') + ' ' + rate + '%'}>
            <span style={{ width: rate + '%' }} />
          </div>
        </>
      ) : <p className="muted">{t('analysis.empty')}</p>}
    </section>
  );
}

export function CandidateList({ moves, best, onHover }: { moves: MoveStat[]; best?: number; onHover: (square: number | null) => void }) {
  const { t } = useTranslation();
  return (
    <section className="panel candidate-panel">
      <h2>{t('analysis.candidates')}</h2>
      {moves.length ? (
        <ol>
          {moves.slice(0, 3).map(move => (
            <li className={move.sq === best ? 'best-candidate' : undefined} key={move.sq} onMouseEnter={() => onHover(move.sq)} onMouseLeave={() => onHover(null)}>
              <strong>{squareName(move.sq)}</strong>
              <span className="candidate-value">{candidateLabel(move)}{move.exact !== undefined && <small>{t('analysis.exact')}</small>}</span>
              <span className="candidate-pv">{variationText(move)}</span>
            </li>
          ))}
        </ol>
      ) : <p className="muted">{t('analysis.empty')}</p>}
    </section>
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
    <section className="panel engine-panel">
      <h2>{t('analysis.engine')}</h2>
      <div className="engine-status-row">
        <span className={'run-status ' + status}><i />{t('analysis.' + status)}</span>
        <button className="button compact" type="button" onClick={onAction} disabled={terminal || result.info?.exact}>
          {status === 'running' ? <Pause size={15} /> : <Play size={15} />}
          {t(status === 'failed' ? 'loader.retry' : status === 'running' ? 'analysis.pause' : 'analysis.resume')}
        </button>
      </div>
      <div className="engine-metrics">
        <span>{t('analysis.searches', { n: format.format(result.sims) })}</span><span>{t('analysis.speed', { n: format.format(speed) })}</span>
      </div>
      <p className="muted">{backend}</p>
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
      <section className="panel move-record">
        <h2>{t('analysis.moves')}</h2>
        {state.frames.length > 1 ? (
          <ol className="record-list">
            {state.frames.map((frame, ply) => frame.square !== null && (
              <li key={ply}>
                <button className="record-move" type="button" aria-current={state.cursor === ply ? 'step' : undefined} onClick={() => navigate(ply)}>
                  <span>{ply}.</span> {squareName(frame.square)}
                </button>
              </li>
            ))}
          </ol>
        ) : <p className="muted">{t('common.noMoves')}</p>}
        <div className="button-row record-actions">
          <button className="button" type="button" disabled={state.frames.length === 1} onClick={() => void copyMoves()}><Copy size={15} />{t('analysis.copy')}</button>
          <button className="button" type="button" onClick={() => { setText(''); setError(undefined); setOpen(true); }}><Upload size={15} />{t('analysis.import')}</button>
        </div>
        {feedback && <p role="status" className={feedback === 'copyError' ? 'loader-error' : 'muted'}>{t('analysis.' + feedback)}</p>}
      </section>
      <button className="button primary reset-analysis" type="button" onClick={() => { setCopy(undefined); reset(); }}><RotateCcw size={15} />{t('analysis.reset')}</button>
      <Modal open={open} onOpenChange={setOpen} title={t('analysis.import')}>
        <form className="import-form" onSubmit={submit}>
          <label htmlFor="move-record">{t('analysis.importLabel')}</label>
          <textarea id="move-record" value={text} placeholder="d3c3c4" rows={3} spellCheck={false} autoCapitalize="off" aria-invalid={error !== undefined} onChange={event => { setError(undefined); setText(event.target.value); }} />
          {error !== undefined && <p className="loader-error" role="alert">{t('analysis.importError', { n: error })}</p>}
          <div className="button-row modal-actions">
            <button type="button" className="button" onClick={() => setOpen(false)}>{t('common.cancel')}</button>
            <button type="submit" className="button primary">{t('analysis.import')}</button>
          </div>
        </form>
      </Modal>
    </>
  );
}
