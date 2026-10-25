import { Hono } from "hono";
import { asc, desc, ne, gte, count, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { cards, events, userPrefs } from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import type { AppEnv } from "../lib/types.js";

/**
 * Cockpit aggregate: one request -> server now, pending task count,
 * a scannable slice of the open kanban, and the next events/reminders.
 */
export const cockpitRoutes = new Hono<AppEnv>();
cockpitRoutes.use("*", requireUserSession);

cockpitRoutes.get("/cockpit", async (c) => {
  const now = new Date();

  const [pendingRow] = await db
    .select({ value: count() })
    .from(cards)
    .where(ne(cards.column, "done"));

  const kanbanRows = await db
    .select({
      id: cards.id,
      title: cards.title,
      column: cards.column,
      priority: cards.priority,
      due_date: cards.dueDate,
      assignee_agent_id: cards.assigneeAgentId,
      created_at: cards.createdAt,
    })
    .from(cards)
    .where(ne(cards.column, "done"))
    .orderBy(desc(cards.priority), asc(cards.dueDate), asc(cards.createdAt))
    .limit(12);

  const eventRows = await db
    .select({
      id: events.id,
      title: events.title,
      starts_at: events.startsAt,
      kind: events.kind,
    })
    .from(events)
    .where(gte(events.startsAt, now))
    .orderBy(asc(events.startsAt))
    .limit(10);

  const user = c.get("user");
  const [prefsRow] = await db
    .select({ prefs: userPrefs.prefs })
    .from(userPrefs)
    .where(eq(userPrefs.userId, user.id));

  return c.json({
    now: now.toISOString(),
    pending_tasks: pendingRow?.value ?? 0,
    kanban_items: kanbanRows,
    upcoming_events: eventRows,
    background_image: prefsRow?.prefs.backgroundImage ?? null,
  });
});
