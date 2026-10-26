import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import { api, ApiError } from "../api/client";

/* ---------------------------------------------------------------------------
   Crescent — People (friends).

   The people view of the friends graph: who you know, who is asking, and a
   one-line way to ask someone new by email. Requests and friendships are
   relational, so every mutation is optimistic and rolls back on failure —
   the cards never wait on a round trip, but a rejected accept/unfriend puts
   the row straight back where it was.

   Ends:
     GET    /api/user/friends
     POST   /api/user/friends/requests           { email }
     POST   /api/user/friends/requests/:id/accept
     POST   /api/user/friends/requests/:id/decline
     DELETE /api/user/friends/:userId            (withdraw + unfriend)

   Page-scoped styles only — index.css is not touched.
   ------------------------------------------------------------------------- */

const PEOPLE_CSS = `
.fc-page.pp-page {
  width: 100%;
  max-width: 1480px;
  margin: 0 auto;
  --pp-line: var(--frost-hair);
  --pp-line-soft: var(--frost-hair-soft);
  --pp-ink: var(--frost-ink);
  --pp-ink-3: var(--frost-ink-3);
  --pp-mono: var(--frost-mono);
}

/* ---------- head ---------- */
.pp-page .pp-head {
  align-items: center;
  justify-content: space-between;
}
.pp-head-main {
  display: flex;
  align-items: baseline;
  gap: 12px;
  flex-wrap: wrap;
  min-width: 0;
}
.pp-count {
  font-family: var(--pp-mono);
  font-size: 10.5px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--pp-ink-3);
  white-space: nowrap;
}
.pp-page .pp-body {
  display: flex;
  flex-direction: column;
  gap: 18px;
  min-width: 0;
}

/* ---------- glacier panel ---------- */
.pp-panel {
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.94) 0%, rgba(240, 245, 250, 0.88) 100%);
  border: 1px solid var(--pp-line);
  border-radius: 12px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.75), var(--frost-shadow);
  min-width: 0;
}

/* ---------- sections ---------- */
.pp-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}
.pp-section-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}
.pp-section-title {
  margin: 0;
  font-family: var(--pp-mono);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--pp-ink-3);
}

/* ---------- add form ---------- */
.pp-add {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
}
.pp-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.pp-label {
  font-family: var(--pp-mono);
  font-size: 9.5px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--pp-ink-3);
}
.pp-form-row {
  display: flex;
  align-items: stretch;
  gap: 8px;
  flex-wrap: wrap;
}
.pp-input {
  flex: 1 1 220px;
  min-width: 0;
  min-height: 44px;
  padding: 10px 12px;
  font: inherit;
  font-size: 13.5px;
  color: var(--pp-ink);
  background: #fff;
  border: 1px solid var(--frost-hair-strong, rgba(15, 23, 42, 0.14));
  border-radius: 10px;
}
.pp-input::placeholder {
  color: rgba(15, 23, 42, 0.34);
}
.pp-input:focus-visible {
  outline: 2px solid var(--frost-ice);
  outline-offset: 1px;
  border-color: rgba(14, 165, 233, 0.42);
}
.pp-input:disabled {
  opacity: 0.72;
}
.pp-send {
  flex: 0 0 auto;
  min-height: 44px;
}
.pp-hint {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--pp-ink-3);
}
.pp-note {
  margin: 0;
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.pp-note.ok {
  color: #0f766e;
  background: var(--frost-teal-wash);
  border: 1px solid rgba(20, 184, 166, 0.34);
}
.pp-form-error {
  margin: 0;
}

/* ---------- requests ---------- */
.pp-requests {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.pp-req {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding: 12px 14px;
}
.pp-req.is-busy {
  opacity: 0.66;
}
.pp-avatar {
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: 999px;
  display: grid;
  place-items: center;
  font-family: var(--pp-mono);
  font-size: 12.5px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: #0f766e;
  background: var(--frost-teal-wash);
  border: 1px solid rgba(20, 184, 166, 0.32);
}
.pp-req-main,
.pp-card-main {
  flex: 1 1 180px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.pp-name {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.3;
  color: var(--pp-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pp-email {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.35;
  color: var(--pp-ink-3);
  overflow-wrap: anywhere;
}
.pp-meta {
  margin: 0;
  font-family: var(--pp-mono);
  font-size: 9.5px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--pp-ink-3);
  overflow-wrap: anywhere;
}
.pp-req-actions {
  flex: none;
  margin-left: auto;
  display: flex;
  gap: 8px;
}
.pp-btn {
  min-height: 44px;
  min-width: 78px;
}

/* ---------- friend grid ---------- */
.pp-grid {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: 1fr;
  gap: 12px;
}
.pp-card {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
}
.pp-card-foot {
  flex: none;
  display: flex;
  align-items: center;
}
.pp-quiet {
  min-height: 44px;
  margin: 0;
  padding: 8px 10px;
  font: inherit;
  font-size: 12px;
  line-height: 1;
  color: var(--pp-ink-3);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 8px;
  cursor: pointer;
  transition: color 0.15s ease, background 0.15s ease, border-color 0.15s ease;
}
.pp-quiet:hover {
  color: #b91c1c;
  background: rgba(239, 68, 68, 0.06);
  border-color: rgba(239, 68, 68, 0.26);
}
.pp-quiet[data-confirm="1"] {
  color: #b91c1c;
  font-weight: 600;
  background: rgba(239, 68, 68, 0.1);
  border-color: rgba(239, 68, 68, 0.46);
}
.pp-quiet:focus-visible {
  outline: 2px solid var(--frost-ice);
  outline-offset: 1px;
}
.pp-quiet:disabled {
  opacity: 0.6;
  cursor: default;
}

/* ---------- empty / loading ---------- */
.pp-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 26px 18px;
  text-align: center;
}
.pp-empty-glyph {
  font-size: 20px;
  line-height: 1;
  color: var(--frost-ice);
}
.pp-empty p {
  margin: 0;
  max-width: 34ch;
  font-size: 13px;
  line-height: 1.5;
  color: var(--pp-ink-3);
}

@media (min-width: 760px) {
  .pp-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (min-width: 1180px) {
  .pp-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@media (max-width: 760px) {
  /* clear the fixed 57px bottom nav (56px cells + its top hairline) */
  .fc-page.pp-page {
    padding: 20px 16px calc(57px + 20px + env(safe-area-inset-bottom));
  }
  .pp-page .pp-head {
    align-items: flex-start;
  }
  .pp-form-row .pp-input,
  .pp-form-row .pp-send {
    flex: 1 1 100%;
  }
  .pp-req-actions {
    width: 100%;
    margin-left: 0;
  }
  .pp-req-actions .pp-btn {
    flex: 1 1 0;
  }
  .pp-card {
    flex-wrap: wrap;
  }
  .pp-card-foot {
    width: 100%;
    justify-content: flex-end;
  }
}
`;

/** One accepted friendship, as the server shapes it. */
type FriendRow = {
  friendshipId: string;
  userId: string;
  displayName: string;
  email: string;
  initials: string;
  since: string | null;
};

/** One pending request — the same shape in both directions. */
type RequestRow = {
  id: string;
  userId: string;
  displayName: string;
  email: string;
  initials: string;
  requestedAt: string;
};

type FriendsPayload = {
  friends: FriendRow[];
  incoming: RequestRow[];
  outgoing: RequestRow[];
};

type BusyAction = "accept" | "decline" | "withdraw" | "remove";

/**
 * Fallback wording per server error code. The server's own `message` wins when
 * it sends one (it is the friendlier, more specific sentence); these are only
 * here so a terse body still tells the user what happened.
 */
const FRIEND_ERROR_TEXT: Record<string, string> = {
  self_request: "You cannot add yourself.",
  already_friends: "You are already friends.",
  request_pending: "A request is already pending.",
  user_not_found: "No user with that email.",
  blocked: "This request cannot be sent.",
};

/** Surface the API's own message; never throw at the boundary. */
function messageFor(err: unknown): string {
  if (err instanceof ApiError) {
    const data = (err.data ?? {}) as { message?: unknown; error?: unknown };
    if (typeof data.message === "string" && data.message) return data.message;
    if (typeof data.error === "string" && FRIEND_ERROR_TEXT[data.error]) {
      return FRIEND_ERROR_TEXT[data.error];
    }
    if (err.status === 401) return "Your session expired — sign in again to manage people.";
    return `Request failed (HTTP ${err.status}).`;
  }
  if (err instanceof Error && err.message) return err.message;
  return "Something went wrong.";
}

/** The API sends initials; derive them only if a row arrives without. */
function initialsFor(row: { initials?: string; displayName: string }): string {
  const given = (row.initials ?? "").trim();
  if (given) return given.slice(0, 3).toUpperCase();
  const parts = row.displayName.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  const first = parts[0].charAt(0);
  const last = parts.length > 1 ? parts[parts.length - 1].charAt(0) : "";
  return `${first}${last}`.toUpperCase();
}

const MONTHS_SHORT = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/** Compact age stamp: "just now", "12m ago", "2h ago", "3d ago", "4 Oct". */
function relativeTime(iso: string | null): string {
  if (!iso) return "just now";
  const at = new Date(iso).getTime();
  if (!Number.isFinite(at)) return "just now";
  const ms = Date.now() - at;
  if (ms < 60_000) return "just now";
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day === 1) return "yesterday";
  if (day < 7) return `${day}d ago`;
  const d = new Date(at);
  return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}`;
}

/** "friends since" date; unparseable input degrades instead of printing NaN. */
function sinceLabel(iso: string | null): string {
  if (!iso) return "recently";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "recently";
  return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]} ${d.getFullYear()}`;
}

/** Newest request first — also the order a rolled-back row is re-inserted at. */
function byNewest(a: RequestRow, b: RequestRow): number {
  const at = Date.parse(a.requestedAt);
  const bt = Date.parse(b.requestedAt);
  return (Number.isFinite(bt) ? bt : 0) - (Number.isFinite(at) ? at : 0);
}

export function FriendsPage() {
  const emailId = useId();
  const hintId = useId();
  const addTitleId = useId();
  const requestTitleId = useId();
  const friendsTitleId = useId();

  const [friends, setFriends] = useState<FriendRow[]>([]);
  const [incoming, setIncoming] = useState<RequestRow[]>([]);
  const [outgoing, setOutgoing] = useState<RequestRow[]>([]);
  const [loading, setLoading] = useState(true);
  /** fatal read failure — suppresses the empty state so "no one here" never lies */
  const [loadError, setLoadError] = useState<string | null>(null);
  /** inline error for the last mutation or the add form */
  const [actionError, setActionError] = useState<string | null>(null);

  const [email, setEmail] = useState("");
  const [sending, setSending] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);

  /** per-row busy flag, keyed by request id or friend user id */
  const [busy, setBusy] = useState<Record<string, BusyAction>>({});
  /** friend awaiting a confirming second click on Remove */
  const [confirmId, setConfirmId] = useState<string | null>(null);

  const setBusyFor = useCallback((id: string, action: BusyAction | null) => {
    setBusy((prev) => {
      const next = { ...prev };
      if (action) next[id] = action;
      else delete next[id];
      return next;
    });
  }, []);

  /* A silent refresh keeps the current rows on screen while the next state
     lands; only the first read may latch `loading`, so the empty state can
     never flash between a mutation and its confirmation. */
  const load = useCallback(async (mode: "initial" | "refresh") => {
    if (mode === "initial") setLoading(true);
    try {
      const res = await api<FriendsPayload>("/api/user/friends");
      setFriends(Array.isArray(res.friends) ? res.friends : []);
      setIncoming(Array.isArray(res.incoming) ? res.incoming : []);
      setOutgoing(Array.isArray(res.outgoing) ? res.outgoing : []);
      setLoadError(null);
    } catch (err) {
      setLoadError(messageFor(err));
    } finally {
      if (mode === "initial") setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load("initial");
  }, [load]);

  /* An armed "Remove?" disarms itself so a stray later click in the same spot
     cannot delete a friend without a fresh intent. */
  useEffect(() => {
    if (!confirmId) return;
    const timer = window.setTimeout(() => setConfirmId(null), 6000);
    return () => window.clearTimeout(timer);
  }, [confirmId]);

  async function sendRequest(event: FormEvent) {
    event.preventDefault();
    const target = email.trim();
    if (!target || sending) return;
    setSending(true);
    setActionError(null);
    setSentTo(null);
    try {
      await api<{ request: unknown }>("/api/user/friends/requests", {
        method: "POST",
        body: JSON.stringify({ email: target }),
      });
      setSentTo(target);
      setEmail("");
      await load("refresh");
    } catch (err) {
      setActionError(messageFor(err));
    } finally {
      setSending(false);
    }
  }

  async function acceptRequest(req: RequestRow) {
    if (busy[req.id]) return;
    setActionError(null);
    setBusyFor(req.id, "accept");
    const at = incoming.findIndex((row) => row.id === req.id);
    setIncoming((list) => list.filter((row) => row.id !== req.id));
    try {
      const res = await api<{ friend: FriendRow }>(
        `/api/user/friends/requests/${req.id}/accept`,
        { method: "POST" }
      );
      const friend: FriendRow =
        res.friend ?? {
          friendshipId: req.id,
          userId: req.userId,
          displayName: req.displayName,
          email: req.email,
          initials: req.initials,
          since: new Date().toISOString(),
        };
      setFriends((list) =>
        list.some((row) => row.userId === friend.userId) ? list : [friend, ...list]
      );
    } catch (err) {
      setIncoming((list) => {
        if (list.some((row) => row.id === req.id)) return list;
        const next = [...list];
        next.splice(Math.max(0, Math.min(at, next.length)), 0, req);
        return next;
      });
      setActionError(messageFor(err));
    } finally {
      setBusyFor(req.id, null);
    }
  }

  async function declineRequest(req: RequestRow) {
    if (busy[req.id]) return;
    setActionError(null);
    setBusyFor(req.id, "decline");
    setIncoming((list) => list.filter((row) => row.id !== req.id));
    try {
      await api(`/api/user/friends/requests/${req.id}/decline`, { method: "POST" });
    } catch (err) {
      setIncoming((list) =>
        list.some((row) => row.id === req.id) ? list : [...list, req].sort(byNewest)
      );
      setActionError(messageFor(err));
    } finally {
      setBusyFor(req.id, null);
    }
  }

  /* Withdrawing a request and unfriending are the same endpoint: one row, so
     DELETE either way. */
  async function withdrawRequest(req: RequestRow) {
    if (busy[req.userId]) return;
    setActionError(null);
    setBusyFor(req.userId, "withdraw");
    setOutgoing((list) => list.filter((row) => row.userId !== req.userId));
    try {
      await api(`/api/user/friends/${req.userId}`, { method: "DELETE" });
    } catch (err) {
      setOutgoing((list) =>
        list.some((row) => row.userId === req.userId) ? list : [...list, req].sort(byNewest)
      );
      setActionError(messageFor(err));
    } finally {
      setBusyFor(req.userId, null);
    }
  }

  async function removeFriend(friend: FriendRow) {
    if (busy[friend.userId]) return;
    setConfirmId(null);
    setActionError(null);
    setBusyFor(friend.userId, "remove");
    const at = friends.findIndex((row) => row.userId === friend.userId);
    setFriends((list) => list.filter((row) => row.userId !== friend.userId));
    try {
      await api(`/api/user/friends/${friend.userId}`, { method: "DELETE" });
    } catch (err) {
      setFriends((list) => {
        if (list.some((row) => row.userId === friend.userId)) return list;
        const next = [...list];
        next.splice(Math.max(0, Math.min(at, next.length)), 0, friend);
        return next;
      });
      setActionError(messageFor(err));
    } finally {
      setBusyFor(friend.userId, null);
    }
  }

  const pending = incoming.length + outgoing.length;
  const countLabel = `${friends.length} friend${friends.length === 1 ? "" : "s"} · ${pending} pending`;
  const showEmpty = !loading && !loadError && friends.length === 0 && pending === 0;

  return (
    <div className="fc-page pp-page">
      <style>{PEOPLE_CSS}</style>

      <header className="fc-head pp-head">
        <div className="pp-head-main">
          <h1 className="fc-title">People</h1>
          <span className="fc-subtitle">Friends and personal spaces</span>
        </div>
        <span className="pp-count" aria-live="polite">
          {loading ? "loading…" : countLabel}
        </span>
      </header>

      <div className="fc-body pp-body">
        {loadError && (
          <p className="error-text" role="alert">
            {loadError}
          </p>
        )}

        <section className="pp-panel pp-add" aria-labelledby={addTitleId}>
          <h2 className="pp-section-title" id={addTitleId}>
            Add someone
          </h2>
          <form className="pp-form" onSubmit={sendRequest} noValidate>
            <label className="pp-label" htmlFor={emailId}>
              Email address
            </label>
            <div className="pp-form-row">
              <input
                id={emailId}
                className="pp-input"
                type="email"
                name="email"
                inputMode="email"
                autoComplete="email"
                spellCheck={false}
                placeholder="name@example.com"
                value={email}
                disabled={sending}
                aria-describedby={hintId}
                onChange={(e) => {
                  setEmail(e.target.value);
                  setSentTo(null);
                }}
              />
              <button
                type="submit"
                className="btn btn-primary pp-send"
                disabled={sending || email.trim().length === 0}
              >
                {sending ? "Sending…" : "Send request"}
              </button>
            </div>
            <p className="pp-hint" id={hintId}>
              They see the request in their Comms feed and can accept it there.
            </p>
          </form>
          {sentTo && (
            <p className="pp-note ok" role="status">
              Request sent to {sentTo}
            </p>
          )}
          {actionError && (
            <p className="error-text pp-form-error" role="alert">
              {actionError}
            </p>
          )}
        </section>

        {loading ? (
          <section className="pp-panel pp-empty" aria-busy="true">
            <p>Loading people…</p>
          </section>
        ) : showEmpty ? (
          <section className="pp-panel pp-empty">
            <span className="pp-empty-glyph" aria-hidden="true">
              ◍
            </span>
            <p>No one here yet — add someone by email above.</p>
          </section>
        ) : (
          <>
            {pending > 0 && (
              <section className="pp-section" aria-labelledby={requestTitleId}>
                <div className="pp-section-head">
                  <h2 className="pp-section-title" id={requestTitleId}>
                    Requests
                  </h2>
                  <span className="pp-count">{pending} pending</span>
                </div>
                <ul className="pp-requests">
                  {incoming.map((req) => {
                    const action = busy[req.id];
                    return (
                      <li
                        key={req.id}
                        className={`pp-panel pp-req${action ? " is-busy" : ""}`}
                        aria-busy={action ? true : undefined}
                      >
                        <span className="pp-avatar" aria-hidden="true">
                          {initialsFor(req)}
                        </span>
                        <div className="pp-req-main">
                          <p className="pp-name">{req.displayName}</p>
                          <p className="pp-email">{req.email}</p>
                          <p className="pp-meta">asked {relativeTime(req.requestedAt)}</p>
                        </div>
                        <div className="pp-req-actions">
                          <button
                            type="button"
                            className="btn btn-primary pp-btn"
                            onClick={() => void acceptRequest(req)}
                            disabled={Boolean(action)}
                          >
                            {action === "accept" ? "Accepting…" : "Accept"}
                          </button>
                          <button
                            type="button"
                            className="btn pp-btn"
                            onClick={() => void declineRequest(req)}
                            disabled={Boolean(action)}
                          >
                            {action === "decline" ? "Declining…" : "Decline"}
                          </button>
                        </div>
                      </li>
                    );
                  })}

                  {outgoing.map((req) => {
                    const action = busy[req.userId];
                    return (
                      <li
                        key={req.id}
                        className={`pp-panel pp-req${action ? " is-busy" : ""}`}
                        aria-busy={action ? true : undefined}
                      >
                        <span className="pp-avatar" aria-hidden="true">
                          {initialsFor(req)}
                        </span>
                        <div className="pp-req-main">
                          <p className="pp-name">{req.displayName}</p>
                          <p className="pp-email">{req.email}</p>
                          <p className="pp-meta">
                            Waiting on {req.displayName} · {relativeTime(req.requestedAt)}
                          </p>
                        </div>
                        <div className="pp-req-actions">
                          <button
                            type="button"
                            className="btn pp-btn"
                            onClick={() => void withdrawRequest(req)}
                            disabled={Boolean(action)}
                            aria-label={`Withdraw request to ${req.displayName}`}
                          >
                            {action === "withdraw" ? "Withdrawing…" : "Withdraw"}
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            <section className="pp-section" aria-labelledby={friendsTitleId}>
              <div className="pp-section-head">
                <h2 className="pp-section-title" id={friendsTitleId}>
                  Friends
                </h2>
                <span className="pp-count">
                  {friends.length} total
                </span>
              </div>
              {friends.length === 0 ? (
                <p className="pp-hint">No friends yet.</p>
              ) : (
                <ul className="pp-grid">
                  {friends.map((friend) => {
                    const action = busy[friend.userId];
                    const armed = confirmId === friend.userId;
                    return (
                      <li key={friend.userId} className="pp-panel pp-card">
                        <span className="pp-avatar" aria-hidden="true">
                          {initialsFor(friend)}
                        </span>
                        <div className="pp-card-main">
                          <p className="pp-name">{friend.displayName}</p>
                          <p className="pp-email">{friend.email}</p>
                          <p className="pp-meta">friends since {sinceLabel(friend.since)}</p>
                        </div>
                        <div className="pp-card-foot">
                          <button
                            type="button"
                            className="pp-quiet"
                            data-confirm={armed ? "1" : undefined}
                            aria-label={
                              armed
                                ? `Confirm removing ${friend.displayName}`
                                : `Remove ${friend.displayName}`
                            }
                            disabled={Boolean(action)}
                            onBlur={() => {
                              if (armed) setConfirmId(null);
                            }}
                            onClick={() => {
                              if (armed) void removeFriend(friend);
                              else setConfirmId(friend.userId);
                            }}
                          >
                            {action === "remove" ? "Removing…" : armed ? "Remove?" : "Remove"}
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
