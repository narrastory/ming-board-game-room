import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Engine } from '../engine/client';
import { useEngine } from '../engine/loader';

export function useBackendLabel(engine: Engine) {
  const { t } = useTranslation();
  return t(engine.gpu ? 'backend.gpu' : engine.threads === 1 ? 'backend.single' : 'backend.cpu', { n: engine.threads });
}

function Ready({ engine }: { engine: Engine }) {
  const { t } = useTranslation();
  const backend = useBackendLabel(engine);
  const [quiet, setQuiet] = useState(false);
  useEffect(() => {
    const timeout = window.setTimeout(() => setQuiet(true), 2000);
    return () => window.clearTimeout(timeout);
  }, []);
  return <div className={'engine-ready' + (quiet ? ' quiet' : '')} role="status">
    <span className="ready-dot" aria-hidden="true" /><span>{t('loader.ready')}</span><span aria-hidden="true">·</span><span>{backend}</span>
  </div>;
}

export function EngineLoader({ compact = false, load }: {
  compact?: boolean; load: ReturnType<typeof useEngine>;
}) {
  const { t, i18n } = useTranslation();
  const { state, retry } = load;
  if (state.phase === 'ready') return compact ? <Ready engine={state.engine} /> : null;
  const downloading = state.phase === 'downloading';
  const format = new Intl.NumberFormat(i18n.resolvedLanguage, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const label = state.phase === 'failed' ? 'failed' : state.phase === 'starting' ? 'starting' : 'title';
  return (
    <div className={'panel loader-card' + (compact ? ' compact-loader' : '')} aria-busy={state.phase !== 'failed'}>
      <div className="loader-heading">
        <h2>{t('loader.' + label)}</h2>
        {downloading && compact && <strong>{Math.round(100 * state.loaded / state.total)}%</strong>}
      </div>
      {state.phase === 'failed' ? (
        <>
          <p className="loader-error" role="alert">{t(state.error, { file: state.file })}</p>
          <button type="button" className="button" onClick={() => void retry()}>{t('loader.retry')}</button>
        </>
      ) : (
        <>
          <div className="loader-progress">
            <progress value={downloading ? state.loaded : undefined} max={downloading ? state.total : undefined} aria-label={t('loader.title')} />
            {downloading && <span>{t('loader.download', { loaded: format.format(state.loaded / 1e6), total: format.format(state.total / 1e6) })}</span>}
          </div>
          <p className="muted">{t('loader.note')}</p>
        </>
      )}
    </div>
  );
}
