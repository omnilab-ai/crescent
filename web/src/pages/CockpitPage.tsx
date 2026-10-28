import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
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
  CockpitReminder,
  CockpitTelemetryAgent,
} from "../types";

/* ---------------------------------------------------------------------------
   Project Crescent — Cockpit, "Command Deck" (approved variant)
   ------------------------------------------------------------------------- */

const REFRESH_MS = 60_000;
const DEFAULT_BLOCK_MIN = 30;
const QUEUE_ROWS = 4;
const TELEMETRY_ROWS = 3;
const ONLINE_WINDOW_MS = 15 * 60_000;
const DAY_MS = 86_400_000;
/* Timeline scale: pixels per hour on the flight plan, and how far back the
   view opens. A fixed px/hour keeps spacing honest to the real timestamps —
   events past the panel's bottom edge simply fall below the fold (the panel
   is locked to the queue+telemetry height, so it never grows to fit them). */
const TIMELINE_PX_PER_HOUR = 46;
const TIMELINE_BACK_MS = 2 * 60 * 60 * 1000;
const MOBILE_MAX = 760;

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

/** One reminder for the "today" popup — a card (remind_at) or a calendar
 *  event flagged as a reminder. Both carry enough to list title + time. */
type ReminderItem = {
  id: string;
  title: string;
  at: Date | null;
  notes: string | null;
  source: "card" | "event";
};

/** True on phone-width viewports; drives the memo board's touch behaviour. */
function useIsMobile(): boolean {
  const [mobile, setMobile] = useState(() => window.innerWidth <= MOBILE_MAX);
  useEffect(() => {
    const onResize = () => setMobile(window.innerWidth <= MOBILE_MAX);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return mobile;
}

/** Spiral out from centre for the first non-overlapping sticker spot, so a
 *  new memo never lands on top of an existing one. */
function findFreeSpot(existing: { x: number; y: number }[]): { x: number; y: number } {
  const HALF_W = 10;
  const HALF_H = 8;
  const STEP = 6;
  const RADIUS_MAX = 44;
  const overlaps = (x: number, y: number): boolean =>
    existing.some((m) => Math.abs(m.x - x) < 2 * HALF_W && Math.abs(m.y - y) < 2 * HALF_H);
  const dirs = [
    [1, 0], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 1],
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

/* ---------- formatters ---------- */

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

function clockTime(date: Date, timeZone?: string): string {
  const { h, m } = timeParts(date, timeZone);
  return `${h}:${m}`;
}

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

// Moon phase keys - only use if they exist in i18n; otherwise fall back to moonName
const PHASE_KEY: Record<string, string> = {
  "New moon": "cockpit.moonPhase.new",
  "Waxing crescent": "cockpit.moonPhase.waxingCrescent",
  "First quarter": "cockpit.moonPhase.firstQuarter",
  "Waxing gibbous": "cockpit.moonPhase.waxingGibbous",
  "Full moon": "cockpit.moonPhase.full",
  "Waning gibbous": "cockpit.moonPhase.waningGibbous",
  "Last quarter": "cockpit.moonPhase.lastQuarter",
  "Waning crescent": "cockpit.moonPhase.waningCrescent",
};

/* ---------------------------------------------------------------------------
   Page
   ------------------------------------------------------------------------- */

export function CockpitPage() {
  const { t, locale } = useI18n();
  const navigate = useNavigate();

  const [data, setData] = useState<CockpitData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [memos, setMemos] = useState<Memo[]>([]);
  const [memoError, setMemoError] = useState<string | null>(null);
  const [peekId, setPeekId] = useState<string | null>(null);
  const [capture, setCapture] = useState("");
  const [busy, setBusy] = useState(false);

  /* memo sticker board (restored): modal + per-sticker edit/drag/select */
  const [memoOpen, setMemoOpen] = useState(false);
  const [editingMemo, setEditingMemo] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [selectMode, setSelectMode] = useState(false);
  const [selIds, setSelIds] = useState<string[]>([]);
  const [dragPos, setDragPos] = useState<{ id: string; x: number; y: number } | null>(null);
  const [focusMemoId, setFocusMemoId] = useState<string | null>(null);
  const didDrag = useRef(false);
  const boardRef = useRef<HTMLDivElement | null>(null);

  /* reminders-today popup */
  const [remindersOpen, setRemindersOpen] = useState(false);

  const [now, setNow] = useState(() => new Date());

  const captureRef = useRef<HTMLInputElement | null>(null);
  const isMobile = useIsMobile();
  const tz = data?.timezone;

  const load = useCallback(async () => {
    try {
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

  useEffect(() => {
    const tick = window.setInterval(() => setNow(new Date()), 1000);
    const refresh = window.setInterval(() => void load(), REFRESH_MS);
    return () => {
      window.clearInterval(tick);
      window.clearInterval(refresh);
    };
  }, [load]);

  /* ⌘E */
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

  /* ---------- flight plan ---------- */

  const blocks = useMemo<Block[]>(() => {
    if (!data) return [];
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
      if (event.all_day) continue;
      const base = new Date(event.starts_at);
      if (Number.isNaN(base.getTime())) continue;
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
    () => blocks.reduce((sum, block) => sum + (block.end.getTime() - block.start.getTime()) / 60_000, 0),
    [blocks]
  );

  /* ---------- stats ---------- */

  const totals = data?.totals;
  const crewOnline = totals?.crew_online ?? 0;
  const crewTotal = totals?.crew_total ?? data?.telemetry?.agents.length ?? 0;

  /* "Reminders today": open cards with a remind_at inside the day (the server
     sends these) merged with the calendar's reminder-kind events for today.
     Sorted by time so the popup reads in order. */
  const reminders = useMemo<ReminderItem[]>(() => {
    const fromCards: ReminderItem[] = (data?.reminders ?? [])
      .filter((r) => r.remind_at && !Number.isNaN(Date.parse(r.remind_at)))
      .map((r: CockpitReminder) => ({
        id: `card-${r.id}`,
        title: r.title,
        at: new Date(r.remind_at!),
        notes: r.description ?? null,
        source: "card",
      }));
    const fromEvents: ReminderItem[] = blocks
      .filter((b) => b.kind === "reminder")
      .map((b) => ({
        id: `event-${b.id}`,
        title: b.title,
        at: b.start,
        notes: b.notes,
        source: "event",
      }));
    return [...fromCards, ...fromEvents].sort(
      (a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0)
    );
  }, [data, blocks]);

  /* "New tasks this week": the server's rolling 7-day count + per-day series. */
  const newTasksWeek = data?.new_tasks?.week ?? 0;
  const newTasksSeries = useMemo(
    () => (data?.new_tasks?.series ?? []).map((d) => d.n),
    [data]
  );

  const cards = useMemo<CockpitKanbanItem[]>(() => data?.kanban_items ?? [], [data]);
  const levels = useMemo<PriorityLevel[]>(() => resolvePriorityLevels(data?.priorities), [data]);

  const queueCards = useMemo<CockpitKanbanItem[]>(() => {
    const weight = (index: number) => levels[index]?.value ?? 0;
    const dueAt = (card: CockpitKanbanItem) => (card.due_date ? Date.parse(card.due_date) : Number.POSITIVE_INFINITY);
    return [...cards]
      .sort((a, b) => weight(b.priority) - weight(a.priority) || dueAt(a) - dueAt(b))
      .slice(0, QUEUE_ROWS);
  }, [cards, levels]);

  const doneToday = totals?.done_today ?? 0;
  const dueToday = totals?.due_today ?? 0;
  const ringPct = doneToday + dueToday === 0 ? 0 : Math.round((doneToday / (doneToday + dueToday)) * 100);

  const agents = useMemo<CockpitTelemetryAgent[]>(
    () => [...(data?.telemetry?.agents ?? [])].sort((a, b) => b.calls - a.calls).slice(0, TELEMETRY_ROWS),
    [data]
  );
  const agentNames = useMemo(() => new Map((data?.telemetry?.agents ?? []).map((agent) => [agent.id, agent.name])), [data]);

  /* ---------- moon ---------- */

  const phase = moonPhase(now);
  const illumination = Math.round(moonIllumination(phase) * 100);
  const fullIn = new Date(now.getTime() + ((0.5 - phase + 1) % 1) * SYNODIC_DAYS * DAY_MS);
  const newIn = new Date(now.getTime() + ((1 - phase) % 1) * SYNODIC_DAYS * DAY_MS);

  /* ---------- memo sticker board ---------- */

  const memoList = memos;

  /** Live position while dragging reads dragPos, otherwise the stored x/y. */
  function positionOf(memo: Memo): { x: number; y: number } {
    if (!isMobile && dragPos && dragPos.id === memo.id) return dragPos;
    return { x: memo.x, y: memo.y };
  }

  async function patchMemo(
    id: string,
    patch: Partial<Pick<Memo, "x" | "y" | "title" | "content">>
  ) {
    const res = await api<{ item: Memo }>(`/api/user/memos/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
    setMemos((prev) => prev.map((m) => (m.id === id ? res.item : m)));
  }

  /** Open the board; an optional memoId flashes + scrolls that sticker in. */
  function openMemoBoard(memoId?: string | null) {
    setSelectMode(false);
    setEditingMemo(null);
    setMemoOpen(true);
    if (memoId) setFocusMemoId(memoId);
  }

  /** POST at an exact spot (defaults to a free spot); silent adds without
   *  opening the editor (the tile's "+" does that). */
  async function createMemo(opts?: { spot?: { x: number; y: number }; silent?: boolean }) {
    try {
      const spot = opts?.spot ?? findFreeSpot(memoList);
      const text = opts?.silent ? "" : `New memo ${shortDate(new Date(), locale)}`;
      const res = await api<{ item: Memo }>("/api/user/memos", {
        method: "POST",
        body: JSON.stringify({ ...spot, title: text, content: "" }),
      });
      setMemos((prev) => [res.item, ...prev]);
      if (!opts?.silent) {
        setEditingMemo(res.item.id);
        setDraft("");
      }
      setMemoError(null);
      return res.item;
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
   *  the trailing click so click-to-pin never fires after a drag. */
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

    const onMove = (ev: PointerEvent) => {
      moved = true;
      setDragPos({
        id: memo.id,
        x: Math.min(94, Math.max(2, memo.x + ((ev.clientX - startX) / rect.width) * 100)),
        y: Math.min(94, Math.max(2, memo.y + ((ev.clientY - startY) / rect.height) * 100)),
      });
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      didDrag.current = moved;
      if (moved) window.setTimeout(() => (didDrag.current = false), 50);
      const x = Math.min(94, Math.max(2, memo.x + ((ev.clientX - startX) / rect.width) * 100));
      const y = Math.min(94, Math.max(2, memo.y + ((ev.clientY - startY) / rect.height) * 100));
      setDragPos(null);
      void patchMemo(memo.id, { x, y }).catch(() =>
        setMemoError(t("cockpit.memoSaveError"))
      );
    };
    setDragPos({ id: memo.id, x: memo.x, y: memo.y });
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  /* clear the 3s focus halo after a widget-row jump */
  useEffect(() => {
    if (!focusMemoId) return;
    const id = window.setTimeout(() => setFocusMemoId(null), 3000);
    return () => window.clearTimeout(id);
  }, [focusMemoId]);

  /* ---------- capture ---------- */

  const submitCapture = async () => {
    const title = capture.trim();
    if (!title || busy || !data?.board_id) return;
    setBusy(true);
    try {
      await api(`/api/user/boards/${data.board_id}/cards`, {
        method: "POST",
        body: JSON.stringify({ title, column: "inbox" }),
      });
      setCapture("");
      await load();
    } catch {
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

  const phaseName = moonName(phase);
  const phaseLabel = (() => {
    const key = PHASE_KEY[phaseName];
    if (key) {
      try {
        // If key exists in translations, use it; otherwise fallback
        const translated = t(key);
        if (translated && translated !== key) return translated;
      } catch {
        // ignore
      }
    }
    return phaseName;
  })();
  // TODO(i18n): map moon phase names if missing keys

  return (
    <div className="fc-page ck-page">
      <style>{COCKPIT_CSS}</style>

      <div className="ck-scroll">
        {/* Hero */}
        <section className="ck-sky" aria-label={t("cockpit.heroAria")}>
          <div className="ck-sky-left">
            <span className="ck-disc">
              <MoonDisc phase={phase} />
            </span>
            <div className="ck-moon">
              <span className="ck-moon-name">{phaseLabel}</span>
              <span className="ck-moon-meta">{t("cockpit.illuminated", { pct: illumination })}</span>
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
            {blocks.find((b) => b.end > now) ? (
              (() => {
                const nextBlock = blocks.find((b) => b.end > now)!;
                return (
                  <>
                    <span className="ck-next-title" title={nextBlock.title}>
                      {nextBlock.title}
                    </span>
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
                );
              })()
            ) : (
              <span className="ck-next-title ck-next-empty">{t("cockpit.planEmpty")}</span>
            )}
          </div>
        </section>

        {/* Stats */}
        <div className="ck-stats">
          <button
            type="button"
            className="ck-stat ck-stat--ice ck-stat--btn"
            onClick={() => openMemoBoard()}
            aria-label={t("cockpit.statMemoBoard")}
          >
            <span className="ck-stat-k">{t("cockpit.statMemoBoard")}</span>
            <span className="ck-stat-row">
              <span className="ck-stat-v">{memos.length.toLocaleString()}</span>
            </span>
            <span className="ck-stat-sub">{t("cockpit.statMemoHint")}</span>
            <span className="ck-stat-bar" aria-hidden="true" />
          </button>

          <StatTile
            label={t("cockpit.statActiveAgents")}
            value={crewOnline}
            sub={`${crewOnline}/${crewTotal}`}
            accent="teal"
          />

          <button
            type="button"
            className={`ck-stat ck-stat--amber ck-stat--btn${reminders.length > 0 ? " has-reminders" : ""}`}
            onClick={() => setRemindersOpen(true)}
            aria-label={t("cockpit.statReminders")}
          >
            <span className="ck-stat-k">{t("cockpit.statReminders")}</span>
            <span className="ck-stat-row">
              <span className="ck-stat-v">{reminders.length.toLocaleString()}</span>
            </span>
            <span className="ck-stat-sub">
              {reminders.length === 0
                ? t("cockpit.statRemindersEmpty")
                : reminders[0]?.at
                  ? clockTime(reminders[0].at, tz)
                  : t("cockpit.statReminders")}
            </span>
            <span className="ck-stat-bar" aria-hidden="true" />
          </button>

          <StatTile
            label={t("cockpit.statNewTasks")}
            value={newTasksWeek}
            sub={t("cockpit.statNewTasksHint", { count: newTasksWeek })}
            accent="steel"
            series={newTasksSeries}
          />
        </div>

        {/* Columns */}
        <div className="ck-cols">
          <div className="ck-col ck-col--plan">
            <FlightPlan
              blocks={blocks}
              now={now}
              bookedMinutes={bookedMinutes}
              tz={tz}
              locale={locale}
              onOpenCalendar={() => navigate("/calendar")}
            />
          </div>

          <div className="ck-col">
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
            <TelemetryPanel agents={agents} now={now} locale={locale} onOpenAgents={() => navigate("/agents")} />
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

      {memoOpen &&
        createPortal(
          <div
            className="ck-overlay"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) {
                setMemoOpen(false);
                setEditingMemo(null);
                setSelectMode(false);
                setSelIds([]);
              }
            }}
          >
            <div className="ck-modal ck-modal--memos" role="dialog" aria-label={t("cockpit.memoBoardTitle")}>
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
                    }}
                  >
                    {selectMode ? t("cockpit.memoExitSelect") : t("cockpit.memoSelect")}
                  </button>
                  <button
                    type="button"
                    className="ck-memo-icon"
                    aria-label={t("cockpit.newMemo")}
                    onClick={() => void createMemo()}
                  >
                    +
                  </button>
                  <button
                    type="button"
                    className="ck-modal-close"
                    aria-label={t("common.close")}
                    onClick={() => {
                      setMemoOpen(false);
                      setEditingMemo(null);
                      setSelectMode(false);
                      setSelIds([]);
                    }}
                  >
                    ×
                  </button>
                </div>
              </div>

              {selectMode && (
                <div className="ck-selbar" role="status">
                  <span className="ck-selbar-count">{t("cockpit.memoSelected", { count: selIds.length })}</span>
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
                  {memoList.length === 0 ? (
                    <p className="ck-board-empty">
                      {isMobile ? t("cockpit.memoBoardEmptyMobile") : t("cockpit.memoBoardEmpty")}
                    </p>
                  ) : (
                    memoList.map((memo) => {
                      const pos = positionOf(memo);
                      const editing = editingMemo === memo.id;
                      const selected = selectMode && selIds.includes(memo.id);
                      const flashing = focusMemoId === memo.id;
                      return (
                        <div
                          key={memo.id}
                          className={`ck-sticker${dragPos?.id === memo.id ? " dragging" : ""}${editing ? " editing" : ""}${selectMode ? " selecting" : ""}${selected ? " selected" : ""}${flashing ? " ck-sticker-flash" : ""}`}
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
                            if (selectMode && !editing) {
                              e.preventDefault();
                              setSelIds((prev) =>
                                prev.includes(memo.id)
                                  ? prev.filter((id) => id !== memo.id)
                                  : [...prev, memo.id]
                              );
                            }
                          }}
                          onDoubleClick={() => {
                            if (!selectMode) startEditing(memo);
                          }}
                        >
                          {selectMode && !editing && (
                            <span className={`ck-stick-check${selected ? " on" : ""}`} aria-hidden="true">
                              {selected ? "✓" : ""}
                            </span>
                          )}
                          {editing ? (
                            <>
                              <textarea
                                className="ck-stick-edit"
                                value={draft}
                                autoFocus
                                onChange={(e) => setDraft(e.target.value)}
                                onPointerDown={(e) => e.stopPropagation()}
                                onBlur={() => commitEditing(memo)}
                                onKeyDown={(e) => {
                                  if (e.key === "Escape") {
                                    e.preventDefault();
                                    setEditingMemo(null);
                                  }
                                }}
                              />
                              <button
                                type="button"
                                className="ck-stick-done"
                                onPointerDown={(e) => e.stopPropagation()}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => commitEditing(memo)}
                              >
                                {t("cockpit.done")}
                              </button>
                            </>
                          ) : (
                            <>
                              <p className="ck-stick-title">{memo.title || t("cockpit.untitled")}</p>
                              {memo.content && <p className="ck-stick-content">{memo.content}</p>}
                              <div className="ck-stick-date">
                                {new Intl.DateTimeFormat(locale, {
                                  day: "numeric",
                                  month: "short",
                                }).format(new Date(memo.createdAt))}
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

      {remindersOpen &&
        createPortal(
          <div
            className="ck-overlay"
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setRemindersOpen(false);
            }}
          >
            <div className="ck-modal ck-modal--reminders" role="dialog" aria-label={t("cockpit.remindersTitle")}>
              <div className="ck-modal-head">
                <h2>{t("cockpit.remindersTitle")}</h2>
                <button
                  type="button"
                  className="ck-modal-close"
                  aria-label={t("common.close")}
                  onClick={() => setRemindersOpen(false)}
                >
                  ×
                </button>
              </div>
              <div className="ck-modal-body">
                {reminders.length === 0 ? (
                  <p className="ck-empty">{t("cockpit.remindersEmpty")}</p>
                ) : (
                  <ul className="ck-rem-list">
                    {reminders.map((r) => (
                      <li key={r.id} className="ck-rem-row">
                        <span className={`ck-rem-dot ck-rem-dot--${r.source}`} aria-hidden="true" />
                        <span className="ck-rem-main">
                          <span className="ck-rem-title">{r.title}</span>
                          {r.notes && <span className="ck-rem-notes">{r.notes}</span>}
                        </span>
                        <span className="ck-rem-when">
                          {r.at ? clockTime(r.at, tz) : ""}
                          <span className="ck-rem-src">
                            {r.source === "card" ? t("cockpit.remindersCardSource") : t("cockpit.remindersEventSource")}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}

/* ---------------------------------------------------------------------------
   Components
   ------------------------------------------------------------------------- */

function StatTile({
  label,
  value,
  sub,
  accent,
  series,
}: {
  label: string;
  value: number;
  sub?: string;
  accent: "ice" | "teal" | "amber" | "steel";
  series?: number[];
}) {
  return (
    <div className={`ck-stat ck-stat--${accent}`}>
      <span className="ck-stat-k">{label}</span>
      <span className="ck-stat-row">
        <span className="ck-stat-v">{value.toLocaleString()}</span>
        {series && series.length > 1 && <Spark series={series} />}
      </span>
      {sub && <span className="ck-stat-sub">{sub}</span>}
      <span className="ck-stat-bar" aria-hidden="true" />
    </div>
  );
}

function Spark({ series }: { series: number[] }) {
  const max = Math.max(...series, 1);
  const step = 44 / Math.max(1, series.length - 1);
  const points = series
    .map((value, i) => `${(i * step).toFixed(2)},${(16 - (value / max) * 14).toFixed(2)}`)
    .join(" ");
  return (
    <svg className="ck-spark" viewBox="0 0 44 16" aria-hidden="true">
      <polyline points={points} fill="none" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

function FlightPlan({
  blocks,
  now,
  bookedMinutes,
  tz,
  locale,
  onOpenCalendar,
}: {
  blocks: Block[];
  now: Date;
  bookedMinutes: number;
  tz?: string;
  locale: string;
  onOpenCalendar: () => void;
}) {
  const { t } = useI18n();
  const hours = Math.floor(bookedMinutes / 60);
  const minutes = Math.round(bookedMinutes % 60);

  /* Proportional timeline: the view opens 2h back (TIMELINE_BACK_MS) and lays
     each block out at a fixed px-per-hour. The NOW rule sits exactly 2h down
     from the top. Events past the panel's height fall below the fold — the
     panel is locked to the queue+telemetry height and never grows to fit. */
  const anchor = useMemo(() => new Date(now.getTime() - TIMELINE_BACK_MS), [now]);

  /* Pack blocks into lanes so overlapping events never stack on top of each
     other; a block is placed in the first lane whose last block has ended. */
  const placed = useMemo(() => {
    const sorted = [...blocks].sort((a, b) => a.start.getTime() - b.start.getTime());
    const laneLastEnd: number[] = [];
    const rows = sorted.map((block) => {
      const start = block.start.getTime();
      const end = block.end.getTime();
      let lane = laneLastEnd.findIndex((lastEnd) => lastEnd <= start);
      if (lane < 0) {
        lane = laneLastEnd.length;
        laneLastEnd.push(end);
      } else {
        laneLastEnd[lane] = end;
      }
      const topPx = ((start - anchor.getTime()) / 3_600_000) * TIMELINE_PX_PER_HOUR;
      const heightPx = Math.max(20, ((end - start) / 3_600_000) * TIMELINE_PX_PER_HOUR);
      return { block, lane, topPx, heightPx, key: `${block.id}-${block.start.toISOString()}` };
    });
    return { rows, laneCount: Math.max(1, laneLastEnd.length) };
  }, [blocks, anchor]);

  /* The axis fills whatever height the panel has (locked to the queue+telemetry
     height on desktop) and clips overflow, so events beyond the fold simply
     fall below it. No inline height here on purpose. */
  const nowTopPx = ((now.getTime() - anchor.getTime()) / 3_600_000) * TIMELINE_PX_PER_HOUR;

  return (
    <section className="ck-panel ck-plan" aria-label={t("cockpit.flightPlan")}>
      <header className="ck-panel-head">
        <span className="ck-panel-title">{t("cockpit.flightPlan")}</span>
        <span className="ck-panel-meta">
          {t("cockpit.blocksBooked", { count: blocks.length, hours, minutes })}
        </span>
        <button type="button" className="ck-link ck-link--nav" onClick={onOpenCalendar}>
          {t("cockpit.openCalendar")}{" "}
          <span aria-hidden="true">→</span>
        </button>
      </header>

      {blocks.length === 0 ? (
        <p className="ck-empty">{t("cockpit.planEmpty")}</p>
      ) : (
        <div className="ck-axis">
          <div className="ck-tl-now" style={{ top: `${nowTopPx}px` }}>
            <span className="ck-tl-now-label">
              {t("cockpit.nowLabel", { time: clockTime(now, tz) })}
            </span>
            <span className="ck-tl-now-dot" aria-hidden="true" />
            <span className="ck-tl-now-line" aria-hidden="true" />
          </div>
          {placed.rows.map(({ block, lane, topPx, heightPx, key }) => {
            const done = block.end <= now;
            const live = block.start <= now && now < block.end;
            const widthPct = 100 / placed.laneCount;
            return (
              <div
                key={key}
                className={`ck-tl-block${done ? " is-done" : ""}${live ? " is-live" : ""}${block.kind === "reminder" ? " is-reminder" : ""}`}
                style={{
                  top: `${topPx}px`,
                  height: `${heightPx}px`,
                  left: `${lane * widthPct}%`,
                  width: `${widthPct}%`,
                }}
              >
                <span className="ck-tl-time">{clockTime(block.start, tz)}</span>
                <div className="ck-tl-card">
                  <span className="ck-tl-title">{block.title}</span>
                  <span className="ck-tl-meta">
                    {durationText(locale, (block.end.getTime() - block.start.getTime()) / 60_000)}
                    {block.notes ? ` · ${block.notes}` : ""}
                  </span>
                  {live && <span className="ck-chip is-live">{t("cockpit.liveNow")}</span>}
                  {block.kind === "reminder" && !live && (
                    <span className="ck-chip is-deadline">{t("cockpit.hardDeadline")}</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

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
        <button type="button" className="ck-link ck-link--nav" onClick={onOpenAgents}>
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
  grid-template-columns: 216px minmax(0, 1fr) 268px;
  align-items: center;
  gap: 18px;
  padding: 16px 22px;
  border-radius: 18px;
  overflow: hidden;
  color: #e8f2ff;
  background-image:
    radial-gradient(120% 160% at 12% 0%, rgba(150, 210, 255, 0.3), transparent 58%),
    linear-gradient(100deg, rgba(6, 16, 30, 0.94) 0%, rgba(8, 22, 40, 0.8) 46%, rgba(9, 26, 46, 0.62) 100%),
    url(/assets/sky_full.jpg);
  background-size: cover;
  background-position: center 78%;
  box-shadow:
    0 18px 40px -30px #0b1a2b,
    inset 0 1px 0 rgba(255, 255, 255, 0.14);
}

.ck-sky-left {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
}

/* The disc keeps its own internals (.cmd-moon) — only the frame is resized, so
   the terminator maths never has to know about layout. */
.ck-disc .cmd-moon {
  width: 84px;
  height: 84px;
}

.ck-moon {
  display: grid;
  gap: 1px;
  min-width: 0;
}

.ck-moon-name {
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: #f2f8ff;
  white-space: nowrap;
}

.ck-moon-meta {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 9.5px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: rgba(214, 232, 255, 0.66);
  white-space: nowrap;
}

.ck-sky-mid {
  display: grid;
  justify-items: center;
  gap: 0;
  min-width: 0;
}

.ck-weekday {
  font-size: 11px;
  letter-spacing: 0.02em;
  color: rgba(226, 240, 255, 0.78);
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

.ck-sky-right {
  display: grid;
  gap: 3px;
  justify-items: end;
  text-align: right;
  min-width: 0;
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

/* ---------- stat strip ---------- */

.ck-stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  flex: none;
}

.ck-stat {
  position: relative;
  display: grid;
  gap: 1px;
  padding: 9px 12px 11px;
  border: 1px solid var(--frost-hair);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.9);
  overflow: hidden;
}

.ck-stat-k {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 8.5px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ck-stat-row {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 8px;
}

.ck-stat-v {
  font-size: 22px;
  font-weight: 600;
  line-height: 1.1;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
  color: var(--frost-ink);
}

.ck-stat-sub {
  font-size: 10.5px;
  color: var(--frost-ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* the 3px state bar is the tile's accent, drawn on its floor */
.ck-stat-bar {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 3px;
  background: var(--frost-ice);
  opacity: 0.5;
}

.ck-stat--teal .ck-stat-bar {
  background: var(--frost-teal);
}

.ck-stat--amber .ck-stat-bar {
  background: var(--frost-amber, #f59e0b);
}

.ck-stat--steel .ck-stat-bar {
  background: rgba(15, 23, 42, 0.28);
}

.ck-spark {
  width: 44px;
  height: 16px;
  flex: none;
  stroke: var(--frost-teal);
  opacity: 0.9;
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

/* ---------- flight plan ---------- */

.ck-timeline {
  list-style: none;
  margin: 0;
  padding: 8px 14px 12px;
  display: flex;
  flex-direction: column;
}

.ck-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 36px;
  padding: 3px 0;
}

.ck-gut {
  flex: none;
  width: 44px;
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--frost-ink-3);
  text-align: right;
}

/* the spine is a single hairline drawn per row; the knob sits on it */
.ck-spine {
  position: relative;
  flex: none;
  width: 12px;
  align-self: stretch;
  display: grid;
  place-items: center;
}

.ck-spine::before {
  content: "";
  position: absolute;
  top: -3px;
  bottom: -3px;
  width: 1px;
  background: var(--frost-hair);
}

.ck-knob {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  border: 1.5px solid var(--frost-ice);
  background: #ffffff;
  z-index: 1;
}

.ck-row-body {
  display: grid;
  min-width: 0;
  flex: 1 1 auto;
  gap: 0;
}

.ck-row-title {
  font-size: 12px;
  font-weight: 500;
  color: var(--frost-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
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
  width: 44px;
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 8.5px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: #0f766e;
  text-align: right;
  white-space: nowrap;
}

.ck-now-spine {
  flex: none;
  width: 12px;
  display: grid;
  place-items: center;
}

.ck-now-line {
  flex: 1 1 auto;
  height: 1px;
  background: linear-gradient(90deg, rgba(20, 184, 166, 0.55), rgba(20, 184, 166, 0.06));
}

.ck-now-dot {
  width: 5px;
  height: 5px;
  border-radius: 999px;
  background: var(--frost-teal);
  box-shadow: 0 0 0 3px rgba(20, 184, 166, 0.14);
}

/* ---------- memos ---------- */

.ck-memo-list {
  list-style: none;
  margin: 0;
  padding: 6px 0;
}

.ck-memo {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px 0 14px;
}

.ck-memo-open {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 30px;
  padding: 0;
  border: 0;
  background: none;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.ck-memo-title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 11.5px;
  color: var(--frost-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ck-memo-date {
  flex: none;
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 9px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
}

.ck-memo-del {
  flex: none;
  width: 22px;
  height: 22px;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--frost-ink-3);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  opacity: 0;
  transition: opacity 120ms ease, background-color 120ms ease;
}

.ck-memo:hover .ck-memo-del,
.ck-memo-del:focus-visible {
  opacity: 1;
}

.ck-memo-del:hover {
  background: rgba(239, 68, 68, 0.1);
  color: #b91c1c;
}

.ck-memo--editing {
  padding: 6px 14px;
}

.ck-memo-input {
  width: 100%;
  min-height: 52px;
  resize: vertical;
  padding: 7px 9px;
  border: 1px solid var(--frost-hair);
  border-radius: 8px;
  background: #ffffff;
  font: inherit;
  font-size: 11.5px;
  color: var(--frost-ink);
  outline: none;
}

.ck-memo-input:focus {
  border-color: var(--frost-ice);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.14);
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
    /* the shell reserves room for the fixed tab bar, so the deck only needs its
       own 12px inner margin here */
    padding: 12px 14px;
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

  /* the two rhythm columns dissolve so the four panels can be re-ordered
     without nesting them twice: flight plan → queue → telemetry → memos */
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

  .ck-memos {
    order: 9;
  }

  .ck-memo-open,
  .ck-q {
    min-height: 44px;
  }

  .ck-memo-del {
    width: 44px;
    height: 44px;
    opacity: 1;
  }

  .ck-link,
  .ck-panel-meta--button {
    min-height: 44px;
    display: inline-flex;
    align-items: center;
  }

  /* The mockup drops the panel-head jump links on phones — the tab bar already
     carries Calendar and the Agents list is one tap from Cockpit — and they were
     the only thing pushing the deck past 390px. "+ New" stays: creating a memo
     has no other route on mobile. */
  .ck-link--nav {
    display: none;
  }

  /* Sparklines are decoration at this width; the numbers carry the state. */
  .ck-stat .ck-spark {
    display: none;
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

/* ==== widget-overhaul additions, ported over the shipped base (timeline spine, stat buttons, modals, memo board, reminders) ==== */

:root {
  --ck-ink: #0f172a;
  --ck-ink-2: rgba(15,23,42,.62);
  --ck-ink-3: rgba(15,23,42,.44);
  --ck-hair: rgba(15,23,42,.10);
  --ck-hair-soft: rgba(15,23,42,.07);
  --ck-panel: rgba(255,255,255,.86);
  --ck-ice: #0ea5e9;
  --ck-ice-deep: #0369a1;
  --ck-ice-wash: rgba(14,165,233,.08);
  --ck-teal: #14b8a6;
  --ck-teal-wash: rgba(20,184,166,.12);
  --ck-amber: #f59e0b;
  --ck-amber-wash: rgba(245,158,11,.12);
  --ck-rose: #ef4444;
  --ck-rose-wash: rgba(239,68,68,.10);
  --ck-steel: #64748b;
  --ck-sky-ink: #eaf2ff;
  --ck-r: 14px;
  --ck-shadow: rgba(15,23,42,.10) 0 10px 30px -18px;
}
.ck-loading,
.ck-error {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  flex: 1;
  gap: 12px;
  color: var(--ck-ink-2);
}

.ck-stat--ice .ck-stat-bar { background: var(--ck-ice); }

.ck-col--plan .ck-plan {
  flex: 1 1 auto;
  min-height: 0;
}

.ck-plan {
  flex: 1 1 auto;
  min-height: 0;
}

.ck-axis {
  position: relative;
  flex: 1 1 auto;
  min-height: 150px;
  overflow: hidden;
  margin: 4px 14px 8px 12px;
}

.ck-tl-now {
  position: absolute;
  left: 0;
  right: 0;
  z-index: 3;
  pointer-events: none;
}

.ck-tl-now-label {
  position: absolute;
  right: calc(100% - 42px);
  top: -7px;
  font-family: "DejaVu Sans Mono", ui-monospace, monospace;
  font-size: 8.5px;
  letter-spacing: .1em;
  color: #0d9488;
  white-space: nowrap;
  background: linear-gradient(90deg, rgba(255,255,255,0), #fff 22%);
  padding: 0 4px 0 8px;
}

.ck-tl-now-dot {
  position: absolute;
  left: 43px;
  top: -3.5px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--ck-teal);
  box-shadow: 0 0 0 3px var(--ck-teal-wash);
}

.ck-tl-now-line {
  position: absolute;
  left: 50px;
  right: 0;
  top: 0;
  height: 1px;
  background: linear-gradient(90deg, var(--ck-teal), rgba(20,184,166,.15));
}

.ck-tl-block {
  position: absolute;
  display: flex;
  align-items: flex-start;
  gap: 8px;
}

.ck-tl-time {
  flex: 0 0 38px;
  font-family: "DejaVu Sans Mono", ui-monospace, monospace;
  font-size: 9.5px;
  color: var(--ck-ink-3);
  text-align: right;
  padding-top: 6px;
  letter-spacing: .02em;
}

.ck-tl-title {
  font-size: 12.5px;
  font-weight: 540;
  letter-spacing: -.008em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}

.ck-tl-meta {
  flex-basis: 100%;
  font-family: "DejaVu Sans Mono", ui-monospace, monospace;
  font-size: 9px;
  color: var(--ck-ink-3);
  letter-spacing: .02em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ck-chip.is-deadline {
  background: #fff;
  color: var(--ck-steel);
  border-color: var(--ck-hair);
}

.ck-stat--btn {
  appearance: none;
  text-align: left;
  font: inherit;
  cursor: pointer;
  color: inherit;
  -webkit-tap-highlight-color: transparent;
}

.ck-stat--btn:hover {
  border-color: rgba(14,165,233,.4);
}

.ck-stat--btn:active {
  transform: translateY(1px);
}

.ck-stat--btn.has-reminders .ck-stat-bar {
  animation: ck-pulse 1.6s ease-in-out infinite;
}

@keyframes ck-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: .35; }
}

.ck-overlay {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: rgba(15,23,42,.28);
  backdrop-filter: blur(2px);
  display: grid;
  place-items: center;
  padding: 20px;
}

.ck-modal {
  background: #fff;
  border: 1px solid var(--ck-hair);
  border-radius: var(--ck-r);
  box-shadow: 0 24px 60px rgba(15,23,42,.24);
  width: min(560px, 100%);
  max-height: min(80vh, 640px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.ck-modal-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--ck-hair-soft);
}

.ck-modal-head h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 560;
  letter-spacing: -.005em;
}

.ck-modal-tools {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 6px;
}

.ck-modal-close {
  width: 30px;
  height: 30px;
  border: 0;
  background: none;
  cursor: pointer;
  color: var(--ck-ink-3);
  font-size: 20px;
  line-height: 1;
}

.ck-memo-icon {
  width: 30px;
  height: 30px;
  border: 1px solid var(--ck-hair);
  border-radius: 8px;
  background: linear-gradient(180deg, #fff, #f8fafc);
  color: var(--ck-ice-deep);
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
  display: grid;
  place-items: center;
}

.ck-mboard-btn {
  font-family: "DejaVu Sans Mono", ui-monospace, monospace;
  font-size: 9px;
  letter-spacing: .1em;
  text-transform: uppercase;
  padding: 6px 10px;
  border: 1px solid var(--ck-hair);
  border-radius: 8px;
  background: linear-gradient(180deg, #fff, #f8fafc);
  color: var(--ck-ink-2);
  cursor: pointer;
  min-height: 30px;
}

.ck-mboard-btn[aria-pressed="true"] {
  border-color: rgba(14,165,233,.5);
  color: var(--ck-ice-deep);
}

.ck-mboard-btn.danger {
  color: var(--ck-rose);
}

.ck-mboard-btn:disabled {
  opacity: .45;
  cursor: not-allowed;
}

.ck-selbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--ck-hair-soft);
  background: #f8fafc;
}

.ck-selbar-count {
  font-family: "DejaVu Sans Mono", ui-monospace, monospace;
  font-size: 10px;
  color: var(--ck-ink-2);
}

.ck-modal-body {
  padding: 12px 14px;
  overflow: auto;
}

.ck-modal-body--board {
  padding: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.ck-mboard-btn {
  font-family: "DejaVu Sans Mono", ui-monospace, monospace;
  font-size: 9px;
  letter-spacing: .1em;
  text-transform: uppercase;
  padding: 6px 10px;
  border: 1px solid var(--ck-hair);
  border-radius: 8px;
  background: linear-gradient(180deg, #fff, #f8fafc);
  color: var(--ck-ink-2);
  cursor: pointer;
  min-height: 30px;
}

.ck-board-empty {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  color: var(--ck-ink-3);
  font-size: 12px;
  pointer-events: none;
}

.ck-board-hint {
  margin: 0;
  padding: 8px 14px;
  font-family: "DejaVu Sans Mono", ui-monospace, monospace;
  font-size: 9px;
  letter-spacing: .04em;
  color: var(--ck-ink-3);
  border-top: 1px solid var(--ck-hair-soft);
}

.ck-sticker.dragging {
  cursor: grabbing;
  box-shadow: 0 16px 36px rgba(15,23,42,.2);
  z-index: 5;
}

.ck-sticker.selecting {
  cursor: pointer;
}

.ck-sticker.selected {
  border-color: var(--ck-ice);
  box-shadow: 0 0 0 2px rgba(14,165,233,.35), 0 8px 22px rgba(15,23,42,.12);
}

.ck-sticker-flash {
  animation: ck-flash 3s ease-out;
}

@keyframes ck-flash {
  0%, 60% { box-shadow: 0 0 0 3px rgba(14,165,233,.5), 0 8px 22px rgba(15,23,42,.12); }
  100% { box-shadow: 0 8px 22px rgba(15,23,42,.12); }
}

.ck-stick-check {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 1.5px solid var(--ck-hair);
  background: #fff;
  display: grid;
  place-items: center;
  font-size: 11px;
  color: #fff;
}

.ck-stick-check.on {
  background: var(--ck-ice);
  border-color: var(--ck-ice);
}

.ck-stick-title {
  margin: 0;
  font-size: 12.6px;
  font-weight: 560;
  letter-spacing: -.005em;
}

.ck-stick-content {
  margin: 0;
  font-size: 11.5px;
  color: var(--ck-ink-2);
  white-space: pre-wrap;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
}

.ck-stick-date {
  margin-top: auto;
  font-family: "DejaVu Sans Mono", ui-monospace, monospace;
  font-size: 9px;
  color: var(--ck-ink-3);
}

.ck-stick-edit {
  flex: 1;
  width: 100%;
  min-height: 76px;
  border: 1px solid var(--ck-hair);
  border-radius: 8px;
  padding: 6px 8px;
  font: inherit;
  font-size: 11.5px;
  resize: none;
}

.ck-stick-done {
  align-self: flex-end;
  font-family: "DejaVu Sans Mono", ui-monospace, monospace;
  font-size: 9px;
  letter-spacing: .1em;
  text-transform: uppercase;
  padding: 4px 10px;
  border: 1px solid var(--ck-hair);
  border-radius: 7px;
  background: #fff;
  color: var(--ck-ice-deep);
  cursor: pointer;
  min-height: 28px;
}

.ck-rem-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 2px;
}

.ck-rem-row {
  display: grid;
  grid-template-columns: 12px 1fr auto;
  gap: 10px;
  align-items: start;
  padding: 9px 4px;
  border-top: 1px solid var(--ck-hair-soft);
}

.ck-rem-row:first-child {
  border-top: 0;
}

.ck-rem-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-top: 4px;
}

.ck-rem-dot--card {
  background: var(--ck-ice);
}

.ck-rem-dot--event {
  background: var(--ck-teal);
}

.ck-rem-main {
  display: grid;
  gap: 2px;
  min-width: 0;
}

.ck-rem-title {
  font-size: 12.6px;
  font-weight: 520;
  letter-spacing: -.005em;
}

.ck-rem-notes {
  font-size: 11px;
  color: var(--ck-ink-2);
}

.ck-rem-when {
  font-family: "DejaVu Sans Mono", ui-monospace, monospace;
  font-size: 10px;
  color: var(--ck-ink-2);
  text-align: right;
  display: grid;
  gap: 2px;
  justify-items: end;
}

.ck-rem-src {
  font-size: 8.5px;
  letter-spacing: .1em;
  text-transform: uppercase;
  color: var(--ck-ink-3);
}

.ck-inline-error {
  margin: 0;
  padding: 6px 14px;
  color: var(--ck-rose);
  font-size: 11px;
}

.ck-spark polyline {
  stroke: var(--ck-ice-deep);
}

/* Timeline rows carry no card chrome (the repair): a single hairline axis
   runs down the left with a knob per event, matching the command-deck
   mockup; live events fill the knob teal. */
.ck-axis::before {
  content: "";
  position: absolute;
  left: 46px;
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--ck-hair);
}

.ck-tl-card {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 8px;
  padding: 0 0 2px 12px;
}

.ck-tl-card::before {
  content: "";
  position: absolute;
  left: -3px;
  top: 5px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  border: 1.5px solid var(--ck-ice);
  background: #fff;
  box-sizing: border-box;
}

.ck-tl-block.is-live .ck-tl-card::before {
  background: var(--ck-teal);
  border-color: var(--ck-teal);
  box-shadow: 0 0 0 3px var(--ck-teal-wash);
}

.ck-tl-block.is-reminder .ck-tl-card::before {
  border-style: dashed;
}

.ck-tl-block.is-done .ck-tl-title {
  text-decoration: line-through;
  color: var(--ck-ink-3);
}

.ck-tl-block.is-live .ck-tl-title {
  color: var(--ck-teal);
}

.ck-tl-block.is-live .ck-tl-card,
.ck-tl-block.is-done .ck-tl-card,
.ck-tl-block.is-reminder .ck-tl-card {
  border: 0;
  background: transparent;
  box-shadow: none;
}

/* v2 memo stickers: light-blue gradient sheet with an ice tab, slight tilt */
.ck-sticker {
  position: absolute;
  width: 176px;
  min-height: 96px;
  padding: 9px 11px 9px 15px;
  border-radius: 3px;
  border: 1px solid rgba(14, 165, 233, 0.18);
  background: linear-gradient(180deg, rgba(248, 252, 255, 0.98), rgba(235, 245, 252, 0.94));
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.12);
  cursor: grab;
  user-select: none;
  touch-action: none;
  overflow: hidden;
}

.ck-sticker::before {
  content: "";
  position: absolute;
  left: -4px;
  top: 14px;
  width: 8px;
  height: 28px;
  background: var(--ck-ice);
  opacity: 0.55;
  border-radius: 1px;
  clip-path: polygon(0 0, 100% 12%, 70% 100%, 0 100%);
}

.ck-sticker:nth-child(odd) {
  transform: rotate(-0.8deg);
}

.ck-sticker:nth-child(even) {
  transform: rotate(0.8deg);
}

.ck-q-pill--in_progress {
  color: #0f766e;
  background: rgba(20, 184, 166, 0.08);
  border-color: rgba(20, 184, 166, 0.35);
}

.ck-q-pill--inbox {
  color: var(--ck-ink-2);
  background: rgba(15, 23, 42, 0.04);
  border-color: var(--ck-hair);
}

.ck-q-pill--done {
  color: #0369a1;
  background: rgba(14, 165, 233, 0.08);
  border-color: rgba(14, 165, 233, 0.3);
}

/* mobile additions for the new-feature regions */
@media (max-width: 860px) {
  .ck-axis {
    height: 240px;
    min-height: 240px;
    flex: none;
  }

  .ck-overlay {
    padding: 12px;
  }

  .ck-modal {
    max-height: 86vh;
  }

  .ck-mboard {
    min-height: 300px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px;
    overflow: auto;
    cursor: default;
  }

  .ck-sticker {
    position: static;
    width: auto;
    min-height: 44px;
    transform: none;
  }

  .ck-sticker:nth-child(odd),
  .ck-sticker:nth-child(even) {
    transform: none;
  }

  .ck-board-empty {
    position: static;
    padding: 20px 0;
  }

  .ck-stick-edit {
    min-height: 88px;
    font-size: 14px;
  }

  .ck-stick-done,
  .ck-mboard-btn,
  .ck-modal-close,
  .ck-memo-icon {
    min-height: 44px;
    min-width: 44px;
  }
}
`;
