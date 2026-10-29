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
 * ARCHIVE ONLY — nothing here deletes a row. `cards.archived_at` is the
 * project's archive semantics: every board read path filters it out,
 * `GET /boards/:id/archived` lists the result and `POST /cards/:id/restore`
 * brings a card back. Hard-deleting long-archived rows is a separate job on
 * purpose (it is owned by the board-ops task t_18a39f6e, which also owns the
 * "archived 30+ days" policy and the cascade rules), so the two sweeps cannot
 * double-fire on the same row or race a delete against a restore.
 *
 * Idempotent by construction: the UPDATE is guarded by `archived_at IS NULL`,
 * so a second run — or an overlapping one — is a no-op on rows it already took.
 */
import { sql } from "drizzle-orm";
import { db } from "../db/index.js";

export const ARCHIVE_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/** Returns how many cards were archived; 0 is the normal answer. */
export async function archiveExpiredCards(now: Date = new Date()): Promise<number> {
  const rows = (await db.execute(sql`
    UPDATE cards
       SET archived_at = ${now}::timestamptz
     WHERE archived_at IS NULL
       AND EXISTS (
             SELECT 1
               FROM board_statuses s
              WHERE s.board_id = cards.board_id
                AND s.column_key = cards.column
                AND s.archive_after_days IS NOT NULL
                AND cards.column_entered_at + make_interval(days => s.archive_after_days) < ${now}::timestamptz
           )
    RETURNING cards.id
  `)) as unknown as { id: string }[];
  return rows.length;
}
