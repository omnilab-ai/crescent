import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { api } from "../api/client";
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
   Crescent Calendar page — Frost Console rebuild (stage 2B).

   Layout contract
     .fc-page
       .fc-head    title + mono readout + month/week/list switch
                   + New event (frost primary) + Today (ghost)
       .fc-body    .fc-layout → month/week grid panel  +  day panel
       draft form  (inline panel under the body)

   Rules the markup obeys
     · the month grid is a 7-column grid of frosted day cells; every chip
       lives inside its own cell, so nothing can ever overlap
     · a cell shows at most MAX_CHIPS chips and then a monospaced "+N more"
     · chips carry the event colour on a 3px left rail plus a tinted wash —
       the colour is never used for the text
     · today is the only cell that gets the ice-cyan inset ring

   All styling lives in the PAGE_CSS block below; index.css and shell.css are
   untouched. Every event, recurrence and API behaviour is unchanged.
   ------------------------------------------------------------------------- */

interface CalendarEvent extends RecurringEventLike {
  id: string | number;
  title: string;
  startsAt: string;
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
/* Frost Console palette for the colour picker: ice, teal, violet, rose, green
   and steel. No blue, no warm amber. */
const SWATCHES = [
  "#0369a1", "#0f766e", "#6d28d9", "#be123c", "#15803d", "#0e7490", "#334155",
];
const MAX_CHIPS = 3;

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
  const startMs = draft.allDay
    ? new Date(y, mo, dd).getTime()
    : (() => {
        const mins = draft.time ? hhmmToMinutes(draft.time) : 0;
        if (mins === null) return null;
        return new Date(y, mo, dd, Math.floor(mins / 60), mins % 60).getTime();
      })();
  if (startMs === null) return null;
  if (draft.allDay || !draft.endTime) {
    return { startsAt: new Date(startMs).toISOString() };
  }
  const endMins = hhmmToMinutes(draft.endTime);
  if (endMins === null) return null;
  const startDayMins = draft.time ? hhmmToMinutes(draft.time) ?? 0 : 0;
  let endMs = new Date(y, mo, dd, Math.floor(endMins / 60), endMins % 60).getTime();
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
 * Chip variables: the event colour drives a 3px left rail and a faint wash.
 * Reminders fall back to teal, plain events to steel — ice-cyan stays reserved
 * for interactive and active states.
 */
function chipStyle(event: RecurringEventLike): CSSProperties {
  const hex = normalizeHex(event.color);
  if (hex) {
    return {
      "--chip-rail": hex,
      "--chip-wash": `${hex}14`,
    } as CSSProperties;
  }
  if (event.kind === "reminder") {
    return {
      "--chip-rail": "var(--frost-teal)",
      "--chip-wash": "var(--frost-teal-wash)",
    } as CSSProperties;
  }
  return {
    "--chip-rail": "var(--frost-steel)",
    "--chip-wash": "rgba(15, 23, 42, 0.045)",
  } as CSSProperties;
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

/* self-contained layout CSS — index.css and shell.css are not touched */
const PAGE_CSS = `
.fc-page { font-size: 13px; }
/* the template .btn is full width; inside the page every control is compact */
.fc-page .btn:not(.btn-block) { width: auto; }

/* ---------- head ---------- */
.fc-page .fc-head { align-items: center; }
.fc-head-main { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; min-width: 0; }
.fc-head-actions { margin-left: auto; display: flex; align-items: center; gap: 9px; flex-wrap: wrap; }
.fc-readout {
  font-family: var(--frost-mono); font-size: 11px; font-weight: 600;
  letter-spacing: 0.12em; text-transform: uppercase; color: var(--frost-ink-2);
  padding: 3px 9px; border-radius: 6px;
  border: 1px solid var(--frost-hair-soft); background: var(--frost-panel-2);
  white-space: nowrap;
}
.fc-nav-btn {
  width: 28px; height: 28px; flex: none; display: grid; place-items: center;
  border-radius: 8px; border: 1px solid var(--frost-hair);
  background: var(--frost-panel-2); color: var(--frost-ink-2);
  font: inherit; font-size: 14px; line-height: 1; cursor: pointer;
  transition: background 0.16s ease, border-color 0.16s ease, color 0.16s ease;
}
.fc-nav-btn:hover {
  background: var(--frost-ice-wash); border-color: rgba(14, 165, 233, 0.38);
  color: var(--frost-ice-deep);
}
.fc-nav-btn:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 2px; }

/* segmented view switch — the active segment is the only ice-cyan block */
.fc-segmented {
  display: inline-flex; gap: 2px; padding: 2px; border-radius: 10px;
  background: var(--frost-panel-3); border: 1px solid var(--frost-hair);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.72);
}
.fc-segmented button {
  border: none; background: transparent; color: var(--frost-ink-2);
  font-family: var(--frost-mono); font-size: 10.5px; font-weight: 600;
  letter-spacing: 0.1em; text-transform: uppercase;
  padding: 6px 13px; border-radius: 8px; cursor: pointer;
  transition: background 0.16s ease, color 0.16s ease, box-shadow 0.16s ease;
}
.fc-segmented button:hover { background: var(--frost-ice-wash); color: var(--frost-ice-deep); }
.fc-segmented button[aria-checked="true"] {
  background: linear-gradient(180deg, var(--frost-ice) 0%, #0284c7 100%);
  color: #ffffff; box-shadow: var(--frost-glow);
}
.fc-segmented button:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 1px; }

/* ---------- layout ---------- */
.fc-body { display: block; }
.fc-layout {
  display: grid; grid-template-columns: minmax(0, 1fr) 322px; gap: 18px; align-items: start;
}
@media (max-width: 1080px) { .fc-layout { grid-template-columns: minmax(0, 1fr); } }

/* ---------- panels ---------- */
.fc-panel {
  background: var(--frost-panel);
  border: 1px solid var(--frost-hair);
  border-radius: 14px;
  box-shadow: var(--frost-shadow);
  overflow: hidden;
}
.fc-panel-head {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 11px 16px;
  border-bottom: 1px solid var(--frost-hair-soft);
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.66), rgba(248, 250, 252, 0.28));
}
.fc-panel-title {
  font-size: 11px; font-weight: 700; letter-spacing: 0.16em; text-transform: uppercase;
  color: var(--frost-ink-2); white-space: nowrap;
}
.fc-panel-hint {
  font-family: var(--frost-mono); font-size: 10px; letter-spacing: 0.08em;
  text-transform: uppercase; color: var(--frost-ink-3);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.fc-panel-bd { padding: 14px 16px 16px; }

/* ---------- month / week grid ---------- */
.fc-weekdays {
  display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 9px;
  margin-bottom: 9px;
  font-family: var(--frost-mono); font-size: 9.5px; font-weight: 600;
  letter-spacing: 0.16em; text-transform: uppercase; color: var(--frost-ink-3);
}
.fc-weekdays span { text-align: center; }
.fc-cells { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 9px; }
/* the week view is a single band of seven taller cells */
.fc-cells.is-week .fc-day { min-height: 188px; }

.fc-day {
  min-width: 0; min-height: 104px;
  display: flex; flex-direction: column; gap: 6px;
  padding: 7px 7px 8px; border-radius: 10px;
  background: rgba(248, 250, 252, 0.66);
  border: 1px solid var(--frost-hair);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.74);
  transition: background 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease;
}
.fc-day:hover {
  background: rgba(252, 253, 255, 0.88);
  border-color: rgba(14, 165, 233, 0.30);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.86), var(--frost-shadow);
}
/* a day that belongs to the neighbouring month reads as quieter */
.fc-day.is-out { background: rgba(240, 244, 248, 0.42); border-color: var(--frost-hair-soft); box-shadow: none; }
.fc-day.is-pad { background: transparent; border-color: transparent; box-shadow: none; min-height: 0; }
.fc-day.is-pad:hover { background: transparent; border-color: transparent; box-shadow: none; }
/* today: the only cell that gets the ice-cyan inset ring */
.fc-day.is-today {
  background: linear-gradient(180deg, rgba(14, 165, 233, 0.11) 0%, rgba(14, 165, 233, 0.05) 100%);
  border-color: rgba(14, 165, 233, 0.32);
  box-shadow: inset 0 0 0 2px rgba(14, 165, 233, 0.55);
}
.fc-day.is-selected { border-color: rgba(14, 165, 233, 0.42); }
.fc-day.is-selected.is-today { box-shadow: inset 0 0 0 2px rgba(14, 165, 233, 0.62); }

.fc-day-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.fc-day-num {
  font-family: var(--frost-mono); font-size: 11px; font-weight: 600;
  line-height: 1.2; font-variant-numeric: tabular-nums;
  color: var(--frost-ink-2); background: transparent; border: none;
  padding: 2px 4px; margin: -2px -4px; border-radius: 6px; cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease;
}
.fc-day-num:hover { background: var(--frost-ice-wash); color: var(--frost-ice-deep); }
.fc-day-num:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 1px; }
.fc-day.is-today .fc-day-num { color: var(--frost-ice-deep); font-weight: 700; }
.fc-day.is-selected .fc-day-num { background: var(--frost-ice-wash-2); }
.fc-day-count {
  font-family: var(--frost-mono); font-size: 9px; letter-spacing: 0.04em;
  color: var(--frost-ink-3); flex: none;
}

/* chips: colour rides a 3px left rail plus a faint wash, never the text */
.fc-day-chips { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.fc-chip {
  display: flex; align-items: baseline; gap: 5px;
  width: 100%; min-width: 0;
  padding: 2px 6px 2px 5px; border-radius: 6px;
  border: 1px solid var(--frost-hair-soft);
  border-left: 3px solid var(--chip-rail, var(--frost-steel));
  background: var(--chip-wash, rgba(15, 23, 42, 0.045));
  color: var(--frost-ink); font: inherit; text-align: left; cursor: pointer;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}
.fc-chip:hover {
  border-color: var(--frost-hair-strong);
  border-left-color: var(--chip-rail, var(--frost-steel));
  box-shadow: var(--frost-shadow);
}
.fc-chip:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 1px; }
.fc-chip-time {
  flex: none; font-family: var(--frost-mono); font-size: 10.5px;
  color: var(--frost-steel); letter-spacing: 0.01em; white-space: nowrap;
}
.fc-chip-title {
  flex: 1; min-width: 0; font-size: 12px; font-weight: 500; color: var(--frost-ink);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.fc-more {
  align-self: flex-start;
  font-family: var(--frost-mono); font-size: 9.5px; letter-spacing: 0.06em;
  color: var(--frost-ink-3); background: transparent; border: none;
  padding: 1px 4px; border-radius: 5px; cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease;
}
.fc-more:hover { background: var(--frost-ice-wash); color: var(--frost-ice-deep); }
.fc-more:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 1px; }

/* ---------- agenda (list) view ---------- */
.fc-agenda-day {
  display: flex; align-items: baseline; gap: 9px; width: 100%;
  font-family: var(--frost-mono); font-size: 10px; font-weight: 600;
  letter-spacing: 0.14em; text-transform: uppercase; color: var(--frost-ink-3);
  background: transparent; border: none; padding: 14px 2px 7px; cursor: pointer;
  text-align: left;
}
.fc-agenda-day:hover { color: var(--frost-ice-deep); }
.fc-agenda-day:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 1px; }
.fc-agenda-day .today-flag { color: var(--frost-ice-deep); }
.fc-agenda-row {
  display: flex; align-items: center; gap: 10px; width: 100%;
  padding: 9px 11px; border-radius: 9px; text-align: left;
  background: var(--frost-panel-flat); border: 1px solid var(--frost-hair-soft);
  font: inherit; color: var(--frost-ink); cursor: pointer; margin-bottom: 6px;
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}
.fc-agenda-row:hover { border-color: rgba(14, 165, 233, 0.32); box-shadow: var(--frost-shadow); }
.fc-agenda-row:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 1px; }
.fc-agenda-row .fc-agenda-title { flex: 1; min-width: 0; font-size: 12.5px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fc-agenda-row .fc-agenda-time { flex: none; font-family: var(--frost-mono); font-size: 10.5px; color: var(--frost-steel); }
.fc-kind-badge {
  flex: none; font-family: var(--frost-mono); font-size: 9px; font-weight: 600;
  letter-spacing: 0.1em; text-transform: uppercase;
  padding: 2px 7px; border-radius: 5px;
  border: 1px solid var(--frost-hair); background: var(--frost-panel-2); color: var(--frost-ink-2);
}
.fc-kind-badge.is-reminder {
  background: var(--frost-teal-wash); border-color: rgba(20, 184, 166, 0.30); color: #0f766e;
}
.fc-color-dot {
  width: 8px; height: 8px; flex: none; border-radius: 2px;
  background: var(--dot-color, var(--frost-steel));
  box-shadow: 0 0 0 1px rgba(15, 23, 42, 0.14) inset;
}

/* ---------- day panel ---------- */
.fc-day-big {
  display: flex; align-items: baseline; gap: 10px;
  padding: 13px 16px 12px; border-bottom: 1px solid var(--frost-hair-soft);
  background: linear-gradient(90deg, rgba(14, 165, 233, 0.08) 0%, rgba(255, 255, 255, 0) 68%);
}
.fc-day-big-num {
  font-family: var(--frost-mono); font-size: 32px; font-weight: 600; line-height: 1;
  color: var(--frost-ice-deep); font-variant-numeric: tabular-nums;
}
.fc-day-big-meta {
  font-family: var(--frost-mono); font-size: 10px; letter-spacing: 0.12em;
  text-transform: uppercase; color: var(--frost-ink-3);
}
.fc-day-big-count {
  margin-left: auto; font-family: var(--frost-mono); font-size: 10px;
  letter-spacing: 0.1em; text-transform: uppercase; color: var(--frost-ink-3);
}
.fc-day-rows { position: relative; padding: 4px 16px 14px 30px; }
.fc-day-rows::before {
  content: ""; position: absolute; left: 16px; top: 16px; bottom: 22px; width: 1px;
  background: linear-gradient(180deg, rgba(14, 165, 233, 0.40), rgba(14, 165, 233, 0.08));
}
.fc-day-row { position: relative; padding: 10px 0; border-bottom: 1px solid var(--frost-hair-soft); }
.fc-day-row:last-child { border-bottom: none; }
.fc-day-row::before {
  content: ""; position: absolute; left: -18px; top: 15px; width: 8px; height: 8px;
  border-radius: 50%; background: var(--dot-color, var(--frost-ice));
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.16);
}
.fc-day-row-top { display: flex; align-items: baseline; gap: 10px; }
.fc-day-row-title {
  flex: 1; min-width: 0; font-size: 12.5px; font-weight: 600; color: var(--frost-ink);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.fc-day-row-time {
  flex: none; font-family: var(--frost-mono); font-size: 11.5px; font-weight: 600;
  color: var(--frost-ink-2); font-variant-numeric: tabular-nums; white-space: nowrap;
}
.fc-day-row-meta {
  margin-top: 3px; font-family: var(--frost-mono); font-size: 9.5px; letter-spacing: 0.04em;
  text-transform: uppercase; color: var(--frost-ink-3);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.fc-day-row-actions { display: flex; gap: 6px; margin-top: 8px; }
.fc-mini {
  font-family: var(--frost-mono); font-size: 9px; font-weight: 600; letter-spacing: 0.1em;
  text-transform: uppercase; padding: 4px 9px; border-radius: 6px;
  border: 1px solid var(--frost-hair); background: var(--frost-panel-2);
  color: var(--frost-ink-2); cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
.fc-mini:hover {
  background: var(--frost-ice-wash); border-color: rgba(14, 165, 233, 0.38);
  color: var(--frost-ice-deep);
}
.fc-mini:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 1px; }
.fc-mini.is-danger {
  background: rgba(225, 29, 72, 0.05); border-color: rgba(225, 29, 72, 0.24); color: #be123c;
}
.fc-mini.is-danger:hover {
  background: rgba(225, 29, 72, 0.11); border-color: rgba(225, 29, 72, 0.42); color: #9f1239;
}

/* ---------- task reminders (kanban remind_at, read-only merge) ---------- */
/* month/week cell chips: cyan bolt dot + mono title + TASK chip */
.fc-remind-chip {
  display: flex; align-items: baseline; gap: 5px;
  width: 100%; min-width: 0;
  padding: 2px 6px 2px 5px; border-radius: 6px;
  border: 1px solid rgba(14, 165, 233, 0.22);
  border-left: 3px solid var(--frost-ice);
  background: var(--frost-ice-wash);
}
.fc-remind-dot {
  flex: none; width: 10px; height: 10px; line-height: 10px; text-align: center;
  border-radius: 3px; background: var(--frost-ice);
  color: #ffffff; font-family: var(--frost-mono); font-size: 8px; font-weight: 700;
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.16);
}
.fc-remind-chip-time {
  flex: none; font-family: var(--frost-mono); font-size: 10px; font-weight: 600;
  color: var(--frost-ice-deep); white-space: nowrap;
}
.fc-remind-chip-title {
  flex: 1; min-width: 0; font-family: var(--frost-mono); font-size: 11px;
  font-weight: 600; color: var(--frost-ink-2);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.fc-remind-kind {
  flex: none; font-family: var(--frost-mono); font-size: 8.5px; font-weight: 700;
  letter-spacing: 0.12em;
  padding: 0 5px; border-radius: 4px;
  border: 1px solid rgba(14, 165, 233, 0.3); background: rgba(255, 255, 255, 0.72);
  color: var(--frost-ice-deep);
}
/* day panel reminder block */
.fc-day-reminds { padding-top: 10px; border-top: 1px dashed var(--frost-hair-soft); border-top-style: dashed; }
.fc-remind-heading {
  margin: 6px 0 4px; font-family: var(--frost-mono); font-size: 9px;
  font-weight: 700; letter-spacing: 0.16em; text-transform: uppercase;
  color: var(--frost-ice-deep);
}

/* ---------- draft form ---------- */
.fc-form-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(168px, 1fr)); gap: 12px; }
.fc-form-grid .span2 { grid-column: 1 / -1; }
.fc-form-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 14px; }
.fc-colors { display: flex; gap: 7px; align-items: center; flex-wrap: wrap; }
.fc-swatch {
  width: 26px; height: 26px; border-radius: 8px; border: 1px solid var(--frost-hair-strong);
  cursor: pointer; padding: 0; flex: none;
  transition: box-shadow 0.14s ease, transform 0.14s ease;
}
.fc-swatch:hover { transform: translateY(-1px); }
.fc-swatch.checked { box-shadow: 0 0 0 2px var(--frost-ice-deep); }
.fc-swatch:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 2px; }
.fc-color-input {
  max-width: 118px; min-height: 34px; padding: 5px 9px;
  border: 1px solid var(--frost-hair-strong); border-radius: 8px;
  background: var(--frost-panel-flat); color: var(--frost-ink); font: inherit;
  font-family: var(--frost-mono); font-size: 12px;
}
.fc-color-input:focus {
  outline: none; border-color: rgba(14, 165, 233, 0.7);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.16);
}
.fc-legend {
  font-family: var(--frost-mono); font-size: 9.5px; font-weight: 600; letter-spacing: 0.14em;
  text-transform: uppercase; color: var(--frost-ink-3); margin-bottom: 7px; padding: 0;
}
.fc-checkline { display: flex; align-items: center; gap: 8px; min-height: 42px; }
.fc-checkline input { width: 17px; height: 17px; accent-color: var(--frost-ice); }

/* ---------- phones: chips collapse to dots ---------- */
@media (max-width: 520px) {
  .fc-day { min-height: 74px; padding: 6px; gap: 5px; }
  .fc-cells.is-week .fc-day { min-height: 124px; }
  .fc-weekdays, .fc-cells { gap: 6px; }
  .fc-day-chips { flex-direction: row; flex-wrap: wrap; gap: 4px; }
  .fc-chip {
    width: 8px; height: 8px; min-width: 8px; padding: 0;
    border: none; border-radius: 50%; background: var(--chip-rail, var(--frost-steel));
  }
  .fc-chip-time, .fc-chip-title { display: none; }
  .fc-more { align-self: center; font-size: 8.5px; padding: 0 3px; }
  .fc-day-count { display: none; }
}
`; // eslint-disable-line no-extra-semi

function draftFromEvent(event: CalendarEvent): EventDraft {
  const day = isoToDateKey(event.startsAt) ?? dateKey(new Date());
  const parsed = parseDateKey(day);
  return {
    id: event.id,
    title: event.title,
    kind: event.kind ?? "event",
    date: day,
    time: event.allDay ? "" : timePart(event.startsAt),
    endTime: event.endsAt ? timePart(event.endsAt) : "",
    allDay: Boolean(event.allDay),
    notes: event.notes ?? "",
    repeat: event.repeat ?? "none",
    repeatWeekday: event.repeatWeekday ?? (parsed ? parsed.getDay() : 0),
    repeatOccurrence: event.repeatOccurrence ?? 1,
    repeatUntil: (event.repeatUntil ?? "").slice(0, 10),
    color: event.color ?? "",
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
  };
}

function dayHeading(key: string): string {
  if (key === dateKey(new Date())) return "Today";
  const d = parseDateKey(key);
  return d ? d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" }) : key;
}

/* ------------------------------------------------------------------
   Task reminders (kanban cards with remind_at) merged read-only into the
   calendar: a cyan bolt dot + mono title + a tiny TASK chip. These are NOT
   calendar events — no event rows are created or editable from here.
   ------------------------------------------------------------------ */

type TaskRemind = {
  id: string;
  boardId: string;
  title: string;
  remindAt: string;
  assignedTo?: string | null;
  column?: string;
};

/* ------------------------------------------------------------------ */
/* day cell                                                            */
/* ------------------------------------------------------------------ */

interface DayCellProps {
  dayKey: string;
  dayNumber: number;
  out: boolean;
  today: boolean;
  selected: boolean;
  occurrences: ExpandedOccurrence[];
  reminds: TaskRemind[];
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
  onSelect,
  onOpenEvent,
}: DayCellProps) {
  const shown = occurrences.slice(0, MAX_CHIPS);
  const more = occurrences.length - shown.length;
  const shownReminds = reminds.slice(0, MAX_CHIPS);
  const moreReminds = reminds.length - shownReminds.length;
  const label = `${dayHeading(dayKey)}, ${occurrences.length} ${occurrences.length === 1 ? "item" : "items"}${reminds.length ? `, ${reminds.length} task reminder${reminds.length === 1 ? "" : "s"}` : ""}`;

  return (
    <div
      className={`fc-day${today ? " is-today" : ""}${selected ? " is-selected" : ""}${out ? " is-out" : ""}`}
    >
      <div className="fc-day-head">
        <button
          type="button"
          className="fc-day-num"
          onClick={() => onSelect(dayKey)}
          aria-label={label}
          aria-pressed={selected}
        >
          {String(dayNumber).padStart(2, "0")}
        </button>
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
            onClick={() => onSelect(dayKey)}
            aria-label={`${more} more items on ${dayKey}`}
          >
            +{more} more
          </button>
        )}
        {shownReminds.map((remind) => (
          <div
            key={`remind-${remind.id}`}
            className="fc-remind-chip"
            title={`Task reminder · ${remind.title} — ${timeLabel(remind.remindAt)}`}
          >
            <span className="fc-remind-dot" aria-hidden="true">
              &#967;
            </span>
            <span className="fc-remind-chip-time">{timeLabel(remind.remindAt)}</span>
            <span className="fc-remind-chip-title">{remind.title}</span>
            <span className="fc-remind-kind">TASK</span>
          </div>
        ))}
        {moreReminds > 0 && (
          <button
            type="button"
            className="fc-more"
            onClick={() => onSelect(dayKey)}
            aria-label={`${moreReminds} more task reminders on ${dayKey}`}
          >
            +{moreReminds} more tasks
          </button>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* page                                                                */
/* ------------------------------------------------------------------ */

export function CalendarPage() {
  const [viewDate, setViewDate] = useState(() => firstOfMonth(new Date()));
  const [view, setView] = useState<CalView>("month");
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [reminds, setReminds] = useState<TaskRemind[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedDay, setSelectedDay] = useState<string>(() => dateKey(new Date()));
  const [draft, setDraft] = useState<EventDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const inflight = useRef(false);

  const { year, month } = useMemo(
    () => ({ year: viewDate.getFullYear(), month: viewDate.getMonth() }),
    [viewDate],
  );
  const { days, lead } = useMemo(() => monthBounds(viewDate), [viewDate]);

  const load = useCallback(async () => {
    if (inflight.current) return;
    inflight.current = true;
    setLoading(true);
    try {
      const { from, to } = monthApiRange(viewDate);
      const range = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
      const res = await api<unknown>(`/api/user/events?${range}`);
      setEvents(extractEvents(res));
      try {
        const remindRes = await api<unknown>(`/api/user/kanban-reminds?${range}`);
        const bag = remindRes as { reminds?: TaskRemind[] };
        setReminds(Array.isArray(bag?.reminds) ? bag.reminds : []);
      } catch {
        setReminds([]);
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load events.");
    } finally {
      inflight.current = false;
      setLoading(false);
    }
  }, [viewDate]);

  useEffect(() => {
    void load();
  }, [load]);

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

  /** Whole visible grid: leading blanks, days, then trailing blank fill. */
  const cells = useMemo<{ day: number | null }[]>(() => {
    const list: { day: number | null }[] = [];
    for (let i = 0; i < lead; i++) list.push({ day: null });
    for (let d = 1; d <= days; d++) list.push({ day: d });
    while (list.length % 7 !== 0) list.push({ day: null });
    return list;
  }, [lead, days]);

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

  const selectedOccurrences = useMemo(() => {
    if (!selectedDay) return [];
    if (view === "week") return weekOccurrences.get(selectedDay) ?? [];
    return byDay.get(selectedDay) ?? [];
  }, [selectedDay, view, byDay, weekOccurrences]);

  /** Task reminders of the selected day — kanban cards, not calendar events. */
  const selectedReminds = useMemo(
    () => remindsByDay.get(selectedDay) ?? [],
    [remindsByDay, selectedDay],
  );

  const selectedDate = useMemo(() => parseDateKey(selectedDay), [selectedDay]);

  const readout = useMemo(() => {
    if (view === "week" && weekDays.length === 7) {
      return `${weekDays[0].key} → ${weekDays[6].key}`;
    }
    return `${year}-${String(month + 1).padStart(2, "0")}`;
  }, [view, weekDays, year, month]);

  const formRef = useRef<HTMLDivElement | null>(null);
  const firstFieldRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!draft) return;
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    firstFieldRef.current?.focus();
  }, [draft, firstFieldRef]);

  /* ---------- navigation ---------- */

  const shiftMonth = (delta: number) => {
    const next = addMonths(viewDate, delta);
    setViewDate(next);
    setSelectedDay((key) => syncDayToMonth(next, key));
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
  };

  const goToday = () => {
    const now = new Date();
    setViewDate(firstOfMonth(now));
    setSelectedDay(dateKey(now));
  };

  /* ---------- draft + persistence ---------- */

  const openDraftForDay = (day: string) => {
    setFormError(null);
    setDraft(draftForDay(day));
  };

  const openDraftForEvent = (event: CalendarEvent) => {
    setFormError(null);
    setDraft(draftFromEvent(event));
  };

  const openEventFromCell = (event: CalendarEvent, day: string) => {
    setSelectedDay(day);
    openDraftForEvent(event);
  };

  const closeDraft = () => {
    setDraft(null);
    setFormError(null);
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
        color: draft.color.trim() || undefined,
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

  /* ---------- rendering ---------- */

  const panelTitle =
    view === "week" ? "Week grid" : view === "list" ? "Month agenda" : "Month grid";
  const panelHint =
    view === "week"
      ? `${readout} · ${weekEventCount} EVENTS`
      : `${readout} · ${days} DAYS · ${monthEventCount} EVENTS`;

  return (
    <div className="fc-page">
      <style>{PAGE_CSS}</style>

      <header className="fc-head">
        <div className="fc-head-main">
          <h1 className="fc-title">Calendar</h1>
          <button
            type="button"
            className="fc-nav-btn"
            onClick={() => (view === "week" ? shiftWeek(-1) : shiftMonth(-1))}
            aria-label={view === "week" ? "Previous week" : "Previous month"}
          >
            &#8249;
          </button>
          <span className="fc-readout" aria-live="polite">
            {readout}
          </span>
          <button
            type="button"
            className="fc-nav-btn"
            onClick={() => (view === "week" ? shiftWeek(1) : shiftMonth(1))}
            aria-label={view === "week" ? "Next week" : "Next month"}
          >
            &#8250;
          </button>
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
                onClick={() => setView(option)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                    e.preventDefault();
                    const order: CalView[] = ["month", "week", "list"];
                    const at = order.indexOf(view);
                    const nextAt =
                      e.key === "ArrowRight"
                        ? (at + 1) % order.length
                        : (at - 1 + order.length) % order.length;
                    setView(order[nextAt]);
                  }
                }}
              >
                {option}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => openDraftForDay(selectedDay)}
          >
            New event
          </button>
          <button type="button" className="btn btn-ghost" onClick={goToday}>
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
                            onClick={() => setSelectedDay(key)}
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
                            const hex = normalizeHex(ev.color);
                            return (
                              <button
                                key={`${ev.id}-${key}-${idx}`}
                                type="button"
                                className="fc-agenda-row"
                                onClick={() => openEventFromCell(ev, key)}
                              >
                                <span
                                  className="fc-color-dot"
                                  style={
                                    {
                                      "--dot-color":
                                        hex ??
                                        (ev.kind === "reminder"
                                          ? "var(--frost-teal)"
                                          : "var(--frost-steel)"),
                                    } as CSSProperties
                                  }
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
                ) : (
                  <>
                    <div className="fc-weekdays" aria-hidden="true">
                      {WEEKDAYS.map((w) => (
                        <span key={w}>{w}</span>
                      ))}
                    </div>
                    <div className={`fc-cells${view === "week" ? " is-week" : ""}`}>
                      {view === "month"
                        ? cells.map((cell, i) => {
                            if (cell.day === null) {
                              return <div key={`pad-${i}`} className="fc-day is-pad" />;
                            }
                            const key = dateKey(new Date(year, month, cell.day));
                            return (
                              <DayCell
                                key={key}
                                dayKey={key}
                                dayNumber={cell.day}
                                out={false}
                                today={key === todayKey}
                                selected={key === selectedDay}
                                occurrences={byDay.get(key) ?? []}
                                reminds={remindsByDay.get(key) ?? []}
                                onSelect={setSelectedDay}
                                onOpenEvent={openEventFromCell}
                              />
                            );
                          })
                        : weekDays.map((d) => (
                            <DayCell
                              key={d.key}
                              dayKey={d.key}
                              dayNumber={d.date.getDate()}
                              out={d.date.getMonth() !== month}
                              today={d.key === todayKey}
                              selected={d.key === selectedDay}
                              occurrences={weekOccurrences.get(d.key) ?? []}
                              reminds={remindsByDay.get(d.key) ?? []}
                              onSelect={setSelectedDay}
                              onOpenEvent={openEventFromCell}
                            />
                          ))}
                    </div>
                  </>
                )}
              </div>
            </section>

            <aside className="fc-panel" aria-label={`Day agenda for ${selectedDay}`}>
              <div className="fc-panel-head">
                <span className="fc-panel-title">Day agenda</span>
                <button
                  type="button"
                  className="fc-mini"
                  onClick={() => openDraftForDay(selectedDay)}
                >
                  + Add
                </button>
              </div>

              <div className="fc-day-big">
                <span className="fc-day-big-num">
                  {selectedDate ? String(selectedDate.getDate()).padStart(2, "0") : "--"}
                </span>
                <span className="fc-day-big-meta">
                  {selectedDate
                    ? `${MONTH_NAMES[selectedDate.getMonth()]} · ${selectedDate.toLocaleDateString(undefined, { weekday: "long" })}`
                    : selectedDay}
                </span>
                <span className="fc-day-big-count">
                  {selectedOccurrences.length}{" "}
                  {selectedOccurrences.length === 1 ? "event" : "events"}
                </span>
              </div>

              {selectedOccurrences.length === 0 && selectedReminds.length === 0 ? (
                <p className="muted" style={{ padding: "14px 16px 18px" }}>
                  Nothing scheduled for this day.
                </p>
              ) : (
                <>
                <div className="fc-day-rows">
                  {selectedOccurrences.map((occ, idx) => {
                    const ev = occ.event as CalendarEvent;
                    const hex = normalizeHex(ev.color);
                    return (
                      <div
                        key={`${ev.id}-${occ.dateKey}-${idx}`}
                        className="fc-day-row"
                        style={
                          {
                            "--dot-color":
                              hex ??
                              (ev.kind === "reminder"
                                ? "var(--frost-teal)"
                                : "var(--frost-ice)"),
                          } as CSSProperties
                        }
                      >
                        <div className="fc-day-row-top">
                          <span className="fc-day-row-title">{ev.title}</span>
                          <span className="fc-day-row-time">
                            {ev.allDay
                              ? "All day"
                              : `${timeLabel(ev.startsAt)}${ev.endsAt ? ` – ${timeLabel(ev.endsAt)}` : ""}`}
                          </span>
                        </div>
                        {(ev.notes || (ev.repeat && ev.repeat !== "none")) && (
                          <div className="fc-day-row-meta">
                            {ev.repeat && ev.repeat !== "none"
                              ? REPEAT_RULES.find((r) => r.value === ev.repeat)?.label ?? ev.repeat
                              : ""}
                            {ev.notes
                              ? (ev.repeat && ev.repeat !== "none" ? ` · ${ev.notes}` : ev.notes)
                              : ""}
                          </div>
                        )}
                        <div className="fc-day-row-actions">
                          <button
                            type="button"
                            className="fc-mini"
                            onClick={() => openDraftForEvent(ev)}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="fc-mini is-danger"
                            onClick={() => void deleteEntry(ev, occ.dateKey)}
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
                {selectedReminds.length > 0 && (
                  <div className="fc-day-rows fc-day-reminds">
                    <h2 className="fc-remind-heading">Task reminders</h2>
                    {selectedReminds.map((remind) => (
                      <div
                        key={`remind-${remind.id}`}
                        className="fc-day-row"
                        style={{ ["--dot-color" as string]: "var(--frost-ice)" }}
                      >
                        <div className="fc-day-row-top">
                          <span className="fc-day-row-title fc-remind-chip-title">
                            {remind.title}
                          </span>
                          <span className="fc-day-row-time">{timeLabel(remind.remindAt)}</span>
                        </div>
                        <div className="fc-day-row-meta">
                          <span className="fc-remind-kind">TASK</span> · task-board reminder —
                          edit it on the Task board
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                </>
              )}
            </aside>
          </div>
        </div>
      )}

      {draft && (
        <div ref={formRef}>
          <DraftForm
            draft={draft}
            onDraft={setDraft}
            onSave={() => void submitDraft()}
            onCancel={closeDraft}
            saving={saving}
            formError={formError}
            firstFieldRef={firstFieldRef}
          />
        </div>
      )}
    </div>
  );
}

/* ---------------- Draft form ---------------- */

interface DraftFormProps {
  draft: EventDraft;
  onDraft: (d: EventDraft) => void;
  onSave: () => void;
  onCancel: () => void;
  saving: boolean;
  formError: string | null;
  firstFieldRef: RefObject<HTMLInputElement>;
}

function DraftForm({
  draft,
  onDraft,
  onSave,
  onCancel,
  saving,
  formError,
  firstFieldRef,
}: DraftFormProps) {
  const set = <K extends keyof EventDraft>(key: K, value: EventDraft[K]) =>
    onDraft({ ...draft, [key]: value });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <section className="fc-panel fc-form-panel" aria-labelledby="cal-form-title">
      <div className="fc-panel-head">
        <span className="fc-panel-title" id="cal-form-title">
          {draft.id ? "Edit event" : "New event"}
        </span>
        <button type="button" className="btn btn-sm btn-ghost" onClick={onCancel}>
          Close
        </button>
      </div>
      <div className="fc-panel-bd">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSave();
          }}
        >
          <div className="fc-form-grid">
            <label className="field span2">
              <span>Title</span>
              <input
                ref={firstFieldRef}
                value={draft.title}
                onChange={(e) => set("title", e.target.value)}
                placeholder="Event title"
              />
            </label>
            <label className="field">
              <span>Type</span>
              <select value={draft.kind} onChange={(e) => set("kind", e.target.value as EventKind)}>
                <option value="event">Event</option>
                <option value="reminder">Reminder</option>
              </select>
            </label>
            <label className="field">
              <span>Date</span>
              <input
                type="date"
                value={draft.date}
                onChange={(e) => set("date", e.target.value)}
              />
            </label>
            <div className="field-row" style={{ gridColumn: "span 2" }}>
              <label className="field">
                <span>Start time</span>
                <input
                  type="time"
                  value={draft.time}
                  disabled={draft.allDay}
                  onChange={(e) => set("time", e.target.value)}
                />
              </label>
              <label className="field">
                <span>End time</span>
                <input
                  type="time"
                  value={draft.endTime}
                  disabled={draft.allDay}
                  onChange={(e) => set("endTime", e.target.value)}
                />
              </label>
            </div>
            <label className="fc-checkline">
              <input
                type="checkbox"
                checked={draft.allDay}
                onChange={(e) => set("allDay", e.target.checked)}
                aria-label="All day"
              />
              <span className="fc-legend" style={{ margin: 0 }}>
                All day
              </span>
            </label>
            <label className="field">
              <span>Repeat</span>
              <select
                value={draft.repeat}
                onChange={(e) => set("repeat", e.target.value as RepeatRule)}
              >
                {REPEAT_RULES.map((r) => (
                  <option key={r.value} value={r.value}>
                    {r.label}
                  </option>
                ))}
              </select>
            </label>
            {draft.repeat === "monthly-weekday" && (
              <>
                <label className="field">
                  <span>Weekday</span>
                  <select
                    value={draft.repeatWeekday}
                    onChange={(e) => set("repeatWeekday", Number(e.target.value))}
                  >
                    {WEEKDAY_NAMES.map((name, i) => (
                      <option key={name} value={i}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>Occurrence</span>
                  <select
                    value={draft.repeatOccurrence}
                    onChange={(e) => set("repeatOccurrence", Number(e.target.value))}
                  >
                    <option value="1">1st</option>
                    <option value="2">2nd</option>
                    <option value="3">3rd</option>
                    <option value="4">4th</option>
                    <option value="5">5th</option>
                    <option value="-1">Last</option>
                  </select>
                </label>
              </>
            )}
            {draft.repeat !== "none" && (
              <label className="field">
                <span>Repeat until</span>
                <input
                  type="date"
                  value={draft.repeatUntil}
                  onChange={(e) => set("repeatUntil", e.target.value)}
                />
              </label>
            )}
            <fieldset className="field span2" style={{ border: "none", padding: 0, margin: 0 }}>
              <legend className="fc-legend">Color</legend>
              <div className="fc-colors">
                {SWATCHES.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`fc-swatch${draft.color.trim().toLowerCase() === c ? " checked" : ""}`}
                    style={{ background: c }}
                    aria-label={`Use color ${c}`}
                    aria-pressed={draft.color.trim().toLowerCase() === c}
                    onClick={() =>
                      set("color", draft.color.trim().toLowerCase() === c ? "" : c)
                    }
                  />
                ))}
                <input
                  type="text"
                  className="fc-color-input"
                  value={draft.color}
                  placeholder="#0f766e"
                  aria-label="Custom color hex"
                  onChange={(e) => set("color", e.target.value)}
                />
              </div>
            </fieldset>
            <label className="field span2">
              <span>Notes</span>
              <textarea
                value={draft.notes}
                onChange={(e) => set("notes", e.target.value)}
                rows={2}
                placeholder="Notes"
              />
            </label>
          </div>
          {formError && (
            <p className="error-text" role="alert" style={{ marginTop: 12 }}>
              {formError}
            </p>
          )}
          <div className="fc-form-actions">
            <button type="button" className="btn btn-sm btn-ghost" onClick={onCancel}>
              Cancel
            </button>
            <button type="submit" className="btn btn-sm btn-primary" disabled={saving}>
              {saving ? "Saving..." : "Save"}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
