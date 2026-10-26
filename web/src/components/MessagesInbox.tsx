import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";

/* ---------------------------------------------------------------------------
   Comms — "Com log" single terminal panel for the Cockpit. One register at the
   top (big unread counter), day-divided log lines that expand in place and
   mark themselves read, All/Unread mono tabs, and header tools (mark all read,
   close). The shell is the former Messages inbox, repurposed to carry
   notifications from /api/user/notifications (friend, task/event reminders,
   agent key creation, system). Self-contained styling: index.css untouched.
   --------------------------------------------------------------------------- */

export type CommsKind =
  | "friend_request"
  | "friend_accept"
  | "task_due"
  | "event_soon"
  | "agent_key"
  | "system";

export type CommsItem = {
  id: string;
  kind: CommsKind | string;
  title: string;
  body: string;
  link: string | null;
  at: string;
  read: boolean;
  /** Server-derived reminder (task due / event soon): read-only, no actions. */
  derived: boolean;
  actorName?: string | null;
};

type Feed = { items: CommsItem[]; unread: number };

/** Kind glyph + tone; friend = teal, task/event = ice, agent = amber, system = grey. */
const KIND_META: Record<string, { letter: string; tone: string }> = {
  friend_request: { letter: "F", tone: "friend" },
  friend_accept: { letter: "F", tone: "friend" },
  task_due: { letter: "T", tone: "ice" },
  event_soon: { letter: "E", tone: "ice" },
  agent_key: { letter: "K", tone: "amber" },
  system: { letter: "S", tone: "grey" },
};

function kindMeta(kind: string): { letter: string; tone: string } {
  return KIND_META[kind] ?? { letter: (kind || "s").slice(0, 1).toUpperCase(), tone: "grey" };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Compact stamp, same shape the activity rows use: just now · 5m ago · 3h ago
 * · yesterday · 3d ago · 12 Mar. Local copy on purpose — AgentsPage's helper
 * is not part of this component's contract.
 */
function relativeStamp(iso: string, now: Date): string {
  const at = new Date(iso).getTime();
  if (!Number.isFinite(at)) return "—";
  const ms = now.getTime() - at;
  if (ms < 60_000) return "just now";
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day === 1) return "yesterday";
  if (day < 7) return `${day}d ago`;
  const d = new Date(at);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** Day bucket for the TODAY / YESTERDAY separators. */
function dayKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "unknown";
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function dayLabel(iso: string, now: Date): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Undated";
  if (dayKey(iso) === dayKey(now.toISOString())) return "Today";
  const y = new Date(now.getTime() - 86_400_000);
  if (dayKey(iso) === dayKey(y.toISOString())) return "Yesterday";
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

const INBOX_CSS = `
.ck-overlay.comlog-veil {
  background: rgba(233, 240, 247, 0.55);
  backdrop-filter: blur(8px) saturate(115%);
  -webkit-backdrop-filter: blur(8px) saturate(115%);
  padding: 24px 18px;
}
.ck-modal.comlog {
  --cl-ink: #0e1b28;
  --cl-ink-2: #33475c;
  --cl-ink-3: #5f748a;
  --cl-ink-4: #8ea2b6;
  --cl-ice: #0ea5e9;
  --cl-ice-bright: #22d3ee;
  --cl-ice-deep: #0369a1;
  --cl-hair: #d7e1ec;
  --cl-hair-2: #e6edf5;
  --cl-hair-3: #c3d2e2;
  --cl-panel-2: #f7fafd;
  --cl-panel-3: #eef3f9;
  --cl-rose: #e11d48;
  --cl-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --cl-mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
  position: relative;
  width: min(700px, 100%);
  height: min(680px, 86vh);
  max-height: 86vh;
  display: flex;
  flex-direction: column;
  padding: 0;
  overflow: hidden;
  color: var(--cl-ink);
  font-family: var(--cl-sans);
  font-size: 14px;
  line-height: 1.5;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.96), rgba(247, 250, 253, 0.98));
  border: 1px solid rgba(195, 210, 226, 0.9);
  border-radius: 12px;
  box-shadow: 0 2px 6px rgba(15, 32, 52, 0.08), 0 40px 90px -40px rgba(14, 42, 70, 0.6), 0 0 0 4px rgba(255, 255, 255, 0.25);
  outline: none;
}
.ck-modal.comlog * { box-sizing: border-box; }

/* ---------------- header register ---------------- */
.cl-head {
  flex: none;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 14px;
  padding: 13px 18px 11px;
  border-bottom: 1px solid var(--cl-hair);
}
.cl-headmain { min-width: 0; }
.cl-eb {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-bottom: 2px;
  font-family: var(--cl-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.3em;
  text-transform: uppercase;
  color: var(--cl-ice-deep);
}
.cl-eb::after { content: ""; width: 40px; height: 1px; background: var(--cl-hair-3); flex: none; }
.cl-title { margin: 0; font-size: 18px; font-weight: 600; letter-spacing: -0.02em; color: var(--cl-ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cl-title-extra { color: var(--cl-ink-3); font-weight: 500; }
.cl-counter { flex: none; text-align: right; display: flex; flex-direction: column; align-items: flex-end; }
.cl-n { display: inline-flex; align-items: center; gap: 8px; font-size: 30px; font-weight: 600; letter-spacing: -0.02em; line-height: 1; color: var(--cl-ice-deep); }
.cl-n .pip { width: 8px; height: 8px; border-radius: 50%; background: var(--cl-ice-bright); box-shadow: 0 0 0 4px rgba(34, 211, 238, 0.16); }
.cl-k { margin-top: 3px; font-family: var(--cl-mono); font-size: 8px; font-weight: 600; letter-spacing: 0.26em; text-transform: uppercase; color: var(--cl-ink-4); white-space: nowrap; }
.cl-tools { flex: none; display: flex; gap: 6px; }
.cl-tool {
  appearance: none;
  width: 30px;
  height: 30px;
  padding: 0;
  display: grid;
  place-items: center;
  border: 1px solid transparent;
  border-radius: 7px;
  background: none;
  color: var(--cl-ink-4);
  cursor: pointer;
  transition: color 0.15s, background 0.15s, border-color 0.15s;
}
.cl-tool svg { width: 15px; height: 15px; stroke: currentColor; fill: none; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
.cl-tool:hover { color: var(--cl-ink); background: #fff; border-color: var(--cl-hair); }
.cl-tool:disabled { opacity: 0.4; cursor: default; background: none; border-color: transparent; color: var(--cl-ink-4); }
.cl-tool:focus-visible { outline: 2px solid var(--cl-ice); outline-offset: 2px; }

/* ---------------- All / Unread register tabs ---------------- */
.cl-tabs { flex: none; display: flex; align-items: stretch; gap: 2px; padding: 0 16px; border-bottom: 1px solid var(--cl-hair-2); }
.cl-tab {
  appearance: none;
  padding: 7px 9px 6px;
  margin-bottom: -1px;
  border: none;
  border-bottom: 2px solid transparent;
  background: none;
  font-family: var(--cl-mono);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--cl-ink-4);
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s;
}
.cl-tab:hover { color: var(--cl-ink-2); }
.cl-tab.on { color: var(--cl-ice-deep); border-bottom-color: var(--cl-ice); }
.cl-tab:focus-visible { outline: 2px solid var(--cl-ice); outline-offset: -2px; }
.cl-tab i { font-style: normal; font-weight: 400; color: var(--cl-ink-4); margin-left: 6px; }
.cl-hint { margin-left: auto; align-self: center; font-family: var(--cl-mono); font-size: 8.5px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--cl-ink-4); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

/* ---------------- log body ---------------- */
.cl-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; -webkit-overflow-scrolling: touch; padding-bottom: 8px; }
.cl-divider {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 13px 20px 7px;
  font-family: var(--cl-mono);
  font-size: 8.5px;
  font-weight: 600;
  letter-spacing: 0.3em;
  text-transform: uppercase;
  color: var(--cl-ink-4);
}
.cl-divider::after { content: ""; flex: 1; height: 1px; background: var(--cl-hair-2); }
.cl-divider .cnt { color: var(--cl-ice-deep); letter-spacing: 0.14em; }

.cl-line {
  position: relative;
  min-height: 44px;
  padding: 12px 20px 13px;
  border-top: 1px solid var(--cl-hair-2);
  cursor: pointer;
  transition: background 0.15s;
}
.cl-line:hover { background: #f5fafd; }
.cl-line:focus-visible { outline: 2px solid var(--cl-ice); outline-offset: -2px; }
.cl-line.open { background: #fbfdff; }
.cl-line-head { display: flex; align-items: center; gap: 10px; min-width: 0; }
.cl-dot { width: 8px; height: 8px; flex: none; border-radius: 50%; background: var(--cl-ice-bright); box-shadow: 0 0 7px rgba(34, 211, 238, 0.7); }
.cl-dot.off { visibility: hidden; }
.cl-kind {
  flex: none;
  width: 16px;
  height: 16px;
  display: grid;
  place-items: center;
  border: 1px solid var(--cl-hair-2);
  border-radius: 3px;
  background: var(--cl-panel-2);
  font-family: var(--cl-mono);
  font-size: 9px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: 0;
  color: var(--cl-ink-3);
}
.cl-kind.friend { color: #0f766e; background: #f0fdfa; border-color: #99f6e4; }
.cl-kind.ice { color: #0369a1; background: #f0f9ff; border-color: #bae6fd; }
.cl-kind.amber { color: #b45309; background: #fffbeb; border-color: #fde68a; }
.cl-kind.grey { color: #475569; background: #f1f5f9; border-color: #cbd5e1; }
.cl-auto {
  flex: none;
  padding: 0 5px;
  border: 1px solid var(--cl-hair-2);
  border-radius: 3px;
  background: var(--cl-panel-3);
  font-family: var(--cl-mono);
  font-size: 7.5px;
  font-weight: 600;
  letter-spacing: 0.16em;
  line-height: 14px;
  text-transform: uppercase;
  color: var(--cl-ink-4);
}
.cl-title-caps {
  flex: 1 1 auto;
  min-width: 0;
  font-family: var(--cl-mono);
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--cl-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.cl-title-caps b { color: var(--cl-ice-bright); font-weight: 600; margin-right: 2px; }
.cl-schip {
  flex: none;
  padding: 1px 7px;
  border: 1px solid var(--cl-hair-2);
  border-radius: 3px;
  background: var(--cl-panel-2);
  font-family: var(--cl-mono);
  font-size: 8.5px;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--cl-ink-3);
  max-width: 150px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cl-time { flex: none; font-family: var(--cl-mono); font-size: 9px; letter-spacing: 0.1em; text-transform: uppercase; color: var(--cl-ink-4); }
.cl-line-body {
  margin-top: 6px;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--cl-ink-3);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.cl-line.open .cl-line-body { display: block; -webkit-line-clamp: unset; }
.cl-agentnote { display: inline-flex; align-items: center; gap: 6px; margin-top: 5px; font-family: var(--cl-mono); font-size: 8px; font-weight: 600; letter-spacing: 0.2em; text-transform: uppercase; color: var(--cl-ink-4); }
.cl-agentnote::before { content: ""; width: 12px; height: 1px; background: var(--cl-hair-3); flex: none; }
.cl-empty { margin: 0; padding: 20px; font-size: 12px; color: var(--cl-ink-4); }
.cl-err { margin: 10px 20px; padding: 7px 10px; border: 1px solid #fecaca; border-radius: 6px; background: #fef2f2; font-size: 12px; color: #b91c1c; }

@media (max-width: 760px) {
  .ck-overlay.comlog-veil { padding: 0 0 calc(57px + env(safe-area-inset-bottom)); align-items: stretch; }
  .ck-modal.comlog {
    width: 100%;
    height: calc(100dvh - 57px - env(safe-area-inset-bottom));
    max-height: calc(100dvh - 57px - env(safe-area-inset-bottom));
    border-radius: 0;
    border-left: none;
    border-right: none;
  }
  .cl-head { padding: 11px 13px 9px; gap: 10px; align-items: start; }
  .cl-title { font-size: 16px; }
  .cl-title-extra { display: none; }
  .cl-n { font-size: 22px; gap: 7px; }
  .cl-n .pip { width: 7px; height: 7px; box-shadow: 0 0 0 3px rgba(34, 211, 238, 0.16); }
  .cl-k { font-size: 7.5px; letter-spacing: 0.18em; }
  .cl-tabs { padding: 0 12px; }
  .cl-hint { display: none; }
  .cl-line { padding: 11px 14px 12px; min-height: 44px; }
  .cl-divider { padding: 12px 14px 7px; }
  .cl-line-head { flex-wrap: wrap; gap: 6px 8px; }
  .cl-title-caps { flex: 1 1 100%; order: -1; white-space: normal; letter-spacing: 0.12em; }
  .cl-schip { max-width: 120px; }
}
`;

/** Small kind glyph — monospace letter in a hairline chip, colour per kind. */
function KindGlyph({ kind }: { kind: string }) {
  const meta = kindMeta(kind);
  return (
    <span className={`cl-kind ${meta.tone}`} aria-hidden="true">
      {meta.letter}
    </span>
  );
}

export function MessagesInbox({
  onClose,
  onMutated,
}: {
  onClose: () => void;
  /** Called after every read/mark-all so the CommandBar slice can refetch. */
  onMutated?: () => void;
}) {
  const navigate = useNavigate();
  const [items, setItems] = useState<CommsItem[] | null>(null);
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [sweeping, setSweeping] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api<Feed>("/api/user/notifications");
      setItems(res.items);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Failed to load notifications.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  /* Focus trap: Tab cycles inside the panel, focus returns on unmount. */
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    const onTab = (event: KeyboardEvent) => {
      const panel = panelRef.current;
      if (event.key !== "Tab" || !panel) return;
      const nodes = panel.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      const list = Array.from(nodes).filter((el) => el.offsetWidth > 0 || el.offsetHeight > 0);
      if (list.length === 0) return;
      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || active === panel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onTab);
    return () => {
      document.removeEventListener("keydown", onTab);
      previous?.focus?.();
    };
  }, []);

  /** Derived reminders are read-only; they never carry an unread signal. */
  const isUnread = (item: CommsItem) => !item.read && !item.derived;

  /** Optimistic read: flip locally, then POST /notifications/:id/read. */
  function markRead(id: string) {
    setItems((prev) => (prev ?? []).map((item) => (item.id === id ? { ...item, read: true } : item)));
    void api(`/api/user/notifications/${id}/read`, { method: "POST" })
      .then(() => onMutated?.())
      .catch(() => {
        void load();
      });
  }

  /** Row click: follow the link (when there is one) and mark itself read. */
  function openRow(item: CommsItem) {
    if (item.link) {
      if (isUnread(item)) markRead(item.id);
      onClose();
      navigate(item.link);
      return;
    }
    setExpandedId((prev) => (prev === item.id ? null : item.id));
    if (isUnread(item)) markRead(item.id);
  }

  /** Register tool: one read-all sweep, then refresh from the server. */
  async function markAllRead() {
    const unread = (items ?? []).filter(isUnread);
    if (unread.length === 0 || sweeping) return;
    setSweeping(true);
    setItems((prev) => (prev ?? []).map((item) => (item.read ? item : { ...item, read: true })));
    try {
      await api("/api/user/notifications/read-all", { method: "POST" });
      onMutated?.();
    } catch {
      void load();
    } finally {
      setSweeping(false);
    }
  }

  const visible = (items ?? []).filter((item) => (filter === "unread" ? isUnread(item) : true));
  const unreadCount = (items ?? []).filter(isUnread).length;
  const now = new Date();

  /* day dividers: TODAY / YESTERDAY / dated, in the order the API sent them */
  const groups: { key: string; label: string; items: CommsItem[] }[] = [];
  for (const item of visible) {
    const key = dayKey(item.at);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(item);
    else groups.push({ key, label: dayLabel(item.at, now), items: [item] });
  }

  return createPortal(
    <div
      className="ck-overlay comlog-veil"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <style>{INBOX_CSS}</style>
      <div
        className="ck-modal comlog"
        role="dialog"
        aria-modal="true"
        aria-label="Comms — notifications"
        tabIndex={-1}
        ref={panelRef}
      >
        <div className="cl-head">
          <div className="cl-headmain">
            <div className="cl-eb">Com log</div>
            <h2 className="cl-title">
              Comms<span className="cl-title-extra"> — Crescent channel</span>
            </h2>
          </div>
          <div className="cl-counter">
            <span className="cl-n" aria-live="polite" aria-atomic="true">
              {items === null ? "—" : unreadCount}
              <i className="pip" aria-hidden="true" />
            </span>
            <span className="cl-k">Unread signals</span>
          </div>
          <div className="cl-tools">
            <button
              type="button"
              className="cl-tool"
              aria-label="Mark all read"
              title="Mark all read"
              disabled={unreadCount === 0 || sweeping}
              onClick={() => void markAllRead()}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M9 12.5l3 3 8-8M4 12.5l3 3m3.5-9 8 8" />
              </svg>
            </button>
            <button type="button" className="cl-tool" aria-label="Close" title="Close" onClick={onClose}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>
        </div>

        <div className="cl-tabs" role="group" aria-label="Comms filter">
          <button
            type="button"
            aria-pressed={filter === "all"}
            className={`cl-tab${filter === "all" ? " on" : ""}`}
            onClick={() => setFilter("all")}
          >
            All<i aria-hidden="true">{items === null ? "" : (items ?? []).length}</i>
          </button>
          <button
            type="button"
            aria-pressed={filter === "unread"}
            className={`cl-tab${filter === "unread" ? " on" : ""}`}
            onClick={() => setFilter("unread")}
          >
            Unread<i aria-hidden="true">{items === null ? "" : unreadCount}</i>
          </button>
          <span className="cl-hint">
            {items === null ? "loading…" : `${visible.length} line${visible.length === 1 ? "" : "s"}`}
          </span>
        </div>

        <div className="cl-body">
          {loadError ? (
            <div className="cl-err" role="alert">
              {loadError}
            </div>
          ) : visible.length === 0 ? (
            <p className="cl-empty">
              {filter === "unread" ? "You are all caught up." : "Nothing to report."}
            </p>
          ) : (
            groups.map((group) => (
              <div key={group.key}>
                <div className="cl-divider">
                  {group.label} <span className="cnt">· {group.items.length}</span>
                </div>
                {group.items.map((item) => {
                  const isOpen = expandedId === item.id;
                  const canExpand = !item.link;
                  const stampLabel = `${relativeStamp(item.at, now)}${
                    group.label === "Yesterday" ? " · yst" : ""
                  }`;
                  return (
                    <article
                      key={item.id}
                      className={`cl-line${isOpen ? " open" : ""}`}
                      role="button"
                      tabIndex={0}
                      aria-expanded={canExpand ? isOpen : undefined}
                      aria-controls={canExpand ? `cl-body-${item.id}` : undefined}
                      data-comms-id={item.id}
                      onClick={() => openRow(item)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          openRow(item);
                        }
                      }}
                    >
                      <div className="cl-line-head">
                        <KindGlyph kind={item.kind} />
                        {item.derived ? (
                          <span className="cl-auto" title="Generated automatically">
                            auto
                          </span>
                        ) : (
                          <span className={`cl-dot${item.read ? " off" : ""}`} aria-hidden="true" />
                        )}
                        <span className="cl-title-caps">
                          <b aria-hidden="true">&gt;</b> {item.title}
                        </span>
                        {item.actorName && <span className="cl-schip">{item.actorName}</span>}
                        <span className="cl-time">{stampLabel}</span>
                      </div>
                      <div className="cl-line-body" id={`cl-body-${item.id}`}>
                        {item.body}
                      </div>
                      {item.derived && isOpen && (
                        <div className="cl-agentnote">Generated reminder · read-only</div>
                      )}
                    </article>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
