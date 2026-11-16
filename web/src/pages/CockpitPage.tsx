import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api/client";
import { BellIcon } from "../components/BellIcon";
import { CardPeek } from "../components/CardPeek";
import { MoonDisc } from "../components/MoonDisc";
import { useAuth } from "../hooks/useAuth";
import { useI18n } from "../i18n";
import { moonIllumination, moonName, moonPhase, SYNODIC_DAYS } from "../lib/moon";
import {
  dateKey,
  expandEventsByDay,
  parseDateKey,
  type ExpandedOccurrence,
  type RecurringEventLike,
} from "../lib/recurrence";
import { levelAt, resolvePriorityLevels, type PriorityLevel } from "../lib/priorities";
import { isHexColour, tintChipStyle } from "../lib/pillTint";
import { FilterRulesSheet, SortRulesSheet } from "../components/RuleSheets";
import {
  applyFilters,
  applySorts,
  filterSummarySegments,
  formatDue,
  formatWeight,
  priorityLevelAt,
  priorityRuleDraft,
  priorityRuleWeight,
  sortsSummary,
  type FiltAttr,
  type ViewConfigBag,
  type ViewFilter,
  type ViewSort,
} from "../lib/rules";
import type {
  BoardStatus,
  CockpitData,
  CockpitEvent,
  CockpitKanbanItem,
  CockpitTelemetryAgent,
} from "../types";

/* ---------------------------------------------------------------------------
   Project Crescent — Cockpit, "Command Deck" (design variant A).

   One board, read top to bottom: a night-sky hero carrying the clock, the moon
   and the next block; four counters; then two columns — today's flight plan and
   the memo rail on the left, my queue and the crew telemetry on the right.

   Everything on this page is live: the hero clock ticks, the flight plan moves
   its NOW rule as blocks start, chips count down, and the telemetry bars come
   from the last 24 hours of real agent calls. No sample data anywhere.

   Layout rules that matter:
     · the deck fills the shell's content column and scrolls internally, so at
       1440×900 the whole cockpit is on screen with no page scroll
     · ≤860px it becomes one column, in the order flight plan → queue →
       telemetry → memos (the two rhythm columns turn into display:contents so
       the four panels can be re-ordered without nesting them twice)
     · on phones nothing sits closer than 44px to its neighbour, and the scroll
       area reserves the height of the fixed bottom tab bar

   Data: GET /api/user/cockpit (one aggregate: totals + today's events + queue +
   telemetry), plus the memo CRUD. (The old card-capture row became the queue's
   search bar; Enter there filters, it no longer creates cards.)
   ------------------------------------------------------------------------- */

const REFRESH_MS = 60_000;
/** A block with no ends_at is drawn as this long — the shortest sensible slot. */
const DEFAULT_BLOCK_MIN = 30;
const QUEUE_ROWS = 4;
/** Rows actually rendered into the scrollable list; QUEUE_ROWS stays the visible
    count at rest so the panel's height is unchanged. */
const QUEUE_RENDER_MAX = 200;

/** Same debounce the board's `kanbanRules` prefs write uses. */
const QUEUE_PREFS_SAVE_MS = 700;
/** The three queue sort presets; labels are cockpit catalogue keys. */
const QUEUE_SORT_PRESETS: { labelKey: string; sorts: ViewSort[] }[] = [
  {
    labelKey: "cockpit.queuePresetPriorityDue",
    sorts: [
      { attr: "priority", dir: "desc" },
      { attr: "due", dir: "asc" },
    ],
  },
  {
    labelKey: "cockpit.queuePresetDuePriority",
    sorts: [
      { attr: "due", dir: "asc" },
      { attr: "priority", dir: "desc" },
    ],
  },
  { labelKey: "cockpit.queuePresetNewest", sorts: [{ attr: "created", dir: "desc" }] },
];
/** How many agent rows the telemetry viewport shows before it scrolls. */
const TELEMETRY_VISIBLE_ROWS = 3;
/** Days in a stat tile's line chart — today is the last point. */
const SPARK_POINTS = 7;
/** An agent counts as "online" if it called within this window (server agrees). */
const ONLINE_WINDOW_MS = 15 * 60_000;
const DAY_MS = 86_400_000;

type Memo = {
  id: string;
  title: string | null;
  content: string | null;
  x: number;
  y: number;
  createdAt: string;
  updatedAt: string;
};

type Block = {
  id: string;
  title: string;
  start: Date;
  end: Date;
  kind: "event" | "reminder" | "deadline";
  notes: string | null;
};

/** A cockpit event row in the vocabulary the recurrence helpers speak. */
function asRecurring(event: CockpitEvent): RecurringEventLike {
  return {
    id: event.id,
    title: event.title,
    startsAt: event.starts_at,
    endsAt: event.ends_at ?? null,
    allDay: event.all_day ?? false,
    kind: event.kind,
    notes: event.notes ?? null,
    repeat: (event.repeat ?? "none") as RecurringEventLike["repeat"],
    repeatWeekday: event.repeat_weekday ?? null,
    repeatOccurrence: event.repeat_occurrence ?? null,
    repeatUntil: event.repeat_until ?? null,
    excludedDates: event.excluded_dates ?? null,
    color: event.color ?? null,
  };
}

/** Timed blocks per local day for `keys`, expanded with the shared recurrence
 *  code. The flight plan and the stat strip's past-day charts both read this,
 *  so the minutes a day contributes can never disagree between the two.
 *  All-day rows are skipped exactly as the flight plan skips them: a time
 *  timeline would have to invent a start and an end for them. */
function blocksByDay(rows: CockpitEvent[], keys: string[]): Map<string, Block[]> {
  const raw = new Map<string, CockpitEvent>();
  for (const event of rows) raw.set(String(event.id), event);
  const recurring = [...raw.values()].map(asRecurring);

  // A key set of ≤7 days spans one month, or two across a month boundary.
  const months = new Map<string, { year: number; month: number }>();
  for (const key of keys) {
    const day = parseDateKey(key);
    if (!day) continue;
    months.set(`${day.getFullYear()}-${day.getMonth()}`, {
      year: day.getFullYear(),
      month: day.getMonth(),
    });
  }
  const expanded = new Map<string, ExpandedOccurrence[]>();
  for (const { year, month } of months.values()) {
    for (const [key, list] of expandEventsByDay(recurring, year, month)) {
      if (keys.includes(key)) expanded.set(key, list);
    }
  }

  const out = new Map<string, Block[]>();
  for (const key of keys) {
    const day = parseDateKey(key);
    if (!day) continue;
    const blocks: Block[] = [];
    for (const occurrence of expanded.get(key) ?? []) {
      const event = raw.get(String(occurrence.event.id));
      if (!event || event.all_day) continue;
      const base = new Date(event.starts_at);
      if (Number.isNaN(base.getTime())) continue;
      // A recurring series runs on the occurrence's date but keeps its own
      // time of day.
      const start = new Date(
        day.getFullYear(),
        day.getMonth(),
        day.getDate(),
        base.getHours(),
        base.getMinutes(),
        base.getSeconds()
      );
      const rawEnd = event.ends_at ? new Date(event.ends_at) : null;
      const span =
        rawEnd && !Number.isNaN(rawEnd.getTime())
          ? Math.max(5, Math.round((rawEnd.getTime() - base.getTime()) / 60_000))
          : DEFAULT_BLOCK_MIN;
      blocks.push({
        id: String(event.id),
        title: event.title,
        start,
        end: new Date(start.getTime() + span * 60_000),
        kind: event.kind,
        notes: event.notes ?? null,
      });
    }
    blocks.sort((a, b) => a.start.getTime() - b.start.getTime());
    out.set(key, blocks);
  }
  return out;
}

/** The last `count` local day keys, oldest → newest with today last. */
function recentDayKeys(now: Date, count: number): string[] {
  const out: string[] = [];
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  for (let back = count - 1; back >= 0; back -= 1) {
    const at = new Date(day);
    at.setDate(at.getDate() - back);
    out.push(dateKey(at));
  }
  return out;
}

/** A stat tile's 7-day line: the points ARE the data, nothing is smoothed, and
 *  the dot marks the newest day. A run with no variation draws flat on the
 *  middle line rather than inventing a shape. */
function Spark({ points, tone }: { points: number[]; tone: "ice" | "teal" | "violet" }) {
  if (points.length < 2) return null;
  const width = 66;
  const height = 20;
  /* The end dot has r 2.2, so the plot keeps 2.5 clear at every edge: at pad
     1.5 a newest-point extreme would have its dot clipped by the viewBox. */
  const pad = 2.5;
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min;
  const step = (width - 2 * pad) / (points.length - 1);
  const xy = points.map((value, i) => {
    const x = pad + i * step;
    const y = span === 0 ? height / 2 : height - pad - ((value - min) / span) * (height - 2 * pad);
    return [Math.round(x * 10) / 10, Math.round(y * 10) / 10] as const;
  });
  const d = xy.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x} ${y}`).join(" ");
  const [lastX, lastY] = xy[xy.length - 1];
  return (
    <svg
      className={`ck-spark ck-spark--${tone}`}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      fill="none"
      aria-hidden="true"
    >
      <path
        d={d}
        stroke="currentColor"
        strokeWidth={1.6}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <circle cx={lastX} cy={lastY} r={2.2} fill="currentColor" />
    </svg>
  );
}

/* ---------- small formatters (locale-aware, no hardcoded units) ---------- */

function unitName(locale: string, name: "minute" | "hour", value: number): string {
  try {
    return new Intl.NumberFormat(locale, {
      style: "unit",
      unit: name,
      unitDisplay: "narrow",
      maximumFractionDigits: 0,
    }).format(value);
  } catch {
    return `${value}`;
  }
}

/** "45m" / "1h 30m" — a block's duration in the timeline meta line. */
function durationText(locale: string, minutes: number): string {
  const mins = Math.max(0, Math.round(minutes));
  if (mins < 60) return unitName(locale, "minute", mins);
  const hours = Math.floor(mins / 60);
  const rest = mins % 60;
  return rest === 0
    ? unitName(locale, "hour", hours)
    : `${unitName(locale, "hour", hours)} ${unitName(locale, "minute", rest)}`;
}

function timeParts(date: Date, timeZone?: string): { h: string; m: string; s: string } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZone,
  }).formatToParts(date);
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return { h: pick("hour"), m: pick("minute"), s: pick("second") };
}

/** "14:45" in the owner's zone. */
function clockTime(date: Date, timeZone?: string): string {
  const { h, m } = timeParts(date, timeZone);
  return `${h}:${m}`;
}

/** "UTC+08:00" for the owner's zone right now (DST-aware). */
function utcOffsetLabel(date: Date, timeZone?: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      timeZoneName: "longOffset",
    }).formatToParts(date);
    const raw = parts.find((p) => p.type === "timeZoneName")?.value ?? "GMT";
    const m = /GMT([+-]\d{2}:\d{2})/.exec(raw);
    return m ? `UTC${m[1]}` : "UTC";
  } catch {
    return "UTC";
  }
}

/** Same calendar day in the browser's zone (the zone the grid is drawn in). */
function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function shortDate(date: Date, locale: string): string {
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short" }).format(date);
}

/* ---------------------------------------------------------------------------
   Memo board helpers
   ------------------------------------------------------------------------- */

/** The cockpit reflow breakpoint; the board turns into a stacked list below it. */
const MOBILE_MAX = 860;

function useIsMobile(): boolean {
  const [mobile, setMobile] = useState(
    () => typeof window !== "undefined" && window.innerWidth <= MOBILE_MAX
  );
  useEffect(() => {
    const onResize = () => setMobile(window.innerWidth <= MOBILE_MAX);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return mobile;
}

/** Spiral out from the centre for the first spot that does not overlap an
 *  existing sticker, so `+` never buries a memo under another one. */
function findFreeSpot(existing: { x: number; y: number }[]): { x: number; y: number } {
  const HALF_W = 10;
  const HALF_H = 8;
  const STEP = 6;
  const RADIUS_MAX = 44;
  const overlaps = (x: number, y: number): boolean =>
    existing.some((m) => Math.abs(m.x - x) < 2 * HALF_W && Math.abs(m.y - y) < 2 * HALF_H);
  const dirs = [
    [1, 0],
    [0, 1],
    [-1, 1],
    [-1, 0],
    [-1, -1],
    [0, -1],
    [1, -1],
    [1, 1],
  ];
  for (let radius = STEP; radius <= RADIUS_MAX; radius += STEP) {
    for (const [dx, dy] of dirs) {
      const x = Math.min(90, Math.max(10, 50 + dx * radius));
      const y = Math.min(90, Math.max(10, 50 + dy * radius));
      if (!overlaps(x, y)) return { x, y };
    }
  }
  return { x: 12, y: 12 };
}

/* ---------------------------------------------------------------------------
   The queue's own rules live in the same per-user prefs bag every other page
   uses (GET/PATCH /api/user/prefs), under one key: `queueRules`. Nothing here
   writes them unless the owner actually opens a sheet and applies a change —
   until then the queue runs defaultQueueRules(), which is today's shipped
   behaviour expressed as data.
   --------------------------------------------------------------------------- */

/** prefs.queueRules → a view config. Anything unreadable is "not saved". */
function readQueueRules(raw: unknown): ViewConfigBag | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const cfg = raw as ViewConfigBag;
  return {
    filters: Array.isArray(cfg.filters) ? cfg.filters : [],
    filterGroups: Array.isArray(cfg.filterGroups) ? cfg.filterGroups : [],
    filterLogic: cfg.filterLogic === "or" ? "or" : "and",
    sorts: Array.isArray(cfg.sorts) ? cfg.sorts : [],
  };
}

/**
 * What the queue showed before it was configurable: every card the server
 * sends (the payload already excludes every finished state), ordered by
 * priority weight and then by the next due stamp.
 *
 * The filter restates the server's rule as data — "not finished", one `is_not`
 * per closed state the server reports, ANDed — so the default always names
 * real states instead of assuming a lane is called "done", and so Clearing the
 * filters is a deliberate act rather than the status quo.
 */
function defaultQueueRules(closedKeys: string[]): ViewConfigBag {
  return {
    filters: closedKeys.map((key) => ({ attr: "column", op: "is_not", value: key })),
    filterGroups: [],
    filterLogic: "and",
    sorts: [
      { attr: "priority", dir: "desc" },
      { attr: "due", dir: "asc" },
    ],
  };
}

/* ---------------------------------------------------------------------------
   Page
   ------------------------------------------------------------------------- */

export function CockpitPage() {
  const { t, locale } = useI18n();
  const { user } = useAuth();
  const navigate = useNavigate();
  const selfName = user?.displayName?.trim() || t("nav.owner");

  const [data, setData] = useState<CockpitData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [memos, setMemos] = useState<Memo[]>([]);
  /* Board write errors are surfaced inside the pop-up, not on the page. */
  const [memoError, setMemoError] = useState<string | null>(null);
  const [peekId, setPeekId] = useState<string | null>(null);
  /** The memo board pop-up — opened only from the memo tile. */
  const [boardOpen, setBoardOpen] = useState(false);
  /** Sticker being edited inline (dbl-click), and its draft text. */
  const [editingMemo, setEditingMemo] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [selectMode, setSelectMode] = useState(false);
  const [selIds, setSelIds] = useState<string[]>([]);
  /** Live position while a sticker is being dragged; null when idle. */
  const [dragPos, setDragPos] = useState<{ id: string; x: number; y: number } | null>(null);
  /** A sticker opened from elsewhere flashes for 3s. */
  const [focusMemoId, setFocusMemoId] = useState<string | null>(null);
  const didDrag = useRef(false);
  const boardRef = useRef<HTMLDivElement | null>(null);
  const [search, setSearch] = useState("");

  /* The one clock on the page. Every derived value (which block is live, how
     long until the next one, whether the NOW rule has moved) reads from this
     tick rather than from the payload's `now` instant. */
  const [now, setNow] = useState(() => new Date());

  const searchRef = useRef<HTMLInputElement | null>(null);
  const tz = data?.timezone;

  const load = useCallback(async () => {
    try {
      // The browser's zone is the fallback the server buckets the owner's day
      // with when the profile has none; the response echoes whichever it used.
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const res = await api<CockpitData>(
        `/api/user/cockpit?tz=${encodeURIComponent(zone ?? "UTC")}`
      );
      setData(res);
      setError(null);
    } catch {
      setError(t("cockpit.loadError"));
    }
  }, [t]);

  const loadMemos = useCallback(async () => {
    try {
      const res = await api<{ items: Memo[] }>("/api/user/memos");
      setMemos(res.items);
      setMemoError(null);
    } catch {
      setMemoError(t("cockpit.memoLoadError"));
    }
  }, [t]);

  useEffect(() => {
    void load();
    void loadMemos();
  }, [load, loadMemos]);

  /* The ticker: one interval for the whole page, one second. A slower interval
     re-pulls the aggregate so the queue and counters never drift far behind. */
  useEffect(() => {
    const tick = window.setInterval(() => setNow(new Date()), 1000);
    const refresh = window.setInterval(() => void load(), REFRESH_MS);
    return () => {
      window.clearInterval(tick);
      window.clearInterval(refresh);
    };
  }, [load]);

  /* ⌘E — the queue's search field is the deck's only keyboard-first input. */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "e") return;
      const target = event.target as HTMLElement | null;
      const typing =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);
      event.preventDefault();
      if (typing) return;
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* ---------- today's flight plan ---------- */

  /* Every row the day buckets below can draw on: the previous six days plus
     today, deduped by id (a series can appear in both lists). */
  const weekRows = useMemo<CockpitEvent[]>(() => {
    if (!data) return [];
    const rows = new Map<string, CockpitEvent>();
    for (const event of [...(data.past_events ?? []), ...data.upcoming_events]) {
      rows.set(String(event.id), event);
    }
    return [...rows.values()];
  }, [data]);

  /* Keyed on the date string, not on `now`: the one-second tick must not
     re-expand the calendar on every beat. */
  const todayKey = dateKey(now);
  const weekKeys = useMemo(
    () => recentDayKeys(parseDateKey(todayKey) ?? now, SPARK_POINTS),
    [todayKey]
  );
  const weekBlocks = useMemo(() => blocksByDay(weekRows, weekKeys), [weekRows, weekKeys]);

  const blocks = useMemo<Block[]>(() => weekBlocks.get(todayKey) ?? [], [weekBlocks, todayKey]);

  const bookedMinutes = useMemo(
    () =>
      blocks.reduce(
        (sum, block) => sum + (block.end.getTime() - block.start.getTime()) / 60_000,
        0
      ),
    [blocks]
  );

  const nextBlock = useMemo(() => blocks.find((block) => block.end > now) ?? null, [blocks, now]);

  /* The NOW rule sits after the last block that has already started — the
     boundary between "done" and "ahead", not a wall-clock hour line. */
  const nowIndex = useMemo(() => {
    let index = -1;
    blocks.forEach((block, i) => {
      if (block.start <= now) index = i;
    });
    return index;
  }, [blocks, now]);

  /* ---------- the four signal tiles ----------
     Booked today and Focus left are derived from the very rows the flight plan
     draws, so the tile and the timeline can never disagree; both move with the
     same one-second tick as the NOW rule. */

  const lastEnd = blocks.length ? blocks[blocks.length - 1].end : null;

  const memoStats = useMemo(() => {
    if (memos.length === 0) return { notes: 0, updated: null as string | null };
    const stamps = memos.map((memo) => Date.parse(memo.updatedAt)).filter((n) => !Number.isNaN(n));
    return {
      notes: memos.length,
      updated: stamps.length ? new Date(Math.max(...stamps)).toISOString() : null,
    };
  }, [memos]);

  /* ---------- the stat strip's 7-day lines ----------
     Two series, each a straight reading of stored rows on the same 7 days:
       booked  — minutes of timed blocks per day (the flight plan's own rows)
       created — cards created per day, the server's new_tasks series
     A day with nothing on it is a 0, never skipped, and nothing is smoothed. */
  const sparks = useMemo(() => {
    const booked = weekKeys.map((key) =>
      Math.round(
        (weekBlocks.get(key) ?? []).reduce(
          (sum, block) => sum + (block.end.getTime() - block.start.getTime()) / 60_000,
          0
        )
      )
    );
    const createdByDay = new Map((data?.new_tasks?.series ?? []).map((day) => [day.date, day.n]));
    return {
      booked,
      created: weekKeys.map((key) => createdByDay.get(key) ?? 0),
    };
  }, [weekKeys, weekBlocks, data]);

  /* ---------- stats ---------- */

  const totals = data?.totals;

  const cards = useMemo<CockpitKanbanItem[]>(() => data?.kanban_items ?? [], [data]);
  const levels = useMemo<PriorityLevel[]>(() => resolvePriorityLevels(data?.priorities), [data]);
  const statuses = useMemo<BoardStatus[]>(() => data?.kanban_statuses ?? [], [data]);

  /* ---------- the queue's own rules (stage 22b) ---------- */

  /* null = this user has never saved any, so the queue runs the defaults.
     Read once on mount; a prefs row we cannot read just reads as "none". */
  const [queueRules, setQueueRules] = useState<ViewConfigBag | null>(null);
  const [queueRulesError, setQueueRulesError] = useState<string | null>(null);
  /* The live config, the last config the server confirmed, and the debounced
     write's queue — mirrors KanbanPage's `kanbanRules` read-modify-write. */
  const queueRulesRef = useRef<ViewConfigBag | null>(null);
  const queueSavedRef = useRef<ViewConfigBag | null>(null);
  const queueTimerRef = useRef<number | null>(null);
  const queueQueuedRef = useRef<ViewConfigBag | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await api<{ prefs?: Record<string, unknown> }>("/api/user/prefs");
        if (cancelled) return;
        const saved = readQueueRules(res?.prefs?.queueRules);
        queueRulesRef.current = saved;
        queueSavedRef.current = saved;
        setQueueRules(saved);
      } catch {
        /* No prefs row yet (or no endpoint): the defaults ARE today's queue. */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const closedKeys = useMemo(() => data?.closed_status_keys ?? [], [data]);
  const defaultRules = useMemo(() => defaultQueueRules(closedKeys), [closedKeys]);
  const queueConfig = queueRules ?? defaultRules;

  /* The sheets only learn what a field is from the attrs handed to them. These
     five are what a queue card carries; `column` options come from the board's
     real states, so renaming a state moves both the pills and the rules. */
  const queueAttrs = useMemo<FiltAttr<CockpitKanbanItem>[]>(() => {
    const seen = new Set<string>();
    const priorities = levels
      .filter((level) => {
        const key = String(level.value);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((level) => ({
        value: String(level.value),
        label: `${level.label} · ${formatWeight(level.value)}`,
      }));
    /* Agents already visible on the cockpit, plus any id a queue card names
       that the telemetry window does not cover. "user" is the signed-in owner. */
    const agentNamesById = new Map<string, string>();
    for (const agent of data?.telemetry?.agents ?? []) agentNamesById.set(agent.id, agent.name);
    for (const card of cards) {
      const id = card.assigned_to;
      if (id && id !== "user" && !agentNamesById.has(id)) agentNamesById.set(id, id);
    }
    return [
      {
        code: "column",
        label: t("cockpit.queueAttrStatus"),
        kind: "column",
        get: (card) => card.column,
        options: statuses.map((status) => ({ value: status.key, label: status.label })),
      },
      {
        code: "priority",
        label: t("cockpit.queueAttrPriority"),
        kind: "priority",
        get: (card) => card.priority,
        /* A card's priority is a POSITIONAL index into the account's levels,
           and a priority RULE is stored as the level's WEIGHT — never its
           index, so a renamed or re-weighted level still matches the same
           cards. Read the card side through levelAt directly: priorityWeight()
           in lib/rules reads any raw ≤ 1 as a legacy pre-13 weight, which
           would rank "Low" (index 1) as if it had none. */
        weightOf: (raw) => levelAt(levels, Number(raw))?.value ?? 0,
        ruleWeightOf: (raw) => priorityRuleWeight(levels, raw),
        isNoneOf: (raw) => priorityLevelAt(levels, raw) === null,
        options: priorities,
        optionValueOf: (raw) => priorityRuleDraft(levels, raw),
      },
      {
        code: "due",
        label: t("cockpit.queueAttrDue"),
        kind: "date",
        cardKey: "dueDate",
        get: (card) => card.due_date ?? null,
      },
      {
        code: "assigned",
        label: t("cockpit.queueAttrAssigned"),
        kind: "assigned",
        /* assigned_to is first-class; the legacy snapshot only fills in when a
           card predates it (mirrors the board's effectiveAssignees). */
        get: (card) =>
          card.assigned_to
            ? [card.assigned_to]
            : card.assignee_agent_id
              ? [card.assignee_agent_id]
              : [],
        options: [
          { value: "user", label: selfName },
          ...[...agentNamesById].map(([value, label]) => ({ value, label })),
        ],
      },
      {
        code: "created",
        label: t("cockpit.queueAttrCreated"),
        kind: "datetime",
        get: (card) => card.created_at ?? null,
      },
    ];
  }, [levels, statuses, t, data, cards, selfName]);

  /** One PATCH of the WHOLE queueRules bag; the route merges the top-level
   *  key, so every other prefs entry is untouched. */
  function saveQueueRules(next: ViewConfigBag): void {
    void api<{ prefs?: Record<string, unknown> }>("/api/user/prefs", {
      method: "PATCH",
      body: JSON.stringify({ queueRules: next }),
    })
      .then((res) => {
        const saved = readQueueRules(res?.prefs?.queueRules) ?? next;
        queueSavedRef.current = saved;
        if (queueRulesRef.current === next) {
          queueRulesRef.current = saved;
          setQueueRules(saved);
        }
        setQueueRulesError(null);
      })
      .catch(() => {
        /* A rejected save rolls the queue back to what the server last
           confirmed, so the strip never claims a rule that did not stick. */
        if (queueRulesRef.current === next) {
          const saved = queueSavedRef.current;
          queueRulesRef.current = saved;
          setQueueRules(saved);
        }
        setQueueRulesError(t("cockpit.queueSaveError"));
      });
  }

  /* Applying a sheet is the only write: merge into whatever config is in
     effect, show it at once, and PATCH it after the same 700 ms quiet period
     the board uses. A newer edit inside the window replaces the pending one. */
  function patchQueueRules(patch: Partial<ViewConfigBag>) {
    const base = queueRulesRef.current ?? queueConfig;
    const next: ViewConfigBag = {
      filters: patch.filters ?? base.filters ?? [],
      filterGroups: patch.filterGroups ?? base.filterGroups ?? [],
      filterLogic: patch.filterLogic ?? base.filterLogic ?? "and",
      sorts: patch.sorts ?? base.sorts ?? [],
    };
    queueRulesRef.current = next;
    setQueueRules(next);
    setQueueRulesError(null);
    queueQueuedRef.current = next;
    if (queueTimerRef.current !== null) window.clearTimeout(queueTimerRef.current);
    queueTimerRef.current = window.setTimeout(() => {
      queueTimerRef.current = null;
      const pending = queueQueuedRef.current;
      queueQueuedRef.current = null;
      if (pending) saveQueueRules(pending);
    }, QUEUE_PREFS_SAVE_MS);
  }

  /* Never drop a change still inside its debounce window. */
  useEffect(
    () => () => {
      if (queueTimerRef.current !== null) {
        window.clearTimeout(queueTimerRef.current);
        const pending = queueQueuedRef.current;
        queueTimerRef.current = null;
        queueQueuedRef.current = null;
        if (pending) saveQueueRules(pending);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- saveQueueRules only touches refs and setters
    []
  );

  /* The board sorts by raw index; the queue sorts by the level's WEIGHT (a
     renamed or re-weighted level must not reorder the queue by accident), then
     by the next due stamp — which is exactly what the default sorts say, with
     the payload's own order as the tie-break (the same stability the hand-
     rolled sort fell back to). applySorts runs EVERY saved rule — no cap — and
     only then does the panel take the first QUEUE_ROWS; the open count above
     it still counts every open card, which is what the sheet's note promises. */
  const queueCards = useMemo<CockpitKanbanItem[]>(
    () =>
      applySorts(
        applyFilters(cards, queueConfig, queueAttrs),
        queueConfig.sorts ?? [],
        queueAttrs
      ).slice(0, QUEUE_RENDER_MAX),
    [cards, queueConfig, queueAttrs]
  );

  const agents = useMemo<CockpitTelemetryAgent[]>(
    () => [...(data?.telemetry?.agents ?? [])].sort((a, b) => b.calls - a.calls),
    [data]
  );
  const agentNames = useMemo(
    () => new Map((data?.telemetry?.agents ?? []).map((agent) => [agent.id, agent.name])),
    [data]
  );

  /* ---------- the moon ---------- */

  const phase = moonPhase(now);
  const illumination = Math.round(moonIllumination(phase) * 100);
  const fullIn = new Date(now.getTime() + ((0.5 - phase + 1) % 1) * SYNODIC_DAYS * DAY_MS);
  const newIn = new Date(now.getTime() + ((1 - phase) % 1) * SYNODIC_DAYS * DAY_MS);

  /* ---------- memo board ---------- */

  const isMobile = useIsMobile();

  /** Live position while dragging reads dragPos, otherwise the stored x/y. */
  function positionOf(memo: Memo): { x: number; y: number } {
    if (!isMobile && dragPos && dragPos.id === memo.id) return dragPos;
    return { x: memo.x, y: memo.y };
  }

  async function patchMemo(
    id: string,
    patch: Partial<Pick<Memo, "x" | "y" | "title" | "content">>
  ) {
    const res = await api<{ item?: Memo }>(`/api/user/memos/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
    const item = res?.item;
    if (!item) {
      /* A 200 without an item is a contract break, not a save: never let it
         blank the sticker out of the list. */
      setMemoError(t("cockpit.memoSaveError"));
      void loadMemos();
      return;
    }
    setMemos((prev) => prev.map((m) => (m.id === id ? item : m)));
  }

  /** Open the board; an optional memoId flashes + scrolls that sticker in. */
  function openMemoBoard(memoId?: string | null) {
    setSelectMode(false);
    setSelIds([]);
    setEditingMemo(null);
    setBoardOpen(true);
    if (memoId) setFocusMemoId(memoId);
  }

  function closeMemoBoard() {
    setBoardOpen(false);
    setEditingMemo(null);
    setSelectMode(false);
    setSelIds([]);
    setMemoError(null);
  }

  /** POST at an exact spot (defaults to the next free one); a silent add leaves
   *  the textarea closed. */
  async function createMemo(opts?: { spot?: { x: number; y: number }; silent?: boolean }) {
    try {
      const spot = opts?.spot ?? findFreeSpot(memos);
      const text = opts?.silent ? "" : `${t("cockpit.newMemo")} · ${shortDate(new Date(), locale)}`;
      const res = await api<{ item?: Memo }>("/api/user/memos", {
        method: "POST",
        body: JSON.stringify({ ...spot, title: text, content: "" }),
      });
      const item = res?.item;
      if (!item) {
        setMemoError(t("cockpit.memoCreateError"));
        return null;
      }
      setMemos((prev) => [item, ...prev]);
      if (!opts?.silent) {
        setEditingMemo(item.id);
        setDraft("");
      }
      setMemoError(null);
      return item;
    } catch {
      setMemoError(t("cockpit.memoCreateError"));
      return null;
    }
  }

  function startEditing(memo: Memo) {
    setEditingMemo(memo.id);
    setDraft(memo.title ? `${memo.title}\n${memo.content ?? ""}`.trimStart() : memo.content ?? "");
  }

  /** First line of the draft is the title; the rest is the body. */
  function commitEditing(memo: Memo) {
    if (editingMemo !== memo.id) return;
    const lines = draft.split("\n");
    const title = (lines[0] ?? "").slice(0, 80);
    const content = lines.slice(1).join("\n").slice(0, 4000);
    setEditingMemo(null);
    void patchMemo(memo.id, { title, content }).catch(() =>
      setMemoError(t("cockpit.memoSaveError"))
    );
  }

  /** Mass delete from the select-mode bar only. */
  async function deleteSelectedMemos() {
    if (selIds.length === 0) return;
    const ids = [...selIds];
    setMemos((prev) => prev.filter((m) => !ids.includes(m.id)));
    setSelIds([]);
    setSelectMode(false);
    try {
      await Promise.all(ids.map((id) => api(`/api/user/memos/${id}`, { method: "DELETE" })));
      setMemoError(null);
    } catch {
      setMemoError(t("cockpit.memoDeleteError"));
      void loadMemos();
    }
  }

  /** Pointer drag to reposition a sticker (desktop only); any movement voids
   *  the trailing click so click-to-place never fires after a drag. */
  function startDrag(event: React.PointerEvent<HTMLDivElement>, memo: Memo) {
    if (selectMode || isMobile || editingMemo === memo.id) return;
    const board = boardRef.current;
    if (!board) return;
    const rect = board.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const startX = event.clientX;
    const startY = event.clientY;
    event.preventDefault();
    let moved = false;
    didDrag.current = false;

    const clamp = (v: number) => Math.min(94, Math.max(2, v));
    const onMove = (ev: PointerEvent) => {
      moved = true;
      setDragPos({
        id: memo.id,
        x: clamp(memo.x + ((ev.clientX - startX) / rect.width) * 100),
        y: clamp(memo.y + ((ev.clientY - startY) / rect.height) * 100),
      });
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      didDrag.current = moved;
      if (moved) window.setTimeout(() => (didDrag.current = false), 50);
      const x = clamp(memo.x + ((ev.clientX - startX) / rect.width) * 100);
      const y = clamp(memo.y + ((ev.clientY - startY) / rect.height) * 100);
      setDragPos(null);
      void patchMemo(memo.id, { x, y }).catch(() => setMemoError(t("cockpit.memoSaveError")));
    };
    setDragPos({ id: memo.id, x: memo.x, y: memo.y });
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  /* Esc closes inline editing first, then the board itself. */
  useEffect(() => {
    if (!boardOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (editingMemo) {
        setEditingMemo(null);
        event.stopPropagation();
        return;
      }
      closeMemoBoard();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // closeMemoBoard is stable enough for this listener (it only sets state).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardOpen, editingMemo]);

  /* Clear the 3s focus halo, and scroll that sticker into view. */
  useEffect(() => {
    if (!focusMemoId) return;
    const board = boardRef.current;
    const el = board?.querySelector<HTMLElement>(`[data-memo-id="${focusMemoId}"]`);
    if (el && board) {
      board.scrollTo({
        top: Math.max(0, el.offsetTop - board.clientHeight / 2 + el.offsetHeight / 2),
        behavior: "smooth",
      });
    }
    const id = window.setTimeout(() => setFocusMemoId(null), 3000);
    return () => window.clearTimeout(id);
  }, [focusMemoId, boardOpen]);

  /* ---------- render ---------- */

  if (error && !data) {
    return (
      <div className="fc-page ck-page">
        <style>{COCKPIT_CSS}</style>
        <div className="ck-error">
          <p>{error}</p>
          <button type="button" className="ck-btn" onClick={() => void load()}>
            {t("cockpit.refresh")}
          </button>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="fc-page ck-page">
        <style>{COCKPIT_CSS}</style>
        <div className="ck-loading">{t("cockpit.loading")}</div>
      </div>
    );
  }

  return (
    <div className="fc-page ck-page">
      <style>{COCKPIT_CSS}</style>

      <div className="ck-scroll">
        {/* ---- hero: sky, moon, clock, next up ---- */}
        <section className="ck-sky" aria-label={t("cockpit.heroAria")}>
          <div className="ck-sky-left">
            <span className="ck-disc">
              <MoonDisc phase={phase} />
            </span>
            <div className="ck-moon">
              {/* Phase names are the lunar vocabulary in lib/moon.ts (English). */}
              <span className="ck-moon-name">{moonName(phase)}</span>
              <span className="ck-moon-meta">
                {t("cockpit.illuminated", { pct: illumination })}
              </span>
              <span className="ck-moon-meta">
                {t("cockpit.nextFull", { date: shortDate(fullIn, locale) })}
                {" · "}
                {t("cockpit.nextNew", { date: shortDate(newIn, locale) })}
              </span>
            </div>
          </div>

          <div className="ck-sky-mid">
            <span className="ck-weekday">
              {new Intl.DateTimeFormat(locale, {
                weekday: "long",
                day: "numeric",
                month: "long",
                year: "numeric",
                timeZone: tz,
              }).format(now)}
            </span>
            <span className="ck-clock">
              <span className="ck-clock-main">{clockTime(now, tz)}</span>
              <span className="ck-clock-secs">{timeParts(now, tz).s}</span>
            </span>
            <span className="ck-zone">
              {tz ?? "UTC"} · {utcOffsetLabel(now, tz)}
            </span>
          </div>

          <div className="ck-sky-right">
            <span className="ck-next-label">{t("cockpit.nextUp")}</span>
            {nextBlock ? (
              <>
                <span className="ck-next-title" title={nextBlock.title}>{nextBlock.title}</span>
                <span className="ck-next-row">
                  <span className="ck-next-time">{clockTime(nextBlock.start, tz)}</span>
                  <span className={`ck-chip${nextBlock.start <= now ? " is-live" : ""}`}>
                    {nextBlock.start <= now
                      ? t("cockpit.liveNow")
                      : countdownLabel(t, nextBlock.start.getTime() - now.getTime())}
                  </span>
                </span>
                <span className="ck-focus">
                  {nextBlock.start <= now
                    ? t("cockpit.inSession", { time: clockTime(nextBlock.end, tz) })
                    : t("cockpit.freeUntil", { time: clockTime(nextBlock.start, tz) })}
                </span>
              </>
            ) : (
              <>
                <span className="ck-next-title">{t("cockpit.noEvents")}</span>
                <span className="ck-next-row">
                  <span className="ck-next-time ck-next-time--empty" aria-hidden="true">
                    —
                  </span>
                  <span className="ck-chip is-idle">{t("cockpit.dayOpenChip")}</span>
                </span>
                <span className="ck-focus">{t("cockpit.dayOpenFree")}</span>
              </>
            )}
          </div>
        </section>

        {/* ---- four signal tiles: three readings the app can compute + the board ---- */}
        <div className="ck-stats">
          <div className="ck-stat ck-stat--ice">
            <span className="ck-stat-bar" aria-hidden="true" />
            <span className="ck-stat-k">{t("cockpit.tileBooked")}</span>
            <span className="ck-stat-val">{hmText(locale, bookedMinutes)}</span>
            <span className="ck-stat-sub">
              {lastEnd
                ? t("cockpit.tileLastEnds", {
                    count: blocks.length,
                    time: clockTime(lastEnd, tz),
                  })
                : t("cockpit.tileNoEvents")}
            </span>
            <Spark points={sparks.booked} tone="ice" />
          </div>

          <div className="ck-stat ck-stat--teal">
            <span className="ck-stat-bar" aria-hidden="true" />
            <span className="ck-stat-k">{t("cockpit.tileCreated")}</span>
            <span className="ck-stat-val">
              {sparks.created[sparks.created.length - 1] ?? 0}
              <small>{t("cockpit.unitTasks")}</small>
            </span>
            <span className="ck-stat-sub">
              {t("cockpit.tileCreatedWeek", { count: data?.new_tasks?.week ?? 0 })}
            </span>
            <Spark points={sparks.created} tone="teal" />
          </div>

          {/* The only tile that is a control: it opens the memo board. */}
          <button
            type="button"
            className="ck-stat ck-stat--memo"
            aria-haspopup="dialog"
            aria-expanded={boardOpen}
            aria-label={t("cockpit.memoBoardTitle")}
            onClick={() => openMemoBoard()}
          >
            <span className="ck-stat-k">{t("cockpit.statMemoBoard")}</span>
            <span className="ck-stat-val">
              {memoStats.notes.toLocaleString(locale)}
              <small>{t("cockpit.unitNotes")}</small>
            </span>
            <span className="ck-stat-sub">
              {memoStats.updated
                ? t("cockpit.memoUpdated", { when: agoLabel(t, memoStats.updated, now) })
                : t("cockpit.memoNoneYet")}
            </span>
            <span className="ck-stickers" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span className="ck-stat-open">{t("cockpit.openBoard")}</span>
          </button>
        </div>

        {/* ---- two columns ---- */}
        <div className="ck-cols">
          <div className="ck-col ck-col-left">
            <FlightPlan
              blocks={blocks}
              now={now}
              nowIndex={nowIndex}
              bookedMinutes={bookedMinutes}
              tz={tz}
              locale={locale}
              onOpenCalendar={() => navigate("/calendar")}
            />
          </div>

          <div className="ck-col ck-col-right">
            <QueuePanel
              cards={queueCards}
              allCards={cards}
              levels={levels}
              statuses={statuses}
              config={queueConfig}
              attrs={queueAttrs}
              rulesError={queueRulesError}
              onRulesChange={patchQueueRules}
              openCount={totals?.open_cards ?? cards.length}
              now={now}
              tz={tz}
              locale={locale}
              agentNames={agentNames}
              search={search}
              searchRef={searchRef}
              onSearch={setSearch}
              onOpenCard={setPeekId}
              onOpenBoard={() => navigate("/kanban")}
            />
            <TelemetryPanel
              agents={agents}
              now={now}
              locale={locale}
              onOpenAgents={() => navigate("/agents")}
            />
          </div>
        </div>
      </div>

      {/* ---- memo board pop-up: the memo tile is its only entry point ---- */}
      {boardOpen &&
        createPortal(
          <div
            className="ck-overlay"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) closeMemoBoard();
            }}
          >
            <div
              className="ck-modal ck-modal--memos"
              role="dialog"
              aria-modal="true"
              aria-label={t("cockpit.memoBoardTitle")}
            >
              <div className="ck-modal-head">
                <h2>{t("cockpit.memoBoardTitle")}</h2>
                <div className="ck-modal-tools">
                  <button
                    type="button"
                    className="ck-mboard-btn"
                    aria-pressed={selectMode}
                    onClick={() => {
                      setSelectMode((prev) => !prev);
                      setSelIds([]);
                      setEditingMemo(null);
                    }}
                  >
                    {selectMode ? t("cockpit.memoExitSelect") : t("cockpit.memoSelect")}
                  </button>
                  <button
                    type="button"
                    className="ck-memo-icon"
                    aria-label={t("cockpit.newMemo")}
                    title={t("cockpit.newMemo")}
                    onClick={() => void createMemo()}
                  >
                    +
                  </button>
                  <button
                    type="button"
                    className="ck-modal-close"
                    aria-label={t("common.close")}
                    onClick={closeMemoBoard}
                  >
                    ×
                  </button>
                </div>
              </div>

              {selectMode && (
                <div className="ck-selbar" role="status">
                  <span className="ck-selbar-count">
                    {t("cockpit.memoSelected", { count: selIds.length })}
                  </span>
                  <button
                    type="button"
                    className="ck-mboard-btn danger"
                    disabled={selIds.length === 0}
                    onClick={() => void deleteSelectedMemos()}
                  >
                    {t("cockpit.memoDelete")}
                  </button>
                </div>
              )}

              <div className="ck-modal-body ck-modal-body--board">
                {memoError && (
                  <p className="ck-inline-error" role="alert">
                    {memoError}
                  </p>
                )}
                <div
                  className="ck-mboard"
                  ref={boardRef}
                  onClick={(e) => {
                    if (selectMode || editingMemo) return;
                    const target = e.target as Element;
                    if (target.closest(".ck-sticker, .ck-mboard-btn, .ck-memo-icon")) return;
                    if (didDrag.current) {
                      didDrag.current = false;
                      return;
                    }
                    const board = boardRef.current;
                    if (!board) return;
                    const rect = board.getBoundingClientRect();
                    if (rect.width === 0 || rect.height === 0) return;
                    const clampPct = (v: number) => Math.min(94, Math.max(2, Math.round(v)));
                    void createMemo({
                      spot: {
                        x: clampPct(((e.clientX - rect.left) / rect.width) * 100),
                        y: clampPct(((e.clientY - rect.top) / rect.height) * 100),
                      },
                    });
                  }}
                >
                  {memos.length === 0 ? (
                    <p className="ck-board-empty">
                      <b>{t("cockpit.noMemos")}</b>
                      {isMobile
                        ? t("cockpit.memoBoardEmptyMobile")
                        : t("cockpit.memoBoardEmpty")}
                    </p>
                  ) : (
                    memos.map((memo) => {
                      const pos = positionOf(memo);
                      const editing = editingMemo === memo.id;
                      const selected = selectMode && selIds.includes(memo.id);
                      const flashing = focusMemoId === memo.id;
                      return (
                        <div
                          key={memo.id}
                          data-memo-id={memo.id}
                          className={`ck-sticker${dragPos?.id === memo.id ? " dragging" : ""}${
                            editing ? " editing" : ""
                          }${selectMode ? " selecting" : ""}${selected ? " selected" : ""}${
                            flashing ? " ck-sticker-flash" : ""
                          }`}
                          style={
                            isMobile
                              ? undefined
                              : { left: `calc(${pos.x}% - 88px)`, top: `calc(${pos.y}% - 48px)` }
                          }
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            startDrag(e, memo);
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (selectMode) {
                              if (editing) return;
                              e.preventDefault();
                              setSelIds((prev) =>
                                prev.includes(memo.id)
                                  ? prev.filter((id) => id !== memo.id)
                                  : [...prev, memo.id]
                              );
                              return;
                            }
                            /* The phone has no double-click, and its hint promises
                               "tap a memo to edit": open the editor on a single tap. */
                            if (isMobile && !editing) startEditing(memo);
                          }}
                          onDoubleClick={() => {
                            if (!selectMode && !editing) startEditing(memo);
                          }}
                        >
                          {selectMode && !editing && (
                            <span
                              className={`ck-stick-check${selected ? " on" : ""}`}
                              aria-hidden="true"
                            >
                              {selected ? "✓" : ""}
                            </span>
                          )}
                          {editing ? (
                            <>
                              <textarea
                                className="ck-stick-edit"
                                value={draft}
                                autoFocus
                                aria-label={t("cockpit.memoBoardTitle")}
                                onChange={(e) => setDraft(e.target.value)}
                                onPointerDown={(e) => e.stopPropagation()}
                                onBlur={() => commitEditing(memo)}
                                onKeyDown={(e) => {
                                  if (e.key === "Escape") {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setEditingMemo(null);
                                  }
                                }}
                              />
                              <button
                                type="button"
                                className="ck-stick-done"
                                onPointerDown={(e) => e.stopPropagation()}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={(e) => {
                                  /* Stop the click reaching the sticker's tap-to-edit. */
                                  e.stopPropagation();
                                  commitEditing(memo);
                                }}
                              >
                                {t("cockpit.done")}
                              </button>
                            </>
                          ) : (
                            <>
                              <p className="ck-stick-title" title={memo.title || undefined}>
                                {memo.title || t("cockpit.untitled")}
                              </p>
                              {memo.content && <p className="ck-stick-content">{memo.content}</p>}
                              <div className="ck-stick-date">
                                {shortDate(new Date(memo.createdAt), locale)}
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
                <p className="ck-board-hint">
                  {isMobile ? t("cockpit.memoPinHintMobile") : t("cockpit.memoPinHint")}
                </p>
              </div>
            </div>
          </div>,
          document.body
        )}

      {peekId && (
        <CardPeek
          cardId={peekId}
          onClose={() => setPeekId(null)}
          onChanged={() => {
            void load();
          }}
          cardStatuses={data?.kanban_statuses ?? []}
        />
      )}
    </div>
  );
}

/** "in 32m" / "in 1h 05m" — the chip beside the next-up time. */
function countdownLabel(
  t: (key: string, params?: Record<string, string | number>) => string,
  ms: number
): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return t("cockpit.inMinutes", { count: minutes });
  return t("cockpit.inHoursMinutes", {
    hours: Math.floor(minutes / 60),
    minutes: String(minutes % 60).padStart(2, "0"),
  });
}

/* ---------------------------------------------------------------------------
   Tile readouts
   ------------------------------------------------------------------------- */

/* "3h 45m" / "0h 00m" — the tile value. Hours and minutes are each formatted as
   a narrow unit in the user's locale, and the minutes keep two integer digits so
   a zero tile still reads "0h 00m" instead of collapsing to "0m". */
function hmText(locale: string, minutes: number): string {
  const total = Math.max(0, Math.round(minutes));
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  const hourPart = new Intl.NumberFormat(locale, {
    style: "unit",
    unit: "hour",
    unitDisplay: "narrow",
    maximumFractionDigits: 0,
  }).format(hours);
  const minutePart = new Intl.NumberFormat(locale, {
    style: "unit",
    unit: "minute",
    unitDisplay: "narrow",
    minimumIntegerDigits: 2,
    maximumFractionDigits: 0,
    useGrouping: false,
  }).format(mins);
  return `${hourPart} ${minutePart}`;
}

/** "updated 2h ago" — the coarse relative stamp the memo tile prints. */
function agoLabel(
  t: (key: string, params?: Record<string, string | number>) => string,
  iso: string,
  now: Date
): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return "";
  const minutes = Math.max(0, Math.round((now.getTime() - then) / 60_000));
  if (minutes < 1) return t("cockpit.agoNow");
  if (minutes < 60) return t("cockpit.agoMinutes", { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("cockpit.agoHours", { count: hours });
  const days = Math.floor(hours / 24);
  return days === 1 ? t("cockpit.agoDay") : t("cockpit.agoDays", { count: days });
}

/* ---------------------------------------------------------------------------
   Today's flight plan
   ------------------------------------------------------------------------- */

function FlightPlan({
  blocks,
  now,
  nowIndex,
  bookedMinutes,
  tz,
  locale,
  onOpenCalendar,
}: {
  blocks: Block[];
  now: Date;
  nowIndex: number;
  bookedMinutes: number;
  tz?: string;
  locale: string;
  onOpenCalendar: () => void;
}) {
  const { t } = useI18n();
  const hours = Math.floor(bookedMinutes / 60);
  const minutes = Math.round(bookedMinutes % 60);

  /* The tail of the day is part of the plan: if the last block ends before
     midnight, the timeline closes with one unhurried FREE row instead of just
     stopping. Under 15 minutes it is not worth a row. */
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  const lastEnd = blocks.length ? blocks[blocks.length - 1].end : null;
  const freeMinutes = lastEnd
    ? Math.round((midnight.getTime() - lastEnd.getTime()) / 60_000)
    : 0;
  const showFree = Boolean(lastEnd && lastEnd < midnight && freeMinutes >= 15);

  return (
    <section className="ck-panel ck-plan" aria-label={t("cockpit.flightPlan")}>
      <header className="ck-panel-head">
        <span className="ck-panel-title">{t("cockpit.flightPlan")}</span>
        <span className="ck-panel-meta">
          {t("cockpit.blocksBooked", { hours, minutes })}
        </span>
        <button type="button" className="ck-link" onClick={onOpenCalendar}>
          {t("cockpit.openCalendar")}
          <span aria-hidden="true"> →</span>
        </button>
      </header>

      {blocks.length === 0 ? (
        <>
          <div className="ck-plan-empty">
            <p className="ck-plan-empty-title">{t("cockpit.nothingBooked")}</p>
            <p className="ck-plan-empty-hint">{t("cockpit.nothingBookedHint")}</p>
          </div>
          {/* An empty day is just a statement: no blocks means no timeline, so no NOW rule. */}
        </>
      ) : (
        <ol className="ck-timeline">
          {blocks.map((block, index) => {
            const done = block.end <= now;
            const live = block.start <= now && now < block.end;
            return (
              <li key={`${block.id}-${block.start.toISOString()}`}>
                {/* Nothing has started yet: the rule opens the list. */}
                {index === 0 && nowIndex < 0 && <NowRule now={now} tz={tz} />}
                <div className={`ck-row${done ? " is-done" : ""}${live ? " is-live" : ""}`}>
                  <span className="ck-gut">{clockTime(block.start, tz)}</span>
                  <span className="ck-spine" aria-hidden="true">
                    <span className="ck-knob" />
                  </span>
                  <span className="ck-row-body">
                    <span className="ck-row-title">
                      {block.kind === "reminder" ? (
                        <BellIcon style={{ marginRight: 5, verticalAlign: "-1px" }} />
                      ) : null}
                      {block.title}
                    </span>
                    <span className="ck-row-meta">
                      {block.kind === "event"
                        ? durationText(locale, (block.end.getTime() - block.start.getTime()) / 60_000)
                        : ""}
                      {block.notes
                        ? `${block.kind === "event" ? " · " : ""}${block.notes}`
                        : ""}
                    </span>
                  </span>
                  {live && <span className="ck-chip is-live">{t("cockpit.liveNow")}</span>}
                  {block.kind === "reminder" && !live && (
                    <span className="ck-chip is-deadline">{t("cockpit.hardDeadline")}</span>
                  )}
                </div>
                {/* The rule follows the block that just started. */}
                {index === nowIndex && <NowRule now={now} tz={tz} />}
              </li>
            );
          })}

          {showFree && lastEnd && (
            <li className="ck-li--free">
              <div className="ck-row ck-row--free">
                <span className="ck-gut ck-gut--free">{t("cockpit.freeLabel")}</span>
                <span className="ck-spine ck-spine--free" aria-hidden="true" />
                <span className="ck-row-body">
                  <span className="ck-row-title">
                    {t("cockpit.freeUntilLabel", { time: clockTime(midnight, tz) })}
                  </span>
                  <span className="ck-row-meta">
                    {t("cockpit.freeMeta", {
                      duration: durationText(locale, freeMinutes),
                    })}
                  </span>
                </span>
              </div>
            </li>
          )}
        </ol>
      )}
    </section>
  );
}

function NowRule({ now, tz }: { now: Date; tz?: string }) {
  const { t } = useI18n();
  return (
    <div className="ck-now" role="presentation">
      <span className="ck-now-label">{t("cockpit.nowLabel", { time: clockTime(now, tz) })}</span>
      <span className="ck-now-spine">
        <span className="ck-now-dot" />
      </span>
      <span className="ck-now-line" />
    </div>
  );
}

/* ---------------------------------------------------------------------------
   My queue
   ------------------------------------------------------------------------- */

function QueuePanel({
  cards,
  allCards,
  levels,
  statuses,
  config,
  attrs,
  rulesError,
  onRulesChange,
  openCount,
  now,
  tz,
  locale,
  agentNames,
  search,
  searchRef,
  onSearch,
  onOpenCard,
  onOpenBoard,
}: {
  /** The queue as the panel shows it: filter → sort → row cap. */
  cards: CockpitKanbanItem[];
  /** Every card the cockpit payload carries — the search looks past the
   *  queue's filter with it, so a matching card the filter rejects can still
   *  surface (greyed) instead of silently not existing. */
  allCards: CockpitKanbanItem[];
  levels: PriorityLevel[];
  /** The board's own states (key, label, colour) — the queue's pills read
   *  these, never a fixed key table, so a renamed or recoloured state shows
   *  as the owner wrote it. */
  statuses: BoardStatus[];
  /** The saved rules in effect (this user's `queueRules`, or the defaults). */
  config: ViewConfigBag;
  /** What the sheets are told a field is — status, priority, due, title. */
  attrs: FiltAttr<CockpitKanbanItem>[];
  /** Set when the last save failed, so the strip never lies about persistence. */
  rulesError: string | null;
  /** Merge a change into the config and persist it per-user. */
  onRulesChange: (patch: Partial<ViewConfigBag>) => void;
  openCount: number;
  now: Date;
  tz?: string;
  locale: string;
  agentNames: Map<string, string>;
  /** The live query in the widget's search field ("" = no search). */
  search: string;
  searchRef: React.MutableRefObject<HTMLInputElement | null>;
  onSearch: (value: string) => void;
  onOpenCard: (id: string) => void;
  onOpenBoard: () => void;
}) {
  const { t } = useI18n();

  /* Which sheet, if any, is open over this widget. */
  const [sheet, setSheet] = useState<"filter" | "sort" | null>(null);

  /* Lane key -> the board's own row: one lookup per pill, rebuilt only when
     the payload's states change. */
  const statusByKey = useMemo(
    () => new Map(statuses.map((status) => [status.key, status])),
    [statuses]
  );

  /* The same value formatter the sheet uses for its rule rows, so the chip's
     wording is literally what the sheet shows — derived from the saved rules,
     never typed by hand. */
  function ruleValue(rule: ViewFilter): string {
    const raw = rule.value ?? "";
    const attr = attrs.find((candidate) => candidate.code === rule.attr);
    if (!attr) return raw;
    if (attr.kind === "date" || attr.kind === "datetime") return raw ? formatDue(raw) : "";
    const option = attr.options?.find((candidate) => candidate.value === raw);
    if (option) return option.label;
    return attr.labelOf ? attr.labelOf(raw) : raw;
  }

  /* "shows: …" — every complete rule in the saved filter, in the owner's own
     labels. Nothing saved (or nothing that survives a state rename) reads as
     "every card", which is also the truth. */
  const showsSegments = filterSummarySegments(
    {
      mode: config.filterLogic === "or" ? "or" : "and",
      rules: config.filters ?? [],
      groups: config.filterGroups ?? [],
    },
    attrs,
    ruleValue,
    t
  );
  const showsText =
    showsSegments.map((segment) => segment.text).join("").trim() || t("cockpit.queueShowsAll");
  const hasActiveFilters = showsSegments.length > 0;

  /* "sorts: …" — every saved rule, in order; the engine runs them all. */
  const sortsText = sortsSummary(config, attrs) || t("cockpit.queueSortsNone");

  /* A live query turns the list into search results over the payload's own
     cards (case-insensitive title match), split by the queue's CURRENT
     filter — the same rules the "shows:" chip reads. Fitting hits keep the
     queue's order at full strength; hits the filter rejects are appended
     greyed after the last fitting row, never interleaved. Empty query →
     `cards`, the queue exactly as it is. */
  const query = search.trim();
  const searching = query.length > 0;
  const needle = query.toLowerCase();

  /* Membership comes from the filter itself, not from the rendered rows, so a
     card the row cap held back still counts as fitting. */
  const fittingIds = useMemo(
    () => new Set(applyFilters(allCards, config, attrs).map((card) => card.id)),
    [allCards, config, attrs]
  );

  const results = useMemo(() => {
    if (!searching) return null;
    const matches = (card: CockpitKanbanItem) => card.title.toLowerCase().includes(needle);
    const fitting: CockpitKanbanItem[] = [];
    const outside: CockpitKanbanItem[] = [];
    const seen = new Set<string>();
    /* The queue's own rows first — their order is the queue's order. */
    for (const card of cards) {
      if (!matches(card)) continue;
      seen.add(card.id);
      fitting.push(card);
    }
    /* Then the rest of the payload in board order: a filter-fitting card the
       rendered list didn't reach stays normal, everything else lands greyed
       after the last fitting row. */
    for (const card of allCards) {
      if (seen.has(card.id) || !matches(card)) continue;
      seen.add(card.id);
      (fittingIds.has(card.id) ? fitting : outside).push(card);
    }
    return { fitting, outside };
  }, [searching, needle, cards, allCards, fittingIds]);

  /* One flat list to render: fitting rows in queue order, greyed rows last. */
  const rows = useMemo(
    () =>
      results
        ? [
            ...results.fitting.map((card) => ({ card, outside: false })),
            ...results.outside.map((card) => ({ card, outside: true })),
          ]
        : cards.map((card) => ({ card, outside: false })),
    [results, cards]
  );

  return (
    <section className="ck-panel ck-queue" aria-label={t("cockpit.myQueue")}>
      <header className="ck-panel-head">
        <span className="ck-panel-title">{t("cockpit.myQueue")}</span>
        <button type="button" className="ck-panel-meta ck-panel-meta--button" onClick={onOpenBoard}>
          {t("cockpit.openCount", { count: openCount })}
        </button>
        {/* What shows here / priority order — the same sheets the board opens. */}
        <button
          type="button"
          className="ck-q-btn"
          aria-label={t("cockpit.queueFilterAria")}
          aria-pressed={sheet === "filter"}
          onClick={() => setSheet(sheet === "filter" ? null : "filter")}
        >
          <svg
            width="13"
            height="13"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden="true"
          >
            <path d="M2 3h12l-4.6 5.4V13L6.6 11.6V8.4z" />
          </svg>
        </button>
        <button
          type="button"
          className="ck-q-btn"
          aria-label={t("cockpit.queueSortAria")}
          aria-pressed={sheet === "sort"}
          onClick={() => setSheet(sheet === "sort" ? null : "sort")}
        >
          <svg
            width="13"
            height="13"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden="true"
          >
            <path d="M4 3v10M4 13l-2.2-2.4M4 13l2.2-2.4M11 13V3M11 3l-2.2 2.4M11 3l2.2 2.4" />
          </svg>
        </button>
        {/* Replaces the completion ring: the ring's only job was to get you to the
            board, so the header now says so in words. */}
        <button
          type="button"
          className="ck-link"
          onClick={onOpenBoard}
        >
          {t("cockpit.openMissionControl")}
        </button>
      </header>

      {/* The rule strip: one chip per sheet, each showing its live summary. */}
      <div className="ck-q-rules">
        <button
          type="button"
          className={`ck-q-chip${hasActiveFilters ? " is-armed" : " is-idle"}`}
          onClick={() => setSheet("filter")}
        >
          <span className="ck-q-chip-lab">{t("cockpit.queueShows")}</span>
          <b>{showsText}</b>
        </button>
        <button
          type="button"
          className={`ck-q-chip${(config.sorts ?? []).length ? " is-armed" : " is-idle"}`}
          onClick={() => setSheet("sort")}
        >
          <span className="ck-q-chip-lab">{t("cockpit.queueSorts")}</span>
          <b>{sortsText}</b>
        </button>
      </div>
      {rulesError && (
        <p className="ck-inline-error" role="alert">
          {rulesError}
        </p>
      )}

      {sheet === "filter" && (
        <FilterRulesSheet
          title={t("cockpit.queueFilterTitle")}
          note={t("cockpit.queueFilterNote")}
          config={config}
          attrs={attrs}
          humanValue={ruleValue}
          onApply={(next) => {
            onRulesChange(next);
            setSheet(null);
          }}
          onClear={() => {
            onRulesChange({ filters: [], filterGroups: [], filterLogic: "and" });
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "sort" && (
        <SortRulesSheet
          title={t("cockpit.queueSortTitle")}
          note={t("cockpit.queueSortNote", { rows: QUEUE_ROWS, open: openCount })}
          sorts={config.sorts ?? []}
          attrs={attrs}
          presets={QUEUE_SORT_PRESETS}
          onApply={(sorts) => {
            onRulesChange({ sorts });
            setSheet(null);
          }}
          onClear={() => {
            onRulesChange({ sorts: [] });
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      )}

      {rows.length === 0 ? (
        <p className="ck-empty">
          {searching
            ? t("cockpit.searchEmpty")
            : hasActiveFilters
              ? t("cockpit.queueEmpty")
              : t("cockpit.boardNothing")}
        </p>
      ) : (
        <ul className="ck-q-list">
          {rows.map(({ card, outside }) => {
            /* The pill reads the board's OWN state row: its label, its colour.
               A key no row claims (state deleted under the card) falls back to
               the i18n table further down. */
            const state = statusByKey.get(card.column);
            const due = card.due_date ? new Date(card.due_date) : null;
            let dueText = "";
            if (due && !Number.isNaN(due.getTime())) {
              if (due < now) {
                dueText = t("cockpit.overdueBy", {
                  duration: durationText(locale, (now.getTime() - due.getTime()) / 60_000),
                });
              } else if (sameDay(due, now)) {
                dueText = t("cockpit.dueTodayAt", { time: clockTime(due, tz) });
              } else {
                dueText = t("cockpit.dueOn", { date: shortDate(due, locale) });
              }
            }
            const owner = card.assigned_to
              ? card.assigned_to === "user"
                ? t("nav.owner")
                : agentNames.get(card.assigned_to) ?? t("cockpit.unassigned")
              : t("cockpit.unassigned");
            /* Priority is a positional level index; index 0 is "none", which
               prints no chip at all. */
            const level = levelAt(levels, card.priority);
            const showLevel = Boolean(level && level.value > 0 && level.label);
            /* A greyed (outside-the-filter) hit still opens the card. */
            return (
              <li key={card.id}>
                <button
                  type="button"
                  className={outside ? "ck-q is-outside-queue" : "ck-q"}
                  onClick={() => onOpenCard(card.id)}
                >
                  <span
                    className="ck-q-bar"
                    aria-hidden="true"
                    style={{ background: level && level.value > 0 ? level.color : undefined }}
                  />
                  <span className="ck-q-body">
                    <span className="ck-q-top">
                      <span
                        className={`ck-q-pill ck-q-pill--${card.column}`}
                        style={state && isHexColour(state.color) ? tintChipStyle(state.color) : undefined}
                      >
                        {state?.label ?? t(`cockpit.column.${card.column}`)}
                      </span>
                      {showLevel && (
                        <span className="ck-q-p" style={{ color: level!.color }}>
                          {level!.label}
                        </span>
                      )}
                      <span className="ck-q-title">{card.title}</span>
                    </span>
                    <span className="ck-q-meta">
                      {dueText}
                      {dueText ? " · " : ""}
                      {owner}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {/* The capture row is now this widget's search bar — the ⌘K field's
          shell in the row's old slot. Enter no longer creates a card here. */}
      <div className="ck-capture">
        <div className="ck-capture-field">
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.8}
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="m16.5 16.5 4 4" strokeLinecap="round" />
          </svg>
          <input
            ref={searchRef}
            className="ck-capture-input"
            value={search}
            placeholder={t("cockpit.searchPlaceholder")}
            aria-label={t("cockpit.searchPlaceholder")}
            onChange={(event) => onSearch(event.target.value)}
          />
        </div>
      </div>
    </section>
  );
}

/* ---------------------------------------------------------------------------
   Telemetry — replaces the old Signals widget
   ------------------------------------------------------------------------- */

function TelemetryPanel({
  agents,
  now,
  locale,
  onOpenAgents,
}: {
  agents: CockpitTelemetryAgent[];
  now: Date;
  locale: string;
  onOpenAgents: () => void;
}) {
  const { t } = useI18n();
  const [searchParams] = useSearchParams();
  const currentAgentId = searchParams.get("agent");
  const listRef = useRef<HTMLUListElement | null>(null);
  const [scrollCue, setScrollCue] = useState({ start: 1, top: true, bottom: false });
  /* Bar pitch is snapped to whole device pixels, so it must be re-derived when
     the browser zoom (devicePixelRatio) changes without a reload. */
  const [dpr, setDpr] = useState(() => window.devicePixelRatio);
  useEffect(() => {
    const query = matchMedia(`(resolution: ${dpr}dppx)`);
    const onChange = () => setDpr(window.devicePixelRatio);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, [dpr]);

  const count = agents.length;
  const scrollable = count > TELEMETRY_VISIBLE_ROWS;
  /* Whole-device-pixel slot geometry for the bar strip (see the helper). */
  const barGeom = telemetryBarGeometry(dpr);

  /* A scroll cue must never point the wrong way: read the real scroll box and
     derive both the cut edges and which three rows the footer is counting. */
  const updateScrollCue = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const max = el.scrollHeight - el.clientHeight;
    const overflows = max > 1;
    const atTop = !overflows || el.scrollTop <= 1;
    const atBottom = !overflows || max - el.scrollTop <= 1;
    let start = 1;
    if (overflows) {
      const rows = el.children;
      const first = rows[0] as HTMLElement | undefined;
      const second = rows[1] as HTMLElement | undefined;
      const step = first && second ? second.offsetTop - first.offsetTop : 28;
      const lastStart = Math.max(1, count - (TELEMETRY_VISIBLE_ROWS - 1));
      start = atBottom
        ? lastStart
        : Math.min(
            lastStart,
            Math.max(1, 1 + Math.floor(el.scrollTop / Math.max(step, 1)))
          );
    }
    setScrollCue((prev) =>
      prev.start === start && prev.top === atTop && prev.bottom === atBottom
        ? prev
        : { start, top: atTop, bottom: atBottom }
    );
  }, [count]);

  useEffect(() => {
    updateScrollCue();
    const el = listRef.current;
    if (!el) return;
    el.addEventListener("scroll", updateScrollCue, { passive: true });
    window.addEventListener("resize", updateScrollCue);
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateScrollCue) : null;
    observer?.observe(el);
    return () => {
      el.removeEventListener("scroll", updateScrollCue);
      window.removeEventListener("resize", updateScrollCue);
      observer?.disconnect();
    };
  }, [updateScrollCue]);

  const firstRow = Math.min(
    scrollCue.start,
    Math.max(1, count - (TELEMETRY_VISIBLE_ROWS - 1))
  );
  const lastRow = Math.min(count, firstRow + TELEMETRY_VISIBLE_ROWS - 1);
  const above = firstRow - 1;
  const below = count - lastRow;
  const footer = `Rows ${firstRow}-${lastRow} of ${count}${
    above ? ` · ${above} above` : ""
  }${below ? ` · ${above ? `${below} more` : `scroll for ${below} more`}` : ""}`;

  return (
    <section className="ck-panel ck-tel" aria-label={t("cockpit.telemetry")}>
      <header className="ck-panel-head">
        <span className="ck-panel-title">{t("cockpit.telemetry")}</span>
        <span className="ck-panel-meta">{t("cockpit.window24h")}</span>
        <button type="button" className="ck-link" onClick={onOpenAgents}>
          {t("cockpit.agentsLink")}
        </button>
      </header>

      {agents.length === 0 ? (
        <p className="ck-empty">{t("nav.noAgents")}</p>
      ) : (
        <>
          <div className="ck-tel-body">
            {scrollable && !scrollCue.top && (
              <div className="ck-tel-fade ck-tel-fade--top" aria-hidden="true" />
            )}
            <ul
              ref={listRef}
              className="ck-agent-list"
              tabIndex={scrollable ? 0 : undefined}
              aria-label={
                scrollable
                  ? `${t("cockpit.telemetry")}, ${count} agents, scrollable`
                  : undefined
              }
            >
              {agents.map((agent, agentIndex) => {
                const last = agent.last_at ? new Date(agent.last_at) : null;
                const online = last ? now.getTime() - last.getTime() < ONLINE_WINDOW_MS : false;
                const max = Math.max(...agent.buckets, 1);
                const gradId = `ck-bar-grad-${agentIndex}`;
                const viewWidth =
                  Math.max(0, agent.buckets.length - 1) * barGeom.pitch + barGeom.width;
                /* Half a device pixel of blank on each side: without it the
                   first/last bar's outer antialias is clipped by the SVG
                   viewport and those two bars rasterise narrower. */
                const barPad = 0.5;
                return (
                  <li key={agent.id} className="ck-agent">
                    <span className={`ck-dot${online ? "" : " is-idle"}`} aria-hidden="true" />
                    <a
                      className="ck-agent-name"
                      href={`/agents?agent=${encodeURIComponent(agent.id)}`}
                      aria-current={agent.id === currentAgentId ? "true" : undefined}
                    >
                      <span className="ck-agent-label">{agent.name}</span>
                      <span className="ck-agent-chev" aria-hidden="true">
                        ›
                      </span>
                    </a>
                    <span className="ck-agent-meta">
                      {last
                        ? `${durationText(locale, Math.max(0, (now.getTime() - last.getTime()) / 60_000))} · ${t(
                            "cockpit.agentCalls",
                            { count: agent.calls }
                          )}`
                        : t("cockpit.agentIdle")}
                    </span>
                    {/* One SVG per row: slots sit on whole device-pixel stops in
                        the viewBox, so every bar rasterises to the same width at
                        any devicePixelRatio (page zoom included). */}
                    <svg
                      className="ck-bars"
                      aria-hidden="true"
                      width={(viewWidth + barPad * 2) / dpr}
                      height={14}
                      viewBox={`${-barPad} 0 ${viewWidth + barPad * 2} ${14 * dpr}`}
                      preserveAspectRatio="none"
                    >
                      <defs>
                        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0" stopColor="#7dd3fc" />
                          <stop offset="1" style={{ stopColor: "var(--frost-ice, #0ea5e9)" }} />
                        </linearGradient>
                      </defs>
                      {agent.buckets.map((value, index) => {
                        const barHeight = Math.max(1, (value / max) * 14);
                        return (
                          <rect
                            key={index}
                            x={index * barGeom.pitch}
                            y={(14 - barHeight) * dpr}
                            width={barGeom.width}
                            height={barHeight * dpr}
                            rx={dpr}
                            fill={`url(#${gradId})`}
                            opacity={value ? 1 : 0.18}
                          />
                        );
                      })}
                    </svg>
                  </li>
                );
              })}
            </ul>
            {scrollable && !scrollCue.bottom && (
              <div className="ck-tel-fade" aria-hidden="true" />
            )}
          </div>
          {scrollable && <p className="ck-panel-foot">{footer}</p>}
        </>
      )}
    </section>
  );
}

/* ---------------------------------------------------------------------------
   Styles — page-scoped, tokens only (no new palette).
   ------------------------------------------------------------------------- */

const COCKPIT_CSS = `
/* The deck owns the full column and scrolls internally: at 1440×900 the whole
   cockpit is on screen, and the app shell never grows a second scroll. */
.fc-page.ck-page {
  padding: 0;
  gap: 0;
  height: calc(100dvh - var(--fc-topbar-h, 56px));
  min-height: 0;
  overflow: hidden;
}

.ck-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 24px 16px;
  scrollbar-width: none;
}

.ck-scroll::-webkit-scrollbar {
  width: 0;
  height: 0;
}

/* ---------- hero ---------- */

.ck-sky {
  position: relative;
  flex: none;
  min-height: 142px;
  display: grid;
  grid-template-columns: 236px minmax(0, 1fr) 268px;
  align-items: center;
  gap: 0;
  padding: 0 26px;
  border: 1px solid rgba(6, 18, 38, 0.55);
  border-radius: 18px;
  overflow: hidden;
  color: #e8f2ff;
  background-image:
    radial-gradient(90% 140% at 78% 0%, rgba(14, 165, 233, 0.3) 0%, rgba(14, 165, 233, 0) 55%),
    linear-gradient(180deg, rgba(4, 10, 24, 0.58), rgba(4, 10, 24, 0.78)),
    url(/assets/sky_full.jpg);
  background-size: cover;
  background-position: center 78%;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.16),
    0 22px 44px -34px #06122a;
}

/* the band darkens at both ends so the outermost words stay legible */
.ck-sky::after {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: linear-gradient(
    90deg,
    rgba(4, 10, 24, 0.42),
    rgba(4, 10, 24, 0) 34%,
    rgba(4, 10, 24, 0) 62%,
    rgba(4, 10, 24, 0.48)
  );
}

.ck-sky > * {
  position: relative;
  z-index: 1;
}

.ck-sky-left {
  display: flex;
  align-items: center;
  gap: 15px;
  min-width: 0;
}

/* The disc keeps its own internals (.cmd-moon) — only the frame is resized, so
   the terminator maths never has to know about layout. The moon asset carries
   ~8% of empty sky around the disc, so the photo and the terminator are both
   scaled past the frame to hide it — and the frame's own ring is dropped. */
.ck-disc {
  position: relative;
  flex: none;
  width: 84px;
  height: 84px;
  border-radius: 50%;
  overflow: hidden;
  box-shadow:
    0 0 34px rgba(180, 214, 255, 0.22),
    0 0 70px rgba(120, 170, 255, 0.12);
}

.ck-disc .cmd-moon {
  width: 84px;
  height: 84px;
  border: 0;
  box-shadow: none;
}

/* The photo is centred in the disc and overscaled so the asset's own sky margin
   falls outside the circle — the mockup's img at scale(1.21). Without the
   translate the photo sits off-centre and the disc shows three corners of sky. */
.ck-disc .cmd-moon-photo {
  width: 100%;
  height: 100%;
  transform: translate(-50%, -50%) scale(1.21);
  transform-origin: 50% 50%;
}

.ck-disc .cmd-moon-term {
  /* NOT scaled: the terminator is drawn in the clip circle's own coordinates,
     so scaling it would push the ellipse arc outward and, at thin phases,
     swallow the crescent. Only the photo is overscaled. */
  transform: none;
}

.ck-moon {
  display: grid;
  gap: 1px;
  min-width: 0;
}

.ck-moon-name {
  font-size: 15px;
  font-weight: 500;
  letter-spacing: 0.01em;
  line-height: 1.15;
  color: #f2f8ff;
  white-space: nowrap;
}

.ck-moon-meta {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 9px;
  letter-spacing: 0.13em;
  text-transform: uppercase;
  color: rgba(226, 234, 255, 0.74);
  white-space: nowrap;
}

.ck-sky-mid {
  display: grid;
  justify-items: center;
  gap: 3px;
  min-width: 0;
}

.ck-weekday {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 9.5px;
  letter-spacing: 0.2em;
  text-transform: uppercase;
  color: rgba(226, 234, 255, 0.78);
  white-space: nowrap;
}

.ck-clock {
  display: flex;
  align-items: baseline;
  gap: 6px;
}

/* Tabular numerals: the clock must not twitch as the seconds roll. */
.ck-clock-main {
  font-size: 66px;
  font-weight: 300;
  line-height: 0.98;
  letter-spacing: -0.03em;
  font-variant-numeric: tabular-nums;
  color: #f7fbff;
  text-shadow: 0 2px 18px rgba(4, 12, 26, 0.55);
}

.ck-clock-secs {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  color: rgba(200, 224, 255, 0.72);
}

.ck-zone {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 9.5px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: rgba(190, 214, 244, 0.6);
  white-space: nowrap;
}

/* the next-up block is a ruled column, not a floating right-aligned card */
.ck-sky-right {
  display: grid;
  gap: 4px;
  justify-items: start;
  text-align: left;
  min-width: 0;
  padding-top: 10px;
  border-top: 1px solid rgba(255, 255, 255, 0.14);
}

.ck-next-label {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 9px;
  letter-spacing: 0.2em;
  text-transform: uppercase;
  color: rgba(190, 214, 244, 0.6);
}

.ck-next-title {
  font-size: 13.5px;
  font-weight: 600;
  color: #f4f9ff;
  max-width: 100%;
  /* Real card/event titles run long ("QA deck · Deep work: cockpit wiring"), so
     the hero allows two lines before it clips — the full text is also on the
     title attribute. */
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
  line-height: 1.22;
}

.ck-next-empty {
  color: rgba(214, 232, 255, 0.55);
  font-weight: 400;
}

.ck-next-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ck-next-time {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: rgba(226, 240, 255, 0.9);
}

.ck-chip {
  display: inline-flex;
  align-items: center;
  height: 17px;
  padding: 0 6px;
  border-radius: 5px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  background: rgba(255, 255, 255, 0.1);
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 8.5px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: rgba(233, 244, 255, 0.86);
  white-space: nowrap;
}

.ck-chip.is-live {
  border-color: rgba(45, 212, 191, 0.55);
  background: rgba(20, 184, 166, 0.22);
  color: #b8f5ee;
}

.ck-focus {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 9px;
  letter-spacing: 0.06em;
  color: rgba(190, 214, 244, 0.62);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}

/* ---------- signal tiles ----------
   Three equal cells: two readings the app computes, and the memo tile which is
   the only one that is a control — so it is dashed and outlined, not a white
   card, exactly like the approved render. */

.ck-stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 11px;
  flex: none;
}

.ck-stat {
  position: relative;
  display: grid;
  gap: 4px;
  min-height: 86px;
  padding: 9px 12px;
  border: 1px solid var(--frost-hair);
  border-radius: 12px;
  background: linear-gradient(180deg, #ffffff, #f8fafc);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
  overflow: hidden;
  text-align: left;
}

.ck-stat-k {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 8px;
  letter-spacing: 0.2em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ck-stat-val {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-size: 24px;
  font-weight: 500;
  line-height: 1;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
  color: var(--frost-ink);
}

.ck-stat-val small {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 9px;
  font-weight: 400;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
}

.ck-stat-sub {
  font-size: 11px;
  line-height: 1.32;
  color: var(--frost-ink-2, var(--frost-ink-3));
  /* The corner is the chart's, so the caption is padded away from it and left
     to wrap: the design wraps here rather than clipping the sentence. */
  padding-right: 76px;
}

/* the tile's 7-day line (design: .stat .spark) */
.ck-spark {
  position: absolute;
  right: 10px;
  bottom: 8px;
  opacity: 0.55;
}

.ck-spark--ice {
  color: var(--frost-ice);
}

.ck-spark--teal {
  color: var(--frost-teal);
}

.ck-spark--violet {
  color: #7c6cf0;
}

/* the 3px accent runs the full height of the tile's leading edge */
.ck-stat-bar {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 3px;
  background: var(--frost-ice);
}

.ck-stat--teal .ck-stat-bar {
  background: var(--frost-teal);
}

.ck-stat--violet .ck-stat-bar {
  background: #7c6cf0;
}

/* ---- the memo tile: ruled paper, dashed ice edge, a stack of note cards ---- */

.ck-stat--memo {
  cursor: pointer;
  font: inherit;
  color: inherit;
  border: 1px dashed rgba(14, 165, 233, 0.42);
  background:
    linear-gradient(rgba(14, 165, 233, 0.055) 1px, transparent 1px) 0 0 / 100% 28px,
    linear-gradient(180deg, #f6fbff, #eef7fd);
  transition: transform 0.14s ease, box-shadow 0.14s ease, border-color 0.14s ease;
}

.ck-stat--memo:hover {
  transform: translateY(-2px);
  border-color: rgba(14, 165, 233, 0.72);
  box-shadow: 0 16px 30px -22px rgba(2, 80, 120, 0.65);
}

.ck-stat--memo:focus-visible {
  outline: 2px solid var(--frost-ice);
  outline-offset: 2px;
}

.ck-stat--memo .ck-stat-k {
  color: var(--frost-ice-deep);
}

.ck-stat--memo .ck-stat-sub {
  padding-right: 74px;
}

.ck-stickers {
  position: absolute;
  right: 12px;
  top: 11px;
  display: flex;
  gap: 3px;
}

.ck-stickers i {
  position: relative;
  display: block;
  width: 15px;
  height: 19px;
  border-radius: 2px;
  border: 1px solid rgba(14, 165, 233, 0.3);
  background: linear-gradient(180deg, #ffffff, #eaf4fc);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.1);
}

.ck-stickers i::before {
  content: "";
  position: absolute;
  left: 0;
  top: 3px;
  width: 2px;
  height: 7px;
  background: var(--frost-ice);
  opacity: 0.55;
}

.ck-stickers i:nth-child(1) {
  transform: rotate(-3deg);
}

.ck-stickers i:nth-child(2) {
  transform: rotate(1.5deg);
}

.ck-stickers i:nth-child(3) {
  transform: rotate(-1deg);
}

.ck-stat-open {
  position: absolute;
  right: 11px;
  bottom: 9px;
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 8px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--frost-ice-deep);
}

/* ---------- columns ---------- */

.ck-cols {
  display: grid;
  grid-template-columns: minmax(0, 1.32fr) minmax(0, 1fr);
  gap: 12px;
  align-items: start;
}

/* Desktop only: the two columns end at their own content height on one shared
   baseline. The shorter column's closing panel absorbs the difference; nothing
   is stretched to the bottom of the window (owner's call — the deck is a
   dashboard, not a wall). */
@media (min-width: 861px) {
  .ck-cols {
    align-items: stretch;
  }

  .ck-col > .ck-panel:last-child {
    flex: 1 1 auto;
  }
}

.ck-col {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.ck-panel {
  display: flex;
  flex-direction: column;
  min-width: 0;
  border: 1px solid var(--frost-hair);
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.92);
  overflow: hidden;
}

.ck-panel-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--frost-hair-soft);
}

/* The queue header used to be sized by the 34px completion ring. Keeping its
   old height means removing the ring doesn't reflow the widgets below it. */
.ck-queue .ck-panel-head {
  min-height: 55px;
}

.ck-panel-title {
  font-size: 12px;
  font-weight: 600;
  letter-spacing: -0.005em;
  color: var(--frost-ink);
  white-space: nowrap;
}

.ck-panel-meta {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 9px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
  white-space: nowrap;
}

.ck-panel-meta--button {
  border: 0;
  background: none;
  padding: 0;
  cursor: pointer;
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 9px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
}

.ck-panel-meta--button:hover {
  color: var(--frost-ice-deep);
}

.ck-link {
  margin-left: auto;
  border: 0;
  background: none;
  padding: 0;
  font: inherit;
  font-size: 11px;
  font-weight: 500;
  color: var(--frost-ice-deep);
  cursor: pointer;
  white-space: nowrap;
}

.ck-link:hover {
  text-decoration: underline;
}

.ck-panel-foot {
  margin: 0;
  padding: 7px 14px 9px;
  border-top: 1px solid var(--frost-hair-soft);
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 9px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
}

.ck-empty {
  margin: 0;
  padding: 16px 14px;
  font-size: 11.5px;
  color: var(--frost-ink-3);
}

.ck-inline-error {
  margin: 0;
  padding: 8px 14px;
  font-size: 11px;
  color: #b91c1c;
  background: rgba(239, 68, 68, 0.07);
  border-bottom: 1px solid rgba(239, 68, 68, 0.16);
}

/* ---------- flight plan ----------
   A hairline spine with knobs, no cards: the day reads as one continuous line,
   and the unbooked tail (FREE) grows to absorb the panel's leftover height. */

.ck-timeline {
  list-style: none;
  margin: 0;
  padding: 2px 0;
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
}

.ck-row {
  display: grid;
  /* Four columns, not three: the row's trailing chips (LIVE NOW, Hard deadline)
     are the grid's 4th child, and with only three tracks defined they used to
     wrap onto an implicit row 2, column 1 — inside the 62px time gutter, flush
     against the panel edge, with their nowrap text spilling out of the chip. */
  grid-template-columns: 62px 18px minmax(0, 1fr) auto;
  align-items: start;
  padding: 8px 14px 8px 0;
  position: relative;
}

.ck-gut {
  flex: none;
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 10px;
  letter-spacing: 0.02em;
  font-variant-numeric: tabular-nums;
  color: var(--frost-ink-3);
  text-align: right;
  padding-top: 2px;
}

/* the spine is a single hairline drawn per row; the knob sits on it */
.ck-spine {
  position: relative;
  align-self: stretch;
  min-height: 34px;
  display: grid;
  justify-items: center;
}

.ck-spine::before {
  content: "";
  position: absolute;
  top: 0;
  bottom: -12px;
  width: 1px;
  background: var(--frost-hair);
}

/* the spine stops on the plan's last row */
.ck-timeline > li:last-child .ck-row:not(.ck-row--free) .ck-spine::before {
  display: none;
}

/* the free row is the one row that grows, so the plan fills its column */
.ck-li--free {
  flex: 1 1 auto;
  display: flex;
  min-height: 0;
}

.ck-li--free > .ck-row {
  flex: 1 1 auto;
  width: 100%;
}

.ck-knob {
  width: 9px;
  height: 9px;
  margin-top: 3px;
  border-radius: 999px;
  border: 1.5px solid var(--frost-ice);
  background: #ffffff;
  position: relative;
  z-index: 1;
}

/* the unbooked tail: dashed spine, hollow gap dot, and it takes the slack */
.ck-row--free {
  flex: 1 1 auto;
  align-items: stretch;
}

.ck-gut--free {
  font-size: 8.5px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
}

.ck-spine--free::before {
  background: transparent;
  background-image: repeating-linear-gradient(
    180deg,
    rgba(15, 23, 42, 0.18) 0 4px,
    transparent 4px 9px
  );
  background-repeat: no-repeat;
  background-position: center;
}

.ck-row--free .ck-knob {
  display: none;
}

.ck-row-body {
  display: grid;
  min-width: 0;
  gap: 0;
  padding-left: 10px;
}

.ck-row-title {
  font-size: 13px;
  font-weight: 540;
  letter-spacing: -0.008em;
  color: var(--frost-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ck-row--free .ck-row-title {
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0.01em;
  color: var(--frost-ink-3);
}

/* empty day: a centred statement, never a ghost row */
.ck-plan-empty {
  flex: 1 1 auto;
  display: grid;
  place-content: center;
  gap: 5px;
  padding: 26px 14px;
  text-align: center;
}

.ck-plan-empty-title {
  margin: 0;
  font-size: 13px;
  font-weight: 520;
  color: var(--frost-ink-2, var(--frost-ink));
}

.ck-plan-empty-hint {
  margin: 0;
  font-size: 12.5px;
  color: var(--frost-ink-3);
}

.ck-row-meta {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 9px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ck-row.is-done .ck-row-title {
  text-decoration: line-through;
  color: var(--frost-ink-3);
}

.ck-row.is-done .ck-knob {
  border-color: var(--frost-hair-strong);
  background: transparent;
}

.ck-row.is-live .ck-knob {
  border-color: var(--frost-teal);
  background: var(--frost-teal);
  box-shadow: 0 0 0 3px rgba(20, 184, 166, 0.18);
}

.ck-row.is-live .ck-row-title {
  color: #0f766e;
  font-weight: 600;
}

/* panel chips are ink-on-paper, not the hero's light-on-dark treatment */
.ck-row .ck-chip {
  flex: none;
  grid-column: 4;
  justify-self: end;
  align-self: center;
  color: #0f766e;
  border-color: rgba(20, 184, 166, 0.4);
  background: rgba(20, 184, 166, 0.12);
}

.ck-row .ck-chip.is-deadline {
  color: #b45309;
  border-color: rgba(245, 158, 11, 0.4);
  background: rgba(245, 158, 11, 0.12);
}

/* the NOW rule: mono label, gradient hairline, teal dot */
.ck-now {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 2px 0;
}

/* Same gutter + spine widths as .ck-row so the NOW marker sits exactly on the
   timeline it interrupts, with the dot at the start of the rule (as in the
   mockup) rather than floating at the right edge of the panel. */
.ck-now-label {
  flex: none;
  width: 62px;
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 8.5px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: #0f766e;
  text-align: right;
  padding-right: 2px;
  white-space: nowrap;
}

.ck-now-spine {
  flex: none;
  width: 18px;
  display: grid;
  place-items: center;
}

.ck-now-line {
  flex: 1 1 auto;
  height: 1px;
  margin-left: 10px;
  background: linear-gradient(90deg, rgba(20, 184, 166, 0.55), rgba(20, 184, 166, 0.06));
}

.ck-now-dot {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--frost-teal);
  box-shadow: 0 0 0 3px rgba(20, 184, 166, 0.14);
}

/* ---------- queue ---------- */

.ck-ring {
  position: relative;
  flex: none;
  width: 34px;
  height: 34px;
  margin-left: auto;
  display: grid;
  place-items: center;
}

.ck-ring svg {
  width: 34px;
  height: 34px;
  transform: rotate(-90deg);
}

.ck-ring-track {
  fill: none;
  stroke: var(--frost-hair);
  stroke-width: 3;
}

.ck-ring-fill {
  fill: none;
  stroke: var(--frost-teal);
  stroke-width: 3;
  stroke-linecap: round;
}

.ck-ring-pct {
  position: absolute;
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 8.5px;
  font-variant-numeric: tabular-nums;
  color: var(--frost-ink-2);
}

/* ---- the queue's rule controls (stage 22b) ------------------------------ */

.ck-q-btn {
  flex: none;
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid var(--frost-hair);
  border-radius: 8px;
  background: var(--frost-panel-flat);
  color: var(--frost-ink-3);
  cursor: pointer;
}

.ck-q-btn:hover,
.ck-q-btn[aria-pressed="true"] {
  color: var(--frost-ice-deep);
  border-color: rgba(14, 165, 233, 0.45);
  background: var(--frost-ice-wash);
}

.ck-q-rules {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 5px 14px;
  border-bottom: 1px solid var(--frost-hair-soft);
  background: var(--frost-panel-2);
}

.ck-q-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100%;
  height: 20px;
  padding: 0 8px;
  overflow: hidden;
  border: 1px solid var(--frost-hair);
  border-radius: 6px;
  background: var(--frost-panel-flat);
  font-family: var(--frost-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  white-space: nowrap;
  color: var(--frost-ink-2);
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
}

/* the label is the quiet half, the value is the data */
.ck-q-chip-lab { flex: none; color: var(--frost-ink-3); }

.ck-q-chip b {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
  letter-spacing: 0.03em;
  color: var(--frost-ink);
}

/* the board's own armed language: an ice marker, ice hairline, ice-deep label */
.ck-q-chip::before {
  content: "";
  flex: none;
  width: 5px;
  height: 5px;
  border-radius: 1.5px;
  background: var(--frost-ice);
}
.ck-q-chip.is-idle::before { background: var(--frost-hair-strong); }
.ck-q-chip.is-armed {
  border-color: rgba(14, 165, 233, 0.45);
  background: var(--frost-panel-flat);
  color: var(--frost-ice-deep);
}
.ck-q-chip.is-armed b { color: var(--frost-ice-deep); }
.ck-q-chip.is-idle b { color: var(--frost-ink-3); font-weight: 500; }

.ck-q-chip:hover {
  border-color: rgba(14, 165, 233, 0.45);
  background: var(--frost-ice-wash);
}
.ck-q-chip:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 1px; }

.ck-q-list {
  list-style: none;
  margin: 0;
  padding: 6px 0;
  /* Four rows is what the panel shows at rest; the rest of the matching queue is
     reachable by scrolling inside the list rather than by growing the widget. */
  max-height: 187px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-gutter: stable;
}

.ck-q {
  position: relative;
  display: flex;
  width: 100%;
  gap: 10px;
  padding: 6px 12px 6px 14px;
  border: 0;
  background: none;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.ck-q:hover {
  background: var(--frost-ice-wash);
}

/* Search hits that sit OUTSIDE the queue's current filter: the same row at
   half strength, with the priority bar dropped to the hairline so a colour
   never reads as "the queue shows this". The inline bar colour wins by
   default, hence !important — one hook de-emphasises the whole row. */
.ck-q.is-outside-queue {
  opacity: 0.45;
}

.ck-q.is-outside-queue .ck-q-bar {
  background: var(--frost-hair) !important;
}

.ck-q-bar {
  position: absolute;
  left: 0;
  top: 7px;
  bottom: 7px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: rgba(15, 23, 42, 0.18);
}

.ck-q--p0 .ck-q-bar {
  background: #ef4444;
}

.ck-q--p1 .ck-q-bar {
  background: var(--frost-amber, #f59e0b);
}

.ck-q--p2 .ck-q-bar {
  background: var(--frost-ice);
}

.ck-q-body {
  display: grid;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}

.ck-q-top {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.ck-q-pill {
  flex: none;
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid var(--frost-hair);
  background: var(--frost-panel-2);
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 8px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
  white-space: nowrap;
}

.ck-q-pill--doing {
  border-color: rgba(20, 184, 166, 0.4);
  background: rgba(20, 184, 166, 0.1);
  color: #0f766e;
}

.ck-q-pill--review {
  border-color: rgba(14, 165, 233, 0.4);
  background: rgba(14, 165, 233, 0.09);
  color: #0369a1;
}

.ck-q-p {
  flex: none;
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 8.5px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--frost-ink-3);
}

.ck-q-title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--frost-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ck-q-meta {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 9px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* The row's slot is unchanged (1.5 + 30 + 1.5 + 1px border = 34px); only
   its content swapped from a bare capture input to the search field. */
.ck-capture {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: auto;
  padding: 1.5px 12px;
  border-top: 1px solid var(--frost-hair-soft);
  background: var(--frost-panel-2);
}

/* The board's .kb-search metrics, which is the control this bar is: one
   hairline edge of its own, a flat plate, no stacked translucency. */
.ck-capture-field {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 auto;
  min-width: 0;
  height: 30px;
  padding: 0 9px 0 10px;
  border: 1px solid var(--frost-hair-strong);
  border-radius: 6px;
  background: var(--frost-panel-flat);
  color: var(--frost-ink-3);
  transition: border-color 0.14s ease, background 0.14s ease, box-shadow 0.14s ease;
}

.ck-capture-field:hover { border-color: rgba(14, 165, 233, 0.45); }

.ck-capture-field:focus-within {
  border-color: var(--frost-ice);
  background: #ffffff;
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.14);
}

.ck-capture-field svg {
  flex: none;
  width: 12px;
  height: 12px;
  color: var(--frost-ink-3);
  stroke-width: 1.8;
  transition: color 0.14s ease;
}
.ck-capture-field:hover svg,
.ck-capture-field:focus-within svg { color: var(--frost-ice-deep); }

.ck-capture-input {
  flex: 1 1 auto;
  min-width: 0;
  border: 0;
  background: transparent;
  font-family: var(--frost-mono);
  font-size: 12.5px;
  letter-spacing: 0.02em;
  color: var(--frost-ink);
  outline: none;
}

.ck-capture-input::placeholder {
  font-family: var(--frost-mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
}

/* ---------- telemetry ---------- */

.ck-tel-body {
  position: relative;
}

/* Three rows are a viewport, not a data cap: every agent stays reachable.
   106 = 8 top + 3×22 rows + 2×6 gaps + 12 bottom + 8 reserved peek. */
.ck-agent-list {
  list-style: none;
  margin: 0;
  padding: 8px 14px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 106px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: rgba(15, 23, 42, 0.22) transparent;
}

.ck-agent-list:focus-visible {
  outline: 2px solid var(--frost-ice);
  outline-offset: -2px;
  border-radius: 6px;
}

.ck-agent-list::-webkit-scrollbar {
  width: 6px;
}

.ck-agent-list::-webkit-scrollbar-track {
  background: transparent;
}

.ck-agent-list::-webkit-scrollbar-thumb {
  background: rgba(15, 23, 42, 0.22);
  border-radius: 999px;
}

.ck-agent {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  min-height: 22px;
}

.ck-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--frost-teal);
  box-shadow: 0 0 0 3px rgba(20, 184, 166, 0.14);
}

.ck-dot.is-idle {
  background: rgba(15, 23, 42, 0.24);
  box-shadow: none;
}

/* The name is a row label that happens to be a link: no padding box, no fill,
   no border. The label ellipsises in its own span so the chevron never clips. */
.ck-agent-name {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  max-width: 40%;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--frost-ink);
  text-decoration: none;
  border-radius: 4px;
}

.ck-agent-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ck-agent-chev {
  flex: none;
  margin-left: 3px;
  font-size: 11px;
  line-height: 1;
  color: var(--frost-ink-3);
  transition: transform 0.12s ease, color 0.12s ease;
}

/* Keep visited pinned to ink, but let hover/focus still win. */
.ck-agent-name:visited {
  color: var(--frost-ink);
}

.ck-agent-name:hover {
  color: var(--frost-ice-deep);
}

.ck-agent-name:hover .ck-agent-label {
  text-decoration: underline;
  text-underline-offset: 2px;
  text-decoration-thickness: 1px;
}

.ck-agent-name:hover .ck-agent-chev {
  color: var(--frost-ice-deep);
  transform: translateX(1px);
}

.ck-agent-name:focus-visible {
  outline: 2px solid var(--frost-ice);
  outline-offset: 2px;
  color: var(--frost-ice-deep);
}

.ck-agent-name:focus-visible .ck-agent-label {
  text-decoration: underline;
  text-underline-offset: 2px;
}

.ck-agent-name:focus-visible .ck-agent-chev {
  color: var(--frost-ice-deep);
}

.ck-agent-name[aria-current] {
  color: var(--frost-ice-deep);
  font-weight: 600;
}

.ck-agent-name[aria-current] .ck-agent-chev {
  color: var(--frost-ice-deep);
}

/* A 14px peek of the next row plus a fade on whichever edge is cut. */
.ck-tel-fade {
  position: absolute;
  left: 0;
  right: 6px;
  bottom: 0;
  height: 14px;
  pointer-events: none;
  background: linear-gradient(
    180deg,
    rgba(255, 255, 255, 0) 0%,
    rgba(255, 255, 255, 0.96) 100%
  );
}

.ck-tel-fade--top {
  top: 0;
  bottom: auto;
  transform: scaleY(-1);
}

.ck-agent-meta {
  flex: 1 1 auto;
  min-width: 0;
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 9px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* The strip is a single SVG per row whose viewBox is in device pixels: each
   bar's slot starts on an integer device-pixel stop, so every bar covers the
   same span at any devicePixelRatio, including fractional page zoom. Its
   geometry comes from telemetryBarGeometry(); heights and opacity stay the
   same encoding as before. */
.ck-bars {
  flex: none;
  display: block;
  width: auto;
  height: 14px;
  overflow: visible;
}

/* ---------- states ---------- */

.ck-loading,
.ck-error {
  margin: auto;
  padding: 24px;
  text-align: center;
  font-size: 12px;
  color: var(--frost-ink-3);
}

.ck-btn {
  margin-top: 10px;
  padding: 6px 12px;
  border: 1px solid var(--frost-hair);
  border-radius: 8px;
  background: #ffffff;
  font: inherit;
  font-size: 11.5px;
  color: var(--frost-ink);
  cursor: pointer;
}

/* ---------- ≤860px: one column, the design's reading order ---------- */

@media (max-width: 860px) {
  .fc-page.ck-page {
    height: auto;
    min-height: 0;
    overflow: visible;
  }

  .ck-scroll {
    overflow: visible;
    /* the fixed bottom tab bar would sit on top of the last panel otherwise */
    padding: 12px 14px calc(96px + env(safe-area-inset-bottom));
    gap: 10px;
  }

  .ck-sky {
    /* One column: the moon, the next-up block and the clock each own a full
       row, so the captions never compete with the event title for width. */
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas:
      "moon"
      "next"
      "clock";
    gap: 10px 12px;
    padding: 14px 16px;
    min-height: 0;
  }

  .ck-sky-left {
    grid-area: moon;
    gap: 10px;
  }

  .ck-disc,
  .ck-disc .cmd-moon {
    width: 46px;
    height: 46px;
  }

  .ck-moon-name {
    font-size: 12.5px;
  }

  .ck-moon-meta {
    font-size: 8.5px;
  }

  .ck-sky-mid {
    grid-area: clock;
    justify-items: start;
    padding-top: 2px;
  }

  .ck-clock-main {
    font-size: 44px;
  }

  .ck-clock-secs {
    font-size: 11px;
  }

  .ck-weekday {
    font-size: 10px;
  }

  .ck-sky-right {
    grid-area: next;
    /* Full-width row: the event title gets the whole line to wrap into, which
       is what lets it give way instead of the moon captions. */
    justify-items: start;
    text-align: left;
    min-width: 0;
    grid-template-columns: minmax(0, 1fr);
  }

  .ck-sky-right > * {
    min-width: 0;
    max-width: 100%;
  }

  .ck-next-title {
    font-size: 12px;
    /* CJK and long unbroken Latin names wrap instead of painting over the
       moon column; the two-line clamp above still bounds the height. */
    overflow-wrap: anywhere;
    word-break: break-word;
  }

  .ck-next-row {
    flex-wrap: wrap;
    min-width: 0;
    max-width: 100%;
  }

  /* The moon owns a full row now: no ellipsis here, ever. The phase name and
     both caption lines render at their natural width. */
  .ck-moon {
    grid-template-columns: minmax(0, 1fr);
  }

  .ck-stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }

  /* the tile is narrower here, so the line shrinks and the caption gives back
     the room it took — both stay on the 66×20 grid and simply draw smaller */
  .ck-spark {
    width: 54px;
    height: 16px;
    right: 9px;
    bottom: 7px;
    opacity: 0.85;
  }

  .ck-stat-sub {
    font-size: 10px;
    padding-right: 66px;
  }

  .ck-stat--memo .ck-stat-sub {
    padding-right: 60px;
  }

  .ck-cols {
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
  }

  /* the two rhythm columns dissolve so the three panels can be re-ordered
     without nesting them twice: flight plan → queue → telemetry */
  .ck-col {
    display: contents;
  }

  .ck-plan {
    order: 1;
  }

  /* Flight plan header: three children cannot share 390px, so the title owns
     line one and the duration + link share line two. The link keeps its 44px
     tap target from the rule below; margin-left:auto keeps it right-aligned. */
  .ck-plan .ck-panel-head {
    flex-wrap: wrap;
    align-items: center;
    row-gap: 4px;
  }

  .ck-plan .ck-panel-title {
    flex: 1 1 100%;
    min-width: 0;
    white-space: normal;
  }

  .ck-plan .ck-panel-meta {
    min-width: 0;
    /* the duration itself must never be clipped */
    white-space: nowrap;
  }

  .ck-queue {
    order: 2;
  }

  .ck-tel {
    order: 3;
  }

  .ck-q {
    min-height: 44px;
  }

  .ck-link,
  .ck-panel-meta--button {
    min-height: 44px;
    min-width: 44px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  /* the two rule buttons are the same tap targets as the rest of the deck */
  .ck-q-btn {
    width: 44px;
    height: 44px;
  }

  .ck-capture {
    padding: 4px 12px;
  }

  /* The field carries the tap target now that the input lives inside it. */
  .ck-capture-field {
    height: 44px;
    border-radius: 6px;
  }

  /* 16px: above the iOS zoom threshold */
  .ck-capture-input {
    font-size: 16px;
  }
  .ck-capture-input::placeholder {
    font-size: 10.5px;
  }

  /* the two rule chips get a legal touch target (40px plate).
     overflow must go visible or the plate is clipped away: the value still
     truncates, because the <b> owns its own ellipsis. */
  .ck-q-rules {
    padding: 8px 14px;
  }
  .ck-q-chip {
    position: relative;
    height: 26px;
    padding: 0 9px;
    font-size: 10px;
    overflow: visible;
  }
  .ck-q-chip::after { content: ""; position: absolute; inset: -7px 0; }
}

@media (max-width: 420px) {
  .ck-clock-main {
    font-size: 38px;
  }

  .ck-agent-name {
    max-width: 34%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ck-stat,
  .ck-chip,
  .ck-knob {
    transition: none;
  }
}

/* ---------------------------------------------------------------------------
   Memo board pop-up — restored from the shipped design (1eca020 / b4a9667).
   Pale-blue ruled board, paper stickers with an ice tab, ±0.8° alternating tilt.
   Opened only from the memo tile; it is a dialog, not a page.
   ------------------------------------------------------------------------- */

.ck-overlay {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgba(15, 23, 42, 0.28);
  backdrop-filter: blur(2px);
}

.ck-modal {
  display: flex;
  flex-direction: column;
  width: min(560px, 100%);
  max-height: min(80vh, 640px);
  overflow: hidden;
  border: 1px solid var(--frost-hair);
  border-radius: 14px;
  background: #fff;
  box-shadow: 0 24px 60px rgba(15, 23, 42, 0.24);
}

/* 560px is too narrow for eight stickers, so the board is wider than a form. */
.ck-modal--memos {
  width: min(720px, 100%);
}

.ck-modal-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--frost-hair-soft);
}

.ck-modal-head h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 560;
  letter-spacing: -0.005em;
}

.ck-modal-tools {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 6px;
}

.ck-mboard-btn {
  min-height: 30px;
  padding: 6px 10px;
  border: 1px solid var(--frost-hair);
  border-radius: 8px;
  background: linear-gradient(180deg, #fff, #f8fafc);
  color: var(--frost-ink-2);
  font-family: var(--frost-mono);
  font-size: 9px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  cursor: pointer;
}

.ck-mboard-btn[aria-pressed="true"] {
  border-color: rgba(14, 165, 233, 0.5);
  color: var(--frost-ice-deep);
}

.ck-mboard-btn.danger {
  color: var(--frost-rose);
}

.ck-mboard-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.ck-memo-icon {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border: 1px solid var(--frost-hair);
  border-radius: 8px;
  background: linear-gradient(180deg, #fff, #f8fafc);
  color: var(--frost-ice-deep);
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}

.ck-modal-close {
  width: 30px;
  height: 30px;
  border: 0;
  background: none;
  color: var(--frost-ink-3);
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
}

.ck-selbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--frost-hair-soft);
  background: #f8fafc;
}

.ck-selbar-count {
  font-family: var(--frost-mono);
  font-size: 10px;
  color: var(--frost-ink-2);
}

.ck-modal-body {
  padding: 12px 14px;
  overflow: auto;
}

.ck-modal-body--board {
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 0;
}

/* The board itself: pale blue wash with 28px rule lines — the "blue gradient". */
.ck-mboard {
  position: relative;
  height: 54vh;
  min-height: 300px;
  overflow: auto;
  background:
    linear-gradient(rgba(14, 165, 233, 0.05) 1px, transparent 1px) 0 0 / 100% 28px,
    rgba(240, 246, 252, 0.6);
}

/* A sticker: paper sheet, ice tab on the left edge, hairline tilt. */
.ck-sticker {
  position: absolute;
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 176px;
  min-height: 96px;
  padding: 9px 11px 9px 15px;
  border: 1px solid rgba(14, 165, 233, 0.18);
  border-radius: 3px;
  background: linear-gradient(180deg, rgba(248, 252, 255, 0.98), rgba(235, 245, 252, 0.94));
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.12);
  cursor: grab;
  user-select: none;
  overflow: hidden;
}

.ck-sticker::before {
  content: "";
  position: absolute;
  left: -4px;
  top: 14px;
  width: 8px;
  height: 28px;
  border-radius: 1px;
  background: var(--frost-ice);
  opacity: 0.55;
  clip-path: polygon(0 0, 100% 12%, 70% 100%, 0 100%);
}

.ck-sticker:nth-child(odd) {
  transform: rotate(-0.8deg);
}

.ck-sticker:nth-child(even) {
  transform: rotate(0.8deg);
}

.ck-sticker:hover {
  z-index: 4;
  box-shadow: 0 10px 24px rgba(15, 23, 42, 0.16);
}

.ck-sticker.dragging {
  z-index: 5;
  cursor: grabbing;
  box-shadow: 0 16px 36px rgba(15, 23, 42, 0.2);
}

.ck-sticker.selecting {
  cursor: pointer;
}

/* The sheet being edited must sit above its neighbours — the textarea is the
   whole point of the state. */
.ck-sticker.editing {
  z-index: 6;
  cursor: default;
}

.ck-sticker.selected {
  border-color: var(--frost-ice);
  box-shadow: 0 0 0 2px rgba(14, 165, 233, 0.35), 0 8px 22px rgba(15, 23, 42, 0.12);
}

.ck-sticker-flash {
  animation: ck-flash 3s ease-out;
}

@keyframes ck-flash {
  0%,
  60% {
    box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.5), 0 8px 22px rgba(15, 23, 42, 0.12);
  }
  100% {
    box-shadow: 0 8px 22px rgba(15, 23, 42, 0.12);
  }
}

.ck-stick-check {
  position: absolute;
  top: 6px;
  right: 6px;
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border: 1.5px solid var(--frost-hair);
  border-radius: 50%;
  background: #fff;
  color: #fff;
  font-size: 11px;
}

.ck-stick-check.on {
  border-color: var(--frost-ice);
  background: var(--frost-ice);
}

.ck-stick-title {
  margin: 0;
  padding-right: 16px;
  font-size: 12.6px;
  font-weight: 560;
  letter-spacing: -0.005em;
  /* A long title must not stretch the sticker: clamp to two lines like the
     approved mockup, with the full text on the element's title attribute. */
  overflow: hidden;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
}

.ck-stick-content {
  margin: 0;
  font-size: 11.5px;
  color: var(--frost-ink-2);
  white-space: pre-wrap;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  line-clamp: 3;
  -webkit-box-orient: vertical;
}

.ck-stick-date {
  margin-top: auto;
  font-family: var(--frost-mono);
  font-size: 9px;
  color: var(--frost-ink-3);
}

.ck-stick-edit {
  flex: 1;
  width: 100%;
  min-height: 76px;
  padding: 6px 8px;
  border: 1px solid var(--frost-hair);
  border-radius: 8px;
  font: inherit;
  font-size: 11.5px;
  resize: none;
}

.ck-stick-done {
  align-self: flex-end;
  min-height: 28px;
  padding: 4px 10px;
  border: 1px solid var(--frost-hair);
  border-radius: 7px;
  background: #fff;
  color: var(--frost-ice-deep);
  font-family: var(--frost-mono);
  font-size: 9px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  cursor: pointer;
}

.ck-board-empty {
  position: absolute;
  inset: 0;
  display: grid;
  place-content: center;
  gap: 2px;
  padding: 20px;
  text-align: center;
  color: var(--frost-ink-3);
  font-size: 12px;
  line-height: 1.7;
  pointer-events: none;
}

.ck-board-empty b {
  display: block;
  color: var(--frost-ink-2);
  font-size: 12.5px;
  font-weight: 520;
}

.ck-board-hint {
  margin: 0;
  padding: 8px 14px;
  border-top: 1px solid var(--frost-hair-soft);
  color: var(--frost-ink-3);
  font-family: var(--frost-mono);
  font-size: 9px;
  letter-spacing: 0.04em;
}

/* Phone: the board becomes a stacked list inside a full-height sheet. */
@media (max-width: 860px) {
  .ck-overlay {
    padding: 12px;
    align-items: stretch;
  }

  .ck-modal,
  .ck-modal--memos {
    width: 100%;
    max-height: none;
    height: calc(100vh - 24px);
    height: calc(100dvh - 24px);
  }

  .ck-mboard {
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    gap: 10px;
    height: auto;
    min-height: 240px;
    padding: 12px;
    overflow: auto;
  }

  .ck-sticker {
    position: static;
    display: block;
    width: auto;
    min-height: 44px;
    transform: none;
    /* Stickers must keep their own height and let the BOARD scroll: as shrinkable
       flex items they squashed to ~48px, which pushed the date out of the sticker
       and clipped the body once a phone held more than a handful of memos. */
    flex: none;
  }

  .ck-sticker:nth-child(odd),
  .ck-sticker:nth-child(even) {
    transform: none;
  }

  .ck-mboard-btn,
  .ck-memo-icon,
  .ck-modal-close,
  .ck-stick-done {
    min-width: 44px;
    min-height: 44px;
  }
}
`;

/* One place the telemetry bar geometry is derived, in DEVICE pixels. At a
   devicePixelRatio whose 4px pitch is whole (1, 1.25, 1.5, 2 …) every slot
   already starts on a whole device pixel, so the design's 2.5px bar and 1.5px
   gap are kept as-is. At a fractional pitch (page zoom such as 110%, i.e. dpr
   1.1 or 2.2) the fractional slot drift makes Chromium rasterise some bars one
   device pixel wider than others — measured as ink runs of 3,3,4,3,4 … device
   px. Rounding the pitch and the bar to whole device pixels pins every slot to
   the same phase; the gap is at least 1 device pixel so bars never merge. */
function telemetryBarGeometry(dpr: number): { pitch: number; width: number } {
  const pitch = 4 * dpr;
  if (Math.abs(pitch - Math.round(pitch)) < 1e-6) {
    return { pitch: Math.round(pitch), width: 2.5 * dpr };
  }
  const pitchDev = Math.max(2, Math.round(pitch));
  const widthDev = Math.min(Math.max(1, Math.round(2.5 * dpr)), pitchDev - 1);
  return { pitch: pitchDev, width: widthDev };
}
/* end telemetryBarGeometry */
