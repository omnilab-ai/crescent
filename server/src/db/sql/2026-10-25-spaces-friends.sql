-- Friends + personal spaces — additive only (no DROP, no data loss).
-- Applied 2026-10-25 against the running crescent postgres.
-- Everything here is IF NOT EXISTS / ADD COLUMN IF NOT EXISTS so re-running is a no-op.

BEGIN;

-- 1. spaces: the invisible container every board / event / page is filed under.
CREATE TABLE IF NOT EXISTS spaces (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       text NOT NULL DEFAULT 'Personal',
  kind       text NOT NULL DEFAULT 'personal',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS spaces_owner_idx ON spaces (owner_id);
CREATE INDEX IF NOT EXISTS spaces_kind_idx ON spaces (kind);
-- Exactly one personal space per user; also the ON CONFLICT target for
-- "resolve-or-create" in src/lib/spaces.ts.
CREATE UNIQUE INDEX IF NOT EXISTS spaces_personal_owner_uidx
  ON spaces (owner_id) WHERE kind = 'personal';

-- 2. space_members: membership, so a later sharing layer needs no reshape.
CREATE TABLE IF NOT EXISTS space_members (
  space_id   uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       text NOT NULL DEFAULT 'owner',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT space_members_pk PRIMARY KEY (space_id, user_id)
);
CREATE INDEX IF NOT EXISTS space_members_user_idx ON space_members (user_id);

-- 3. friendships: one directed request row; both sides read it.
CREATE TABLE IF NOT EXISTS friendships (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  addressee_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status       text NOT NULL DEFAULT 'pending',
  created_at   timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz,
  CONSTRAINT friendships_status_chk CHECK (status IN ('pending','accepted','declined','blocked')),
  CONSTRAINT friendships_no_self_chk CHECK (requester_id <> addressee_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS friendships_pair_uidx
  ON friendships (requester_id, addressee_id);
-- Direction-free uniqueness: a reciprocal accepted pair cannot exist twice.
CREATE UNIQUE INDEX IF NOT EXISTS friendships_accepted_pair_uidx
  ON friendships (least(requester_id, addressee_id), greatest(requester_id, addressee_id))
  WHERE status = 'accepted';
CREATE INDEX IF NOT EXISTS friendships_addressee_idx ON friendships (addressee_id, status);
CREATE INDEX IF NOT EXISTS friendships_requester_idx ON friendships (requester_id, status);

-- 4. space_id on the three top-level resources. Cards inherit via board.
ALTER TABLE boards ADD COLUMN IF NOT EXISTS space_id uuid REFERENCES spaces(id) ON DELETE CASCADE;
ALTER TABLE events ADD COLUMN IF NOT EXISTS space_id uuid REFERENCES spaces(id) ON DELETE CASCADE;
ALTER TABLE pages  ADD COLUMN IF NOT EXISTS space_id uuid REFERENCES spaces(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS boards_space_idx ON boards (space_id);
CREATE INDEX IF NOT EXISTS events_space_idx ON events (space_id);
CREATE INDEX IF NOT EXISTS pages_space_idx  ON pages  (space_id);

-- 5. Backfill: one personal space + owner membership row per existing user.
INSERT INTO spaces (owner_id, name, kind)
SELECT u.id, 'Personal', 'personal' FROM users u
ON CONFLICT (owner_id) WHERE kind = 'personal' DO NOTHING;

INSERT INTO space_members (space_id, user_id, role)
SELECT s.id, s.owner_id, 'owner'
FROM spaces s
WHERE s.kind = 'personal'
ON CONFLICT DO NOTHING;

COMMIT;

-- 6. Backfill space_id. boards / events / pages have no owner column, so
-- ownership is only derivable when the install has exactly one user; with
-- several users the rows are left NULL (nullable by design) and counted below.
DO $$
DECLARE
  user_count integer;
  sole_space uuid;
  claimed_boards integer := 0;
  claimed_events integer := 0;
  claimed_pages  integer := 0;
BEGIN
  SELECT count(*) INTO user_count FROM users;
  IF user_count = 1 THEN
    SELECT s.id INTO sole_space
    FROM spaces s JOIN users u ON u.id = s.owner_id
    WHERE s.kind = 'personal'
    LIMIT 1;
    IF sole_space IS NOT NULL THEN
      UPDATE boards SET space_id = sole_space WHERE space_id IS NULL;
      GET DIAGNOSTICS claimed_boards = ROW_COUNT;
      UPDATE events SET space_id = sole_space WHERE space_id IS NULL;
      GET DIAGNOSTICS claimed_events = ROW_COUNT;
      UPDATE pages  SET space_id = sole_space WHERE space_id IS NULL;
      GET DIAGNOSTICS claimed_pages = ROW_COUNT;
    END IF;
    RAISE NOTICE 'single-user install: claimed boards=% events=% pages=%',
      claimed_boards, claimed_events, claimed_pages;
  ELSE
    RAISE NOTICE 'ownership undetermined (% users, no owner column on boards/events/pages): space_id left NULL', user_count;
  END IF;
END $$;
