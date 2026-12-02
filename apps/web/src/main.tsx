import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { lazy, Suspense } from 'react';
import { ApiProvider } from './api/context';
import { PlatformProvider, usePlatform } from './platform/context';
import { registerAppShell } from './platform/pwa';
import { installStudioTooltips } from './platform/tooltips';
import { AppShell } from './components/app-shell';
import { LanguageProvider, useCopy } from './i18n/context';
import { prepareTheme, ThemeProvider } from './theme/context';
import { installStudioContextMenu } from '../../desktop/bootstrap/studio-context-menu.mjs';
import './styles.css';
import '../../desktop/bootstrap/studio-context-menu.css';

const DashboardPage = lazy(() =>
  import('./pages/dashboard').then((module) => ({ default: module.DashboardPage })),
);
const BookshelfPage = lazy(() =>
  import('./pages/bookshelf').then((module) => ({ default: module.BookshelfPage })),
);
const BookDetailPage = lazy(() =>
  import('./pages/bookshelf').then((module) => ({ default: module.BookDetailPage })),
);
const DailyPlanPage = lazy(() =>
  import('./pages/daily-plan').then((module) => ({ default: module.DailyPlanPage })),
);
const MaterialsPage = lazy(() =>
  import('./pages/materials-list-page').then((module) => ({ default: module.MaterialsPage })),
);
const ImportPage = lazy(() =>
  import('./pages/import').then((module) => ({ default: module.ImportPage })),
);
const MaterialPage = lazy(() =>
  import('./pages/material-overview-page').then((module) => ({ default: module.MaterialPage })),
);
const MaterialEditorPage = lazy(() =>
  import('./pages/materials').then((module) => ({ default: module.MaterialEditorPage })),
);
const DiscoverPage = lazy(() =>
  import('./pages/discover').then((module) => ({ default: module.DiscoverPage })),
);
const ImportRuleLibrary = lazy(() =>
  import('./features/import-rules').then((module) => ({ default: module.ImportRuleLibrary })),
);
const ErrorsPage = lazy(() =>
  import('./pages/errors').then((module) => ({ default: module.ErrorsPage })),
);
const ReviewsPage = lazy(() =>
  import('./pages/reviews').then((module) => ({ default: module.ReviewsPage })),
);
const JobsPage = lazy(() =>
  import('./pages/jobs').then((module) => ({ default: module.JobsPage })),
);
const SettingsPage = lazy(() =>
  import('./pages/settings').then((module) => ({ default: module.SettingsPage })),
);
const DictationPage = lazy(() =>
  import('./pages/practice').then((module) => ({ default: module.DictationPage })),
);

function LazyPage({ children }: { children: React.ReactNode }) {
  const t = useCopy();
  return (
    <Suspense
      fallback={
        <div className="page-loading" role="status">
          {t('正在载入页面…')}
        </div>
      }
    >
      {children}
    </Suspense>
  );
}

function StartPage() {
  const platform = usePlatform();
  if (platform.kind === 'android' && !platform.serverConnection.current)
    return <Navigate to="/settings#connection" replace />;
  return (
    <LazyPage>
      <DashboardPage />
    </LazyPage>
  );
}

function App() {
  return (
    <ApiProvider>
      <BrowserRouter>
        <PlatformProvider>
          <Routes>
            <Route element={<AppShell />}>
              <Route index element={<StartPage />} />
              <Route
                path="collections"
                element={
                  <LazyPage>
                    <BookshelfPage />
                  </LazyPage>
                }
              />
              <Route
                path="collections/:shelfId"
                element={
                  <LazyPage>
                    <BookDetailPage />
                  </LazyPage>
                }
              />
              <Route
                path="import-rules"
                element={
                  <LazyPage>
                    <ImportRuleLibrary />
                  </LazyPage>
                }
              />
              <Route
                path="bookshelf"
                element={
                  <LazyPage>
                    <BookshelfPage />
                  </LazyPage>
                }
              />
              <Route
                path="bookshelf/:shelfId"
                element={
                  <LazyPage>
                    <BookDetailPage />
                  </LazyPage>
                }
              />
              <Route
                path="plan"
                element={
                  <LazyPage>
                    <DailyPlanPage />
                  </LazyPage>
                }
              />
              <Route
                path="materials"
                element={
                  <LazyPage>
                    <MaterialsPage />
                  </LazyPage>
                }
              />
              <Route
                path="materials/import"
                element={
                  <LazyPage>
                    <ImportPage />
                  </LazyPage>
                }
              />
              <Route
                path="materials/:materialId"
                element={
                  <LazyPage>
                    <MaterialPage />
                  </LazyPage>
                }
              />
              <Route
                path="materials/:materialId/edit"
                element={
                  <LazyPage>
                    <MaterialEditorPage />
                  </LazyPage>
                }
              />
              <Route
                path="discover"
                element={
                  <LazyPage>
                    <DiscoverPage />
                  </LazyPage>
                }
              />
              <Route
                path="errors"
                element={
                  <LazyPage>
                    <ErrorsPage />
                  </LazyPage>
                }
              />
              <Route
                path="reviews"
                element={
                  <LazyPage>
                    <ReviewsPage />
                  </LazyPage>
                }
              />
              <Route
                path="jobs"
                element={
                  <LazyPage>
                    <JobsPage />
                  </LazyPage>
                }
              />
              <Route
                path="settings"
                element={
                  <LazyPage>
                    <SettingsPage />
                  </LazyPage>
                }
              />
              <Route
                path="sessions/:sessionId"
                element={
                  <LazyPage>
                    <DictationPage />
                  </LazyPage>
                }
              />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </PlatformProvider>
      </BrowserRouter>
    </ApiProvider>
  );
}

const initialTheme = prepareTheme();
installStudioContextMenu();
installStudioTooltips();
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <LanguageProvider>
      <ThemeProvider initialTheme={initialTheme}>
        <App />
      </ThemeProvider>
    </LanguageProvider>
  </React.StrictMode>,
);

if (import.meta.env.PROD) registerAppShell();
