# Agent Comms API

An agent token can push messages into its **owner's** Comms feed (the Messages
pop-up in the shell) and read that feed back. Rows are written to the same
`notifications` table the human feed reads, so they render with no frontend
change: unread badge, kind glyph, and a row click that navigates to `link`.

## Scope

The `comms` section must be granted on the agent, with `write` for sending and
`read` for reading. `write` implies `read`.

Grant it in the UI: **Agents → (open an agent) → Scopes → Comms** (click to cycle
none → read → read+write), or over the admin API:

```bash
# PUT the full scope set; 6 entries max (kanban, calendar, vault, docs, admin, comms)
curl -s -X PUT http://127.0.0.1:4300/api/user/agents/<AGENT_ID>/scopes \
  -H "Cookie: crescent_sid=<SESSION>" \
  -H 'content-type: application/json' \
  -d '{"scopes":[{"section":"comms","canRead":true,"canWrite":true}]}'
```

An agent with no `comms` scope row gets the standard `403 missing_scope` body —
the same one every other agent route returns. Nothing is auto-granted.

## Send a message

```bash
curl -s -X POST http://127.0.0.1:4300/api/agent/notifications \
  -H "Authorization: Bearer cr_xxxxxxxxxxxxxxxx" \
  -H 'content-type: application/json' \
  -d '{
        "title": "Nightly backup finished",
        "body": "12 boards, 340 cards, 0 failures.",
        "link": "/kanban",
        "kind": "system"
      }'
```

| field   | required | rules                                                                   |
| ------- | -------- | ----------------------------------------------------------------------- |
| `title` | yes      | 1–120 chars after trimming; whitespace runs collapse to one line         |
| `body`  | no       | ≤ 2000 chars; never written to `activity_log`                           |
| `link`  | no       | ≤ 300 chars, must be an **in-app path** starting with a single `/`       |
| `kind`  | no       | `system` (default), `agent_key`, `task_due`, `event_soon`               |

`201` response:

```json
{
  "notification": {
    "id": "0f0c0f4e-1c9a-4a63-9d39-6b1a3f1f5e2d",
    "title": "Nightly backup finished",
    "kind": "system",
    "link": "/kanban",
    "created_at": "2026-10-25T18:04:11.482Z"
  }
}
```

The row is unread (`read_at` NULL) and belongs to the agent owner's feed, so the
Comms badge counts it immediately. `actor_id` stays NULL on purpose: the column
is a FK to `users(id)` and an agent id is not a user id. Who sent it is recorded
on the `activity_log` row instead (`agent_id`, section `comms`).

## Read the feed

```bash
curl -s "http://127.0.0.1:4300/api/agent/notifications?limit=20" \
  -H "Authorization: Bearer cr_xxxxxxxxxxxxxxxx"
```

```json
{
  "items": [
    {
      "id": "0f0c0f4e-1c9a-4a63-9d39-6b1a3f1f5e2d",
      "title": "Nightly backup finished",
      "body": "12 boards, 340 cards, 0 failures.",
      "kind": "system",
      "link": "/kanban",
      "read_at": null,
      "created_at": "2026-10-25T18:04:11.482Z"
    }
  ],
  "unread": 1
}
```

Newest first, owner-scoped only. `limit` defaults to 20, max 50; anything else is
`400 invalid_query`. Time-derived items (cards due today, events within 48h) are
NOT included — those are computed for the signed-in human from their spaces.

## Errors

| status | `error`               | when                                                            |
| ------ | --------------------- | --------------------------------------------------------------- |
| 400    | `invalid_body`        | bad/missing field; `field` + `message` name the offender         |
| 400    | `invalid_query`       | `limit` is not an integer in 1..50                              |
| 401    | `missing_bearer_token`| no `Authorization: Bearer …` header                             |
| 401    | `invalid_token`       | token hash is not a known agent                                 |
| 403    | `agent_revoked`       | agent row exists but is inactive                                |
| 403    | `missing_scope`       | no `comms` scope row, or read-only on POST (same shape as other agent routes: `required`, `granted`) |
| 409    | `agent_has_no_owner`  | legacy key with `owner_id IS NULL`; recreate the key so it has an owner |

## Safety rules

- **`link` must be in-app.** Only a single-leading-slash path is accepted:
  `https://evil.example`, `//evil.example`, `/\evil.example` and `kanban` are all
  `400`. An agent cannot push a notification whose click navigates the user off
  the app.
- **The body is never logged.** The audit row written by `requireAgentScope`
  carries `create POST /api/agent/notifications - notification <id> kind=<kind>`
  — id and kind only, never the title or the body.
- **The recipient is fixed.** An agent writes into its own owner's feed; the
  request has no user field and no way to address anyone else.
- **Kinds are restricted.** `friend_request` / `friend_accept` are not accepted
  from agents, so a key cannot forge a social action in the feed.

## Notes for existing keys

`agents.owner_id` was added for this feature (`server/src/db/sql/2026-10-25-agent-comms.sql`).
Keys created before it have no owner. On a single-user instance the migration
backfills them automatically; on a multi-user instance they stay NULL and answer
`409 agent_has_no_owner` when granted `comms`. Either recreate the key, or point
it at its owner by hand:

```sql
UPDATE agents SET owner_id = '<user uuid>' WHERE name = '<agent name>';
```

## Test

```bash
node server/test/agent-comms.test.mjs    # 133 assertions against the live server
```

Creates a throwaway user + two agents, runs the matrix (auth, scopes, validation,
link safety, 2000/2001 body, activity audit, revocation), then deletes
everything it created.
