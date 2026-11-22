import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createHashRouter, Navigate, RouterProvider } from 'react-router';
import { useTranslation } from 'react-i18next';
import '@fontsource-variable/inter';
import './styles/globals.css';
import './i18n';
import { AppShell, PageHeader } from './components/layout/AppShell';
import Home from './pages/Home';

function ModePage({ mode }: { mode: string }) {
  const { t } = useTranslation();
  return <div className="page"><PageHeader>{t('home.' + mode)}</PageHeader></div>;
}

const router = createHashRouter([{
  element: <AppShell />,
  children: [
    { index: true, element: <Home /> },
    ...['ai', 'analysis', 'pvp', 'learn'].map(mode => ({ path: mode, element: <ModePage mode={mode} /> })),
    { path: '*', element: <Navigate to="/" replace /> },
  ],
}]);

createRoot(document.getElementById('root')!).render(
  <StrictMode><RouterProvider router={router} /></StrictMode>,
);
