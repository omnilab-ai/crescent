-- users.week_start: the calendar's first day of week (0 = Sunday, 1 = Monday).
-- Existing rows keep the Monday-first behaviour they had before the switch
-- existed, which is why the default is 1 and the column is NOT NULL.
ALTER TABLE users ADD COLUMN IF NOT EXISTS week_start smallint NOT NULL DEFAULT 1;
