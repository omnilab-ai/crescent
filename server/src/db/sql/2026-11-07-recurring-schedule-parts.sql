-- Recurring task cadence parts + exact `until` — additive only.
-- Apply ONCE, 2026-11-07, against the running crescent postgres.
-- Re-running is a no-op: every DDL is IF NOT EXISTS / DROP + ADD, the backfill
-- is guarded by `at_minutes is null`, and the `until` rewrite only touches rows
-- that are still on a UTC midnight day boundary.
--
-- ORDER MATTERS: run this file BEFORE `drizzle-kit push`. Push would create
-- at_minutes already filled with its 540 default, and the backfill below would
-- then see no NULL rows and leave every existing series at 09:00 HKT.
--
-- Do NOT run this by hand before the PRE-FLIGHT query below has been reviewed.
-- The orchestrator applies it; builders never run drizzle-kit push or a migration.

BEGIN;

-- 1. Additive columns. No default that rewrites anything: at_minutes starts
--    NULL so the backfill below knows which rows still need deriving.
ALTER TABLE recurring_tasks ADD COLUMN IF NOT EXISTS at_minutes integer;
ALTER TABLE recurring_tasks ADD COLUMN IF NOT EXISTS day_of_month integer;
ALTER TABLE recurring_tasks ADD COLUMN IF NOT EXISTS month_of_year integer;

-- 2. PRE-FLIGHT (run this statement on its own and paste the result into the
--    build report BEFORE running step 3). Expect zero rows. Each row is a
--    series whose HKT day differs from its UTC day, i.e. one that can move at
--    the end of a short month once the rule is read on the HKT calendar.
--    If it returns rows, report their ids before continuing.
--
-- select id, rule, next_at,
--        extract(day from next_at at time zone 'Asia/Hong_Kong') as hkt_day,
--        extract(day from next_at at time zone 'UTC')            as utc_day
--   from recurring_tasks
--  where extract(day from next_at at time zone 'Asia/Hong_Kong')
--     <> extract(day from next_at at time zone 'UTC');

-- 3. Backfill from next_at (the anchor the series actually follows), guarded so
--    a second run does nothing. `next_at` itself is NOT rewritten.
UPDATE recurring_tasks
   SET at_minutes = (extract(hour   from next_at at time zone 'Asia/Hong_Kong') * 60
                   + extract(minute from next_at at time zone 'Asia/Hong_Kong'))::int,
       day_of_month = CASE WHEN rule IN ('monthly','yearly')
                           THEN extract(day from next_at at time zone 'Asia/Hong_Kong')::int END,
       month_of_year = CASE WHEN rule = 'yearly'
                            THEN extract(month from next_at at time zone 'Asia/Hong_Kong')::int END,
       weekday = CASE WHEN rule = 'weekly' AND weekday IS NULL
                      THEN extract(dow from next_at at time zone 'Asia/Hong_Kong')::int
                      ELSE weekday END
 WHERE at_minutes IS NULL;

-- 4. Tighten: a series always has a time, and the parts stay in range.
ALTER TABLE recurring_tasks ALTER COLUMN at_minutes SET DEFAULT 540;
ALTER TABLE recurring_tasks ALTER COLUMN at_minutes SET NOT NULL;

ALTER TABLE recurring_tasks DROP CONSTRAINT IF EXISTS recurring_tasks_at_minutes_chk;
ALTER TABLE recurring_tasks ADD  CONSTRAINT recurring_tasks_at_minutes_chk
      CHECK (at_minutes BETWEEN 0 AND 1439);

ALTER TABLE recurring_tasks DROP CONSTRAINT IF EXISTS recurring_tasks_dom_chk;
ALTER TABLE recurring_tasks ADD  CONSTRAINT recurring_tasks_dom_chk
      CHECK (day_of_month IS NULL OR day_of_month BETWEEN 1 AND 31);

ALTER TABLE recurring_tasks DROP CONSTRAINT IF EXISTS recurring_tasks_moy_chk;
ALTER TABLE recurring_tasks ADD  CONSTRAINT recurring_tasks_moy_chk
      CHECK (month_of_year IS NULL OR month_of_year BETWEEN 1 AND 12);

-- 5. `until` becomes an exact instant. Existing rows were day boundaries that
--    isPastUntil expanded to 23:59:59.999 UTC; this maps each one to exactly
--    that instant. Only rows still sitting on a UTC midnight boundary are
--    touched, so a second run (and every new exact value written by the API)
--    is left alone.
UPDATE recurring_tasks
   SET until = date_trunc('day', until at time zone 'UTC') at time zone 'UTC'
             + interval '1 day' - interval '1 millisecond'
 WHERE until IS NOT NULL
   AND (until at time zone 'UTC')::time = time '00:00:00';

COMMIT;
