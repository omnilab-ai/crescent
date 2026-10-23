import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { moonIllumination, moonName, moonPhase, terminatorPath } from "../lib/moon";
import type { Message } from "../types";

const MSG_POLL_MS = 30_000;

/** Compact age label — same shape the activity rows use: 45s · 4m · 3h · 2d. */
function age(iso: string, now: Date): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "—";
  const secs = Math.max(0, Math.round((now.getTime() - then) / 1000));
  if (secs < 60) return secs <= 5 ? "now" : `${secs}s`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return new Date(then).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/**
 * One compact message row for the right slice; CommandBar fetches and polls
 * /api/user/messages itself so the slice stays live on its own.
 */
type MsgRow = {
  message: Message;
  /** "Team" for a broadcast, otherwise the recipient name or "You". */
  to: string;
  at: string;
};

export type CommandBarActivityRow = {
  id: string;
  actor: string;
  what: string;
  at: string;
};

export type CommandBarProps = {
  pending: number;
  nextEvent: { title: string; startsAt: string } | null;
  /** CockpitPage opens the Messages Inbox pop-up when the slice is clicked. */
  onOpenInbox?: () => void;
  /** Bump to force an immediate refetch (the composer refreshed the inbox). */
  inboxNonce?: number;
  /** Kept for CockpitPage compatibility; no longer rendered (messages slice). */
  activity?: CommandBarActivityRow[];
};

const CMD_MESSAGES_CSS = `
/* right slice: MESSAGES inbox strip (replaces the activity feed) */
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
`;

export function CommandBar({ onOpenInbox, inboxNonce = 0 }: CommandBarProps) {
  const [now, setNow] = useState(() => new Date());
  const [messages, setMessages] = useState<MsgRow[]>([]);
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  // Messages slice: fetch on mount, poll every 30s, refetch when the tab is
  // focused again or after the inbox composer bumped `inboxNonce`.
  const loadMessages = useCallback(async () => {
    try {
      const res = await api<{ messages: Message[]; unread_count: number }>(
        "/api/user/messages?unread=" // full list; unread_count is computed server-side
      );
      setMessages(
        res.messages.slice(0, 5).map((message) => ({
          message,
          to: message.recipient_id ? (message.recipient_name ?? "You") : "Team",
          at: message.created_at,
        }))
      );
      setUnread(res.unread_count);
    } catch {
      /* the slice stays quiet on errors; the next poll retries */
    }
  }, []);

  useEffect(() => {
    void loadMessages();
    const interval = setInterval(() => void loadMessages(), MSG_POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void loadMessages();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [loadMessages]);

  useEffect(() => {
    // inboxNonce starts at 0 (mount covered by loadMessages above); any bump
    // after that is an explicit "refresh now" from the inbox composer.
    if (inboxNonce === 0) return;
    void loadMessages();
  }, [inboxNonce, loadMessages]);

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
      className="cmdbar pane"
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
            title="Messages — click to open the inbox"
            onClick={() => onOpenInbox?.()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onOpenInbox?.();
              }
            }}
          >
            <div className="cmdb-msgs-head">
              <span className="cmdb-msgs-title">Messages</span>
              <span
                className={`cmdb-msgs-badge${unread === 0 ? " zero" : ""}`}
                aria-label={`${unread} unread messages`}
              >
                {unread}
              </span>
            </div>
            <div className="cmdb-msgs-feed" role="log" aria-label="Messages">
              {messages.length === 0 ? (
                <div className="cmdb-msg-row">
                  <span className="cmdb-msg-title">Inbox empty</span>
                </div>
              ) : (
                messages.map((row) => (
                  <div
                    key={row.message.id}
                    className={`cmdb-msg-row${row.message.read ? "" : " unread"}`}
                    title={`${row.message.sender_name ?? "Agent"} → ${row.to} · ${row.message.title} · ${row.at}`}
                  >
                    {!row.message.read && <span className="cmdb-msg-dot" aria-hidden="true" />}
                    <span className="cmdb-msg-title">{row.message.title}</span>
                    <span className="cmdb-msg-sender">{row.message.sender_name ?? "Agent"}</span>
                    <span className="cmdb-msg-sep" aria-hidden="true">·</span>
                    <span className="cmdb-msg-when">{age(row.at, now)}</span>
                  </div>
                ))
              )}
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
