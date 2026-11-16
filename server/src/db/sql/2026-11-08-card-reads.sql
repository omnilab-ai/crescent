-- card_reads: per-user read markers for cards (mirrors event_reads / page_reads).
--
-- WHY THIS FILE EXISTS: the table is NOT declared in src/db/schema.ts — the route
-- declares it locally (src/routes/kanban.ts) purely so the card list can LEFT JOIN
-- it. `npx drizzle-kit push` reads ONLY schema.ts, decides card_reads is extraneous,
-- and DROPS it (happened 2026-11-08; the board then 500s with
-- `relation "card_reads" does not exist`). Always re-run this file after a push.
CREATE TABLE IF NOT EXISTS card_reads (
  card_id uuid NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_opened_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT card_reads_card_id_user_id_pk PRIMARY KEY (card_id, user_id)
);
