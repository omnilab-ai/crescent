/**
 * The recurring-task materialiser.
 *
 * Every 60 seconds this asks the database for templates whose next occurrence
 * is due, and turns each one into exactly one ordinary card. It is the ONLY
 * thing in the product that creates recurring occurrences: the editor creates
 * a template and no card, so a card appears when its time arrives, not when
 * the button is pressed and not on page load.
 *
 * Race-safety is structural, not best-effort:
 *   1. `cards_recurring_occurrence_uidx` (recurring_id, occurrence_at) makes a
 *      duplicate occurrence impossible in the database itself.
 *   2. Each template is processed inside one transaction with
 *      `SELECT ... FOR UPDATE SKIP LOCKED`, so a second sweep (or a manual
 *      trigger overlapping the interval) either waits for nothing or sees the
 *      already-advanced `next_at` and does no work.
 *   3. The insert uses ON CONFLICT DO NOTHING against that unique index, and
 *      the advance happens in the SAME transaction. A crash cannot create a
 *      card without advancing or advance without creating.
 *
 * Insert-only: nothing here updates, moves, archives or deletes a card. Once an
 * occurrence exists it belongs to the owner — editing it never writes back to
 * the template, and deleting it never shifts `next_at`.
 */
import { and, asc, eq, isNull, lte, max } from "drizzle-orm";
import { db } from "../db/index.js";
import { boardStatuses, cards, recurringTasks } from "../db/schema.js";
import type { CardColumn, RepeatRule } from "../db/schema.js";
import { isPastUntil, nextOccurrence } from "./recurrence.js";

export const RECURRING_SWEEP_INTERVAL_MS = 60 * 1000;

type SweepTemplate = typeof recurringTasks.$inferSelect;

/** The lane an occurrence lands in: the template's own, unless it was deleted. */
function landingColumn(
  template: SweepTemplate,
  statuses: { columnKey: string; position: number }[]
): string {
  const keys = new Set(statuses.map((row) => row.columnKey));
  if (keys.has(template.column)) return template.column;
  if (keys.has("inbox")) return "inbox";
  return statuses[0]?.columnKey ?? "inbox";
}

/**
 * Returns how many cards were created; 0 is the normal answer. Failures are
 * per-template so one bad row cannot starve every other series.
 */
export async function materialiseDueRecurringTasks(now: Date = new Date()): Promise<number> {
  const due = await db
    .select({ id: recurringTasks.id })
    .from(recurringTasks)
    .where(and(eq(recurringTasks.paused, false), lte(recurringTasks.nextAt, now)))
    .orderBy(asc(recurringTasks.nextAt));

  let created = 0;
  for (const { id } of due) {
    try {
      const made = await db.transaction(async (tx) => {
        // Re-check inside the transaction and lock the row. SKIP LOCKED means
        // an overlapping sweep simply leaves this template to us; we never
        // wait on it, and we never act on a stale `next_at`.
        const [template] = await tx
          .select()
          .from(recurringTasks)
          .where(
            and(
              eq(recurringTasks.id, id),
              eq(recurringTasks.paused, false),
              lte(recurringTasks.nextAt, now)
            )
          )
          .for("update", { skipLocked: true });
        if (!template) return 0;

        // A series that ran out (or that was resumed past its end date) owes
        // nothing: stop, do not create an occurrence outside `until`.
        if (isPastUntil(template.nextAt, template.until)) {
          await tx
            .update(recurringTasks)
            .set({ paused: true, updatedAt: now })
            .where(eq(recurringTasks.id, template.id));
          return 0;
        }

        const statuses = await tx
          .select({ columnKey: boardStatuses.columnKey, position: boardStatuses.position })
          .from(boardStatuses)
          .where(eq(boardStatuses.boardId, template.boardId))
          .orderBy(asc(boardStatuses.position));
        const column = landingColumn(template, statuses);

        const [top] = await tx
          .select({ top: max(cards.position) })
          .from(cards)
          .where(
            and(
              eq(cards.boardId, template.boardId),
              eq(cards.column, column as CardColumn),
              isNull(cards.archivedAt)
            )
          );
        const position = (top?.top ?? 0) + 1;

        const inserted = await tx
          .insert(cards)
          .values({
            boardId: template.boardId,
            title: template.title,
            description: template.description,
            column: column as CardColumn,
            priority: template.priority,
            tags: template.tags,
            assignees: template.assignees ?? [],
            blockedBy: [],
            position,
            // The occurrence identity — the pair is unique by index.
            recurringId: template.id,
            occurrenceAt: template.nextAt,
          })
          .onConflictDoNothing({
            target: [cards.recurringId, cards.occurrenceAt],
          })
          .returning({ id: cards.id });

        // Advance regardless of whether this transaction won the insert: if a
        // row already exists for this instant, the only thing left undone is
        // the advance, and leaving `next_at` in the past would spin forever.
        const following = nextOccurrence(
          template.nextAt,
          template.rule as RepeatRule,
          template.interval,
          template.weekday,
          template.occurrence,
          template.dayOfMonth,
          template.monthOfYear,
          template.atMinutes
        );
        const ended = isPastUntil(following, template.until);
        await tx
          .update(recurringTasks)
          .set({
            nextAt: following,
            paused: ended,
            updatedAt: now,
          })
          .where(eq(recurringTasks.id, template.id));

        return inserted.length;
      });
      created += made;
    } catch (err) {
      console.error(`[crescent] recurring materialiser failed for ${id}:`, err);
    }
  }
  return created;
}
