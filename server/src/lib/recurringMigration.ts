/**
 * One-off migration from per-card recurrence to recurring templates.
 *
 * Every card that still carries a repeat rule becomes the FIRST occurrence of
 * a real `recurring_tasks` template. The card itself is left exactly as the
 * owner knows it — same id, title, column, priority, tags, assignees and dates
 * — and only gains `recurring_id` / `occurrence_at`, so the visible change is
 * the reference chip in the mission brief. The template's `next_at` is the
 * following occurrence; cards already materialised are never touched again.
 *
 * Single transaction: either every legacy card is migrated or none is.
 * Idempotent: the SELECT is guarded by `recurring_id IS NULL`, and a second
 * run (or a concurrent boot) sees no candidates. `FOR UPDATE` makes two
 * servers booting together serialise instead of each creating a template.
 */
import { and, eq, isNotNull, isNull, ne } from "drizzle-orm";
import { db } from "../db/index.js";
import { cards, recurringTasks, type RepeatRule } from "../db/schema.js";
import { isPastUntil, nextOccurrence, toRuleCalendar } from "./recurrence.js";

export async function migrateRecurringCards(now: Date = new Date()): Promise<number> {
  return db.transaction(async (tx) => {
    const legacy = await tx
      .select()
      .from(cards)
      .where(
        and(
          isNotNull(cards.repeat),
          ne(cards.repeat, "none"),
          isNull(cards.recurringId)
        )
      )
      .for("update");

    let migrated = 0;
    for (const card of legacy) {
      const rule = card.repeat as RepeatRule;
      if (rule === "none") continue;

      // The card IS the first occurrence: its own due date when it has one,
      // otherwise the moment of migration. The rule parts are derived from
      // that instant on the HKT calendar (not from the column default), so a
      // migrated series keeps the time of day and day of month it already has.
      const occurrenceAt = card.dueDate ?? now;
      const ruleDate = toRuleCalendar(occurrenceAt);
      const atMinutes = ruleDate.getUTCHours() * 60 + ruleDate.getUTCMinutes();
      const dayOfMonth = rule === "monthly" || rule === "yearly" ? ruleDate.getUTCDate() : null;
      const monthOfYear = rule === "yearly" ? ruleDate.getUTCMonth() + 1 : null;
      const weekday =
        rule === "weekly" || rule === "monthly-weekday"
          ? card.repeatWeekday ?? ruleDate.getUTCDay()
          : null;
      const occurrence = rule === "monthly-weekday" ? card.repeatOccurrence ?? 1 : null;
      const following = nextOccurrence(
        occurrenceAt,
        rule,
        card.repeatInterval,
        weekday,
        occurrence,
        dayOfMonth,
        monthOfYear,
        atMinutes
      );

      const [template] = await tx
        .insert(recurringTasks)
        .values({
          boardId: card.boardId,
          title: card.title,
          description: card.description,
          column: card.column,
          priority: card.priority,
          tags: card.tags ?? [],
          assignees: card.assignees ?? [],
          rule,
          interval: card.repeatInterval,
          weekday,
          occurrence,
          atMinutes,
          dayOfMonth,
          monthOfYear,
          until: card.repeatUntil,
          startsAt: occurrenceAt,
          nextAt: following,
          paused: isPastUntil(following, card.repeatUntil),
        })
        .returning({ id: recurringTasks.id });

      // Only the two new columns change; updated_at is deliberately untouched
      // so no card suddenly reads as "just edited".
      await tx
        .update(cards)
        .set({ recurringId: template.id, occurrenceAt })
        .where(eq(cards.id, card.id));

      migrated += 1;
    }
    return migrated;
  });
}
