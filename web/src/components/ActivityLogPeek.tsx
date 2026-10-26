import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../api/client";
import type { ActivityData } from "../types";

/* ---------------------------------------------------------------------------
   TELEMETRY pop-up for the Cockpit heat widget: a flat mono who-did-what list
   from GET /api/user/activity with a day-window filter (Today/7d/30d/90d).
   Rows are unstyled: [HH:MM] [actor] [action verb] [detail verbatim, wrapped].
   Self-contained styling: index.css is not touched.
   ------------------------------------------------------------------------- */

const WINDOWS: { label: string; days: number }[] = [
  { label: "Today", days: 1 },
  { label: "7d", days: 7 },
  { label: "30d", days: 30 },
  { label: "90d", days: 90 },
];

const LOGS_CSS = `
.rawlogs {
  width: min(700px, 92vw);
  max-height: 84vh;
}
.rawlogs-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 16px;
  border-bottom: 1px solid var(--frost-hair, rgba(148, 163, 184, 0.3));
}
.rawlogs-select {
  appearance: none;
  width: auto;
  border: 1px solid var(--frost-hair, rgba(148, 163, 184, 0.3));
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.92);
  color: var(--frost-ink, #0f172a);
  font-family: var(--frost-mono, monospace);
  font-size: 11px;
  padding: 4px 7px;
  outline: none;
}
.rawlogs-hint {
  flex: 1;
  min-width: 0;
  text-align: right;
  font-family: var(--frost-mono, monospace);
  font-size: 9.5px;
  letter-spacing: 0.06em;
  color: var(--frost-ink-3, #94a3b8);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rawlogs-list {
  display: flex;
  flex-direction: column;
  min-height: 0;
  max-height: 60vh;
  overflow-y: auto;
  font-family: var(--frost-mono, monospace);
}
.rawlogs-row {
  display: grid;
  grid-template-columns: 48px 88px 64px minmax(0, 1fr);
  gap: 10px;
  align-items: start;
  padding: 6px 16px;
  border-bottom: 1px solid var(--frost-hair-soft, rgba(148, 163, 184, 0.18));
  font-size: 11px;
  line-height: 1.5;
  color: var(--frost-ink-2, #475569);
  min-width: 0;
}
.rawlogs-when {
  font-variant-numeric: tabular-nums;
  color: var(--frost-ink-3, #94a3b8);
  flex: none;
}
.rawlogs-actor {
  color: var(--frost-ink, #0f172a);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.rawlogs-verb {
  color: var(--frost-ice-deep, #0e7490);
}
.rawlogs-detail {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--frost-ink-2, #475569);
}
.rawlogs-empty {
  margin: 0;
  padding: 18px 16px;
  font-size: 12px;
  color: var(--frost-ink-3, #94a3b8);
}
@media (max-width: 560px) {
  .rawlogs-row {
    grid-template-columns: 40px 70px 52px minmax(0, 1fr);
    gap: 6px;
    font-size: 10.5px;
  }
}
`;

export function ActivityLogPeek({ onClose }: { onClose: () => void }) {
  const [days, setDays] = useState(7);
  const [data, setData] = useState<ActivityData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async (windowDays: number) => {
    try {
      const res = await api<ActivityData>(`/api/user/activity?days=${windowDays}`);
      setData(res);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Failed to load telemetry.");
    }
  }, []);

  useEffect(() => {
    void load(days);
  }, [days, load]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const events = data?.events ?? [];

  return createPortal(
    <div
      className="ck-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <style>{LOGS_CSS}</style>
      <div className="ck-modal rawlogs" role="dialog" aria-label="Telemetry">
        <div className="ck-modal-head">
          <h2>Telemetry</h2>
          <button
            type="button"
            className="ck-modal-close"
            aria-label="Close"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="rawlogs-toolbar">
          <select
            className="rawlogs-select"
            aria-label="Event window"
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
          >
            {WINDOWS.map((w) => (
              <option key={w.days} value={w.days}>
                {w.label}
              </option>
            ))}
          </select>
          <span className="rawlogs-hint">
            Full history · {events.length} event{events.length === 1 ? "" : "s"} · newest first
          </span>
        </div>
        <div className="rawlogs-list">
          {loadError ? (
            <div className="error-text" role="alert" style={{ padding: "12px 16px" }}>
              {loadError}
            </div>
          ) : events.length === 0 ? (
            <p className="rawlogs-empty">No telemetry in this window.</p>
          ) : (
            events.map((event) => {
              const at = new Date(event.at);
              const hhmm = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
              return (
                <div key={event.id} className="rawlogs-row">
                  <span className="rawlogs-when">{hhmm}</span>
                  <span className="rawlogs-actor">{event.actor}</span>
                  <span className="rawlogs-verb">{event.action}</span>
                  <span className="rawlogs-detail">{event.detail ?? ""}</span>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
