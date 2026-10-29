/**
 * Comms feed (the "Messages" pop-up, repurposed).
 *
 * Two sources, one list:
 *
 * 1. STORED rows (`notifications`): things that happened to this user — a
 *    friend request, a friend accepting, an agent key being created or
 *    re-activated. Written by lib/notify.ts from the routes that do the action.
 * 2. DERIVED rows, computed at read time from the user's own personal space:
 *    cards due today/tomorrow and events starting within the next 48h. There is
 *    deliberately no cron and no row: a derived item cannot go stale, cannot be
 *    double-sent, and disappears on its own when the due date passes or the
 *    card is marked done. They carry a stable synthetic id
 *    (`derived:card:<uuid>` / `derived:event:<uuid>`) and `derived: true`.
 *
 * `read` is only meaningful for stored rows: a derived item's lifetime is the
 * data itself, so it reports `read: true` (nothing to dismiss, and it never
 * inflates the badge — `unread` counts stored unread rows only).
 *
 * Everything below is scoped to the session user: a stored row is theirs by
 * user_id; a derived row comes from the space they own, plus rows whose
 * `space_id` is still NULL because they predate spaces (see `scope` below).
 */
import { Hono } from "hono";
import { and, desc, eq, isNull, notInArray, or, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { z } from "zod";
import { db } from "../db/index.js";
import { boards, cards, events, notifications, spaces, users } from "../db/schema.js";
import type { NotificationKind } from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import { displayName } from "../lib/displayName.js";
import { loadClosedStatusKeys } from "../lib/statuses.js";
import type { AppEnv } from "../lib/types.js";

/** Cap on the merged feed; a pop-up never renders more than this. */
const FEED_LIMIT = 50;

/** Prefix of a synthetic id. Never collides with a uuid (hex has no ':'). */
const DERIVED_PREFIX = "derived:";

export type FeedItem = {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string | null;
  link: string | null;
  /** Sort key + what the row shows: created_at, due date or start instant. */
  at: string;
  read: boolean;
  derived: boolean;
  /** Display name of the user who caused it, when that is a person. */
  actorName?: string;
};

const idSchema = z.string().uuid();

/** The signed-in user's personal space id, without creating one (read-only). */
async function personalSpaceId(userId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: spaces.id })
    .from(spaces)
    .where(and(eq(spaces.ownerId, userId), eq(spaces.kind, "personal")))
    .limit(1);
  return row?.id ?? null;
}

export const notificationRoutes = new Hono<AppEnv>();

notificationRoutes.use("*", requireUserSession);

/**
 * GET /notifications
 * -> { items: FeedItem[] (newest first, max 50), unread: number }
 *
 * `unread` counts unread STORED rows; derived items are excluded because they
 * cannot be marked read (see the header note).
 */
notificationRoutes.get("/notifications", async (c) => {
  const me = c.get("user").id;

  // --- stored rows, with the actor's display name joined in ------------------
  const storedRows = await db
    .select({
      id: notifications.id,
      kind: notifications.kind,
      title: notifications.title,
      body: notifications.body,
      link: notifications.link,
      readAt: notifications.readAt,
      createdAt: notifications.createdAt,
      actorEmail: users.email,
      actorFirstName: users.firstName,
      actorMiddleName: users.middleName,
      actorLastName: users.lastName,
    })
    .from(notifications)
    .leftJoin(users, eq(users.id, notifications.actorId))
    .where(eq(notifications.userId, me))
    .orderBy(desc(notifications.createdAt))
    .limit(FEED_LIMIT);

  const items: FeedItem[] = storedRows.map((row) => {
    const item: FeedItem = {
      id: row.id,
      kind: row.kind,
      title: row.title,
      body: row.body,
      link: row.link,
      at: row.createdAt.toISOString(),
      read: row.readAt !== null,
      derived: false,
    };
    // LEFT JOIN: actorEmail is null when the actor row is gone (SET NULL).
    if (row.actorEmail) {
      item.actorName = displayName({
        email: row.actorEmail,
        firstName: row.actorFirstName,
        middleName: row.actorMiddleName,
        lastName: row.actorLastName,
      });
    }
    return item;
  });

  // --- derived rows from the user's own space -------------------------------
  const spaceId = await personalSpaceId(me);

  /**
   * Ownership predicate for one derived source.
   *
   * `space_id = <my personal space>` picks up correctly filed rows. Rows that
   * predate spaces still carry `space_id IS NULL`, and neither `boards` nor
   * `events` has an owner/created_by column, so they cannot be attributed to a
   * user here. They are included unconditionally — and that leaks nothing new:
   * GET /kanban/boards and GET /events already return those same rows to every
   * signed-in user, so a NULL row is instance-wide visible in the app anyway.
   * Without this arm a real, still-open task due today (in a legacy board) is
   * invisible in Comms, which is the bug this predicate fixes.
   *
   * When the user has no personal space yet, the NULL arm alone is the whole
   * predicate: their legacy data is exactly the data they must not lose.
   */
  const scope = (column: AnyPgColumn) =>
    spaceId ? or(eq(column, spaceId), isNull(column)) : isNull(column);

  // Cards due today or tomorrow. date_trunc('day', now()) is the server's
  // local midnight, i.e. the same clock the kanban "Due" column renders with.
  // Finished work is skipped: a card in a closed state (an archive timer on,
  // or the board's completion state) is not a reminder, whatever its column
  // happens to be called.
  const closedKeys = await loadClosedStatusKeys();
  const dueCards = await db
    .select({ id: cards.id, title: cards.title, dueDate: cards.dueDate })
    .from(cards)
    .innerJoin(boards, eq(boards.id, cards.boardId))
    .where(
      and(
        scope(boards.spaceId),
        isNull(cards.archivedAt),
        notInArray(cards.column, closedKeys),
        sql`${cards.dueDate} >= date_trunc('day', now())`,
        sql`${cards.dueDate} < date_trunc('day', now()) + interval '2 days'`
      )
    )
    .orderBy(cards.dueDate)
    .limit(FEED_LIMIT);

  for (const card of dueCards) {
    if (!card.dueDate) continue;
    items.push({
      id: `${DERIVED_PREFIX}card:${card.id}`,
      kind: "task_due",
      title: card.title,
      body: null,
      link: "/kanban",
      at: card.dueDate.toISOString(),
      read: true,
      derived: true,
    });
  }

  // Events starting in the next 48h (already-started ones are not "soon").
  const soonEvents = await db
    .select({ id: events.id, title: events.title, startsAt: events.startsAt })
    .from(events)
    .where(
      and(
        scope(events.spaceId),
        sql`${events.startsAt} >= now()`,
        sql`${events.startsAt} < now() + interval '48 hours'`
      )
    )
    .orderBy(events.startsAt)
    .limit(FEED_LIMIT);

  for (const event of soonEvents) {
    items.push({
      id: `${DERIVED_PREFIX}event:${event.id}`,
      kind: "event_soon",
      title: event.title,
      body: null,
      link: "/calendar",
      at: event.startsAt.toISOString(),
      read: true,
      derived: true,
    });
  }

  items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));

  const [{ unread }] = await db
    .select({ unread: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(eq(notifications.userId, me), isNull(notifications.readAt)));

  return c.json({ items: items.slice(0, FEED_LIMIT), unread });
});

/**
 * POST /notifications/:id/read -> { ok: true }
 *
 * Derived ids are accepted and ignored: the row they stand for has no read
 * state, and the item leaves the feed when its own window closes.
 * 404 unknown, 403 not the owner. Re-reading an already-read row is a no-op
 * that still answers ok, so a retried request is harmless.
 */
notificationRoutes.post("/notifications/:id/read", async (c) => {
  const me = c.get("user").id;
  const raw = c.req.param("id");

  if (raw.startsWith(DERIVED_PREFIX)) {
    return c.json({ ok: true });
  }

  const parsed = idSchema.safeParse(raw);
  if (!parsed.success) {
    return c.json({ error: "invalid_id", message: "Notification id must be a uuid." }, 400);
  }

  const [row] = await db
    .select({ id: notifications.id, userId: notifications.userId, readAt: notifications.readAt })
    .from(notifications)
    .where(eq(notifications.id, parsed.data));

  if (!row) {
    return c.json({ error: "not_found", message: "No notification with that id." }, 404);
  }
  if (row.userId !== me) {
    return c.json({ error: "forbidden", message: "That notification is not yours." }, 403);
  }

  if (row.readAt === null) {
    await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.id, row.id), eq(notifications.userId, me)));
  }

  return c.json({ ok: true });
});

/**
 * POST /notifications/read-all -> { ok: true, updated: n }
 * Clears the stored feed only; derived items are not rows to update.
 */
notificationRoutes.post("/notifications/read-all", async (c) => {
  const me = c.get("user").id;

  const updated = await db
    .update(notifications)
    .set({ readAt: new Date() })
    .where(and(eq(notifications.userId, me), isNull(notifications.readAt)))
    .returning({ id: notifications.id });

  return c.json({ ok: true, updated: updated.length });
});
