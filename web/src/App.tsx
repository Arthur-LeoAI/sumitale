import { createBrowserRouter, RouterProvider } from "react-router-dom";
import Home from "./pages/Home";
import Settings from "./pages/Settings";
import WorkFrame, { NotFound } from "./pages/WorkFrame";
import { PreferencesProvider } from "./preferences";
import type { Theme } from "./theme";

// The app is served under /app/ (see web/vite.config.ts and server.js).
const BASENAME = import.meta.env.BASE_URL.replace(/\/$/, "");

const router = createBrowserRouter([
  { path: "/", element: <Home /> },
  { path: "/settings", element: <Settings /> },
  { path: "/works/:workId/:section", element: <WorkFrame /> },
  { path: "*", element: <NotFound /> }
], { basename: BASENAME });

export default function App({ initialTheme }: { initialTheme: Theme }) {
  return (
    <PreferencesProvider initialTheme={initialTheme}>
      <RouterProvider router={router} />
    </PreferencesProvider>
  );
}
