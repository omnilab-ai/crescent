import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../api/client";
import type { Agent, Message } from "../types";

/* ---------------------------------------------------------------------------
   Messages Inbox — "Com log" single terminal panel for the Cockpit. One
   register at the top (big unread counter), day-divided log lines that expand
   in place and mark themselves read, All/Unread mono tabs, and a pinned
   compose register (Team broadcast | self; agent contacts stay listed but
   disabled — agent senders connect via the API, see
   server/src/routes/messages.ts). Self-contained styling: index.css untouched.
   ------------------------------------------------------------------------- */

type Draft = { recipient: string; title: string; body: string };

const EMPTY_DRAFT: Draft = { recipient: "team", title: "", body: "" };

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
.cl-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding-bottom: 4px; }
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
.cl-title-caps {
  flex: 1 1 auto;
  min-width: 0;
  font-family: var(--cl-mono);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.2em;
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
.cl-schip.bcst { color: #0f766e; background: #f0fdfa; border-color: #99f6e4; }
.cl-schip.agent { color: #64748b; background: #f1f5f9; border-color: #cbd5e1; }
.cl-schip.pair { color: #0369a1; background: #e6f7ff; border-color: #bae6fd; }
.cl-schip.alt { color: #6d28d9; background: #f5f3ff; border-color: #ddd6fe; }
.cl-dest { flex: none; font-family: var(--cl-mono); font-size: 8.5px; letter-spacing: 0.08em; color: var(--cl-ink-4); }
.cl-time { flex: none; font-family: var(--cl-mono); font-size: 9px; letter-spacing: 0.1em; text-transform: uppercase; color: var(--cl-ink-4); }
.cl-line-body {
  margin-top: 6px;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--cl-ink-2);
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

/* ---------------- pinned compose register ---------------- */
.cl-compose { flex: none; display: flex; flex-direction: column; gap: 7px; padding: 10px 18px 12px; border-top: 1px solid var(--cl-hair); background: var(--cl-panel-2); }
.cl-compose-top { display: flex; align-items: center; gap: 8px; min-width: 0; }
.cl-rec {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  flex: none;
  max-width: 210px;
  padding: 4px 9px;
  border: 1px dashed var(--cl-hair-3);
  border-radius: 4px;
  background: transparent;
  font-family: var(--cl-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--cl-ink-4);
  cursor: pointer;
  transition: color 0.15s, border-color 0.15s, background 0.15s;
}
.cl-rec:hover, .cl-rec:focus-within { color: var(--cl-ice-deep); border-color: #bae6fd; background: #f0f8fd; }
.cl-rec .sig { width: 6px; height: 6px; flex: none; border-radius: 50%; background: var(--cl-ice-bright); box-shadow: 0 0 0 3px rgba(34, 211, 238, 0.15); }
.cl-rec .rec-txt { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cl-rec .chev { width: 8px; height: 8px; flex: none; stroke: currentColor; fill: none; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.cl-rec select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; appearance: none; border: none; cursor: pointer; }
.cl-note { min-width: 0; font-family: var(--cl-mono); font-size: 8px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--cl-ink-4); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cl-compose-row { display: flex; align-items: flex-end; gap: 8px; }
.cl-fields { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.cl-subject {
  width: 100%;
  min-width: 0;
  padding: 5px 2px;
  border: none;
  border-bottom: 1px solid var(--cl-hair);
  background: transparent;
  font-family: var(--cl-mono);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--cl-ink);
  outline: none;
  transition: border-color 0.15s;
}
.cl-subject::placeholder { color: var(--cl-ink-4); font-weight: 400; letter-spacing: 0.08em; }
.cl-subject:focus { border-bottom-color: var(--cl-ice); }
.cl-body-in {
  width: 100%;
  min-width: 0;
  min-height: 40px;
  max-height: 108px;
  padding: 5px 2px;
  border: none;
  border-bottom: 1px solid var(--cl-hair);
  background: transparent;
  font-family: var(--cl-sans);
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--cl-ink);
  resize: none;
  outline: none;
  transition: border-color 0.15s;
}
.cl-body-in::placeholder { color: var(--cl-ink-4); }
.cl-body-in:focus { border-bottom-color: var(--cl-ice); }
.cl-send {
  appearance: none;
  flex: none;
  padding: 6px 13px;
  border: none;
  border-radius: 4px;
  background: none;
  font-family: var(--cl-mono);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--cl-ice-deep);
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}
.cl-send:hover { background: rgba(14, 165, 233, 0.1); }
.cl-send:disabled { color: var(--cl-ink-4); background: none; cursor: default; }
.cl-send:focus-visible { outline: 2px solid var(--cl-ice); outline-offset: 1px; }

@media (max-width: 760px) {
  .ck-overlay.comlog-veil { padding: 0; align-items: stretch; }
  .ck-modal.comlog { width: 100%; height: 100dvh; max-height: 100dvh; border-radius: 0; border-left: none; border-right: none; }
  .cl-head { padding: 11px 13px 9px; gap: 10px; align-items: start; }
  .cl-title { font-size: 16px; }
  .cl-title-extra { display: none; }
  .cl-n { font-size: 22px; gap: 7px; }
  .cl-n .pip { width: 7px; height: 7px; box-shadow: 0 0 0 3px rgba(34, 211, 238, 0.16); }
  .cl-k { font-size: 7.5px; letter-spacing: 0.18em; }
  .cl-tabs { padding: 0 12px; }
  .cl-hint { display: none; }
  .cl-line { padding: 11px 14px 12px; }
  .cl-divider { padding: 12px 14px 7px; }
  .cl-line-head { flex-wrap: wrap; gap: 6px 8px; }
  .cl-title-caps { flex: 1 1 100%; order: -1; white-space: normal; letter-spacing: 0.14em; }
  .cl-dest { display: none; }
  .cl-schip { max-width: 120px; }
  .cl-compose { padding: 9px 13px 11px; }
  .cl-compose-top { flex-wrap: wrap; row-gap: 5px; }
  .cl-note { white-space: normal; }
  .cl-compose-row { flex-direction: column; align-items: stretch; gap: 4px; }
  .cl-send { align-self: flex-end; }
}
`;

export function MessagesInbox({
  onClose,
  onMutated,
}: {
  onClose: () => void;
  /** Called after every send/read so the CommandBar slice can refetch. */
  onMutated?: () => void;
}) {
  const [rows, setRows] = useState<Message[] | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [sending, setSending] = useState(false);
  const [sweeping, setSweeping] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api<{ messages: Message[]; unread_count: number }>("/api/user/messages");
      setRows(res.messages);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Failed to load messages.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    api<{ agents: Agent[] }>("/api/user/agents")
      .then((res) => {
        if (!cancelled) setAgents(res.agents);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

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

  /** Expand-on-place: opening a row marks it read (optimistic + PATCH). */
  function openRow(message: Message) {
    setExpandedId((prev) => (prev === message.id ? null : message.id));
    if (message.read) return;
    setRows((prev) =>
      (prev ?? []).map((m) => (m.id === message.id ? { ...m, read: true, read_at: new Date().toISOString() } : m))
    );
    void api<{ message: Message }>(`/api/user/messages/${message.id}/read`, { method: "PATCH" })
      .then(() => onMutated?.())
      .catch(() => {
        void load();
      });
  }

  /** Register tool: mark every unread line read, one PATCH per line. */
  async function markAllRead() {
    const unread = (rows ?? []).filter((m) => !m.read);
    if (unread.length === 0 || sweeping) return;
    setSweeping(true);
    setRows((prev) =>
      (prev ?? []).map((m) => (m.read ? m : { ...m, read: true, read_at: new Date().toISOString() }))
    );
    try {
      for (const message of unread) {
        await api(`/api/user/messages/${message.id}/read`, { method: "PATCH" });
      }
      onMutated?.();
    } catch {
      void load();
    } finally {
      setSweeping(false);
    }
  }

  const activeAgents = agents.filter((a) => a.active);

  async function send() {
    if (sending || !draft.title.trim() || !draft.body.trim()) return;
    setSending(true);
    setSendError(null);
    const recipient = activeAgents.find((a) => a.id === draft.recipient);
    const payload: Record<string, unknown> =
      draft.recipient === "team" || draft.recipient === "me"
        ? { title: draft.title, body: draft.body }
        : {
            title: draft.title,
            body: draft.body,
            recipient_type: "agent",
            recipient_id: draft.recipient,
            recipient_name: recipient?.name,
          };
    // Direct agent sends are refused server-side for now; only team/self go
    // through the composer, agent contacts stay listed-but-disabled.
    try {
      const res = await api<{ message: Message }>("/api/user/messages", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setRows((prev) => [res.message, ...(prev ?? [])]);
      setDraft(EMPTY_DRAFT);
      onMutated?.();
    } catch (err) {
      setSendError(err instanceof Error ? err.message : "Could not send message.");
    } finally {
      setSending(false);
    }
  }

  const visible = (rows ?? []).filter((m) => (filter === "unread" ? !m.read : true));
  const unreadCount = (rows ?? []).filter((m) => !m.read).length;
  const now = new Date();

  /* day dividers: TODAY / YESTERDAY / dated, in the order the API sent them */
  const groups: { key: string; label: string; items: Message[] }[] = [];
  for (const message of visible) {
    const key = dayKey(message.created_at);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(message);
    else groups.push({ key, label: dayLabel(message.created_at, now), items: [message] });
  }

  const recipientLabel =
    draft.recipient === "team"
      ? "Team broadcast"
      : draft.recipient === "me"
        ? "Me (this mailbox)"
        : activeAgents.find((a) => a.id === draft.recipient)?.name ?? "Select recipient";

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
        aria-label="Com log — messages"
        tabIndex={-1}
        ref={panelRef}
      >
        <div className="cl-head">
          <div className="cl-headmain">
            <div className="cl-eb">Com log</div>
            <h2 className="cl-title">
              Messages<span className="cl-title-extra"> — Crescent channel</span>
            </h2>
          </div>
          <div className="cl-counter">
            <span className="cl-n" aria-live="polite" aria-atomic="true">
              {rows === null ? "—" : unreadCount}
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

        <div className="cl-tabs" role="group" aria-label="Message filter">
          <button
            type="button"
            aria-pressed={filter === "all"}
            className={`cl-tab${filter === "all" ? " on" : ""}`}
            onClick={() => setFilter("all")}
          >
            All<i aria-hidden="true">{rows === null ? "" : (rows ?? []).length}</i>
          </button>
          <button
            type="button"
            aria-pressed={filter === "unread"}
            className={`cl-tab${filter === "unread" ? " on" : ""}`}
            onClick={() => setFilter("unread")}
          >
            Unread<i aria-hidden="true">{rows === null ? "" : unreadCount}</i>
          </button>
          <span className="cl-hint">
            {rows === null ? "loading…" : `${visible.length} line${visible.length === 1 ? "" : "s"}`}
          </span>
        </div>

        <div className="cl-body">
          {loadError ? (
            <div className="cl-err" role="alert">
              {loadError}
            </div>
          ) : visible.length === 0 ? (
            <p className="cl-empty">
              {filter === "unread" ? "Nothing unread." : "No messages in the inbox yet."}
            </p>
          ) : (
            groups.map((group) => (
              <div key={group.key}>
                <div className="cl-divider">
                  {group.label} <span className="cnt">· {group.items.length}</span>
                </div>
                {group.items.map((message) => {
                  const dest = message.recipient_id ? `to ${message.recipient_name ?? "you"}` : "to team";
                  const sender = message.sender_name ?? (message.sender_type === "agent" ? "Agent" : "Unknown");
                  const chipTone =
                    message.sender_type === "agent"
                      ? " agent"
                      : message.recipient_id
                        ? " bcst"
                        : (sender.length + message.id.length) % 2 === 0
                          ? " pair"
                          : " alt";
                  const isOpen = expandedId === message.id;
                  const stampLabel =
                    group.label === "Yesterday" ? `Yst ${age(message.created_at, now)}` : age(message.created_at, now);
                  return (
                    <article
                      key={message.id}
                      className={`cl-line${isOpen ? " open" : ""}`}
                      role="button"
                      tabIndex={0}
                      aria-expanded={isOpen}
                      aria-controls={`cl-body-${message.id}`}
                      data-mssg-id={message.id}
                      onClick={() => openRow(message)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          openRow(message);
                        }
                      }}
                    >
                      <div className="cl-line-head">
                        <span className={`cl-dot${message.read ? " off" : ""}`} aria-hidden="true" />
                        <span className="cl-title-caps">
                          <b aria-hidden="true">&gt;</b> {message.title}
                        </span>
                        <span className={`cl-schip${chipTone}`}>{sender}</span>
                        <span className="cl-dest">{dest}</span>
                        <span className="cl-time">{stampLabel}</span>
                      </div>
                      <div className="cl-line-body" id={`cl-body-${message.id}`}>
                        {message.body}
                      </div>
                      {message.sender_type === "agent" && isOpen && (
                        <div className="cl-agentnote">Automated sender · no reply expected</div>
                      )}
                    </article>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="cl-compose">
          <div className="cl-compose-top">
            <span className="cl-rec">
              <span className="sig" aria-hidden="true" />
              <span className="rec-txt">To: {recipientLabel}</span>
              <svg className="chev" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6 9l6 6 6-6" />
              </svg>
              <select
                aria-label="Message recipient"
                value={draft.recipient}
                onChange={(e) => setDraft((prev) => ({ ...prev, recipient: e.target.value }))}
              >
                <option value="team">Team broadcast</option>
                <option value="me">Me (this mailbox)</option>
                {activeAgents.map((agent) => (
                  <option key={agent.id} value={agent.id} disabled>
                    {agent.name} — agent senders connect via API
                  </option>
                ))}
              </select>
            </span>
            <span className="cl-note">agent senders connect via API</span>
          </div>
          <div className="cl-compose-row">
            <div className="cl-fields">
              <input
                className="cl-subject"
                aria-label="Message title"
                placeholder="Subject"
                maxLength={200}
                value={draft.title}
                onChange={(e) => setDraft((prev) => ({ ...prev, title: e.target.value }))}
              />
              <textarea
                className="cl-body-in"
                aria-label="Message body"
                placeholder="Transmit on channel…"
                maxLength={4000}
                rows={1}
                value={draft.body}
                onChange={(e) => setDraft((prev) => ({ ...prev, body: e.target.value }))}
              />
            </div>
            <button
              type="button"
              className="cl-send"
              disabled={sending || !draft.title.trim() || !draft.body.trim()}
              onClick={() => void send()}
            >
              {sending ? "Sending…" : "Send"}
            </button>
          </div>
          {sendError && (
            <div className="cl-err" role="alert">
              {sendError}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
