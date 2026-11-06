import { useEffect, useLayoutEffect, useRef, type CSSProperties } from "react";
import { BellIcon } from "../../components/BellIcon";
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
     · the body is ONE continuous scroll: the page hands it every loaded day
       that has something on it, in order, from the past into the future — no
       cutoff at the selected day, so scrolling up really does reveal history
     · the day whose section sits at the top of the body is reported back
       (`onVisibleDay`), which is what makes the active date follow the scroll;
       a pick outside the body (`jumpTo`) scrolls that day into view instead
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

export interface CalAgendaJump {
  /** day to bring to the top of the body ("YYYY-MM-DD") */
  key: string;
  /** bumped on every deliberate pick so the same day can be re-targeted */
  seq: number;
}

export interface CalAgendaProps {
  days: CalAgendaDay[];
  groups: CalAgendaGroup[];
  labels: CalAgendaLabels;
  /** a day picked outside the body; scroll it into view */
  jumpTo?: CalAgendaJump | null;
  /** the day whose section is at the top of the body — the active date */
  onVisibleDay?: (key: string) => void;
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
    jumpTo,
    onVisibleDay,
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

  const bodyRef = useRef<HTMLDivElement | null>(null);
  /** the section at the top of the body and its offset — re-applied when the
      group list changes (a wider fetch prepends months, an edit re-renders a
      day) so the agenda never jumps under the reader. */
  const anchorRef = useRef<{ key: string; offset: number } | null>(null);
  /** the last day reported upward; a scroll inside one section says nothing */
  const reportedRef = useRef<string | null>(null);
  /** the last jump we positioned, so a re-render never re-scrolls the body */
  const handledJumpRef = useRef<number>(-1);
  const frameRef = useRef<number | null>(null);

  /** The section whose header has passed the top of the scroll viewport. */
  const topSection = () => {
    const body = bodyRef.current;
    if (!body) return null;
    const sections = Array.from(body.querySelectorAll<HTMLElement>("[data-agenda-day]"));
    if (sections.length === 0) return null;
    const bodyTop = body.getBoundingClientRect().top;
    const atBottom =
      body.scrollHeight > body.clientHeight + 1 &&
      body.scrollTop + body.clientHeight >= body.scrollHeight - 2;
    if (atBottom) {
      /* the tail of the agenda can never reach the top of the body, so the
         last section is the one being read */
      const last = sections[sections.length - 1];
      return { key: last.dataset.agendaDay ?? "", offset: last.getBoundingClientRect().top - bodyTop };
    }
    /* on a phone the body is not the scroller (the page is), so the viewport
       top is the reference there and the body's own top on desktop */
    const reference = Math.max(bodyTop, 0) + 6;
    let best = {
      key: sections[0].dataset.agendaDay ?? "",
      offset: sections[0].getBoundingClientRect().top - bodyTop,
    };
    for (const section of sections) {
      const top = section.getBoundingClientRect().top;
      if (top > reference) break;
      best = { key: section.dataset.agendaDay ?? best.key, offset: top - bodyTop };
    }
    return best;
  };

  /** Report the top section as the active date (rAF-throttled by the caller). */
  const reportVisible = () => {
    const top = topSection();
    if (!top) return;
    anchorRef.current = top;
    if (top.key === reportedRef.current) return;
    reportedRef.current = top.key;
    onVisibleDay?.(top.key);
  };

  const scheduleReport = () => {
    if (frameRef.current !== null) return;
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = null;
      reportVisible();
    });
  };

  /* The listener is bound once, but it must always call the current render's
     reporter (a newly picked callback, a new group list). */
  const scheduleRef = useRef(scheduleReport);
  useEffect(() => {
    scheduleRef.current = scheduleReport;
  });

  /** True when the body itself scrolls (desktop); false on the phone, where
      the page is the scroller and .ca-body is `overflow: visible`. */
  const bodyScrolls = (body: HTMLElement) => body.scrollHeight > body.clientHeight + 1;

  /* A scroll of the body is a capture-phase event on window (scroll does not
     bubble), so one listener serves both the desktop body scroller and the
     phone's page scroll. */
  useEffect(() => {
    const onScroll = () => scheduleRef.current();
    window.addEventListener("scroll", onScroll, { passive: true, capture: true });
    return () => {
      window.removeEventListener("scroll", onScroll, { capture: true });
      if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current);
    };
  }, []);

  /* Before paint: honour a jump, otherwise hold the anchored section in place
     while the group list changes underneath it. */
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;

    if (jumpTo && handledJumpRef.current !== jumpTo.seq) {
      const sections = Array.from(body.querySelectorAll<HTMLElement>("[data-agenda-day]"));
      if (sections.length > 0) {
        /* the exact day, else the next day that has something, else the last */
        const target =
          sections.find((s) => (s.dataset.agendaDay ?? "") >= jumpTo.key) ??
          sections[sections.length - 1];
        if (!bodyScrolls(body)) {
          /* the page scrolls, not the body: let the browser walk up for us */
          target.scrollIntoView({ block: "start", behavior: "smooth" });
        } else {
          const top =
            target.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
          const distance = Math.abs(top - body.scrollTop);
          body.scrollTo({ top: Math.max(0, top), behavior: distance > 1200 ? "auto" : "smooth" });
        }
        handledJumpRef.current = jumpTo.seq;
        anchorRef.current = { key: target.dataset.agendaDay ?? jumpTo.key, offset: 0 };
        return;
      }
    }

    const anchor = anchorRef.current;
    if (!anchor) return;
    const held = body.querySelector<HTMLElement>(`[data-agenda-day="${anchor.key}"]`);
    if (!held) return;
    const top =
      held.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
    body.scrollTop = Math.max(0, top - anchor.offset);
  }, [jumpTo, groups]);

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

        <div className="ca-body" ref={bodyRef}>
          {groups.length === 0 ? (
            <div className="ca-empty">
              <span className="e1">{labels.emptyTitle}</span>
              <span className="e2">{labels.emptyBody}</span>
            </div>
          ) : (
            groups.map((group) => (
              <div key={group.key} className="ca-group" data-agenda-day={group.key}>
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
                      <span className="ca-tt">
                        {row.item.kind === "reminder" ? (
                          <BellIcon style={{ marginRight: 4, verticalAlign: "-1px" }} />
                        ) : null}
                        {row.title}
                      </span>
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
