/**
 * Which lane keys mean "no longer open work".
 *
 * The board reads its own statuses per board, but several surfaces span every
 * board at once — the jump palette, the Comms feed, the cockpit aggregates —
 * and they need one flat answer instead of five hardcoded lane names. A state
 * is closed when it carries an archive timer (the Terminal switch in the state
 * editor) or when it is the board's completion state: the same two rules the
 * board itself applies, flattened. Boards share the default key set, so a flat
 * list is enough here, and a board that invents a key only it uses simply
 * contributes that key.
 *
 * Deliberately uncached: every caller already talks to the database on the
 * same request, and a stale "which lane is closed" answer would silently
 * resurrect finished tasks into a reminder feed.
 */
import { db } from "../db/index.js";
import { boardStatuses, type CardColumn } from "../db/schema.js";

export async function loadClosedStatusKeys(): Promise<CardColumn[]> {
  const rows = await db
    .select({
      boardId: boardStatuses.boardId,
      columnKey: boardStatuses.columnKey,
      archiveAfterDays: boardStatuses.archiveAfterDays,
      position: boardStatuses.position,
    })
    .from(boardStatuses);

  const closed = new Set<string>();
  const byBoard = new Map<string, typeof rows>();
  for (const row of rows) {
    // The Terminal switch: a state with an archive timer is where cards leave
    // the board, so nothing in it is open work.
    if (row.archiveAfterDays !== null) closed.add(row.columnKey);
    const boardRows = byBoard.get(row.boardId) ?? [];
    boardRows.push(row);
    byBoard.set(row.boardId, boardRows);
  }
  for (const boardRows of byBoard.values()) {
    // Completion is `done` when it exists, otherwise the last state by
    // position — mirrors completionStatusKey() in the kanban routes.
    boardRows.sort((a, b) => a.position - b.position);
    const done = boardRows.find((row) => row.columnKey === "done");
    closed.add((done ?? boardRows[boardRows.length - 1])?.columnKey ?? "done");
  }
  // board_statuses.column_key is free text while cards.column is still typed by
  // the legacy union; every value here comes from a status row, which is the
  // only source cards.column is ever written from.
  return [...closed] as CardColumn[];
}

/** Every board's statuses, keyed by board id — for surfaces that need labels. */
export async function loadStatusesByBoard(): Promise<
  Map<string, { key: string; label: string; color: string }[]>
> {
  const rows = await db
    .select({
      boardId: boardStatuses.boardId,
      columnKey: boardStatuses.columnKey,
      label: boardStatuses.label,
      color: boardStatuses.color,
      position: boardStatuses.position,
    })
    .from(boardStatuses)
    .orderBy(boardStatuses.position);
  const out = new Map<string, { key: string; label: string; color: string }[]>();
  for (const row of rows) {
    const list = out.get(row.boardId) ?? [];
    list.push({ key: row.columnKey, label: row.label, color: row.color });
    out.set(row.boardId, list);
  }
  return out;
}
