import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { createHashRouter, Navigate, RouterProvider } from 'react-router';
import i18next from 'i18next';
import '@fontsource-variable/source-serif-4';
import '@fontsource/noto-serif-sc/500.css';
import './styles/globals.css';
import './styles/play.css';
import { prepareAppStartup } from './engine/serviceWorker';
import { unlockAudio } from './audio/sound';
import './i18n';
import { AppShell } from './components/layout/AppShell';
import Home from './pages/Home';
import GameHub from './pages/GameHub';
import PvP from './pages/PvP';
import PlayAI from './pages/PlayAI';
import Analysis from './pages/Analysis';

// oxlint-disable-next-line react/only-export-components -- The router owns this lazy page.
const Learn = lazy(() => import('./pages/Learn'));
// oxlint-disable-next-line react/only-export-components -- The router owns this lazy page.
const GomokuHome = lazy(() => import('./gomoku/Pages').then(module => ({ default: module.GomokuHome })));
// oxlint-disable-next-line react/only-export-components -- The router owns this lazy page.
const GomokuLearn = lazy(() => import('./gomoku/Learn'));
// oxlint-disable-next-line react/only-export-components -- The router owns this lazy page.
const GomokuPlay = lazy(() => import('./gomoku/Pages').then(module => ({ default: module.GomokuPlay })));
// oxlint-disable-next-line react/only-export-components -- The router owns this lazy page.
const XiangqiHome = lazy(() => import('./xiangqi/Pages').then(module => ({ default: module.XiangqiHome })));
// oxlint-disable-next-line react/only-export-components -- The router owns this lazy page.
const XiangqiPlay = lazy(() => import('./xiangqi/Pages').then(module => ({ default: module.XiangqiPlay })));
// oxlint-disable-next-line react/only-export-components -- The router owns this lazy page.
const XiangqiLearn = lazy(() => import('./xiangqi/Learn'));
// oxlint-disable-next-line react/only-export-components -- The router owns this lazy page.
const QuoridorHome = lazy(() => import('./quoridor/Pages').then(module => ({ default: module.QuoridorHome })));
// oxlint-disable-next-line react/only-export-components -- The router owns this lazy page.
const QuoridorPlay = lazy(() => import('./quoridor/Pages').then(module => ({ default: module.QuoridorPlay })));
// oxlint-disable-next-line react/only-export-components -- The router owns this lazy page.
const QuoridorLearn = lazy(() => import('./quoridor/Learn'));

const router = createHashRouter([{
  element: <AppShell />,
  children: [
    { index: true, element: <GameHub /> },
    { path: 'reversi', element: <Home /> },
    { path: 'reversi/pvp', element: <PvP /> },
    { path: 'reversi/ai', element: <PlayAI /> },
    { path: 'reversi/analysis', element: <Analysis /> },
    { path: 'reversi/learn', element: <Suspense fallback={null}><Learn /></Suspense> },
    { path: 'gomoku', element: <Suspense fallback={null}><GomokuHome /></Suspense> },
    { path: 'gomoku/pvp', element: <Suspense fallback={null}><GomokuPlay key="pvp" mode="pvp" /></Suspense> },
    { path: 'gomoku/ai', element: <Suspense fallback={null}><GomokuPlay key="ai" mode="ai" /></Suspense> },
    { path: 'gomoku/analysis', element: <Suspense fallback={null}><GomokuPlay key="analysis" mode="analysis" /></Suspense> },
    { path: 'gomoku/learn', element: <Suspense fallback={null}><GomokuLearn /></Suspense> },
    { path: 'xiangqi', element: <Suspense fallback={null}><XiangqiHome /></Suspense> },
    { path: 'xiangqi/pvp', element: <Suspense fallback={null}><XiangqiPlay key="pvp" mode="pvp" /></Suspense> },
    { path: 'xiangqi/ai', element: <Suspense fallback={null}><XiangqiPlay key="ai" mode="ai" /></Suspense> },
    { path: 'xiangqi/analysis', element: <Suspense fallback={null}><XiangqiPlay key="analysis" mode="analysis" /></Suspense> },
    { path: 'xiangqi/learn', element: <Suspense fallback={null}><XiangqiLearn /></Suspense> },
    { path: 'quoridor', element: <Suspense fallback={null}><QuoridorHome /></Suspense> },
    { path: 'quoridor/pvp', element: <Suspense fallback={null}><QuoridorPlay key="pvp" mode="pvp" /></Suspense> },
    { path: 'quoridor/ai', element: <Suspense fallback={null}><QuoridorPlay key="ai" mode="ai" /></Suspense> },
    { path: 'quoridor/analysis', element: <Suspense fallback={null}><QuoridorPlay key="analysis" mode="analysis" /></Suspense> },
    { path: 'quoridor/learn', element: <Suspense fallback={null}><QuoridorLearn /></Suspense> },
    ...['pvp', 'ai', 'analysis', 'learn'].map(path => ({ path, element: <Navigate to={'/reversi/' + path} replace /> })),
    { path: '*', element: <Navigate to="/" replace /> },
  ],
}]);

window.addEventListener('pointerdown', unlockAudio, { capture: true });
window.addEventListener('click', unlockAudio, { capture: true });
window.addEventListener('keydown', unlockAudio, { capture: true });

const root = createRoot(document.getElementById('root')!);
const notice = window.setTimeout(() => {
  root.render(<p className="app-startup" role="status">{i18next.t('loader.preparingSite')}</p>);
}, 200);
void prepareAppStartup().then(action => {
  window.clearTimeout(notice);
  if (action === 'mount') root.render(<StrictMode><RouterProvider router={router} /></StrictMode>);
});
