import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { api } from "../api/client";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { type PaletteEntry } from "../components/EventColorPalette";
import { EventTagsField, type EventTagsLabels } from "../components/EventTags";
import { LinksSection } from "../components/LinkChips";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useI18n } from "../i18n";
import { useAuth } from "../hooks/useAuth";
import {
  CAL_CSS,
  CalEditor,
  CalMonthBoard,
  OCCURRENCE_ORDINALS,
  OCCURRENCE_WEEKDAYS,
  spanLabel,
  type CalDay,
  type CalDayItem,
  type CalEditorLabels,
  type CalRailModel,
} from "./calendar/views";
import {
  CalWeekGrid,
  WEEK_CSS,
  weekStats,
  type CalMiniDay,
  type CalWeekDay,
  type CalWeekFilter,
  type CalWeekItem,
  type CalWeekUpNext,
} from "./calendar/week";
import {
  AGENDA_CSS,
  CalAgenda,
  type CalAgendaDay,
  type CalAgendaGroup,
  type CalAgendaRow,
} from "./calendar/agenda";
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
import {
  BROWSER_ZONE,
  dateKeyInZone,
  hhmmToMinutes,
  instantInZone,
  safeZone,
  supportedZones,
  timePart,
  timePartInZone,
  zoneOffsetLabel,
} from "./calendar/time";
import type { EventDeleteResult } from "../types";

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
   Event fetch range, recurrence expansion, list view, API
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
  endDate: string; // YYYY-MM-DD (may be a different day from `date`)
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

/** The switcher prints the catalogue's own labels: Month · Week · Agenda. */
const VIEW_LABELS: Record<CalView, string> = {
  month: "cal.view.month",
  week: "cal.view.week",
  /* the mode key stays "list" (it is in the URL); what it is called is Agenda */
  list: "cal.view.agenda",
};

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/* One-letter mini-month headers, indexed by Date#getDay() (Sunday = 0). */
const MINI_WEEKDAYS = ["S", "M", "T", "W", "T", "F", "S"];
const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
/* Frost Console palette for the colour picker lives in
   components/EventColorPalette.tsx (EVENT_SWATCHES). */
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
 * How many cells the first row of a month is pushed right, measured from the
 * account's first day of week (0 = Sunday, 1 = Monday). `dayOfWeek` comes from
 * Date#getDay(), so the header and the lead are always derived the same way.
 */
function weekLead(dayOfWeek: number, firstDay: number): number {
  return (dayOfWeek - firstDay + 7) % 7;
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

/**
 * The agenda's window: a year either side of the viewed month, so the body is
 * one agenda that runs from the past into the future instead of a fortnight
 * cut off at the selected day. Anchored on `viewDate` (never on the selected
 * day): scrolling moves the active date, and that must not re-fetch — or
 * re-flow — the list under the reader.
 */
const AGENDA_PAST_MONTHS = 12;
const AGENDA_FUTURE_MONTHS = 12;

function agendaApiRange(view: Date): { from: string; to: string } {
  const y = view.getFullYear();
  const m = view.getMonth();
  return {
    from: new Date(y, m - AGENDA_PAST_MONTHS, 1).toISOString(),
    to: new Date(y, m + AGENDA_FUTURE_MONTHS + 1, 0, 23, 59, 59, 999).toISOString(),
  };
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

  /* Reminder/deadline: one instant. Never serialize an end, even when a stale
     end time/date is still sitting in the draft after a type switch. */
  if (draft.kind === "reminder" || draft.kind === "deadline") {
    return { startsAt: new Date(startMs).toISOString() };
  }

  const endDate = parseDateKey(draft.endDate || draft.date);
  if (!endDate) return null;

  if (draft.allDay) {
    /* Date-only span with the app's day-bound defaults: local midnight to
       local midnight. Same-day all-day keeps the old single-timestamp shape. */
    if (endDate.getTime() > date.getTime()) {
      return {
        startsAt: new Date(startMs).toISOString(),
        endsAt: new Date(
          endDate.getFullYear(),
          endDate.getMonth(),
          endDate.getDate(),
        ).toISOString(),
      };
    }
    return { startsAt: new Date(startMs).toISOString() };
  }

  if (!draft.endTime) {
    return { startsAt: new Date(startMs).toISOString() };
  }
  const endMins = hhmmToMinutes(draft.endTime);
  if (endMins === null) return null;
  let endMs = instantInZone(
    endDate.getFullYear(),
    endDate.getMonth(),
    endDate.getDate(),
    Math.floor(endMins / 60),
    endMins % 60,
    zone,
  );
  if (endMs <= startMs) {
    /* Same-day end-before-start keeps the old convenience sweep into the next
       day; an explicitly earlier END DATE is a real error. */
    if (endDate.getTime() === date.getTime()) endMs += 86_400_000;
    else return null;
  }
  return {
    startsAt: new Date(startMs).toISOString(),
    endsAt: new Date(endMs).toISOString(),
  };
}

/** Normalise a stored colour to #rrggbb so an alpha wash can be derived.
    Case-folded: the palette stores what the colour input gives it (lowercase)
    while an imported or agent-written event can carry "#FFFFFF", and the week
    panel's layer key compares the two — un-folded, a category never matched its
    own events, so it counted 0 and ticking it off hid nothing. */
function normalizeHex(color: string | null | undefined): string | null {
  const c = (color ?? "").trim().toLowerCase();
  if (/^#[0-9a-fA-F]{6}$/.test(c)) return c;
  if (/^#[0-9a-fA-F]{3}$/.test(c)) {
    return `#${c[1]}${c[1]}${c[2]}${c[2]}${c[3]}${c[3]}`;
  }
  if (/^#[0-9a-fA-F]{8}$/.test(c)) return c.slice(0, 7);
  return null;
}

/** A solid rail colour for the day-panel bar. */
function railColor(event: RecurringEventLike): string {
  const hex = normalizeHex(event.color);
  if (hex) return hex;
  if (event.kind === "reminder") return "#0f766e";
  /* Steel is an existing calendar token — the deadline chip stays in the
     reminder/event family without introducing a new colour. */
  if (event.kind === "deadline") return "#64748b";
  return "#0ea5e9";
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

/* first day of week — label + the page's own .ce-switch, one control.
   The hit area carries the padding so the 34x19 track keeps its look while
   the whole row is a comfortable target on a phone. */
.fc-weekstart-hit {
  display: inline-flex; align-items: center; gap: 8px;
  margin: 0 0 3px 0; padding: 3px 4px; border: 0; border-radius: 7px;
  background: none; color: var(--fc-ink-2); font: inherit; cursor: pointer;
  transition: background 0.16s ease;
}
.fc-weekstart-hit:hover { background: var(--fc-b); }
.fc-weekstart-hit:focus-visible { outline: 2px solid var(--fc-cyan); outline-offset: 1px; }
.fc-weekstart-lbl {
  font-family: var(--frost-mono); font-size: 9px; font-weight: 600;
  letter-spacing: 0.16em; text-transform: uppercase; color: var(--fc-ink-3);
}
.fc-weekstart-val {
  font-family: var(--frost-mono); font-size: 10px; font-weight: 600;
  letter-spacing: 0.12em; text-transform: uppercase; color: var(--fc-ink-2);
  min-width: 62px; text-align: left;
}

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

/* the week grid lives in calendar/week.tsx (WEEK_CSS) on the .cw- classes */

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
  /* week-start control keeps a 44px tap row while the track stays 34x19 */
  .fc-weekstart-hit { min-height: 44px; padding: 3px 6px; margin-bottom: 0; }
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
  /* touch floor on a phone: every control in the dial reaches 44px. The switch
     keeps its 22px track and grows through an invisible overlay instead, so its
     knob does not have to move. */
  .fc-ev-input, .fc-ev-pick, .fc-ev-btn { min-height: 44px; }
  .fc-ev-swatch { width: 44px; height: 44px; }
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
  const dayOf = (iso: string) =>
    (zone === BROWSER_ZONE ? isoToDateKey(iso) : dateKeyInZone(iso, zone)) ?? day;
  return {
    id: event.id,
    title: event.title,
    kind: event.kind ?? "event",
    date: day,
    endDate: event.endsAt ? dayOf(event.endsAt) : day,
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
    endDate: day,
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

/* ------------------------------------------------------------------ */
/* event dial — centre pop-up                                          */
/* ------------------------------------------------------------------ */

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


/* ------------------------------------------------------------------ */
/* page                                                                */
/* ------------------------------------------------------------------ */

export function CalendarPage() {
  const { t } = useI18n();
  const { user, updateProfile } = useAuth();
  /* First day of the calendar week comes from users.week_start (0 = Sunday,
     1 = Monday — the server default, so an answer without the field, or an
     older payload, still reads Monday-first). A flip paints immediately from
     this draft and the account value takes over once the PATCH resolves; a
     failed save drops the draft, which reverts the whole page at once. */
  const [weekStartDraft, setWeekStartDraft] = useState<0 | 1 | null>(null);
  const [weekStartError, setWeekStartError] = useState(false);
  const firstDay = weekStartDraft ?? (user?.weekStart === 0 ? 0 : 1);
  useEffect(() => {
    setWeekStartDraft(null);
  }, [user?.weekStart]);
  /* ---------- deep links: /calendar?date=YYYY-MM-DD&event=<uuid> ---------- */
  const [searchParams, setSearchParams] = useSearchParams();
  /* Link chips inside the editor navigate the SPA like CardPeek's do. */
  const navigate = useNavigate();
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
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedDay, setSelectedDay] = useState<string>(
    () => bootLink.day ?? dateKey(new Date()),
  );
  /* Agenda mode is one continuous scroll: a day picked in the strip / mini
     month / header has to be scrolled into the body, while a day the scroll
     itself reveals must not (or the body would chase its own tail). The jump
     carries a sequence so picking the same day twice still re-scrolls. */
  const [agendaJump, setAgendaJump] = useState<{ key: string; seq: number } | null>(null);
  const agendaJumpSeq = useRef(0);
  /** pending debounced ?date= write for a day the scroll revealed */
  const agendaUrlTimer = useRef<number | null>(null);
  const [draft, setDraft] = useState<EventDraft | null>(null);
  const [draftCtx, setDraftCtx] = useState<DraftContext | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  /* A linked reminder/deadline needs one extra confirmation: deleting its
     calendar row also clears the card field it mirrors. */
  const [deleteConfirm, setDeleteConfirm] = useState<{
    event: CalendarEvent;
    day: string;
  } | null>(null);
  /* Every fetch takes a ticket; only the newest ticket may write state. That
     is what keeps a month change from being answered with the previous
     month's rows — the old guard simply dropped the second request. */
  const loadSeq = useRef(0);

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
      const { from, to } = view === "list" ? agendaApiRange(viewDate) : monthApiRange(viewDate);
      const range = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
      const res = await api<unknown>(`/api/user/events?${range}`);
      // A newer load (another month) started while this one was open: its
      // window is the one on screen, so this answer is stale.
      if (seq !== loadSeq.current) return;
      setEvents(extractEvents(res));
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
  }, [view, viewDate]);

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
    // A pending scroll write must not land on top of a deliberate pick.
    if (agendaUrlTimer.current !== null) {
      window.clearTimeout(agendaUrlTimer.current);
      agendaUrlTimer.current = null;
    }
    setSelectedDay(key);
    // Any deliberate move dismisses a "link could not be found" notice.
    setLinkNotice(null);
    setDayParam(key);
  };

  /** Ask the agenda body to bring that day's section to the top. */
  const requestAgendaJump = (key: string) => {
    agendaJumpSeq.current += 1;
    setAgendaJump({ key, seq: agendaJumpSeq.current });
  };

  /** A pick made outside the agenda body (strip, mini month, header step). */
  const pickDayInAgenda = (key: string) => {
    selectDay(key);
    requestAgendaJump(key);
  };

  /**
   * The day the agenda scrolled onto IS the active date: the strip highlight
   * and every selectedDay-derived panel follow it at once. viewDate is
   * deliberately left alone — moving it here would re-fetch the window while
   * the reader is mid-scroll — and the URL write is debounced to the end of
   * the scroll, so a single flick never floods history or looks like a fresh
   * ?date= link to the effect that reframes the month.
   */
  const agendaScrollDay = useRef<string | null>(null);
  const selectDayFromAgendaScroll = (key: string) => {
    if (agendaScrollDay.current === key) return;
    agendaScrollDay.current = key;
    setLinkNotice(null);
    setSelectedDay((prev) => (prev === key ? prev : key));
    if (agendaUrlTimer.current !== null) window.clearTimeout(agendaUrlTimer.current);
    agendaUrlTimer.current = window.setTimeout(() => {
      agendaUrlTimer.current = null;
      setDayParam(key);
    }, 220);
  };

  /** The debounce above must not fire after the page is gone. */
  useEffect(
    () => () => {
      if (agendaUrlTimer.current !== null) window.clearTimeout(agendaUrlTimer.current);
    },
    [],
  );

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

  const todayKey = dateKey(new Date());

  /** Whole visible grid: always full weeks, out-of-month days kept quiet. */
  const cells = useMemo<{ key: string; day: number; out: boolean }[]>(() => {
    /* The board's first column is `firstDay` (users.week_start) and the
       weekday header is rendered from that same value, so the lead into the
       first row is measured from it too. A lead measured from the wrong day
       paints every first row one column off and numbers each row's week one
       week low — the header and the lead must never disagree. */
    const leadFirst = weekLead(lead, firstDay);
    const total = Math.ceil((leadFirst + days) / 7) * 7;
    const start = new Date(year, month, 1 - leadFirst);
    return Array.from({ length: total }, (_, i) => {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      return { key: dateKey(d), day: d.getDate(), out: d.getMonth() !== month };
    });
  }, [year, month, lead, days, firstDay]);

  /** The seven days of the week that holds the selected day. */
  const weekDays = useMemo(() => {
    const base = parseDateKey(selectedDay) ?? new Date();
    // Same first day as weekRawDays: the grid and the week's occurrence map
    // must share the week or the grid renders empty.
    const start = new Date(
      base.getFullYear(),
      base.getMonth(),
      base.getDate() - weekLead(base.getDay(), firstDay),
    );
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      return { date: d, key: dateKey(d) };
    });
  }, [selectedDay, firstDay]);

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

  const readout = useMemo(() => {
    if (view === "week" && weekDays.length === 7) {
      return `${weekDays[0].key} → ${weekDays[6].key}`;
    }
    return `${year}-${String(month + 1).padStart(2, "0")}`;
  }, [view, weekDays, year, month]);

  /** The selected day as a Date — the month rail prints its weekday and week number. */
  const selectedDate = useMemo(() => parseDateKey(selectedDay), [selectedDay]);

  /* ---------- navigation ---------- */

  const shiftMonth = (delta: number) => {
    const next = addMonths(viewDate, delta);
    setViewDate(next);
    const key = syncDayToMonth(next, selectedDay);
    setSelectedDay(key);
    // The day moved, so the URL follows it (replace: no history flood). This
    // also stops a refresh / back from snapping to a day we left behind.
    setDayParam(key);
    // In agenda mode the mini month is a navigator: recentring the window is
    // not enough, the active day has to be brought into the body as well.
    if (view === "list") requestAgendaJump(key);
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
    // The agenda opens on the active day, wherever the reader left it.
    if (next === "list") requestAgendaJump(selectedDay);
  };

  /**
   * The agenda's own arrows step the active day by a fortnight and scroll the
   * body there — the list itself is one continuous agenda, not a page of a
   * fortnight, so nothing is re-windowed or re-fetched.
   */
  const stepAgenda = (deltaDays: number) => {
    const base = parseDateKey(selectedDay) ?? new Date();
    const next = new Date(base.getFullYear(), base.getMonth(), base.getDate() + deltaDays);
    pickDayInAgenda(dateKey(next));
  };

  /** The mini month's arrows: move the active date a whole month, then scroll. */
  const stepAgendaMonth = (deltaMonths: number) => {
    const base = parseDateKey(selectedDay) ?? new Date();
    const day = Math.min(
      base.getDate(),
      new Date(base.getFullYear(), base.getMonth() + deltaMonths + 1, 0).getDate(),
    );
    pickDayInAgenda(
      dateKey(new Date(base.getFullYear(), base.getMonth() + deltaMonths, day)),
    );
  };

  const goToday = () => {
    const now = new Date();
    setViewDate(firstOfMonth(now));
    setSelectedDay(dateKey(now));
    setDayParam(dateKey(now));
    // The agenda may have been scrolled months away: bring today into view
    // once its window has loaded.
    if (view === "list") requestAgendaJump(dateKey(now));
  };

  /**
   * Flip the calendar's first day of week. The page repaints from the draft
   * immediately; the PATCH is what makes it survive a reload and another
   * device. A rejected save drops the draft and says so, so the switch never
   * claims a preference the account does not hold.
   */
  const toggleWeekStart = () => {
    const next: 0 | 1 = firstDay === 1 ? 0 : 1;
    setWeekStartDraft(next);
    setWeekStartError(false);
    updateProfile({ weekStart: next }).catch(() => {
      setWeekStartDraft(null);
      setWeekStartError(true);
    });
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
    const singleInstant = draft.kind === "reminder" || draft.kind === "deadline";
    if (
      !singleInstant &&
      !draft.allDay &&
      draft.endTime &&
      hhmmToMinutes(draft.endTime) === null
    ) {
      setFormError("End time must be in HH:MM format.");
      return;
    }
    if (!singleInstant && !parseDateKey(draft.endDate || draft.date)) {
      setFormError("End date must be a valid date.");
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

  /** Delete: single events get DELETE; series get the day excluded via PATCH.
   *  A card-linked reminder/deadline is always a real DELETE so the server can
   *  clear the card field the row mirrors. */
  const deleteEntry = async (ev: CalendarEvent, day: string) => {
    const linked =
      Boolean(ev.cardId) && (ev.kind === "reminder" || ev.kind === "deadline");
    if (!linked && ev.repeat && ev.repeat !== "none") {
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
      /* The server reports which card field the delete cleared, if any. */
      await api<EventDeleteResult>(`/api/user/events/${ev.id}`, { method: "DELETE" });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete the event.");
    }
  };

  /** The dialog's DELETE ghost: same semantics, keyed on the opened row.
   *  A card-linked reminder/deadline asks first, because its row is the card
   *  field's calendar mirror and deleting it clears that field too. */
  const deleteFromDraft = async () => {
    const ctx = draftCtx;
    if (!ctx?.event) return;
    const linked =
      Boolean(ctx.event.cardId) &&
      (ctx.event.kind === "reminder" || ctx.event.kind === "deadline");
    if (linked) {
      setDeleteConfirm({ event: ctx.event, day: ctx.day });
      closeDraft();
      return;
    }
    closeDraft();
    await deleteEntry(ctx.event, ctx.day);
  };

  /* ---------- month board model (02-calendar-month-board) ---------- */

  /** palette label behind a hex, so a chip can name its category */
  const categoryOf = (hex: string) =>
    palette.find((entry) => normalizeHex(entry.color) === normalizeHex(hex))?.label ?? "";

  /**
   * One day of the board: its calendar occurrences, sorted.
   * `source` lets the week grid pass its own occurrence list (a week reaches
   * into the neighbouring month, which `byDay` does not cover).
   */
  const itemsForDay = (key: string, source?: ExpandedOccurrence[]): CalDayItem[] => {
    const items: CalDayItem[] = [];
    for (const occ of source ?? byDay.get(key) ?? []) {
      const ev = occ.event as CalendarEvent;
      const color = railColor(ev);
      /* A category is a stored colour that matches a palette entry, never the
         fallback rail colour: railColor() returns #0ea5e9 for an untagged
         event, and when a palette entry happens to use that same hex the row
         was labelled with that tag while the editor (draft.color = null) showed
         no tag active. Untagged stays untagged here; the rail keeps its
         default tint. */
      const storedColor = normalizeHex(ev.color);
      const category = storedColor ? categoryOf(storedColor) : "";
      const allDay = Boolean(ev.allDay);
      /* The grid maths need minutes, so read the wall clock as HH:MM in the
         same zone every other calendar surface prints (the browser's own).
         Never re-parse a locale-formatted label: "12:00 PM" is not HH:MM, so
         hhmmToMinutes returned null and every timed block dropped out of the
         rail (one full-day FREE band, 0m booked). */
      const startClock = allDay || !ev.startsAt ? "" : timePart(ev.startsAt);
      const pointInTime = ev.kind === "reminder" || ev.kind === "deadline";
      /* Reminder/deadline rows store one instant; ignore any legacy end so no
         range, duration or booked minutes can be invented for them. */
      const endClock = pointInTime || allDay || !ev.endsAt ? "" : timePart(ev.endsAt);
      const startMin = startClock ? hhmmToMinutes(startClock) : null;
      const endMin = endClock ? hhmmToMinutes(endClock) : null;
      items.push({
        id: `ev-${ev.id}-${occ.dateKey}`,
        kind: ev.kind === "reminder" ? "reminder" : ev.kind === "deadline" ? "deadline" : "event",
        title: ev.title,
        color,
        category,
        allDay,
        time: startClock,
        end: endClock,
        startMin,
        endMin,
        dayKey: occ.dateKey,
        eventId: ev.id,
        /* the chip shows a dot + title only; the tooltip carries the rest */
        /* a timed event with no endsAt is "12:30", never "12:30 – All-day" */
        tooltip: `${allDay ? t("cal.month.allDay") : endClock ? `${startClock} – ${endClock}` : startClock} · ${ev.title}${
          category ? ` (${category})` : ""
        }`,
      });
    }
    const rank = (item: CalDayItem) => (item.allDay ? -1 : (item.startMin ?? 0));
    return items.sort((a, b) => rank(a) - rank(b));
  };

  const boardDays: CalDay[] = cells.map((cell) => {
    const date = parseDateKey(cell.key);
    const dayOfWeek = date ? date.getDay() : 1;
    return {
      key: cell.key,
      dateNumber: cell.day,
      out: cell.out,
      weekend: dayOfWeek === 0 || dayOfWeek === 6,
      isoWeek: date ? weekNumber(date) : 0,
      monthShort:
        cell.day === 1 && date ? MONTH_NAMES[date.getMonth()].slice(0, 3).toUpperCase() : "",
      items: itemsForDay(cell.key),
    };
  });

  /* ---------- week grid model (03-calendar-week-grid) ---------- */

  /**
   * Working layers the left column can switch off. The key is the normalised
   * hex of the palette entry, so an event keeps its layer across renames.
   */
  const [hiddenLayers, setHiddenLayers] = useState<string[]>([]);
  const layerKeyOf = (hex: string) => normalizeHex(hex) || "custom";

  /** Click-through coordinates the week item type deliberately does not carry. */
  const weekRowIndex = new Map<string, { eventId?: string | number; dayKey: string }>();

  /**
   * Full weekday names in column order, and the mini-month's one-letter row.
   * The board header, the week grid's column labels and both mini months all
   * start on the account's first day, so a flipped setting moves them together
   * with the day cells.
   */
  const weekDayLabels = Array.from({ length: 7 }, (_, i) => WEEKDAYS[(firstDay + i) % 7]);
  const miniWeekdayLabels = Array.from({ length: 7 }, (_, i) => MINI_WEEKDAYS[(firstDay + i) % 7]);

  const weekRawDays = (() => {
    const base = parseDateKey(selectedDay) ?? new Date();
    const start = new Date(
      base.getFullYear(),
      base.getMonth(),
      base.getDate() - weekLead(base.getDay(), firstDay),
    );
    return Array.from({ length: 7 }, (_, i) => {
      const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      const key = dateKey(date);
      return {
        date,
        key,
        /* the week grid reads occurrences, not byDay: neighbours are not in byDay */
        items: itemsForDay(key, weekOccurrences.get(key) ?? []),
      };
    });
  })();

  const weekFilters: CalWeekFilter[] = palette.map((entry) => {
    const key = layerKeyOf(entry.color);
    return {
      id: key,
      label: entry.label,
      color: entry.color,
      count: weekRawDays.reduce(
        (n, day) =>
          n + day.items.filter((item) => layerKeyOf(item.color) === key).length,
        0,
      ),
      on: !hiddenLayers.includes(key),
    };
  });

  const weekGridDays: CalWeekDay[] = weekRawDays.map((day) => ({
    key: day.key,
    dateNumber: day.date.getDate(),
    monthShort: MONTH_NAMES[day.date.getMonth()].slice(0, 3).toUpperCase(),
    out: day.date.getMonth() !== month,
    weekend: day.date.getDay() === 0 || day.date.getDay() === 6,
    today: day.key === todayKey,
    selected: day.key === selectedDay,
    items: day.items
      /* The week model is the three calendar kinds only. CalDayItem still
         carries the legacy "task" variant (views.tsx, untouched here) and
         nothing produces it since the mirror was retired, so narrow it away
         before the CalWeekItem map. The week helpers skip the drawing span of
         reminders/deadlines when computing booked minutes and free windows:
         a point in time books no time. */
      .filter(
        (item): item is CalDayItem & { kind: "event" | "reminder" | "deadline" } =>
          item.kind !== "task",
      )
      .filter((item) => !hiddenLayers.includes(layerKeyOf(item.color)))
      .map((item) => {
        weekRowIndex.set(item.id, { eventId: item.eventId, dayKey: item.dayKey });
        const row: CalWeekItem = {
          id: item.id,
          title: item.title,
          color: item.color,
          category: item.category,
          kind: item.kind,
          allDay: item.allDay,
          time: item.time,
          end: item.end,
          startMin: item.startMin,
          endMin: item.endMin,
          tooltip: item.tooltip,
        };
        return row;
      }),
  }));

  const weekFigures = weekStats(weekGridDays, weekDayLabels, firstDay);

  /**
   * The new copy the redesign adds. The rest of the page keeps its translated
   * keys; these lines belong to the week workspace and are carried here the way
   * the editor's own labels are.
   */
  const weekLabels = {
    layers: t("cal.week.categories"),
    layersHint: t("cal.week.categoriesHint"),
    load: "This week",
    booked: "Booked",
    freeBlocks: "Free blocks",
    busiest: "Busiest day",
    freeWindows: "Free windows",
    emptyFree: "No window of 45m or more left this week",
    upNext: "Up next",
    emptyUpNext: "Nothing else scheduled",
    emptyWeek: "Nothing scheduled this week",
    allDay: t("cal.month.allDay"),
    now: t("cal.day.now"),
  };

  const weekRangeTitle = `${weekGridDays[0].dateNumber} ${weekGridDays[0].monthShort} – ${
    weekGridDays[6].dateNumber
  } ${weekGridDays[6].monthShort} ${weekRawDays[6].date.getFullYear()}`;

  const weekSubLine = `Week ${weekNumber(weekRawDays[0].date)} · ${weekFigures.count} ${
    weekFigures.count === 1 ? "event" : "events"
  } · ${spanLabel(weekFigures.bookedMin)} booked`;

  const weekLoadRows = [
    { label: weekLabels.booked, value: spanLabel(weekFigures.bookedMin) },
    { label: weekLabels.freeBlocks, value: String(weekFigures.freeBlocks) },
    { label: weekLabels.busiest, value: weekFigures.busiestDow || "—" },
  ];

  const weekMiniDays: CalMiniDay[] = cells.map((cell) => ({
    key: cell.key,
    dateNumber: cell.day,
    out: cell.out,
    today: cell.key === todayKey,
    selected: cell.key === selectedDay,
    hasItems: (byDay.get(cell.key)?.length ?? 0) > 0,
  }));

  /* ---------- agenda model (04-calendar-agenda) ---------- */

  /** Days in the date strip. The body is no longer windowed by this. */
  const AGENDA_SPAN = 14;

  /**
   * The strip starts on the first day of the selected day's week (the same
   * week start the week grid and the month board use) and runs 14 days, so a
   * click inside the strip never reflows the strip under the pointer.
   */
  const agendaWindowStart = (() => {
    const base = parseDateKey(selectedDay) ?? new Date();
    return new Date(
      base.getFullYear(),
      base.getMonth(),
      base.getDate() - weekLead(base.getDay(), firstDay),
    );
  })();

  /**
   * Occurrences for the whole agenda — a year either side of the viewed month.
   * Deliberately keyed on the VIEWED month, not the selected day: scrolling
   * moves the active date, and rebuilding this from it would re-window the
   * list under the reader (and re-fetch on every section crossed).
   */
  const agendaOccurrences = useMemo(() => {
    const map = new Map<string, ExpandedOccurrence[]>();
    const first = new Date(year, month - AGENDA_PAST_MONTHS, 1);
    const last = new Date(year, month + AGENDA_FUTURE_MONTHS, 1);
    for (let i = 0; ; i += 1) {
      const cursor = new Date(first.getFullYear(), first.getMonth() + i, 1);
      if (cursor.getTime() > last.getTime()) break;
      expandEventsByDay(events, cursor.getFullYear(), cursor.getMonth()).forEach((list, key) => {
        map.set(key, list);
      });
    }
    return map;
  }, [events, year, month]);

  const agendaDays: CalAgendaDay[] = Array.from({ length: AGENDA_SPAN }, (_, i) => {
    const date = new Date(
      agendaWindowStart.getFullYear(),
      agendaWindowStart.getMonth(),
      agendaWindowStart.getDate() + i,
    );
    const key = dateKey(date);
    const items = itemsForDay(key, agendaOccurrences.get(key) ?? []);
    return {
      key,
      dateNumber: date.getDate(),
      dow: WEEKDAYS[date.getDay()].slice(0, 3).toUpperCase(),
      monthShort: MONTH_NAMES[date.getMonth()].slice(0, 3).toUpperCase(),
      today: key === todayKey,
      selected: key === selectedDay,
      dots: items.slice(0, 3).map((item) => item.color),
      count: items.length,
    };
  });

  /**
   * "WED 28 OCT · 2 events" — one group per day that has something on it,
   * past and future alike, in order. This is the one whole agenda the reader
   * scrolls; it carries no cutoff at the selected day.
   */
  const agendaGroups = useMemo<CalAgendaGroup[]>(() => {
    const groups: CalAgendaGroup[] = [];
    for (const key of Array.from(agendaOccurrences.keys()).sort()) {
      const date = parseDateKey(key);
      if (!date) continue;
      const items = itemsForDay(key, agendaOccurrences.get(key) ?? []);
      if (items.length === 0) continue;
      const rows: CalAgendaRow[] = items.map((item) => {
        const spanMin =
          !item.allDay && item.startMin !== null && item.endMin !== null
            ? Math.max(0, item.endMin - item.startMin)
            : 0;
        const range = item.allDay
          ? ""
          : [item.end ? `${item.time} – ${item.end}` : item.time, spanMin ? spanLabel(spanMin) : ""]
              .filter(Boolean)
              .join(" · ");
        return {
          id: item.id,
          time: item.allDay ? "ALL" : item.time,
          title: item.title,
          color: item.color,
          meta: item.allDay ? t("cal.month.allDay") : range,
          category: item.category,
          /* only the retired task mirror used this flag; every row is a real
             calendar row now, so it never marks a read-only nudge again */
          reminder: false,
          item,
        };
      });
      groups.push({
        key,
        weekday: WEEKDAYS[date.getDay()].slice(0, 3).toUpperCase(),
        dateLabel: `${date.getDate()} ${MONTH_NAMES[date.getMonth()].slice(0, 3).toUpperCase()}`,
        today: key === todayKey,
        countLabel: `${items.length} ${items.length === 1 ? "event" : "events"}`,
        rows,
      });
    }
    return groups;
    // itemsForDay reads the palette (category labels) and t (all-day word)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agendaOccurrences, palette, t, todayKey]);

  const agendaReadout = `${agendaDays[0].key} → ${agendaDays[AGENDA_SPAN - 1].key}`;

  /**
   * The mini month is the agenda's right-hand panel, so it shows the month the
   * ACTIVE date lives in and marks the active day. Scrolling across a month
   * boundary moves it; the arrows walk the active date a month at a time
   * (`stepAgendaMonth`), never the loaded window.
   */
  const agendaMini = useMemo(() => {
    const base = selectedDate ?? viewDate;
    const y = base.getFullYear();
    const m = base.getMonth();
    const leadFirst = weekLead(new Date(y, m, 1).getDay(), firstDay);
    const total = Math.ceil((leadFirst + new Date(y, m + 1, 0).getDate()) / 7) * 7;
    const start = new Date(y, m, 1 - leadFirst);
    const miniDays: CalMiniDay[] = Array.from({ length: total }, (_, i) => {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      const key = dateKey(d);
      return {
        key,
        dateNumber: d.getDate(),
        out: d.getMonth() !== m,
        today: key === todayKey,
        selected: key === selectedDay,
        hasItems: (agendaOccurrences.get(key)?.length ?? 0) > 0,
      };
    });
    return { label: `${MONTH_NAMES[m]} ${y}`, days: miniDays };
  }, [selectedDate, selectedDay, todayKey, agendaOccurrences, viewDate, firstDay]);

  const agendaLabels = {
    agenda: "Agenda",
    strip: "Date strip",
    emptyTitle: t("cal.month.emptyDay"),
    emptyBody: "No events in this agenda.",
    prev: "Previous 14 days",
    next: "Next 14 days",
  };

  const toggleLayer = (id: string) =>
    setHiddenLayers((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
    );

  /** The rail under the week grid: today's load, free windows, up next. */
  const railItems = itemsForDay(selectedDay);
  const railBooked = railItems.reduce(
    (sum, item) =>
      item.allDay || item.startMin === null
        ? sum
        : sum + Math.max(0, (item.endMin ?? item.startMin) - item.startMin),
    0,
  );
  const nowDate = new Date();
  const railModel: CalRailModel = {
    items: railItems,
    nowMin:
      selectedDay === todayKey ? nowDate.getHours() * 60 + nowDate.getMinutes() : null,
    dowLabel: selectedDate ? WEEKDAYS[selectedDate.getDay()].toUpperCase() : "",
    dayLabel: selectedDate ? String(selectedDate.getDate()) : "--",
    monthLabel: selectedDate
      ? `${MONTH_NAMES[selectedDate.getMonth()]} ${selectedDate.getFullYear()}`
      : "",
    weekLabel: selectedDate ? t("cal.month.week", { n: weekNumber(selectedDate) }) : "",
    meta: railItems.length
      ? `${railItems.length === 1 ? t("cal.month.dayEventsOne") : t("cal.month.dayEvents", { count: railItems.length })} · ${spanLabel(railBooked)}`
      : t("cal.month.emptyDay"),
  };

  /* the month's own numbers: real occurrences, real minutes — nothing invented */
  const monthBooked = boardDays.reduce(
    (sum, day) =>
      sum +
      day.items.reduce(
        (inner, item) =>
          item.allDay || item.startMin === null
            ? inner
            : inner + Math.max(0, (item.endMin ?? item.startMin) - item.startMin),
        0,
      ),
    0,
  );
  const monthTotal = boardDays.reduce((sum, day) => sum + day.items.length, 0);
  const boardSubLine = `${railModel.weekLabel} · ${
    monthTotal === 1 ? t("cal.month.eventsThisMonthOne") : t("cal.month.eventsThisMonth", { count: monthTotal })
  } · ${t("cal.month.booked", { label: spanLabel(monthBooked) })}`;

  /**
   * The next three events after now, read once and printed twice: "Coming up"
   * in the month rail and "Up next" in the week rail.
   */
  const nextEvents = useMemo(() => {
    const now = Date.now();
    return events
      .filter((ev) => {
        const at = new Date(ev.startsAt).getTime();
        return Number.isFinite(at) && at >= now;
      })
      .sort((a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime())
      .slice(0, 3)
      .map((ev) => {
        const date = new Date(ev.startsAt);
        return {
          id: String(ev.id),
          title: ev.title,
          color: railColor(ev),
          kind: ev.kind ?? "event",
          dow: WEEKDAYS[date.getDay()],
          time: ev.allDay ? t("cal.month.allDay") : timePart(ev.startsAt),
        };
      });
  }, [events, t]);

  const comingUp = useMemo(
    () =>
      nextEvents.map((row) => ({
        id: row.id,
        title: row.title,
        color: row.color,
        kind: row.kind,
        when: `${row.dow} ${row.time}`,
      })),
    [nextEvents],
  );

  const weekUpNext: CalWeekUpNext[] = nextEvents.map((row) => ({
    id: row.id,
    title: row.title,
    color: row.color,
    kind: row.kind,
    dow: row.dow.slice(0, 3).toUpperCase(),
    time: row.time,
  }));

  const editorLabels: CalEditorLabels = {
    newTitle: t("cal.editor.newTitle"),
    editTitle: t("cal.editor.editTitle"),
    titlePlaceholder: t("cal.editor.titlePlaceholder"),
    allDay: t("cal.editor.allDay"),
    allDayOff: t("cal.editor.allDayOff"),
    allDayOn: t("cal.editor.allDayOn"),
    date: t("cal.editor.date"),
    startDate: t("cal.editor.startDate"),
    endDate: t("cal.editor.endDate"),
    start: t("cal.editor.start"),
    end: t("cal.editor.end"),
    notes: t("cal.editor.notes"),
    notesPlaceholder: t("cal.editor.notesPlaceholder"),
    moreTitle: t("cal.editor.moreTitle"),
    type: t("cal.editor.type"),
    typeEvent: t("cal.editor.typeEvent"),
    typeReminder: t("cal.editor.typeReminder"),
    typeDeadline: t("cal.editor.typeDeadline"),
    repeat: t("cal.editor.repeat"),
    repeatNone: t("cal.editor.repeatNone"),
    repeatDaily: t("cal.editor.repeatDaily"),
    repeatWeekly: t("cal.editor.repeatWeekly"),
    repeatMonthly: t("cal.editor.repeatMonthly"),
    repeatYearly: t("cal.editor.repeatYearly"),
    repeatUntil: t("cal.editor.repeatUntil"),
    timezone: t("cal.editor.timezone"),
    save: t("cal.editor.save"),
    saving: t("common.saving"),
    cancel: t("common.cancel"),
    del: t("common.delete"),
    close: t("cal.editor.close"),
  };

  const tagsLabels: EventTagsLabels = {
    tags: t("cal.editor.tags"),
    tagManage: t("cal.editor.tagManage"),
    tagNew: t("cal.editor.tagNew"),
    tagName: t("cal.editor.tagName"),
    tagColour: t("cal.editor.tagColour"),
    tagQuick: t("cal.editor.tagQuick"),
    tagNote: t("cal.editor.tagNote"),
    tagHint: t("cal.editor.tagHint"),
    tagSave: t("cal.editor.tagSave"),
    tagDelete: t("cal.editor.tagDelete"),
    tagDeleteAsk: t("cal.editor.tagDeleteAsk"),
    tagNameRequired: t("cal.editor.tagNameRequired"),
    tagNameTaken: t("cal.editor.tagNameTaken"),
    tagSaveFailed: t("cal.editor.tagSaveFailed"),
    cancel: t("common.cancel"),
  };

  /* the head strip of the editor: date · times · duration */
  const editorDraftDate = draft ? parseDateKey(draft.date) : null;
  const editorEndDate = draft ? parseDateKey(draft.endDate || draft.date) : null;
  const editorSingleInstant =
    draft?.kind === "reminder" || draft?.kind === "deadline";
  const editorTimes = draft ? draftToTimes(draft) : null;
  const editorDuration =
    editorTimes?.endsAt
      ? (() => {
          const from = Date.parse(editorTimes.startsAt);
          const to = Date.parse(editorTimes.endsAt);
          const mins = Math.round((to - from) / 60_000);
          return Number.isFinite(mins) && mins > 0 ? spanLabel(mins) : "";
        })()
      : "";
  const editorDayLabel = (date: Date | null, fallback: string) =>
    date
      ? date.toLocaleDateString(undefined, {
          weekday: "short",
          day: "numeric",
          month: "short",
        })
      : fallback;
  const editorSummary = draft
    ? (() => {
        const startDay = editorDayLabel(editorDraftDate, draft.date);
        if (draft.allDay) {
          const spansDay =
            editorEndDate && editorDraftDate && editorEndDate.getTime() > editorDraftDate.getTime();
          return [
            startDay,
            spansDay ? `→ ${editorDayLabel(editorEndDate, draft.endDate)}` : "",
            t("cal.month.allDay"),
          ]
            .filter(Boolean)
            .join(" · ");
        }
        if (editorSingleInstant) {
          return [startDay, draft.time].filter(Boolean).join(" · ");
        }
        if (!draft.time) return startDay;
        const sameDay =
          !editorEndDate ||
          !editorDraftDate ||
          editorEndDate.getTime() === editorDraftDate.getTime();
        if (sameDay) {
          return [
            startDay,
            `${draft.time}${draft.endTime ? `–${draft.endTime}` : ""}`,
            editorDuration,
          ]
            .filter(Boolean)
            .join(" · ");
        }
        return [
          `${startDay} ${draft.time}`.trim(),
          draft.endTime
            ? `→ ${editorDayLabel(editorEndDate, draft.endDate)} ${draft.endTime}`
            : "",
          editorDuration,
        ]
          .filter(Boolean)
          .join(" · ");
      })()
    : "";
  /* "WEEK 44" plus a relative day when the catalogue has one. Only today and
     tomorrow exist across the 15 locales, so anything further out keeps the
     bare week number rather than inventing an "in N days" phrase. */
  const editorRelativeDay = (() => {
    if (!editorDraftDate) return "";
    const today = new Date();
    const midnight = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const days = Math.round((editorDraftDate.getTime() - midnight.getTime()) / 86_400_000);
    if (days === 0) return t("cockpit.today");
    if (days === 1) return t("cockpit.tomorrow");
    return "";
  })();
  const editorDateHint = editorDraftDate
    ? [t("cal.month.week", { n: weekNumber(editorDraftDate) }), editorRelativeDay]
        .filter(Boolean)
        .join(" · ")
        .toUpperCase()
    : "";

  const editorRepeatSummary =
    draft && draft.repeat !== "none"
      ? `${
          draft.repeat === "monthly-weekday"
            ? `Monthly · ${OCCURRENCE_ORDINALS.find(
                (o) => o.value === (draft.repeatOccurrence ?? 1),
              )?.label ?? "1st"} ${OCCURRENCE_WEEKDAYS[draft.repeatWeekday ?? 0]}`
            : editorLabels[
                draft.repeat === "daily"
                  ? "repeatDaily"
                  : draft.repeat === "weekly"
                    ? "repeatWeekly"
                    : draft.repeat === "yearly"
                      ? "repeatYearly"
                      : "repeatMonthly"
              ]
        }${draft.repeatUntil ? ` · ${t("cal.editor.repeatUntil")} ${draft.repeatUntil}` : ""}`
      : "";


  /* In agenda mode the title follows the active date (the scroll moves it);
     month and week keep framing the viewed month exactly as before. */
  const titleDate = view === "list" ? (selectedDate ?? viewDate) : viewDate;
  const monthLabel = `${MONTH_NAMES[titleDate.getMonth()]} ${titleDate.getFullYear()}`;

  return (
    <div className="fc-page">
      <style>{PAGE_CSS}</style>
      {/* the month board + shared editor carry their own scoped sheet */}
      <style>{CAL_CSS}</style>
      {/* the week workspace adds its own, on the same scoped tokens */}
      <style>{WEEK_CSS}</style>
      {/* the agenda reuses those tokens with its own .ca- block */}
      <style>{AGENDA_CSS}</style>

      <header className="fc-head">
        <div className="fc-head-main">
          <div className="fc-titleblock">
            <span className="fc-caps">Chronology</span>
            <h1 className="fc-title">{monthLabel}</h1>
          </div>
          <div className="fc-stepper">
            <button
              type="button"
              className="fc-step-btn"
              onClick={() =>
                view === "week" ? shiftWeek(-1) : view === "list" ? stepAgenda(-AGENDA_SPAN) : shiftMonth(-1)
              }
              aria-label={
                view === "week" ? "Previous week" : view === "list" ? "Previous 14 days" : "Previous month"
              }
            >
              <svg width="8" height="12" viewBox="0 0 8 12" aria-hidden="true" focusable="false">
                <path d="M6.5 1L1.5 6l5 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
              </svg>
            </button>
            <span className="fc-readout" aria-live="polite">
              {view === "list" ? agendaReadout : readout}
            </span>
            <button
              type="button"
              className="fc-step-btn"
              onClick={() =>
                view === "week" ? shiftWeek(1) : view === "list" ? stepAgenda(AGENDA_SPAN) : shiftMonth(1)
              }
              aria-label={
                view === "week" ? "Next week" : view === "list" ? "Next 14 days" : "Next month"
              }
            >
              <svg width="8" height="12" viewBox="0 0 8 12" aria-hidden="true" focusable="false">
                <path d="M1.5 1l5 5-5 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
              </svg>
            </button>
          </div>
          {/* First day of week lives here, in the calendar itself, not in
              Settings: flipping it re-lays the month grid, the week grid and
              the agenda from the same `firstDay`. */}
          <button
            type="button"
            role="switch"
            aria-checked={firstDay === 0}
            aria-label={`${t("cal.weekStart.label")}: ${
              firstDay === 0 ? t("cal.weekStart.sunday") : t("cal.weekStart.monday")
            }`}
            className="fc-weekstart-hit"
            onClick={toggleWeekStart}
          >
            <span className="fc-weekstart-lbl">{t("cal.weekStart.label")}</span>
            <span className={`ce-switch${firstDay === 0 ? " on" : ""}`} aria-hidden="true">
              <i />
            </span>
            <span className="fc-weekstart-val">
              {firstDay === 0 ? t("cal.weekStart.sunday") : t("cal.weekStart.monday")}
            </span>
          </button>
        </div>

        <div className="fc-head-actions">
          <div className="fc-segmented" role="radiogroup" aria-label="Chronology view">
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
                {t(VIEW_LABELS[option])}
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

      {weekStartError && (
        <p className="fc-link-note" role="alert">
          {t("cal.weekStart.failed")}
        </p>
      )}

      {linkNotice && (
        <p className="fc-link-note" role="status">
          {linkNotice}
        </p>
      )}

      {loading && events.length === 0 ? (
        <p className="muted">Loading calendar…</p>
      ) : view === "month" ? (
        /* month board — its own panel + day rail, so it owns the body */
        <div className="fc-body cv-wrap">
          <CalMonthBoard
            monthName={MONTH_NAMES[month]}
            year={year}
            subLine={boardSubLine}
            weekdays={weekDayLabels}
            weekHeadLabel={t("cal.month.weekShort")}
            days={boardDays}
            selectedKey={selectedDay}
            todayKey={todayKey}
            legend={palette.map((entry) => ({ label: entry.label, color: entry.color }))}
            allDayLabel={t("cal.month.allDay")}
            rail={railModel}
            comingUp={comingUp}
            comingUpLabel={t("cal.day.comingUp")}
            emptyDayHint={t("cal.day.emptyDay")}
            moreLabel={(hidden) =>
              hidden === 1 ? t("cal.month.moreOne") : t("cal.month.more", { count: hidden })
            }
            freeLabel={(minutes) => t("cal.day.free", { label: spanLabel(minutes) })}
            nowLabel={(time) => `${t("cal.day.now")} ${time}`}
            onPrev={() => shiftMonth(-1)}
            onNext={() => shiftMonth(1)}
            onSelectDay={selectDay}
            onOpenItem={(item) => {
              const event = events.find((ev) => ev.id === item.eventId);
              if (event) openEventFromCell(event, item.dayKey);
              else selectDay(item.dayKey);
            }}
          />
        </div>
      ) : view === "week" ? (
        /* week grid — its own three-column workspace, so it owns the body */
        <div className="fc-body cv-wrap">
          <CalWeekGrid
            rangeTitle={weekRangeTitle}
            subLine={weekSubLine}
            dows={weekDayLabels}
            days={weekGridDays}
            miniMonthLabel={`${MONTH_NAMES[month]} ${year}`}
            miniWeekdays={miniWeekdayLabels}
            miniDays={weekMiniDays}
            layersLabel={weekLabels.layers}
            layersHint={weekLabels.layersHint}
            filters={weekFilters}
            onToggleFilter={toggleLayer}
            onMiniPrev={() => shiftMonth(-1)}
            onMiniNext={() => shiftMonth(1)}
            onMiniPick={selectDay}
            loadLabel={weekLabels.load}
            loadRows={weekLoadRows}
            loadPct={weekFigures.loadPct}
            loadHint={`${weekFigures.loadPct}% of working hours`}
            freeWindowsLabel={weekLabels.freeWindows}
            freeWindows={weekFigures.freeWindows}
            emptyFreeLabel={weekLabels.emptyFree}
            upNextLabel={weekLabels.upNext}
            upNext={weekUpNext}
            emptyUpNextLabel={weekLabels.emptyUpNext}
            onOpenUpNext={(id) => {
              const event = events.find((ev) => String(ev.id) === id);
              if (!event) return;
              /* the rail row can sit in another week — open it on its own day */
              openEventFromCell(event, isoToDateKey(event.startsAt) ?? selectedDay);
            }}
            emptyWeekLabel={weekLabels.emptyWeek}
            allDayLabel={weekLabels.allDay}
            nowLabel={weekLabels.now}
            onPrevWeek={() => shiftWeek(-1)}
            onNextWeek={() => shiftWeek(1)}
            onSelectDay={selectDay}
            onOpenItem={(item) => {
              const row = weekRowIndex.get(item.id);
              const eventId = row?.eventId;
              const event =
                eventId === undefined ? undefined : events.find((ev) => ev.id === eventId);
              if (event) openEventFromCell(event, row?.dayKey ?? selectedDay);
              else if (row) selectDay(row.dayKey);
            }}
          />
        </div>
      ) : (
        /* agenda — a fortnight of days, grouped, with its own quick-add rail */
        <div className="fc-body cv-wrap">
          <CalAgenda
            days={agendaDays}
            groups={agendaGroups}
            labels={agendaLabels}
            jumpTo={agendaJump}
            onVisibleDay={selectDayFromAgendaScroll}
            miniMonthLabel={agendaMini.label}
            miniWeekdays={miniWeekdayLabels}
            miniDays={agendaMini.days}
            onMiniPrev={() => stepAgendaMonth(-1)}
            onMiniNext={() => stepAgendaMonth(1)}
            onMiniPick={pickDayInAgenda}
            onPickDay={pickDayInAgenda}
            onPrev={() => stepAgenda(-AGENDA_SPAN)}
            onNext={() => stepAgenda(AGENDA_SPAN)}
            onOpenItem={(item) => {
              const event = events.find((ev) => ev.id === item.eventId);
              if (event) openEventFromCell(event, item.dayKey);
              else selectDay(item.dayKey);
            }}
          />
        </div>
      )}

      {draft && (
        <CalEditor
          open
          /* one editor, two presentations: the week workspace slides it in from
             the right, the month grid keeps the centred dial. Phones collapse
             both to the same full-screen sheet in the shared stylesheet. */
          presentation={view === "week" ? "drawer" : "dialog"}
          mode={draftCtx?.event ? "edit" : "create"}
          draft={draft}
          tags={
            <EventTagsField
              entries={palette}
              value={draft.color}
              onChange={(color) => setDraft((prev) => (prev ? { ...prev, color } : prev))}
              onAdd={addColorEntry}
              onRename={renameColorEntry}
              onRecolor={recolorColorEntry}
              onDelete={deleteColorEntry}
              labels={tagsLabels}
            />
          }
          /* stage 13c — Relations attach to the event (not to a draft), so the
             section only exists once the row does. It sits directly above the
             notes field, matching r2-eventpopup-links-desktop.png. */
          links={
            draftCtx?.event ? (
              <LinksSection
                type="event"
                /* CalendarEvent.id is widened to `string | number` by the
                   recurrence shape; stringify at this boundary — the links
                   endpoint addresses rows by id string, same convention as
                   `String(ev.id)` above. */
                id={String(draftCtx.event.id)}
                onOpen={(href) => {
                  closeDraft();
                  navigate(href);
                }}
                hint={t("links.hintTwoWay")}
              />
            ) : undefined
          }
          timezoneHint={`${safeZone(draft.timezone)} · ${zoneOffsetLabel(safeZone(draft.timezone))}`}
          summary={editorSummary}
          dateHint={editorDateHint}
          durationLabel={editorDuration}
          repeatSummary={editorRepeatSummary}
          zones={supportedZones()}
          labels={editorLabels}
          saving={saving}
          error={formError}
          onChange={(patchValue) => setDraft((prev) => (prev ? { ...prev, ...patchValue } : prev))}
          onSave={() => void submitDraft()}
          onDelete={draftCtx?.event ? () => void deleteFromDraft() : () => undefined}
          onClose={closeDraft}
        />
      )}

      {deleteConfirm ? (
        <ConfirmDialog
          title={t("cal.editor.deleteLinkedTitle")}
          message={t(
            deleteConfirm.event.kind === "deadline"
              ? "cal.editor.deleteLinkedDeadline"
              : "cal.editor.deleteLinkedReminder",
            { title: deleteConfirm.event.title },
          )}
          confirmLabel={t("common.delete")}
          onConfirm={() => {
            const pending = deleteConfirm;
            setDeleteConfirm(null);
            void deleteEntry(pending.event, pending.day);
          }}
          onCancel={() => setDeleteConfirm(null)}
        />
      ) : null}
    </div>
  );
}
