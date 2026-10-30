/**
 * The terminal-state archive sweep.
 *
 * A state whose timer is on (`board_statuses.archive_after_days`) is where
 * cards leave the board: once a card has sat in that state longer than the
 * state allows, it moves to the archived view. This is the only thing in the
 * product that removes a card from the board, and it is deliberately an hourly
 * interval rather than a cron: the rule is per-state data the owner can change
 * from the state editor, so it belongs next to the data it reads, and a card
 * archived an hour late is invisible either way.
 *
 * ARCHIVE ONLY — nothing here deletes a card row. `cards.archived_at` is the
 * project's archive semantics: every board read path filters it out,
 * `GET /boards/:id/archived` lists the result and `POST /cards/:id/restore`
 * brings a card back. Hard-deleting long-archived rows is a separate job on
 * purpose (it is owned by the board-ops task t_18a39f6e, which also owns the
 * "archived 30+ days" policy and the cascade rules), so the two sweeps cannot
 * double-fire on the same row or race a delete against a restore.
 *
 * The card's links rows go in the SAME statement: a card that has left the
 * board is a card that is gone, and the owner's rule is that its relations
 * vanish with it — never a dangling row that some other view might try to
 * render. One statement is one transaction, so a crash mid-sweep cannot archive
 * a card and leave its links (or the reverse) behind.
 *
 * Idempotent by construction: the UPDATE is guarded by `archived_at IS NULL`,
 * so a second run — or an overlapping one — is a no-op on rows it already took.
 */
import { sql } from "drizzle-orm";
import { db } from "../db/index.js";

export const ARCHIVE_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/** Returns how many cards were archived; 0 is the normal answer. */
export async function archiveExpiredCards(now: Date = new Date()): Promise<number> {
  // Params go through drizzle's raw `sql` straight into postgres.js, which
  // only serialises string/Buffer parameters — a live `Date` object throws
  // `The "string" argument must be of type string or an instance of Buffer …
  // Received an instance of Date` before the query ever reaches PG. An ISO
  // string is what `$n::timestamptz` wants anyway: unambiguous, UTC, and it
  // cannot drift between the two `$n` uses below.
  const iso = now.toISOString();
  const rows = (await db.execute(sql`
    WITH archived AS (
      UPDATE cards
         SET archived_at = ${iso}::timestamptz
       WHERE archived_at IS NULL
         AND EXISTS (
               SELECT 1
                 FROM board_statuses s
                WHERE s.board_id = cards.board_id
                  AND s.column_key = cards.column
                  AND s.archive_after_days IS NOT NULL
                  AND cards.column_entered_at + make_interval(days => s.archive_after_days) < ${iso}::timestamptz
             )
      RETURNING cards.id
    ), gone AS (
      DELETE FROM links
       WHERE (a_type = 'card' AND a_id IN (SELECT id FROM archived))
          OR (b_type = 'card' AND b_id IN (SELECT id FROM archived))
      RETURNING id
    )
    SELECT (SELECT count(*) FROM archived)::int AS n
  `)) as unknown as { n: number }[];
  return rows[0]?.n ?? 0;
}
