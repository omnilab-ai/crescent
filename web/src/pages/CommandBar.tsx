import { useEffect, useState } from "react";
import { api } from "../api/client";
import { moonIllumination, moonName, moonPhase, terminatorPath } from "../lib/moon";
import type { Agent } from "../types";

const OPEN_CARD_WINDOW = 12;

function relativeTime(target: Date, now: Date): string {
  const ms = target.getTime() - now.getTime();
  if (Number.isNaN(ms) || ms <= 0) return "now";
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return `in ${mins}m`;
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  if (hours < 24) return rem ? `in ${hours}h ${rem}m` : `in ${hours}h`;
  return `in ${Math.round(hours / 24)}d`;
}

/** One compact activity-log row for the right segment: WHO + WHAT + time.
 *  `what` is precomputed in CockpitPage (the CommandBar stays dumb about the
 *  activity-entry schema); for activity_log event entries it carries the
 *  specific action/object text, falling back to a per-actor action count when
 *  the server shipped only aggregates. */
export type CommandBarActivityRow = {
  id: string;
  actor: string;
  what: string;
  at: string;
};

export type CommandBarProps = {
  pending: number;
  nextEvent: { title: string; startsAt: string } | null;
  /** When present and non-empty the right segment renders a compact live
   *  activity feed instead of the pending-tasks summary. */
  activity?: CommandBarActivityRow[];
};

export function CommandBar({ pending, nextEvent, activity }: CommandBarProps) {
  const [now, setNow] = useState(() => new Date());
  const [agents, setAgents] = useState<Agent[]>([]);

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    let cancelled = false;
    api<{ agents: Agent[] }>("/api/user/agents")
      .then((res) => {
        if (!cancelled) setAgents(res.agents);
      })
      .catch(() => {
        if (!cancelled) setAgents([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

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

  const capacity = Math.min(100, Math.round((pending / OPEN_CARD_WINDOW) * 100));
  const activeAgents = agents.filter((a) => a.active).length;
  const nextLabel = nextEvent
    ? `Next: ${nextEvent.title} · ${relativeTime(new Date(nextEvent.startsAt), now)}`
    : agents.length
      ? `Agents ${activeAgents}/${agents.length} active`
      : "No agents registered";

  return (
    <section
      className="cmdbar pane"
      aria-label="Command bar"
      style={{
        backgroundImage:
          'linear-gradient(var(--sky-overlay), var(--sky-overlay)), url("/assets/sky_full.jpg")',
      }}
    >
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
          {activity && activity.length > 0 ? (
            <div
              className="ck-cmdb-feed"
              role="log"
              aria-label="Recent activity"
              title="Recent activity — click for full history"
            >
              {activity.slice(0, 6).map((row) => (
                <div
                  key={row.id}
                  className="ck-cmdb-row"
                  title={`${row.actor} · ${row.what} · ${row.at}`}
                >
                  <span className="ck-cmdb-actor">{row.actor}</span>
                  <span className="ck-cmdb-sep" aria-hidden="true">&nbsp;·&nbsp;</span>
                  <span className="ck-cmdb-what">{row.what}</span>
                  <span className="ck-cmdb-sep" aria-hidden="true">&nbsp;·&nbsp;</span>
                  <span className="ck-cmdb-when">{row.at}</span>
                </div>
              ))}
              <div className="ck-cmdb-live" aria-hidden="true">
                <span className="ck-cmdb-live-dot" />
                <span className="ck-cmdb-live-label">LIVE</span>
              </div>
            </div>
          ) : (
            <>
              <div className="stats-line">
                Pending tasks {pending} · {capacity}% of capacity
              </div>
              <div className="stats-sub" title={nextLabel}>
                {nextLabel}
              </div>
              <div
                className="mini-meter"
                role="meter"
                aria-valuenow={capacity}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Task capacity"
              >
                <span style={{ width: `${capacity}%` }} />
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
