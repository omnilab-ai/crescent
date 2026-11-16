/**
 * Calendar WEEK view — the seven-column hour grid (03-calendar-week-grid).
 *
 * A presentation component: every string arrives as a prop from the page, and
 * the only clock it reads is `new Date()` for the "now" rule. The aggregates the
 * right rail prints (booked minutes, free windows, busiest day, load) are pure
 * helpers exported below so the page can print the same numbers in its header
 * instead of a second, drifting implementation.
 *
 * Geometry follows the mockup: hour lines are dashed rules at percentage
 * offsets, blocks are absolutely positioned inside their day column, and blocks
 * shorter than 40 minutes collapse to a title-only sliver.
 */
import type { CSSProperties } from "react";
import { BellIcon } from "../../components/BellIcon";
import { spanLabel } from "./views";

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Working hours used by the load percentage and the free-window list. */
const WORK_START = 9 * 60;
const WORK_END = 18 * 60;
/** A gap shorter than this is not offered as a free window. */
const MIN_GAP = 45;
/** Blocks below this length drop their time line and render as a sliver. */
const COLLAPSE_MIN = 40;

export interface CalWeekItem {
  id: string;
  title: string;
  color: string;
  category: string;
  kind: "event" | "reminder" | "deadline";
  allDay: boolean;
  time: string;
  end: string;
  startMin: number | null;
  endMin: number | null;
  tooltip: string;
}

export interface CalWeekDay {
  key: string;
  dateNumber: number;
  monthShort: string;
  out: boolean;
  weekend: boolean;
  today: boolean;
  selected: boolean;
  items: CalWeekItem[];
}

export interface CalMiniDay {
  key: string;
  dateNumber: number;
  out: boolean;
  today: boolean;
  selected: boolean;
  hasItems: boolean;
}

export interface CalWeekFilter {
  id: string;
  label: string;
  color: string;
  count: number;
  on: boolean;
}

export interface CalWeekFreeWindow {
  key: string;
  label: string;
  span: string;
}

/** One row of the rail's "Up next": the next events after now. */
export interface CalWeekUpNext {
  id: string;
  title: string;
  color: string;
  /** reminders carry the bell; events and deadlines do not */
  kind: "event" | "reminder" | "deadline" | "task";
  /** "WED" — the weekday the row lands on */
  dow: string;
  /** "09:00", or the all-day word */
  time: string;
}

export interface CalWeekStats {
  count: number;
  bookedMin: number;
  freeBlocks: number;
  busiestDow: string;
  loadPct: number;
  freeWindows: CalWeekFreeWindow[];
}

export interface CalWeekGridProps {
  rangeTitle: string;
  subLine: string;
  dows: string[];
  days: CalWeekDay[];
  miniMonthLabel: string;
  miniWeekdays: string[];
  miniDays: CalMiniDay[];
  layersLabel: string;
  /** "Tick to show in the week" under the panel label. */
  layersHint: string;
  filters: CalWeekFilter[];
  onToggleFilter: (id: string) => void;
  onMiniPrev: () => void;
  onMiniNext: () => void;
  onMiniPick: (key: string) => void;
  loadLabel: string;
  loadRows: { label: string; value: string }[];
  loadPct: number;
  loadHint: string;
  freeWindowsLabel: string;
  freeWindows: CalWeekFreeWindow[];
  emptyFreeLabel: string;
  /** "Up next" — the next three events after now, under the free windows */
  upNextLabel: string;
  upNext: CalWeekUpNext[];
  emptyUpNextLabel: string;
  onOpenUpNext: (id: string) => void;
  emptyWeekLabel: string;
  allDayLabel: string;
  nowLabel: string;
  onPrevWeek: () => void;
  onNextWeek: () => void;
  onOpenItem: (item: CalWeekItem) => void;
  onSelectDay: (key: string) => void;
}

/* ------------------------------------------------------------------ */
/* pure helpers                                                        */
/* ------------------------------------------------------------------ */

/** A reminder/deadline is one instant; it must not add booked minutes or
 *  close a free window, even though the grid draws a small block for it. */
function isPointKind(item: CalWeekItem): boolean {
  return item.kind === "reminder" || item.kind === "deadline";
}

/** Minutes an item occupies; a missing end falls back to a 30-minute block. */
function spanOf(item: CalWeekItem): { start: number; end: number } | null {
  if (item.allDay || item.startMin === null) return null;
  const start = item.startMin;
  const end = item.endMin === null || item.endMin <= start ? start + 30 : item.endMin;
  return { start, end };
}

/**
 * The hours the grid draws: 08→20 by default, widened to cover the earliest and
 * latest timed item so an early or late event is never clipped out of the day.
 */
export function hourRange(days: CalWeekDay[]): { from: number; to: number } {
  let from = 8;
  let to = 20;
  for (const day of days) {
    for (const item of day.items) {
      const span = spanOf(item);
      if (!span) continue;
      const startHour = Math.floor(span.start / 60);
      const endHour = Math.ceil(span.end / 60);
      if (startHour < from) from = startHour;
      if (endHour > to) to = endHour;
    }
  }
  from = Math.max(0, Math.min(from, 23));
  to = Math.max(from + 1, Math.min(24, to));
  return { from, to };
}

/**
 * Side-by-side lanes for overlapping events. Items are sorted by start, grouped
 * into clusters of mutual overlap, and each cluster's members are placed in the
 * first lane whose last block already ended. Every member carries the cluster's
 * lane count so all of them share one width.
 */
export function layoutDay(
  items: CalWeekItem[],
): { item: CalWeekItem; lane: number; lanes: number }[] {
  const timed = items
    .map((item) => ({ item, span: spanOf(item) }))
    .filter((entry): entry is { item: CalWeekItem; span: { start: number; end: number } } =>
      Boolean(entry.span),
    )
    .sort((a, b) => a.span.start - b.span.start || a.span.end - b.span.end);

  const out: { item: CalWeekItem; lane: number; lanes: number }[] = [];
  let cluster: typeof timed = [];
  let clusterEnd = -1;

  const flush = () => {
    if (!cluster.length) return;
    const laneEnds: number[] = [];
    const placed: { item: CalWeekItem; lane: number }[] = [];
    for (const entry of cluster) {
      let lane = laneEnds.findIndex((end) => end <= entry.span.start);
      if (lane === -1) {
        lane = laneEnds.length;
        laneEnds.push(entry.span.end);
      } else {
        laneEnds[lane] = entry.span.end;
      }
      placed.push({ item: entry.item, lane });
    }
    const lanes = Math.max(1, laneEnds.length);
    for (const entry of placed) out.push({ item: entry.item, lane: entry.lane, lanes });
    cluster = [];
  };

  for (const entry of timed) {
    if (cluster.length && entry.span.start >= clusterEnd) {
      flush();
      clusterEnd = -1;
    }
    cluster.push(entry);
    clusterEnd = Math.max(clusterEnd, entry.span.end);
  }
  flush();
  return out;
}

/** Union of the working-hour minutes actually covered on one day. */
function workedMinutes(items: CalWeekItem[]): number {
  const spans = items
    .filter((item) => !isPointKind(item))
    .map((item) => spanOf(item))
    .filter((span): span is { start: number; end: number } => Boolean(span))
    .map((span) => ({
      start: Math.max(span.start, WORK_START),
      end: Math.min(span.end, WORK_END),
    }))
    .filter((span) => span.end > span.start)
    .sort((a, b) => a.start - b.start);

  let total = 0;
  let cursor = -1;
  for (const span of spans) {
    const start = Math.max(span.start, cursor);
    if (span.end > start) {
      total += span.end - start;
      cursor = span.end;
    }
  }
  return total;
}

/** Total minutes a day is booked for, overlaps counted once. */
function bookedMinutes(items: CalWeekItem[]): number {
  const spans = items
    .filter((item) => !isPointKind(item))
    .map((item) => spanOf(item))
    .filter((span): span is { start: number; end: number } => Boolean(span))
    .sort((a, b) => a.start - b.start);

  let total = 0;
  let cursor = -1;
  for (const span of spans) {
    const start = Math.max(span.start, cursor);
    if (span.end > start) {
      total += span.end - start;
      cursor = span.end;
    }
  }
  return total;
}

/**
 * This week's numbers: what is booked, how loaded the week is against working
 * hours, which day carries the most, and where the free windows sit. Free
 * windows only consider Mon–Fri — a weekend is not "free capacity".
 *
 * `firstDay` (0 = Sunday, 1 = Monday) is the account's first day of week, so
 * the working-day test below reads the real weekday rather than the column
 * index: a Sunday-first week starts on a weekend day and must still leave
 * Sunday out of the free-window maths.
 */
export function weekStats(days: CalWeekDay[], dows: string[], firstDay = 1): CalWeekStats {
  let count = 0;
  let booked = 0;
  let busiestDow = "";
  let busiest = 0;
  let worked = 0;
  const freeWindows: CalWeekFreeWindow[] = [];

  days.forEach((day, index) => {
    /* the header counts calendar events; reminders/deadlines are instants */
    count += day.items.filter((item) => item.kind === "event").length;
    booked += bookedMinutes(day.items);

    const dayWorked = workedMinutes(day.items);
    worked += dayWorked;
    if (dayWorked > busiest) {
      busiest = dayWorked;
      busiestDow = dows[index] ?? "";
    }

    const dow = (firstDay + index) % 7;
    if (dow === 0 || dow === 6) return; // Mon–Fri only
    const spans = day.items
      .filter((item) => !isPointKind(item))
      .map((item) => spanOf(item))
      .filter((span): span is { start: number; end: number } => Boolean(span))
      .map((span) => ({
        start: Math.max(span.start, WORK_START),
        end: Math.min(span.end, WORK_END),
      }))
      .filter((span) => span.end > span.start)
      .sort((a, b) => a.start - b.start);

    let cursor = WORK_START;
    for (const span of spans) {
      if (span.start - cursor >= MIN_GAP) {
        freeWindows.push({
          key: `${day.key}-${cursor}`,
          label: `${dows[index] ?? ""} ${pad2(Math.floor(cursor / 60))}:${pad2(cursor % 60)} – ${pad2(
            Math.floor(span.start / 60),
          )}:${pad2(span.start % 60)}`,
          span: spanLabel(span.start - cursor),
        });
      }
      cursor = Math.max(cursor, span.end);
    }
    if (WORK_END - cursor >= MIN_GAP) {
      freeWindows.push({
        key: `${day.key}-${cursor}`,
        label: `${dows[index] ?? ""} ${pad2(Math.floor(cursor / 60))}:${pad2(cursor % 60)} – ${pad2(
          Math.floor(WORK_END / 60),
        )}:${pad2(WORK_END % 60)}`,
        span: spanLabel(WORK_END - cursor),
      });
    }
  });

  const capacity = 7 * (WORK_END - WORK_START);
  return {
    count,
    bookedMin: booked,
    freeBlocks: freeWindows.length,
    busiestDow,
    loadPct: capacity > 0 ? Math.min(100, Math.round((worked / capacity) * 100)) : 0,
    freeWindows,
  };
}

/* ------------------------------------------------------------------ */
/* styles                                                              */
/* ------------------------------------------------------------------ */

export const WEEK_CSS = `
.cw-root{flex:1;min-height:0;display:grid;grid-template-columns:206px minmax(0,1fr) 268px;
  gap:13px;color:var(--cv-ink);min-width:0}
.cw-panel{border:1px solid var(--cv-hair);border-radius:var(--cv-r);background:rgba(255,255,255,.88);
  box-shadow:var(--cv-shadow);display:flex;flex-direction:column;min-height:0;overflow:hidden}
.cw-lbl{font-family:var(--cv-mono);font-size:8.5px;letter-spacing:.14em;text-transform:uppercase;
  color:var(--cv-ink3)}

/* ---- left column: mini month + working layers ---- */
.cw-left{display:grid;grid-template-rows:auto minmax(0,1fr);gap:12px;min-height:0}
.cw-mini{padding:11px 12px}
.cw-mini-head{display:flex;align-items:center;gap:6px;margin-bottom:8px}
.cw-mini-title{font-family:var(--cv-display);font-size:12.5px;font-weight:500;flex:1}
.cw-mini-btn{width:22px;height:22px;border-radius:6px;border:1px solid var(--cv-hair);background:#fff;
  color:var(--cv-ink2);cursor:pointer;display:grid;place-items:center;padding:0}
.cw-mini-btn:hover{background:#f7fafd;color:var(--cv-ink)}
.cw-mini-dow{display:grid;grid-template-columns:repeat(7,1fr);margin-bottom:2px}
.cw-mini-dow div{font-family:var(--cv-mono);font-size:7px;letter-spacing:.05em;color:var(--cv-ink3);
  text-align:center;padding:2px 0}
.cw-mini-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:1px}
.cw-mini-d{position:relative;height:22px;display:grid;place-items:center;border:0;background:none;
  border-radius:5px;cursor:pointer;font-family:var(--cv-mono);font-size:9px;color:var(--cv-ink2);
  padding:0}
.cw-mini-d.out{color:rgba(15,23,42,.24)}
.cw-mini-d.today{background:linear-gradient(180deg,#0ea5e9,#0284c7);color:#fff;font-weight:600}
.cw-mini-d.sel{box-shadow:inset 0 0 0 1px rgba(14,165,233,.55);background:var(--cv-ice-wash);
  color:var(--cv-ink)}
.cw-mini-dot{position:absolute;bottom:2px;left:50%;transform:translateX(-50%);width:3px;height:3px;
  border-radius:50%;background:var(--cv-ice)}

.cw-filters{padding:10px 12px;overflow:auto}
.cw-filters .cw-lbl{display:block;margin-bottom:2px}
.cw-filt-hint{margin:0 0 6px;font-size:11px;line-height:1.35;color:var(--cv-ink3)}
.cw-filter{display:flex;align-items:center;gap:7px;width:100%;padding:4px 0;border:0;background:none;
  font-family:inherit;font-size:11.5px;color:var(--cv-ink2);cursor:pointer;text-align:left}
.cw-tick{width:13px;height:13px;border-radius:4px;border:1px solid var(--cv-hair);background:#fff;
  display:grid;place-items:center;flex:none}
.cw-filter.on .cw-tick{border-color:transparent}
.cw-swatch{width:8px;height:8px;border-radius:2.5px;flex:none;
  box-shadow:inset 0 0 0 1px rgba(15,23,42,.14)}
.cw-filter-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cw-filter b{margin-left:auto;font-family:var(--cv-mono);font-size:8.5px;color:var(--cv-ink3);
  font-weight:400;flex:none}
.cw-filter:not(.on) .cw-filter-label{color:var(--cv-ink3)}

/* ---- centre: week grid ---- */
.cw-main{min-width:0}
/* A day column must not fall below 96px: the real shell leaves ~81px at 1440
   and every title came out as two characters. Past 46 + 7×96 = 718px the grid
   scrolls inside its own panel instead — the page never scrolls sideways. */
.cw-scroll{flex:1;min-height:0;display:flex;overflow-x:auto;overflow-y:hidden}
.cw-scroll::-webkit-scrollbar{height:6px}
.cw-scroll::-webkit-scrollbar-thumb{background:rgba(15,23,42,.16);border-radius:3px}
.cw-inner{flex:1;min-width:718px;min-height:0;display:flex;flex-direction:column}
.cw-mhead{display:flex;align-items:center;gap:12px;padding:12px 15px;
  border-bottom:1px solid var(--cv-hair-soft);flex:none}
.cw-mtitle{font-family:var(--cv-display);font-size:17px;font-weight:500;letter-spacing:-.01em}
.cw-mtitle b{font-weight:600}
.cw-msub{font-family:var(--cv-mono);font-size:8.5px;letter-spacing:.1em;color:var(--cv-ink3);
  text-transform:uppercase;margin-top:3px}
.cw-mnav{margin-left:auto;display:flex;align-items:center;gap:6px}
.cw-iconbtn{width:30px;height:30px;border-radius:8px;border:1px solid var(--cv-hair);background:#fff;
  display:grid;place-items:center;color:var(--cv-ink2);cursor:pointer;padding:0}
.cw-iconbtn:hover{background:#f7fafd;color:var(--cv-ink)}

.cw-wk-head{display:grid;grid-template-columns:46px repeat(7,minmax(0,1fr));
  border-bottom:1px solid var(--cv-hair-soft);flex:none}
.cw-dh{padding:8px 6px;border:0;border-left:1px solid var(--cv-hair-soft);background:none;
  cursor:pointer;text-align:center;font-family:inherit;color:inherit}
.cw-dh.today{background:linear-gradient(180deg,rgba(14,165,233,.10),rgba(14,165,233,.02))}
.cw-dh-dw{display:block;font-family:var(--cv-mono);font-size:7.5px;letter-spacing:.12em;
  text-transform:uppercase;color:var(--cv-ink3)}
.cw-dh-dd{display:block;font-family:var(--cv-display);font-size:15px;font-weight:500;margin-top:2px;
  line-height:1}
.cw-dh.today .cw-dh-dd{color:var(--cv-ice-deep)}
.cw-dh.sel .cw-dh-dd{color:var(--cv-ink)}

.cw-wk-body{position:relative;flex:1;min-height:0;display:flex;flex-direction:column;min-width:0}
.cw-adrow{display:grid;grid-template-columns:46px repeat(7,minmax(0,1fr));flex:none}
.cw-gut-spacer{}
.cw-adcell{display:flex;flex-direction:column;gap:3px;padding:2px 3px 0;
  border-left:1px solid var(--cv-hair-soft);min-width:0}
.cw-ad{display:flex;align-items:center;gap:5px;height:17px;min-width:0;padding:0 4px;border-radius:5px;
  border:1px dashed rgba(15,23,42,.28);background:linear-gradient(180deg,#f9fcfe,#f3f8fc);
  font-family:inherit;font-size:9.6px;font-weight:520;color:var(--cv-ink);cursor:pointer;text-align:left;
  overflow:hidden;white-space:nowrap}
.cw-ad i{width:6px;height:6px;border-radius:2px;flex:none}
.cw-ad span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.cw-track{position:relative;flex:1;min-height:0;display:grid;
  grid-template-columns:46px repeat(7,minmax(0,1fr))}
.cw-gut{position:relative;border-right:1px solid var(--cv-hair-soft)}
.cw-gut-l{position:absolute;right:6px;font-family:var(--cv-mono);font-size:7.5px;
  color:rgba(15,23,42,.32);line-height:1;transform:translateY(-4px)}
/* the first label sits on the top edge, so it is never translated onto that line */
.cw-gut-l--first{transform:none}
.cw-col{position:relative;border-left:1px solid var(--cv-hair-soft);min-width:0;cursor:pointer}
.cw-col.today{background:rgba(14,165,233,.035)}
.cw-col.sel{background:rgba(14,165,233,.055)}
.cw-hl{position:absolute;left:0;right:0;height:1px;pointer-events:none;
  background:repeating-linear-gradient(90deg,rgba(15,23,42,.09) 0 3px,transparent 3px 7px)}
.cw-ev{position:absolute;display:flex;flex-direction:column;gap:1px;min-height:15px;
  padding:3px 5px;border-radius:6px;border:1px solid var(--c-line,var(--cv-hair));background:#fff;
  box-shadow:0 4px 10px -10px rgba(15,23,42,.6);overflow:hidden;z-index:2;text-align:left;
  font-family:inherit;color:inherit;cursor:pointer}
.cw-ev::before{content:"";position:absolute;left:0;top:0;bottom:0;width:2.5px;
  border-radius:0 2px 2px 0;background:var(--c,var(--cv-ice))}
.cw-ev-t{font-size:10.4px;font-weight:540;line-height:1.15;padding-left:3px;white-space:nowrap;
  overflow:hidden;text-overflow:ellipsis}
.cw-ev-m{font-family:var(--cv-mono);font-size:7px;color:var(--cv-ink3);padding-left:3px;
  margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cw-ev:hover{border-color:rgba(14,165,233,.45)}
/* under 40 minutes there is no room for a second line: title only, centred */
.cw-ev--collapsed{justify-content:center;padding-top:1px;padding-bottom:1px}
.cw-ev--collapsed .cw-ev-t{line-height:1}
/* the rule crosses every column; its tag sits back in the hour gutter */
.cw-now{position:absolute;left:46px;right:0;height:0;z-index:3;pointer-events:none}
.cw-now .ln{position:absolute;left:0;right:0;top:0;height:1.5px;
  background:linear-gradient(90deg,rgba(13,148,136,.9),rgba(13,148,136,.2))}
.cw-now .tag{position:absolute;left:-42px;top:-7px;font-family:var(--cv-mono);font-size:6.5px;
  letter-spacing:.06em;color:#fff;background:var(--cv-teal-deep);border-radius:3px;padding:1px 3px}
.cw-empty{position:absolute;inset:0;display:grid;place-items:center;font-family:var(--cv-mono);
  font-size:9px;letter-spacing:.12em;text-transform:uppercase;color:var(--cv-ink3);
  pointer-events:none;z-index:4}

/* ---- right: this week's load + free windows ---- */
.cw-side{display:grid;grid-template-rows:minmax(0,1fr) auto;gap:12px;min-height:0}
.cw-load{overflow:auto}
.cw-pad{padding:11px 13px}
/* one panel, two blocks: the mockup separates them with the section label's
   margin, not a rule */
.cw-pad + .cw-pad{padding-top:4px}
.cw-pad + .cw-pad .cw-lbl{display:block;margin-bottom:2px}
.cw-row{display:flex;align-items:baseline;gap:8px;padding:5px 0;font-size:11.5px;
  color:var(--cv-ink2)}
.cw-row b{margin-left:auto;font-family:var(--cv-mono);font-size:9px;color:var(--cv-ink);
  font-weight:400;flex:none}
.cw-loadbar{height:5px;border-radius:3px;background:rgba(15,23,42,.07);overflow:hidden;margin-top:6px}
.cw-loadbar i{display:block;height:100%;background:linear-gradient(90deg,#0ea5e9,#14b8a6)}
.cw-loadhint{margin-top:7px;font-size:7.5px}
.cw-row--free{color:var(--cv-ink)}
.cw-tdot{width:7px;height:7px;border-radius:2px;background:var(--cv-teal);flex:none;
  align-self:center}
.cw-emptyfree{font-size:11.5px;color:var(--cv-ink3);padding:4px 0}
/* "Up next" — the same block rhythm as the free windows, weekday first */
.cw-up{padding:2px 0 0}
.cw-uprow{display:grid;grid-template-columns:7px 26px minmax(0,1fr) auto;gap:8px;align-items:baseline;
  padding:5px 0;border:0;background:none;font-family:inherit;color:var(--cv-ink2);cursor:pointer;
  text-align:left;width:100%;font-size:11.5px}
.cw-uprow:hover{color:var(--cv-ink)}
.cw-uprow .d{font-family:var(--cv-mono);font-size:8px;letter-spacing:.1em;text-transform:uppercase;
  color:var(--cv-ink3)}
.cw-uprow .tt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.cw-uprow .t{font-family:var(--cv-mono);font-size:9px;color:var(--cv-ink);flex:none}
.cw-updot{width:7px;height:7px;border-radius:2px;flex:none;align-self:center}

/* ---- phone: grid scrolls sideways, the side rails step aside ---- */
@media (max-width:900px){
  .cw-root{display:flex;flex-direction:column;gap:10px;flex:none}
  .cw-left,.cw-side{display:none}
  .cw-main{flex:none}
  .cw-inner{min-width:686px}
  .cw-wk-head,.cw-adrow,.cw-track{grid-template-columns:28px repeat(7,94px);min-width:686px}
  .cw-wk-body{height:520px;flex:none;min-width:686px}
  .cw-mhead{padding:10px 12px}
  .cw-mtitle{font-size:15px}
  .cw-dh{padding:7px 2px;min-height:44px}
  .cw-mini-btn,.cw-iconbtn{min-height:44px;min-width:44px}
  .cw-ev-t{font-size:9.6px}
  .cw-ev-m{font-size:6.5px}
}
`;

/* ------------------------------------------------------------------ */
/* component                                                           */
/* ------------------------------------------------------------------ */

const CHECK = (ink: string) => (
  <svg width="8" height="8" viewBox="0 0 24 24" fill="none" stroke={ink} strokeWidth="4" aria-hidden="true">
    <path d="M5 13l4 4L19 7" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** Ink for a tick painted in the category's own colour, plus whether that fill
    is pale. A white category (the palette allows #ffffff) otherwise draws a
    white check on a white box over a white panel — an invisible control. */
function tickInk(hex: string): { ink: string; pale: boolean } {
  const h = (hex || "").replace("#", "");
  if (h.length !== 6) return { ink: "#fff", pale: false };
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  const pale = 0.299 * r + 0.587 * g + 0.114 * b > 168;
  return { ink: pale ? "#0f172a" : "#fff", pale };
}

export function CalWeekGrid(props: CalWeekGridProps) {
  const {
    rangeTitle,
    subLine,
    dows,
    days,
    miniMonthLabel,
    miniWeekdays,
    miniDays,
    layersLabel,
    layersHint,
    filters,
    onToggleFilter,
    onMiniPrev,
    onMiniNext,
    onMiniPick,
    loadLabel,
    loadRows,
    loadPct,
    loadHint,
    freeWindowsLabel,
    freeWindows,
    emptyFreeLabel,
    upNextLabel,
    upNext,
    emptyUpNextLabel,
    onOpenUpNext,
    emptyWeekLabel,
    nowLabel,
    onPrevWeek,
    onNextWeek,
    onOpenItem,
    onSelectDay,
  } = props;

  const { from, to } = hourRange(days);
  const firstMin = from * 60;
  const span = Math.max(60, (to - from) * 60);
  const pct = (minutes: number) => ((minutes - firstMin) / span) * 100;
  const hours = Array.from({ length: to - from }, (_, i) => from + i);

  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  /* the rule only belongs on screen when today is one of the seven columns */
  const todayInWeek = days.some((day) => day.today);
  const showNow = todayInWeek && nowMin > firstMin && nowMin < firstMin + span;

  const empty = days.every((day) => day.items.length === 0);
  const [rangeHead, ...rangeRest] = rangeTitle.split(" – ");

  return (
    <div className="cw-root">
      <div className="cw-left">
        <section className="cw-panel cw-mini">
          <div className="cw-mini-head">
            <span className="cw-mini-title">{miniMonthLabel}</span>
            <button type="button" className="cw-mini-btn" aria-label="Previous month" onClick={onMiniPrev}>
              <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true">
                <path d="M15 5l-7 7 7 7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <button type="button" className="cw-mini-btn" aria-label="Next month" onClick={onMiniNext}>
              <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true">
                <path d="M9 5l7 7-7 7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
          <div className="cw-mini-dow" aria-hidden="true">
            {miniWeekdays.map((label, i) => (
              <div key={`${label}-${i}`}>{label}</div>
            ))}
          </div>
          <div className="cw-mini-grid">
            {miniDays.map((day) => {
              const classes = ["cw-mini-d"];
              if (day.out) classes.push("out");
              if (day.today) classes.push("today");
              if (day.selected) classes.push("sel");
              return (
                <button
                  key={day.key}
                  type="button"
                  className={classes.join(" ")}
                  aria-label={day.key}
                  aria-pressed={day.selected}
                  onClick={() => onMiniPick(day.key)}
                >
                  {day.dateNumber}
                  {day.hasItems ? <span className="cw-mini-dot" aria-hidden="true" /> : null}
                </button>
              );
            })}
          </div>
        </section>

        <section className="cw-panel cw-filters" aria-label={layersLabel}>
          <span className="cw-lbl">{layersLabel}</span>
          <div className="cw-filt-hint">{layersHint}</div>
          {filters.map((entry) => {
            const { ink, pale } = tickInk(entry.color);
            return (
            <button
              key={entry.id}
              type="button"
              className={`cw-filter${entry.on ? " on" : ""}`}
              aria-pressed={entry.on}
              onClick={() => onToggleFilter(entry.id)}
            >
              <span
                className="cw-tick"
                style={{
                  background: entry.on ? entry.color : "#fff",
                  borderColor: entry.on && pale ? "rgba(15,23,42,.30)" : undefined,
                }}
                aria-hidden="true"
              >
                {entry.on ? CHECK(ink) : null}
              </span>
              <span className="cw-swatch" style={{ background: entry.color }} aria-hidden="true" />
              <span className="cw-filter-label">{entry.label}</span>
              <b>{entry.count}</b>
            </button>
            );
          })}
        </section>
      </div>

      <section className="cw-panel cw-main" aria-label={rangeTitle}>
        <div className="cw-mhead">
          <div>
            <div className="cw-mtitle">
              <b>{rangeHead}</b>
              {rangeRest.length ? ` – ${rangeRest.join(" – ")}` : ""}
            </div>
            <div className="cw-msub">{subLine}</div>
          </div>
          <div className="cw-mnav">
            <button type="button" className="cw-iconbtn" aria-label="Previous week" onClick={onPrevWeek}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M15 5l-7 7 7 7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <button type="button" className="cw-iconbtn" aria-label="Next week" onClick={onNextWeek}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M9 5l7 7-7 7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
        </div>

        {/* the grid floor: 718px is 46px of gutter + seven 96px days, and the
            panel scrolls itself past that instead of crushing every column */}
        <div className="cw-scroll">
          <div className="cw-inner">
        <div className="cw-wk-head">
          <div aria-hidden="true" />
          {days.map((day, index) => {
            const classes = ["cw-dh"];
            if (day.today) classes.push("today");
            if (day.selected) classes.push("sel");
            return (
              <button
                key={day.key}
                type="button"
                className={classes.join(" ")}
                aria-label={day.key}
                aria-pressed={day.selected}
                onClick={() => onSelectDay(day.key)}
              >
                <span className="cw-dh-dw">{dows[index] ?? ""}</span>
                <span className="cw-dh-dd">{day.dateNumber}</span>
              </button>
            );
          })}
        </div>

        <div className="cw-wk-body">
          <div className="cw-adrow">
            <div className="cw-gut-spacer" aria-hidden="true" />
            {days.map((day) => (
              <div key={`ad-${day.key}`} className="cw-adcell">
                {day.items
                  .filter((item) => item.allDay)
                  .map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className="cw-ad"
                      title={item.tooltip}
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenItem(item);
                      }}
                    >
                      <i style={{ background: item.color }} aria-hidden="true" />
                      <span>{item.title}</span>
                    </button>
                  ))}
              </div>
            ))}
          </div>

          <div className="cw-track">
            <div className="cw-gut" aria-hidden="true">
              {hours.map((hour, index) => (
                <span
                  key={hour}
                  className={`cw-gut-l${index === 0 ? " cw-gut-l--first" : ""}`}
                  style={{ top: `${pct(hour * 60)}%` }}
                >
                  {pad2(hour)}:00
                </span>
              ))}
            </div>

            {days.map((day) => {
              const classes = ["cw-col"];
              if (day.today) classes.push("today");
              if (day.selected) classes.push("sel");
              return (
                <div
                  key={day.key}
                  className={classes.join(" ")}
                  onClick={() => onSelectDay(day.key)}
                >
                  {hours.map((hour) => (
                    <i key={hour} className="cw-hl" style={{ top: `${pct(hour * 60)}%` }} aria-hidden="true" />
                  ))}

                  {layoutDay(day.items).map(({ item, lane, lanes }) => {
                    const itemSpan = spanOf(item);
                    if (!itemSpan) return null;
                    const start = Math.max(itemSpan.start, firstMin);
                    const end = Math.min(itemSpan.end, firstMin + span);
                    if (end <= start) return null;
                    /* a point item always keeps its time line: that single
                       timestamp is the whole row */
                    const collapsed =
                      !isPointKind(item) && itemSpan.end - itemSpan.start < COLLAPSE_MIN;
                    const laneWidth = 100 / lanes;
                    const style = {
                      top: `${pct(start)}%`,
                      height: `${Math.max(1.6, pct(end) - pct(start))}%`,
                      left: `calc(${lane * laneWidth}% + 2px)`,
                      width: `calc(${laneWidth}% - 4px)`,
                      "--c": item.color,
                      /* the mockup tints the block's hairline with its own layer */
                      "--c-line": /^#[0-9a-f]{6}$/i.test(item.color) ? `${item.color}33` : undefined,
                    } as CSSProperties;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={`cw-ev${collapsed ? " cw-ev--collapsed" : ""}`}
                        style={style}
                        title={item.tooltip}
                        aria-label={item.tooltip}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenItem(item);
                        }}
                      >
                        <span className="cw-ev-t">
                          {item.kind === "reminder" ? (
                            <BellIcon style={{ marginRight: 4, verticalAlign: "-1px" }} />
                          ) : null}
                          {item.title}
                        </span>
                        {collapsed ? null : <span className="cw-ev-m">{item.time}</span>}
                      </button>
                    );
                  })}
                </div>
              );
            })}

            {/* one rule across the whole week; its tag returns to the gutter */}
            {showNow ? (
              <div className="cw-now" style={{ top: `${pct(nowMin)}%` }}>
                <div className="ln" />
                <div className="tag">{nowLabel}</div>
              </div>
            ) : null}
          </div>

          {empty ? <div className="cw-empty">{emptyWeekLabel}</div> : null}
        </div>
          </div>
        </div>
      </section>

      <div className="cw-side">
        <section className="cw-panel cw-load" aria-label={loadLabel}>
          <div className="cw-pad">
            <span className="cw-lbl">{loadLabel}</span>
            {loadRows.map((row) => (
              <div key={row.label} className="cw-row">
                {row.label}
                <b>{row.value}</b>
              </div>
            ))}
            <div className="cw-loadbar" aria-hidden="true">
              <i style={{ width: `${Math.max(0, Math.min(100, loadPct))}%` }} />
            </div>
            <div className="cw-lbl cw-loadhint">{loadHint}</div>
          </div>
          <div className="cw-pad">
            <span className="cw-lbl">{freeWindowsLabel}</span>
            {freeWindows.length ? (
              freeWindows.map((window) => (
                <div key={window.key} className="cw-row cw-row--free">
                  <span className="cw-tdot" aria-hidden="true" />
                  <span>{window.label}</span>
                  <b>{window.span}</b>
                </div>
              ))
            ) : (
              <div className="cw-emptyfree">{emptyFreeLabel}</div>
            )}
          </div>
          {/* parity with the month rail's "Coming up": the next three events
              after now, weekday + time + title */}
          <div className="cw-pad">
            <span className="cw-lbl">{upNextLabel}</span>
            {upNext.length ? (
              upNext.map((row) => (
                <button
                  key={row.id}
                  type="button"
                  className="cw-uprow"
                  onClick={() => onOpenUpNext(row.id)}
                >
                  <span className="cw-updot" style={{ background: row.color }} aria-hidden="true" />
                  <span className="d">{row.dow}</span>
                  <span className="tt">
                    {row.kind === "reminder" ? (
                      <BellIcon style={{ marginRight: 4, verticalAlign: "-1px" }} />
                    ) : null}
                    {row.title}
                  </span>
                  <span className="t">{row.time}</span>
                </button>
              ))
            ) : (
              <div className="cw-emptyfree">{emptyUpNextLabel}</div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
