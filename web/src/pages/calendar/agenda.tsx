import type { CSSProperties } from "react";
import type { CalDayItem } from "./views";
import type { CalMiniDay } from "./week";

/* ---------------------------------------------------------------------------
   Crescent — Calendar · variant C, the AGENDA view (04-calendar-agenda).

   Layout
     .ca-root
       .ca-panel   the 14-day date strip + the grouped agenda body
       .ca-side    the mini month calendar (same one the week grid carries)

   Rules this file obeys
     · the strip is a 14-day window anchored on the selected day: weekday,
       date, and up to three event dots per cell (the mockup's count dots)
     · the body prints one group per day that has something on it and skips
       the empty days entirely — an empty range is one centred message, never
       a column of blanks
     · a row is time (mono, right-aligned) · title + range · category chip,
       with the category colour carried on the row's left bar
     · no new editor: rows hand their item back to the page, which opens the
       shared EventDialog exactly as the month cells and week blocks do
     · no emoji — the plus marks are inline SVG
   ------------------------------------------------------------------------- */

export interface CalAgendaDay {
  key: string;
  dateNumber: number;
  /** "WED" — mono, upper case, already localised */
  dow: string;
  /** "OCT" */
  monthShort: string;
  today: boolean;
  selected: boolean;
  /** colours of the day's first items (three at most) */
  dots: string[];
  count: number;
}

export interface CalAgendaRow {
  id: string;
  /** "09:00" or the all-day word */
  time: string;
  title: string;
  color: string;
  /** "09:00 – 11:30 · 2h 30m" */
  meta: string;
  /** palette label; "" prints no chip */
  category: string;
  /** a task reminder is read-only — it says so on the row */
  reminder: boolean;
  item: CalDayItem;
}

export interface CalAgendaGroup {
  key: string;
  /** "WED" */
  weekday: string;
  /** "28 OCT" */
  dateLabel: string;
  today: boolean;
  /** "2 events" / "1 event" */
  countLabel: string;
  rows: CalAgendaRow[];
}

export interface CalAgendaLabels {
  /** accessible name of the agenda body */
  agenda: string;
  /** accessible name of the 14-day date strip */
  strip: string;
  /** caps line of the empty state */
  emptyTitle: string;
  emptyBody: string;
  prev: string;
  next: string;
}

export interface CalAgendaProps {
  days: CalAgendaDay[];
  groups: CalAgendaGroup[];
  labels: CalAgendaLabels;
  /** mini month calendar — the same one the week grid carries (03) */
  miniMonthLabel: string;
  miniWeekdays: string[];
  miniDays: CalMiniDay[];
  onMiniPrev: () => void;
  onMiniNext: () => void;
  onMiniPick: (key: string) => void;
  onPickDay: (key: string) => void;
  onPrev: () => void;
  onNext: () => void;
  onOpenItem: (item: CalDayItem) => void;
}

/** Hex → rgba. Keeps the chip readable when a colour is not a plain hex. */
function tint(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return "transparent";
  const v = parseInt(m[1], 16);
  return `rgba(${(v >> 16) & 255}, ${(v >> 8) & 255}, ${v & 255}, ${alpha})`;
}

export const AGENDA_CSS = `
.ca-root{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) 300px;
  gap:14px;color:var(--cv-ink);min-width:0}
.ca-panel{border:1px solid var(--cv-hair);border-radius:var(--cv-r);background:rgba(255,255,255,.88);
  box-shadow:var(--cv-shadow);display:flex;flex-direction:column;min-height:0;overflow:hidden}

/* ---- the 14-day strip ---- */
.ca-strip{display:flex;align-items:center;gap:7px;overflow-x:auto;padding:11px 14px;flex:none;
  border-bottom:1px solid var(--cv-hair-soft);
  mask-image:linear-gradient(90deg,#000 0,#000 calc(100% - 34px),transparent 100%);
  -webkit-mask-image:linear-gradient(90deg,#000 0,#000 calc(100% - 34px),transparent 100%)}
.ca-strip::-webkit-scrollbar{height:0}
.ca-strip-nav{flex:none;width:24px;height:40px;border:1px solid var(--cv-hair);border-radius:9px;
  background:#fff;color:var(--cv-ink2);display:grid;place-items:center;cursor:pointer;padding:0}
.ca-strip-nav:hover{background:#f7fafd;color:var(--cv-ink)}
.ca-day{flex:none;width:56px;padding:7px 0 8px;border:1px solid var(--cv-hair);border-radius:11px;
  background:#fff;display:grid;justify-items:center;gap:3px;cursor:pointer;position:relative;
  font-family:inherit;color:inherit}
.ca-day .dw{font-family:var(--cv-mono);font-size:7.5px;letter-spacing:.12em;text-transform:uppercase;
  color:var(--cv-ink3);line-height:1}
.ca-day .dn{font-family:var(--cv-display);font-size:17px;font-weight:500;line-height:1}
.ca-day .dots{display:flex;gap:2px;height:4px;align-items:center}
.ca-day .dots i{width:4px;height:4px;border-radius:50%;background:var(--cv-ice)}
.ca-day.today{border-color:rgba(14,165,233,.45);background:linear-gradient(180deg,#f4fbff,#eef8ff)}
.ca-day.today .dw{color:var(--cv-ice-deep)}
.ca-day.sel{background:linear-gradient(180deg,#0ea5e9,#0284c7);border-color:#0284c7;
  box-shadow:0 8px 18px -12px rgba(2,132,199,.9)}
.ca-day.sel .dw,.ca-day.sel .dn{color:#fff}
.ca-day.sel .dots i{background:rgba(255,255,255,.85)}
.ca-day:focus-visible{outline:2px solid var(--cv-ice);outline-offset:1px}

/* ---- the grouped body ---- */
.ca-body{flex:1;min-height:0;overflow:auto;padding:2px 0 10px}
.ca-body::-webkit-scrollbar{width:0}
.ca-group{padding:6px 16px 0}
.ca-ghead{display:flex;align-items:baseline;gap:9px;padding:7px 0;position:sticky;top:0;
  background:rgba(255,255,255,.95);backdrop-filter:blur(6px);z-index:2;
  border-bottom:1px solid var(--cv-hair-soft)}
.ca-gd{font-family:var(--cv-display);font-size:13.5px;font-weight:560;letter-spacing:-.01em}
.ca-gt{font-family:var(--cv-mono);font-size:8px;letter-spacing:.1em;text-transform:uppercase;
  color:var(--cv-ink3)}
.ca-gflag{font-family:var(--cv-mono);font-size:7px;letter-spacing:.12em;text-transform:uppercase;
  color:var(--cv-ice-deep);border:1px solid rgba(14,165,233,.35);border-radius:4px;padding:1px 5px;
  background:var(--cv-ice-wash)}
.ca-gn{margin-left:auto;font-family:var(--cv-mono);font-size:8px;color:var(--cv-ink3)}
.ca-row{display:grid;grid-template-columns:52px minmax(0,1fr) auto;gap:10px;align-items:center;
  width:100%;padding:8px 0;border:0;border-bottom:1px solid var(--cv-hair-soft);background:none;
  cursor:pointer;text-align:left;font-family:inherit;color:inherit}
.ca-row:hover{background:rgba(15,23,42,.018)}
.ca-h{font-family:var(--cv-mono);font-size:9.5px;color:var(--cv-ink3);text-align:right}
.ca-mid{display:grid;gap:2px;position:relative;padding-left:10px;min-width:0}
.ca-mid::before{content:"";position:absolute;left:0;top:2px;bottom:2px;width:2.5px;border-radius:2px;
  background:var(--c,var(--cv-ice))}
.ca-tt{font-size:12.6px;font-weight:540;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ca-mt{font-family:var(--cv-mono);font-size:8px;color:var(--cv-ink3);white-space:nowrap;
  overflow:hidden;text-overflow:ellipsis}
.ca-k{font-family:var(--cv-mono);font-size:7.5px;letter-spacing:.09em;text-transform:uppercase;
  padding:2px 6px;border-radius:4px;border:1px solid var(--cv-hair);color:var(--cv-ink2);
  background:#fff;flex:none;white-space:nowrap}
.ca-empty{flex:1;min-height:180px;display:flex;flex-direction:column;align-items:center;
  justify-content:center;gap:6px;text-align:center;padding:28px 18px;color:var(--cv-ink2)}
.ca-empty .e1{font-family:var(--cv-mono);font-size:8px;letter-spacing:.14em;text-transform:uppercase;
  color:var(--cv-ink3)}
.ca-empty .e2{font-size:12.5px}

/* ---- right: the mini month calendar ---- */
.ca-side{display:grid;grid-template-rows:auto minmax(0,1fr);gap:12px;min-height:0}

/* ---- phone: one column, the rail steps aside (the header keeps New event) ---- */
@media (max-width:900px){
  .ca-root{display:flex;flex-direction:column;gap:10px;flex:none}
  .ca-side{display:none}
  .ca-panel{flex:none;min-height:0}
  .ca-body{overflow:visible;max-height:none}
  .ca-strip{padding:9px 11px}
  .ca-day{width:50px}
  .ca-group{padding:4px 13px 0}
  .ca-row{grid-template-columns:44px minmax(0,1fr) auto;min-height:44px}
  .ca-strip-nav{min-width:44px;height:44px}
}
`;

export function CalAgenda(props: CalAgendaProps) {
  const {
    days,
    groups,
    labels,
    miniMonthLabel,
    miniWeekdays,
    miniDays,
    onMiniPrev,
    onMiniNext,
    onMiniPick,
    onPickDay,
    onPrev,
    onNext,
    onOpenItem,
  } = props;

  return (
    <div className="ca-root">
      <section className="ca-panel" aria-label={labels.agenda}>
        <div className="ca-strip" role="group" aria-label={labels.strip}>
          <button type="button" className="ca-strip-nav" aria-label={labels.prev} onClick={onPrev}>
            <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true">
              <path d="M15 5l-7 7 7 7" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>

          {days.map((day) => {
            const classes = ["ca-day"];
            if (day.today) classes.push("today");
            if (day.selected) classes.push("sel");
            return (
              <button
                key={day.key}
                type="button"
                className={classes.join(" ")}
                aria-label={day.key}
                aria-pressed={day.selected}
                title={`${day.dow} ${day.dateNumber} ${day.monthShort} · ${day.count}`}
                onClick={() => onPickDay(day.key)}
              >
                <span className="dw">{day.dow}</span>
                <span className="dn">{day.dateNumber}</span>
                <span className="dots" aria-hidden="true">
                  {day.dots.map((color, i) => (
                    <i key={`${day.key}-dot-${i}`} style={{ background: color }} />
                  ))}
                </span>
              </button>
            );
          })}

          <button type="button" className="ca-strip-nav" aria-label={labels.next} onClick={onNext}>
            <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true">
              <path d="M9 5l7 7-7 7" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>

        <div className="ca-body">
          {groups.length === 0 ? (
            <div className="ca-empty">
              <span className="e1">{labels.emptyTitle}</span>
              <span className="e2">{labels.emptyBody}</span>
            </div>
          ) : (
            groups.map((group) => (
              <div key={group.key} className="ca-group">
                <div className="ca-ghead">
                  <span className="ca-gd">{group.weekday}</span>
                  <span className="ca-gt">{group.dateLabel}</span>
                  {group.today ? <span className="ca-gflag">Today</span> : null}
                  <span className="ca-gn">· {group.countLabel}</span>
                </div>
                {group.rows.map((row) => (
                  <button
                    key={row.id}
                    type="button"
                    className="ca-row"
                    style={{ ["--c"]: row.color } as CSSProperties}
                    title={`${row.meta} · ${row.title}${row.category ? ` (${row.category})` : ""}`}
                    onClick={() => onOpenItem(row.item)}
                  >
                    <span className="ca-h">{row.time}</span>
                    <span className="ca-mid">
                      <span className="ca-tt">{row.title}</span>
                      <span className="ca-mt">{row.meta}</span>
                    </span>
                    {row.category ? (
                      <span
                        className="ca-k"
                        style={{
                          color: row.color,
                          borderColor: tint(row.color, 0.2),
                          background: tint(row.color, 0.09),
                        }}
                      >
                        {row.category}
                      </span>
                    ) : (
                      <span />
                    )}
                  </button>
                ))}
              </div>
            ))
          )}
        </div>
      </section>

      <div className="ca-side">
        <section className="cw-panel cw-mini" aria-label={miniMonthLabel}>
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
      </div>
    </div>
  );
}
