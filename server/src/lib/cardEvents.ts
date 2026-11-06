/**
 * Hard-linked card reminders and deadlines.
 *
 * A card's `remind_at` / `due_date` is the source of truth, but the Calendar
 * needs a real event row so the same instant is visible on both surfaces. The
 * link is `events.card_id` plus `events.kind`: `reminder` mirrors `remind_at`
 * and `deadline` mirrors `due_date`. Looking up by that pair (instead of
 * remembering an event id on the card) is what makes repeated card saves
 * idempotent — there can only ever be one row per (card, kind), so edits update
 * in place and clears delete, never stack.
 */
import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import { db } from "../db/index.js";
import { cards, events } from "../db/schema.js";

export type LinkedEventKind = "reminder" | "deadline";
export type ClearedTaskField = "remind_at" | "due_date";

/** Which card column an event kind mirrors. */
export const TASK_FIELD_BY_KIND: Record<LinkedEventKind, ClearedTaskField> = {
  reminder: "remind_at",
  deadline: "due_date",
};

interface SyncCardLinkedEventInput {
  cardId: string;
  kind: LinkedEventKind;
  title: string;
  /** The card field's value; null means the field was cleared. */
  startsAt: Date | null;
}

/**
 * Make the single linked event for (cardId, kind) match the card.
 *
 * - `startsAt` null -> delete every linked row for that pair (a cleared field
 *   has no instant to show).
 * - no row -> insert one.
 * - rows exist -> update the oldest in place and drop any accidental extras,
 *   so a legacy duplicate cannot survive a save.
 */
export async function syncCardLinkedEvent(input: SyncCardLinkedEventInput): Promise<void> {
  const rows = await db
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.cardId, input.cardId), eq(events.kind, input.kind)))
    .orderBy(asc(events.createdAt), asc(events.id));

  if (input.startsAt === null) {
    if (rows.length > 0) {
      await db.delete(events).where(and(eq(events.cardId, input.cardId), eq(events.kind, input.kind)));
    }
    return;
  }

  if (rows.length === 0) {
    await db.insert(events).values({
      title: input.title,
      startsAt: input.startsAt,
      kind: input.kind,
      endsAt: null,
      cardId: input.cardId,
    });
    return;
  }

  const [keep, ...duplicates] = rows;
  await db
    .update(events)
    .set({
      title: input.title,
      startsAt: input.startsAt,
      endsAt: null,
    })
    .where(eq(events.id, keep.id));

  if (duplicates.length > 0) {
    await db.delete(events).where(
      inArray(
        events.id,
        duplicates.map((row) => row.id)
      )
    );
  }
}

/**
 * One-off, idempotent backfill for cards that had a reminder/deadline before
 * hard-linking existed.
 *
 * Reads every linked event once and only inserts for (card, kind) pairs that
 * are absent, so the boot run — and every later boot — is a no-op for cards
 * that already have one. Never fatal.
 * Returns how many event rows were created.
 */
export async function backfillCardLinkedEvents(): Promise<number> {
  const linked = await db
    .select({ cardId: events.cardId, kind: events.kind })
    .from(events)
    .where(and(isNotNull(events.cardId), inArray(events.kind, ["reminder", "deadline"])));

  const have = new Set<string>();
  for (const row of linked) {
    if (row.cardId) have.add(`${row.cardId}:${row.kind}`);
  }

  const rows = await db
    .select({
      id: cards.id,
      title: cards.title,
      remindAt: cards.remindAt,
      dueDate: cards.dueDate,
    })
    .from(cards);

  let created = 0;
  for (const card of rows) {
    if (card.remindAt && !have.has(`${card.id}:reminder`)) {
      await syncCardLinkedEvent({
        cardId: card.id,
        kind: "reminder",
        title: card.title,
        startsAt: card.remindAt,
      });
      created++;
    }
    if (card.dueDate && !have.has(`${card.id}:deadline`)) {
      await syncCardLinkedEvent({
        cardId: card.id,
        kind: "deadline",
        title: card.title,
        startsAt: card.dueDate,
      });
      created++;
    }
  }
  return created;
}
