import { useEffect, useState } from "react";
import { api } from "../api/client";
import { moonIllumination, moonName, moonPhase } from "../lib/moon";
import { MoonDisc } from "./MoonDisc";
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

export type CommandBarProps = {
  pending: number;
  nextEvent: { title: string; startsAt: string } | null;
};

export function CommandBar({ pending, nextEvent }: CommandBarProps) {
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
    <section className="cmd-bar" aria-label="Command bar">
      <div className="cmd-seg">
        <MoonDisc phase={phase} />
        <div className="cmd-moon-info">
          <div className="cmd-moon-title">{phaseLabel}</div>
          <div className="cmd-moon-sub">{zone}</div>
        </div>
      </div>

      <div className="cmd-seg">
        <div className="cmd-clock">
          <div className="cmd-clock-time">{time}</div>
          <div className="cmd-clock-date">{date}</div>
        </div>
      </div>

      <div className="cmd-seg">
        <div className="cmd-stats">
          <div className="cmd-stats-line">
            Pending tasks {pending} · {capacity}% of capacity
          </div>
          <div className="cmd-stats-sub" title={nextLabel}>
            {nextLabel}
          </div>
          <div className="cmd-meter" role="meter" aria-valuenow={capacity} aria-valuemin={0} aria-valuemax={100}>
            <span style={{ width: `${capacity}%` }} />
          </div>
        </div>
      </div>
    </section>
  );
}
