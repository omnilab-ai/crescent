/**
 * Recurring task templates — the owner-managed series object.
 *
 * A template is created here and NOTHING is put on the board. The sweep in
 * lib/recurringSweep.ts turns each `next_at` into one ordinary card at its
 * scheduled instant. That split is the whole point of the rewrite: a card is
 * never the template, editing a card never touches the series, and deleting an
 * occurrence never cancels or shifts the next one.
 *
 * `starts_at` is computed from the rule and the current time. It is not in any
 * request schema — a caller cannot choose it even if it sends the field.
 */
import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { asc, eq, inArray } from "drizzle-orm";
import { db } from "../db/index.js";
import {
  agents,
  boards,
  boardStatuses,
  cards,
  recurringTasks,
  REPEAT_RULES,
  type RepeatRule,
} from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import { logActivity } from "../lib/activity.js";
import { firstOccurrence, isPastUntil, toRuleCalendar } from "../lib/recurrence.js";
import { materialiseDueRecurringTasks } from "../lib/recurringSweep.js";
import { deleteLinksFor } from "./links.js";
import type { AppEnv } from "../lib/types.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TAGS = 30;
const MAX_TAG_LENGTH = 40;
const MAX_PRIORITY_INDEX = 7;

/** Trim, dedupe, cap length and count. Same rules as cards.tags. */
function normalizeTags(raw: string[] | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const value of raw) {
    const tag = value.trim().slice(0, MAX_TAG_LENGTH).trim();
    // Case-insensitive: keep the first spelling, drop "Urgent" after "urgent".
    if (!tag || out.some((existing) => existing.toLowerCase() === tag.toLowerCase())) continue;
    out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

function normalizeIds(values: string[] | undefined): string[] {
  if (!values) return [];
  const out: string[] = [];
  for (const value of values) {
    if (!out.includes(value)) out.push(value);
  }
  return out;
}

const scheduleFields = {
  rule: z.enum(REPEAT_RULES).refine((rule) => rule !== "none", {
    message: "A recurring template needs a real repeat rule.",
  }),
  interval: z.number().int().min(1).max(365).optional(),
  weekday: z.number().int().min(0).max(6).nullable().optional(),
  occurrence: z.number().int().min(-1).max(5).nullable().optional(),
  atMinutes: z.number().int().min(0).max(1439).optional(),
  dayOfMonth: z.number().int().min(1).max(31).nullable().optional(),
  monthOfYear: z.number().int().min(1).max(12).nullable().optional(),
  /** Exact end instant; the editor sends the end of the picked HKT day. */
  until: z.string().datetime({ offset: true }).nullable().optional(),
};

const createTemplateSchema = z.object({
  boardId: z.string().uuid(),
  title: z.string().trim().min(1).max(300),
  description: z.string().max(10000).nullable().optional(),
  column: z.string().trim().min(1).max(80),
  priority: z.number().int().min(0).max(MAX_PRIORITY_INDEX).optional(),
  tags: z.array(z.string().max(200)).max(200).optional(),
  assignees: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
  ...scheduleFields,
});

const updateTemplateSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  description: z.string().max(10000).nullable().optional(),
  column: z.string().trim().min(1).max(80).optional(),
  priority: z.number().int().min(0).max(MAX_PRIORITY_INDEX).optional(),
  tags: z.array(z.string().max(200)).max(200).optional(),
  assignees: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
  ...scheduleFields,
  rule: scheduleFields.rule.optional(),
  paused: z.boolean().optional(),
});

type TemplateRow = typeof recurringTasks.$inferSelect;

function publicTemplate(row: TemplateRow) {
  return {
    id: row.id,
    boardId: row.boardId,
    title: row.title,
    description: row.description,
    column: row.column,
    priority: row.priority,
    tags: row.tags ?? [],
    assignees: row.assignees ?? [],
    rule: row.rule,
    interval: row.interval,
    weekday: row.weekday,
    occurrence: row.occurrence,
    atMinutes: row.atMinutes,
    dayOfMonth: row.dayOfMonth,
    monthOfYear: row.monthOfYear,
    until: row.until,
    startsAt: row.startsAt,
    nextAt: row.nextAt,
    paused: row.paused,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function logUser(c: Context<AppEnv>, action: "create" | "update" | "delete", detail: string): void {
  const user = c.get("user");
  if (!user) return;
  logActivity({ actorType: "user", userId: user.id, section: "kanban", action, detail });
}

async function boardStatusKeys(boardId: string): Promise<string[]> {
  const rows = await db
    .select({ columnKey: boardStatuses.columnKey })
    .from(boardStatuses)
    .where(eq(boardStatuses.boardId, boardId))
    .orderBy(asc(boardStatuses.position));
  return rows.map((row) => row.columnKey);
}

/** Every non-"user" assignee must be a real agent id. */
async function validAssignees(raw: string[] | undefined): Promise<{ ok: true; ids: string[] } | { ok: false }> {
  const ids = normalizeIds(raw);
  const agentIds = ids.filter((id) => id !== "user");
  if (agentIds.some((id) => !UUID_PATTERN.test(id))) return { ok: false };
  if (!agentIds.length) return { ok: true, ids };
  const rows = await db.select({ id: agents.id }).from(agents).where(inArray(agents.id, agentIds));
  const found = new Set(rows.map((row) => row.id));
  if (agentIds.some((id) => !found.has(id))) return { ok: false };
  return { ok: true, ids };
}

/**
 * The four rule parts that make sense for the chosen rule, on the Hong Kong
 * calendar. Weekly needs a weekday (falling back to today's HKT weekday);
 * monthly needs a day of month; yearly needs a month and a day;
 * monthly-weekday needs a weekday and an ordinal. Everything outside a rule's
 * shape is stored null so a stale value can never leak into the next rule.
 */
function normalizeSchedule(
  rule: RepeatRule,
  weekday: number | null | undefined,
  occurrence: number | null | undefined,
  dayOfMonth: number | null | undefined,
  monthOfYear: number | null | undefined,
  now: Date
): {
  weekday: number | null;
  occurrence: number | null;
  dayOfMonth: number | null;
  monthOfYear: number | null;
} {
  const current = toRuleCalendar(now);
  const dowHkt = current.getUTCDay();
  const dayHkt = current.getUTCDate();
  const monthHkt = current.getUTCMonth() + 1;

  if (rule === "monthly-weekday") {
    return {
      weekday: weekday ?? dowHkt,
      occurrence: occurrence && occurrence !== 0 ? occurrence : 1,
      dayOfMonth: null,
      monthOfYear: null,
    };
  }
  if (rule === "weekly") {
    return {
      weekday: weekday ?? dowHkt,
      occurrence: null,
      dayOfMonth: null,
      monthOfYear: null,
    };
  }
  if (rule === "monthly") {
    return {
      weekday: null,
      occurrence: null,
      dayOfMonth: dayOfMonth ?? dayHkt,
      monthOfYear: null,
    };
  }
  if (rule === "yearly") {
    return {
      weekday: null,
      occurrence: null,
      dayOfMonth: dayOfMonth ?? dayHkt,
      monthOfYear: monthOfYear ?? monthHkt,
    };
  }
  return { weekday: null, occurrence: null, dayOfMonth: null, monthOfYear: null };
}

export const recurringRoutes = new Hono<AppEnv>();

recurringRoutes.use("*", requireUserSession);

/** List templates. The manager passes ?boardId=; omitting it lists every board. */
recurringRoutes.get("/recurring-tasks", async (c) => {
  const boardId = c.req.query("boardId");
  if (boardId && !UUID_PATTERN.test(boardId)) {
    return c.json({ error: "invalid_board", message: "boardId must be a uuid." }, 400);
  }
  const rows = boardId
    ? await db
        .select()
        .from(recurringTasks)
        .where(eq(recurringTasks.boardId, boardId))
        .orderBy(asc(recurringTasks.createdAt))
    : await db.select().from(recurringTasks).orderBy(asc(recurringTasks.createdAt));
  return c.json({ tasks: rows.map(publicTemplate) });
});

/** Create a template. Deliberately creates NO card. */
recurringRoutes.post("/recurring-tasks", async (c) => {
  const parsed = createTemplateSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json(
      { error: "invalid_body", message: "Invalid recurring task payload.", issues: parsed.error.issues },
      400
    );
  }
  const body = parsed.data;
  const [board] = await db.select({ id: boards.id }).from(boards).where(eq(boards.id, body.boardId));
  if (!board) return c.json({ error: "not_found", message: "No board with that id." }, 404);

  const keys = await boardStatusKeys(body.boardId);
  if (!keys.includes(body.column)) {
    return c.json(
      { error: "invalid_column", message: `Unknown state. Valid keys: ${keys.join(", ")}` },
      400
    );
  }
  const assignees = await validAssignees(body.assignees);
  if (!assignees.ok) {
    return c.json(
      { error: "invalid_assignee", message: 'Assignees must be "user" or agent ids.' },
      400
    );
  }

  const now = new Date();
  const rule = body.rule as RepeatRule;
  const interval = body.interval ?? 1;
  const atMinutes = body.atMinutes ?? 540;
  const schedule = normalizeSchedule(
    rule,
    body.weekday,
    body.occurrence,
    body.dayOfMonth,
    body.monthOfYear,
    now
  );
  const until = body.until ? new Date(body.until) : null;
  const startsAt = firstOccurrence(
    now,
    rule,
    interval,
    schedule.weekday,
    schedule.occurrence,
    schedule.dayOfMonth,
    schedule.monthOfYear,
    atMinutes
  );
  if (isPastUntil(startsAt, until)) {
    return c.json(
      { error: "invalid_until", message: "The series has no occurrence before that end date." },
      400
    );
  }

  const [created] = await db
    .insert(recurringTasks)
    .values({
      boardId: body.boardId,
      title: body.title,
      description: body.description ?? null,
      column: body.column,
      priority: body.priority ?? 0,
      tags: normalizeTags(body.tags),
      assignees: assignees.ids,
      rule,
      interval,
      weekday: schedule.weekday,
      occurrence: schedule.occurrence,
      atMinutes,
      dayOfMonth: schedule.dayOfMonth,
      monthOfYear: schedule.monthOfYear,
      until,
      // Computed, never taken from the request body.
      startsAt,
      nextAt: startsAt,
      paused: false,
    })
    .returning();

  logUser(c, "create", `recurring task "${created.title}"`);
  return c.json({ task: publicTemplate(created) }, 201);
});

/** Edit a template. Schedule edits recompute the next occurrence; cards are untouched. */
recurringRoutes.patch("/recurring-tasks/:taskId", async (c) => {
  const taskId = c.req.param("taskId");
  if (!UUID_PATTERN.test(taskId)) {
    return c.json({ error: "not_found", message: "No recurring task with that id." }, 404);
  }
  const [existing] = await db.select().from(recurringTasks).where(eq(recurringTasks.id, taskId));
  if (!existing) {
    return c.json({ error: "not_found", message: "No recurring task with that id." }, 404);
  }
  const parsed = updateTemplateSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json(
      { error: "invalid_body", message: "Invalid recurring task payload.", issues: parsed.error.issues },
      400
    );
  }
  const body = parsed.data;

  if (body.column !== undefined) {
    const keys = await boardStatusKeys(existing.boardId);
    if (!keys.includes(body.column)) {
      return c.json(
        { error: "invalid_column", message: `Unknown state. Valid keys: ${keys.join(", ")}` },
        400
      );
    }
  }

  const patch: Partial<typeof recurringTasks.$inferInsert> = { updatedAt: new Date() };
  if (body.title !== undefined) patch.title = body.title;
  if (body.description !== undefined) patch.description = body.description;
  if (body.column !== undefined) patch.column = body.column;
  if (body.priority !== undefined) patch.priority = body.priority;
  if (body.tags !== undefined) patch.tags = normalizeTags(body.tags);
  if (body.assignees !== undefined) {
    const assignees = await validAssignees(body.assignees);
    if (!assignees.ok) {
      return c.json(
        { error: "invalid_assignee", message: 'Assignees must be "user" or agent ids.' },
        400
      );
    }
    patch.assignees = assignees.ids;
  }

  const scheduleTouched =
    body.rule !== undefined ||
    body.interval !== undefined ||
    body.weekday !== undefined ||
    body.occurrence !== undefined ||
    body.atMinutes !== undefined ||
    body.dayOfMonth !== undefined ||
    body.monthOfYear !== undefined ||
    body.until !== undefined;

  const now = new Date();
  const rule = (body.rule ?? existing.rule) as RepeatRule;
  const interval = body.interval ?? existing.interval;
  const atMinutes = body.atMinutes ?? existing.atMinutes;
  const until = body.until !== undefined ? (body.until ? new Date(body.until) : null) : existing.until;
  const schedule = normalizeSchedule(
    rule,
    body.weekday !== undefined ? body.weekday : existing.weekday,
    body.occurrence !== undefined ? body.occurrence : existing.occurrence,
    body.dayOfMonth !== undefined ? body.dayOfMonth : existing.dayOfMonth,
    body.monthOfYear !== undefined ? body.monthOfYear : existing.monthOfYear,
    now
  );

  if (scheduleTouched) {
    const next = firstOccurrence(
      now,
      rule,
      interval,
      schedule.weekday,
      schedule.occurrence,
      schedule.dayOfMonth,
      schedule.monthOfYear,
      atMinutes
    );
    if (isPastUntil(next, until)) {
      return c.json(
        { error: "invalid_until", message: "The series has no occurrence before that end date." },
        400
      );
    }
    patch.rule = rule;
    patch.interval = interval;
    patch.weekday = schedule.weekday;
    patch.occurrence = schedule.occurrence;
    patch.atMinutes = atMinutes;
    patch.dayOfMonth = schedule.dayOfMonth;
    patch.monthOfYear = schedule.monthOfYear;
    patch.until = until;
    patch.startsAt = next;
    patch.nextAt = next;
  } else if (body.paused === false && existing.paused) {
    // Resume: continue from the next future occurrence instead of dumping the
    // whole paused backlog onto the board one minute at a time.
    const next = firstOccurrence(
      now,
      rule,
      interval,
      schedule.weekday,
      schedule.occurrence,
      schedule.dayOfMonth,
      schedule.monthOfYear,
      atMinutes
    );
    if (isPastUntil(next, until)) {
      return c.json(
        { error: "series_ended", message: "This series has already passed its end date." },
        400
      );
    }
    patch.nextAt = next;
  }

  if (body.paused !== undefined) patch.paused = body.paused;

  const [updated] = await db
    .update(recurringTasks)
    .set(patch)
    .where(eq(recurringTasks.id, taskId))
    .returning();
  logUser(c, "update", `recurring task "${updated.title}"`);
  return c.json({ task: publicTemplate(updated) });
});

/**
 * Delete a template. `?occurrences=keep` (default) leaves every materialised
 * card on the board, detached (FK SET NULL); `remove` deletes those cards too.
 */
recurringRoutes.delete("/recurring-tasks/:taskId", async (c) => {
  const taskId = c.req.param("taskId");
  if (!UUID_PATTERN.test(taskId)) {
    return c.json({ error: "not_found", message: "No recurring task with that id." }, 404);
  }
  const [existing] = await db.select().from(recurringTasks).where(eq(recurringTasks.id, taskId));
  if (!existing) {
    return c.json({ error: "not_found", message: "No recurring task with that id." }, 404);
  }
  const mode = c.req.query("occurrences") ?? "keep";
  if (mode !== "keep" && mode !== "remove") {
    return c.json(
      { error: "invalid_occurrences", message: 'occurrences must be "keep" or "remove".' },
      400
    );
  }

  let removedCards = 0;
  if (mode === "remove") {
    const rows = await db
      .select({ id: cards.id })
      .from(cards)
      .where(eq(cards.recurringId, taskId));
    for (const row of rows) await deleteLinksFor("card", row.id);
    const deleted = await db
      .delete(cards)
      .where(eq(cards.recurringId, taskId))
      .returning({ id: cards.id });
    removedCards = deleted.length;
    if (removedCards) {
      // Scrub the dead ids out of any sibling's blockedBy, exactly as a normal
      // card delete does.
      const ids = new Set(deleted.map((row) => row.id));
      const siblings = await db
        .select({ id: cards.id, blockedBy: cards.blockedBy })
        .from(cards)
        .where(eq(cards.boardId, existing.boardId));
      for (const sibling of siblings) {
        const blockers = sibling.blockedBy ?? [];
        if (!blockers.some((id) => ids.has(id))) continue;
        await db
          .update(cards)
          .set({ blockedBy: blockers.filter((id) => !ids.has(id)) })
          .where(eq(cards.id, sibling.id));
      }
    }
  }

  await db.delete(recurringTasks).where(eq(recurringTasks.id, taskId));
  logUser(c, "delete", `recurring task "${existing.title}"`);
  return c.json({ deleted: true, id: taskId, occurrencesRemoved: removedCards });
});

/**
 * Manual materialiser trigger. The 60-second interval is the normal path; this
 * exists so an operator (or a test) can prove a due occurrence lands now. It is
 * the same function as the sweep, so the two cannot disagree.
 */
recurringRoutes.post("/recurring-tasks/run", async (c) => {
  const created = await materialiseDueRecurringTasks();
  return c.json({ created });
});
