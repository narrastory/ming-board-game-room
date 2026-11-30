import { useTranslation } from 'react-i18next';
import type { ReactNode } from 'react';
import { GAME_ENGINES } from '../config';
import { beginGame } from '../game/state';
import { useBackendLabel, type EngineLoadView } from '../engine/loader';
import { Board } from './board/Board';

const opening = beginGame().frames[0];
type Game = keyof typeof GAME_ENGINES;

function Progress({ load, game = 'reversi' }: { load: EngineLoadView; game?: Game }) {
  const { t, i18n } = useTranslation();
  const { state, retry } = load;
  if (state.phase === 'ready') return null;
  if (state.phase === 'failed') {
    return (
      <div className="loading failed" role="alert">
        <p><strong>{t('loader.failed')}</strong></p>
        <p className="muted">{t(state.error, { file: state.file })}</p>
        <button type="button" className="btn" onClick={() => void retry()}>{t('loader.retry')}</button>
      </div>
    );
  }
  const downloading = state.phase === 'downloading';
  const copy = game === 'reversi' ? 'loader' : game + '.loader';
  const format = new Intl.NumberFormat(i18n.resolvedLanguage, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return (
    <div className="loading" aria-busy="true">
      <p><strong>{t(state.phase === 'starting' ? 'loader.starting' : copy + '.title')}</strong></p>
      <div className="bar" role="progressbar" aria-label={t(copy + '.title')}
        aria-valuemin={0} aria-valuemax={downloading ? state.total : undefined} aria-valuenow={downloading ? state.loaded : undefined}>
        <span className={downloading ? '' : 'indeterminate'} style={downloading ? { width: (100 * state.loaded / state.total) + '%' } : undefined} />
      </div>
      <p className="muted num">
        {downloading && <span>{t('loader.download', { loaded: format.format(state.loaded / 1e6), total: format.format(state.total / 1e6) })}</span>}
        {' '}{t(copy + '.note', { size: (GAME_ENGINES[game].bytes / 1e6).toFixed(game === 'reversi' ? 0 : 2) })}
      </p>
    </div>
  );
}

/** In place of the board while the engine loads: the opening position, dimmed, with the progress on top. */
export function BoardLoader({ load }: { load: EngineLoadView }) {
  return <Board frame={opening} dim overlay={<BoardProgress load={load} />} />;
}

function BoardProgress({ load, game }: { load: EngineLoadView; game?: Game }) {
  return <div className="board-toast action loader-toast"><Progress load={load} game={game} /></div>;
}

export function EngineBoard({ load, game, children }: { load?: EngineLoadView; game: Game; children: ReactNode }) {
  if (!load) return children;
  const pending = load.state.phase !== 'ready';
  return <div className="engine-board">
    <div inert={pending}>{children}</div>
    {pending && <BoardProgress load={load} game={game} />}
  </div>;
}

export function EngineReady({ load }: { load: EngineLoadView }) {
  return load.state.phase === 'ready' ? <Ready engine={load.state.engine} /> : null;
}

function Ready({ engine }: { engine: Parameters<typeof useBackendLabel>[0] }) {
  const { t } = useTranslation();
  const backend = useBackendLabel(engine);
  return <p className="engine-ready" role="status"><i className="disc white" aria-hidden="true" />{t('loader.readyOn', { backend })}</p>;
}
