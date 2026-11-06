# AGENTS.md — Project Crescent

Read this before touching code. It exists so a session never has to cold-explore the
codebase: it names the real files, the rules that are not negotiable, and the traps
that have already bitten previous sessions. If something here disagrees with the
code, the code wins — then fix this file.

## What this is

Self-hosted AI-agent mission control. Seven surfaces, one app:
**Cockpit** (dashboard) · **Mission Control** (board + table) · **Chronology**
(calendar + reminders) · **Workstation** (documents) · **Vault** (credential
metadata) · **Agents** (API/MCP) · **System Control** (settings).

## Stack and how to run it

- `server/` — Hono + Node, started with `tsx watch` on **127.0.0.1:4300**.
  Postgres via drizzle on **127.0.0.1:5437**, database `crescent`
  (`DATABASE_URL` in `.env` — never print it).
- `web/` — Vite + React on **127.0.0.1:5180**, proxying `/api` to 4300.
- Public portal **https://crescent.sky-linking.com** is a cloudflared tunnel to
  127.0.0.1:4300 on *this* box, serving `web/dist`. A local build is live to the
  owner immediately — there is no separate deployment step.
- Schema lives in `server/src/db/schema.ts` (drizzle). `npx drizzle-kit push`
  applies it; builders emit DDL in their report and the orchestrator applies it.

## Build and git rules (non-negotiable)

- Builders verify **only** with `npx tsc --noEmit` in `server/` and `web/`.
  Exactly **one** `npm run build:web` per batch, run by the parent after all
  edits land. Never run it yourself.
- The tree is a **live multi-session workspace** with uncommitted work from
  parallel efforts. Never `git add -A`, never `git commit`, never stash, never
  revert, never `checkout -- .`. Touch only the files your brief names.
- Never leave test data behind: create throwaway rows/files, verify, delete
  them, and confirm the count is zero. Same for test pages, cards, boards,
  sessions, uploads.
- Never print secrets: tokens, cookies, passwords, connection strings. Mask as
  `***`.

## Auth model

- **Users**: `requireUserSession` — cookie `crescent_sid` backed by the
  `sessions` table. To get a QA session, insert a `sessions` row directly.
  **Never** `POST /api/user/login` — it wipes the owner's live sessions.
- **Agents**: `/api/agent/*` with a bearer token, guarded by
  `requireAgentScope(scope, access)` — scopes include `kanban`, `calendar`,
  `comms`, `vault`, `links`. `requireAgentScope` writes the activity row;
  handlers do not add their own `logActivity` call.
- File attachments accept **either** a user session **or** an agent bearer
  (agent-filed evidence must work).

## Directory map

### server/src/

| path | what lives there |
|---|---|
| `index.ts` | mounts every router under `/api` and `/api/agent` |
| `routes/kanban.ts` | boards, cards, fields, views, field values |
| `routes/cockpit.ts` | dashboard aggregates and widgets |
| `routes/events.ts` | Chronology: events, reminders, kind, `card_id` link, `remind_at` write-back |
| `routes/recurring.ts` | recurring task templates and sweep |
| `routes/pages.ts` | Workstation pages (JSON block content) |
| `routes/pageAttachments.ts` | `page_attachments` — upload/list/file(`?inline=1`)/delete; user session |
| `routes/agentPageAttachments.ts` | agent-bearer twin of the above (sessions upload page files) |
| `routes/cardAttachments.ts` | `card_attachments` — same discipline for cards; user session **and** agent bearer |
| `routes/card_extras.ts` | card links/relations + comments (auto-split) + agent comment routes |
| `routes/agent*.ts` | agent-facing APIs (kanban, events, pages, vault, links, comms) |
| `routes/vault.ts` | credential metadata (secrets are entered by the owner, never by agents) |
| `db/schema.ts` | every table; `db/index.ts` is the client |
| `db/migrations/` | SQL applied by hand — always additive |
| `lib/storage.ts` | `LocalDiskStore` blob store (swap for R2/S3 without touching routes) |
| `lib/activity.ts` | `logActivity` — every user mutation writes one row |
| `lib/attachments*` | shared attachment constants **if** a brief introduces them |
| `middleware/session.ts` | `requireUserSession` |
| `middleware/agent.ts` | `requireAgentScope`, `setAgentActivityDetail` |

### web/src/

| path | what lives there |
|---|---|
| `pages/Shell.tsx` + `shell.css` | nav chrome, sidebar, bottom nav, ⌘K palette |
| `pages/CockpitPage.tsx` | dashboard (~2,000 lines) |
| `pages/KanbanPage.tsx` | board **and** table view (~6,400 lines — grep before editing) |
| `pages/WorkspacePage.tsx` | documents: page tree, editor shell, attachment preview |
| `pages/workstation/tree.tsx` | page tree + editor orchestration |
| `pages/workstation/blocks.tsx` | block renderer — paragraph, heading, bullet, todo, table, database, shortcut, **attachment** |
| `pages/workstation/model.ts` | block model/types, id generation |
| `pages/VaultPage.tsx` | vault list + frosted detail pane |
| `pages/AgentsPage.tsx` | agent API/MCP management |
| `components/CardPeek.tsx` | card detail panel: fields, comments, links, **files** |
| `components/FieldManager.tsx` | field/column definitions |
| `components/RuleSheets.tsx` | filter/sort rule sheets |
| `i18n/index.tsx` | every UI string (15 locales — add keys to all) |
| `index.css` | design tokens + component CSS (see below) |
| `api/client.ts` | fetch wrapper, error normalisation |

### Data on disk

- `server/data/uploads/page-attachments/` and `server/data/uploads/card-attachments/`
  — bytes named `<uuid>.<ext>`. The client filename is display-only and never a path.
- 25 MB per file. Extension allowlist: `pdf png jpg jpeg gif webp txt csv md json
  zip doc docx xls xlsx ppt pptx`. Nothing else (no svg/html/js).
- Deletes: FKs cascade the rows; **code unlinks the bytes** (`removeAttachmentsForCard` / `removeAttachmentsForPageTree`). A raw SQL delete leaves orphan files — never do one.
- Agents file attachments with `crescent_sync.py attach --card "<ref>" --file x.png` (or `--page "<ref>" [--block <uuid>]`); `--list` shows what is attached.
- In the UI, image MIME renders as a thumbnail (`?inline=1`) in both the card Files panel and the page attachment block; everything else is a file row.

## Design system — align, never invent

- Light "frosted pane" theme with a technical/space feel. Tokens in `web/src/index.css`:
  body `#FBFBFA` · borders `#E9E8E4` / `#C4C2BC` · accent `#D98B33` + grey `#8A8880`
  · panel `#E6EDF6` · link `#0369A1`.
- Type: Segoe UI 13px/500; labels 9–10px uppercase, letterspacing ~0.08em; mono 8px
  for IDs.
- Radii: card 8 · panel 6 · button 4 · input 4. **No shadows.** No new colours.
- Icon-only toolbar buttons: 30×30, `title` tooltip. Icons: 24×24 viewBox,
  `fill="none"`, `stroke="currentColor"`, `strokeWidth="2"`, round caps and joins.
- Do not change anything that was not asked for. Visual changes go through a design
  screenshot first — the owner approves pixels, not prose.

## Working method

- Work from a **brief that names exact files**. Read only those files plus what
  they import. Do not survey the whole repo.
- Verify with `npx tsc --noEmit` in both packages and report exact exit codes.
- UI evidence = a real screenshot via
  `/home/agent/qa-reports/design/harness/shot.sh <route> <patch.js> <out.png> [w] [h]`
  against the live dev app, never a mock.
- Report what you verified and what you did **not** — "UNVERIFIED" beats a guess.

## Pitfalls that have already happened

- **JSX splices**: never hand-count `</div>`s after a regex edit. A stray tag at
  `KanbanPage.tsx:5648` cost hours. Validate with a parser before saving.
- **Never bisect tsc errors by deleting code blindly** — read the first error only.
- `tsx watch` restarts on save; a test running during a save can hit a restarting
  server. Settle first.
- `pkill -f <pattern>` matches its own shell — use a `/proc` scan instead.
- Postgres: `length()` counts characters; `chr(0)` is illegal in `text` and will
  abort a transaction.
- Comment bodies over 4,000 characters are **auto-split** server-side into
  consecutive parts — clients must send the full body and never pre-slice.
- The relay hides provider errors on stdout: key fallbacks on exit codes.

## Things that do NOT exist (do not re-add)

- `/friends` — archived by the owner. No UI, no API.
- A done-state metric or `completed_at` — removed on purpose; all states are equal.
- A WYSIWYG editor — blocks are typed JSON, nothing else.
- Client-side comment truncation — the server owns that now.
- Cards' attachments are files; their links are URL/entity pills. Two systems, do
  not merge them.
