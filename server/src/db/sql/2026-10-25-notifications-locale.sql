-- Notifications (Comms feed) + account-level locale — additive only.
-- Applied 2026-10-25 against the running crescent postgres.
-- No DROPs, no data rewrites: IF NOT EXISTS everywhere, so re-running is a no-op.

BEGIN;

-- 1. notifications: the stored half of the Comms feed. Time-based nudges (a card
--    due today, an event in the next 48h) are NOT rows — they are derived at
--    read time in src/routes/notifications.ts, so this table only ever holds
--    things that actually happened to the user.
CREATE TABLE IF NOT EXISTS notifications (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       text NOT NULL,
  title      text NOT NULL,
  body       text,
  link       text,
  actor_id   uuid REFERENCES users(id) ON DELETE SET NULL,
  read_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notifications_kind_chk CHECK (
    kind IN ('friend_request','friend_accept','task_due','event_soon','agent_key','system')
  )
);

-- The only read pattern: one user's feed, newest first.
CREATE INDEX IF NOT EXISTS notifications_user_created_idx
  ON notifications (user_id, created_at DESC);

-- Unread badge: partial index, so it stays small however long the feed grows.
CREATE INDEX IF NOT EXISTS notifications_user_unread_idx
  ON notifications (user_id) WHERE read_at IS NULL;

-- 2. users.locale: account-level UI language; NULL = follow the browser.
ALTER TABLE users ADD COLUMN IF NOT EXISTS locale text;

COMMIT;
