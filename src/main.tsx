import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { createHashRouter, Navigate, RouterProvider } from 'react-router';
import '@fontsource-variable/source-serif-4';
import '@fontsource/noto-serif-sc/500.css';
import './styles/globals.css';
import './styles/play.css';
import { ensureServiceWorker } from './engine/serviceWorker';
import { unlockAudio } from './audio/sound';
import './i18n';
import { AppShell } from './components/layout/AppShell';
import Home from './pages/Home';
import PvP from './pages/PvP';
import PlayAI from './pages/PlayAI';
import Analysis from './pages/Analysis';

// oxlint-disable-next-line react/only-export-components -- The router owns this lazy page.
const Learn = lazy(() => import('./pages/Learn'));

const router = createHashRouter([{
  element: <AppShell />,
  children: [
    { index: true, element: <Home /> },
    { path: 'pvp', element: <PvP /> },
    { path: 'ai', element: <PlayAI /> },
    { path: 'analysis', element: <Analysis /> },
    { path: 'learn', element: <Suspense fallback={null}><Learn /></Suspense> },
    { path: '*', element: <Navigate to="/" replace /> },
  ],
}]);

void ensureServiceWorker();
window.addEventListener('pointerdown', unlockAudio, { capture: true });
window.addEventListener('click', unlockAudio, { capture: true });
window.addEventListener('keydown', unlockAudio, { capture: true });

createRoot(document.getElementById('root')!).render(
  <StrictMode><RouterProvider router={router} /></StrictMode>,
);
