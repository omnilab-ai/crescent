import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";
import { and, asc, eq, gte, isNull, lte, ne, or } from "drizzle-orm";
import { db } from "../db/index.js";
import {
  cards,
  events,
  userPrefs,
  EVENT_KINDS,
  REPEAT_RULES,
  type RepeatRule,
} from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import { requireAgentScope } from "../middleware/agent.js";
import { logActivity } from "../lib/activity.js";
import { deleteLinksFor } from "./links.js";
import { personalSpaceId } from "../lib/spaces.js";
import { TASK_FIELD_BY_KIND } from "../lib/cardEvents.js";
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
  /**
   * Preferred way for agents (and the labelled-colour UI) to colour an event:
   * name a label from the owner's palette ("exam", "important occasions")
   * instead of a hex. Resolution happens in the handler against prefs.eventColors
   * — see resolveColorLabel below for why that lives server-side.
   * Wins over `color` when both are sent; "" means "no colour".
   */
  colorLabel: z.string().max(200).optional(),
  /**
   * IANA zone the event is anchored in (e.g. "Asia/Hong_Kong"). Free text on
   * purpose: the frontend offers the full Intl.supportedValuesOf('timeZone')
   * list, so the server doesn't hardcode a zone table — it only checks shape.
   */
  timezone: z
    .string()
    .trim()
    .max(64)
    .regex(/^[A-Za-z0-9_+\-/ ]+$/, "must look like an IANA zone (e.g. Asia/Hong_Kong)")
    .optional()
    .nullable(),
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
  /** Same contract as create: palette label, wins over `color`, "" clears. */
  colorLabel: z.string().max(200).optional(),
  /** Same contract as create: free-text IANA zone, shape-checked only. */
  timezone: z
    .string()
    .trim()
    .max(64)
    .regex(/^[A-Za-z0-9_+\-/ ]+$/, "must look like an IANA zone (e.g. Asia/Hong_Kong)")
    .optional()
    .nullable(),
});

const eventIdSchema = z.string().uuid();

/**
 * The owner's labelled colour palette, stored under the `eventColors` key of
 * the user_prefs jsonb bag: [{ id, label, color }]. The human defines the
 * mapping in the UI ("exam" -> #d33); agents read it and apply it by label.
 *
 * WHY THIS LIVES SERVER-SIDE: the point of the feature is that the owner's
 * palette never gets hard-coded into a prompt. An agent writes
 * `colorLabel: "exam"` on create/update and the server resolves that to the
 * owner's current hex, so the owner can re-colour "exam" any time without the
 * agent knowing or caring — the label is the stable contract, the hex is
 * private account data resolved at write time.
 *
 * The bag is user-editable UI state, so every read here is defensive: a
 * missing key, a wrong shape, or a malformed entry degrades to an empty
 * palette (no colours, labels unresolvable) rather than ever throwing.
 */
const paletteEntrySchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().trim().min(1).max(100),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/i),
});

export type EventColorEntry = z.infer<typeof paletteEntrySchema>;

/** Malformed prefs degrade to [] — a bad `eventColors` must never 500 a write. */
function parsePalette(raw: unknown): EventColorEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: EventColorEntry[] = [];
  for (const item of raw) {
    const parsed = paletteEntrySchema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

/** Caller's palette, deterministically sorted by label (id breaks ties). */
async function readEventColors(userId: string | null | undefined): Promise<EventColorEntry[]> {
  if (!userId) return [];
  const rows = await db
    .select({ prefs: userPrefs.prefs })
    .from(userPrefs)
    .where(eq(userPrefs.userId, userId));
  const bag = rows[0]?.prefs as unknown;
  const raw =
    bag && typeof bag === "object" && !Array.isArray(bag)
      ? (bag as Record<string, unknown>).eventColors
      : undefined;
  return parsePalette(raw).sort(
    (a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id)
  );
}

/**
 * Resolve a caller-supplied label against the palette (case-insensitive,
 * trimmed). Returns { color: hex } on a match, { color: null } for "no
 * colour" (""), or null when nothing matches — the caller turns null into a
 * 422 that lists the valid labels so the agent can self-correct on the next
 * call. `colorLabel` beats a bare `color` hex when both are sent: a label is
 * the caller's intent ("this is an exam"), a hex is a fallback for palettes
 * that don't apply.
 */
function resolveColorLabel(
  palette: EventColorEntry[],
  rawLabel: string
): { color: string | null } | null {
  const label = rawLabel.trim().toLowerCase();
  if (!label) return { color: null };
  const hit = palette.find((e) => e.label.toLowerCase() === label);
  return hit ? { color: hit.color } : null;
}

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
  timezone: string | null;
  spaceId: string | null;
  cardId: string | null;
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
    timezone: event.timezone,
    spaceId: event.spaceId,
    cardId: event.cardId,
  };
}

/** Reminder and deadline events carry exactly one instant: `starts_at`. */
function isSingleInstantKind(kind: (typeof EVENT_KINDS)[number]): boolean {
  return kind === "reminder" || kind === "deadline";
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

  /**
   * The owner's labelled colour palette, sorted by label so an agent's dump of
   * it is stable across calls. Mounted on both /api/user and /api/agent via the
   * shared builder: same guard pattern as the rest of the file (session user or
   * calendar-read bearer token). This is the discovery half of labelled
   * colours — the agent reads labels here, then applies one by sending
   * `colorLabel` on create/update; the hex itself is resolved server-side.
   */
  r.get("/event-colors", guard("read"), async (c) => {
    // Agents authenticate as an agent row, not a user row: their palette is
    // the owning human's (ownerId is null only for keys predating that column,
    // which simply have no palette to read).
    const userId = auth === "user" ? c.get("user")?.id : c.get("agent")?.ownerId;
    return c.json({ colors: await readEventColors(userId) });
  });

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
    /**
     * Colour: a `colorLabel` (agent-friendly, resolved against the palette)
     * wins over a bare `color` hex when both are sent — see resolveColorLabel.
     * No palette match is a 422 that echoes the valid labels, so an agent can
     * self-correct on the next call instead of guessing silently. An empty
     * colorLabel means "no colour" (null).
     */
    let color = body.color ?? null;
    if (body.colorLabel !== undefined) {
      const palette = await readEventColors(c.get("user")?.id ?? c.get("agent")?.ownerId);
      const resolved = resolveColorLabel(palette, body.colorLabel);
      if (!resolved) {
        return c.json(
          {
            error: "unknown_color_label",
            message: `No palette entry labelled "${body.colorLabel}". Use one of the valid labels below, or send a hex "color" instead.`,
            colorLabel: body.colorLabel,
            validLabels: palette.map((e) => e.label),
          },
          422
        );
      }
      color = resolved.color;
    }
    // File the event under the creator's personal space (agents have none).
    const spaceId = await personalSpaceId(c.get("user")?.id);
    const [event] = await db
      .insert(events)
      .values({
        title: body.title,
        startsAt: new Date(body.startsAt),
        kind: body.kind,
        notes: body.notes ?? null,
        // A reminder/deadline is a single instant; a client-supplied end is
        // ignored rather than stored as a second, contradictory timestamp.
        endsAt: isSingleInstantKind(body.kind)
          ? null
          : body.endsAt
            ? new Date(body.endsAt)
            : null,
        allDay: body.allDay ?? false,
        repeat: body.repeat ?? "none",
        repeatWeekday: body.repeatWeekday ?? null,
        repeatOccurrence: body.repeatOccurrence ?? null,
        repeatUntil: body.repeatUntil ? new Date(body.repeatUntil) : null,
        excludedDates: body.excludedDates ?? [],
        color,
        timezone: body.timezone ?? null,
        spaceId,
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
    // Reminder/deadline: force the single timestamp even on a partial PATCH
    // (e.g. a title-only edit) and ignore any client-supplied end. Switching
    // away from those kinds honours `endsAt` as usual.
    if (isSingleInstantKind(parsed.data.kind ?? existing.kind)) {
      patch.endsAt = null;
    } else if (parsed.data.endsAt !== undefined) {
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
    // Same colour rules as create: `colorLabel` resolves against the palette
    // and wins over `color`; unknown label -> 422 with the valid labels.
    if (parsed.data.colorLabel !== undefined) {
      const palette = await readEventColors(c.get("user")?.id ?? c.get("agent")?.ownerId);
      const resolved = resolveColorLabel(palette, parsed.data.colorLabel);
      if (!resolved) {
        return c.json(
          {
            error: "unknown_color_label",
            message: `No palette entry labelled "${parsed.data.colorLabel}". Use one of the valid labels below, or send a hex "color" instead.`,
            colorLabel: parsed.data.colorLabel,
            validLabels: palette.map((e) => e.label),
          },
          422
        );
      }
      patch.color = resolved.color;
    } else if (parsed.data.color !== undefined) {
      patch.color = parsed.data.color;
    }
    if (parsed.data.timezone !== undefined) {
      patch.timezone = parsed.data.timezone;
    }

    const [event] = await db.update(events).set(patch).where(eq(events.id, id)).returning();
    /**
     * The link is two-way: moving a card-linked reminder/deadline on the
     * calendar has to move the card field it mirrors, or the two surfaces
     * disagree (QA: PATCH startsAt 08:00Z -> 15:00Z, card stayed 08:00Z).
     * Only a time change writes back — a title/colour/notes edit leaves the
     * card alone. Both kinds carry exactly one instant, so the full new
     * `starts_at` lands in the card's own timestamptz column (`remind_at` for
     * a reminder, `due_date` for a deadline — TASK_FIELD_BY_KIND, the same
     * mapping the delete handler clears with) and the event's `ends_at` stays
     * null, matching what syncCardLinkedEvent writes in the card->event
     * direction.
     */
    if (
      patch.startsAt !== undefined &&
      event.cardId &&
      (event.kind === "reminder" || event.kind === "deadline")
    ) {
      const taskField = TASK_FIELD_BY_KIND[event.kind];
      await db
        .update(cards)
        .set(taskField === "remind_at" ? { remindAt: event.startsAt } : { dueDate: event.startsAt })
        .where(eq(cards.id, event.cardId));
    }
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
      .returning({
        id: events.id,
        title: events.title,
        cardId: events.cardId,
        kind: events.kind,
      });
    if (!deleted.length) {
      return c.json({ error: "not_found", message: "No event with that id." }, 404);
    }
    // Deleting the event that mirrors a card field clears that field, so the
    // card cannot keep showing a reminder/deadline whose calendar row is gone.
    // `clearedTaskField` tells the caller exactly what changed.
    let clearedTaskField: "remind_at" | "due_date" | null = null;
    const row = deleted[0];
    if (row.cardId && (row.kind === "reminder" || row.kind === "deadline")) {
      clearedTaskField = TASK_FIELD_BY_KIND[row.kind];
      await db
        .update(cards)
        .set(
          clearedTaskField === "remind_at" ? { remindAt: null } : { dueDate: null }
        )
        .where(eq(cards.id, row.cardId));
    }
    // A recurring series is a single row, so deleting it also removes the
    // links every occurrence inherited from it.
    await deleteLinksFor("event", id);
    logCalendar(c, "delete", `event "${deleted[0].title}"`);
    return c.json({ deleted: true, id, clearedTaskField });
  });

  return r;
}

/** User-session event CRUD: GET/POST /events, PATCH/DELETE /events/:id. */
export const eventRoutes = eventRoutesFor("user");
/** Agent-scoped calendar CRUD (bearer token + "calendar" scope). */
export const agentEventRoutes = eventRoutesFor("agent");
