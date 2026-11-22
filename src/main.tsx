import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createHashRouter, Navigate, RouterProvider } from 'react-router';
import { useTranslation } from 'react-i18next';
import './styles/globals.css';
import './styles/game.css';
import './styles/loader.css';
import './styles/settings.css';
import { ensureServiceWorker } from './engine/serviceWorker';
import { unlockAudio } from './audio/sound';
import './i18n';
import { AppShell, PageHeader } from './components/layout/AppShell';
import Home from './pages/Home';
import PvP from './pages/PvP';
import PlayAI from './pages/PlayAI';
import Analysis from './pages/Analysis';

function ModePage({ mode }: { mode: string }) {
  const { t } = useTranslation();
  return <div className="page"><PageHeader>{t('home.' + mode)}</PageHeader></div>;
}

const router = createHashRouter([{
  element: <AppShell />,
  children: [
    { index: true, element: <Home /> },
    { path: 'pvp', element: <PvP /> },
    { path: 'ai', element: <PlayAI /> },
    { path: 'analysis', element: <Analysis /> },
    { path: 'learn', element: <ModePage mode="learn" /> },
    { path: '*', element: <Navigate to="/" replace /> },
  ],
}]);

void ensureServiceWorker();
window.addEventListener('pointerdown', unlockAudio, { capture: true });
window.addEventListener('keydown', unlockAudio, { capture: true });

createRoot(document.getElementById('root')!).render(
  <StrictMode><RouterProvider router={router} /></StrictMode>,
);
