-- Agent Comms: agent ownership + the 'comms' scope section — additive only.
-- Applied 2026-10-25 against the running crescent postgres. Re-running is a no-op.
--
-- The `scopes.section` and `activity_log.section` columns are plain text with no
-- CHECK constraint, so 'comms' needs no DDL: the allowlist lives in
-- src/db/schema.ts (SECTIONS / ACTIVITY_SECTIONS) and is enforced by zod on the
-- admin API. Nothing to migrate for the new section itself.

BEGIN;

-- 1. agents.owner_id: which human a key belongs to. The Comms feed is
--    per-user, so an agent can only write into the feed of the user that owns
--    it. SET NULL on user delete keeps agent rows (and their audit history)
--    alive when an account goes away.
ALTER TABLE agents
  ADD COLUMN IF NOT EXISTS owner_id uuid REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS agents_owner_idx ON agents (owner_id);

-- 2. Backfill legacy keys: only when the instance has exactly one user, where
--    "the owner" is unambiguous. On a multi-user instance the column stays NULL
--    on purpose — guessing would write one person's notifications into someone
--    else's feed. A NULL-owner key that is granted the comms scope answers
--    409 agent_has_no_owner; recreating the key records the owner.
UPDATE agents
   SET owner_id = (SELECT id FROM users ORDER BY created_at ASC LIMIT 1)
 WHERE owner_id IS NULL
   AND (SELECT count(*) FROM users) = 1;

COMMIT;
