import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { createBrowserRouter, RouterProvider } from "react-router-dom";
import Home from "./pages/Home";
import { PreferencesProvider } from "./preferences";
import type { Theme } from "./theme";

const Settings = lazy(() => import("./pages/Settings"));
const WorkFrame = lazy(() => import("./pages/WorkFrame"));
const NotFound = lazy(async () => ({ default: (await import("./pages/WorkFrame")).NotFound }));

// The app is served under /app/ (see web/vite.config.ts and server.js).
const BASENAME = import.meta.env.BASE_URL.replace(/\/$/, "");

const router = createBrowserRouter([
  { path: "/", element: <Home /> },
  { path: "/settings", element: <Settings />, errorElement: <RouteLoadError /> },
  { path: "/works/:workId/:section", element: <WorkFrame />, errorElement: <RouteLoadError /> },
  { path: "*", element: <NotFound />, errorElement: <RouteLoadError /> }
], { basename: BASENAME });

function RouteLoading() {
  const { t } = useTranslation();
  return <p className="muted frame-loading" role="status">{t("app.loading")}</p>;
}

function RouteLoadError() {
  const { t } = useTranslation();
  return (
    <main id="main" className="shell-main">
      <p className="notice" role="alert">{t("errors.INTERNAL_ERROR")}</p>
      <button type="button" className="btn" onClick={() => window.location.reload()} data-testid="route-retry">{t("ideate.retry")}</button>
    </main>
  );
}

export default function App({ initialTheme }: { initialTheme: Theme }) {
  return (
    <PreferencesProvider initialTheme={initialTheme}>
      <Suspense fallback={<RouteLoading />}>
        <RouterProvider router={router} />
      </Suspense>
    </PreferencesProvider>
  );
}
