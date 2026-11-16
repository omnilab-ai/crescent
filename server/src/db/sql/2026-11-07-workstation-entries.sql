-- Workstation entry surface — the missing DDL half. Additive only.
-- Applies the `pages` entry columns and `workstation_folders` from
-- server/src/db/schema.ts to a database created before the entry model: the
-- routes SELECT kind/folder/body/data/media_id/rev and read
-- workstation_folders, so without this file GET /api/user/pages fails with
-- SQLSTATE 42703 (undefined_column) / 42P01 (undefined_table) and the rail
-- renders empty behind an unnamed 500.
-- Re-running is a no-op: every statement is IF NOT EXISTS, and the two check
-- constraints are DROP IF EXISTS + ADD (the house pattern from
-- 2026-11-07-recurring-schedule-parts.sql). Additive only, no destructive
-- rewrite, `content` (the frozen legacy block array) is not touched.
--
-- APPLY ORDER — the orchestrator runs these, in this order; builders run none:
--   1. this file
--        psql "$DATABASE_URL" -f server/src/db/sql/2026-11-07-workstation-entries.sql
--   2. `npx drizzle-kit push` — only if the orchestrator prefers push for the
--      remaining drift; step 1 already creates every object the routes select
--   3. `npx tsx src/lib/migrateWorkstation.ts`          — dry run, prints counts
--   4. `npx tsx src/lib/migrateWorkstation.ts --apply`  — converts legacy
--      blocks into kind/body/data; it reads and writes the columns step 1 creates
--
-- Do NOT run this by hand before the PRE-FLIGHT query below has been reviewed.
-- The orchestrator applies it; builders never run drizzle-kit push or a migration.
-- State when this file was written (2026-11-07): steps 1-4 have NOT been run.

BEGIN;

-- 1. PRE-FLIGHT (run these three statements on their own and paste the result
--    into the build report BEFORE running the rest of this file). The first
--    count is what migrateWorkstation will later scan. The second is the
--    current column list — each of kind, folder, body, data, media_id, pinned,
--    rev that is ABSENT from it is a column the routes select and would 500
--    on. The third confirms workstation_folders still has to be created.
--
-- select count(*) as pages from pages;
--
-- select column_name
--   from information_schema.columns
--  where table_name = 'pages'
--  order by ordinal_position;
--
-- select to_regclass('public.workstation_folders') as workstation_folders;

-- 2. Entry columns. Each carries the schema.ts default, so rows that predate
--    the column land in the state the checks below accept: kind 'text',
--    folder '', body '', rev 1. `data` and `media_id` stay nullable exactly as
--    schema.ts declares them. media_id keeps the FK to page_attachments (that
--    table exists: it predates this file) with drizzle's own constraint name.
ALTER TABLE pages ADD COLUMN IF NOT EXISTS kind     text    NOT NULL DEFAULT 'text';
ALTER TABLE pages ADD COLUMN IF NOT EXISTS folder   text    NOT NULL DEFAULT '';
ALTER TABLE pages ADD COLUMN IF NOT EXISTS body     text    NOT NULL DEFAULT '';
ALTER TABLE pages ADD COLUMN IF NOT EXISTS data     jsonb;
ALTER TABLE pages ADD COLUMN IF NOT EXISTS media_id uuid REFERENCES page_attachments (id) ON DELETE SET NULL;
ALTER TABLE pages ADD COLUMN IF NOT EXISTS pinned   boolean NOT NULL DEFAULT false;
ALTER TABLE pages ADD COLUMN IF NOT EXISTS rev      integer NOT NULL DEFAULT 1;

-- 3. The two check constraints from schema.ts. DROP IF EXISTS + ADD, so a
--    re-run re-validates instead of tripping over the existing name. Both are
--    satisfied by the defaults in step 2, so ADD succeeds on a populated table.
ALTER TABLE pages DROP CONSTRAINT IF EXISTS pages_kind_chk;
ALTER TABLE pages ADD  CONSTRAINT pages_kind_chk
      CHECK (kind in ('text','html','image','table'));

ALTER TABLE pages DROP CONSTRAINT IF EXISTS pages_folder_chk;
ALTER TABLE pages ADD  CONSTRAINT pages_folder_chk
      CHECK (
        folder = '' or (
          length(folder) <= 180
          and folder ~ '^[A-Za-z0-9 ._&''()-]+(/[A-Za-z0-9 ._&''()-]+){0,2}$'
          and folder !~ '\.\.'
          and folder !~ '(^|/) '
          and folder !~ '( |$)'
        )
      );

-- 4. The indexes the reads sort on. GET /pages orders by
--    (folder, position, created_at) and GET /pages/search repeats that same
--    order; pages_space_idx already exists (2026-10-25-spaces-friends.sql) and
--    is repeated only to keep this file self-contained — IF NOT EXISTS makes
--    it a no-op there. pages_updated_idx backs the updated_at DESC ordering
--    declared in schema.ts.
CREATE INDEX IF NOT EXISTS pages_space_idx        ON pages (space_id);
CREATE INDEX IF NOT EXISTS pages_space_folder_idx ON pages (space_id, folder, position);
CREATE INDEX IF NOT EXISTS pages_updated_idx      ON pages (updated_at DESC);

-- 5. Folder marker rows: a folder with no entries still needs a rail node and
--    a rename target. The PK is also the access path — ensureFolderMarker
--    inserts with ON CONFLICT DO NOTHING on `path`, and the list query orders
--    by `path`, so the primary key btree is the only index those need.
--    space_id is nullable, as in schema.ts (agent writes and legacy rows may
--    have no space), and cascades with its space like every other marker.
CREATE TABLE IF NOT EXISTS workstation_folders (
  path       text PRIMARY KEY,
  space_id   uuid REFERENCES spaces(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMIT;
