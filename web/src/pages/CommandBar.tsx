import { useEffect, useState } from "react";
import { moonIllumination, moonName, moonPhase, terminatorPath } from "../lib/moon";

export type CommandBarActivityRow = {
  id: string;
  actor: string;
  what: string;
  at: string;
};

/** Comms slice data — fetched by CockpitPage on its own cockpit data load. */
export type CommandBarComms = {
  unread: number;
  /** Newest notification's title, shown as the slice sub-line while unread > 0. */
  newestTitle: string | null;
};

export type CommandBarProps = {
  pending: number;
  nextEvent: { title: string; startsAt: string } | null;
  /** CockpitPage opens the Comms pop-up when the slice is clicked. */
  onOpenInbox?: () => void;
  /** Unread count + newest title for the right-hand COMMS segment. */
  comms?: CommandBarComms;
  /** Kept for CockpitPage compatibility; no longer rendered (comms slice). */
  activity?: CommandBarActivityRow[];
};

const CMD_MESSAGES_CSS = `
/* right slice: COMMS strip (replaces the activity feed) */
.cmdb-msgs {
  display: flex;
  flex-direction: column;
  min-width: 0;
  text-align: left;
  width: 100%;
}
.cmdb-msgs-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-bottom: 4px;
}
.cmdb-msgs-title {
  font-family: var(--frost-mono, monospace);
  font-size: 8.5px;
  font-weight: 700;
  letter-spacing: 0.2em;
  text-transform: uppercase;
  color: rgba(224, 232, 255, 0.66);
}
.cmdb-msgs-badge {
  min-width: 16px;
  padding: 1px 5px;
  border-radius: 999px;
  background: rgba(14, 185, 233, 0.85);
  color: #04212b;
  font-family: var(--frost-mono, monospace);
  font-size: 9px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  text-align: center;
}
.cmdb-msgs-badge.zero {
  background: rgba(255, 255, 255, 0.14);
  color: rgba(224, 232, 255, 0.6);
}
.cmdb-msgs-feed {
  display: flex;
  flex-direction: column;
  min-width: 0;
  max-height: 112px;
  overflow-y: auto;
  scrollbar-width: none;
}
.cmdb-msgs-feed::-webkit-scrollbar { display: none; }
.cmdb-msg-row {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 4px 0;
  font-family: var(--frost-mono, monospace);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: rgba(226, 234, 255, 0.82);
  border-bottom: 1px solid rgba(255, 255, 255, 0.14);
  min-width: 0;
}
.cmdb-msg-row:last-of-type { border-bottom: none; }
.cmdb-msg-row.unread {
  background: rgba(14, 185, 233, 0.12);
  color: rgba(240, 248, 255, 0.95);
  box-shadow: 0 0 0 4px rgba(14, 185, 233, 0.12) inset;
}
.cmdb-msg-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--frost-ice, #22d3ee);
  box-shadow: 0 0 6px rgba(14, 185, 233, 0.8);
}
.cmdb-msg-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cmdb-msg-sender {
  flex: none;
  max-width: 88px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10px;
  color: rgba(224, 232, 255, 0.62);
}
.cmdb-msg-when {
  flex: none;
  font-size: 9.5px;
  color: rgba(224, 232, 255, 0.6);
  font-variant-numeric: tabular-nums;
}
@media (max-width: 760px) {
  .cmdb-msg-sender { display: none; }
}

/* ---------- compact hero: the bar is a banner, not a poster ----------
   Everything the bar carries stays (sky photo, moon disc, phase + zone, clock,
   date, agent count, COMMS strip); only the internal paddings and type steps
   shrink, so the height follows the content instead of the legacy 178px
   min-height per segment. At ≤900px the three segments stack: 42px moon row
   (66px), 32px clock row (≈74px), COMMS row (≈76px) ≈ 216px on a 390px phone.
   Above 900px these rules do not apply at all: the desktop hero keeps the
   original index.css sizing it has always had (the user asked for the mobile
   presentation only).
   A .ck-cmdbar-scoped selector (0,2,0) outranks index.css's bare .x (0,1,0), so
   nothing here needs !important and index.css stays untouched. */
@media (max-width: 900px) {
.ck-cmdbar .cmdseg {
  min-height: 0;
  padding: 12px 18px;
  gap: 14px;
}
.ck-cmdbar .moon-pane {
  width: 72px;
  height: 72px;
}
.ck-cmdbar .moon-info {
  min-width: 0;
}
.ck-cmdbar .moon-title {
  font-size: 12px;
  line-height: 1.25;
}
.ck-cmdbar .moon-sub {
  font-size: 10px;
  line-height: 1.25;
  margin-top: 2px;
}
.ck-cmdbar .clock-big {
  font-size: 40px;
  line-height: 1.1;
}
.ck-cmdbar .clock-date {
  font-size: 11px;
  line-height: 1.25;
  margin-top: 2px;
}
.ck-cmdbar .cmdb-msgs-head {
  padding-bottom: 2px;
}
.ck-cmdbar .cmdb-msg-row {
  padding: 3px 0;
}
}
/* The hero is an overflow:hidden poster, so a slice that keeps its max-content
   width does not ellipsise — the frame cuts it. .stats-right is the flex item
   whose automatic minimum size was the full nowrap title, so at 320px the COMMS
   row ran ~17px past the segment edge and a live message died mid-word with no
   "…". min-width:0 + max-width:100% let the slice shrink to the segment, and
   .cmdb-msg-title's own text-overflow then lands on a real boundary. The same
   three rules hold at 320 / 390 / 1280: nothing is dropped, nothing shrinks. */
.ck-cmdbar .stats-right {
  flex: 1 1 auto;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
}
.ck-cmdbar .cmdb-msgs,
.ck-cmdbar .cmdb-msgs-feed {
  max-width: 100%;
  overflow-x: hidden;
}

@media (max-width: 900px) {
  /* minmax(0, 1fr), not 1fr: a long COMMS title can never push the deck wide */
  .ck-cmdbar {
    grid-template-columns: minmax(0, 1fr);
  }
  .ck-cmdbar .cmdseg {
    padding: 12px 16px;
    gap: 12px;
  }
  .ck-cmdbar .moon-pane {
    width: 42px;
    height: 42px;
  }
  .ck-cmdbar .moon-title {
    font-size: 11px;
  }
  .ck-cmdbar .moon-sub {
    font-size: 9.5px;
  }
  .ck-cmdbar .clock-big {
    font-size: 32px;
  }
  .ck-cmdbar .clock-date {
    font-size: 10px;
  }
}
`;

export function CommandBar({ onOpenInbox, comms }: CommandBarProps) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  // The slice is presentational: CockpitPage fetches /api/user/notifications on
  // its cockpit data load and again when the Comms pop-up closes. No polling.
  const unread = comms?.unread ?? 0;
  const newestTitle = comms?.newestTitle ?? null;

  const phase = moonPhase(now);
  const illumination = Math.round(moonIllumination(phase) * 100);
  const phaseLabel = `${moonName(phase)} · ${illumination}%`;
  const { d, mirrored } = terminatorPath(phase);

  const time = now.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const date = now.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  return (
    <section
      className="cmdbar pane ck-cmdbar"
      aria-label="Command bar"
      style={{
        backgroundImage:
          'linear-gradient(var(--sky-overlay), var(--sky-overlay)), url("/assets/sky_full.jpg")',
      }}
    >
      <style>{CMD_MESSAGES_CSS}</style>
      <div className="cmdseg moon-seg">
        <div className="grain" />
        <div className="moon-pane">
          <img
            className="moon-photo"
            src="/assets/moon_full.jpg"
            alt={`${moonName(phase)} — moon`}
          />
          <svg className="moon-term" viewBox="0 0 100 100" aria-hidden="true">
            <defs>
              <filter
                id="cmdTermSoft"
                x="-30%"
                y="-30%"
                width="160%"
                height="160%"
                colorInterpolationFilters="sRGB"
              >
                <feGaussianBlur stdDeviation="1.6" />
              </filter>
            </defs>
            <path
              d={d}
              fill="#04060e"
              fillOpacity="0.93"
              filter="url(#cmdTermSoft)"
              transform={mirrored ? "translate(100,0) scale(-1,1)" : undefined}
            />
          </svg>
        </div>
        <div className="moon-info">
          <div className="moon-title">{phaseLabel}</div>
          <div className="moon-sub">{zone}</div>
        </div>
      </div>

      <div className="cmdseg">
        <div className="grain" />
        <div className="clock-center">
          <div className="clock-big">{time}</div>
          <div className="clock-date">{date}</div>
        </div>
      </div>

      <div className="cmdseg">
        <div className="grain" />
        <div className="stats-right">
          <div
            className="cmdb-msgs"
            role="button"
            tabIndex={0}
            title="Comms — click to open notifications"
            onClick={() => onOpenInbox?.()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onOpenInbox?.();
              }
            }}
          >
            <div className="cmdb-msgs-head">
              <span className="cmdb-msgs-title">COMMS</span>
              <span
                className={`cmdb-msgs-badge${unread === 0 ? " zero" : ""}`}
                aria-label={`${unread} unread notifications`}
              >
                {unread}
              </span>
            </div>
            <div className="cmdb-msgs-feed" role="log" aria-label="Comms">
              <div
                className={`cmdb-msg-row${unread > 0 ? " unread" : ""}`}
                title={unread > 0 && newestTitle ? newestTitle : "All clear"}
              >
                {unread > 0 && <span className="cmdb-msg-dot" aria-hidden="true" />}
                <span className="cmdb-msg-title">
                  {unread > 0 && newestTitle ? newestTitle : "All clear"}
                </span>
              </div>
              <div className="ck-cmdb-live" aria-hidden="true">
                <span className="ck-cmdb-live-dot" />
                <span className="ck-cmdb-live-label">LIVE</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
