import { Hono } from "hono";
import { and, asc, desc, ne, gte, lte, lt, or, sql, count, eq, isNull, inArray, notInArray } from "drizzle-orm";
import { db } from "../db/index.js";
import { activityLog, agents, boards, cards, events, messages, pageAttachments, pages, spaces, userPrefs } from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import { loadClosedStatusKeys, loadStatusesByBoard } from "../lib/statuses.js";
import type { AppEnv } from "../lib/types.js";

/**
 * Cockpit aggregate: one request -> everything the Command Deck draws.
 *
 * The page used to fan out to /cockpit, /memos, /agents and /activity. The
 * hero band, stat strip and telemetry widget all need "now"-relative numbers,
 * so they are computed here in one pass and handed over with the server's own
 * clock — the client never has to guess a timezone to build the day buckets.
 */

const TELEMETRY_HOURS = 24;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** "+08:00" for the user's zone at `now` (falls back to UTC). */
function zoneOffsetSuffix(now: Date, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "longOffset",
    }).formatToParts(now);
    const raw = parts.find((p) => p.type === "timeZoneName")?.value ?? "GMT";
    const m = /GMT([+-]\d{2}:\d{2})/.exec(raw);
    return m ? m[1] : "+00:00";
  } catch {
    return "+00:00";
  }
}

/**
 * Midnight-to-midnight for the user's own calendar day.
 * The offset is sampled at `now`; on the two DST switch days a day is 23 or 25
 * hours long, which rounds to the neighbouring hour — acceptable for a
 * "due today" count, and never wrong by more than that one hour.
 */
function localDayBounds(now: Date, timeZone: string): { start: Date; end: Date } {
  let day: string;
  try {
    day = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  } catch {
    day = now.toISOString().slice(0, 10);
  }
  const offset = zoneOffsetSuffix(now, timeZone);
  const start = new Date(`${day}T00:00:00${offset}`);
  const end = new Date(start.getTime() + 24 * HOUR_MS);
  return { start, end };
}

/** A browser's resolved zone, accepted only if Intl recognises it. */
function validZone(zone: string | undefined | null): string | null {
  if (!zone) return null;
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: zone });
    return zone;
  } catch {
    return null;
  }
}

/** "YYYY-MM-DD" for the day `at` falls on in `zone`. */
function dayKeyInZone(at: Date, zone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

export const cockpitRoutes = new Hono<AppEnv>();
cockpitRoutes.use("*", requireUserSession);

cockpitRoutes.get("/cockpit", async (c) => {
  const now = new Date();
  const user = c.get("user");

  // The user's zone drives "today": the stat strip's due-today count and the
  // flight plan both mean the owner's calendar day, not the server's. When the
  // profile has no zone yet, the browser's own zone (?tz=) is the next best
  // answer — the hero clock prints whichever zone actually bucketed the day.
  const timeZone = validZone(user.timezone) ?? validZone(c.req.query("tz")) ?? "UTC";
  const day = localDayBounds(now, timeZone);

  // "Open" is whatever the boards say is open — every terminal state plus the
  // completion state — not a hardcoded "done" lane. Archived cards are gone
  // from the board, so they are gone from its aggregates too.
  const closedKeys = await loadClosedStatusKeys();
  const openCards = and(isNull(cards.archivedAt), notInArray(cards.column, closedKeys));
  /* The board's own states, keyed by board id: lane names and accents are
     user-editable, so the queue must read them rather than guess. */
  const statusesByBoard = await loadStatusesByBoard();

  const [pendingRow] = await db.select({ value: count() }).from(cards).where(openCards);

  const [dueTodayRow] = await db
    .select({ value: count() })
    .from(cards)
    .where(and(openCards, gte(cards.dueDate, day.start), lte(cards.dueDate, day.end)));

  const [unreadRow] = await db
    .select({ value: count() })
    .from(messages)
    .where(and(eq(messages.ownerId, user.id), isNull(messages.readAt)));

  // Cards finished since local midnight — the queue's ring reads "done vs
  // done + still due", which needs a real completion count rather than a
  // decorative number. Counted from completed_at (the moment the card entered
  // a terminal state), not updated_at, which moves for unrelated edits.
  // A finished card IS in a closed state, so this counts IN closedKeys —
  // `notInArray` (the open-card filter's shape, copied here by mistake in
  // stage 12) excluded every card it should have counted and pinned the ring
  // to zero. Found by the stage-12C reviewer; proven at API+DB level.
  const [doneTodayRow] = await db
    .select({ value: count() })
    .from(cards)
    .where(and(isNull(cards.archivedAt), inArray(cards.column, closedKeys), gte(cards.completedAt, day.start)));

  // ---- reminders today: open cards carrying a remind_at inside the day ----
  // The "reminders today" tile merges these with the calendar's reminder-kind
  // events (the client already expands those into its flight-plan blocks, so
  // it folds them in itself). Only open cards count — a done card's reminder
  // has already been answered.
  const reminderCardRows = await db
    .select({
      id: cards.id,
      title: cards.title,
      description: cards.description,
      remind_at: cards.remindAt,
    })
    .from(cards)
    .where(and(openCards, gte(cards.remindAt, day.start), lte(cards.remindAt, day.end)))
    .orderBy(asc(cards.remindAt))
    .limit(60);

  // ---- new tasks this week: a rolling 7-day count + a per-day series -------
  // Counted over ALL columns (a task finished the day it was made is still a
  // task made this week), unlike the queue's open-cards view. The series feeds
  // the tile's line chart; `week` is its sum.
  const weekAgo = new Date(now.getTime() - 6 * DAY_MS);
  weekAgo.setHours(0, 0, 0, 0);
  const newTaskRows = await db
    .select({
      day: sql<string>`to_char(date_trunc('day', ${cards.createdAt}), 'YYYY-MM-DD')`.as("day"),
      n: count(),
    })
    .from(cards)
    .where(and(isNull(cards.archivedAt), gte(cards.createdAt, weekAgo)))
    .groupBy(sql`date_trunc('day', ${cards.createdAt})`)
    .orderBy(sql`date_trunc('day', ${cards.createdAt})`);

  const kanbanRows = await db
    .select({
      id: cards.id,
      title: cards.title,
      column: cards.column,
      priority: cards.priority,
      due_date: cards.dueDate,
      assignee_agent_id: cards.assigneeAgentId,
      assigned_to: cards.assignedTo,
      created_at: cards.createdAt,
    })
    .from(cards)
    .where(openCards)
    .orderBy(desc(cards.priority), asc(cards.dueDate), asc(cards.createdAt))
    .limit(60);

  const eventRows = await db
    .select({
      id: events.id,
      title: events.title,
      starts_at: events.startsAt,
      ends_at: events.endsAt,
      all_day: events.allDay,
      kind: events.kind,
      repeat: events.repeat,
      repeat_until: events.repeatUntil,
      // monthly-weekday series need both halves of the rule to expand
      repeat_weekday: events.repeatWeekday,
      repeat_occurrence: events.repeatOccurrence,
      excluded_dates: events.excludedDates,
      notes: events.notes,
      color: events.color,
      timezone: events.timezone,
    })
    .from(events)
    .where(
      // Today's rows, plus any recurring series that already started but still
      // reaches into today (the client expands those from the rule, exactly as
      // /events does).
      or(
        and(gte(events.startsAt, day.start), lte(events.startsAt, day.end)),
        and(
          ne(events.repeat, "none"),
          lte(events.startsAt, day.end),
          or(isNull(events.repeatUntil), gte(events.repeatUntil, day.start))
        )
      )
    )
    .orderBy(asc(events.startsAt))
    .limit(80);

  // The six days before today, plus any recurring series that reaches into
  // them. Raw rows, because the client expands them with the same recurrence
  // code the flight plan uses — a past-day chart that disagrees with today's
  // blocks would be worse than no chart.
  const weekStart = new Date(day.start.getTime() - 6 * DAY_MS);
  const pastEventRows = await db
    .select({
      id: events.id,
      title: events.title,
      starts_at: events.startsAt,
      ends_at: events.endsAt,
      all_day: events.allDay,
      kind: events.kind,
      repeat: events.repeat,
      repeat_until: events.repeatUntil,
      repeat_weekday: events.repeatWeekday,
      repeat_occurrence: events.repeatOccurrence,
      excluded_dates: events.excludedDates,
      notes: events.notes,
      color: events.color,
      timezone: events.timezone,
    })
    .from(events)
    .where(
      or(
        and(gte(events.startsAt, weekStart), lt(events.startsAt, day.start)),
        and(
          ne(events.repeat, "none"),
          lt(events.startsAt, day.start),
          or(isNull(events.repeatUntil), gte(events.repeatUntil, weekStart))
        )
      )
    )
    .orderBy(asc(events.startsAt))
    .limit(200);

  // ---- telemetry: the last 24h of agent calls, bucketed by hour -----------
  const since = new Date(Math.floor((now.getTime() - TELEMETRY_HOURS * HOUR_MS) / HOUR_MS) * HOUR_MS);
  const crew = await db
    .select({ id: agents.id, name: agents.name, active: agents.active, lastSeenAt: agents.lastSeenAt })
    .from(agents)
    .where(eq(agents.active, true))
    .orderBy(agents.name);

  let telemetry: {
    id: string;
    name: string;
    calls: number;
    last_at: string | null;
    buckets: number[];
  }[] = [];

  if (crew.length > 0) {
    const hourExpr = sql`date_trunc('hour', ${activityLog.createdAt})`;
    const rows = await db
      .select({
        agentId: activityLog.agentId,
        hour: sql<string>`${hourExpr}`.as("hour"),
        n: count(),
      })
      .from(activityLog)
      .where(
        and(
          eq(activityLog.actorType, "agent"),
          gte(activityLog.createdAt, since),
          inArray(
            activityLog.agentId,
            crew.map((a) => a.id)
          )
        )
      )
      .groupBy(activityLog.agentId, hourExpr);

    const byAgent = new Map<string, { buckets: number[]; calls: number; lastAt: Date | null }>();
    for (const a of crew) {
      byAgent.set(a.id, { buckets: Array.from({ length: TELEMETRY_HOURS }, () => 0), calls: 0, lastAt: null });
    }
    for (const row of rows) {
      if (!row.agentId) continue;
      const slot = byAgent.get(row.agentId);
      if (!slot) continue;
      const hourStart = new Date(row.hour ?? 0).getTime();
      const idx = Math.floor((hourStart - since.getTime()) / HOUR_MS);
      const n = Number(row.n) || 0;
      slot.calls += n;
      if (idx >= 0 && idx < TELEMETRY_HOURS) slot.buckets[idx] += n;
    }

    // last activity per agent (separate, cheap query — the group above only
    // carries hourly totals, not the exact timestamp).
    const lastRows = await db
      .select({ agentId: activityLog.agentId, lastAt: sql<string>`max(${activityLog.createdAt})` })
      .from(activityLog)
      .where(and(eq(activityLog.actorType, "agent"), inArray(activityLog.agentId, crew.map((a) => a.id))))
      .groupBy(activityLog.agentId);
    for (const row of lastRows) {
      const slot = row.agentId ? byAgent.get(row.agentId) : undefined;
      if (slot && row.lastAt) slot.lastAt = new Date(row.lastAt);
    }

    telemetry = crew.map((a) => {
      const slot = byAgent.get(a.id)!;
      const last = slot.lastAt ?? a.lastSeenAt ?? null;
      return {
        id: a.id,
        name: a.name,
        calls: slot.calls,
        last_at: last ? last.toISOString() : null,
        buckets: slot.buckets,
      };
    });
  }

  const [prefsRow] = await db
    .select({ prefs: userPrefs.prefs })
    .from(userPrefs)
    .where(eq(userPrefs.userId, user.id));

  // The capture field needs somewhere to drop the card: the owner's first
  // board (cards only exist inside a board, and a board inside a space).
  const [boardRow] = await db
    .select({ id: boards.id })
    .from(boards)
    .innerJoin(spaces, eq(boards.spaceId, spaces.id))
    .where(eq(spaces.ownerId, user.id))
    .orderBy(asc(boards.createdAt))
    .limit(1);

  // A rolling 7-day series aligned to calendar days (today last) so the tile's
  // line chart reads left→right without gaps. Sparse days come back as 0.
  const seriesByDay = new Map(newTaskRows.map((row) => [row.day, Number(row.n) || 0]));
  const newTasksSeries: { date: string; n: number }[] = [];
  for (let back = 6; back >= 0; back -= 1) {
    const d = new Date(now.getTime() - back * DAY_MS);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    newTasksSeries.push({ date: key, n: seriesByDay.get(key) ?? 0 });
  }
  const newTasksWeek = newTasksSeries.reduce((sum, day) => sum + day.n, 0);

  /* The Library tile reads the workstation's own tables: how many pages exist,
     how many were touched in the last week, and how many files hang off them.
     Counted here so the deck stays one request. */
  const librarySince = new Date(now.getTime() - 7 * DAY_MS);
  const [libraryPages] = await db.select({ n: count() }).from(pages);
  const [libraryEdited] = await db
    .select({ n: count() })
    .from(pages)
    .where(gte(pages.updatedAt, librarySince));
  const [libraryFiles] = await db.select({ n: count() }).from(pageAttachments);

  /* The Library tile's line chart: pages created or edited per day, straight
     off the append-only activity trail. Bucketed in the zone the client's day
     keys use, so the chart's days line up with the calendar tiles beside it. */
  const sparkZone = validZone(c.req.query("tz")) ?? timeZone;
  const docsSince = new Date(now.getTime() - 8 * DAY_MS);
  const docsDayExpr = sql`date_trunc('day', ${activityLog.createdAt} AT TIME ZONE ${sparkZone})`;
  const docsRows = await db
    .select({
      day: sql<string>`to_char(${docsDayExpr}, 'YYYY-MM-DD')`.as("day"),
      n: count(),
    })
    .from(activityLog)
    .where(
      and(
        eq(activityLog.section, "docs"),
        inArray(activityLog.action, ["create", "update"]),
        gte(activityLog.createdAt, docsSince)
      )
    )
    // by output ordinal: the expression carries a bound zone parameter, and
    // repeating it would make Postgres read two different parameters.
    .groupBy(sql`1`);
  const docsByDay = new Map(docsRows.map((row) => [row.day, Number(row.n) || 0]));
  const librarySeries: { date: string; n: number }[] = [];
  for (let back = 6; back >= 0; back -= 1) {
    const key = dayKeyInZone(new Date(now.getTime() - back * DAY_MS), sparkZone);
    librarySeries.push({ date: key, n: docsByDay.get(key) ?? 0 });
  }


  return c.json({
    now: now.toISOString(),
    timezone: timeZone,
    pending_tasks: pendingRow?.value ?? 0,
    board_id: boardRow?.id ?? null,
    kanban_items: kanbanRows,
    /* The board's states in order (key, label, colour) — the queue's lane pill
       is data, not a hardcoded lane table. Empty when the account has no
       board yet. */
    kanban_statuses: (boardRow?.id ? statusesByBoard.get(boardRow.id) : null) ?? [],
    /* The states the board treats as finished. The queue's default filter
       restates these as real rules, so the owner can loosen it. */
    closed_status_keys: closedKeys,
    upcoming_events: eventRows,
    /* The six days before today (plus recurring series reaching into them) as
       raw rows: the client expands them with the flight plan's own recurrence
       code to draw the stat strip's past-day line charts. */
    past_events: pastEventRows,
    background_image: prefsRow?.prefs.backgroundImage ?? null,
    /* The account's own priority levels (label/weight/colour) so the queue can
       print the level the owner defined instead of a hardcoded P0–P3 ramp. */
    priorities: Array.isArray(prefsRow?.prefs.priorities) ? prefsRow.prefs.priorities : null,
    totals: {
      open_cards: pendingRow?.value ?? 0,
      due_today: dueTodayRow?.value ?? 0,
      unread: unreadRow?.value ?? 0,
      done_today: doneTodayRow?.value ?? 0,
      crew_online: telemetry.filter((a) => a.last_at && now.getTime() - Date.parse(a.last_at) < 15 * 60_000)
        .length,
      crew_total: crew.length,
    },
    /* "Reminders today" — open cards carrying a remind_at in the owner's day.
       The client folds the calendar's reminder-kind events in on top of these. */
    reminders: reminderCardRows,
    /* "New tasks this week" — a rolling 7-day count plus its per-day series. */
    new_tasks: { week: newTasksWeek, series: newTasksSeries },
    /* Workstation library totals for the Library tile. */
    library: {
      pages: Number(libraryPages?.n ?? 0),
      edited_this_week: Number(libraryEdited?.n ?? 0),
      files: Number(libraryFiles?.n ?? 0),
      /* Pages created/edited per day over the same 7 days (activity_log). */
      series: librarySeries,
    },
    telemetry: { window_hours: TELEMETRY_HOURS, agents: telemetry },
  });
});
