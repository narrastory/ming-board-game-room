import { useTranslation } from 'react-i18next';
import { QUORIDOR_MODEL_SIZE_MB, XIANGQI_MODEL_SIZE_MB } from '../config';
import { beginGame } from '../game/state';
import { useBackendLabel, type EngineLoadView } from '../engine/loader';
import { Board } from './board/Board';

const opening = beginGame().frames[0];
type Game = 'reversi' | 'gomoku' | 'xiangqi' | 'quoridor';
const modelSize: Partial<Record<Game, string>> = { xiangqi: XIANGQI_MODEL_SIZE_MB, quoridor: QUORIDOR_MODEL_SIZE_MB };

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
        {' '}{t(copy + '.note', { size: modelSize[game] })}
      </p>
    </div>
  );
}

/** In place of the board while the engine loads: the opening position, dimmed, with the progress on top. */
export function BoardLoader({ load }: { load: EngineLoadView }) {
  return <Board frame={opening} dim overlay={<div className="board-toast action loader-toast"><Progress load={load} /></div>} />;
}

/** One line on the home page: progress while loading, then where the engine runs. */
export function EngineLine({ load, game }: { load: EngineLoadView; game?: Game }) {
  if (load.state.phase !== 'ready') return <Progress load={load} game={game} />;
  return <Ready engine={load.state.engine} />;
}

function Ready({ engine }: { engine: Parameters<typeof useBackendLabel>[0] }) {
  const { t } = useTranslation();
  const backend = useBackendLabel(engine);
  return <p className="engine-ready" role="status"><i className="disc white" aria-hidden="true" />{t('loader.readyOn', { backend })}</p>;
}
