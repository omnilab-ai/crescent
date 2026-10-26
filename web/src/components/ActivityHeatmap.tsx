import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { ActivityActor, ActivityData } from "../types";

const TICK_EVERY = 5;
const LEVELS = 5;

/** UTC calendar day keys, oldest first, from the server's zero-filled buckets. */
function dayKeysOf(actor: ActivityActor | undefined, days: number, since: string): string[] {
  const keys = Object.keys(actor?.per_day ?? {}).sort();
  if (keys.length) return keys;
  // Fallback only if the server did not zero-fill (kept for safety): derive keys
  // from `since` so the grid always has `days` columns.
  const start = new Date(since);
  return Array.from({ length: days }, (_, i) =>
    new Date(start.getTime() + i * 86_400_000).toISOString().slice(0, 10)
  );
}

function tickLabel(dayKey: string): string {
  const d = new Date(`${dayKey}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return dayKey;
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** 0 = no activity, 1..5 = intensity relative to the busiest cell. */
function levelFor(count: number, max: number): number {
  if (count <= 0) return 0;
  return Math.max(1, Math.min(LEVELS, Math.ceil((count / Math.max(1, max)) * LEVELS)));
}

export type ActivityHeatmapProps = {
  /** Heading stem, e.g. the cockpit's translated telemetry panel label. The
   *  component has no i18n hook of its own, so the caller passes the wording it
   *  already shows in the panel head; standalone mounts fall back to
   *  "Telemetry" and the row still reads "<stem> · last N days". */
  label?: string;
};

export function ActivityHeatmap({ label = "Telemetry" }: ActivityHeatmapProps) {
  const [data, setData] = useState<ActivityData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const inflight = useRef(false);

  const load = useCallback(async () => {
    // focus and visibilitychange can both fire when the window regains focus;
    // the guard keeps that from issuing two overlapping requests.
    if (inflight.current) return;
    inflight.current = true;
    try {
      const res = await api<ActivityData>("/api/user/activity");
      setData(res);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load activity.");
    } finally {
      inflight.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const onFocus = () => void load();
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  const days = data?.days ?? 30;
  const actors = data?.actors ?? [];
  const dayKeys = dayKeysOf(actors[0], days, data?.since ?? new Date().toISOString());
  const maxCount = actors.reduce(
    (max, actor) => Math.max(max, ...Object.values(actor.per_day)),
    0
  );
  const total = actors.reduce((sum, actor) => sum + actor.total, 0);
  const hasActivity = total > 0;

  return (
    <section className="cockpit-panel activity-panel" aria-labelledby="activity-title">
      <div className="activity-head">
        <h2 id="activity-title">{label} · last {days} days</h2>
        <div className="activity-legend" aria-hidden="true">
          <span>less</span>
          {Array.from({ length: LEVELS }, (_, i) => (
            <span key={i} className={`activity-cell lvl-${i + 1}`} />
          ))}
          <span>more</span>
        </div>
      </div>

      {loading && !data ? (
        <p className="cockpit-empty">Loading activity…</p>
      ) : error ? (
        <div className="error-text" role="alert">
          {error}{" "}
          <button type="button" className="btn btn-sm" onClick={() => void load()}>
            Retry
          </button>
        </div>
      ) : !hasActivity ? (
        <p className="cockpit-empty">No activity yet</p>
      ) : (
        <div className="activity-scroll">
          <div
            className="activity-grid"
            style={{
              gridTemplateColumns: `minmax(110px, max-content) repeat(${dayKeys.length}, 12px)`,
            }}
          >
            <div className="activity-corner" aria-hidden="true" />
            {dayKeys.map((key, i) => (
              <div key={`tick-${key}`} className="activity-tick">
                {i % TICK_EVERY === 0 ? tickLabel(key) : ""}
              </div>
            ))}

            {actors.map((actor) => (
              <Fragment key={actor.id}>
                <div className="activity-actor" title={`${actor.label} — ${actor.total} actions`}>
                  {actor.label}
                </div>
                {dayKeys.map((key) => {
                  const count = actor.per_day[key] ?? 0;
                  const level = levelFor(count, maxCount);
                  return (
                    <div
                      key={`${actor.id}-${key}`}
                      className={`activity-cell lvl-${level}`}
                      title={`${actor.label} — ${count} actions on ${key}`}
                    />
                  );
                })}
              </Fragment>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
