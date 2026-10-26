import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider, useAuth } from "./hooks/useAuth";
import { I18nProvider } from "./i18n";
import { Shell } from "./pages/Shell";
import { LoginPage } from "./pages/LoginPage";
import { CockpitPage } from "./pages/CockpitPage";
import { KanbanPage } from "./pages/KanbanPage";
import { AgentsPage } from "./pages/AgentsPage";
import { FriendsPage } from "./pages/FriendsPage";
import { CalendarPage } from "./pages/CalendarPage";
import { WorkspacePage } from "./pages/WorkspacePage";
import { SettingsPage } from "./pages/SettingsPage";
import { VaultPage } from "./pages/VaultPage";
import type { User } from "./types";

/**
 * users.locale is the account-level language preference. It is added to the
 * /me payload server-side; read it structurally so this file does not depend
 * on the exact shape of `User` (and keeps compiling while the two land).
 */
function localeOf(user: User | null): string | null {
  const value = (user as (User & { locale?: string | null }) | null)?.locale;
  return typeof value === "string" ? value : null;
}

/* Inside AuthProvider so the i18n layer can adopt the server preference the
   moment /me resolves; above the router so every route (login included) is
   translated from its first render. */
function AppRoutes() {
  const { user } = useAuth();
  return (
    <I18nProvider serverLocale={localeOf(user)}>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/" element={<Shell />}>
            <Route index element={<Navigate to="/cockpit" replace />} />
            <Route path="cockpit" element={<CockpitPage />} />
            <Route path="kanban" element={<KanbanPage />} />
            {/* Chronology is the CalendarPage (month / week / list views).
                /calendar stays registered as an alias of the same element so
                existing links and bookmarks keep resolving. */}
            <Route path="chronology" element={<CalendarPage />} />
            <Route path="calendar" element={<CalendarPage />} />
            <Route path="vault" element={<VaultPage />} />
            <Route path="docs" element={<WorkspacePage />} />
            <Route path="agents" element={<AgentsPage />} />
            <Route path="friends" element={<FriendsPage />} />
            <Route path="settings" element={<SettingsPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </I18nProvider>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AppRoutes />
    </AuthProvider>
  );
}
