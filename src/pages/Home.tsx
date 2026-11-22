import { BookOpen, Bot, ChartNoAxesCombined, Users } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { EngineLoader } from '../components/EngineLoader';
import { useEngine } from '../engine/loader';
import logo from '../assets/logo.svg';

const modes = [
  { path: 'ai', icon: Bot },
  { path: 'analysis', icon: ChartNoAxesCombined },
  { path: 'pvp', icon: Users },
  { path: 'learn', icon: BookOpen },
] as const;

export default function Home() {
  const { t } = useTranslation();
  const load = useEngine();
  return (
    <div className="home">
      <div className="home-intro">
        <img src={logo} width="64" height="64" alt="" />
        <h1>{t('site.name')}</h1>
        <p>{t('site.tagline')}</p>
      </div>
      <nav className="mode-grid" aria-label={t('site.name')}>
        {modes.map(({ path, icon: Icon }) => (
          <Link key={path} to={'/' + path} className="mode-card">
            <span className="mode-icon"><Icon size={22} aria-hidden="true" /></span>
            <span><strong>{t('home.' + path)}</strong><span className="mode-description">{t('home.' + path + 'Desc')}</span></span>
          </Link>
        ))}
      </nav>
      <EngineLoader compact load={load} />
    </div>
  );
}
