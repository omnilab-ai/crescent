import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { ActivityHeatmap } from "../components/ActivityHeatmap";
import { CommandBar } from "../pages/CommandBar";
import type { ActivityData, Agent, CockpitData } from "../types";

/* ---------------------------------------------------------------------------
   Crescent Cockpit page — the frost command deck.

   The dark HUD chrome is retired: no starfield, no night-glass panes. The deck
   sits on the bright glacier wall and reads as a row of frosted instrument
   panels (clock, lunar disc, agent LEDs, activity heatmap) above two columns
   of lists (tasks + events on the left, reminders + activity feed on the
   right). Hairlines are steel, interactive accents are ice-cyan, LEDs are
   teal and every time, id and count is monospaced.

   Page-scoped styles only — index.css is not touched.
   ------------------------------------------------------------------------- */

const REFRESH_MS = 30_000;

const COCKPIT_CSS = `
/* ---------- deck ---------- */
.ck-page {
  --ck-line: var(--frost-hair);
  --ck-line-soft: var(--frost-hair-soft);
  --ck-ink: var(--frost-ink);
  --ck-ink-2: var(--frost-ink-2);
  --ck-ink-3: var(--frost-ink-3);
  --ck-mono: var(--frost-mono);
  --ck-ice: var(--frost-ice);
  --ck-ice-deep: var(--frost-ice-deep);
  --ck-teal: var(--frost-teal);
  width: 100%;
  max-width: 1480px;
  margin: 0 auto;
}

.ck-page .ck-head {
  align-items: center;
  justify-content: space-between;
}
.ck-head-main {
  display: flex;
  align-items: baseline;
  gap: 12px;
  flex-wrap: wrap;
}
.ck-head-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ck-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: var(--ck-mono);
  font-size: 10.5px;
  letter-spacing: 0.04em;
  color: var(--ck-ink-2);
  background: var(--frost-panel-2);
  border: 1px solid var(--ck-line);
  border-radius: 999px;
  padding: 3px 10px;
  white-space: nowrap;
}
.ck-page .ck-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.ck-mono {
  font-family: var(--ck-mono);
  font-variant-numeric: tabular-nums;
}

/* ---------- frosted instrument panels ---------- */
.ck-page .ck-panel {
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.94) 0%, rgba(240, 245, 250, 0.88) 100%);
  border: 1px solid var(--ck-line);
  border-radius: 14px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.75), var(--frost-shadow);
  backdrop-filter: blur(14px) saturate(118%);
  -webkit-backdrop-filter: blur(14px) saturate(118%);
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
}
.ck-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 14px;
  border-bottom: 1px solid var(--ck-line-soft);
  background: linear-gradient(180deg, rgba(238, 243, 249, 0.85), rgba(238, 243, 249, 0.30));
}
.ck-panel-head h2 {
  margin: 0;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--ck-ink-3);
}
.ck-panel-hint {
  font-family: var(--ck-mono);
  font-size: 10px;
  letter-spacing: 0.04em;
  color: var(--ck-ink-3);
  white-space: nowrap;
}
.ck-panel-body {
  padding: 12px 14px 14px;
  min-width: 0;
}
.ck-empty {
  margin: 0;
  font-size: 12.5px;
  color: var(--ck-ink-3);
}

/* ---------- instrument row ---------- */
.ck-instruments {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr);
  gap: 14px;
  align-items: stretch;
}

/* agent LEDs */
.ck-agent-rows {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.ck-agent-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--ck-ink);
}
.ck-led {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex: none;
  background: var(--ck-teal);
  box-shadow: 0 0 0 3px rgba(20, 184, 166, 0.16);
}
.ck-led.idle {
  background: rgba(15, 23, 42, 0.24);
  box-shadow: none;
}
.ck-agent-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ck-agent-id {
  margin-left: auto;
  font-size: 10px;
  color: var(--ck-ink-3);
}

/* heatmap panel (ActivityHeatmap component) */
.ck-heat .activity-panel {
  margin-top: 0;
}
.ck-heat .activity-head {
  margin-bottom: 10px;
  padding: 9px 14px 0;
}
.ck-heat .activity-head h2 {
  font-family: var(--ck-mono);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--ck-ink-3);
}
.ck-heat .activity-legend {
  font-family: var(--ck-mono);
  font-size: 9.5px;
  color: var(--ck-ink-3);
}
.ck-heat .activity-scroll {
  overflow-x: auto;
  max-width: 100%;
  padding: 0 14px 12px;
  scrollbar-width: thin;
  scrollbar-color: rgba(14, 165, 233, 0.35) transparent;
}
.ck-heat .activity-tick {
  font-family: var(--ck-mono);
  font-size: 9px;
  color: var(--ck-ink-3);
}
.ck-heat .activity-actor {
  background: linear-gradient(90deg, rgba(255, 255, 255, 0.96) 82%, rgba(255, 255, 255, 0));
  font-size: 11.5px;
  color: var(--ck-ink-2);
}
.ck-heat .activity-cell {
  border-color: var(--ck-line-soft);
  background: rgba(15, 23, 42, 0.05);
}
.ck-heat .activity-cell.lvl-1 {
  background: rgba(14, 165, 233, 0.10);
  border-color: transparent;
}
.ck-heat .activity-cell.lvl-2 {
  background: rgba(14, 165, 233, 0.24);
  border-color: transparent;
}
.ck-heat .activity-cell.lvl-3 {
  background: rgba(14, 165, 233, 0.42);
  border-color: transparent;
}
.ck-heat .activity-cell.lvl-4 {
  background: rgba(14, 165, 233, 0.62);
  border-color: transparent;
}
.ck-heat .activity-cell.lvl-5 {
  background: var(--ck-ice);
  border-color: transparent;
}
.ck-heat .cockpit-empty {
  margin: 0;
  padding: 0 14px 14px;
  font-size: 12.5px;
  color: var(--ck-ink-3);
}

/* ---------- list columns ---------- */
.ck-columns {
  display: grid;
  grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}
.ck-column {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.ck-rows {
  display: flex;
  flex-direction: column;
}
.ck-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px;
  border-radius: 9px;
  text-align: left;
  cursor: pointer;
  transition: background 0.15s ease;
}
.ck-row:hover {
  background: var(--frost-ice-wash);
}
.ck-row:focus-visible {
  outline: 2px solid var(--ck-ice);
  outline-offset: 1px;
}
.ck-row-title {
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
  color: var(--ck-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ck-prio {
  width: 6px;
  height: 6px;
  border-radius: 2px;
  flex: none;
}
.ck-prio.high {
  background: #e11d48;
}
.ck-prio.med {
  background: var(--ck-teal);
}
.ck-prio.low {
  background: rgba(15, 23, 42, 0.26);
}
.ck-mark {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex: none;
}
.ck-mark.event {
  background: var(--ck-ice);
}
.ck-mark.reminder {
  background: var(--ck-teal);
}
.ck-tag {
  font-family: var(--ck-mono);
  font-size: 9.5px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--ck-ink-2);
  background: var(--frost-panel-2);
  border: 1px solid var(--ck-line);
  border-radius: 999px;
  padding: 2px 8px;
  white-space: nowrap;
}
.ck-avatar {
  width: 22px;
  height: 22px;
  border-radius: 7px;
  display: grid;
  place-items: center;
  flex: none;
  font-family: var(--ck-mono);
  font-size: 9.5px;
  font-weight: 700;
  color: #ffffff;
  background: linear-gradient(150deg, var(--ck-ice-deep), var(--ck-ice));
}
.ck-row-time {
  font-family: var(--ck-mono);
  font-size: 11px;
  color: var(--ck-ink-2);
  font-variant-numeric: tabular-nums;
}
.ck-row-due {
  font-family: var(--ck-mono);
  font-size: 10.5px;
  color: var(--ck-ink-3);
}
.ck-day-sep {
  font-family: var(--ck-mono);
  font-size: 9.5px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--ck-ink-3);
  padding: 11px 8px 5px;
}
.ck-day-sep:first-child {
  padding-top: 0;
}
.ck-link {
  appearance: none;
  border: none;
  background: transparent;
  padding: 0;
  cursor: pointer;
  font: inherit;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--ck-ice-deep);
}
.ck-link:hover {
  color: var(--ck-ice);
  text-decoration: underline;
}
.ck-link:focus-visible {
  outline: 2px solid var(--ck-ice);
  outline-offset: 2px;
}

/* activity feed */
.ck-feed-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 8px;
  border-radius: 9px;
}
.ck-feed-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex: none;
  background: var(--ck-ice);
}
.ck-feed-when {
  font-family: var(--ck-mono);
  font-size: 10.5px;
  color: var(--ck-ink-3);
  min-width: 54px;
}
.ck-feed-name {
  font-size: 12.5px;
  color: var(--ck-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ck-feed-count {
  margin-left: auto;
  font-family: var(--ck-mono);
  font-size: 10.5px;
  color: var(--ck-ink-3);
  white-space: nowrap;
}

/* ---------- stack ---------- */
@media (max-width: 1240px) {
  .ck-instruments {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 1000px) {
  .ck-columns {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 760px) {
  .ck-instruments {
    grid-template-columns: minmax(0, 1fr);
  }
  .ck-head {
    align-items: flex-start;
  }
  .ck-page {
    padding-bottom: calc(74px + env(safe-area-inset-bottom));
  }
}
`;

function priorityClass(priority: number): string {
  if (priority >= 3) return "high";
  if (priority === 2) return "med";
  return "low";
}

function columnLabel(column: string): string {
  return column.charAt(0).toUpperCase() + column.slice(1);
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function formatDueDate(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function eventDayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function daySeparatorLabel(d: Date, today: Date): string {
  const key = eventDayKey(d);
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  if (key === eventDayKey(today)) return "Today";
  if (key === eventDayKey(tomorrow)) return "Tomorrow";
  return d.toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

/** Group events by calendar day, keeping the server order inside each day. */
function groupByDay(
  events: CockpitData["upcoming_events"],
  today: Date
): { label: string; events: CockpitData["upcoming_events"] }[] {
  const grouped: { label: string; events: CockpitData["upcoming_events"] }[] = [];
  for (const event of events) {
    const label = daySeparatorLabel(new Date(event.starts_at), today);
    const last = grouped[grouped.length - 1];
    if (last && last.label === label) last.events.push(event);
    else grouped.push({ label, events: [event] });
  }
  return grouped;
}

/** "today" / "3d ago" for the most recent active day of an actor. */
function relativeDay(dayKey: string | null, now: Date): string {
  if (!dayKey) return "—";
  const then = new Date(`${dayKey}T00:00:00Z`).getTime();
  if (Number.isNaN(then)) return "—";
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const days = Math.round((today - then) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "1d ago";
  return `${days}d ago`;
}

export function CockpitPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<CockpitData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activity, setActivity] = useState<ActivityData | null>(null);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [now, setNow] = useState(() => new Date());
  const inflight = useRef(false);
  const activityInflight = useRef(false);

  const load = useCallback(async () => {
    // "focus" and "visibilitychange" can both fire when the window regains
    // focus; without this guard that would fire two overlapping requests.
    if (inflight.current) return;
    inflight.current = true;
    try {
      const res = await api<CockpitData>("/api/user/cockpit");
      setData(res);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load cockpit data.");
    } finally {
      inflight.current = false;
      setLoading(false);
    }
  }, []);

  const loadActivity = useCallback(async () => {
    if (activityInflight.current) return;
    activityInflight.current = true;
    try {
      const res = await api<ActivityData>("/api/user/activity");
      setActivity(res);
      setActivityError(null);
    } catch (err) {
      setActivityError(err instanceof Error ? err.message : "Failed to load activity.");
    } finally {
      activityInflight.current = false;
    }
  }, []);

  useEffect(() => {
    void load();
    const interval = setInterval(() => void load(), REFRESH_MS);
    const onFocus = () => void load();
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  useEffect(() => {
    void loadActivity();
    const onFocus = () => void loadActivity();
    const onVisible = () => {
      if (document.visibilityState === "visible") void loadActivity();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [loadActivity]);

  useEffect(() => {
    let cancelled = false;
    api<{ agents: Agent[] }>("/api/user/agents")
      .then((res) => {
        // Revoked (and purged) agents are not shown in the status widgets.
        if (!cancelled) setAgents(res.agents.filter((a) => a.active));
      })
      .catch(() => {
        if (!cancelled) setAgents([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // the deck clock ticks once a second
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  const items = data?.kanban_items ?? [];
  const upcoming = data?.upcoming_events ?? [];
  const agentById = useMemo(
    () => new Map(agents.map((agent) => [agent.id, agent])),
    [agents]
  );

  const events = upcoming.filter((event) => event.kind !== "reminder");
  const reminders = upcoming.filter((event) => event.kind === "reminder");
  const eventGroups = groupByDay(events, now);
  const reminderGroups = groupByDay(reminders, now);

  const actors = activity?.actors ?? [];
  const totalActivity = actors.reduce((sum, actor) => sum + actor.total, 0);

  const feedRows = actors
    .map((actor) => {
      const activeDays = Object.keys(actor.per_day)
        .filter((key) => (actor.per_day[key] ?? 0) > 0)
        .sort();
      return {
        id: `${actor.type}-${actor.id}`,
        label: actor.label,
        total: actor.total,
        last: activeDays.length ? activeDays[activeDays.length - 1] : null,
      };
    })
    .sort((a, b) => {
      if (a.last !== b.last) {
        if (a.last === null) return 1;
        if (b.last === null) return -1;
        return a.last < b.last ? 1 : -1;
      }
      return b.total - a.total;
    });

  const pending = data?.pending_tasks ?? 0;
  const nextEvent = events[0] ?? reminders[0];

  function onRowKey(e: React.KeyboardEvent, target: string) {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      navigate(target);
    }
  }

  return (
    <div className="fc-page ck-page">
      <style>{COCKPIT_CSS}</style>

      <header className="fc-head ck-head">
        <div className="ck-head-main">
          <h1 className="fc-title">Cockpit</h1>
          <span className="fc-subtitle">Command deck</span>
        </div>
        <div className="ck-head-meta">
          <span className="ck-chip">{pending} open</span>
        </div>
      </header>

      <div className="fc-body ck-body">
        {error && (
          <div className="error-text" role="alert">
            {error}{" "}
            <button type="button" className="btn btn-sm" onClick={() => void load()}>
              Retry
            </button>
          </div>
        )}

        {loading && !data ? (
          <p className="muted">Loading cockpit…</p>
        ) : (
          <>
            <CommandBar
              pending={pending}
              nextEvent={
                nextEvent ? { title: nextEvent.title, startsAt: nextEvent.starts_at } : null
              }
            />
            <section className="ck-instruments" aria-label="Instrument deck">
              <article className="fc-panel ck-panel">
                <div className="ck-panel-head">
                  <h2>Agents</h2>
                  <span className="ck-panel-hint">{agents.length} active</span>
                </div>
                <div className="ck-panel-body ck-agent-rows">
                  {agents.length === 0 ? (
                    <p className="ck-empty">No agents registered</p>
                  ) : (
                    agents.map((agent) => (
                      <div key={agent.id} className="ck-agent-row">
                        <span
                          className={`ck-led${agent.active ? "" : " idle"}`}
                          aria-hidden="true"
                        />
                        <span className="ck-agent-name">{agent.name}</span>
                        <span className="ck-mono ck-agent-id">{agent.id.slice(0, 8)}</span>
                      </div>
                    ))
                  )}
                </div>
              </article>

              <article className="fc-panel ck-panel ck-heat">
                <ActivityHeatmap />
              </article>
            </section>

            <div className="ck-columns">
              <div className="ck-column">
                <section className="fc-panel ck-panel" aria-labelledby="launchpad-title">
                  <div className="ck-panel-head">
                    <h2 id="launchpad-title">Launchpad</h2>
                    <button
                      type="button"
                      className="ck-link"
                      onClick={() => navigate("/kanban")}
                    >
                      Open task board →
                    </button>
                  </div>
                  <div className="ck-panel-body ck-rows">
                    {items.length === 0 ? (
                      <p className="ck-empty">Nothing open. Done cards don’t show here.</p>
                    ) : (
                      items.map((item) => {
                        const agent = item.assignee_agent_id
                          ? agentById.get(item.assignee_agent_id)
                          : undefined;
                        return (
                          <div
                            key={item.id}
                            className="ck-row"
                            role="button"
                            tabIndex={0}
                            onClick={() => navigate("/kanban")}
                            onKeyDown={(e) => onRowKey(e, "/kanban")}
                          >
                            <span
                              className={`ck-prio ${priorityClass(item.priority)}`}
                              aria-label={`Priority ${item.priority}`}
                            />
                            <span className="ck-row-title">{item.title}</span>
                            <span className="ck-tag">{columnLabel(item.column)}</span>
                            {agent && (
                              <span className="ck-avatar" title={agent.name}>
                                {initials(agent.name)}
                              </span>
                            )}
                            <span className="ck-row-due">
                              {formatDueDate(item.due_date) ?? ""}
                            </span>
                          </div>
                        );
                      })
                    )}
                  </div>
                </section>

                <section className="fc-panel ck-panel" aria-labelledby="events-title">
                  <div className="ck-panel-head">
                    <h2 id="events-title">Upcoming events</h2>
                    <span className="ck-panel-hint">{events.length} scheduled</span>
                  </div>
                  <div className="ck-panel-body ck-rows">
                    {eventGroups.length === 0 ? (
                      <p className="ck-empty">No events in the pipeline.</p>
                    ) : (
                      eventGroups.map((group) => (
                        <div key={group.label}>
                          <div className="ck-day-sep">{group.label}</div>
                          {group.events.map((event) => {
                            const start = new Date(event.starts_at);
                            return (
                              <div
                                key={event.id}
                                className="ck-row"
                                role="button"
                                tabIndex={0}
                                onClick={() => navigate("/calendar")}
                                onKeyDown={(e) => onRowKey(e, "/calendar")}
                              >
                                <span className="ck-mark event" aria-hidden="true" />
                                <span className="ck-row-title">{event.title}</span>
                                <span className="ck-tag">Event</span>
                                <span className="ck-row-time">
                                  {start.toLocaleTimeString(undefined, {
                                    hour: "2-digit",
                                    minute: "2-digit",
                                  })}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      ))
                    )}
                  </div>
                </section>
              </div>

              <div className="ck-column">
                <section className="fc-panel ck-panel" aria-labelledby="reminders-title">
                  <div className="ck-panel-head">
                    <h2 id="reminders-title">Reminders</h2>
                    <span className="ck-panel-hint">{reminders.length} queued</span>
                  </div>
                  <div className="ck-panel-body ck-rows">
                    {reminderGroups.length === 0 ? (
                      <p className="ck-empty">No reminders in the pipeline.</p>
                    ) : (
                      reminderGroups.map((group) => (
                        <div key={group.label}>
                          <div className="ck-day-sep">{group.label}</div>
                          {group.events.map((event) => {
                            const start = new Date(event.starts_at);
                            return (
                              <div
                                key={event.id}
                                className="ck-row"
                                role="button"
                                tabIndex={0}
                                onClick={() => navigate("/calendar")}
                                onKeyDown={(e) => onRowKey(e, "/calendar")}
                              >
                                <span className="ck-mark reminder" aria-hidden="true" />
                                <span className="ck-row-title">{event.title}</span>
                                <span className="ck-tag">Reminder</span>
                                <span className="ck-row-time">
                                  {start.toLocaleTimeString(undefined, {
                                    hour: "2-digit",
                                    minute: "2-digit",
                                  })}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      ))
                    )}
                  </div>
                </section>

                <section className="fc-panel ck-panel" aria-labelledby="feed-title">
                  <div className="ck-panel-head">
                    <h2 id="feed-title">Activity feed</h2>
                    <span className="ck-panel-hint">{totalActivity} actions</span>
                  </div>
                  <div className="ck-panel-body">
                    {activityError ? (
                      <div className="error-text" role="alert">
                        {activityError}{" "}
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => void loadActivity()}
                        >
                          Retry
                        </button>
                      </div>
                    ) : feedRows.length === 0 ? (
                      <p className="ck-empty">No activity yet</p>
                    ) : (
                      feedRows.map((row) => (
                        <div key={row.id} className="ck-feed-row">
                          <span className="ck-feed-dot" aria-hidden="true" />
                          <span className="ck-feed-when">{relativeDay(row.last, now)}</span>
                          <span className="ck-feed-name">{row.label}</span>
                          <span className="ck-feed-count">
                            {row.total} action{row.total === 1 ? "" : "s"}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </section>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
