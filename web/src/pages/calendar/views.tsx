/**
 * Calendar presentation — month board and the shared event editor.
 *
 * Two exports, no state of its own beyond the editor's collapsed group:
 *
 *   CalMonthBoard   the month panel + the selected-day rail (02-calendar-month-board)
 *   CalEditor       ONE editor, two presentations ("dialog" 560px | "drawer" 430px)
 *
 * Everything the user reads arrives as a string from the page (i18n lives there),
 * so this file carries no copy of its own. Colours come from the owner's palette;
 * the per-category wash is derived from the hex so a new category needs no CSS.
 *
 * Height rule (spec §2): no panel is stretched to fill space. The month grid is a
 * grid with `grid-auto-rows:1fr` inside a flex column, so an empty month stays a
 * grid, never a white block with a floating caption.
 */
import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import DatePicker from "../../components/DatePicker";
import { BellIcon } from "../../components/BellIcon";

/* ------------------------------------------------------------------ */
/* types                                                               */
/* ------------------------------------------------------------------ */

export interface CalPaletteItem {
  label: string;
  color: string;
}

/** One thing that occupies a day: a calendar event, reminder/deadline or task nudge. */
export interface CalDayItem {
  id: string;
  kind: "event" | "reminder" | "deadline" | "task";
  title: string;
  /** hex, from the palette */
  color: string;
  /** human category label, already localised ("" = unfiled) */
  category: string;
  allDay: boolean;
  /** "09:00" — empty when all-day */
  time: string;
  end: string;
  /** minutes from midnight; null when all-day */
  startMin: number | null;
  endMin: number | null;
  /** the day this chip hangs on — an occurrence, not the series */
  dayKey: string;
  /** the stored event id, when this row came from the calendar */
  eventId?: string | number;
  /** full "09:00 – 11:30 · title (category)" for the native tooltip */
  tooltip: string;
}

export interface CalDay {
  key: string;
  /** day-of-month number */
  dateNumber: number;
  /** belongs to the previous or next month */
  out: boolean;
  weekend: boolean;
  /** ISO week the row of this day belongs to */
  isoWeek: number;
  /** short month marker shown next to a "1" ("OCT") */
  monthShort: string;
  items: CalDayItem[];
}

export interface CalRailModel {
  items: CalDayItem[];
  /** minutes from midnight, null when the rail day is not today */
  nowMin: number | null;
  dowLabel: string;
  dayLabel: string;
  monthLabel: string;
  weekLabel: string;
  /** "3 events · 3h 45m" or the empty-copy */
  meta: string;
}

export interface CalComingUp {
  id: string;
  title: string;
  color: string;
  when: string;
  /** reminders carry the bell; events and deadlines do not */
  kind: CalDayItem["kind"];
}

export interface CalMonthBoardProps {
  monthName: string;
  year: number;
  subLine: string;
  /** Mon … Sun */
  weekdays: string[];
  weekHeadLabel: string;
  days: CalDay[];
  selectedKey: string;
  todayKey: string;
  legend: CalPaletteItem[];
  allDayLabel: string;
  rail: CalRailModel;
  comingUp: CalComingUp[];
  comingUpLabel: string;
  emptyDayHint: string;
  /** "+2 more" */
  moreLabel: (hidden: number) => string;
  /** "Free 1h 30m" */
  freeLabel: (minutes: number) => string;
  /** "Now 14:20" */
  nowLabel: (time: string) => string;
  onPrev: () => void;
  onNext: () => void;
  onSelectDay: (key: string) => void;
  onOpenItem: (item: CalDayItem) => void;
}

export interface CalDraft {
  title: string;
  /** "YYYY-MM-DD" */
  date: string;
  /** "HH:MM" or "" */
  time: string;
  /** "YYYY-MM-DD" — may be a different day from `date` */
  endDate: string;
  endTime: string;
  allDay: boolean;
  notes: string;
  kind: "event" | "reminder" | "deadline";
  repeat: "none" | "daily" | "weekly" | "monthly" | "monthly-weekday" | "yearly";
  /** "monthly-weekday" — 1st/2nd/3rd/4th/Last. 0..6, Sunday = 0. */
  repeatWeekday?: number;
  /** "monthly-weekday" — which weekday of the month; -1 means the last one. */
  repeatOccurrence?: number;
  repeatUntil: string;
  color: string;
  timezone: string;
}

export type CalEditorPresentation = "dialog" | "drawer";

export interface CalEditorLabels {
  newTitle: string;
  editTitle: string;
  titlePlaceholder: string;
  allDay: string;
  allDayOff: string;
  allDayOn: string;
  date: string;
  startDate: string;
  endDate: string;
  start: string;
  end: string;
  notes: string;
  notesPlaceholder: string;
  moreTitle: string;
  type: string;
  typeEvent: string;
  typeReminder: string;
  typeDeadline: string;
  repeat: string;
  repeatNone: string;
  repeatDaily: string;
  repeatWeekly: string;
  repeatMonthly: string;
  repeatYearly: string;
  repeatUntil: string;
  timezone: string;
  save: string;
  saving: string;
  cancel: string;
  del: string;
  close: string;
}

export interface CalEditorProps {
  open: boolean;
  presentation: CalEditorPresentation;
  mode: "create" | "edit";
  draft: CalDraft;
  /** the whole tags field — header, chips and inline editor — owned by EventTagsField */
  tags?: ReactNode;
  /** the whole Links section (chips + attach + two-way hint), self-fetching;
   *  only rendered in edit mode where the event already has an id */
  links?: ReactNode;
  /** zone chip in the collapsed group, e.g. "Europe/Berlin · UTC+01:00" */
  timezoneHint: string;
  /** head summary: "Wed 28 Oct · 09:00–11:30 · 2h 30m" */
  summary: string;
  /** "WEEK 44 · IN 1 DAY" under the date box */
  dateHint: string;
  /** "2h 30m" — empty when all-day or incomplete */
  durationLabel: string;
  /** "Every Wednesday · next Wed 4 Nov, 09:00" */
  repeatSummary: string;
  /** timezone choices (IANA); free text is allowed too */
  zones: readonly string[];
  labels: CalEditorLabels;
  saving: boolean;
  error: string | null;
  onChange: (patch: Partial<CalDraft>) => void;
  onSave: () => void;
  onDelete: () => void;
  onClose: () => void;
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Hex → rgba wash. Falls back to the colour itself for non-hex input. */
function wash(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const v = parseInt(m[1], 16);
  return `rgba(${(v >> 16) & 255}, ${(v >> 8) & 255}, ${v & 255}, ${alpha})`;
}

/** "1h 30m" / "45m" — the same shape the mockup prints. */
export function spanLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h}h ${pad2(m)}m` : `${m}m`;
}

/* ------------------------------------------------------------------ */
/* styles                                                              */
/* ------------------------------------------------------------------ */

export const CAL_CSS = `
/* ---- scoped tokens (mockup values, not the app's #1f2328 ink) ---- */
.cw-root,.cv-root,.ca-root,.ce-scrim,.ce-dlg{
  --cv-ink:#0f172a; --cv-ink2:rgba(15,23,42,.62); --cv-ink3:rgba(15,23,42,.42);
  --cv-hair:rgba(15,23,42,.10); --cv-hair-soft:rgba(15,23,42,.065);
  --cv-panel:#fff; --cv-panel3:#eef3f9;
  --cv-ice:#0ea5e9; --cv-ice-deep:#0369a1; --cv-ice-wash:rgba(14,165,233,.09);
  --cv-teal:#14b8a6; --cv-teal-deep:#0d9488; --cv-teal-wash:rgba(20,184,166,.12);
  --cv-steel:#64748b;
  --cv-r:14px; --cv-r-sm:9px;
  --cv-shadow:rgba(15,23,42,.10) 0 10px 30px -18px;
  --cv-shadow-lift:rgba(15,23,42,.16) 0 24px 50px -28px;
  --cv-mono:"DejaVu Sans Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
  --cv-display:Outfit,Inter,system-ui,sans-serif;
}

/* ---- month board ---- */
/* the body wrapper the page hands the board: it owns the page's own padding so
   the panel can reach the inset the mockup draws, and it is the flex parent a
   filling .cv-root needs (min-height:0 or the grid refuses to shrink). */
.cv-wrap{padding:14px 22px 18px;min-height:0;display:flex;flex-direction:column}
/* The month page sits in block flow inside .shell (height:auto), so a flex:1
   body has nothing to grow into and the board collapsed to its content height
   instead of filling the screen like the mockup. Give the page a definite
   viewport height — desktop only, where the shell chrome is a fixed 56px. */
@media (min-width:901px){
  .fc-page:has(> .cv-wrap){height:calc(100dvh - 56px);min-height:0}
}
.cv-root{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) 372px;
  gap:14px;color:var(--cv-ink);min-width:0}
.cv-panel{border:1px solid var(--cv-hair);border-radius:var(--cv-r);background:rgba(255,255,255,.88);
  box-shadow:var(--cv-shadow);display:flex;flex-direction:column;min-height:0;overflow:hidden}
.cv-lbl{font-family:var(--cv-mono);font-size:8.5px;letter-spacing:.14em;text-transform:uppercase;
  color:var(--cv-ink3)}

.cv-head{display:flex;align-items:center;gap:12px;padding:12px 16px;border-bottom:1px solid var(--cv-hair-soft);flex:none}
.cv-title{font-family:var(--cv-display);font-size:17px;font-weight:500;letter-spacing:-.01em}
.cv-title b{font-weight:600}
.cv-sub{font-family:var(--cv-mono);font-size:8.5px;letter-spacing:.1em;color:var(--cv-ink3);text-transform:uppercase}
.cv-nav{margin-left:auto;display:flex;align-items:center;gap:6px}
.cv-iconbtn{width:30px;height:30px;border-radius:8px;border:1px solid var(--cv-hair);background:#fff;
  display:grid;place-items:center;color:var(--cv-ink2);cursor:pointer}
.cv-iconbtn:hover{background:#f7fafd;color:var(--cv-ink)}

.cv-legend{display:flex;align-items:center;gap:12px;padding:8px 16px;border-bottom:1px solid var(--cv-hair-soft);flex:none;overflow:auto}
.cv-legend .it{display:flex;align-items:center;gap:6px;font-family:var(--cv-mono);font-size:8px;
  letter-spacing:.09em;color:var(--cv-ink2);text-transform:uppercase;white-space:nowrap}
.cv-legend .sw{width:8px;height:8px;border-radius:2.5px;flex:none}

.cv-dow{display:grid;grid-template-columns:34px repeat(7,1fr);border-bottom:1px solid var(--cv-hair-soft);flex:none}
.cv-dow div{font-family:var(--cv-mono);font-size:8px;letter-spacing:.14em;text-transform:uppercase;
  color:var(--cv-ink3);padding:7px 0;text-align:center}
.cv-dow div:first-child{text-align:right;padding-right:4px}

.cv-grid{flex:1;min-height:0;display:grid;grid-template-columns:34px repeat(7,1fr);grid-auto-rows:1fr}
.cv-wn{display:flex;align-items:flex-start;justify-content:flex-end;padding:6px 4px 0 0;
  font-family:var(--cv-mono);font-size:8px;color:rgba(15,23,42,.30);border-right:1px solid var(--cv-hair-soft)}
.cv-cell{border-right:1px solid var(--cv-hair-soft);border-bottom:1px solid var(--cv-hair-soft);
  padding:5px 6px 4px;display:flex;flex-direction:column;gap:3px;min-height:0;overflow:hidden;
  cursor:pointer;position:relative;text-align:left;background:none;font:inherit;color:inherit}
.cv-cell:nth-child(8n){border-right:0}
.cv-cell.out{background:rgba(15,23,42,.045)}
/* the weekend tint has to survive a 1440px screenshot: 1.2% read as white */
.cv-cell.wkend:not(.sel){background:rgba(15,23,42,.032)}
.cv-cell.out .cv-d{color:rgba(15,23,42,.28)}
.cv-cell.out .cv-chip{opacity:.42}
.cv-cell.sel{background:linear-gradient(180deg,rgba(14,165,233,.10),rgba(14,165,233,.04));
  box-shadow:inset 0 0 0 1px rgba(14,165,233,.45)}
.cv-cell:hover{background:rgba(15,23,42,.025)}
.cv-d{font-family:var(--cv-mono);font-size:10px;color:var(--cv-ink2);display:flex;align-items:center;
  gap:5px;line-height:1}
.cv-cell.today .cv-d{color:#fff;background:linear-gradient(180deg,#0ea5e9,#0284c7);border-radius:5px;
  padding:2px 5px;font-weight:600;align-self:flex-start;box-shadow:0 4px 10px -6px rgba(2,132,199,.9)}
.cv-d .wk{font-size:7.5px;color:var(--cv-ink3);letter-spacing:.06em}
.cv-chip{display:flex;align-items:center;gap:5px;height:17px;padding:0 5px;border-radius:4px;
  font-size:10.2px;line-height:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
  font-weight:500;min-width:0;width:100%;border:0;background:none;color:var(--cv-ink);
  text-align:left;cursor:pointer;font-family:inherit}
.cv-chip i{width:6px;height:6px;border-radius:50%;flex:none}
.cv-chip span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.cv-more{font-family:var(--cv-mono);font-size:8px;color:var(--cv-ink3);letter-spacing:.05em;padding-left:2px;
  border:0;background:none;cursor:pointer;align-self:flex-start}

/* ---- day rail ---- */
.cv-rail{display:grid;grid-template-rows:minmax(0,1fr) auto;gap:12px;min-height:0}
.cv-dr{flex:1;min-height:0}
.cv-drhead{padding:13px 15px;border-bottom:1px solid var(--cv-hair-soft);flex:none}
.cv-drdate{display:flex;align-items:baseline;gap:9px}
.cv-drdate .dw{font-family:var(--cv-mono);font-size:9px;letter-spacing:.14em;text-transform:uppercase;color:var(--cv-ice-deep)}
.cv-drdate .dd{font-family:var(--cv-display);font-size:24px;font-weight:500;letter-spacing:-.02em;line-height:1}
.cv-drdate .mo{font-size:12px;color:var(--cv-ink2)}
.cv-drmeta{display:flex;align-items:center;gap:8px;margin-top:7px;font-family:var(--cv-mono);
  font-size:8.5px;letter-spacing:.07em;color:var(--cv-ink3);text-transform:uppercase;flex-wrap:wrap}
.cv-drmeta .pill{padding:2px 6px;border:1px solid var(--cv-hair);border-radius:4px;background:#fff;color:var(--cv-ink2)}
.cv-drbody{flex:1;min-height:0;overflow:hidden;padding:10px 10px 12px;display:flex;flex-direction:column;gap:8px}
.cv-tg{position:relative;flex:1;min-height:0;display:grid;grid-template-columns:38px minmax(0,1fr)}
.cv-tg .gut{position:relative}
.cv-tg .gut span{position:absolute;right:7px;font-family:var(--cv-mono);font-size:8px;
  color:rgba(15,23,42,.34);transform:translateY(-4px)}
.cv-tg .track{position:relative;border-left:1px solid var(--cv-hair)}
.cv-tg .track i{position:absolute;left:0;right:0;height:1px;
  background:repeating-linear-gradient(90deg,rgba(15,23,42,.10) 0 3px,transparent 3px 7px)}
.cv-tg .blk{position:absolute;left:5px;right:6px;border-radius:8px;border:1px solid var(--cv-hair);
  background:#fff;padding:4px 7px 4px 9px;overflow:hidden;box-shadow:0 4px 12px -12px rgba(15,23,42,.6);
  cursor:pointer;z-index:2;text-align:left;font:inherit;color:inherit}
.cv-tg .blk::before{content:"";position:absolute;left:0;top:4px;bottom:4px;width:2.5px;
  border-radius:0 2px 2px 0;background:var(--c,var(--cv-ice))}
.cv-tg .blk .tt{font-size:11.4px;font-weight:540;line-height:1.2;white-space:nowrap;overflow:hidden;
  text-overflow:ellipsis;padding-left:2px}
.cv-tg .blk .mt{font-family:var(--cv-mono);font-size:7.5px;color:var(--cv-ink3);margin-top:2px;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding-left:2px}
.cv-tg .gap{position:absolute;left:5px;right:6px;border:1px dashed rgba(15,23,42,.16);border-radius:7px;
  z-index:1;display:flex;align-items:center;justify-content:center}
.cv-tg .gap span{font-family:var(--cv-mono);font-size:7.5px;letter-spacing:.08em;color:rgba(15,23,42,.38)}
.cv-tg .nowl{position:absolute;left:0;right:0;height:0;z-index:3}
.cv-tg .nowl .ln{position:absolute;left:0;right:0;top:0;height:1.5px;
  background:linear-gradient(90deg,rgba(13,148,136,.95),rgba(13,148,136,.15))}
.cv-tg .nowl .tag{position:absolute;right:2px;top:-9px;font-family:var(--cv-mono);font-size:7px;
  letter-spacing:.08em;color:#fff;background:var(--cv-teal-deep);border-radius:3px;padding:1px 4px}
.cv-emptytg{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;
  text-align:center;padding:16px 8px;color:var(--cv-ink2)}
.cv-emptytg .e1{font-family:var(--cv-mono);font-size:8px;letter-spacing:.14em;text-transform:uppercase;color:var(--cv-ink3)}
.cv-emptytg .e2{font-size:12px}
.cv-allday{display:flex;align-items:center;gap:7px;padding:5px 7px;border:1px dashed rgba(15,23,42,.28);
  border-radius:7px;background:linear-gradient(180deg,#f9fcfe,#f3f8fc);font-size:11px;font-weight:520;
  cursor:pointer;text-align:left;font-family:inherit;color:inherit;width:100%}
.cv-allday .sw{width:8px;height:8px;border-radius:2px;flex:none}
.cv-allday .lbl{margin-left:auto;font-family:var(--cv-mono);font-size:7px;letter-spacing:.1em;
  text-transform:uppercase;color:var(--cv-ink3)}
.cv-rlist{display:none}
.btn{height:30px;padding:0 12px;border-radius:8px;border:1px solid var(--cv-hair);background:#fff;
  color:var(--cv-ink);font-size:12px;font-weight:520;cursor:pointer;display:inline-flex;align-items:center}
.btn:hover{background:#f7fafd}
.btn.primary{background:linear-gradient(180deg,#0ea5e9,#0284c7);border-color:#0284c7;color:#fff;
  box-shadow:0 8px 18px -12px rgba(2,132,199,.9)}
.btn.primary:hover{background:linear-gradient(180deg,#0b9be0,#0279b8)}
.cv-cu{flex:none;padding:11px 14px}
.cv-cu .row{display:flex;align-items:center;gap:8px;font-size:11.5px;color:var(--cv-ink2);padding:4px 0}
.cv-cu .row .sw{width:7px;height:7px;border-radius:2px;flex:none}
.cv-cu .row b{margin-left:auto;font-family:var(--cv-mono);font-size:9px;color:var(--cv-ink);font-weight:400}
.cv-cu .empty{font-size:11.5px;color:var(--cv-ink3);padding:2px 0 4px}

/* ---- phone: one column, day rail becomes a list ---- */
@media (max-width:900px){
  .cv-wrap{padding:10px 12px 16px}
  .cv-root{display:flex;flex-direction:column;gap:10px}
  .cv-rail{grid-template-rows:auto auto}
  .cv-tg{display:none}
  .cv-rlist{display:block}
  .cv-drbody{overflow:visible}
  .cv-dr{flex:none}
  .cv-legend{gap:9px;padding:7px 12px}
  .cv-head{padding:10px 12px}
  .cv-title{font-size:15px}
  .cv-grid{grid-auto-rows:64px}
  .cv-dow div:first-child{display:none}
  .cv-dow{grid-template-columns:repeat(7,1fr)}
  .cv-grid{grid-template-columns:repeat(7,1fr)}
  .cv-wn{display:none}
  .cv-cell{padding:4px;flex-direction:row;flex-wrap:wrap;gap:3px;align-content:flex-start}
  .cv-cell .cv-d{font-size:9px;width:100%}
  .cv-chip{width:7px;height:7px;min-height:7px;padding:0;border-radius:2px;background:transparent!important}
  .cv-chip i{width:7px;height:7px;border-radius:2px}
  .cv-chip span{display:none}
  .cv-more{font-size:7px;padding:0}
}

/* ---- editor shell (both presentations) ---- */
.ce-scrim{position:fixed;inset:0;background:rgba(15,23,42,.32);z-index:60;border:0;padding:0}
.ce-dlg{position:fixed;z-index:61;display:flex;flex-direction:column;overflow:hidden;background:#fff;
  border:1px solid var(--cv-hair);color:var(--cv-ink);font-family:inherit;
  transition:opacity .14s ease,transform .16s ease}
.ce-dlg.dialog{left:50%;top:50%;transform:translate(-50%,-50%);width:min(560px,calc(100vw - 40px));
  max-height:calc(100vh - 56px);border-radius:16px;box-shadow:var(--cv-shadow-lift)}
.ce-dlg.drawer{right:0;top:0;bottom:0;left:auto;height:100vh;max-height:100vh;width:min(430px,100vw);
  border-radius:0;border-left:1px solid var(--cv-hair);border-top:0;border-right:0;border-bottom:0;
  box-shadow:-24px 0 50px -30px rgba(15,23,42,.45)}
@media (prefers-reduced-motion:reduce){ .ce-dlg{transition:none} }

.ce-head{padding:15px 18px 13px;border-bottom:1px solid var(--cv-hair-soft);flex:none;display:flex;
  align-items:center;gap:10px}
.ce-dlg.drawer .ce-head{padding-top:18px}
.ce-head .lbl{flex:none;font-family:var(--cv-mono);font-size:8.5px;letter-spacing:.14em;
  text-transform:uppercase;color:var(--cv-ink3)}
.ce-head .sum{font-family:var(--cv-mono);font-size:8.5px;color:var(--cv-ink2);letter-spacing:.04em;
  margin-left:auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ce-x{width:30px;height:30px;border-radius:8px;border:1px solid var(--cv-hair);background:#fff;
  display:grid;place-items:center;color:var(--cv-ink2);cursor:pointer;flex:none}
.ce-x:hover{background:#f7fafd;color:var(--cv-ink)}
.ce-body{padding:16px 18px 4px;overflow:auto;min-height:0;flex:1}
.ce-fld{margin-bottom:14px}
.ce-fl{display:flex;align-items:center;gap:6px;margin-bottom:6px}
.ce-fl .lbl{flex:1;font-family:var(--cv-mono);font-size:8.5px;letter-spacing:.14em;
  text-transform:uppercase;color:var(--cv-ink3)}
.ce-fl .hint{font-family:var(--cv-mono);font-size:8px;color:var(--cv-ink3)}
.ce-title{width:100%;border:0;border-bottom:1px solid var(--cv-hair);padding:2px 0 8px;font-size:19px;
  font-weight:560;letter-spacing:-.015em;color:var(--cv-ink);outline:none;background:none}
.ce-title::placeholder{color:rgba(15,23,42,.28)}
.ce-title:focus{border-bottom-color:var(--cv-ice)}
.ce-box{border:1px solid var(--cv-hair);border-radius:10px;background:#fff;padding:8px 10px;
  display:flex;align-items:center;gap:8px;min-height:38px;width:100%}
.ce-box .v{font-size:12.5px;font-weight:520;letter-spacing:-.005em}
.ce-box .s{font-family:var(--cv-mono);font-size:8px;color:var(--cv-ink3);letter-spacing:.05em;margin-top:1px;
  text-transform:uppercase}
.ce-box .ico{width:16px;height:16px;flex:none;color:var(--cv-ink2)}
.ce-box.asbtn{cursor:pointer;text-align:left;font:inherit;color:inherit}
.ce-switch{width:34px;height:19px;border-radius:12px;background:rgba(15,23,42,.16);position:relative;
  flex:none;cursor:pointer;border:0;padding:0}
.ce-switch i{position:absolute;top:2px;left:2px;width:15px;height:15px;border-radius:50%;background:#fff;
  box-shadow:0 1px 3px rgba(15,23,42,.35);transition:left .15s}
.ce-switch.on{background:linear-gradient(180deg,#0ea5e9,#0284c7)}
.ce-switch.on i{left:17px}
@media (prefers-reduced-motion:reduce){ .ce-switch i{transition:none} }
.ce-two{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.ce-timebox{display:grid;grid-template-columns:1fr 12px 1fr;align-items:center;gap:0;padding:4px 8px}
.ce-timebox .in{width:100%;border:0;background:none;outline:none;text-align:center;
  font-family:var(--cv-mono);font-size:13px;letter-spacing:.01em;color:var(--cv-ink);padding:0}
.ce-timebox .in::-webkit-calendar-picker-indicator{display:none}
.ce-timebox .cap{font-family:var(--cv-mono);font-size:8px;color:var(--cv-ink3);text-align:center;
  letter-spacing:.06em;text-transform:uppercase;margin-top:1px}
.ce-timebox .dash{color:var(--cv-ink3);font-size:11px;text-align:center}
/* DatePicker sits inside the mockup's .box */
.ce-datebox{padding:2px 6px}
.ce-datebox .dp-root{flex:1;min-width:0}
.ce-datebox .dp-trigger{border:0;background:none;height:32px;padding:0;width:100%;justify-content:flex-start;
  display:flex;align-items:center;gap:8px;cursor:pointer;font:inherit;color:inherit}
.ce-datebox .dp-value{font-size:12.5px;font-weight:520}
.ce-pal{display:flex;gap:7px;flex-wrap:wrap}
.ce-pal .c{display:flex;align-items:center;gap:6px;height:30px;padding:0 9px;border:1px solid var(--cv-hair);
  border-radius:8px;background:#fff;font-family:var(--cv-mono);font-size:8px;letter-spacing:.08em;
  text-transform:uppercase;color:var(--cv-ink2);cursor:pointer}
.ce-pal .c .sw{width:9px;height:9px;border-radius:2.5px;flex:none}
.ce-pal .c.on{border-color:rgba(14,165,233,.55);background:var(--cv-ice-wash);color:var(--cv-ink);
  box-shadow:0 0 0 1px rgba(14,165,233,.25)}
/* tags: manage pill, edit affordance, dashed add chip, inline panel */
.ce-tg-ln{flex:1;height:1px;background:var(--cv-hair)}
.ce-tg-mini{height:22px;padding:0 9px;border:1px solid var(--cv-hair);border-radius:6px;background:#fff;
  font-family:var(--cv-mono);font-size:7.5px;letter-spacing:.1em;text-transform:uppercase;
  color:var(--cv-ink2);cursor:pointer}
.ce-tg-mini:hover{border-color:rgba(14,165,233,.55);color:var(--cv-ice-deep)}
.ce-tg-mini.on{background:var(--cv-ice-wash);border-color:rgba(14,165,233,.55);color:var(--cv-ice-deep)}
.ce-pal .c .x{display:none;margin-left:7px;font-style:normal;font-size:10px;color:var(--cv-ice-deep);line-height:1}
.ce-pal.editing .c .x{display:inline}
.ce-pal.editing .c:hover{border-color:rgba(14,165,233,.7)}
.ce-pal .c.add{border-style:dashed;border-color:rgba(14,165,233,.45);
  background:var(--cv-ice-wash);color:var(--cv-ice-deep)}
.ce-tg-editor{margin-top:10px;border:1px solid rgba(14,165,233,.30);border-radius:11px;
  background:linear-gradient(180deg,#f8fcff,#f2f8fd);padding:10px 11px 9px}
.ce-tg-row{display:flex;align-items:center;gap:8px;margin-bottom:8px}
.ce-tg-row .k{font-family:var(--cv-mono);font-size:7.5px;letter-spacing:.13em;text-transform:uppercase;
  color:var(--cv-ink3);width:50px;flex:none}
.ce-tg-in{height:30px;border:1px solid var(--cv-hair);border-radius:8px;background:#fff;padding:0 9px;
  font-family:var(--cv-display);font-size:12.5px;color:var(--cv-ink);outline:none;flex:1 1 auto;min-width:0}
.ce-tg-in.col{flex:0 1 172px;font-family:var(--cv-mono);font-size:11.5px;letter-spacing:.02em}
.ce-tg-in:focus{border-color:rgba(14,165,233,.55);box-shadow:0 0 0 3px rgba(14,165,233,.10)}
.ce-tg-chip{width:26px;height:26px;border-radius:7px;flex:none;
  box-shadow:inset 0 0 0 1px rgba(15,23,42,.14),0 0 0 2px #fff,0 0 0 3px rgba(15,23,42,.22)}
.ce-tg-sws{display:flex;gap:6px;flex-wrap:wrap}
.ce-tg-sw{width:24px;height:24px;border-radius:7px;cursor:pointer;border:0;padding:0;
  box-shadow:inset 0 0 0 1px rgba(15,23,42,.12)}
.ce-tg-sw.on{box-shadow:0 0 0 2px #fff,0 0 0 3.5px var(--cv-ink)}
.ce-tg-note{font-family:var(--cv-mono);font-size:8px;letter-spacing:.03em;color:var(--cv-ink3);
  margin:0 0 9px 58px}
.ce-tg-note.bad{color:#b91c1c}
.ce-tg-err{font-family:var(--cv-mono);font-size:8px;letter-spacing:.03em;color:#b91c1c;
  margin:0 0 9px 58px}
.ce-tg-ask{font-family:var(--cv-mono);font-size:8.5px;letter-spacing:.03em;color:#b91c1c;
  margin:0 0 9px 58px;line-height:1.5}
.ce-tg-act{display:flex;align-items:center;gap:7px}
.ce-tg-act .sp{flex:1}
.ce-tg-act .del{color:#b91c1c;border-color:rgba(239,68,68,.28);background:#fff}
.ce-tg-act .del:hover{background:#fff5f5}
.ce-tg-hint{font-family:var(--cv-mono);font-size:7.5px;letter-spacing:.04em;color:var(--cv-ink3);
  margin-top:7px;line-height:1.5}
textarea.ce-notes{width:100%;min-height:64px;border:1px solid var(--cv-hair);border-radius:10px;background:#fff;
  padding:9px 10px;font-size:12px;color:var(--cv-ink);resize:none;outline:none;font-family:inherit}
textarea.ce-notes:focus{border-color:rgba(14,165,233,.55);box-shadow:0 0 0 3px rgba(14,165,233,.10)}

/* one collapsed group */
.ce-more{border:1px solid var(--cv-hair);border-radius:11px;background:linear-gradient(180deg,#fcfdff,#f8fafd);
  margin-bottom:14px;overflow:hidden}
.ce-more > summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:8px;padding:11px 12px;
  font-family:var(--cv-mono);font-size:8.5px;letter-spacing:.12em;text-transform:uppercase;color:var(--cv-ink2)}
.ce-more > summary::-webkit-details-marker{display:none}
.ce-more > summary .when{margin-left:auto;font-size:8px;color:var(--cv-ink3);letter-spacing:.06em}
.ce-more > summary .chev{transition:transform .15s ease;color:var(--cv-ink3)}
.ce-more[open] > summary .chev{transform:rotate(180deg)}
@media (prefers-reduced-motion:reduce){ .ce-more > summary .chev{transition:none} }
.ce-more .inner{padding:2px 12px 12px;display:grid;gap:12px}
.ce-repeat{display:flex;gap:6px;flex-wrap:wrap}
.ce-repeat .p{height:28px;padding:0 10px;border:1px solid var(--cv-hair);border-radius:8px;background:#fff;
  font-size:11.5px;color:var(--cv-ink2);cursor:pointer;font-family:inherit}
.ce-repeat .p.on{background:var(--cv-panel3);color:var(--cv-ink);font-weight:540;border-color:rgba(15,23,42,.16)}
/* "On the [2nd][Tuesday]" — the monthly-weekday rule's own compact row */
.ce-mwd{display:flex;align-items:center;gap:6px;flex-wrap:wrap;
  font-family:var(--cv-mono);font-size:9px;letter-spacing:.08em;text-transform:uppercase;color:var(--cv-ink3)}
.ce-mwd select{height:28px;padding:0 22px 0 8px;border:1px solid var(--cv-hair);border-radius:8px;
  background:#fff;color:var(--cv-ink);font-family:inherit;font-size:11px;letter-spacing:.02em;
  text-transform:none;cursor:pointer;appearance:none;
  background-image:linear-gradient(45deg,transparent 50%,var(--cv-ink3) 50%),linear-gradient(135deg,var(--cv-ink3) 50%,transparent 50%);
  background-position:calc(100% - 12px) 12px,calc(100% - 8px) 12px;
  background-size:4px 4px,4px 4px;background-repeat:no-repeat}
.ce-mwd select:focus{border-color:rgba(14,165,233,.55);box-shadow:0 0 0 3px rgba(14,165,233,.10);outline:none}
.ce-summary{display:flex;align-items:center;gap:9px;padding:9px 11px;border-radius:10px;
  background:linear-gradient(180deg,#f7fbff,#f2f8fd);border:1px solid rgba(14,165,233,.22);
  font-family:var(--cv-mono);font-size:9px;letter-spacing:.04em;color:var(--cv-ice-deep)}
.ce-summary b{color:var(--cv-ink);font-weight:500}
.ce-foot{flex:none;display:flex;align-items:center;gap:8px;padding:12px 18px;border-top:1px solid var(--cv-hair-soft);
  background:#fcfdfe}
.ce-foot .del{color:#b91c1c;border-color:rgba(239,68,68,.28);background:#fff}
.ce-foot .del:hover{background:#fff5f5}
.ce-foot .sp{flex:1}
.ce-err{font-size:11.5px;color:#b91c1c;padding:0 0 10px}
.ce-zone{width:100%;border:1px solid var(--cv-hair);border-radius:10px;background:#fff;padding:8px 10px;
  font-family:var(--cv-mono);font-size:11px;color:var(--cv-ink);outline:none}
.ce-zone:focus{border-color:rgba(14,165,233,.55);box-shadow:0 0 0 3px rgba(14,165,233,.10)}

@media (max-width:900px){
  .ce-dlg.dialog,.ce-dlg.drawer{left:0;right:0;top:0;bottom:0;width:100vw;max-width:none;height:100%;
    max-height:100vh;transform:none;border-radius:0;border:0;box-shadow:none}
  .ce-body{padding:14px 15px 4px}
  .ce-head{padding:14px 15px 12px}
  .ce-foot{padding:12px 15px calc(12px + env(safe-area-inset-bottom));position:sticky;bottom:0}
  .ce-foot .btn,.ce-x{min-height:44px}
  /* every control in the editor is a finger target on a phone */
  .ce-x{width:44px}
  .ce-datebox .dp-trigger{height:44px}
  .ce-repeat .p{height:44px}
  .cv-iconbtn{width:44px;height:44px}
  .ce-two{grid-template-columns:1fr;gap:10px}
  .ce-title{font-size:17px;min-height:44px;padding:6px 0 8px}
  .ce-timebox .in{min-height:44px}
  .ce-zone{min-height:44px}
  /* tags: the whole tag field is a finger target on a phone */
  .ce-tg-mini{min-height:44px}
  .ce-pal .c{min-height:44px}
  .ce-tg-in{min-height:44px}
  /* swatches stay in ONE row on a phone (the render's layout): share the
     available width, stay square, cap at 44px when there is room */
  .ce-tg-sw{flex:1 1 0;min-width:22px;max-width:44px;height:auto;aspect-ratio:1/1}
  .ce-tg-chip{width:34px;height:34px}
  .ce-tg-note,.ce-tg-err,.ce-tg-ask{margin-left:0}
  .ce-tg-act .btn{min-height:44px}
}
`;

/* ------------------------------------------------------------------ */
/* month board                                                         */
/* ------------------------------------------------------------------ */

const RAIL_START = 8 * 60;
const RAIL_END = 18 * 60;
const RAIL_SPAN = RAIL_END - RAIL_START;
const MIN_GAP = 45;

/** Reminders are the only row type that carries the bell. */
const isReminder = (kind: CalDayItem["kind"]) => kind === "reminder";

/** Reminder/deadline rows are a single instant, never a start–end range. */
const isPointInTime = (kind: CalDayItem["kind"]) =>
  kind === "reminder" || kind === "deadline";

function MonthChip({
  item,
  onOpen,
}: {
  item: CalDayItem;
  onOpen: (item: CalDayItem) => void;
}) {
  return (
    <button
      type="button"
      className="cv-chip"
      style={{ background: wash(item.color, 0.11) }}
      title={item.tooltip}
      onClick={(e) => {
        e.stopPropagation();
        onOpen(item);
      }}
    >
      <i style={{ background: item.color }} />
      {isReminder(item.kind) ? <BellIcon /> : null}
      <span>{item.title}</span>
    </button>
  );
}

function DayRail({
  model,
  allDayLabel,
  emptyDayHint,
  freeLabel,
  nowLabel,
  labelsEmpty,
  onOpenItem,
}: {
  model: CalRailModel;
  allDayLabel: string;
  emptyDayHint: string;
  freeLabel: (minutes: number) => string;
  nowLabel: (time: string) => string;
  labelsEmpty: string;
  onOpenItem: (item: CalDayItem) => void;
}) {
  const allDay = model.items.filter((i) => i.allDay);
  const timed = model.items.filter((i) => !i.allDay && i.startMin !== null);
  const nowMin = model.nowMin;

  /* free windows over the working day — the scheduling question people ask */
  const gaps: Array<[number, number]> = [];
  let cursor = RAIL_START;
  for (const item of timed) {
    const start = item.startMin as number;
    const end = Math.min(item.endMin ?? start, RAIL_END);
    if (start - cursor >= MIN_GAP) gaps.push([cursor, start]);
    cursor = Math.max(cursor, end);
  }
  if (RAIL_END - cursor >= MIN_GAP) gaps.push([cursor, RAIL_END]);

  const hourMarks = Array.from({ length: RAIL_END / 60 - RAIL_START / 60 + 1 }, (_, i) => RAIL_START / 60 + i);

  return (
    <>
      <div className="cv-drhead">
        <div className="cv-drdate">
          <span className="dw">{model.dowLabel}</span>
          <span className="dd">{model.dayLabel}</span>
          <span className="mo">{model.monthLabel}</span>
        </div>
        <div className="cv-drmeta">
          <span className="pill">{model.weekLabel}</span>
          <span>{model.meta}</span>
        </div>
      </div>

      <div className="cv-drbody">
        {allDay.map((item) => (
          <button key={item.id} type="button" className="cv-allday" onClick={() => onOpenItem(item)}>
            <span className="sw" style={{ background: item.color }} />
            <span>{item.title}</span>
            <span className="lbl">{allDayLabel}</span>
          </button>
        ))}

        {!model.items.length ? (
          <div className="cv-emptytg">
            <div className="e1">{labelsEmpty}</div>
            <div className="e2">{emptyDayHint}</div>
          </div>
        ) : (
          <div className="cv-tg">
            <div className="gut">
              {hourMarks.map((h, i) =>
                i < hourMarks.length - 1 ? (
                  <span key={h} style={{ top: `${((h * 60 - RAIL_START) / RAIL_SPAN) * 100}%` }}>
                    {pad2(h)}:00
                  </span>
                ) : null,
              )}
            </div>
            <div className="track">
              {hourMarks.map((h, i) =>
                i < hourMarks.length - 1 ? (
                  <i key={h} style={{ top: `${((h * 60 - RAIL_START) / RAIL_SPAN) * 100}%` }} />
                ) : null,
              )}

              {gaps.map(([a, b]) => (
                <div
                  key={`gap-${a}`}
                  className="gap"
                  style={{
                    top: `${((a - RAIL_START) / RAIL_SPAN) * 100}%`,
                    height: `${((b - a) / RAIL_SPAN) * 100}%`,
                  }}
                >
                  <span>{freeLabel(b - a)}</span>
                </div>
              ))}

              {timed.map((item) => {
                const start = item.startMin as number;
                const end = item.endMin ?? start + 30;
                const top = Math.max(0, ((start - RAIL_START) / RAIL_SPAN) * 100);
                const height = Math.max(7, ((Math.min(end, RAIL_END) - Math.max(start, RAIL_START)) / RAIL_SPAN) * 100);
                return (
                  <button
                    key={item.id}
                    type="button"
                    className="blk"
                    style={
                      {
                        top: `${top}%`,
                        height: `${height}%`,
                        "--c": item.color,
                        borderColor: wash(item.color, 0.2),
                      } as CSSProperties
                    }
                    title={item.tooltip}
                    onClick={() => onOpenItem(item)}
                  >
                    <div className="tt">
                      {isReminder(item.kind) ? (
                        <BellIcon style={{ marginRight: 4, verticalAlign: "-1px" }} />
                      ) : null}
                      {item.title}
                    </div>
                    <div className="mt">
                      {item.time}
                      {item.end && !isPointInTime(item.kind) ? ` – ${item.end}` : ""}
                      {item.category ? ` · ${item.category}` : ""}
                    </div>
                  </button>
                );
              })}

              {nowMin !== null && nowMin > RAIL_START && nowMin < RAIL_END ? (
                <div className="nowl" style={{ top: `${((nowMin - RAIL_START) / RAIL_SPAN) * 100}%` }}>
                  <div className="ln" />
                  <div className="tag">{nowLabel(`${pad2(Math.floor(nowMin / 60))}:${pad2(nowMin % 60)}`)}</div>
                </div>
              ) : null}
            </div>
          </div>
        )}

        {/* phones get the same day as a plain list */}
        <div className="cv-rlist">
          {model.items.map((item) => {
            /* the tag names the category; an uncategorised row has none, and
               printing ALL-DAY on a timed row was a lie — show nothing then */
            const tag = item.category || (item.allDay ? allDayLabel : "");
            return (
              <div key={item.id} className="cv-allday" style={{ marginBottom: 6, cursor: "default" }}>
                <span className="sw" style={{ background: item.color }} />
                <span>
                  {isReminder(item.kind) ? (
                    <BellIcon style={{ marginRight: 4, verticalAlign: "-1px" }} />
                  ) : null}
                  {item.title}
                  {item.allDay
                    ? ""
                    : ` · ${item.time}${item.end && !isPointInTime(item.kind) ? ` – ${item.end}` : ""}`}
                </span>
                {tag ? <span className="lbl">{tag}</span> : null}
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}

export function CalMonthBoard(props: CalMonthBoardProps) {
  const {
    monthName,
    year,
    subLine,
    weekdays,
    weekHeadLabel,
    days,
    selectedKey,
    todayKey,
    legend,
    comingUp,
    comingUpLabel,
    allDayLabel,
    emptyDayHint,
    moreLabel,
    freeLabel,
    nowLabel,
    rail,
    onPrev,
    onNext,
    onSelectDay,
    onOpenItem,
  } = props;

  /* the grid is row-major: 1 week label + 7 cells per row */
  const rows: CalDay[][] = [];
  for (let i = 0; i < days.length; i += 7) rows.push(days.slice(i, i + 7));

  return (
    <div className="cv-root">
      <section className="cv-panel">
        <div className="cv-head">
          <div>
            <div className="cv-title">
              <b>{monthName}</b> {year}
            </div>
            <div className="cv-sub">{subLine}</div>
          </div>
          <div className="cv-nav">
            <button type="button" className="cv-iconbtn" aria-label={weekHeadLabel} onClick={onPrev}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M15 5l-7 7 7 7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            <button type="button" className="cv-iconbtn" aria-label={weekHeadLabel} onClick={onNext}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M9 5l7 7-7 7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
        </div>

        {legend.length ? (
          <div className="cv-legend">
            {legend.map((entry) => (
              <span key={entry.label + entry.color} className="it">
                <span className="sw" style={{ background: entry.color }} />
                {entry.label}
              </span>
            ))}
            <span className="it" style={{ marginLeft: "auto" }}>
              <span
                className="sw"
                style={{ background: "#fff", border: "1px dashed rgba(15,23,42,.35)" }}
              />
              {allDayLabel}
            </span>
          </div>
        ) : null}

        <div className="cv-dow">
          <div>{weekHeadLabel}</div>
          {weekdays.map((d) => (
            <div key={d}>{d}</div>
          ))}
        </div>

        <div className="cv-grid">
          {rows.map((row) => (
            <FragmentRow
              key={row[0]?.key ?? Math.random()}
              row={row}
              selectedKey={selectedKey}
              todayKey={todayKey}
              moreLabel={moreLabel}
              onSelectDay={onSelectDay}
              onOpenItem={onOpenItem}
            />
          ))}
        </div>
      </section>

      <div className="cv-rail">
        <section className="cv-panel cv-dr">
          <DayRail
            model={rail}
            allDayLabel={allDayLabel}
            emptyDayHint={emptyDayHint}
            freeLabel={freeLabel}
            nowLabel={nowLabel}
            labelsEmpty={rail.meta}
            onOpenItem={onOpenItem}
          />
        </section>

        <section className="cv-panel cv-cu">
          <div className="cv-lbl" style={{ marginBottom: 6 }}>
            {comingUpLabel}
          </div>
          {comingUp.length ? (
            comingUp.map((item) => (
              <div key={item.id} className="row">
                <span className="sw" style={{ background: item.color }} />
                {item.kind === "reminder" ? <BellIcon /> : null}
                {item.title}
                <b>{item.when}</b>
              </div>
            ))
          ) : (
            <div className="empty">{emptyDayHint}</div>
          )}
        </section>
      </div>
    </div>
  );
}

/** One week row: the week number, then seven cells. */
function FragmentRow({
  row,
  selectedKey,
  todayKey,
  moreLabel,
  onSelectDay,
  onOpenItem,
}: {
  row: CalDay[];
  selectedKey: string;
  todayKey: string;
  moreLabel: (hidden: number) => string;
  onSelectDay: (key: string) => void;
  onOpenItem: (item: CalDayItem) => void;
}) {
  const first = row[0];
  return (
    <>
      <div className="cv-wn">{first ? `W${first.isoWeek}` : ""}</div>
      {row.map((day) => {
        const shown = day.items.slice(0, 3);
        const hidden = day.items.length - shown.length;
        const classes = ["cv-cell"];
        if (day.out) classes.push("out");
        if (day.weekend) classes.push("wkend");
        if (day.key === todayKey) classes.push("today");
        if (day.key === selectedKey) classes.push("sel");
        return (
          <div
            key={day.key}
            className={classes.join(" ")}
            role="button"
            tabIndex={0}
            aria-label={day.key}
            onClick={() => onSelectDay(day.key)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onSelectDay(day.key);
              }
            }}
          >
            <div className="cv-d">
              <span>{day.dateNumber}</span>
              {day.dateNumber === 1 && day.monthShort ? <span className="wk">{day.monthShort}</span> : null}
            </div>
            {shown.map((item) => (
              <MonthChip key={item.id} item={item} onOpen={onOpenItem} />
            ))}
            {hidden > 0 ? (
              <button
                type="button"
                className="cv-more"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectDay(day.key);
                }}
              >
                {moreLabel(hidden)}
              </button>
            ) : null}
          </div>
        );
      })}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* editor                                                              */
/* ------------------------------------------------------------------ */

const REPEAT_ORDER = ["none", "daily", "weekly", "monthly", "yearly"] as const;
type PillRepeat = (typeof REPEAT_ORDER)[number];

/* The monthly-weekday row's vocabulary. English on purpose: the 15 catalogues
   carry no ordinal or weekday list for the editor yet, and inventing keys here
   would put an untranslated string in every locale. */
export const OCCURRENCE_ORDINALS: readonly { value: number; label: string }[] = [
  { value: 1, label: "1st" },
  { value: 2, label: "2nd" },
  { value: 3, label: "3rd" },
  { value: 4, label: "4th" },
  { value: -1, label: "Last" },
];
export const OCCURRENCE_WEEKDAYS: readonly string[] = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

/**
 * "monthly-weekday" (2nd Tuesday) has no pill of its own — the weekday steppers
 * were removed by design. The Monthly pill lights up for it, the row "On the
 * [2nd][Tuesday]" lives in the collapsed group, and the stored rule is left
 * untouched unless the user actually re-picks a rule.
 */
function pillRepeatFor(rule: CalDraft["repeat"]): PillRepeat {
  return rule === "monthly-weekday" ? "monthly" : rule;
}

export function CalEditor(props: CalEditorProps) {
  const {
    open,
    presentation,
    mode,
    draft,
    tags,
    links,
    timezoneHint,
    summary,
    dateHint,
    durationLabel,
    repeatSummary,
    zones,
    labels,
    saving,
    error,
    onChange,
    onSave,
    onDelete,
    onClose,
  } = props;

  const titleRef = useRef<HTMLInputElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  /* focus the title on open, restore focus on close */
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      titleRef.current?.focus({ preventScroll: true });
      bodyRef.current?.scrollTo({ top: 0 });
    }, 60);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  const repeatLabel =
    draft.repeat === "none"
      ? labels.repeatNone
      : draft.repeat === "daily"
        ? labels.repeatDaily
        : draft.repeat === "weekly"
          ? labels.repeatWeekly
          : draft.repeat === "yearly"
            ? labels.repeatYearly
            : labels.repeatMonthly;

  const repeatLabelFor = (value: PillRepeat) =>
    value === "none"
      ? labels.repeatNone
      : value === "daily"
        ? labels.repeatDaily
        : value === "weekly"
          ? labels.repeatWeekly
          : value === "monthly"
            ? labels.repeatMonthly
            : labels.repeatYearly;

  const activePill = pillRepeatFor(draft.repeat);
  /** A reminder or deadline has one instant: no end date, no end time. */
  const singleInstant = draft.kind === "reminder" || draft.kind === "deadline";

  return (
    <>
      <button type="button" className="ce-scrim" aria-label={labels.close} onClick={onClose} tabIndex={-1} />
      <section
        className={`ce-dlg ${presentation}`}
        role="dialog"
        aria-modal="true"
        aria-label={mode === "create" ? labels.newTitle : labels.editTitle}
      >
        <div className="ce-head">
          <span className="lbl">{mode === "create" ? labels.newTitle : labels.editTitle}</span>
          <span className="sum">{summary}</span>
          <button type="button" className="ce-x" aria-label={labels.close} onClick={onClose}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <div className="ce-body" ref={bodyRef}>
          {/* 1 — type: first-class Event / Reminder / Deadline, above the title */}
          <div className="ce-fld">
            <div className="ce-fl">
              <span className="lbl">{labels.type}</span>
            </div>
            <div className="ce-repeat">
              {(["event", "reminder", "deadline"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  className={`p${draft.kind === value ? " on" : ""}`}
                  onClick={() => onChange({ kind: value })}
                >
                  {value === "event"
                    ? labels.typeEvent
                    : value === "reminder"
                      ? labels.typeReminder
                      : labels.typeDeadline}
                </button>
              ))}
            </div>
          </div>

          {/* 2 — title */}
          <div className="ce-fld">
            <input
              ref={titleRef}
              className="ce-title"
              value={draft.title}
              placeholder={labels.titlePlaceholder}
              aria-label={labels.titlePlaceholder}
              onChange={(e) => onChange({ title: e.target.value })}
            />
          </div>

          {/* 3 — all-day switch */}
          <div className="ce-fld">
            <div className="ce-fl">
              <span className="lbl">{labels.allDay}</span>
            </div>
            <button
              type="button"
              className="ce-box asbtn"
              aria-pressed={draft.allDay}
              onClick={() => onChange({ allDay: !draft.allDay })}
            >
              <span className={`ce-switch${draft.allDay ? " on" : ""}`}>
                <i />
              </span>
              <span>
                <span className="v">{draft.allDay ? labels.allDayOn : labels.allDayOff}</span>
                <span className="s" style={{ display: "block" }}>
                  {draft.allDay ? labels.allDay : `${labels.start} + ${labels.end}`}
                </span>
              </span>
            </button>
          </div>

          {/* 4 — start / end. A cross-date span keeps its own end date; a
              reminder/deadline hides every end control. */}
          <div className="ce-fld">
            <div className="ce-fl">
              <span className="lbl">{labels.startDate}</span>
              {durationLabel ? <span className="hint">{durationLabel}</span> : null}
            </div>
            <div className="ce-box ce-datebox">
              <svg className="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                <rect x="3" y="5" width="18" height="16" rx="2.4" />
                <path d="M3 10h18M8 3v4M16 3v4" />
              </svg>
              <DatePicker value={draft.date} onChange={(next) => onChange({ date: next ?? draft.date })} mode="date" />
              {dateHint ? <span className="s" style={{ marginLeft: "auto" }}>{dateHint}</span> : null}
            </div>

            {draft.allDay ? null : (
              <div className="ce-box ce-timebox" style={{ marginTop: 10 }}>
                <div>
                  <input
                    className="in"
                    type="time"
                    value={draft.time}
                    aria-label={labels.start}
                    onChange={(e) => onChange({ time: e.target.value })}
                  />
                  <div className="cap">{labels.start}</div>
                </div>
                {singleInstant ? null : (
                  <>
                    <div className="dash">→</div>
                    <div>
                      <input
                        className="in"
                        type="time"
                        value={draft.endTime}
                        aria-label={labels.end}
                        onChange={(e) => onChange({ endTime: e.target.value })}
                      />
                      <div className="cap">{labels.end}</div>
                    </div>
                  </>
                )}
              </div>
            )}

            {singleInstant ? null : (
              <>
                <div className="ce-fl" style={{ marginTop: 10 }}>
                  <span className="lbl">{labels.endDate}</span>
                </div>
                <div className="ce-box ce-datebox">
                  <svg className="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
                    <rect x="3" y="5" width="18" height="16" rx="2.4" />
                    <path d="M3 10h18M8 3v4M16 3v4" />
                  </svg>
                  <DatePicker
                    value={draft.endDate || draft.date}
                    onChange={(next) => onChange({ endDate: next ?? (draft.endDate || draft.date) })}
                    mode="date"
                  />
                </div>
              </>
            )}
          </div>

          {/* 5 — tags */}
          {tags}

          {/* 4b — Links: relations attach to the event once and show on the
              other ends too (stage 13c). Render order per r2-eventpopup:
              LINKS sits directly above NOTES. */}
          {links}

          {/* 5 — notes */}
          <div className="ce-fld">
            <div className="ce-fl">
              <span className="lbl">{labels.notes}</span>
            </div>
            <textarea
              className="ce-notes"
              value={draft.notes}
              placeholder={labels.notesPlaceholder}
              onChange={(e) => onChange({ notes: e.target.value })}
            />
          </div>

          {/* 6 — one collapsed group */}
          <details className="ce-more">
            <summary>
              <svg className="chev" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {labels.moreTitle}
              <span className="when">{repeatLabel}</span>
            </summary>
            <div className="inner">
              <div>
                <div className="ce-fl">
                  <span className="lbl">{labels.repeat}</span>
                </div>
                <div className="ce-repeat">
                  {REPEAT_ORDER.map((value) => (
                    <button
                      key={value}
                      type="button"
                      className={`p${activePill === value ? " on" : ""}`}
                      onClick={() => {
                        /* The Monthly pill also represents monthly-weekday, so
                           re-tapping it must not silently downgrade a stored
                           "2nd Tuesday" to "same date" — the row below is where
                           that rule is edited. Any other pill is a real change. */
                        if (pillRepeatFor(draft.repeat) === value) return;
                        onChange({ repeat: value });
                      }}
                    >
                      {repeatLabelFor(value)}
                    </button>
                  ))}
                </div>
              </div>

              {draft.repeat === "monthly-weekday" ? (
                <div className="ce-mwd">
                  <span>On the</span>
                  <select
                    value={String(draft.repeatOccurrence ?? 1)}
                    aria-label="Which weekday of the month"
                    onChange={(e) => onChange({ repeatOccurrence: Number(e.target.value) })}
                  >
                    {OCCURRENCE_ORDINALS.map((entry) => (
                      <option key={entry.value} value={entry.value}>
                        {entry.label}
                      </option>
                    ))}
                  </select>
                  <select
                    value={String(draft.repeatWeekday ?? 0)}
                    aria-label="Weekday"
                    onChange={(e) => onChange({ repeatWeekday: Number(e.target.value) })}
                  >
                    {OCCURRENCE_WEEKDAYS.map((name, index) => (
                      <option key={name} value={index}>
                        {name}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}

              {draft.repeat !== "none" ? (
                <div>
                  <div className="ce-fl">
                    <span className="lbl">{labels.repeatUntil}</span>
                  </div>
                  <div className="ce-box ce-datebox">
                    <DatePicker
                      value={draft.repeatUntil || null}
                      onChange={(next) => onChange({ repeatUntil: next ?? "" })}
                      mode="date"
                      clearable
                    />
                  </div>
                </div>
              ) : null}

              <div>
                <div className="ce-fl">
                  <span className="lbl">{labels.timezone}</span>
                  <span className="hint">{timezoneHint}</span>
                </div>
                <input
                  className="ce-zone"
                  list="ce-zone-list"
                  value={draft.timezone}
                  placeholder={timezoneHint}
                  onChange={(e) => onChange({ timezone: e.target.value })}
                />
                <datalist id="ce-zone-list">
                  {zones.map((zone) => (
                    <option key={zone} value={zone} />
                  ))}
                </datalist>
              </div>

              {repeatSummary ? (
                <div className="ce-summary">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="12" cy="12" r="9" />
                    <path d="M12 7v5l3 2" strokeLinecap="round" />
                  </svg>
                  <span>{repeatSummary}</span>
                </div>
              ) : null}
            </div>
          </details>

          {error ? <div className="ce-err">{error}</div> : null}
        </div>

        <div className="ce-foot">
          {mode === "edit" ? (
            <button type="button" className="btn del" onClick={onDelete} disabled={saving}>
              {labels.del}
            </button>
          ) : null}
          <span className="sp" />
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            {labels.cancel}
          </button>
          <button type="button" className="btn primary" onClick={onSave} disabled={saving}>
            {saving ? labels.saving : labels.save}
          </button>
        </div>
      </section>
    </>
  );
}
