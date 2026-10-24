import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";
import { and, asc, eq, gte, isNull, lte, ne, or } from "drizzle-orm";
import { db } from "../db/index.js";
import { events, EVENT_KINDS, REPEAT_RULES, type RepeatRule } from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import { requireAgentScope } from "../middleware/agent.js";
import { logActivity } from "../lib/activity.js";
import { deleteLinksFor } from "./links.js";
import type { AppEnv } from "../lib/types.js";

const isoDateTime = z.string().datetime({ offset: true });

const listQuerySchema = z.object({
  from: isoDateTime.optional(),
  to: isoDateTime.optional(),
});

const createEventSchema = z.object({
  title: z.string().trim().min(1).max(300),
  startsAt: isoDateTime,
  kind: z.enum(EVENT_KINDS).default("event"),
  notes: z.string().max(10000).nullable().optional(),
  endsAt: isoDateTime.optional().nullable(),
  allDay: z.boolean().optional(),
  repeat: z.enum(REPEAT_RULES).optional(),
  repeatWeekday: z.number().int().min(0).max(6).optional().nullable(),
  repeatOccurrence: z.number().int().min(-1).max(5).optional().nullable(),
  repeatUntil: isoDateTime.optional().nullable(),
  excludedDates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(1000).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{3,8}$/).optional().nullable(),
});

const updateEventSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  startsAt: isoDateTime.optional(),
  kind: z.enum(EVENT_KINDS).optional(),
  notes: z.string().max(10000).nullable().optional(),
  endsAt: isoDateTime.optional().nullable(),
  allDay: z.boolean().optional(),
  repeat: z.enum(REPEAT_RULES).optional(),
  repeatWeekday: z.number().int().min(0).max(6).optional().nullable(),
  repeatOccurrence: z.number().int().min(-1).max(5).optional().nullable(),
  repeatUntil: isoDateTime.optional().nullable(),
  excludedDates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(1000).optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{3,8}$/).optional().nullable(),
});

const eventIdSchema = z.string().uuid();

function publicEvent(event: {
  id: string;
  title: string;
  startsAt: Date;
  kind: (typeof EVENT_KINDS)[number];
  notes: string | null;
  createdAt: Date;
  endsAt: Date | null;
  allDay: boolean;
  repeat: RepeatRule;
  repeatWeekday: number | null;
  repeatOccurrence: number | null;
  repeatUntil: Date | null;
  excludedDates: string[];
  color: string | null;
}) {
  return {
    id: event.id,
    title: event.title,
    startsAt: event.startsAt,
    kind: event.kind,
    notes: event.notes,
    createdAt: event.createdAt,
    endsAt: event.endsAt,
    allDay: event.allDay,
    repeat: event.repeat,
    repeatWeekday: event.repeatWeekday,
    repeatOccurrence: event.repeatOccurrence,
    repeatUntil: event.repeatUntil,
    excludedDates: event.excludedDates,
    color: event.color,
  };
}

/**
 * Calendar routes shared by /api/user/* (session, full access) and
 * /api/agent/* (bearer token + calendar scope). Same data, different guards.
 */
export function eventRoutesFor(auth: "user" | "agent"): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  const guard = (mode: "read" | "write"): MiddlewareHandler<AppEnv> =>
    auth === "agent" ? requireAgentScope("calendar", mode) : requireUserSession;

  // Activity rows for human writes only: agent writes are already recorded as a
  // single api_call row by requireAgentScope, so logging here would double count.
  function logCalendar(
    c: Context<AppEnv>,
    action: "create" | "update" | "delete",
    detail: string
  ): void {
    if (auth !== "user") return;
    const user = c.get("user");
    if (!user) return;
    logActivity({ actorType: "user", userId: user.id, section: "calendar", action, detail });
  }

  r.get("/events", guard("read"), async (c) => {
    const parsed = listQuerySchema.safeParse({
      from: c.req.query("from") || undefined,
      to: c.req.query("to") || undefined,
    });
    if (!parsed.success) {
      return c.json(
        {
          error: "invalid_query",
          message: "from/to must be ISO datetime strings with an offset.",
          issues: parsed.error.issues,
        },
        400
      );
    }

    const from = parsed.data.from ? new Date(parsed.data.from) : new Date();
    const to = parsed.data.to
      ? new Date(parsed.data.to)
      : new Date(from.getTime() + 30 * 24 * 60 * 60 * 1000);

    /**
     * Rows are returned raw — no server-side occurrence expansion. A recurring
     * series is included when it starts before the window ends and still
     * reaches into it (or never ends). Series that ended before `from` are
     * excluded; `excludedDates` are applied client-side during expansion.
     */
    const where = or(
      and(gte(events.startsAt, from), lte(events.startsAt, to)),
      and(
        ne(events.repeat, "none"),
        lte(events.startsAt, to),
        or(isNull(events.repeatUntil), gte(events.repeatUntil, from))
      )
    );

    const rows = await db
      .select()
      .from(events)
      .where(where)
      .orderBy(asc(events.startsAt));

    return c.json({ events: rows.map(publicEvent) });
  });

  r.post("/events", guard("write"), async (c) => {
    const parsed = createEventSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        {
          error: "invalid_body",
          message: "title and startsAt (ISO datetime) are required.",
          issues: parsed.error.issues,
        },
        400
      );
    }
    const body = parsed.data;
    const [event] = await db
      .insert(events)
      .values({
        title: body.title,
        startsAt: new Date(body.startsAt),
        kind: body.kind,
        notes: body.notes ?? null,
        endsAt: body.endsAt ? new Date(body.endsAt) : null,
        allDay: body.allDay ?? false,
        repeat: body.repeat ?? "none",
        repeatWeekday: body.repeatWeekday ?? null,
        repeatOccurrence: body.repeatOccurrence ?? null,
        repeatUntil: body.repeatUntil ? new Date(body.repeatUntil) : null,
        excludedDates: body.excludedDates ?? [],
        color: body.color ?? null,
      })
      .returning();
    logCalendar(c, "create", `event "${event.title}"`);
    return c.json({ event: publicEvent(event) }, 201);
  });

  r.patch("/events/:id", guard("write"), async (c) => {
    const id = c.req.param("id");
    if (!eventIdSchema.safeParse(id).success) {
      return c.json({ error: "invalid_id", message: "Event id must be a UUID." }, 400);
    }
    const [existing] = await db.select().from(events).where(eq(events.id, id));
    if (!existing) {
      return c.json({ error: "not_found", message: "No event with that id." }, 404);
    }

    const parsed = updateEventSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        { error: "invalid_body", message: "Invalid event payload.", issues: parsed.error.issues },
        400
      );
    }
    const patch: Partial<typeof events.$inferInsert> = {};
    if (parsed.data.title !== undefined) patch.title = parsed.data.title;
    if (parsed.data.startsAt !== undefined) patch.startsAt = new Date(parsed.data.startsAt);
    if (parsed.data.kind !== undefined) patch.kind = parsed.data.kind;
    if (parsed.data.notes !== undefined) patch.notes = parsed.data.notes;
    if (parsed.data.endsAt !== undefined) {
      patch.endsAt = parsed.data.endsAt ? new Date(parsed.data.endsAt) : null;
    }
    if (parsed.data.allDay !== undefined) patch.allDay = parsed.data.allDay;
    if (parsed.data.repeat !== undefined) patch.repeat = parsed.data.repeat;
    if (parsed.data.repeatWeekday !== undefined) {
      patch.repeatWeekday = parsed.data.repeatWeekday;
    }
    if (parsed.data.repeatOccurrence !== undefined) {
      patch.repeatOccurrence = parsed.data.repeatOccurrence;
    }
    if (parsed.data.repeatUntil !== undefined) {
      patch.repeatUntil = parsed.data.repeatUntil ? new Date(parsed.data.repeatUntil) : null;
    }
    if (parsed.data.excludedDates !== undefined) {
      patch.excludedDates = parsed.data.excludedDates;
    }
    if (parsed.data.color !== undefined) patch.color = parsed.data.color;

    const [event] = await db.update(events).set(patch).where(eq(events.id, id)).returning();
    logCalendar(c, "update", `event "${event.title}"`);
    return c.json({ event: publicEvent(event) });
  });

  r.delete("/events/:id", guard("write"), async (c) => {
    const id = c.req.param("id");
    if (!eventIdSchema.safeParse(id).success) {
      return c.json({ error: "invalid_id", message: "Event id must be a UUID." }, 400);
    }
    const deleted = await db
      .delete(events)
      .where(eq(events.id, id))
      .returning({ id: events.id, title: events.title });
    if (!deleted.length) {
      return c.json({ error: "not_found", message: "No event with that id." }, 404);
    }
    // A recurring series is a single row, so deleting it also removes the
    // links every occurrence inherited from it.
    await deleteLinksFor("event", id);
    logCalendar(c, "delete", `event "${deleted[0].title}"`);
    return c.json({ deleted: true, id });
  });

  return r;
}

/** User-session event CRUD: GET/POST /events, PATCH/DELETE /events/:id. */
export const eventRoutes = eventRoutesFor("user");
/** Agent-scoped calendar CRUD (bearer token + "calendar" scope). */
export const agentEventRoutes = eventRoutesFor("agent");
