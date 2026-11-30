import { ArrowLeft, Volume2, VolumeX } from 'lucide-react';
import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Outlet, useLocation } from 'react-router';
import logo from '../../assets/logo.svg';
import { isSoundOn, setSoundOn, subscribeSound } from '../../audio/sound';
import { GAME_ENGINES, GITHUB_URL } from '../../config';

function isGame(game: string): game is keyof typeof GAME_ENGINES {
  return Object.hasOwn(GAME_ENGINES, game);
}

export function AppShell() {
  const { t, i18n } = useTranslation();
  const { pathname } = useLocation();
  const nextLanguage = i18n.resolvedLanguage === 'zh' ? 'en' : 'zh';
  const game = pathname.split('/')[1];
  const engine = isGame(game) ? GAME_ENGINES[game] : undefined;
  const soundOn = useSyncExternalStore(subscribeSound, isSoundOn);
  const soundLabel = t(soundOn ? 'sound.mute' : 'sound.unmute');

  useEffect(() => { window.scrollTo(0, 0); }, [pathname]);
  useEffect(() => {
    document.documentElement.lang = i18n.resolvedLanguage === 'zh' ? 'zh-CN' : 'en';
    document.title = engine ? t('hub.' + game) + ' · ' + t('hub.name') : t('hub.name');
  }, [engine, game, i18n.resolvedLanguage, t]);

  return (
    <div className="shell">
      <header className="topbar">
        <nav className="top-nav" aria-label={t('hub.name')}>
          <Link to="/" className="brand" aria-label={t('hub.name')}>
            <img src={logo} alt="" width="30" height="30" />
            <span className="full">{t('hub.name')}</span>
          </Link>
          {engine && <BackLink />}
        </nav>
        <div className="top-actions">
          <button className="btn icon quiet" type="button" aria-label={soundLabel} title={soundLabel}
            aria-pressed={soundOn} onClick={() => setSoundOn(!soundOn)}>
            {soundOn ? <Volume2 size={18} aria-hidden="true" /> : <VolumeX size={18} aria-hidden="true" />}
          </button>
          <button className="btn lang-switch" type="button" lang={nextLanguage} onClick={() => void i18n.changeLanguage(nextLanguage)}>
            {t('site.language')}
          </button>
          <SourceLink icon />
        </div>
      </header>
      <main className="main"><Outlet /></main>
      <footer className="footer">
        <p><span>{t('footer')}</span><span>{t('footerNote.license')}</span></p>
        {engine ? <p>
          <span>{t('footerNote.engine', { name: engine.name })}</span>
          <span className="num">{t('footerNote.params', { params: engine.parameters.toLocaleString(i18n.resolvedLanguage) })}</span>
          <SourceLink />
        </p> : <p>
          <span>{t('hub.openSource')}</span>
          <span aria-hidden="true">·</span>
          <SourceLink />
        </p>}
      </footer>
    </div>
  );
}

const githubMark = (
  <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
    <path d="M12 .5a12 12 0 0 0-3.79 23.39c.6.11.82-.26.82-.58v-2.23c-3.34.73-4.04-1.42-4.04-1.42-.55-1.39-1.34-1.76-1.34-1.76-1.09-.74.08-.73.08-.73 1.2.09 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.49.99.11-.78.42-1.3.76-1.6-2.67-.31-5.47-1.34-5.47-5.94 0-1.31.47-2.39 1.24-3.23-.12-.3-.54-1.53.12-3.19 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6.01 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.24 2.89.12 3.19.77.84 1.24 1.92 1.24 3.23 0 4.61-2.81 5.63-5.49 5.93.43.37.82 1.1.82 2.22v3.3c0 .32.22.69.83.57A12 12 0 0 0 12 .5Z" />
  </svg>
);

export function SourceLink({ icon = false }: { icon?: boolean }) {
  const { t } = useTranslation();
  if (!GITHUB_URL) {
    return icon
      ? <button className="btn icon quiet" type="button" aria-disabled="true" aria-label={t('github.label') + ' — ' + t('github.soon')} title={t('github.soon')}>{githubMark}</button>
      : <span className="muted">{t('github.soon')}</span>;
  }
  return icon
    ? <a className="btn icon quiet" href={GITHUB_URL} target="_blank" rel="noopener" aria-label={t('github.label')}>{githubMark}</a>
    : <a className="link" href={GITHUB_URL} target="_blank" rel="noopener">{GITHUB_URL.replace(/^https?:\/\//, '')}</a>;
}

function BackLink({ game }: { game?: string }) {
  const { t } = useTranslation();
  const destination = game && isGame(game) ? game : undefined;
  return <Link to={destination ? '/' + destination : '/'} className="back">
    <ArrowLeft size={15} aria-hidden="true" />{t(destination ? 'hub.' + destination : 'hub.back')}
  </Link>;
}

export function PageHeader({ children }: { children: ReactNode }) {
  const game = useLocation().pathname.split('/')[1];
  return (
    <div className="page-head">
      <BackLink game={game} />
      <h1>{children}</h1>
    </div>
  );
}
