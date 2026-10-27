import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import { api } from "../api/client";
import { EventColorLabels, EventColorPalette, type PaletteEntry } from "../components/EventColorPalette";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "../hooks/useAuth";
import {
  dateKey,
  expandEventsByDay,
  isoToDateKey,
  parseDateKey,
  type EventKind,
  type ExpandedOccurrence,
  type RecurringEventLike,
  type RepeatRule,
} from "../lib/recurrence";

/* ---------------------------------------------------------------------------
   Crescent Calendar page — Event-dial rebuild (stage 2D).

   Layout contract
     .fc-page
       .fc-head    caps label + month/week/list switch
                   + New event (cyan-gradient pill) + Today (ghost)
       .fc-body    .fc-layout → grid panel  +  right-hand day agenda
       .fc-ev-*    centre pop-up ("Event dial") for create + edit

   Rules the markup obeys
     · the month grid is the agenda-1 backdrop: 7 frosted cells per row, mono
       weekday header, quiet out-of-month numerals, chips, today ring
     · the week grid is the agenda-2 backdrop: mono hour gutter + seven tall
       banded cells
     · every day cell is one big select target (role=button, Enter/Space);
       chips stop propagation so an existing event still opens its editor
     · a cell shows at most MAX_CHIPS chips and then a monospaced "+N more"
     · the right-hand day panel is the agenda-2 day dial: big numeral, mono
       meta, 58px hour-tick gutter, colour-chipped rows, all-day flag row,
       empty-state hint and a "New event" primary — it is a SIDE PANEL and
       never becomes a modal
     · no emoji: only inline SVG chevrons / close / plus / arrow

   All styling lives in PAGE_CSS below; index.css and shell.css are untouched.
   Event fetch range, recurrence expansion, task reminders, list view, API
   calls and delete semantics are unchanged.
   ------------------------------------------------------------------------- */

interface CalendarEvent extends RecurringEventLike {
  id: string | number;
  title: string;
  startsAt: string;
  /** IANA zone the row is anchored in; null means "browser zone". */
  timezone?: string | null;
}

interface EventDraft {
  id: string | number | null;
  title: string;
  kind: EventKind;
  date: string; // YYYY-MM-DD
  time: string; // HH:MM or ""
  endTime: string; // HH:MM or ""
  allDay: boolean;
  notes: string;
  repeat: RepeatRule;
  repeatWeekday: number; // 0..6
  repeatOccurrence: number; // 1..5 or -1
  repeatUntil: string; // YYYY-MM-DD or ""
  color: string;
  /** IANA zone name (e.g. "Asia/Hong_Kong"); never a UTC offset. */
  timezone: string;
}

/** What the open draft belongs to: the edited row plus the occurrence day. */
interface DraftContext {
  event: CalendarEvent | null;
  day: string;
}

type CalView = "month" | "week" | "list";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAY_NAMES = [
  "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
];
const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const REPEAT_RULES: { value: RepeatRule; label: string }[] = [
  { value: "none", label: "Does not repeat" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly (same date)" },
  { value: "monthly-weekday", label: "Monthly (same weekday)" },
  { value: "yearly", label: "Yearly" },
];
const REPEAT_SHORT: Record<RepeatRule, string> = {
  none: "Off",
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly",
  "monthly-weekday": "Monthly · wd",
  yearly: "Yearly",
};
/* Frost Console palette for the colour picker lives in
   components/EventColorPalette.tsx (EVENT_SWATCHES). */
const MAX_CHIPS = 3;
const TICK_HOURS = ["08:00", "11:00", "14:00", "17:00", "20:00"];

function firstOfMonth(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

function addMonths(view: Date, delta: number): Date {
  return new Date(view.getFullYear(), view.getMonth() + delta, 1);
}

function monthBounds(view: Date): { days: number; lead: number } {
  const y = view.getFullYear();
  const m = view.getMonth();
  const days = new Date(y, m + 1, 0).getDate();
  return { days, lead: new Date(y, m, 1).getDay() };
}

/**
 * The window the events endpoint is asked for: the viewed month plus a week of
 * slack on either side, so the week view can spill into the neighbouring
 * months without a second round trip. Recurring series that reach into the
 * window are returned by the server wherever they started.
 */
function monthApiRange(view: Date): { from: string; to: string } {
  const y = view.getFullYear();
  const m = view.getMonth();
  const last = new Date(y, m + 1, 0).getDate();
  return {
    from: new Date(y, m, 1 - 7).toISOString(),
    to: new Date(y, m, last + 7, 23, 59, 59, 999).toISOString(),
  };
}

function timePart(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function timeLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

function hhmmToMinutes(v: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(v);
  if (!m) return null;
  const mins = Number(m[1]) * 60 + Number(m[2]);
  return mins >= 0 && mins < 1440 ? mins : null;
}

/* ---------------------------------------------------------------------------
   IANA zone helpers. The dial stores a zone NAME (never an offset), so every
   wall clock is read from and written to the instant in that zone: 21:00 typed
   in Asia/Hong_Kong must still read 21:00 after the row is re-anchored to
   another zone, which means the INSTANT is recomputed and the text is not.
   --------------------------------------------------------------------------- */

/** The browser's own zone: the fallback when a row carries none. */
const BROWSER_ZONE = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
})();

/** A zone the runtime accepts, or the browser zone when it does not. */
function safeZone(zone: string | null | undefined): string {
  const z = (zone ?? "").trim();
  if (!z) return BROWSER_ZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: z });
    return z;
  } catch {
    return BROWSER_ZONE;
  }
}

/** The wall clock of an instant as seen in `zone`. */
function zonePartsOf(
  date: Date,
  zone: string,
): { y: number; mo: number; d: number; h: number; mi: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const num = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
  return {
    y: num("year"),
    mo: num("month"),
    d: num("day"),
    h: num("hour") % 24,
    mi: num("minute"),
  };
}

/** Offset of `zone` at the instant `utcMs`: local = utc + offset. */
function zoneOffsetMs(utcMs: number, zone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(new Date(utcMs));
  const num = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
  const asUtc = Date.UTC(
    num("year"),
    num("month") - 1,
    num("day"),
    num("hour") % 24,
    num("minute"),
    num("second"),
  );
  return asUtc - utcMs;
}

/**
 * The instant a wall clock in `zone` denotes. One correction pass is enough
 * for every offset except a DST change, which the second pass resolves.
 */
function instantInZone(
  y: number,
  mo: number,
  d: number,
  h: number,
  mi: number,
  zone: string,
): number {
  const asUtc = Date.UTC(y, mo, d, h, mi);
  let offset = zoneOffsetMs(asUtc, zone);
  let ms = asUtc - offset;
  const again = zoneOffsetMs(ms, zone);
  if (again !== offset) ms = asUtc - again;
  return ms;
}

/** Wall clock of an instant read in `zone`, as "HH:MM". */
function timePartInZone(iso: string, zone: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = zonePartsOf(d, zone);
  return `${String(p.h).padStart(2, "0")}:${String(p.mi).padStart(2, "0")}`;
}

/** Wall clock day of an instant read in `zone`, as "YYYY-MM-DD". */
function dateKeyInZone(iso: string, zone: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const p = zonePartsOf(d, zone);
  return `${p.y}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}

let zoneListCache: string[] | null = null;
/** Every zone the runtime knows, with the browser zone always present. */
function supportedZones(): string[] {
  if (!zoneListCache) {
    const intl = Intl as typeof Intl & {
      supportedValuesOf?: (key: "timeZone") => string[];
    };
    let list: string[] = [];
    try {
      list = typeof intl.supportedValuesOf === "function" ? intl.supportedValuesOf("timeZone") : [];
    } catch {
      list = [];
    }
    zoneListCache = list.includes(BROWSER_ZONE) ? list : [BROWSER_ZONE, ...list];
  }
  return zoneListCache;
}

const offsetLabelCache = new Map<string, string>();
/** "UTC+8" / "UTC-5:30" / "UTC+0" for a zone, so zones read apart in the list. */
function zoneOffsetLabel(zone: string): string {
  const hit = offsetLabelCache.get(zone);
  if (hit) return hit;
  let label = "UTC+0";
  try {
    const mins = Math.round(zoneOffsetMs(Date.now(), zone) / 60000);
    const abs = Math.abs(mins);
    const h = Math.floor(abs / 60);
    const m = abs % 60;
    label = `UTC${mins < 0 ? "-" : "+"}${h}${m ? `:${String(m).padStart(2, "0")}` : ""}`;
  } catch {
    /* an unrecognised zone reads as UTC rather than throwing */
  }
  offsetLabelCache.set(zone, label);
  return label;
}

/** Build startsAt (and payload extras) from a draft; null when invalid. */
function draftToTimes(draft: EventDraft): {
  startsAt: string;
  endsAt?: string;
} | null {
  const date = parseDateKey(draft.date);
  if (!date) return null;
  const y = date.getFullYear();
  const mo = date.getMonth();
  const dd = date.getDate();
  /* An all-day block has no zone, so it keeps the browser's midnight. A timed
     block is anchored in draft.timezone: the typed wall clock is re-projected
     onto that zone instead of being read in the browser's. */
  const zone = safeZone(draft.timezone);
  const startMs = draft.allDay
    ? new Date(y, mo, dd).getTime()
    : (() => {
        const mins = draft.time ? hhmmToMinutes(draft.time) : 0;
        if (mins === null) return null;
        return instantInZone(y, mo, dd, Math.floor(mins / 60), mins % 60, zone);
      })();
  if (startMs === null) return null;
  if (draft.allDay || !draft.endTime) {
    return { startsAt: new Date(startMs).toISOString() };
  }
  const endMins = hhmmToMinutes(draft.endTime);
  if (endMins === null) return null;
  const startDayMins = draft.time ? hhmmToMinutes(draft.time) ?? 0 : 0;
  let endMs = instantInZone(y, mo, dd, Math.floor(endMins / 60), endMins % 60, zone);
  if (endMins <= startDayMins) {
    // Sweep an end before the start into the next day so it stays valid.
    endMs += 86_400_000;
  }
  return {
    startsAt: new Date(startMs).toISOString(),
    endsAt: new Date(endMs).toISOString(),
  };
}

/** Normalise a stored colour to #rrggbb so an alpha wash can be derived. */
function normalizeHex(color: string | null | undefined): string | null {
  const c = (color ?? "").trim();
  if (/^#[0-9a-fA-F]{6}$/.test(c)) return c;
  if (/^#[0-9a-fA-F]{3}$/.test(c)) {
    return `#${c[1]}${c[1]}${c[2]}${c[2]}${c[3]}${c[3]}`;
  }
  if (/^#[0-9a-fA-F]{8}$/.test(c)) return c.slice(0, 7);
  return null;
}

/**
 * Chip variables: the event colour drives a 3px left rail, a 2.5% wash and a
 * hairline of the same hue. Reminders fall back to teal, plain events to
 * steel — ice-cyan stays reserved for interactive and active states.
 */
function chipStyle(event: RecurringEventLike): CSSProperties {
  const hex = normalizeHex(event.color);
  if (hex) {
    return {
      "--chip-rail": hex,
      "--chip-wash": `${hex}18`,
      "--chip-line": `${hex}3d`,
    } as CSSProperties;
  }
  if (event.kind === "reminder") {
    return {
      "--chip-rail": "#0f766e",
      "--chip-wash": "rgba(20, 184, 166, 0.10)",
      "--chip-line": "rgba(20, 184, 166, 0.28)",
    } as CSSProperties;
  }
  return {
    "--chip-rail": "#64748b",
    "--chip-wash": "rgba(100, 116, 139, 0.10)",
    "--chip-line": "rgba(100, 116, 139, 0.26)",
  } as CSSProperties;
}

/** A solid rail colour for the day-panel bar. */
function railColor(event: RecurringEventLike): string {
  const hex = normalizeHex(event.color);
  if (hex) return hex;
  return event.kind === "reminder" ? "#0f766e" : "#0ea5e9";
}

/** The events endpoint answers with a bare list or a wrapped envelope. */
function extractEvents(res: unknown): CalendarEvent[] {
  if (Array.isArray(res)) return res as CalendarEvent[];
  if (!res || typeof res !== "object") return [];
  const root = res as Record<string, unknown>;
  if (Array.isArray(root.events)) return root.events as CalendarEvent[];
  const page = root.page;
  if (page && typeof page === "object") {
    const inner = (page as Record<string, unknown>).events;
    if (Array.isArray(inner)) return inner as CalendarEvent[];
  }
  return [];
}

/** Keep the same day-of-month when the viewed month changes. */
function syncDayToMonth(monthDate: Date, currentKey: string): string {
  const current = parseDateKey(currentKey);
  const day = current ? current.getDate() : 1;
  const max = new Date(monthDate.getFullYear(), monthDate.getMonth() + 1, 0).getDate();
  return dateKey(
    new Date(monthDate.getFullYear(), monthDate.getMonth(), Math.min(day, max)),
  );
}

/* ---------------------------------------------------------------------------
   Deep links — /calendar?date=YYYY-MM-DD&event=<uuid>

   The href is composed by the links API (server/src/routes/links.ts); this is
   the other half of that contract:

     ?date=  frames the visible month and selects the day, so a link to a day
             in another month does not land on an invisible selection.
     ?event= opens the row in the same Event dial a chip click opens. A
             recurring series is ONE row, so the id opens the series and
             ?date= picks which occurrence the dial is framed on.

   Both are honoured on first load, on every later param change and on
   back/forward, and both are re-written with `replace: true` when the user
   drives the page, so history is not flooded and a stale param never fights
   the user.
   --------------------------------------------------------------------------- */

const LINK_EVENT_NOTICE = "That event could not be found";

/** A calendar month as one integer, for "is the loaded window still the viewed one?". */
function monthStamp(date: Date): number {
  return date.getFullYear() * 12 + date.getMonth();
}

/**
 * `?date=` / `?event=` as a validated pair. A malformed date is ignored rather
 * than trusted (`parseDateKey` rejects "2026-02-31" and anything that is not
 * YYYY-MM-DD); the raw event id is kept so an id that no longer resolves is
 * reported instead of silently dropped.
 */
function readCalendarLink(params: URLSearchParams): { day: string | null; eventId: string | null } {
  const rawDay = (params.get("date") ?? "").trim();
  const rawEvent = (params.get("event") ?? "").trim();
  return {
    day: rawDay && parseDateKey(rawDay) ? rawDay : null,
    eventId: rawEvent ? rawEvent.toLowerCase() : null,
  };
}

/** ISO week number, Monday-first. */
function weekNumber(d: Date): number {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = (t.getUTCDay() + 6) % 7;
  t.setUTCDate(t.getUTCDate() - dayNum + 3);
  const firstThursday = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
  const fDayNum = (firstThursday.getUTCDay() + 6) % 7;
  firstThursday.setUTCDate(firstThursday.getUTCDate() - fDayNum + 3);
  return 1 + Math.round((t.getTime() - firstThursday.getTime()) / (7 * 86_400_000));
}

function dayOfYear(d: Date): number {
  const start = new Date(d.getFullYear(), 0, 1);
  const here = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((here.getTime() - start.getTime()) / 86_400_000) + 1;
}

/** "Tue · 28 Oct 2026" for the date station. */
function longDateLabel(key: string): string {
  const d = parseDateKey(key);
  if (!d) return key;
  return `${WEEKDAYS[d.getDay()]} · ${d.getDate()} ${MONTH_NAMES[d.getMonth()].slice(0, 3)} ${d.getFullYear()}`;
}

/** Countdown chip for the parked side card: T-3d / TODAY / T+2d. */
function countdownLabel(key: string): string {
  const d = parseDateKey(key);
  if (!d) return "T—";
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((d.getTime() - today.getTime()) / 86_400_000);
  if (days === 0) return "TODAY";
  return days > 0 ? `T-${days}d` : `T+${Math.abs(days)}d`;
}

/** Side-card sub line: the size of the block. */
function windowLabel(draft: EventDraft): string {
  if (draft.allDay) return "all-day block";
  const start = draft.time ? hhmmToMinutes(draft.time) : null;
  const end = draft.endTime ? hhmmToMinutes(draft.endTime) : null;
  if (start === null) return "no time set";
  if (end === null) return `opens ${draft.time}`;
  const mins = end > start ? end - start : end + 1440 - start;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  const len = h ? `${h}h${m ? String(m).padStart(2, "0") : ""}` : `${m}m`;
  return `${draft.time} · ${len} block`;
}

/* self-contained layout CSS — index.css and shell.css are not touched */
const PAGE_CSS = `
.fc-page {
  /* page palette (glacier / panel / ink / ice / hairline) */
  --fc-glacier: #f2f6fa;
  --fc-a: #ffffff; --fc-b: #f7fafd;
  --fc-ink: #0e1b28; --fc-ink-2: #40506a; --fc-ink-3: #6b7a92;
  --fc-cyan: #0ea5e9; --fc-cyan2: #22d3ee;
  --fc-hair: #d7e1ec; --fc-hair-strong: #bfcfde;
  --fc-red: #e5484d;
  --fc-grad: linear-gradient(180deg, #ffffff 0%, #f7fafd 100%);
  --fc-cyan-grad: linear-gradient(135deg, #0ea5e9 0%, #22d3ee 100%);
  color: var(--fc-ink);
  font-size: 13px;
}
/* the template .btn is full width; inside the page every control is compact */
.fc-page .btn:not(.btn-block) { width: auto; }

/* ---------- head ---------- */
.fc-page .fc-head { align-items: flex-end; }
.fc-head-main { display: flex; align-items: flex-end; gap: 16px; flex-wrap: wrap; min-width: 0; }
.fc-caps {
  display: block; font-family: var(--frost-mono); font-size: 10px; font-weight: 500;
  letter-spacing: 0.2em; text-transform: uppercase; color: var(--fc-ink-3);
  margin-bottom: 4px;
}
.fc-page .fc-title {
  font-size: 19px; font-weight: 700; letter-spacing: -0.02em; line-height: 1.2;
  color: var(--fc-ink);
}
.fc-stepper { display: flex; align-items: center; gap: 6px; padding-bottom: 3px; }
.fc-step-btn {
  width: 26px; height: 26px; flex: none; display: grid; place-items: center;
  border-radius: 7px; border: 1px solid var(--fc-hair); background: #ffffff;
  color: var(--fc-ink-3); cursor: pointer;
  transition: border-color 0.16s ease, color 0.16s ease, background 0.16s ease;
}
.fc-step-btn:hover { border-color: var(--fc-cyan); color: var(--fc-cyan); background: var(--fc-b); }
.fc-step-btn:focus-visible { outline: 2px solid var(--fc-cyan); outline-offset: 2px; }
.fc-readout {
  font-family: var(--frost-mono); font-size: 10.5px; font-weight: 600;
  letter-spacing: 0.16em; text-transform: uppercase; color: var(--fc-ink-2);
  padding: 6px 11px; border-radius: 8px;
  border: 1px solid var(--fc-hair); background: var(--fc-grad);
  white-space: nowrap;
}
.fc-head-actions { margin-left: auto; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }

/* segmented view switch — the active segment is the only filled block */
.fc-segmented {
  display: inline-flex; gap: 2px; padding: 2px; border-radius: 9px;
  background: var(--fc-b); border: 1px solid var(--fc-hair);
}
.fc-segmented button {
  border: none; background: transparent; color: var(--fc-ink-3);
  font-family: var(--frost-mono); font-size: 10px; font-weight: 600;
  letter-spacing: 0.14em; text-transform: uppercase;
  padding: 6px 12px; border-radius: 7px; cursor: pointer;
  transition: background 0.16s ease, color 0.16s ease;
}
.fc-segmented button:hover { background: rgba(14, 165, 233, 0.08); color: #0b7fb5; }
.fc-segmented button[aria-checked="true"] {
  background: var(--fc-cyan-grad); color: #ffffff;
  box-shadow: 0 6px 14px -9px rgba(14, 165, 233, 0.95);
}
.fc-segmented button:focus-visible { outline: 2px solid var(--fc-cyan); outline-offset: 1px; }

/* cyan-gradient primary + hairline ghost, mono small-caps */
.fc-btn-add {
  display: inline-flex; align-items: center; gap: 7px;
  font-family: var(--frost-mono); font-size: 10.5px; font-weight: 600;
  letter-spacing: 0.16em; text-transform: uppercase;
  padding: 9px 16px; border-radius: 999px; border: none;
  background: var(--fc-cyan-grad); color: #ffffff; cursor: pointer;
  box-shadow: 0 8px 18px -11px rgba(14, 165, 233, 0.95);
  transition: box-shadow 0.15s ease, transform 0.15s ease;
}
.fc-btn-add:hover { box-shadow: 0 10px 24px -10px rgba(14, 165, 233, 0.95); transform: translateY(-1px); }
.fc-btn-add:focus-visible { outline: 2px solid var(--fc-cyan); outline-offset: 2px; }
.fc-btn-ghost {
  font-family: var(--frost-mono); font-size: 10.5px; font-weight: 600;
  letter-spacing: 0.16em; text-transform: uppercase;
  padding: 9px 15px; border-radius: 999px;
  border: 1px solid var(--fc-hair-strong); background: transparent;
  color: var(--fc-ink-2); cursor: pointer;
  transition: border-color 0.15s ease, color 0.15s ease, background 0.15s ease;
}
.fc-btn-ghost:hover { border-color: var(--fc-ink-3); color: var(--fc-ink); background: var(--fc-b); }
.fc-btn-ghost:focus-visible { outline: 2px solid var(--fc-cyan); outline-offset: 2px; }

/* quiet inline notice for a deep link whose target is gone — mono small-caps
   on a hairline pill, same weight as the panel hints */
.fc-link-note {
  display: inline-flex; align-items: center; align-self: flex-start; gap: 8px;
  margin: 0; padding: 6px 12px; border-radius: 999px;
  border: 1px solid var(--fc-hair); background: rgba(255, 255, 255, 0.72);
  font-family: var(--frost-mono); font-size: 9px; font-weight: 600;
  letter-spacing: 0.16em; text-transform: uppercase; color: var(--fc-ink-3);
}

/* ---------- layout ---------- */
.fc-body { display: block; }
.fc-layout {
  display: grid; grid-template-columns: minmax(0, 1fr) 330px;
  gap: 16px; align-items: start;
}
@media (max-width: 1080px) { .fc-layout { grid-template-columns: minmax(0, 1fr); } }

/* ---------- panels ---------- */
.fc-page .fc-panel {
  background: var(--fc-grad);
  border: 1px solid var(--fc-hair);
  border-radius: 14px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.9), 0 12px 30px -26px rgba(14, 27, 40, 0.5);
  overflow: hidden;
}
.fc-page .fc-panel-head {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 11px 14px;
  border-bottom: 1px solid var(--fc-hair);
  background: rgba(247, 250, 253, 0.7);
}
.fc-panel-title {
  font-family: var(--frost-mono); font-size: 10px; font-weight: 600;
  letter-spacing: 0.22em; text-transform: uppercase; color: var(--fc-ink-3);
  white-space: nowrap;
}
.fc-panel-hint {
  font-family: var(--frost-mono); font-size: 9.5px; letter-spacing: 0.12em;
  text-transform: uppercase; color: var(--fc-ink-3);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.fc-panel-bd { padding: 12px; }

/* ---------- month view (agenda-1 backdrop) ---------- */
.fc-dow {
  display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 7px;
  margin-bottom: 7px;
}
.fc-dow span {
  font-family: var(--frost-mono); font-size: 9.5px; font-weight: 600;
  letter-spacing: 0.2em; text-transform: uppercase; color: var(--fc-ink-3);
  text-align: center;
}
.fc-month-grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 7px; }

/* ---------- week view (agenda-2 backdrop) ---------- */
.fc-week-head {
  display: grid; grid-template-columns: 44px repeat(7, minmax(0, 1fr)); gap: 7px;
  margin-bottom: 7px;
}
.fc-week-head .fc-gh {
  font-family: var(--frost-mono); font-size: 9.5px; font-weight: 600;
  letter-spacing: 0.18em; text-transform: uppercase; color: var(--fc-ink-3);
  text-align: center;
}
.fc-week-body { display: grid; grid-template-columns: 44px minmax(0, 1fr); gap: 7px; }
.fc-axis {
  display: flex; flex-direction: column; justify-content: space-between;
  font-family: var(--frost-mono); font-size: 9px; letter-spacing: 0.06em;
  color: var(--fc-ink-3); text-align: right; padding: 9px 0 12px;
}
.fc-axis span { position: relative; }
.fc-axis span::after {
  content: ""; position: absolute; right: -5px; top: 50%; width: 4px; height: 1px;
  background: var(--fc-hair-strong);
}
.fc-week-cols { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 7px; }
.fc-week-cols .fc-day { min-height: 250px; }

/* ---------- day cell ---------- */
.fc-day {
  position: relative; min-width: 0; min-height: 96px;
  container-type: inline-size; container-name: daycell;
  display: flex; flex-direction: column; gap: 5px;
  padding: 7px 7px 8px; border-radius: 10px;
  background: var(--fc-grad);
  border: 1px solid var(--fc-hair);
  cursor: pointer; text-align: left;
  transition: border-color 0.16s ease, box-shadow 0.16s ease, background 0.16s ease;
}
.fc-day:hover { border-color: rgba(14, 165, 233, 0.45); box-shadow: 0 10px 22px -20px rgba(14, 27, 40, 0.6); }
.fc-day:focus-visible { outline: 2px solid var(--fc-cyan); outline-offset: 2px; }
/* a day that belongs to the neighbouring month reads as quieter */
.fc-day.is-out { background: rgba(247, 250, 253, 0.55); border-color: rgba(215, 225, 236, 0.7); }
.fc-day.is-out .fc-day-num { color: var(--fc-ink-3); font-weight: 500; }
/* today: ice-cyan inset ring plus a filled numeral, so "today" and
   "selected" never read as the same state */
.fc-day.is-today { border-color: var(--fc-cyan); box-shadow: inset 0 0 0 1px var(--fc-cyan); }
.fc-day.is-today .fc-day-num {
  background: var(--fc-cyan-grad); color: #ffffff;
  border-radius: 5px; padding: 1px 5px;
}
/* selected: cyan wash, the day the right-hand panel is showing */
.fc-day.is-selected {
  border-color: rgba(14, 165, 233, 0.55);
  background: linear-gradient(180deg, rgba(14, 165, 233, 0.08) 0%, var(--fc-b) 100%);
}
.fc-day.is-selected.is-today { box-shadow: inset 0 0 0 1px var(--fc-cyan); }
.fc-day.is-selected:not(.is-today) .fc-day-num { color: #0b7fb5; }

.fc-day-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.fc-day-num {
  font-family: var(--frost-mono); font-size: 11px; font-weight: 600;
  line-height: 1.2; font-variant-numeric: tabular-nums; color: var(--fc-ink-2);
}
.fc-day-count {
  font-family: var(--frost-mono); font-size: 8.5px; letter-spacing: 0.06em;
  color: var(--fc-ink-3); flex: none;
}

/* chips: colour rides a 3px left rail plus a faint wash, never the text */
.fc-day-chips { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.fc-chip {
  display: flex; align-items: baseline; gap: 4px;
  width: 100%; min-width: 0; overflow: hidden;
  padding: 2px 5px 2px 4px; border-radius: 6px;
  border: 1px solid var(--chip-line, rgba(14, 165, 233, 0.25));
  border-left: 3px solid var(--chip-rail, var(--fc-cyan));
  background: var(--chip-wash, rgba(14, 165, 233, 0.10));
  font: inherit; text-align: left; cursor: pointer;
  transition: box-shadow 0.14s ease, border-color 0.14s ease;
}
.fc-chip:hover { box-shadow: 0 6px 14px -12px rgba(14, 27, 40, 0.7); }
.fc-chip:focus-visible { outline: 2px solid var(--fc-cyan); outline-offset: 1px; }
.fc-chip-time {
  flex: none; font-family: var(--frost-mono); font-size: 9.5px;
  color: var(--fc-ink-3); letter-spacing: 0.01em; white-space: nowrap;
}
.fc-chip-title {
  flex: 1; min-width: 0; font-size: 10.5px; font-weight: 500; color: var(--fc-ink);
  /* no ellipsis: the title runs to the full width and fades out at the edge */
  white-space: nowrap; overflow: hidden;
  -webkit-mask-image: linear-gradient(to right, black calc(100% - 16px), transparent);
  mask-image: linear-gradient(to right, black calc(100% - 16px), transparent);
}
/* a narrow month cell keeps the title and drops the mono time, so the chip
   never collapses to a single truncated glyph */
@container daycell (max-width: 148px) {
  .fc-chip { gap: 0; }
  .fc-chip-time { display: none; }
  /* a task row sheds its pill, its mono time and its second marker here: the
     icon stays beside the title and the cell hands all its width to the words */
  .fc-remind-chip { gap: 3px; }
  .fc-remind-dot, .fc-remind-chip-time, .fc-remind-kind { display: none; }
}
.fc-more {
  align-self: flex-start;
  font-family: var(--frost-mono); font-size: 9px; letter-spacing: 0.08em;
  color: var(--fc-ink-3); background: transparent; border: none;
  padding: 1px 4px; border-radius: 5px; cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease;
}
.fc-more:hover { background: rgba(14, 165, 233, 0.08); color: #0b7fb5; }
.fc-more:focus-visible { outline: 2px solid var(--fc-cyan); outline-offset: 1px; }

/* ---------- agenda (list) view ---------- */
.fc-agenda-day {
  display: flex; align-items: baseline; gap: 9px; width: 100%;
  font-family: var(--frost-mono); font-size: 10px; font-weight: 600;
  letter-spacing: 0.18em; text-transform: uppercase; color: var(--fc-ink-3);
  background: transparent; border: none; padding: 14px 2px 7px; cursor: pointer;
  text-align: left;
}
.fc-agenda-day:hover { color: #0b7fb5; }
.fc-agenda-day:focus-visible { outline: 2px solid var(--fc-cyan); outline-offset: 1px; }
.fc-agenda-day .today-flag { color: var(--fc-cyan); }
.fc-agenda-row {
  display: flex; align-items: center; gap: 9px; width: 100%;
  padding: 9px 11px; border-radius: 10px; text-align: left;
  background: #ffffff; border: 1px solid var(--fc-hair);
  font: inherit; color: var(--fc-ink); cursor: pointer; margin-bottom: 6px;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}
.fc-agenda-row:hover { border-color: rgba(14, 165, 233, 0.45); box-shadow: 0 8px 18px -18px rgba(14, 27, 40, 0.7); }
.fc-agenda-row:focus-visible { outline: 2px solid var(--fc-cyan); outline-offset: 1px; }
.fc-agenda-row .fc-agenda-bar { width: 3px; align-self: stretch; border-radius: 2px; flex: none; }
.fc-agenda-row .fc-agenda-title {
  flex: 1; min-width: 0; font-size: 12.5px; font-weight: 500;
  /* no ellipsis: the title runs to the full width and fades out at the edge */
  white-space: nowrap; overflow: hidden;
  -webkit-mask-image: linear-gradient(to right, black calc(100% - 16px), transparent);
  mask-image: linear-gradient(to right, black calc(100% - 16px), transparent);
}
.fc-agenda-row .fc-agenda-time {
  flex: none; font-family: var(--frost-mono); font-size: 10px; color: var(--fc-ink-3);
}
.fc-kind-badge {
  flex: none; font-family: var(--frost-mono); font-size: 9px; font-weight: 600;
  letter-spacing: 0.16em; text-transform: uppercase;
  padding: 3px 8px; border-radius: 5px;
  border: 1px solid rgba(14, 165, 233, 0.3); background: rgba(14, 165, 233, 0.08);
  color: #0b7fb5;
}
.fc-kind-badge.is-reminder {
  background: rgba(20, 184, 166, 0.10); border-color: rgba(20, 184, 166, 0.32); color: #0f766e;
}

/* ---------- right-hand day panel (agenda-2 day dial) ---------- */
.fc-daypanel { display: flex; flex-direction: column; }
.fc-dp-head {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 11px 14px; border-bottom: 1px solid var(--fc-hair);
  background: rgba(247, 250, 253, 0.7);
}
.fc-dp-head .fc-caps { margin: 0; }
.fc-dp-head-meta {
  font-family: var(--frost-mono); font-size: 9px; letter-spacing: 0.16em;
  text-transform: uppercase; color: var(--fc-cyan);
  border: 1px solid rgba(14, 165, 233, 0.24); background: rgba(14, 165, 233, 0.07);
  border-radius: 5px; padding: 2px 7px;
}
.fc-dp-dial { display: flex; align-items: flex-end; gap: 14px; padding: 14px 14px 12px; }
.fc-dp-num {
  font-family: var(--frost-mono); font-size: 50px; font-weight: 600; line-height: 0.9;
  letter-spacing: -0.02em;
  background: var(--fc-cyan-grad); -webkit-background-clip: text; background-clip: text;
  color: transparent; font-variant-numeric: tabular-nums;
}
.fc-dp-side { padding-bottom: 4px; min-width: 0; }
.fc-dp-date {
  font-family: var(--frost-mono); font-size: 11.5px; letter-spacing: 0.12em;
  color: var(--fc-ink); white-space: nowrap;
}
.fc-dp-sub {
  font-family: var(--frost-mono); font-size: 9px; letter-spacing: 0.16em;
  text-transform: uppercase; color: var(--fc-ink-3); margin-top: 3px; white-space: nowrap;
}
.fc-dp-strip {
  display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px;
  padding: 0 14px 12px;
}
.fc-ds {
  display: flex; flex-direction: column; align-items: center; gap: 2px;
  padding: 6px 1px; border-radius: 7px; border: 1px solid var(--fc-hair);
  background: #ffffff; cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.fc-ds .fc-ds-n {
  font-family: var(--frost-mono); font-size: 10.5px; color: var(--fc-ink-2);
  font-variant-numeric: tabular-nums;
}
.fc-ds .fc-ds-w {
  font-family: var(--frost-mono); font-size: 7px; letter-spacing: 0.12em;
  text-transform: uppercase; color: var(--fc-ink-3);
}
.fc-ds:hover { border-color: rgba(14, 165, 233, 0.45); }
.fc-ds:focus-visible { outline: 2px solid var(--fc-cyan); outline-offset: 1px; }
.fc-ds.pas { opacity: 0.5; }
.fc-ds.on { background: var(--fc-cyan-grad); border-color: transparent; }
.fc-ds.on .fc-ds-n, .fc-ds.on .fc-ds-w { color: #ffffff; }

.fc-dp-list { padding: 0 14px 6px; }
.fc-dp-row { display: grid; grid-template-columns: 52px minmax(0, 1fr); margin-bottom: 8px; }
.fc-dp-gutter {
  font-family: var(--frost-mono); font-size: 10px; color: var(--fc-cyan);
  text-align: right; padding: 13px 12px 0 0; position: relative; white-space: nowrap;
}
.fc-dp-gutter::after {
  content: ""; position: absolute; right: 0; top: 21px; width: 6px; height: 2px;
  background: var(--fc-cyan); border-radius: 2px;
}
.fc-dp-gutter.is-quiet { color: var(--fc-ink-3); }
.fc-dp-gutter.is-quiet::after { background: var(--fc-hair-strong); }
.fc-dp-gutter.is-allday { font-size: 9px; letter-spacing: 0.08em; color: var(--fc-ink-3); padding-top: 12px; }
.fc-dp-gutter.is-allday::after { background: var(--fc-hair-strong); }

.fc-dp-ev {
  display: flex; align-items: center; gap: 9px; min-width: 0;
  background: #ffffff; border: 1px solid var(--fc-hair); border-radius: 11px;
  padding: 9px 10px; font: inherit; color: var(--fc-ink); text-align: left;
  cursor: pointer;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}
button.fc-dp-ev:hover { border-color: rgba(14, 165, 233, 0.45); box-shadow: 0 8px 18px -18px rgba(14, 27, 40, 0.7); }
button.fc-dp-ev:focus-visible { outline: 2px solid var(--fc-cyan); outline-offset: 1px; }
.fc-dp-ev.is-allday {
  border-style: dashed; border-color: rgba(34, 211, 238, 0.5);
  background: rgba(34, 211, 238, 0.07);
}
.fc-dp-ev.is-task { cursor: default; }
.fc-dp-bar { width: 3px; align-self: stretch; border-radius: 2px; flex: none; }
.fc-dp-body { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.fc-dp-name {
  font-size: 12px; font-weight: 600; color: var(--fc-ink);
  /* no ellipsis: same right-edge fade as the event chip title */
  white-space: nowrap; overflow: hidden;
  -webkit-mask-image: linear-gradient(to right, black calc(100% - 16px), transparent);
  mask-image: linear-gradient(to right, black calc(100% - 16px), transparent);
}
.fc-dp-evsub {
  font-family: var(--frost-mono); font-size: 8.5px; letter-spacing: 0.1em;
  text-transform: uppercase; color: var(--fc-ink-3); margin-top: 2px;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.fc-dp-chip {
  flex: none; font-family: var(--frost-mono); font-size: 8px; font-weight: 600;
  letter-spacing: 0.14em; text-transform: uppercase; padding: 2px 6px; border-radius: 4px;
  border: 1px solid rgba(14, 165, 233, 0.3); background: rgba(14, 165, 233, 0.08);
  color: #0b7fb5;
}
.fc-dp-chip.is-rem {
  border-color: rgba(20, 184, 166, 0.32); background: rgba(20, 184, 166, 0.10); color: #0f766e;
}
.fc-dp-chip.is-task {
  border-color: rgba(14, 165, 233, 0.34); background: rgba(255, 255, 255, 0.8); color: #0b7fb5;
}
.fc-dp-empty {
  display: flex; align-items: center; gap: 9px; min-width: 0;
  border: 1px dashed var(--fc-hair-strong); border-radius: 11px;
  background: rgba(255, 255, 255, 0.62); padding: 10px 11px;
}
.fc-dp-empty span {
  font-family: var(--frost-mono); font-size: 9px; letter-spacing: 0.14em;
  text-transform: uppercase; color: var(--fc-ink-3);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.fc-dp-empty .fc-arrow { margin-left: auto; color: var(--fc-cyan); display: flex; flex: none; }
.fc-dp-foot {
  display: flex; align-items: center; gap: 8px;
  padding: 11px 14px 13px; border-top: 1px solid var(--fc-hair);
  background: rgba(247, 250, 253, 0.6); margin-top: auto;
}
.fc-dp-foot-meta {
  font-family: var(--frost-mono); font-size: 9px; letter-spacing: 0.14em;
  text-transform: uppercase; color: var(--fc-ink-3); margin-right: auto;
  white-space: nowrap;
}

/* ---------- task reminders (kanban remind_at, read-only merge) ---------- */
.fc-remind-chip {
  display: flex; align-items: baseline; gap: 5px;
  width: 100%; min-width: 0; overflow: hidden;
  padding: 2px 6px 2px 5px; border-radius: 6px;
  border: 1px solid rgba(14, 165, 233, 0.22);
  border-left: 3px solid var(--fc-cyan);
  background: rgba(14, 165, 233, 0.08);
}
.fc-remind-dot {
  flex: none; width: 9px; height: 9px; line-height: 9px; text-align: center;
  border-radius: 2px; background: var(--fc-cyan);
  color: #ffffff; font-family: var(--frost-mono); font-size: 7px; font-weight: 700;
}
.fc-remind-chip-time {
  flex: none; font-family: var(--frost-mono); font-size: 9.5px; font-weight: 600;
  color: #0b7fb5; white-space: nowrap;
}
.fc-remind-chip-title {
  flex: 1; min-width: 0; font-family: var(--frost-mono); font-size: 10px;
  font-weight: 600; color: var(--fc-ink-2);
  /* no ellipsis: same right-edge fade as the event chip title */
  white-space: nowrap; overflow: hidden;
  -webkit-mask-image: linear-gradient(to right, black calc(100% - 16px), transparent);
  mask-image: linear-gradient(to right, black calc(100% - 16px), transparent);
}
/* a task keeps its glyph next to its title: flex:none + a nowrap row, so the
   icon can never wrap away from the words it labels */
.fc-chip-task {
  flex: none; align-self: center; display: block;
  width: 9px; height: 9px; color: var(--fc-ink-3);
}
.fc-remind-kind {
  flex: none; font-family: var(--frost-mono); font-size: 8px; font-weight: 700;
  letter-spacing: 0.14em;
  padding: 0 5px; border-radius: 4px;
  border: 1px solid rgba(14, 165, 233, 0.3); background: rgba(255, 255, 255, 0.75);
  color: #0b7fb5;
}

/* ==================================================================
   EVENT DIAL — centre pop-up (cal-event-2)
   ================================================================== */
.fc-ev-root {
  position: fixed; inset: 0; z-index: 90;
  display: flex; align-items: center; justify-content: center; padding: 18px;
}
.fc-ev-dim {
  position: absolute; inset: 0;
  background:
    radial-gradient(ellipse 55% 38% at 22% 8%, rgba(14, 165, 233, 0.10) 0%, rgba(14, 165, 233, 0) 60%),
    rgba(14, 27, 40, 0.46);
  animation: fc-ev-fade 0.16s ease-out;
}
.fc-ev-modal {
  position: relative; z-index: 1;
  width: 560px; max-width: 100%; max-height: calc(100vh - 36px);
  display: flex; flex-direction: column; overflow: hidden;
  background: var(--fc-grad);
  border: 1px solid var(--fc-hair-strong); border-radius: 18px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.9),
              0 24px 60px rgba(14, 27, 40, 0.3),
              0 0 0 1px rgba(14, 165, 233, 0.10);
  animation: fc-ev-rise 0.18s ease-out;
}
.fc-ev-modal::before {
  content: ""; position: absolute; top: -170px; left: -190px; width: 360px; height: 360px;
  border-radius: 50%; border: 1px solid rgba(14, 165, 233, 0.11);
  pointer-events: none; z-index: 0;
}
@keyframes fc-ev-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes fc-ev-rise {
  from { opacity: 0; transform: translateY(8px) scale(0.99); }
  to { opacity: 1; transform: none; }
}
@media (prefers-reduced-motion: reduce) {
  .fc-ev-dim, .fc-ev-modal { animation: none; }
}
.fc-ev-form { display: flex; flex-direction: column; min-height: 0; flex: 1; }
.fc-ev-head {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 16px 20px 13px; border-bottom: 1px solid var(--fc-hair);
  position: relative; z-index: 1;
}
.fc-ev-caps {
  font-family: var(--frost-mono); font-size: 10px; font-weight: 500;
  letter-spacing: 0.26em; text-transform: uppercase; color: var(--fc-ink-3);
}
.fc-ev-caps b { color: var(--fc-cyan); font-weight: 600; }
.fc-ev-close {
  width: 30px; height: 30px; flex: none; display: grid; place-items: center;
  border-radius: 8px; border: 1px solid var(--fc-hair); background: #ffffff;
  color: var(--fc-ink-3); cursor: pointer;
  transition: border-color 0.15s ease, color 0.15s ease;
}
.fc-ev-close:hover { border-color: var(--fc-hair-strong); color: var(--fc-ink); }
.fc-ev-close:focus-visible { outline: 2px solid var(--fc-cyan); outline-offset: 2px; }
.fc-ev-body {
  padding: 16px 18px 8px; overflow-y: auto; overflow-x: hidden; min-height: 0; flex: 1;
}
.fc-ev-label {
  display: block; font-family: var(--frost-mono); font-size: 9.5px; font-weight: 600;
  letter-spacing: 0.22em; text-transform: uppercase; color: var(--fc-ink-3);
  margin-bottom: 5px;
}
.fc-ev-title-row { display: flex; align-items: flex-end; gap: 12px; }
.fc-ev-title-wrap { flex: 1; min-width: 0; }
.fc-ev-title {
  width: 100%; font: 700 25px/1.2 var(--sans-font, inherit); letter-spacing: -0.02em;
  color: var(--fc-ink); background: transparent; border: none;
  border-bottom: 1px solid transparent; outline: none; padding: 2px 0 6px;
}
.fc-ev-title::placeholder { color: rgba(107, 122, 146, 0.55); font-weight: 600; }
.fc-ev-title:focus { border-bottom-color: var(--fc-cyan); }
.fc-ev-coord {
  font-family: var(--frost-mono); font-size: 10px; letter-spacing: 0.14em;
  color: var(--fc-ink-3); padding-bottom: 9px; white-space: nowrap; flex: none;
}
/* dropdown chips: entry type, repeat and colour moved out of the dial and
   parked straight under the title row. Each chip is the popup's host and
   carries its own 44px target through a vertical-only ::after overlay. */
.fc-ev-chips {
  position: relative; display: flex; flex-wrap: wrap;
  column-gap: 8px; row-gap: 14px; margin-top: 10px;
}
.fc-ev-chip {
  position: relative; display: inline-flex; align-items: center; gap: 7px;
  min-height: 32px; padding: 6px 11px;
  border: 1px solid var(--fc-hair); border-radius: 999px;
  background: var(--fc-b); color: var(--fc-ink-2);
  font-family: var(--frost-mono); font-size: 9.5px; font-weight: 600;
  letter-spacing: 0.12em; text-transform: uppercase; white-space: nowrap;
  cursor: pointer;
  transition: border-color 0.14s ease, color 0.14s ease, background 0.14s ease;
}
.fc-ev-chip:hover { border-color: var(--fc-cyan); color: var(--fc-cyan); }
.fc-ev-chip.on {
  border-color: rgba(14, 165, 233, 0.45); background: rgba(14, 165, 233, 0.1);
  color: var(--fc-ink);
}
.fc-ev-chip:focus-visible { outline: 2px solid var(--fc-cyan); outline-offset: 2px; }
.fc-ev-chip::after { content: ""; position: absolute; inset: -7px 0; border-radius: inherit; }
.fc-ev-chip-lab { color: var(--fc-ink-3); }
.fc-ev-chip.on .fc-ev-chip-lab { color: inherit; }
.fc-ev-chip-val { font-weight: 700; }
.fc-ev-chip-dot {
  width: 9px; height: 9px; flex: none; border-radius: 3px;
  border: 1px solid rgba(14, 27, 40, 0.2);
}
.fc-ev-chip-chev {
  width: 10px; height: 10px; flex: none; fill: none; stroke: currentColor;
  stroke-width: 2.2; stroke-linecap: round; stroke-linejoin: round;
  transition: transform 0.15s ease;
}
.fc-ev-chip.on .fc-ev-chip-chev { transform: rotate(180deg); }
.fc-ev-pop {
  position: absolute; top: calc(100% + 6px); left: 0; z-index: 6;
  width: max-content; max-width: 100%;
  padding: 11px 12px; border: 1px solid var(--fc-hair-strong);
  border-radius: 12px; background: var(--fc-grad);
  box-shadow: 0 18px 40px -24px rgba(14, 27, 40, 0.55);
}
.fc-ev-pop:focus { outline: none; }
.fc-ev-pop:focus-visible { outline: 2px solid var(--fc-cyan); outline-offset: 2px; }
/* mobile-only countdown strip (desktop shows the parked side card) */
.fc-ev-sidebar {
  display: none; align-items: center; gap: 12px;
  margin: 0 0 12px; padding: 9px 12px;
  background: linear-gradient(135deg, rgba(14, 165, 233, 0.08), rgba(34, 211, 238, 0.10));
  border: 1px solid rgba(14, 165, 233, 0.22); border-radius: 10px;
}
.fc-ev-sidebar .fc-ev-side-big { font-size: 17px; }
.fc-ev-side-big {
  font-family: var(--frost-mono); font-size: 22px; font-weight: 600; color: var(--fc-cyan);
  line-height: 1.1;
}
.fc-ev-side-sub {
  font-family: var(--frost-mono); font-size: 8.5px; letter-spacing: 0.16em;
  text-transform: uppercase; color: var(--fc-ink-3); margin-top: 3px;
}

/* dial: hairline rail with stations */
/* The rail's centre line and every station dot's centre are derived from the
   same three custom properties, so the two cannot drift apart: the dot's left
   edge is solved from the rail's centre minus the dial padding, the station
   border and half the dot. Measured with getBoundingClientRect on both. */
.fc-ev-dial {
  --rail-x: 9px; --rail-w: 2px; --dial-pad: 26px; --dot-d: 12px; --station-bd: 1px;
  position: relative; padding-left: var(--dial-pad); margin-top: 14px;
}
.fc-ev-rail {
  position: absolute; left: var(--rail-x); top: 10px; bottom: 14px; width: var(--rail-w);
  background: linear-gradient(180deg, var(--fc-cyan) 0%, rgba(14, 165, 233, 0.16) 100%);
  border-radius: 2px;
}
.fc-ev-station {
  position: relative; background: #ffffff; border: 1px solid var(--fc-hair);
  border-radius: 12px; padding: 10px 12px; margin-bottom: 11px;
}
.fc-ev-dot {
  position: absolute; top: 15px;
  left: calc(var(--rail-x) + var(--rail-w) / 2 - var(--dial-pad) - var(--station-bd) - var(--dot-d) / 2);
  width: var(--dot-d); height: var(--dot-d); border-radius: 50%;
  background: var(--fc-cyan-grad); border: 2px solid #ffffff;
  box-shadow: 0 0 0 1px var(--fc-hair-strong);
}
.fc-ev-station.is-off .fc-ev-dot { background: var(--fc-a); border-color: var(--fc-a); box-shadow: 0 0 0 1px var(--fc-hair-strong); }
.fc-ev-input:disabled { opacity: 0.5; cursor: not-allowed; }
.fc-ev-side {
  position: absolute; right: -110px; top: 8px; width: 104px; text-align: right;
}
.fc-ev-row {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0;
}
.fc-ev-row + .fc-ev-row {
  margin-top: 8px; padding-top: 8px; border-top: 1px dashed var(--fc-hair);
}
.fc-ev-tag {
  flex: none; font-family: var(--frost-mono); font-size: 9px; font-weight: 600;
  letter-spacing: 0.18em; text-transform: uppercase; color: var(--fc-cyan);
  background: rgba(14, 165, 233, 0.08); border: 1px solid rgba(14, 165, 233, 0.22);
  border-radius: 5px; padding: 2px 6px;
}
.fc-ev-tag.off {
  color: var(--fc-ink-3); background: var(--fc-b); border-color: var(--fc-hair);
}
.fc-ev-row .fc-ev-label { margin: 0; }
.fc-ev-spacer { flex: 1 1 auto; }
.fc-ev-val {
  font-size: 13px; font-weight: 600; color: var(--fc-ink); white-space: nowrap;
}
.fc-ev-val.mono { font-family: var(--frost-mono); font-size: 11.5px; letter-spacing: 0.03em; }
.fc-ev-val.dim { color: var(--fc-ink-3); font-weight: 500; }

/* inputs — mono values on white, cyan focus */
.fc-ev-input {
  font-family: var(--frost-mono); font-size: 12px; letter-spacing: 0.02em;
  color: var(--fc-ink); background: #ffffff;
  border: 1px solid var(--fc-hair); border-radius: 8px;
  padding: 6px 9px; min-width: 0; outline: none;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}
.fc-ev-input:focus {
  border-color: var(--fc-cyan); box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.14);
}
.fc-ev-input:disabled { color: var(--fc-ink-3); background: var(--fc-b); }
.fc-ev-input.grow { flex: 1 1 140px; }
.fc-ev-input.time { width: 104px; flex: none; }
.fc-ev-dash { font-family: var(--frost-mono); font-size: 12px; color: var(--fc-ink-3); flex: none; }

/* toggle switch */
.fc-ev-toggle {
  position: relative; width: 38px; height: 22px; flex: none;
  border-radius: 11px; border: none; background: var(--fc-cyan-grad);
  cursor: pointer; padding: 0;
}
.fc-ev-toggle .knob {
  position: absolute; top: 3px; right: 3px; width: 16px; height: 16px;
  border-radius: 50%; background: #ffffff; box-shadow: 0 1px 2px rgba(14, 27, 40, 0.25);
  transition: left 0.15s ease, right 0.15s ease;
}
.fc-ev-toggle.off { background: var(--fc-hair-strong); }
.fc-ev-toggle.off .knob { right: auto; left: 3px; }
.fc-ev-toggle:focus-visible { outline: 2px solid var(--fc-cyan); outline-offset: 2px; }

/* compact mono choices (type, repeat) */
.fc-ev-choice { display: inline-flex; gap: 4px; flex-wrap: wrap; }
.fc-ev-pick {
  font-family: var(--frost-mono); font-size: 9.5px; font-weight: 600;
  letter-spacing: 0.12em; text-transform: uppercase;
  padding: 5px 9px; border-radius: 7px; cursor: pointer;
  border: 1px solid var(--fc-hair); background: var(--fc-b); color: var(--fc-ink-2);
  transition: border-color 0.14s ease, color 0.14s ease, background 0.14s ease;
}
.fc-ev-pick:hover { border-color: var(--fc-cyan); color: var(--fc-cyan); }
.fc-ev-pick.on {
  border-color: rgba(14, 165, 233, 0.4); background: rgba(14, 165, 233, 0.1);
  color: #0b7fb5;
}
.fc-ev-pick:focus-visible { outline: 2px solid var(--fc-cyan); outline-offset: 1px; }

/* colour swatches */
.fc-ev-swatch {
  width: 26px; height: 26px; flex: none; border-radius: 8px;
  border: 1px solid var(--fc-hair-strong); cursor: pointer; padding: 0;
  transition: box-shadow 0.14s ease, transform 0.14s ease;
}
.fc-ev-swatch:hover { transform: translateY(-1px); }
.fc-ev-swatch.on { box-shadow: 0 0 0 2px #ffffff, 0 0 0 4px #0369a1; }
.fc-ev-swatch:focus-visible { outline: 2px solid var(--fc-cyan); outline-offset: 2px; }
.fc-ev-input.hex { width: 112px; flex: none; }

/* notes: plain body copy, the same treatment as the mission brief's
   description field. measureNotes() grows the field to its content and clamps
   it at 340px (240px on the phone), and the toggle underneath opens it. */
.fc-ev-notes { margin: 4px 0 6px; }
.fc-ev-notes textarea {
  width: 100%; min-height: 54px; max-height: 340px;
  padding: 2px 0 6px; border: none; border-bottom: 1px solid transparent;
  border-radius: 2px; background: transparent;
  font-family: inherit; font-size: 13.5px; line-height: 1.65;
  color: var(--fc-ink-2); resize: none; overflow-y: hidden; outline: none;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.fc-ev-notes textarea:hover { border-bottom-color: var(--fc-hair); }
.fc-ev-notes textarea:focus {
  border-bottom-color: var(--fc-cyan); background: rgba(14, 165, 233, 0.03);
}
.fc-ev-notes textarea::placeholder { color: var(--fc-ink-3); }
/* the cap mirrors the one measureNotes() reads: 340 desktop / 240 phone */
.fc-ev-notes.is-open textarea { max-height: none; }
.fc-ev-notes-more {
  appearance: none; display: inline-flex; align-items: center; gap: 5px;
  margin: 0; padding: 0 2px 0 0; border: none; border-radius: 4px;
  background: transparent; min-height: 44px;
  font-family: var(--frost-mono); font-size: 9px; font-weight: 700;
  letter-spacing: 0.16em; text-transform: uppercase;
  color: var(--fc-ink-2); cursor: pointer; transition: color 0.15s ease;
}
.fc-ev-notes-more:hover { color: var(--fc-cyan); }
.fc-ev-notes-more:focus-visible { outline: 2px solid var(--fc-cyan); outline-offset: 2px; }
.fc-ev-notes-more svg {
  width: 11px; height: 11px; flex: none; fill: none; stroke: currentColor;
  stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round;
  transition: transform 0.15s ease;
}
.fc-ev-notes-more[aria-expanded="true"] svg { transform: rotate(180deg); }
.fc-ev-error {
  margin: 0 0 10px; font-family: var(--frost-mono); font-size: 10px;
  letter-spacing: 0.08em; text-transform: uppercase; color: #b91c1c;
  border: 1px solid rgba(229, 72, 77, 0.32); background: rgba(229, 72, 77, 0.07);
  border-radius: 8px; padding: 7px 10px;
}

/* footer: red-lift delete · cyan-outlined cancel · cyan-gradient save */
.fc-ev-foot {
  display: flex; align-items: center; gap: 9px;
  padding: 13px 18px 15px; border-top: 1px solid var(--fc-hair);
  background: rgba(247, 250, 253, 0.7); position: relative; z-index: 1;
}
.fc-ev-btn {
  font-family: var(--frost-mono); font-size: 10.5px; font-weight: 600;
  letter-spacing: 0.18em; text-transform: uppercase;
  border-radius: 999px; padding: 10px 19px; cursor: pointer;
  white-space: nowrap; border: none; background: transparent;
  transition: box-shadow 0.15s ease, transform 0.15s ease, background 0.15s ease,
              border-color 0.15s ease, color 0.15s ease;
}
.fc-ev-btn:focus-visible { outline: 2px solid var(--fc-cyan); outline-offset: 2px; }
.fc-ev-btn:disabled { opacity: 0.55; cursor: default; }
.fc-ev-btn-del { border: 1px solid var(--fc-hair-strong); color: var(--fc-ink-3); }
.fc-ev-btn-del:hover {
  background: rgba(229, 72, 77, 0.07); border-color: var(--fc-red); color: var(--fc-red);
  box-shadow: 0 6px 16px -10px rgba(229, 72, 77, 0.8);
}
.fc-ev-btn-cancel { background: #ffffff; border: 1px solid var(--fc-cyan); color: var(--fc-cyan); }
.fc-ev-btn-cancel:hover { background: rgba(14, 165, 233, 0.07); box-shadow: 0 6px 16px -12px rgba(14, 165, 233, 0.9); }
.fc-ev-btn-save { background: var(--fc-cyan-grad); color: #ffffff; box-shadow: 0 8px 20px -12px rgba(14, 165, 233, 0.95); }
.fc-ev-btn-save:hover {
  box-shadow: 0 10px 26px -12px rgba(14, 165, 233, 0.95); transform: translateY(-1px);
}

/* ---------- phones ---------- */
/* crescent-ui-fix: chrono-nav-clearance — .vt-page reserves the fixed bottom nav at <=760px,
   .fc-page did not, so the day-agenda footer sat under the nav (measured 56px covered at
   390x844). Same reserve here so chronology content scrolls clear of the bar. */
@media (max-width: 760px) {
  .fc-page { padding: 16px 12px calc(74px + env(safe-area-inset-bottom)); gap: 16px; }
  .fc-head { gap: 10px; }
  .fc-head-main { width: 100%; align-items: center; gap: 10px; }
  .fc-stepper { margin-left: auto; padding-bottom: 0; gap: 8px; }
  /* prev/next month: a 44x44 pad around the same 14px chevron */
  .fc-step-btn { width: 44px; height: 44px; border-radius: 11px; }
  .fc-readout { font-size: 9.5px; padding: 5px 8px; letter-spacing: 0.12em; }
  .fc-page .fc-title { font-size: 16px; }
  .fc-panel-bd { padding: 9px; }
  .fc-dow, .fc-month-grid { gap: 4px; }
  .fc-dow span { font-size: 8px; letter-spacing: 0.12em; }
  .fc-day { min-height: 64px; padding: 5px 5px 6px; gap: 4px; border-radius: 8px; }
  .fc-week-cols .fc-day { min-height: 160px; }
  .fc-week-head, .fc-week-body { gap: 4px; grid-template-columns: 30px repeat(7, minmax(0, 1fr)); }
  .fc-week-body { grid-template-columns: 30px minmax(0, 1fr); }
  .fc-axis { font-size: 7.5px; padding: 5px 0 8px; }
  .fc-week-head .fc-gh { font-size: 7.5px; letter-spacing: 0.06em; }
  .fc-day-num { font-size: 9.5px; }
  .fc-day-chips { flex-direction: row; flex-wrap: wrap; gap: 3px; }
  /* the dot stays a 7px colour cue — a transparent 44x44 overlay carries the
     touch target, so the tap area grows and the dot never does. overflow must
     open up or the overlay would be clipped by the chip box. */
  .fc-chip {
    position: relative; overflow: visible;
    width: 7px; height: 7px; min-width: 7px; padding: 0;
    border: none; border-radius: 50%;
    background: var(--chip-rail, var(--fc-cyan));
  }
  .fc-chip::after {
    content: ""; position: absolute; left: 50%; top: 50%;
    width: 44px; height: 44px; transform: translate(-50%, -50%);
    border-radius: 10px;
  }
  /* the chip under the finger/ring wins the overlap with its neighbours */
  .fc-chip:hover::after, .fc-chip:focus-visible::after { z-index: 4; }
  .fc-chip-time, .fc-chip-title { display: none; }
  .fc-remind-chip { padding: 0; border: none; background: transparent; width: auto; }
  /* the dot is the phone's only task marker once the title is gone: it comes
     back here even though the narrow-cell container query hides it */
  .fc-remind-dot { display: block; width: 7px; height: 7px; font-size: 0; }
  .fc-remind-chip-time, .fc-remind-chip-title, .fc-remind-kind, .fc-chip-task { display: none; }
  .fc-more {
    align-self: center; font-size: 8px; font-weight: 600; padding: 0 2px;
    color: var(--fc-ink-2); letter-spacing: 0;
  }
  .fc-more-word { display: none; }
  .fc-day-count { display: none; }
  .fc-dp-num { font-size: 38px; }
  .fc-dp-dial { padding: 12px 12px 10px; }
  .fc-dp-date { font-size: 10px; }
  .fc-dp-strip { padding: 0 12px 10px; }
  .fc-ds .fc-ds-w { font-size: 6px; }
  .fc-dp-list { padding: 0 12px 4px; }
  .fc-dp-row { grid-template-columns: 44px minmax(0, 1fr); }
  .fc-dp-gutter { font-size: 9px; padding-right: 9px; }
  .fc-dp-foot { padding: 10px 12px 12px; flex-wrap: wrap; }
  .fc-dp-chip { display: none; }
  .fc-head-actions { width: 100%; }
  .fc-segmented { flex: 1 1 auto; }
  /* MONTH / WEEK / LIST — full 44px rows, still three equal segments */
  .fc-segmented button {
    flex: 1; min-height: 44px; padding: 6px 8px; font-size: 9px; letter-spacing: 0.08em;
  }
  .fc-btn-add, .fc-btn-ghost { font-size: 9.5px; padding: 8px 12px; letter-spacing: 0.1em; }
  /* NEW EVENT — 44px tall, the mobile floor */
  .fc-btn-add { min-height: 44px; }
  /* TODAY (ghost pill) — same 44px floor as the segmented control and NEW
     EVENT; padding alone left it 29px tall */
  .fc-btn-ghost { min-height: 44px; }

  /* event dial on a phone: rail hugs left, side card becomes a strip */
  .fc-ev-root { padding: 8px; align-items: flex-start; }
  .fc-ev-modal { border-radius: 14px; max-height: calc(100vh - 16px); }
  .fc-ev-head { padding: 12px 13px 10px; }
  .fc-ev-caps { font-size: 9px; letter-spacing: 0.18em; }
  .fc-ev-body { padding: 13px 13px 6px; }
  .fc-ev-title { font-size: 20px; }
  .fc-ev-coord { display: none; }
  .fc-ev-sidebar { display: flex; }
  .fc-ev-side { display: none; }
  .fc-ev-dial { --rail-x: 7px; --dial-pad: 22px; --dot-d: 11px; margin-top: 12px; }
  .fc-ev-station { padding: 9px 10px; border-radius: 11px; }
  .fc-ev-dot { top: 14px; }
  .fc-ev-input.time { width: 100px; }
  /* notes: same body-copy treatment as the brief description, phone cap 240 */
  .fc-ev-notes textarea { max-height: 240px; }
  .fc-ev-notes-more { min-height: 44px; }
  .fc-ev-foot { flex-wrap: wrap; gap: 7px; padding: 11px 13px 13px; }
  .fc-ev-btn { padding: 9px 14px; font-size: 9.5px; letter-spacing: 0.12em; }
  .fc-ev-btn-del { margin-right: auto; }
  .fc-ev-foot .fc-ev-spacer { display: none; }
  /* touch floor on a phone: every control in the dial reaches 40px. The switch
     keeps its 22px track and grows through an invisible overlay instead, so its
     knob does not have to move. */
  .fc-ev-input, .fc-ev-pick, .fc-ev-btn { min-height: 40px; }
  .fc-ev-swatch { width: 40px; height: 40px; }
  .fc-ev-toggle::after { content: ""; position: absolute; inset: -9px 0; }
}
`; // eslint-disable-line no-extra-semi

function draftFromEvent(event: CalendarEvent): EventDraft {
  /* The stored row is an instant; the dial shows the wall clock in the row's
     own zone (or the browser's when it carries none), and the zone itself is
     what the selector opens on. */
  const zone = safeZone(event.timezone);
  const day =
    (zone === BROWSER_ZONE ? isoToDateKey(event.startsAt) : dateKeyInZone(event.startsAt, zone)) ??
    dateKey(new Date());
  const parsed = parseDateKey(day);
  const clockOf = (iso: string) =>
    zone === BROWSER_ZONE ? timePart(iso) : timePartInZone(iso, zone);
  return {
    id: event.id,
    title: event.title,
    kind: event.kind ?? "event",
    date: day,
    time: event.allDay ? "" : clockOf(event.startsAt),
    endTime: event.endsAt ? clockOf(event.endsAt) : "",
    allDay: Boolean(event.allDay),
    notes: event.notes ?? "",
    repeat: event.repeat ?? "none",
    repeatWeekday: event.repeatWeekday ?? (parsed ? parsed.getDay() : 0),
    repeatOccurrence: event.repeatOccurrence ?? 1,
    repeatUntil: (event.repeatUntil ?? "").slice(0, 10),
    color: event.color ?? "",
    timezone: zone,
  };
}

function draftForDay(day: string): EventDraft {
  const parsed = parseDateKey(day);
  return {
    id: null,
    title: "",
    kind: "event",
    date: day,
    time: "",
    endTime: "",
    allDay: false,
    notes: "",
    repeat: "none",
    repeatWeekday: parsed ? parsed.getDay() : 0,
    repeatOccurrence: 1,
    repeatUntil: "",
    color: "",
    timezone: BROWSER_ZONE,
  };
}

function dayHeading(key: string): string {
  if (key === dateKey(new Date())) return "Today";
  const d = parseDateKey(key);
  return d ? d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" }) : key;
}

/* ------------------------------------------------------------------
   Task reminders (kanban cards with remind_at) merged read-only into the
   calendar: a cyan dot + mono title + a tiny TASK chip. These are NOT
   calendar events — no event rows are created or editable from here.
   ------------------------------------------------------------------ */

type TaskRemind = {
  id: string;
  boardId: string;
  title: string;
  remindAt: string;
  assignedTo?: string | null;
  /** multi-assignee list the board payload now sends */
  assignees?: string[];
  /** agent id -> display name ("user" is read as Me) */
  assigneeNames?: Record<string, string>;
  column?: string;
};

/**
 * Primary assignee of a task reminder: the multi-assignee list wins, the
 * legacy single `assignedTo` stays as the fallback.
 */
function remindAssignee(remind: TaskRemind, selfName: string): string {
  const id = remind.assignees?.find((value) => Boolean(value)) ?? remind.assignedTo ?? "";
  if (!id) return "";
  if (id === "user") return selfName;
  return remind.assigneeNames?.[id] ?? id;
}

/* ------------------------------------------------------------------ */
/* day cell — the whole cell is the select target                      */
/* ------------------------------------------------------------------ */

interface DayCellProps {
  dayKey: string;
  dayNumber: number;
  out: boolean;
  today: boolean;
  selected: boolean;
  occurrences: ExpandedOccurrence[];
  reminds: TaskRemind[];
  /** what the raw "user" assignee id reads as (display only) */
  selfName: string;
  onSelect: (key: string) => void;
  onOpenEvent: (event: CalendarEvent, key: string) => void;
}

function DayCell({
  dayKey,
  dayNumber,
  out,
  today,
  selected,
  occurrences,
  reminds,
  selfName,
  onSelect,
  onOpenEvent,
}: DayCellProps) {
  const shown = occurrences.slice(0, MAX_CHIPS);
  const more = occurrences.length - shown.length;
  const shownReminds = reminds.slice(0, MAX_CHIPS);
  const moreReminds = reminds.length - shownReminds.length;
  const label = `${dayHeading(dayKey)}, ${occurrences.length} ${occurrences.length === 1 ? "item" : "items"}${reminds.length ? `, ${reminds.length} task reminder${reminds.length === 1 ? "" : "s"}` : ""}`;

  const pick = () => onSelect(dayKey);

  return (
    <div
      className={`fc-day${today ? " is-today" : ""}${selected ? " is-selected" : ""}${out ? " is-out" : ""}`}
      role="button"
      tabIndex={0}
      aria-label={`${label} — show day agenda`}
      aria-pressed={selected}
      aria-current={today ? "date" : undefined}
      onClick={pick}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
          e.preventDefault();
          pick();
        }
      }}
    >
      <div className="fc-day-head">
        <span className="fc-day-num">{String(dayNumber).padStart(2, "0")}</span>
        {occurrences.length > 0 && (
          <span className="fc-day-count">{occurrences.length}</span>
        )}
      </div>

      <div className="fc-day-chips">
        {shown.map((occ, idx) => {
          const ev = occ.event as CalendarEvent;
          return (
            <button
              key={`${ev.id}-${occ.dateKey}-${idx}`}
              type="button"
              className="fc-chip"
              style={chipStyle(ev)}
              title={ev.allDay ? `${ev.title} — all day` : `${ev.title} — ${timeLabel(ev.startsAt)}`}
              onClick={(e) => {
                e.stopPropagation();
                onOpenEvent(ev, dayKey);
              }}
              onKeyDown={(e) => e.stopPropagation()}
            >
              <span className="fc-chip-time">
                {ev.allDay ? "ALL DAY" : timeLabel(ev.startsAt)}
              </span>
              <span className="fc-chip-title">{ev.title}</span>
            </button>
          );
        })}
        {more > 0 && (
          <button
            type="button"
            className="fc-more"
            onClick={(e) => {
              e.stopPropagation();
              pick();
            }}
            onKeyDown={(e) => e.stopPropagation()}
            aria-label={`${more} more items on ${dayKey}`}
          >
            +{more}
            <span className="fc-more-word"> more</span>
          </button>
        )}
        {shownReminds.map((remind) => (
          <div
            key={`remind-${remind.id}`}
            className="fc-remind-chip"
            title={`Task reminder · ${remind.title}${
              remindAssignee(remind, selfName) ? ` · ${remindAssignee(remind, selfName)}` : ""
            } — ${timeLabel(remind.remindAt)}`}
          >
            <span className="fc-remind-dot" aria-hidden="true">&#967;</span>
            <span className="fc-remind-chip-time">{timeLabel(remind.remindAt)}</span>
            <svg className="fc-chip-task" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
              <rect x="1.1" y="1.1" width="9.8" height="9.8" rx="2.4" fill="none" stroke="currentColor" strokeWidth="1.3" />
              <path
                d="M3.5 6.2l1.7 1.7 3.3-3.6"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.3"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span className="fc-remind-chip-title">{remind.title}</span>
            <span className="fc-remind-kind">TASK</span>
          </div>
        ))}
        {moreReminds > 0 && (
          <button
            type="button"
            className="fc-more"
            onClick={(e) => {
              e.stopPropagation();
              pick();
            }}
            onKeyDown={(e) => e.stopPropagation()}
            aria-label={`${moreReminds} more task reminders on ${dayKey}`}
          >
            +{moreReminds}
            <span className="fc-more-word"> more tasks</span>
          </button>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* event dial — centre pop-up                                          */
/* ------------------------------------------------------------------ */

/** Which dropdown chip is open under the title row. */
type DialChip = "kind" | "repeat" | "color";

/**
 * The palette arrives from two doors: GET /api/user/event-colors answers
 * `{ colors: [...] }` and GET/PATCH /api/user/prefs answers
 * `{ prefs: { eventColors: [...] } }`. Both are read defensively, mirroring the
 * server's own parsePalette: a shape neither door recognises yields no labels
 * and the colour chip falls back to the raw hex instead of guessing. Every
 * list leaves here sorted by label, the order the agent-facing route uses.
 */
function parsePalette(res: unknown): PaletteEntry[] {
  let raw: unknown = res;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const root = raw as Record<string, unknown>;
    if (root.colors !== undefined) {
      raw = root.colors;
    } else if (root.prefs && typeof root.prefs === "object" && !Array.isArray(root.prefs)) {
      raw = (root.prefs as Record<string, unknown>).eventColors;
    }
  }
  if (!Array.isArray(raw)) return [];
  const out: PaletteEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    if (
      typeof entry.id !== "string" ||
      !entry.id ||
      typeof entry.color !== "string" ||
      typeof entry.label !== "string"
    ) {
      continue;
    }
    const label = entry.label.trim();
    if (label) out.push({ id: entry.id, label, color: entry.color });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}

/** Ids are client-made; the server only demands 1..64 characters. */
function newPaletteId(): string {
  return `c-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

interface EventDialogProps {
  draft: EventDraft;
  onDraft: (d: EventDraft) => void;
  onSave: () => void;
  onCancel: () => void;
  onDelete: (() => void) | null;
  saving: boolean;
  formError: string | null;
  firstFieldRef: RefObject<HTMLInputElement>;
  /** The owner's labelled colour palette, owned and persisted by the page. */
  palette: PaletteEntry[];
  /** Palette writes: each one persists and rejects on failure. */
  onAddColor: (label: string, color: string) => Promise<void>;
  onRenameColor: (id: string, label: string) => Promise<void>;
  onRecolorColor: (id: string, color: string) => Promise<void>;
  onDeleteColor: (id: string) => Promise<void>;
}

function EventDialog({
  draft,
  onDraft,
  onSave,
  onCancel,
  onDelete,
  saving,
  formError,
  firstFieldRef,
  palette,
  onAddColor,
  onRenameColor,
  onRecolorColor,
  onDeleteColor,
}: EventDialogProps) {
  const modalRef = useRef<HTMLDivElement | null>(null);
  /* the mount effect must never re-run on a keystroke, or focus jumps back to
     the title. Keep the latest cancel handler behind a ref instead. */
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  const set = <K extends keyof EventDraft>(key: K, value: EventDraft[K]) =>
    onDraft({ ...draft, [key]: value });

  const isEdit = draft.id !== null;
  const colorHex = normalizeHex(draft.color);
  const hasColor = Boolean(colorHex);

  /* ---------- chips: entry type / repeat / colour as dropdowns ---------- */
  const [openChip, setOpenChip] = useState<DialChip | null>(null);
  const openChipRef = useRef<DialChip | null>(null);
  openChipRef.current = openChip;
  const chipsRef = useRef<HTMLDivElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const chipRefs = useRef<Record<DialChip, HTMLButtonElement | null>>({
    kind: null,
    repeat: null,
    color: null,
  });

  /* ---------- notes: body copy that grows to fit, clamps, then toggles ---------- */
  const notesRef = useRef<HTMLTextAreaElement | null>(null);
  const [notesExpanded, setNotesExpanded] = useState(false);
  const [notesOverflow, setNotesOverflow] = useState(false);

  /* ---------- the owner's labelled colour palette (owned by the page) ----------
     The list arrives as a prop, so a label added here is on screen in the rail,
     in the chip and in the next save without a reload. The one thing this dial
     owes the open event is honesty about a label that has just gone: the chip
     label is derived from the palette on every render, so it can never hold a
     dead reference, and the note below says out loud what changed. */
  const [colorNote, setColorNote] = useState<string | null>(null);

  /* the palette entry this draft's colour currently points at, if any */
  const matchedEntry = (color: string): PaletteEntry | null => {
    const hex = normalizeHex(color);
    return hex ? palette.find((entry) => normalizeHex(entry.color) === hex) ?? null : null;
  };

  /* Renaming a label the open event carries is not a break: the chip re-reads
     the label on every render, so the event simply starts carrying the new
     name. Say so rather than leaving the user to notice it themselves. */
  const renameColor = async (id: string, label: string) => {
    const before = palette.find((entry) => entry.id === id) ?? null;
    await onRenameColor(id, label);
    if (!before || before.label === label) return;
    if (matchedEntry(draft.color)?.id === id) {
      setColorNote(`"${before.label}" is now "${label}". This event carries the new label.`);
    }
  };

  /* Removing a label the open event carries leaves the colour in place (the
     stored hex is the event's, not the label's) but drops the label contract.
     The chip falls back to the raw hex; this note says why. */
  const dropColor = async (id: string) => {
    const gone = palette.find((entry) => entry.id === id) ?? null;
    await onDeleteColor(id);
    if (gone && matchedEntry(draft.color)?.id === id) {
      setColorNote(
        `"${gone.label}" was removed. This event keeps its colour but no longer carries a label.`
      );
    }
  };

  /* a fresh record starts on a clean slate */
  useEffect(() => {
    setColorNote(null);
  }, [draft.id]);

  const zoneOptions = useMemo(() => {
    const list = supportedZones();
    return list.includes(draft.timezone) ? list : [draft.timezone, ...list];
  }, [draft.timezone]);

  const colorLabel = colorHex
    ? palette.find((entry) => normalizeHex(entry.color) === colorHex)?.label ??
      draft.color.trim().toLowerCase()
    : null;

  /* Esc closes, Tab cycles inside the dialog, focus returns on close. */
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    firstFieldRef.current?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        /* Escape peels one layer at a time: an open chip drops first and keeps
           focus on its trigger, and only a bare dial closes the dialog. */
        const open = openChipRef.current;
        if (open) {
          openChipRef.current = null;
          setOpenChip(null);
          chipRefs.current[open]?.focus();
          return;
        }
        cancelRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const node = modalRef.current;
      if (!node) return;
      const focusable = Array.from(
        node.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = prevOverflow;
      opener?.focus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* An open chip dismisses on a click anywhere outside the chip row. A click
     on ANOTHER chip is left to that chip's own onClick, which swaps over. */
  useEffect(() => {
    if (!openChip) return;
    const onDown = (e: MouseEvent) => {
      const host = chipsRef.current;
      if (host && e.target instanceof Node && host.contains(e.target)) return;
      setOpenChip(null);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [openChip]);

  /* Focus follows the popup that just opened, so Tab lands on its controls and
     the Escape layer above knows which layer to peel. */
  useEffect(() => {
    if (!openChip) return;
    popRef.current?.focus();
  }, [openChip]);

  /* A fresh record starts collapsed. Declared BEFORE the measure effect so the
     first measurement of a new id always sees the closed state. */
  useEffect(() => {
    setNotesExpanded(false);
  }, [draft.id]);

  /* Notes read as body copy: the field grows to fit and never scrolls. Short
     text is untouched; past the collapsed cap (340px desktop, 240px on a
     phone) the field clamps and the View more toggle appears, and "open" drops
     the cap so the dialog does the scrolling. */
  const measureNotes = useCallback(() => {
    const el = notesRef.current;
    if (!el) return;
    const cap = window.matchMedia("(max-width: 760px)").matches ? 240 : 340;
    el.style.height = "auto"; // collapse to content so scrollHeight is truthful
    const content = el.scrollHeight;
    const clamped = Math.min(content + 1, cap);
    const over = content > cap + 1;
    el.style.height = `${notesExpanded ? content + 1 : clamped}px`;
    setNotesOverflow(over);
    /* A clamped field must never trap the caret: focusing an overflowing field
       opens it instead of leaving the tail hidden below the cap. */
    if (over && !notesExpanded && document.activeElement === el) setNotesExpanded(true);
  }, [notesExpanded]);

  useEffect(() => {
    measureNotes();
  }, [measureNotes, draft.notes, draft.id]);

  /* Re-measure when the dialog changes width (resize, phone rotation). */
  useEffect(() => {
    const node = modalRef.current;
    let raf = 0;
    const schedule = () => {
      window.cancelAnimationFrame(raf);
      raf = window.requestAnimationFrame(() => measureNotes());
    };
    window.addEventListener("resize", schedule);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    if (ro && node) ro.observe(node);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", schedule);
      ro?.disconnect();
    };
  }, [measureNotes]);

  return (
    <div className="fc-ev-root">
      <div className="fc-ev-dim" aria-hidden="true" onClick={onCancel} />
      <div
        className="fc-ev-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="fc-ev-dialog-title"
        ref={modalRef}
      >
        <div className="fc-ev-head">
          <span className="fc-ev-caps" id="fc-ev-dialog-title">
            <b>{isEdit ? "Edit event" : "New event"}</b> · Event dial
          </span>
          <button
            type="button"
            className="fc-ev-close"
            onClick={onCancel}
            aria-label="Close event dialog"
          >
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
              <path d="M1 1l10 10M11 1L1 11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" />
            </svg>
          </button>
        </div>

        <form
          className="fc-ev-form"
          onSubmit={(e) => {
            e.preventDefault();
            onSave();
          }}
        >
          <div className="fc-ev-body">
            <div className="fc-ev-title-row">
              <div className="fc-ev-title-wrap">
                <label className="fc-ev-label" htmlFor="fc-ev-title-input">
                  Event designation
                </label>
                <input
                  id="fc-ev-title-input"
                  ref={firstFieldRef}
                  className="fc-ev-title"
                  value={draft.title}
                  onChange={(e) => set("title", e.target.value)}
                  placeholder="Untitled block"
                  aria-label="Event title"
                  autoComplete="off"
                />
              </div>
              <span className="fc-ev-coord">
                {draft.date.slice(5).replace("-", "·")} / {draft.allDay ? "ALLDAY" : draft.time || "TBD"}
              </span>
            </div>

            {/* ALERT / CYCLE / COLOUR live here as dropdown chips, directly
                under the title row: same state, same controls, relocated. */}
            <div className="fc-ev-chips" ref={chipsRef}>
              <button
                type="button"
                ref={(node) => {
                  chipRefs.current.kind = node;
                }}
                className={`fc-ev-chip${openChip === "kind" ? " on" : ""}`}
                aria-haspopup="dialog"
                aria-expanded={openChip === "kind"}
                onClick={() => setOpenChip((open) => (open === "kind" ? null : "kind"))}
              >
                <span className="fc-ev-chip-lab">Type</span>
                <span className="fc-ev-chip-val">
                  {draft.kind === "reminder" ? "Reminder" : "Event"}
                </span>
                <svg className="fc-ev-chip-chev" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </button>

              <button
                type="button"
                ref={(node) => {
                  chipRefs.current.repeat = node;
                }}
                className={`fc-ev-chip${openChip === "repeat" ? " on" : ""}`}
                aria-haspopup="dialog"
                aria-expanded={openChip === "repeat"}
                onClick={() => setOpenChip((open) => (open === "repeat" ? null : "repeat"))}
              >
                <span className="fc-ev-chip-lab">Repeat</span>
                <span className="fc-ev-chip-val">
                  {draft.repeat === "none" ? "Off" : REPEAT_SHORT[draft.repeat]}
                </span>
                <svg className="fc-ev-chip-chev" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </button>

              <button
                type="button"
                ref={(node) => {
                  chipRefs.current.color = node;
                }}
                className={`fc-ev-chip${openChip === "color" ? " on" : ""}`}
                aria-haspopup="dialog"
                aria-expanded={openChip === "color"}
                onClick={() => setOpenChip((open) => (open === "color" ? null : "color"))}
              >
                <span className="fc-ev-chip-lab">Colour</span>
                {colorLabel ? (
                  <>
                    <span
                      className="fc-ev-chip-dot"
                      style={{ background: colorHex ?? "transparent" }}
                      aria-hidden="true"
                    />
                    <span className="fc-ev-chip-val">{colorLabel}</span>
                  </>
                ) : (
                  <span className="fc-ev-chip-val">AUTO</span>
                )}
                <svg className="fc-ev-chip-chev" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </button>

              {openChip === "kind" && (
                <div className="fc-ev-pop" role="dialog" aria-label="Entry type" tabIndex={-1} ref={popRef}>
                  <div className="fc-ev-row">
                    <span className="fc-ev-tag">ALERT</span>
                    <span className="fc-ev-label">Type</span>
                    <span className="fc-ev-spacer" />
                    <div className="fc-ev-choice" role="radiogroup" aria-label="Entry type">
                      <button
                        type="button"
                        role="radio"
                        aria-checked={draft.kind === "event"}
                        className={`fc-ev-pick${draft.kind === "event" ? " on" : ""}`}
                        onClick={() => {
                          set("kind", "event");
                          setOpenChip(null);
                          chipRefs.current.kind?.focus();
                        }}
                      >
                        Event
                      </button>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={draft.kind === "reminder"}
                        className={`fc-ev-pick${draft.kind === "reminder" ? " on" : ""}`}
                        onClick={() => {
                          set("kind", "reminder");
                          setOpenChip(null);
                          chipRefs.current.kind?.focus();
                        }}
                      >
                        Reminder
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {openChip === "repeat" && (
                <div
                  className="fc-ev-pop"
                  role="dialog"
                  aria-label="Repeat rule"
                  tabIndex={-1}
                  ref={popRef}
                >
                  <div className="fc-ev-row">
                    <span className={`fc-ev-tag${draft.repeat === "none" ? " off" : ""}`}>CYC</span>
                    <span className="fc-ev-label">Repeat</span>
                    <span className="fc-ev-spacer" />
                    <span className={`fc-ev-val mono${draft.repeat === "none" ? " dim" : ""}`}>
                      {draft.repeat === "none" ? "OFF" : REPEAT_SHORT[draft.repeat].toUpperCase()}
                    </span>
                  </div>
                  <div className="fc-ev-row">
                    {REPEAT_RULES.map((r) => (
                      <button
                        key={r.value}
                        type="button"
                        className={`fc-ev-pick${draft.repeat === r.value ? " on" : ""}`}
                        aria-pressed={draft.repeat === r.value}
                        title={r.label}
                        onClick={() => set("repeat", r.value)}
                      >
                        {REPEAT_SHORT[r.value]}
                      </button>
                    ))}
                  </div>
                  {draft.repeat === "monthly-weekday" && (
                    <div className="fc-ev-row">
                      <span className="fc-ev-label">Weekday</span>
                      <select
                        className="fc-ev-input"
                        value={draft.repeatWeekday}
                        aria-label="Repeat weekday"
                        onChange={(e) => set("repeatWeekday", Number(e.target.value))}
                      >
                        {WEEKDAY_NAMES.map((name, i) => (
                          <option key={name} value={i}>
                            {name}
                          </option>
                        ))}
                      </select>
                      <span className="fc-ev-label">Occurrence</span>
                      <select
                        className="fc-ev-input"
                        value={draft.repeatOccurrence}
                        aria-label="Repeat occurrence"
                        onChange={(e) => set("repeatOccurrence", Number(e.target.value))}
                      >
                        <option value="1">1st</option>
                        <option value="2">2nd</option>
                        <option value="3">3rd</option>
                        <option value="4">4th</option>
                        <option value="5">5th</option>
                        <option value="-1">Last</option>
                      </select>
                    </div>
                  )}
                  {draft.repeat !== "none" && (
                    <div className="fc-ev-row">
                      <span className="fc-ev-label">Until</span>
                      <input
                        type="date"
                        className="fc-ev-input grow"
                        value={draft.repeatUntil}
                        aria-label="Repeat until"
                        onChange={(e) => set("repeatUntil", e.target.value)}
                      />
                    </div>
                  )}
                </div>
              )}

              {openChip === "color" && (
                <div className="fc-ev-pop" role="dialog" aria-label="Colour" tabIndex={-1} ref={popRef}>
                  <div className="fc-ev-row">
                    <span className={`fc-ev-tag${hasColor ? "" : " off"}`}>COL</span>
                    <span className="fc-ev-label">Colour</span>
                    <span className="fc-ev-spacer" />
                    <span className={`fc-ev-val mono${hasColor ? "" : " dim"}`}>
                      {colorLabel ?? "AUTO"}
                    </span>
                  </div>
                  {/* the rail leads with the owner's labelled colours, so a
                      label picked here is the one the save sends as
                      colorLabel and the one the chip shows above */}
                  <EventColorPalette
                    value={draft.color}
                    entries={palette}
                    onChange={(c) => {
                      setColorNote(null);
                      set("color", c);
                    }}
                  />
                  {/* the labelled vocabulary itself: add, rename, re-colour,
                      remove. Every write goes through the page's prefs
                      read-modify-write, and the list is the same state the
                      rail and the chip read, so nothing here waits on a
                      reload to be true. */}
                  <EventColorLabels
                    entries={palette}
                    initialColor={colorHex ?? undefined}
                    onAdd={(label, color) => {
                      setColorNote(null);
                      return onAddColor(label, color);
                    }}
                    onRename={renameColor}
                    onRecolor={onRecolorColor}
                    onDelete={dropColor}
                  />
                  {colorNote && (
                    <div className="fc-ev-row">
                      <p className="fc-ec-flag" role="status">
                        {colorNote}
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="fc-ev-sidebar">
              <span className="fc-ev-side-big">{countdownLabel(draft.date)}</span>
              <span className="fc-ev-side-sub">{windowLabel(draft)}</span>
            </div>

            <div className="fc-ev-dial">
              <span className="fc-ev-rail" aria-hidden="true" />

              {/* DAT — date + time range + all-day */}
              <div className="fc-ev-station">
                <span className="fc-ev-dot" aria-hidden="true" />
                <div className="fc-ev-row">
                  <span className="fc-ev-tag">DAT</span>
                  <span className="fc-ev-label">Date</span>
                  <span className="fc-ev-spacer" />
                  <span className="fc-ev-val mono">{longDateLabel(draft.date)}</span>
                </div>
                <div className="fc-ev-row">
                  <input
                    type="date"
                    className="fc-ev-input grow"
                    value={draft.date}
                    aria-label="Event date"
                    onChange={(e) => set("date", e.target.value)}
                  />
                </div>
                <div className="fc-ev-row">
                  <span className="fc-ev-label">Time</span>
                  <input
                    type="time"
                    className="fc-ev-input time"
                    value={draft.time}
                    disabled={draft.allDay}
                    aria-label="Start time"
                    onChange={(e) => set("time", e.target.value)}
                  />
                  <span className="fc-ev-dash" aria-hidden="true">–</span>
                  <input
                    type="time"
                    className="fc-ev-input time"
                    value={draft.endTime}
                    disabled={draft.allDay}
                    aria-label="End time"
                    onChange={(e) => set("endTime", e.target.value)}
                  />
                  <span className="fc-ev-spacer" />
                  <span className="fc-ev-val mono dim">
                    {draft.allDay ? "timed off" : windowLabel(draft)}
                  </span>
                </div>
                <div className="fc-ev-row">
                  <span className="fc-ev-label" aria-hidden="true">All-day block</span>
                  <span className="fc-ev-spacer" />
                  <button
                    type="button"
                    role="switch"
                    aria-checked={draft.allDay}
                    aria-label="All day"
                    className={`fc-ev-toggle${draft.allDay ? "" : " off"}`}
                    onClick={() => set("allDay", !draft.allDay)}
                  >
                    <span className="knob" aria-hidden="true" />
                  </button>
                </div>
                <div className="fc-ev-row">
                  <label className="fc-ev-label" htmlFor="fc-ev-zone">
                    Zone
                  </label>
                  <select
                    id="fc-ev-zone"
                    className="fc-ev-input grow"
                    value={draft.timezone}
                    disabled={draft.allDay}
                    onChange={(e) => set("timezone", safeZone(e.target.value))}
                  >
                    {zoneOptions.map((zone) => (
                      <option key={zone} value={zone}>
                        {zone} · {zoneOffsetLabel(zone)}
                      </option>
                    ))}
                  </select>
                  <span className="fc-ev-val mono dim">
                    {draft.allDay ? "not needed" : zoneOffsetLabel(draft.timezone)}
                  </span>
                </div>
              </div>

            </div>

            <div className={`fc-ev-notes${notesExpanded ? " is-open" : ""}`}>
              <label className="fc-ev-label" htmlFor="fc-ev-notes">
                Notes
              </label>
              <textarea
                id="fc-ev-notes"
                ref={notesRef}
                value={draft.notes}
                onChange={(e) => set("notes", e.target.value)}
                onFocus={() => measureNotes()}
                rows={3}
                placeholder="Walk-down notes, context, links…"
              />
              {notesOverflow && (
                <button
                  type="button"
                  className="fc-ev-notes-more"
                  aria-expanded={notesExpanded}
                  aria-controls="fc-ev-notes"
                  onClick={() => setNotesExpanded((open) => !open)}
                >
                  {notesExpanded ? "View less" : "View more"}
                  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                    <path d="M6 9l6 6 6-6" />
                  </svg>
                </button>
              )}
            </div>

            {formError && (
              <p className="fc-ev-error" role="alert">
                {formError}
              </p>
            )}
          </div>

          <div className="fc-ev-foot">
            {onDelete && (
              <button
                type="button"
                className="fc-ev-btn fc-ev-btn-del"
                onClick={onDelete}
                disabled={saving}
              >
                Delete
              </button>
            )}
            <span className="fc-ev-spacer" />
            <button
              type="button"
              className="fc-ev-btn fc-ev-btn-cancel"
              onClick={onCancel}
            >
              Cancel
            </button>
            <button type="submit" className="fc-ev-btn fc-ev-btn-save" disabled={saving}>
              {saving ? "Saving…" : "Save"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* page                                                                */
/* ------------------------------------------------------------------ */

export function CalendarPage() {
  const { user } = useAuth();
  /* What the "user" assignee id reads as: the signed-in person's own name, or
     "Me" while the profile has no name yet. Display only — every comparison
     keeps comparing the raw id "user". */
  const selfName = user?.displayName?.trim() || "Me";
  /* ---------- deep links: /calendar?date=YYYY-MM-DD&event=<uuid> ---------- */
  const [searchParams, setSearchParams] = useSearchParams();
  /* Read once, for the very first render: the events fetch is keyed on the
     viewed month, so a link to another month must be known BEFORE the first
     request or the page fetches the current month, paints it, and throws it
     away. */
  const [bootLink] = useState(() => readCalendarLink(searchParams));
  const [linkNotice, setLinkNotice] = useState<string | null>(null);
  /* The last ?event= id this page opened, so a param already honoured is
     never re-applied over whatever the user has done since. */
  const appliedEventRef = useRef<string | null>(null);
  /* Month the `events` array was actually fetched for. A link is never
     judged against a window that has not arrived yet: after a month move the
     previous month's rows are still in state while the new ones load. */
  const loadedMonthRef = useRef<number | null>(null);

  /* The last ?date= this page applied or wrote. A day the user picked (or a
     month step) must not be re-framed as if it were a fresh link. */
  const appliedDayRef = useRef<string | null>(bootLink.day);

  const [viewDate, setViewDate] = useState(() => {
    const linked = bootLink.day ? parseDateKey(bootLink.day) : null;
    return firstOfMonth(linked ?? new Date());
  });
  const [view, setView] = useState<CalView>("month");
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [reminds, setReminds] = useState<TaskRemind[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedDay, setSelectedDay] = useState<string>(
    () => bootLink.day ?? dateKey(new Date()),
  );
  const [draft, setDraft] = useState<EventDraft | null>(null);
  const [draftCtx, setDraftCtx] = useState<DraftContext | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  /* Every fetch takes a ticket; only the newest ticket may write state. That
     is what keeps a month change from being answered with the previous
     month's rows — the old guard simply dropped the second request. */
  const loadSeq = useRef(0);
  const firstFieldRef = useRef<HTMLInputElement>(null);

  /* ---------- the owner's labelled colour palette (prefs.eventColors) ----------
     One list, owned here, read once from the agent-facing route and shared by
     the colour chip and the labels editor, so a label added in the dial is on
     screen at once. Writes are read-modify-write through GET/PATCH
     /api/user/prefs: re-read the array, change the one entry, write the whole
     array back under its own key, the way every other prefs bag in the app is
     persisted. PATCH is a shallow merge, so the other keys survive. */
  const [palette, setPalette] = useState<PaletteEntry[]>([]);
  /* one write at a time: two quick edits must never interleave a read and
     clobber each other's entry */
  const paletteWrite = useRef<Promise<unknown>>(Promise.resolve());

  useEffect(() => {
    let alive = true;
    api<unknown>("/api/user/event-colors")
      .then((res) => {
        if (alive) setPalette(parsePalette(res));
      })
      .catch(() => {
        /* no palette is not an error: the dial simply has no labels to offer */
      });
    return () => {
      alive = false;
    };
  }, []);

  const writePalette = useCallback((mutate: (list: PaletteEntry[]) => PaletteEntry[]) => {
    const run = async () => {
      const before = await api<{ prefs?: Record<string, unknown> }>("/api/user/prefs");
      const next = mutate(parsePalette(before)).sort(
        (a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id)
      );
      const saved = await api<{ prefs?: Record<string, unknown> }>("/api/user/prefs", {
        method: "PATCH",
        body: JSON.stringify({ eventColors: next }),
      });
      /* the answer carries the stored bag, so the list on screen is the
         persisted one rather than the one we hoped for */
      setPalette(parsePalette(saved));
    };
    const chained = paletteWrite.current.then(run, run);
    paletteWrite.current = chained.catch(() => undefined);
    return chained;
  }, []);

  const addColorEntry = useCallback(
    (label: string, color: string) =>
      writePalette((list) => [...list, { id: newPaletteId(), label, color }]),
    [writePalette]
  );
  const renameColorEntry = useCallback(
    (id: string, label: string) =>
      writePalette((list) => list.map((entry) => (entry.id === id ? { ...entry, label } : entry))),
    [writePalette]
  );
  const recolorColorEntry = useCallback(
    (id: string, color: string) =>
      writePalette((list) => list.map((entry) => (entry.id === id ? { ...entry, color } : entry))),
    [writePalette]
  );
  const deleteColorEntry = useCallback(
    (id: string) => writePalette((list) => list.filter((entry) => entry.id !== id)),
    [writePalette]
  );

  const { year, month } = useMemo(
    () => ({ year: viewDate.getFullYear(), month: viewDate.getMonth() }),
    [viewDate],
  );
  const { days, lead } = useMemo(() => monthBounds(viewDate), [viewDate]);

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    setLoading(true);
    try {
      const { from, to } = monthApiRange(viewDate);
      const range = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
      const res = await api<unknown>(`/api/user/events?${range}`);
      // A newer load (another month) started while this one was open: its
      // window is the one on screen, so this answer is stale.
      if (seq !== loadSeq.current) return;
      setEvents(extractEvents(res));
      try {
        const remindRes = await api<unknown>(`/api/user/kanban-reminds?${range}`);
        if (seq !== loadSeq.current) return;
        const bag = remindRes as { reminds?: TaskRemind[] };
        setReminds(Array.isArray(bag?.reminds) ? bag.reminds : []);
      } catch {
        if (seq !== loadSeq.current) return;
        setReminds([]);
      }
      setError(null);
      // Records which window the rows in state belong to; the ?event= link
      // waits for this to match the month on screen.
      loadedMonthRef.current = monthStamp(viewDate);
    } catch (err) {
      if (seq !== loadSeq.current) return;
      setError(err instanceof Error ? err.message : "Failed to load events.");
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [viewDate]);

  useEffect(() => {
    void load();
  }, [load]);

  /* ---------- ?date= / ?event=: first load, later changes, back/forward --- */

  const viewedMonth = monthStamp(viewDate);

  /** Write a day into the URL without adding a history entry. */
  const setDayParam = (key: string) => {
    // Marked applied first: the param is ours, so the link effect must not
    // re-frame the month around it (a trailing cell can pick a day outside
    // the grid, which must not drag the grid along).
    appliedDayRef.current = key;
    setSearchParams(
      (prev) => {
        if (prev.get("date") === key) return prev;
        const next = new URLSearchParams(prev);
        next.set("date", key);
        return next;
      },
      { replace: true },
    );
  };

  /** Drop ?event= — the dialog closed, or the id did not resolve. */
  const clearEventParam = () => {
    appliedEventRef.current = null;
    setSearchParams(
      (prev) => {
        if (!prev.has("event")) return prev;
        const next = new URLSearchParams(prev);
        next.delete("event");
        return next;
      },
      { replace: true },
    );
  };

  /** A day pick from the grid / strip / agenda: state first, URL after. */
  const selectDay = (key: string) => {
    setSelectedDay(key);
    // Any deliberate move dismisses a "link could not be found" notice.
    setLinkNotice(null);
    setDayParam(key);
  };

  useEffect(() => {
    const { day, eventId } = readCalendarLink(searchParams);

    // 1. ?date= selects the day AND frames its month: the grid must never sit
    //    on the current month while the selected day lives in another one.
    //    Only for a param we have not already honoured — the day this page
    //    wrote itself is marked in appliedDayRef and is left alone.
    if (!day) {
      appliedDayRef.current = null;
    } else if (appliedDayRef.current !== day) {
      appliedDayRef.current = day;
      setSelectedDay(day);
      const d = parseDateKey(day);
      if (d) {
        const first = firstOfMonth(d);
        setViewDate((prev) =>
          prev.getFullYear() === first.getFullYear() && prev.getMonth() === first.getMonth()
            ? prev
            : first,
        );
      }
    }

    if (!eventId) {
      appliedEventRef.current = null;
      return;
    }
    // Already honoured: never re-open over whatever the user has done since.
    if (appliedEventRef.current === eventId) return;
    // The id can only be judged against its own window: `loading` covers the
    // first fetch, `error` an outright failure, and loadedMonthRef the window
    // after a month move (the previous month's rows are still in state then).
    if (loading || error) return;
    if (loadedMonthRef.current !== viewedMonth) return;

    const ev = events.find((e) => String(e.id).toLowerCase() === eventId);
    if (!ev) {
      // Unknown / deleted: leave the calendar exactly as it was, drop the bad
      // param and say so once.
      clearEventParam();
      appliedEventRef.current = eventId;
      setLinkNotice(LINK_EVENT_NOTICE);
      return;
    }
    // Exactly what a chip click does (openEventFromCell -> openDraftForEvent):
    // pick the occurrence day, then open the dial on the row itself. A
    // recurring series is one row, so `day` decides which occurrence context
    // the dial shows.
    const dayContext = day ?? isoToDateKey(ev.startsAt) ?? dateKey(new Date());
    setSelectedDay((prev) => (prev === dayContext ? prev : dayContext));
    setFormError(null);
    setDraftCtx({ event: ev, day: dayContext });
    setDraft(draftFromEvent(ev));
    setLinkNotice(null);
    appliedEventRef.current = eventId;
    // setDayParam/clearEventParam only call setSearchParams, which is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, loading, error, events, viewedMonth, setSearchParams]);

  const byDay = useMemo(
    () => expandEventsByDay(events, year, month),
    [events, year, month],
  );

  /* Task reminders by day — rows of GET /api/user/kanban-reminds, keyed UTC-day. */
  const remindsByDay = useMemo(() => {
    const map = new Map<string, TaskRemind[]>();
    for (const remind of reminds) {
      const key = isoToDateKey(remind.remindAt);
      if (!key) continue;
      map.set(key, [...(map.get(key) ?? []), remind]);
    }
    return map;
  }, [reminds]);

  const todayKey = dateKey(new Date());

  /** Whole visible grid: always full weeks, out-of-month days kept quiet. */
  const cells = useMemo<{ key: string; day: number; out: boolean }[]>(() => {
    const total = Math.ceil((lead + days) / 7) * 7;
    const start = new Date(year, month, 1 - lead);
    return Array.from({ length: total }, (_, i) => {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      return { key: dateKey(d), day: d.getDate(), out: d.getMonth() !== month };
    });
  }, [year, month, lead, days]);

  /** The seven days of the week that holds the selected day. */
  const weekDays = useMemo(() => {
    const base = parseDateKey(selectedDay) ?? new Date();
    const start = new Date(
      base.getFullYear(),
      base.getMonth(),
      base.getDate() - base.getDay(),
    );
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      return { date: d, key: dateKey(d) };
    });
  }, [selectedDay]);

  /** Occurrences for the week — a week may reach into the neighbouring month. */
  const weekOccurrences = useMemo(() => {
    const map = new Map<string, ExpandedOccurrence[]>();
    const wanted = new Set(weekDays.map((d) => d.key));
    const months = new Set(
      weekDays.map((d) => `${d.date.getFullYear()}-${d.date.getMonth()}`),
    );
    for (const tag of months) {
      const [y, m] = tag.split("-").map(Number);
      const expanded = expandEventsByDay(events, y, m);
      expanded.forEach((list, key) => {
        if (!wanted.has(key)) return;
        map.set(key, [...(map.get(key) ?? []), ...list]);
      });
    }
    return map;
  }, [events, weekDays]);

  const agendaGroups = useMemo(
    () =>
      [...byDay.entries()]
        .filter(([, list]) => list.length > 0)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    [byDay],
  );

  const monthEventCount = useMemo(() => {
    let n = 0;
    byDay.forEach((list) => {
      n += list.length;
    });
    return n;
  }, [byDay]);

  const weekEventCount = useMemo(() => {
    let n = 0;
    weekOccurrences.forEach((list) => {
      n += list.length;
    });
    return n;
  }, [weekOccurrences]);

  /**
   * The day panel follows the selected day even when that day sits in the
   * neighbouring month (a quiet cell in the month grid / week strip).
   */
  const selectedOccurrences = useMemo(() => {
    if (!selectedDay) return [];
    const d = parseDateKey(selectedDay);
    if (!d) return [];
    if (d.getFullYear() === year && d.getMonth() === month) {
      return byDay.get(selectedDay) ?? [];
    }
    if (view === "week") return weekOccurrences.get(selectedDay) ?? [];
    return expandEventsByDay(events, d.getFullYear(), d.getMonth()).get(selectedDay) ?? [];
  }, [selectedDay, view, byDay, weekOccurrences, events, year, month]);

  /** Task reminders of the selected day — kanban cards, not calendar events. */
  const selectedReminds = useMemo(
    () => remindsByDay.get(selectedDay) ?? [],
    [remindsByDay, selectedDay],
  );

  const selectedDate = useMemo(() => parseDateKey(selectedDay), [selectedDay]);

  const allDayOccurrences = useMemo(
    () =>
      selectedOccurrences
        .filter((occ) => Boolean((occ.event as CalendarEvent).allDay))
        .sort((a, b) => String(a.event.title).localeCompare(String(b.event.title))),
    [selectedOccurrences],
  );

  const timedOccurrences = useMemo(
    () =>
      selectedOccurrences
        .filter((occ) => !(occ.event as CalendarEvent).allDay)
        .sort((a, b) => (a.event.startsAt < b.event.startsAt ? -1 : 1)),
    [selectedOccurrences],
  );

  /**
   * The day panel timeline: timed events and task reminders share one
   * chronological list so a 10:00 task never lands under a 15:30 meeting.
   */
  const timedEntries = useMemo(() => {
    type Entry =
      | { kind: "event"; at: number; occ: ExpandedOccurrence }
      | { kind: "task"; at: number; remind: TaskRemind };
    const items: Entry[] = [
      ...timedOccurrences.map((occ) => ({
        kind: "event" as const,
        at: new Date((occ.event as CalendarEvent).startsAt).getTime(),
        occ,
      })),
      ...selectedReminds.map((remind) => ({
        kind: "task" as const,
        at: new Date(remind.remindAt).getTime(),
        remind,
      })),
    ];
    return items.sort((a, b) => a.at - b.at);
  }, [timedOccurrences, selectedReminds]);

  const readout = useMemo(() => {
    if (view === "week" && weekDays.length === 7) {
      return `${weekDays[0].key} → ${weekDays[6].key}`;
    }
    return `${year}-${String(month + 1).padStart(2, "0")}`;
  }, [view, weekDays, year, month]);

  /* ---------- navigation ---------- */

  const shiftMonth = (delta: number) => {
    const next = addMonths(viewDate, delta);
    setViewDate(next);
    const key = syncDayToMonth(next, selectedDay);
    setSelectedDay(key);
    // The day moved, so the URL follows it (replace: no history flood). This
    // also stops a refresh / back from snapping to a day we left behind.
    setDayParam(key);
  };

  const shiftWeek = (delta: number) => {
    const base = parseDateKey(selectedDay) ?? new Date();
    const next = new Date(
      base.getFullYear(),
      base.getMonth(),
      base.getDate() + delta * 7,
    );
    setSelectedDay(dateKey(next));
    setViewDate(firstOfMonth(next));
    setDayParam(dateKey(next));
  };

  /** Switching to the week view frames the selected day's week. */
  const changeView = (next: CalView) => {
    setView(next);
    if (next === "week") {
      const d = parseDateKey(selectedDay);
      if (d) setViewDate(firstOfMonth(d));
    }
  };

  const goToday = () => {
    const now = new Date();
    setViewDate(firstOfMonth(now));
    setSelectedDay(dateKey(now));
    setDayParam(dateKey(now));
  };

  /* ---------- draft + persistence ---------- */

  const openDraftForDay = (day: string) => {
    setFormError(null);
    setLinkNotice(null);
    setDraftCtx({ event: null, day });
    setDraft(draftForDay(day));
  };

  const openDraftForEvent = (event: CalendarEvent, day: string) => {
    setFormError(null);
    setDraftCtx({ event, day });
    setDraft(draftFromEvent(event));
  };

  /** A chip or an agenda row: show that day, then open the editor. */
  const openEventFromCell = (event: CalendarEvent, day: string) => {
    // A chip / agenda row selects its day too, so the URL keeps up (replace,
    // no history entry).
    selectDay(day);
    openDraftForEvent(event, day);
  };

  const closeDraft = () => {
    setDraft(null);
    setDraftCtx(null);
    setFormError(null);
    // The dial is closed, so the link has been consumed: a refresh must not
    // re-open it, and back/forward must not either.
    clearEventParam();
  };

  const submitDraft = async () => {
    if (!draft || saving) return;
    if (!draft.title.trim()) {
      setFormError("Title is required.");
      return;
    }
    if (!draft.allDay && draft.time && hhmmToMinutes(draft.time) === null) {
      setFormError("Start time must be in HH:MM format.");
      return;
    }
    if (!draft.allDay && draft.endTime && hhmmToMinutes(draft.endTime) === null) {
      setFormError("End time must be in HH:MM format.");
      return;
    }
    const times = draftToTimes(draft);
    if (!times) {
      setFormError("Enter a valid date.");
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      /* Colour: the label is the contract, the hex the fallback. A draft whose
         colour matches a palette entry sends that label, and the server
         resolves it against the owner's palette, so an agent reads back the
         same name it would have sent. The list read here is the live one, so a
         label removed while the dial was open simply is not sent any more: a
         dead reference cannot leave this form. An empty colour now sends null
         rather than nothing, because on an edit "nothing" means "leave the
         stored colour alone" and the dial means "no colour". */
      const labelled = draft.color.trim()
        ? palette.find((entry) => normalizeHex(entry.color) === normalizeHex(draft.color))
        : undefined;
      const payload: Record<string, unknown> = {
        title: draft.title.trim(),
        kind: draft.kind,
        startsAt: times.startsAt,
        allDay: draft.allDay,
        notes: draft.notes.trim() ? draft.notes.trim() : undefined,
        repeat: draft.repeat,
        repeatWeekday: draft.repeat === "monthly-weekday" ? draft.repeatWeekday : undefined,
        repeatOccurrence: draft.repeat === "monthly-weekday" ? draft.repeatOccurrence : undefined,
        repeatUntil:
          draft.repeat !== "none" && draft.repeatUntil
            ? `${draft.repeatUntil}T23:59:59`
            : undefined,
        excludedDates: draft.repeat !== "none" ? [] : undefined,
        color: draft.color.trim() || null,
        ...(labelled ? { colorLabel: labelled.label } : {}),
        /* the raw IANA name, never an offset */
        timezone: safeZone(draft.timezone),
        ...(times.endsAt ? { endsAt: times.endsAt } : {}),
      };
      const url = draft.id ? `/api/user/events/${draft.id}` : "/api/user/events";
      await api(url, {
        method: draft.id ? "PATCH" : "POST",
        body: JSON.stringify(payload),
      });
      closeDraft();
      await load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Failed to save the event.");
    } finally {
      setSaving(false);
    }
  };

  /** Delete: single events get DELETE; series get the day excluded via PATCH. */
  const deleteEntry = async (ev: CalendarEvent, day: string) => {
    if (ev.repeat && ev.repeat !== "none") {
      const excluded = new Set(ev.excludedDates ?? []);
      excluded.add(day);
      try {
        await api(`/api/user/events/${ev.id}`, {
          method: "PATCH",
          body: JSON.stringify({ excludedDates: [...excluded].sort() }),
        });
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to update the series.");
      }
      return;
    }
    try {
      await api(`/api/user/events/${ev.id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete the event.");
    }
  };

  /** The dialog's DELETE ghost: same semantics, keyed on the opened row. */
  const deleteFromDraft = async () => {
    const ctx = draftCtx;
    if (!ctx?.event) return;
    closeDraft();
    await deleteEntry(ctx.event, ctx.day);
  };

  /* ---------- rendering ---------- */

  const panelTitle =
    view === "week" ? "Week grid" : view === "list" ? "Month agenda" : "Month grid";
  const panelHint =
    view === "week"
      ? `${readout} · ${weekEventCount} EVENTS`
      : `${readout} · ${days} DAYS · ${monthEventCount} EVENTS`;

  const monthLabel = `${MONTH_NAMES[month]} ${year}`;
  const dayEntryCount = selectedOccurrences.length + selectedReminds.length;
  const dateLine = selectedDate
    ? `${WEEKDAYS[selectedDate.getDay()].toUpperCase()} · ${MONTH_NAMES[selectedDate.getMonth()].slice(0, 3).toUpperCase()} ${selectedDate.getDate()} ${selectedDate.getFullYear()}`
    : selectedDay;
  const subLine = selectedDate
    ? `Week ${weekNumber(selectedDate)} · Day ${dayOfYear(selectedDate)} · ${selectedOccurrences.length} ${selectedOccurrences.length === 1 ? "event" : "events"}${selectedReminds.length ? ` · ${selectedReminds.length} task${selectedReminds.length === 1 ? "" : "s"}` : ""}`
    : "—";

  return (
    <div className="fc-page">
      <style>{PAGE_CSS}</style>

      <header className="fc-head">
        <div className="fc-head-main">
          <div className="fc-titleblock">
            <span className="fc-caps">Mission calendar</span>
            <h1 className="fc-title">{monthLabel}</h1>
          </div>
          <div className="fc-stepper">
            <button
              type="button"
              className="fc-step-btn"
              onClick={() => (view === "week" ? shiftWeek(-1) : shiftMonth(-1))}
              aria-label={view === "week" ? "Previous week" : "Previous month"}
            >
              <svg width="8" height="12" viewBox="0 0 8 12" aria-hidden="true" focusable="false">
                <path d="M6.5 1L1.5 6l5 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
              </svg>
            </button>
            <span className="fc-readout" aria-live="polite">
              {readout}
            </span>
            <button
              type="button"
              className="fc-step-btn"
              onClick={() => (view === "week" ? shiftWeek(1) : shiftMonth(1))}
              aria-label={view === "week" ? "Next week" : "Next month"}
            >
              <svg width="8" height="12" viewBox="0 0 8 12" aria-hidden="true" focusable="false">
                <path d="M1.5 1l5 5-5 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
              </svg>
            </button>
          </div>
        </div>

        <div className="fc-head-actions">
          <div className="fc-segmented" role="radiogroup" aria-label="Calendar view">
            {(["month", "week", "list"] as CalView[]).map((option) => (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={view === option}
                tabIndex={view === option ? 0 : -1}
                onClick={() => changeView(option)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                    e.preventDefault();
                    const order: CalView[] = ["month", "week", "list"];
                    const at = order.indexOf(view);
                    const nextAt =
                      e.key === "ArrowRight"
                        ? (at + 1) % order.length
                        : (at - 1 + order.length) % order.length;
                    changeView(order[nextAt]);
                  }
                }}
              >
                {option}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="fc-btn-add"
            onClick={() => openDraftForDay(selectedDay)}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
              <path d="M5 1v8M1 5h8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" />
            </svg>
            New event
          </button>
          <button type="button" className="fc-btn-ghost" onClick={goToday}>
            Today
          </button>
        </div>
      </header>

      {error && (
        <div className="error-text" role="alert">
          {error}{" "}
          <button type="button" className="btn btn-sm" onClick={() => void load()}>
            Retry
          </button>
        </div>
      )}

      {linkNotice && (
        <p className="fc-link-note" role="status">
          {linkNotice}
        </p>
      )}

      {loading && events.length === 0 ? (
        <p className="muted">Loading calendar…</p>
      ) : (
        <div className="fc-body">
          <div className="fc-layout">
            <section className="fc-panel" aria-label={panelTitle}>
              <div className="fc-panel-head">
                <span className="fc-panel-title">{panelTitle}</span>
                <span className="fc-panel-hint">{panelHint}</span>
              </div>
              <div className="fc-panel-bd">
                {view === "list" ? (
                  agendaGroups.length === 0 ? (
                    <p className="muted">No events this month.</p>
                  ) : (
                    agendaGroups.map(([key, occs]) => {
                      const d = parseDateKey(key);
                      return (
                        <div key={key}>
                          <button
                            type="button"
                            className="fc-agenda-day"
                            onClick={() => selectDay(key)}
                          >
                            <span>
                              {d
                                ? d.toLocaleDateString(undefined, {
                                    weekday: "long",
                                    day: "numeric",
                                    month: "long",
                                  })
                                : key}
                            </span>
                            {key === todayKey && (
                              <span className="today-flag">· today</span>
                            )}
                          </button>
                          {occs.map((occ, idx) => {
                            const ev = occ.event as CalendarEvent;
                            return (
                              <button
                                key={`${ev.id}-${key}-${idx}`}
                                type="button"
                                className="fc-agenda-row"
                                onClick={() => openEventFromCell(ev, key)}
                              >
                                <span
                                  className="fc-agenda-bar"
                                  style={{ background: railColor(ev) }}
                                  aria-hidden="true"
                                />
                                <span className="fc-agenda-title">{ev.title}</span>
                                <span
                                  className={`fc-kind-badge${ev.kind === "reminder" ? " is-reminder" : ""}`}
                                >
                                  {ev.kind === "reminder" ? "Reminder" : "Event"}
                                </span>
                                <span className="fc-agenda-time">
                                  {ev.allDay ? "All day" : timeLabel(ev.startsAt)}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      );
                    })
                  )
                ) : view === "month" ? (
                  <div className="fc-month">
                    <div className="fc-dow" aria-hidden="true">
                      {WEEKDAYS.map((w) => (
                        <span key={w}>{w}</span>
                      ))}
                    </div>
                    <div className="fc-month-grid">
                      {cells.map((cell) => (
                        <DayCell
                          key={cell.key}
                          dayKey={cell.key}
                          dayNumber={cell.day}
                          out={cell.out}
                          today={cell.key === todayKey}
                          selected={cell.key === selectedDay}
                          occurrences={byDay.get(cell.key) ?? []}
                          reminds={remindsByDay.get(cell.key) ?? []}
                          selfName={selfName}
                          onSelect={selectDay}
                          onOpenEvent={openEventFromCell}
                        />
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="fc-week">
                    <div className="fc-week-head" aria-hidden="true">
                      <span className="fc-gh" />
                      {weekDays.map((d) => (
                        <span key={`gh-${d.key}`} className="fc-gh">
                          {WEEKDAYS[d.date.getDay()]}
                        </span>
                      ))}
                    </div>
                    <div className="fc-week-body">
                      <div className="fc-axis" aria-hidden="true">
                        {TICK_HOURS.map((t) => (
                          <span key={t}>{t}</span>
                        ))}
                      </div>
                      <div className="fc-week-cols">
                        {weekDays.map((d) => (
                          <DayCell
                            key={d.key}
                            dayKey={d.key}
                            dayNumber={d.date.getDate()}
                            out={d.date.getMonth() !== month}
                            today={d.key === todayKey}
                            selected={d.key === selectedDay}
                            occurrences={weekOccurrences.get(d.key) ?? []}
                            reminds={remindsByDay.get(d.key) ?? []}
                            selfName={selfName}
                            onSelect={selectDay}
                            onOpenEvent={openEventFromCell}
                          />
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </section>

            <aside className="fc-panel fc-daypanel" aria-label={`Day agenda for ${selectedDay}`}>
              <div className="fc-dp-head">
                <span className="fc-caps">Day agenda</span>
                <span className="fc-dp-head-meta">
                  {selectedDay === todayKey ? "Today" : "Selected"}
                </span>
              </div>

              <div className="fc-dp-dial">
                <span className="fc-dp-num">
                  {selectedDate ? String(selectedDate.getDate()).padStart(2, "0") : "--"}
                </span>
                <div className="fc-dp-side">
                  <div className="fc-dp-date">{dateLine}</div>
                  <div className="fc-dp-sub">{subLine}</div>
                </div>
              </div>

              <div className="fc-dp-strip" role="group" aria-label="Days of the selected week">
                {weekDays.map((d) => {
                  const on = d.key === selectedDay;
                  return (
                    <button
                      key={`ds-${d.key}`}
                      type="button"
                      className={`fc-ds${on ? " on" : ""}${d.date.getMonth() !== month ? " pas" : ""}`}
                      aria-pressed={on}
                      aria-label={`Show ${dayHeading(d.key)}`}
                      onClick={() => selectDay(d.key)}
                    >
                      <span className="fc-ds-n">{d.date.getDate()}</span>
                      <span className="fc-ds-w">{WEEKDAYS[d.date.getDay()]}</span>
                    </button>
                  );
                })}
              </div>

              <div className="fc-dp-list">
                {allDayOccurrences.map((occ, idx) => {
                  const ev = occ.event as CalendarEvent;
                  const sub =
                    ev.repeat && ev.repeat !== "none"
                      ? (REPEAT_RULES.find((r) => r.value === ev.repeat)?.label ?? ev.repeat)
                      : ev.notes
                        ? ev.notes
                        : "All day";
                  return (
                    <div className="fc-dp-row" key={`allday-${ev.id}-${occ.dateKey}-${idx}`}>
                      <span className="fc-dp-gutter is-allday">All-day</span>
                      <button
                        type="button"
                        className="fc-dp-ev is-allday"
                        onClick={() => openEventFromCell(ev, occ.dateKey)}
                        aria-label={`Edit ${ev.title}`}
                      >
                        <span className="fc-dp-bar" style={{ background: railColor(ev) }} aria-hidden="true" />
                        <span className="fc-dp-body">
                          <span className="fc-dp-name">{ev.title}</span>
                          <span className="fc-dp-evsub">{sub}</span>
                        </span>
                      </button>
                    </div>
                  );
                })}

                {timedEntries.map((entry, idx) => {
                  if (entry.kind === "task") {
                    const remind = entry.remind;
                    const assignee = remindAssignee(remind, selfName);
                    return (
                      <div className="fc-dp-row" key={`remind-${remind.id}`}>
                        <span className="fc-dp-gutter">{timeLabel(remind.remindAt)}</span>
                        <div
                          className="fc-dp-ev is-task"
                          title={`Task reminder · ${remind.title}${
                            assignee ? ` · ${assignee}` : ""
                          }`}
                        >
                          <span className="fc-dp-bar" style={{ background: "#0ea5e9" }} aria-hidden="true" />
                          <span className="fc-dp-body">
                            <span className="fc-dp-name">{remind.title}</span>
                            <span className="fc-dp-evsub">
                              Mission Board{remind.column ? ` · ${remind.column}` : ""}
                              {assignee ? ` · ${assignee}` : ""} · read-only
                            </span>
                          </span>
                          <span className="fc-dp-chip is-task">TASK</span>
                        </div>
                      </div>
                    );
                  }
                  const occ = entry.occ;
                  const ev = occ.event as CalendarEvent;
                  const timeRange = ev.endsAt
                    ? `${timeLabel(ev.startsAt)} – ${timeLabel(ev.endsAt)}`
                    : timeLabel(ev.startsAt);
                  const meta = [
                    timeRange,
                    ev.repeat && ev.repeat !== "none"
                      ? REPEAT_RULES.find((r) => r.value === ev.repeat)?.label ?? ev.repeat
                      : "",
                    ev.notes ?? "",
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <div className="fc-dp-row" key={`${ev.id}-${occ.dateKey}-${idx}`}>
                      <span className="fc-dp-gutter">{timeLabel(ev.startsAt)}</span>
                      <button
                        type="button"
                        className="fc-dp-ev"
                        onClick={() => openEventFromCell(ev, occ.dateKey)}
                        aria-label={`Edit ${ev.title}`}
                      >
                        <span className="fc-dp-bar" style={{ background: railColor(ev) }} aria-hidden="true" />
                        <span className="fc-dp-body">
                          <span className="fc-dp-name">{ev.title}</span>
                          <span className="fc-dp-evsub">{meta}</span>
                        </span>
                        <span className={`fc-dp-chip${ev.kind === "reminder" ? " is-rem" : ""}`}>
                          {ev.kind === "reminder" ? "REM" : "EVENT"}
                        </span>
                      </button>
                    </div>
                  );
                })}

                {dayEntryCount === 0 && (
                  <div className="fc-dp-row">
                    <span className="fc-dp-gutter is-quiet">—</span>
                    <div className="fc-dp-empty">
                      <span>Open block — nothing scheduled</span>
                      <span className="fc-arrow" aria-hidden="true">
                        <svg width="20" height="10" viewBox="0 0 20 10" focusable="false">
                          <path d="M1 5h16M13 1l4 4-4 4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" fill="none" />
                        </svg>
                      </span>
                    </div>
                  </div>
                )}
              </div>

              <div className="fc-dp-foot">
                <span className="fc-dp-foot-meta">
                  {dayEntryCount} {dayEntryCount === 1 ? "entry" : "entries"}
                </span>
                <button
                  type="button"
                  className="fc-btn-add"
                  onClick={() => openDraftForDay(selectedDay)}
                >
                  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" focusable="false">
                    <path d="M5 1v8M1 5h8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" />
                  </svg>
                  New event
                </button>
              </div>
            </aside>
          </div>
        </div>
      )}

      {draft && (
        <EventDialog
          draft={draft}
          onDraft={setDraft}
          onSave={() => void submitDraft()}
          onCancel={closeDraft}
          onDelete={draftCtx?.event ? () => void deleteFromDraft() : null}
          saving={saving}
          formError={formError}
          firstFieldRef={firstFieldRef}
          palette={palette}
          onAddColor={addColorEntry}
          onRenameColor={renameColorEntry}
          onRecolorColor={recolorColorEntry}
          onDeleteColor={deleteColorEntry}
        />
      )}
    </div>
  );
}
