# Crescent

Self-hosted, AI-agent-driven mission control. **Phase 1**: backend (auth + scoped agent
access + kanban + activity log) and the app shell (login, agents, kanban, cockpit, PWA).

## Stack

- `server/` — Hono + Drizzle ORM + PostgreSQL (node, TypeScript, tsx) on `127.0.0.1:4300`
- `web/` — React + Vite + TypeScript + vite-plugin-pwa on `127.0.0.1:5180`
- `docker-compose.yml` — postgres:16-alpine on `127.0.0.1:5437`

## Run it

```bash
# 0. configure (one-time)
cp .env.example .env   # then edit the values

# 1. database (reads POSTGRES_PASSWORD from .env)
npm run db:up

# 2. schema
npm run db:push
npm run db:sql      # additive SQL migrations (idempotent)

# 3. API + web (two shells)
npm run dev:server   # http://127.0.0.1:4300
npm run dev:web      # http://127.0.0.1:5180

# verify
npm run smoke        # end-to-end curl smoke test (31 assertions)
npm run build:web    # tsc --noEmit && vite build (PWA output in web/dist)
```

Open `http://127.0.0.1:5180` and create the single admin account (registration closes
after the first user).

## Core model: scoped agent access

- Agents authenticate with `Authorization: Bearer cr_...`. The server stores only a
  SHA-256 hash; the plaintext token is returned exactly once at creation.
- `requireAgentScope(section, read|write)` resolves: token → agent → active? → scope row
  for the section → allow or `403 missing_scope`. `canWrite` implies `canRead`.
- Every authenticated agent call touches `agents.last_seen_at`.
- Human routes live under `/api/user/*` (session cookie `crescent_sid`, httpOnly).
  Agent routes live under `/api/agent/*` and never return user records or token hashes.
- Sections: `kanban | calendar | vault | docs | admin` — Calendar/Vault/Docs UIs are
  phase-2 placeholders, but scopes for them already exist.

## Activity log + heatmap

`activity_log` (Drizzle, applied with `npm run db:push`) is an append-only audit trail
behind the Cockpit heatmap. Columns: `actor_type` (`user|agent`), nullable `user_id` /
`agent_id` FKs (`ON DELETE SET NULL`, so audit rows survive a hard delete), `section`
(`kanban|calendar|agents|vault|docs|admin|cockpit`), `action`
(`login|logout|create|update|move|delete|revoke|scope_change|api_call`), nullable
`detail`, `created_at` (indexed).

Writes are **fire-and-forget**: `logActivity()` never blocks the response and swallows
(writes to the server log) any failure.

Log points:

- user: `login`, `logout` (section `admin`), board create, card create/update/move/delete
  (`kanban`), event create/update/delete (`calendar`), agent create/revoke/scope_change
  (`agents`).
- agent: one `api_call` row per successful auth+scope pass in `requireAgentScope`,
  with `detail` = detected verb (method → read/create/update/move/delete) + method + path.
  Agent kanban writes are therefore counted once (the user-route logger is user-only).

`GET /api/user/activity?days=30` (session) returns
`{ days, since, actors: [{ type, id, label, total, per_day }] }`. Decisions:

- `days` defaults to 30 and is clamped to 1..90.
- Day buckets are **UTC calendar days**; `since` is the start of the oldest day and
  `per_day` is **zero-filled server-side**, so every actor always has exactly `days`
  keys and the client renders the grid without synthesizing dates.
- Only **active** agents are returned (a revoked agent's history is hidden). The current
  user is always returned as label `You`, even with zero actions.

The Cockpit renders `ActivityHeatmap` full-width below the two columns: one row per
actor, 30 cells, five accent-opacity intensity steps, tick labels every 5 days, a
`less ▢▢▢▢▢ more` legend, per-cell `title` tooltips, and horizontal scroll with sticky
actor labels on mobile. It has loading / empty (`No activity yet`) / error states.

## Smoke test

`scripts/smoke.sh` runs: register → login (cookie) → create agent (token once) →
create board → agent without scope gets `403 missing_scope` → grant scope → agent
creates card → agent moves card to `active` → revoke agent → agent gets `403
agent_revoked` → user creates a board/card/event → an active test agent makes a scoped
call → `GET /api/user/activity` is checked (window, user total, agent total, revoked
agent excluded, non-empty per-day bucket) → `GET /api/user/cockpit` still works. It is
non-destructive on rerun and passes twice in a row.

## Multi-tab behavior

The app must be correct with N tabs open at once. Audited behavior and decisions:

- **Session (`crescent_sid`)**: all tabs share one HttpOnly cookie. Boot is read-only:
  `AuthProvider` calls `GET /api/user/me`, which never sets, rotates or deletes the
  cookie, so opening N tabs cannot race a boot-time logout. `POST /api/user/login` is
  idempotent when the request already carries a live session for the same user: it
  returns the user and leaves the session/cookie untouched instead of deleting every
  session and re-issuing the token. A genuinely fresh login (no/expired cookie) still
  rotates to a single active session. `POST /api/user/logout` deletes only the presented
  token; since the cookie is shared, all tabs log out together (no half-logged-out tab).
- **Service worker updates**: `registerType: "prompt"` with `injectRegister: null`;
  `web/src/pwa.ts` owns registration. `autoUpdate` was rejected: vite-plugin-pwa then
  sets `skipWaiting` + `clientsClaim` and its register helper calls
  `window.location.reload()` on the `activated` event in *every* tab (verified in
  `vite-plugin-pwa/dist/client/build/register.js`). Here a new worker waits in
  `installed`; each tab shows a small "Update ready" badge, and Reload posts
  `SKIP_WAITING` and reloads **only the tab that clicked it**. Other tabs are never
  reloaded; they pick the new worker up on their next navigation. The generated
  `dist/sw.js` was checked: it calls `skipWaiting()` only from the `SKIP_WAITING`
  message handler and never calls `clientsClaim`.
- **Agent token-once modal**: `createdToken` is plain component state in `AgentsPage`
  (no storage, no singleton), so it is per-tab. A second tab can neither see nor dismiss
  it, and the server returns the token once regardless.
- **Cockpit polling**: the 30s interval plus focus/visibility refetch are per-tab. The
  effect removes its interval and both listeners on unmount, so HMR/unmount cannot leave
  duplicate handlers. An in-flight ref coalesces the `focus` + `visibilitychange` pair
  that can both fire when the browser window regains focus, so a refetch never fires
  twice. The heatmap uses the same guard.
- Other listeners audited: the cockpit clock interval (cleared on unmount) and the
  Modal Escape keydown handler (removed on unmount).

## Notes / known gaps (Phase 1)

- Single-user only; no password reset, no rate limiting.
- Session tokens are stored plaintext in `sessions`; agent tokens are hashed.
  tokens are hashed.
- Drag-and-drop moves a card to the end of the target column (no intra-column reorder).
- Revoke deactivates the agent (`active=false`) and keeps history; no un-revoke yet.
- `.env` holds all secrets and is gitignored. DATABASE_URL:
  `postgres://crescent@127.0.0.1:5437/crescent` (password in `.env`).


## License

Copyright (C) 2026 Sky Linking Limited.

Licensed under the GNU Affero General Public License, version 3 or any later
version (SPDX: `AGPL-3.0-or-later`) — see [`LICENSE`](LICENSE).

You are free to use, study, modify and self-host this software under those
terms. If you modify it and let other people interact with it remotely over
a network, you must offer them the corresponding source of your version
(AGPL v3 §13). Commercial licensing (freedom from copyleft) is available
from Sky Linking Limited.
