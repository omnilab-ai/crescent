import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider } from "./hooks/useAuth";
import { Shell } from "./pages/Shell";
import { LoginPage } from "./pages/LoginPage";
import { CockpitPage } from "./pages/CockpitPage";
import { KanbanPage } from "./pages/KanbanPage";
 import { AgentsPage } from "./pages/AgentsPage";
import { CalendarPage } from "./pages/CalendarPage";
import { WorkspacePage } from "./pages/WorkspacePage";
import { SettingsPage } from "./pages/SettingsPage";
import { VaultPage } from "./pages/VaultPage";

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/" element={<Shell />}>
            <Route index element={<Navigate to="/cockpit" replace />} />
            <Route path="cockpit" element={<CockpitPage />} />
            <Route path="kanban" element={<KanbanPage />} />
            <Route path="calendar" element={<CalendarPage />} />
            <Route path="vault" element={<VaultPage />} />
            <Route path="docs" element={<WorkspacePage />} />
            <Route path="agents" element={<AgentsPage />} />
            <Route path="settings" element={<SettingsPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
