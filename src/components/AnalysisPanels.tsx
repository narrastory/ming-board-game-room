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
import { Scoresheet } from './board/GameBoard';
import { Modal } from './ui/Modal';

/** Black's chance as two numerals over a split bar (ink for black, ivory for white). */
export function WinBar({ frame, info }: { frame: Frame; info?: SearchInfo }) {
  const { t } = useTranslation();
  const { game, terminal } = frame;
  const [black, white] = terminal ? counts(game) : [0, 0];
  const difference = terminal ? black - white : info?.exact ? info.score * game.toPlay : undefined;
  const rate = info ? blackWinRate(info.value, game.toPlay) : 50;
  return (
    <section className="section">
      <h2>{t('analysis.winrate')}</h2>
      {difference !== undefined ? (
        <p className="verdict">
          <strong>{difference === 0 ? t('analysis.exactDraw') : t(difference > 0 ? 'analysis.exactBlack' : 'analysis.exactWhite', { score: signedScore(Math.abs(difference)) })}</strong>
          <span className="muted">{t(terminal ? 'common.gameOver' : 'analysis.exactNote')}</span>
        </p>
      ) : info ? (
        <>
          <div className="odds num">
            <span><i className="disc black" aria-hidden="true" /><strong>{rate}</strong>%</span>
            <span><strong>{100 - rate}</strong>%<i className="disc white" aria-hidden="true" /></span>
          </div>
          <div className="odds-bar" role="img" aria-label={t('common.black') + ' ' + rate + '%, ' + t('common.white') + ' ' + (100 - rate) + '%'}>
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
    <section className="section">
      <h2>{t('analysis.candidates')}</h2>
      {moves.length ? (
        <ol className="candidates">
          {moves.slice(0, 3).map(move => (
            <li className={move.sq === best ? 'top' : undefined} key={move.sq} onMouseEnter={() => onHover(move.sq)} onMouseLeave={() => onHover(null)}>
              <strong className="cand-sq">{squareName(move.sq)}</strong>
              <span className="cand-value num">{candidateLabel(move)}{move.exact !== undefined && <small>{t('analysis.exact')}</small>}</span>
              <span className="cand-line">{variationText(move)}</span>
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
        <Scoresheet frames={state.frames} cursor={state.cursor} onSelect={navigate} />
        <p className="record-text num">{exported ? exported.match(/../g)!.join(' ') : t('analysis.noMoves')}</p>
        <div className="btn-row record-actions">
          <button className="btn" type="button" disabled={state.frames.length === 1} onClick={() => void copyMoves()}><Copy size={15} aria-hidden="true" />{t('analysis.' + (feedback ?? 'copy'))}</button>
          <button className="btn" type="button" onClick={() => { setText(''); setError(undefined); setOpen(true); }}><Upload size={15} aria-hidden="true" />{t('analysis.import')}</button>
        </div>
        <button className="btn quiet reset" type="button" onClick={() => { setCopy(undefined); reset(); }}><RotateCcw size={15} aria-hidden="true" />{t('analysis.reset')}</button>
      </section>
      <Modal open={open} onOpenChange={setOpen} title={t('analysis.import')}>
        <form className="import" onSubmit={submit}>
          <label htmlFor="move-record" className="muted">{t('analysis.importLabel')}</label>
          <textarea id="move-record" value={text} placeholder="f5d6c3d3c4" rows={3} spellCheck={false} autoCapitalize="off"
            aria-invalid={error !== undefined} aria-describedby={error !== undefined ? 'import-error' : undefined}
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
