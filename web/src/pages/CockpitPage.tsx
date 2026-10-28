import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { CardPeek } from "../components/CardPeek";
import { MoonDisc } from "../components/MoonDisc";
import { useI18n } from "../i18n";
import { moonIllumination, moonName, moonPhase, SYNODIC_DAYS } from "../lib/moon";
import { dateKey, expandEventsByDay, parseDateKey, type RecurringEventLike } from "../lib/recurrence";
import { levelAt, resolvePriorityLevels, type PriorityLevel } from "../lib/priorities";
import type {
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
   telemetry), plus the memo CRUD and the card capture route.
   ------------------------------------------------------------------------- */

const REFRESH_MS = 60_000;
/** A block with no ends_at is drawn as this long — the shortest sensible slot. */
const DEFAULT_BLOCK_MIN = 30;
const QUEUE_ROWS = 4;
const TELEMETRY_ROWS = 3;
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
  kind: "event" | "reminder";
  notes: string | null;
};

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
   Page
   ------------------------------------------------------------------------- */

export function CockpitPage() {
  const { t, locale } = useI18n();
  const navigate = useNavigate();

  const [data, setData] = useState<CockpitData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [memos, setMemos] = useState<Memo[]>([]);
  /* The board's write errors are surfaced inside the pop-up (next stage); the
     loader still records them so a failed fetch is not swallowed. */
  const [, setMemoError] = useState<string | null>(null);
  const [peekId, setPeekId] = useState<string | null>(null);
  /** The memo board pop-up — opened only from the memo tile. */
  const [boardOpen, setBoardOpen] = useState(false);
  const [capture, setCapture] = useState("");
  const [busy, setBusy] = useState(false);

  /* The one clock on the page. Every derived value (which block is live, how
     long until the next one, whether the NOW rule has moved) reads from this
     tick rather than from the payload's `now` instant. */
  const [now, setNow] = useState(() => new Date());

  const captureRef = useRef<HTMLInputElement | null>(null);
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

  /* ⌘E — the capture field is the deck's only keyboard-first input. */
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
      captureRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* ---------- today's flight plan ---------- */

  const blocks = useMemo<Block[]>(() => {
    if (!data) return [];
    // The endpoint speaks snake_case (it is a DB row); the recurrence helpers
    // speak camelCase. One mapping keeps the two vocabularies apart.
    const asRecurring = (event: CockpitEvent): RecurringEventLike => ({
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
    });
    const raw = new Map<string, CockpitEvent>(
      data.upcoming_events.map((event) => [String(event.id), event])
    );
    const expanded = expandEventsByDay(
      data.upcoming_events.map(asRecurring),
      now.getFullYear(),
      now.getMonth()
    );
    const today = expanded.get(dateKey(now)) ?? [];
    const out: Block[] = [];
    for (const occurrence of today) {
      const event = raw.get(String(occurrence.event.id));
      if (!event) continue;
      // All-day rows belong to the calendar grid; a time-block timeline would
      // have to invent a start and an end for them.
      if (event.all_day) continue;
      const base = new Date(event.starts_at);
      if (Number.isNaN(base.getTime())) continue;
      // A recurring series runs on today's date but keeps its own time of day.
      const day = parseDateKey(occurrence.dateKey);
      if (!day) continue;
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
      out.push({
        id: String(event.id),
        title: event.title,
        start,
        end: new Date(start.getTime() + span * 60_000),
        kind: event.kind,
        notes: event.notes ?? null,
      });
    }
    return out.sort((a, b) => a.start.getTime() - b.start.getTime());
  }, [data, now]);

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

  const focus = useMemo(() => {
    const dayEnd = new Date(now);
    dayEnd.setHours(24, 0, 0, 0);
    let cursor = now.getTime();
    let free = 0;
    let gaps = 0;
    for (const block of blocks) {
      const start = block.start.getTime();
      const end = block.end.getTime();
      if (end <= cursor) continue;
      if (start > cursor) {
        free += start - cursor;
        gaps += 1;
      }
      cursor = Math.max(cursor, end);
    }
    if (cursor < dayEnd.getTime()) {
      free += dayEnd.getTime() - cursor;
      gaps += 1;
    }
    return { minutes: Math.max(0, Math.round(free / 60_000)), gaps };
  }, [blocks, now]);

  const memoStats = useMemo(() => {
    if (memos.length === 0) return { notes: 0, updated: null as string | null };
    const stamps = memos.map((memo) => Date.parse(memo.updatedAt)).filter((n) => !Number.isNaN(n));
    return {
      notes: memos.length,
      updated: stamps.length ? new Date(Math.max(...stamps)).toISOString() : null,
    };
  }, [memos]);

  const library = data?.library;

  /* ---------- stats ---------- */

  const totals = data?.totals;

  const cards = useMemo<CockpitKanbanItem[]>(() => data?.kanban_items ?? [], [data]);
  const levels = useMemo<PriorityLevel[]>(() => resolvePriorityLevels(data?.priorities), [data]);

  /* The board sorts by raw index; the deck sorts by the level's WEIGHT (a
     renamed or re-weighted level must not reorder the queue by accident), then
     by the next due stamp. */
  const queueCards = useMemo<CockpitKanbanItem[]>(() => {
    const weight = (index: number) => levels[index]?.value ?? 0;
    const dueAt = (card: CockpitKanbanItem) =>
      card.due_date ? Date.parse(card.due_date) : Number.POSITIVE_INFINITY;
    return [...cards]
      .sort((a, b) => weight(b.priority) - weight(a.priority) || dueAt(a) - dueAt(b))
      .slice(0, QUEUE_ROWS);
  }, [cards, levels]);
  const doneToday = totals?.done_today ?? 0;
  const dueToday = totals?.due_today ?? 0;
  const ringPct =
    doneToday + dueToday === 0 ? 0 : Math.round((doneToday / (doneToday + dueToday)) * 100);

  const agents = useMemo<CockpitTelemetryAgent[]>(
    () =>
      [...(data?.telemetry?.agents ?? [])]
        .sort((a, b) => b.calls - a.calls)
        .slice(0, TELEMETRY_ROWS),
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

  /* ---------- capture ---------- */

  const submitCapture = async () => {
    const title = capture.trim();
    if (!title || busy || !data?.board_id) return;
    setBusy(true);
    try {
      // Cards live inside a board; the payload names the owner's first one.
      await api(`/api/user/boards/${data.board_id}/cards`, {
        method: "POST",
        body: JSON.stringify({ title, column: "inbox" }),
      });
      setCapture("");
      await load();
    } catch {
      // The field keeps its text so nothing typed is lost; the reload above
      // still shows the queue as the server has it.
      setError(t("cockpit.loadError"));
    } finally {
      setBusy(false);
    }
  };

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
          </div>

          <div className="ck-stat ck-stat--teal">
            <span className="ck-stat-bar" aria-hidden="true" />
            <span className="ck-stat-k">{t("cockpit.tileFocus")}</span>
            <span className="ck-stat-val">{hmText(locale, focus.minutes)}</span>
            <span className="ck-stat-sub">
              {focus.gaps === 1
                ? t("cockpit.tileGapOne")
                : t("cockpit.tileGaps", { count: focus.gaps })}
            </span>
          </div>

          <div className="ck-stat ck-stat--violet">
            <span className="ck-stat-bar" aria-hidden="true" />
            <span className="ck-stat-k">{t("cockpit.tileLibrary")}</span>
            <span className="ck-stat-val">
              {(library?.pages ?? 0).toLocaleString(locale)}
              <small>{t("cockpit.unitPages")}</small>
            </span>
            <span className="ck-stat-sub">
              {t("cockpit.tileEdited", {
                edited: library?.edited_this_week ?? 0,
                files: library?.files ?? 0,
              })}
            </span>
          </div>

          {/* The only tile that is a control: it opens the memo board. */}
          <button
            type="button"
            className="ck-stat ck-stat--memo"
            aria-haspopup="dialog"
            aria-expanded={boardOpen}
            aria-label={t("cockpit.memoBoardTitle")}
            onClick={() => setBoardOpen(true)}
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
              levels={levels}
              openCount={totals?.open_cards ?? cards.length}
              ringPct={ringPct}
              now={now}
              tz={tz}
              locale={locale}
              agentNames={agentNames}
              capture={capture}
              busy={busy}
              canCapture={Boolean(data.board_id)}
              captureRef={captureRef}
              onCapture={setCapture}
              onSubmit={() => void submitCapture()}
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

      {peekId && (
        <CardPeek
          cardId={peekId}
          onClose={() => setPeekId(null)}
          onChanged={() => {
            void load();
          }}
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
          {t("cockpit.blocksBooked", { count: blocks.length, hours, minutes })}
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
          {/* The day still has a clock: the reference keeps the NOW rule under the
              empty statement so the panel reads as a timeline, not a hole. */}
          <NowRule now={now} tz={tz} />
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
                    <span className="ck-row-title">{block.title}</span>
                    <span className="ck-row-meta">
                      {durationText(locale, (block.end.getTime() - block.start.getTime()) / 60_000)}
                      {block.notes ? ` · ${block.notes}` : ""}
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
  levels,
  openCount,
  ringPct,
  now,
  tz,
  locale,
  agentNames,
  capture,
  busy,
  canCapture,
  captureRef,
  onCapture,
  onSubmit,
  onOpenCard,
  onOpenBoard,
}: {
  cards: CockpitKanbanItem[];
  levels: PriorityLevel[];
  openCount: number;
  ringPct: number;
  now: Date;
  tz?: string;
  locale: string;
  agentNames: Map<string, string>;
  capture: string;
  busy: boolean;
  canCapture: boolean;
  captureRef: React.MutableRefObject<HTMLInputElement | null>;
  onCapture: (value: string) => void;
  onSubmit: () => void;
  onOpenCard: (id: string) => void;
  onOpenBoard: () => void;
}) {
  const { t } = useI18n();
  const radius = 15;
  const circumference = 2 * Math.PI * radius;

  return (
    <section className="ck-panel ck-queue" aria-label={t("cockpit.myQueue")}>
      <header className="ck-panel-head">
        <span className="ck-panel-title">{t("cockpit.myQueue")}</span>
        <button type="button" className="ck-panel-meta ck-panel-meta--button" onClick={onOpenBoard}>
          {t("cockpit.openCount", { count: openCount })}
        </button>
        {/* Done today vs (done today + still due): a real completion ratio. */}
        <span className="ck-ring" role="img" aria-label={`${ringPct}%`}>
          <svg viewBox="0 0 40 40" aria-hidden="true">
            <circle cx="20" cy="20" r={radius} className="ck-ring-track" />
            <circle
              cx="20"
              cy="20"
              r={radius}
              className="ck-ring-fill"
              strokeDasharray={`${(circumference * ringPct) / 100} ${circumference}`}
            />
          </svg>
          <span className="ck-ring-pct">{ringPct}%</span>
        </span>
      </header>

      {cards.length === 0 ? (
        <p className="ck-empty">{t("cockpit.boardNothing")}</p>
      ) : (
        <ul className="ck-q-list">
          {cards.map((card) => {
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
            return (
              <li key={card.id}>
                <button
                  type="button"
                  className="ck-q"
                  onClick={() => onOpenCard(card.id)}
                >
                  <span
                    className="ck-q-bar"
                    aria-hidden="true"
                    style={{ background: level && level.value > 0 ? level.color : undefined }}
                  />
                  <span className="ck-q-body">
                    <span className="ck-q-top">
                      <span className={`ck-q-pill ck-q-pill--${card.column}`}>
                        {t(`cockpit.column.${card.column}`)}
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

      <div className="ck-capture">
        <input
          ref={captureRef}
          className="ck-capture-input"
          value={capture}
          placeholder={t("cockpit.capturePlaceholder")}
          aria-label={t("cockpit.capturePlaceholder")}
          onChange={(event) => onCapture(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              onSubmit();
            }
          }}
          disabled={busy || !canCapture}
        />
        <kbd className="ck-kbd">⌘E</kbd>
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
        <ul className="ck-agent-list">
          {agents.map((agent) => {
            const last = agent.last_at ? new Date(agent.last_at) : null;
            const online = last ? now.getTime() - last.getTime() < ONLINE_WINDOW_MS : false;
            const max = Math.max(...agent.buckets, 1);
            return (
              <li key={agent.id} className="ck-agent">
                <span className={`ck-dot${online ? "" : " is-idle"}`} aria-hidden="true" />
                <span className="ck-agent-name">{agent.name}</span>
                <span className="ck-agent-meta">
                  {last
                    ? `${durationText(locale, Math.max(0, (now.getTime() - last.getTime()) / 60_000))} · ${t(
                        "cockpit.agentCalls",
                        { count: agent.calls }
                      )}`
                    : t("cockpit.agentIdle")}
                </span>
                <span className="ck-bars" aria-hidden="true">
                  {agent.buckets.map((value, index) => (
                    <span
                      key={index}
                      className="ck-bar"
                      style={{
                        height: `${Math.max(1, (value / max) * 14).toFixed(1)}px`,
                        opacity: value ? 1 : 0.18,
                      }}
                    />
                  ))}
                </span>
              </li>
            );
          })}
        </ul>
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

.ck-disc .cmd-moon-photo,
.ck-disc .cmd-moon-term {
  transform: scale(1.21);
  transform-origin: 50% 50%;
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
   Four equal cells: three readings the app computes, and the memo tile which is
   the only one that is a control — so it is dashed and outlined, not a white
   card, exactly like the approved render. */

.ck-stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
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
  color: var(--frost-ink-2, var(--frost-ink-3));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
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

/* Desktop only: the deck owns the full viewport height, so the two columns
   share the leftover space and their closing panels (memos ↔ telemetry) land on
   one baseline instead of ending 40px apart with dead page below them. When the
   content is taller than the screen this is a no-op and the deck scrolls. */
@media (min-width: 861px) {
  .ck-cols {
    flex: 1 1 auto;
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
  grid-template-columns: 62px 18px minmax(0, 1fr);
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

.ck-q-list {
  list-style: none;
  margin: 0;
  padding: 6px 0;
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

.ck-capture {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: auto;
  padding: 8px 12px;
  border-top: 1px solid var(--frost-hair-soft);
  background: rgba(248, 250, 252, 0.7);
}

.ck-capture-input {
  flex: 1 1 auto;
  min-width: 0;
  border: 0;
  background: transparent;
  font: inherit;
  font-size: 11.5px;
  color: var(--frost-ink);
  outline: none;
}

.ck-capture-input::placeholder {
  color: var(--frost-ink-3);
}

.ck-kbd {
  flex: none;
  padding: 1px 5px;
  border-radius: 5px;
  border: 1px solid var(--frost-hair);
  background: #ffffff;
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 9px;
  color: var(--frost-ink-3);
}

/* ---------- telemetry ---------- */

.ck-agent-list {
  list-style: none;
  margin: 0;
  padding: 8px 14px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ck-agent {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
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

.ck-agent-name {
  flex: none;
  max-width: 40%;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--frost-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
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

.ck-bars {
  flex: none;
  display: flex;
  align-items: flex-end;
  gap: 1.5px;
  height: 14px;
}

.ck-bar {
  width: 2.5px;
  border-radius: 1px;
  background: linear-gradient(180deg, #7dd3fc, var(--frost-ice));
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
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      "moon next"
      "clock clock";
    gap: 10px 12px;
    padding: 14px 16px;
    min-height: 0;
  }

  .ck-sky-left {
    grid-area: moon;
    gap: 10px;
  }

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
    justify-items: end;
    max-width: 46vw;
  }

  .ck-next-title {
    font-size: 12px;
  }

  .ck-stats {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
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
    display: inline-flex;
    align-items: center;
  }

  .ck-capture {
    padding: 4px 12px;
  }

  .ck-capture-input {
    min-height: 44px;
    font-size: 14px;
  }

  .ck-memo-input {
    font-size: 14px;
  }
}

@media (max-width: 420px) {
  .ck-clock-main {
    font-size: 38px;
  }

  .ck-moon-meta:last-child {
    display: none;
  }

  .ck-agent-name {
    max-width: 34%;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ck-stat,
  .ck-chip,
  .ck-knob,
  .ck-memo-del {
    transition: none;
  }
}
`;
