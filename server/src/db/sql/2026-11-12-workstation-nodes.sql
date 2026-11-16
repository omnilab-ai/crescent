-- Workstation as a database, slice 1 — nodes and ledger rows. Additive only.
-- Brings a database created before the node model up to server/src/db/schema.ts:
--   * pages_kind_chk also accepts 'folder' and 'ledger' (rewritten, not widened
--     in TypeScript — the old constraint rejects both at the database today),
--   * ledger_rows exists, so a ledger cell is an addressable row,
--   * pages (space_id, parent_id, position) is indexed, because parent_id is
--     now the tree and that is how the tree is read,
--   * legacy pages.folder paths are re-parented where they resolve to an
--     existing folder node.
-- Re-running is a no-op: every object is IF NOT EXISTS, the constraint is
-- DROP IF EXISTS + ADD (the house pattern from
-- 2026-11-07-recurring-schedule-parts.sql), and the backfill only fills rows
-- whose parent_id is still NULL (it never rewrites a resolved parent and never
-- creates a node). `content`, `data` and the legacy `folder` column are not
-- dropped: rollback needs them.
--
-- APPLY ORDER — the orchestrator runs these, in this order; builders run none:
--   1. this file
--        psql "$DATABASE_URL" -f server/src/db/sql/2026-11-12-workstation-nodes.sql
--   2. npx tsx src/lib/migrateLedgerRows.ts            — dry run, prints counts
--   3. npx tsx src/lib/migrateLedgerRows.ts --apply    — jsonb rows -> ledger_rows
--   `npx drizzle-kit push` is only needed if the orchestrator prefers push for
--   remaining drift; this file already creates every object the node routes use.
--
-- State when this file was written (2026-11-12), read from the live database:
--   pages                     42 rows
--   pages.parent_id IS NULL   42 rows   (no tree yet — nothing to re-parent)
--   pages.folder <> ''         0 rows   (every legacy row already sits at root)
--   pages.kind = 'folder'      0 rows   (the kind could not be inserted before)
--   pages.kind = 'table'       2 rows   (4 legacy jsonb rows in total)
--   ledger_rows                does not exist
--   workstation_folders        0 rows
-- So the expected backfill count today is 0 updated rows, and the expected
-- migrateLedgerRows dry run is 2 candidate pages / 4 rows. Both are printed by
-- the preflight below and by the migration itself.

BEGIN;

-- 1. PRE-FLIGHT (run these on their own and paste the result into the build
--    report BEFORE running the rest of this file).
--
-- select count(*) as pages from pages;
-- select count(*) as roots from pages where parent_id is null;
-- select count(*) as labelled from pages where folder <> '';
-- select count(*) as folders from pages where kind = 'folder';
-- select count(*) as tables from pages where kind = 'table';
-- select to_regclass('public.ledger_rows') as ledger_rows;
--
-- select pg_get_constraintdef(oid)
--   from pg_constraint
--  where conname = 'pages_kind_chk';

-- 2. Kind constraint. DROP IF EXISTS + ADD re-validates on a re-run instead of
--    tripping over the existing name. 'table' stays: the two legacy tables are
--    valid as they are and are migrated row-by-row, not re-kinded. 'folder' and
--    'ledger' are new. A populated table still passes, so ADD cannot fail on
--    existing rows.
ALTER TABLE pages DROP CONSTRAINT IF EXISTS pages_kind_chk;
ALTER TABLE pages ADD  CONSTRAINT pages_kind_chk
      CHECK (kind in ('text','html','image','table','folder','ledger'));

-- 3. Ledger rows. One row per record, `fields` keyed by the ledger's field key
--    (pages.data.columns[].key), so `PATCH /ledgers/:id/rows/:rid` rewrites one
--    key of one row. `rev` is the row's own counter, independent of pages.rev.
--    The FK names match drizzle's convention (table_column_fk) and cascade the
--    rows when a page — or a whole subtree, via pages.parent_id cascade — goes.
CREATE TABLE IF NOT EXISTS ledger_rows (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  page_id    uuid NOT NULL,
  position   double precision NOT NULL DEFAULT 0,
  fields     jsonb NOT NULL DEFAULT '{}'::jsonb,
  rev        integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ledger_rows_page_id_pages_id_fk
    FOREIGN KEY (page_id) REFERENCES pages (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS ledger_rows_page_position_idx
  ON ledger_rows (page_id, position);

-- 4. The tree index. `parent_id` is the source of truth for membership, and
--    the navigator reads (space_id, parent_id ORDER BY position). The old
--    pages_space_folder_idx is KEPT on purpose: GET /pages and GET /pages/search
--    still order by (folder, position, created_at) until the legacy column is
--    retired, and a rollback needs that read path to stay fast. It is not the
--    tree index any more; this one is.
CREATE INDEX IF NOT EXISTS pages_space_parent_position_idx
  ON pages (space_id, parent_id, position);

-- 5. Backfill parent_id from the legacy `folder` slash label.
--
--    A path resolves only to a folder node that already exists; nothing is
--    invented. `derived` recomputes every node's path from parent_id (root ->
--    node titles, '/' joined) and the UPDATE only matches a node whose whole
--    folder label equals an existing folder node's path. Rows whose label does
--    not resolve are left with parent_id NULL on purpose.
--
--    The loop is the reason a re-run is a true no-op. Nesting a legacy path can
--    only resolve one folder level per pass (the parent folder's own path is
--    built from ITS parent_id), so a single UPDATE would need one manual re-run
--    per level. Running the same statement until it stops matching converges in
--    one execution; every pass only touches parent_id IS NULL rows, so a second
--    execution finds nothing to do. The old API capped a folder path at three
--    segments; 16 passes is far above that, and the depth guards bound a corrupt
--    cycle.
DO $$
DECLARE
  pass    integer;
  touched integer;
  total   integer := 0;
BEGIN
  FOR pass IN 1..16 LOOP
    WITH RECURSIVE derived AS (
      SELECT p.id, p.kind, p.title::text AS path, 0 AS depth
        FROM pages p
       WHERE p.parent_id IS NULL
      UNION ALL
      SELECT c.id, c.kind, d.path || '/' || c.title, d.depth + 1
        FROM pages c
        JOIN derived d ON c.parent_id = d.id
       WHERE d.depth < 64
    )
    UPDATE pages p
       SET parent_id = folder.id
      FROM derived folder
     WHERE p.parent_id IS NULL
       AND p.folder <> ''
       AND folder.kind = 'folder'
       AND folder.path = p.folder
       AND folder.id <> p.id
       AND folder.depth < 64;

    GET DIAGNOSTICS touched = ROW_COUNT;
    total := total + touched;
    EXIT WHEN touched = 0;
  END LOOP;

  RAISE NOTICE 'workstation-nodes backfill: % page(s) re-parented from the legacy folder label', total;
END $$;

COMMIT;
