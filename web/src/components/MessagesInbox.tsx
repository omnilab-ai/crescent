import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../api/client";
import type { Agent, Message } from "../types";

/* ---------------------------------------------------------------------------
   Messages Inbox pop-up for the Cockpit: centred frosted modal, All/Unread
   filter, expand-on-click rows that mark themselves read, and a small composer
   (Team broadcast | self; agent contacts are listed but disabled — agent
   senders connect via the API, see server/src/routes/messages.ts).
   Self-contained styling: index.css is not touched.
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

const INBOX_CSS = `
.mssg-inbox {
  width: min(680px, 92vw);
  max-height: 84vh;
}
.mssg-inbox-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 16px;
  border-bottom: 1px solid var(--frost-hair, rgba(148, 163, 184, 0.3));
}
.mssg-filter-btn {
  appearance: none;
  border: 1px solid var(--frost-hair, rgba(148, 163, 184, 0.3));
  background: transparent;
  color: var(--frost-ink-2, #475569);
  font-family: var(--frost-mono, monospace);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  border-radius: 999px;
  padding: 4px 12px;
  cursor: pointer;
}
.mssg-filter-btn:hover { background: var(--frost-ice-wash, rgba(14, 185, 233, 0.06)); }
.mssg-filter-btn.on {
  background: rgba(14, 185, 233, 0.14);
  border-color: var(--frost-ice, #22d3ee);
  color: var(--frost-ice-deep, #0e7490);
}
.mssg-inbox-hint {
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
.mssg-list {
  display: flex;
  flex-direction: column;
  min-height: 0;
  max-height: 44vh;
  overflow-y: auto;
}
.mssg-row {
  padding: 9px 16px;
  border-bottom: 1px solid var(--frost-hair-soft, rgba(148, 163, 184, 0.18));
  cursor: pointer;
  transition: background 0.15s ease;
  min-width: 0;
}
.mssg-row:hover { background: var(--frost-ice-wash, rgba(14, 185, 233, 0.06)); }
.mssg-row.unread { background: rgba(14, 185, 233, 0.07); }
.mssg-row-open {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.mssg-row-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--frost-ice, #22d3ee);
  box-shadow: 0 0 6px rgba(14, 185, 233, 0.7);
}
.mssg-row-dot.read {
  background: transparent;
  border: 1px solid var(--frost-hair, rgba(148, 163, 184, 0.3));
  box-shadow: none;
}
.mssg-row-top {
  font-family: var(--frost-mono, monospace);
  font-size: 10.5px;
  color: var(--frost-ink-2, #475569);
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.mssg-row-sender {
  font-weight: 700;
  color: var(--frost-ink, #0f172a);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mssg-row-dest {
  color: var(--frost-ink-3, #94a3b8);
  flex: none;
}
.mssg-row-title {
  width: 100%;
  margin: 2px 0 0;
  font-family: var(--frost-mono, monospace);
  font-variant: small-caps;
  font-size: 12px;
  letter-spacing: 0.06em;
  color: var(--frost-ink, #0f172a);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mssg-row-body {
  margin: 4px 0 0;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--frost-ink-2, #475569);
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.mssg-row.expanded .mssg-row-body {
  -webkit-line-clamp: unset;
  display: block;
}
.mssg-empty {
  margin: 0;
  padding: 18px 16px;
  font-size: 12px;
  color: var(--frost-ink-3, #94a3b8);
}
/* --- composer --- */
.mssg-compose {
  border-top: 1px solid var(--frost-hair, rgba(148, 163, 184, 0.3));
  background: linear-gradient(180deg, rgba(238, 243, 249, 0.85), rgba(238, 243, 249, 0.3));
  padding: 10px 16px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.mssg-compose-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.mssg-compose-title {
  font-family: var(--frost-mono, monospace);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--frost-ink-3, #94a3b8);
}
.mssg-compose-note {
  font-family: var(--frost-mono, monospace);
  font-size: 8.5px;
  letter-spacing: 0.04em;
  color: var(--frost-ink-3, #94a3b8);
  white-space: nowrap;
}
.mssg-select,
.mssg-input {
  appearance: none;
  width: 100%;
  min-width: 0;
  border: 1px solid var(--frost-hair, rgba(148, 163, 184, 0.3));
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.92);
  color: var(--frost-ink, #0f172a);
  font-family: var(--frost-mono, monospace);
  font-size: 11px;
  padding: 5px 7px;
  outline: none;
}
.mssg-textarea {
  width: 100%;
  min-height: 54px;
  max-height: 130px;
  resize: vertical;
  border: 1px solid var(--frost-hair, rgba(148, 163, 184, 0.3));
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.92);
  color: var(--frost-ink, #0f172a);
  font-family: var(--frost-mono, monospace);
  font-size: 11px;
  line-height: 1.45;
  padding: 6px 7px;
  outline: none;
}
.mssg-send {
  appearance: none;
  align-self: flex-end;
  border: 1px solid var(--frost-ice, #22d3ee);
  background: rgba(14, 185, 233, 0.14);
  color: var(--frost-ice-deep, #0e7490);
  font-family: var(--frost-mono, monospace);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  border-radius: 7px;
  padding: 5px 14px;
  cursor: pointer;
}
.mssg-send:hover { background: rgba(14, 185, 233, 0.24); }
.mssg-send:disabled {
  opacity: 0.55;
  cursor: default;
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
  const [sendError, setSendError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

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

  return createPortal(
    <div
      className="ck-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <style>{INBOX_CSS}</style>
      <div className="ck-modal mssg-inbox" role="dialog" aria-label="Messages inbox">
        <div className="ck-modal-head">
          <h2>Messages inbox</h2>
          <button
            type="button"
            className="ck-modal-close"
            aria-label="Close"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="mssg-inbox-toolbar">
          <button
            type="button"
            className={`mssg-filter-btn${filter === "all" ? " on" : ""}`}
            aria-pressed={filter === "all"}
            onClick={() => setFilter("all")}
          >
            All
          </button>
          <button
            type="button"
            className={`mssg-filter-btn${filter === "unread" ? " on" : ""}`}
            aria-pressed={filter === "unread"}
            onClick={() => setFilter("unread")}
          >
            Unread
          </button>
          <span className="mssg-inbox-hint">
            {rows === null ? "loading…" : `${visible.length} message${visible.length === 1 ? "" : "s"}`}
          </span>
        </div>
        <div className="mssg-list">
          {loadError ? (
            <div className="error-text" role="alert" style={{ padding: "12px 16px" }}>
              {loadError}
            </div>
          ) : visible.length === 0 ? (
            <p className="mssg-empty">
              {filter === "unread" ? "Nothing unread." : "No messages in the inbox yet."}
            </p>
          ) : (
            visible.map((message) => {
              const dest = message.recipient_id
                ? `to ${message.recipient_name ?? "you"}`
                : "to team";
              return (
                <div
                  key={message.id}
                  className={`mssg-row${message.read ? "" : " unread"}${expandedId === message.id ? " expanded" : ""}`}
                  role="button"
                  tabIndex={0}
                  data-mssg-id={message.id}
                  onClick={() => openRow(message)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      openRow(message);
                    }
                  }}
                >
                  <div className="mssg-row-open">
                    <span
                      className={`mssg-row-dot${message.read ? " read" : ""}`}
                      aria-hidden="true"
                    />
                    <span className="mssg-row-top">
                      <span className="mssg-row-sender">
                        {message.sender_name ?? (message.sender_type === "agent" ? "Agent" : "Unknown")}
                      </span>
                      <span className="mssg-row-dest">{dest}</span>
                      <span className="mssg-row-dest">{age(message.created_at, new Date())}</span>
                    </span>
                  </div>
                  <p className="mssg-row-title">{message.title}</p>
                  <div className={expandedId === message.id ? "mssg-row-body expanded" : "mssg-row-body"}>
                    {message.body}
                  </div>
                </div>
              );
            })
          )}
        </div>
        <div className="mssg-compose">
          <div className="mssg-compose-head">
            <span className="mssg-compose-title">Send message</span>
            <span className="mssg-compose-note">agent senders connect via API</span>
          </div>
          <select
            className="mssg-select"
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
          <input
            className="mssg-input"
            aria-label="Message title"
            placeholder="Title"
            maxLength={200}
            value={draft.title}
            onChange={(e) => setDraft((prev) => ({ ...prev, title: e.target.value }))}
          />
          <textarea
            className="mssg-textarea"
            aria-label="Message body"
            placeholder="Body"
            maxLength={4000}
            value={draft.body}
            onChange={(e) => setDraft((prev) => ({ ...prev, body: e.target.value }))}
          />
          {sendError && (
            <div className="error-text" role="alert">
              {sendError}
            </div>
          )}
          <button
            type="button"
            className="mssg-send"
            disabled={sending || !draft.title.trim() || !draft.body.trim()}
            onClick={() => void send()}
          >
            {sending ? "Sending…" : "Send"}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
