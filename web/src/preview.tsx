/* Temporary screenshot harness — mocked API, real components. Deleted after QA. */
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { AuthProvider } from "./hooks/useAuth";
import { Shell } from "./pages/Shell";
import { CockpitPage } from "./pages/CockpitPage";
import { AgentsPage } from "./pages/AgentsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { PlaceholderPage } from "./pages/PlaceholderPage";
import "./index.css";

const DAY = 86_400_000;
const days = 30;
const since = new Date(Date.now() - (days - 1) * DAY).toISOString();

function dayKey(offset: number): string {
  return new Date(Date.now() - offset * DAY).toISOString().slice(0, 10);
}

function perDay(pattern: Record<number, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (let i = 0; i < days; i += 1) out[dayKey(days - 1 - i)] = pattern[i] ?? 0;
  return out;
}

const userActor = {
  type: "user" as const,
  id: "usr_1",
  label: "you@crescent.local",
  total: 74,
  per_day: perDay({ 1: 2, 2: 5, 4: 3, 7: 6, 8: 4, 9: 9, 12: 3, 15: 7, 16: 2, 19: 5, 22: 1, 25: 8, 26: 4, 28: 3, 29: 12 }),
};

const forgeActor = {
  type: "agent" as const,
  id: "agt_7f3c9a21",
  label: "forge",
  total: 58,
  per_day: perDay({ 0: 3, 3: 4, 5: 6, 6: 2, 10: 5, 11: 3, 13: 8, 17: 4, 18: 6, 20: 2, 23: 5, 27: 7, 29: 3 }),
};

const scoutActor = {
  type: "agent" as const,
  id: "agt_2b8e14d0",
  label: "scout",
  total: 21,
  per_day: perDay({ 2: 1, 6: 2, 9: 3, 14: 1, 21: 4, 24: 2, 28: 5, 29: 3 }),
};

const agents = [
  {
    id: "agt_7f3c9a21",
    name: "forge",
    active: true,
    createdAt: "2026-08-14T10:12:00.000Z",
    lastSeenAt: new Date(Date.now() - 4 * 60_000).toISOString(),
    scopes: [
      { section: "kanban", canRead: true, canWrite: true },
      { section: "calendar", canRead: true, canWrite: false },
      { section: "vault", canRead: false, canWrite: false },
      { section: "docs", canRead: true, canWrite: true },
      { section: "admin", canRead: false, canWrite: false },
    ],
  },
  {
    id: "agt_2b8e14d0",
    name: "scout",
    active: true,
    createdAt: "2026-09-02T16:40:00.000Z",
    lastSeenAt: new Date(Date.now() - 3 * 60 * 60_000).toISOString(),
    scopes: [
      { section: "kanban", canRead: true, canWrite: false },
      { section: "calendar", canRead: true, canWrite: true },
      { section: "vault", canRead: true, canWrite: false },
      { section: "docs", canRead: false, canWrite: false },
      { section: "admin", canRead: false, canWrite: false },
    ],
  },
  {
    id: "agt_5c01aa93",
    name: "relay",
    active: false,
    createdAt: "2026-07-21T08:05:00.000Z",
    lastSeenAt: "2026-09-18T11:22:00.000Z",
    scopes: [
      { section: "kanban", canRead: false, canWrite: false },
      { section: "calendar", canRead: false, canWrite: false },
      { section: "vault", canRead: false, canWrite: false },
      { section: "docs", canRead: false, canWrite: false },
      { section: "admin", canRead: false, canWrite: false },
    ],
  },
];

function at(hour: number, minute: number, dayOffset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + dayOffset);
  d.setHours(hour, minute, 0, 0);
  return d.toISOString();
}

const cockpit = {
  now: new Date().toISOString(),
  pending_tasks: 7,
  background_image: null,
  kanban_items: [
    { id: "c1", title: "Ship the frost shell to staging", column: "doing", priority: 3, due_date: at(18, 0, 0), assignee_agent_id: "agt_7f3c9a21" },
    { id: "c2", title: "Audit agent token rotation", column: "review", priority: 3, due_date: at(12, 0, 1), assignee_agent_id: "agt_2b8e14d0" },
    { id: "c3", title: "Draft vault sync spec", column: "backlog", priority: 2, due_date: null, assignee_agent_id: null },
    { id: "c4", title: "Refactor cockpit loaders", column: "doing", priority: 2, due_date: at(9, 30, 2), assignee_agent_id: "agt_7f3c9a21" },
    { id: "c5", title: "Archive Q2 agent traces", column: "inbox", priority: 1, due_date: null, assignee_agent_id: null },
  ],
  upcoming_events: [
    { id: "e1", title: "Standup with the forge crew", starts_at: at(9, 30, 0), kind: "event" },
    { id: "e2", title: "Scope review — vault grants", starts_at: at(14, 0, 0), kind: "event" },
    { id: "e3", title: "Operator sync", starts_at: at(10, 0, 1), kind: "event" },
    { id: "r1", title: "Rotate scout token", starts_at: at(18, 0, 0), kind: "reminder" },
    { id: "r2", title: "Check overnight activity feed", starts_at: at(8, 0, 1), kind: "reminder" },
  ],
};

const activity = { days, since, actors: [userActor, forgeActor, scoutActor] };

const realFetch = window.fetch.bind(window);

window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const path = raw.replace(/^https?:\/\/[^/]+/, "");
  const method = (init?.method ?? "GET").toUpperCase();

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

  if (path === "/api/user/background-image") {
    if (method === "HEAD" || method === "GET") return new Response(null, { status: 404 });
  }
  if (path === "/api/user/me") {
    return json({ user: { id: "usr_1", email: "operator@crescent.local", createdAt: "2026-06-01T00:00:00.000Z" } });
  }
  if (path === "/api/user/login") {
    return json({ user: { id: "usr_1", email: "operator@crescent.local", createdAt: "2026-06-01T00:00:00.000Z" } });
  }
  if (path === "/api/user/logout") return json({ ok: true });
  if (path === "/api/user/agents") return json({ agents });
  if (path === "/api/user/cockpit") return json(cockpit);
  if (path === "/api/user/activity") return json(activity);
  return realFetch(input as RequestInfo, init);
};

const page = new URLSearchParams(window.location.search).get("page") ?? "cockpit";

const route =
  page === "agents"
    ? <AgentsPage />
    : page === "settings"
      ? <SettingsPage />
      : page === "vault"
        ? <PlaceholderPage section="Vault" />
        : <CockpitPage />;

createRoot(document.getElementById("root")!).render(
  <AuthProvider>
    <MemoryRouter initialEntries={[`/${page}`]}>
      <Routes>
        <Route element={<Shell />} path="/">
          <Route element={route} path="cockpit" />
          <Route element={route} path="agents" />
          <Route element={route} path="settings" />
          <Route element={route} path="vault" />
        </Route>
      </Routes>
    </MemoryRouter>
  </AuthProvider>
);
