import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import type {
  Agent,
  Card,
  CardColumn,
  CardComment,
  CardLink,
  WorkspacePageRef,
} from "../types";

/* ---------------------------------------------------------------------------
   CardPeek — Notion-style centre peek for a task card, shared by the Cockpit
   task-board widget and the task board page. A document first, editors
   second: every field row keeps a transparent border until hover/focus.
   Changes autosave — on blur for text, on change for pickers — so Esc or a
   backdrop click never loses typed data.
   ------------------------------------------------------------------------- */

const PRIORITY_LABELS = ["None", "Low", "Medium", "High"];
const COLUMN_LABELS: Record<CardColumn, string> = {
  inbox: "Inbox",
  backlog: "Backlog",
  doing: "Doing",
  review: "Review",
  done: "Done",
};
const MONTH_SHORT = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

function formatDue(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso.slice(0, 10);
  const month = MONTH_SHORT[Number(m[2]) - 1] ?? m[2];
  return `${Number(m[3])} ${month}`;
}

function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function relTime(iso: string, seen: Date): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const diff = Math.max(0, seen.getTime() - t);
  const min = Math.round(diff / 60_000);
  if (min < 1) return "now";
  if (min < 60) return `${min}m ago`;
  const hrs = Math.round(min / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return formatDue(iso);
}

export type CardPeekProps = {
  cardId: string;
  onClose: () => void;
  /** Optional escape hatch: hand the fully-loaded card to the edit modal. */
  onEdit?: (card: Card) => void;
  /** Called after any persisted change (comment/link/counting edits included). */
  onChanged?: () => void;
};

const PEEK_CSS = `
.peek-overlay {
  position: fixed;
  inset: 0;
  z-index: 900;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding: 6vh 18px 6vh;
  background: rgba(15, 23, 42, 0.28);
  overflow-y: auto;
}
.peek-pane {
  width: min(680px, 92vw);
  max-height: 88vh;
  overflow-y: auto;
  border: 1px solid var(--frost-hair, rgba(148, 163, 184, 0.4));
  border-radius: 18px;
  background: linear-gradient(180deg, rgba(250, 252, 255, 0.96) 0%, rgba(238, 243, 248, 0.92) 100%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.8), 0 24px 70px rgba(15, 23, 42, 0.28);
  backdrop-filter: blur(18px) saturate(120%);
  -webkit-backdrop-filter: blur(18px) saturate(120%);
  padding: 16px 22px 22px;
  color: var(--frost-ink, #0f172a);
  scroll-margin: 6vh;
  overscroll-behavior: contain;
}
.peek-head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.peek-kicker {
  font-family: var(--frost-mono, ui-monospace, monospace);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--frost-ink-3, #64748b);
}
.peek-edit-btn {
  appearance: none;
  margin-left: auto;
  border: 1px solid rgba(148, 163, 184, 0.45);
  background: transparent;
  border-radius: 7px;
  padding: 3px 10px;
  font-family: var(--frost-mono, ui-monospace, monospace);
  font-size: 10px;
  letter-spacing: 0.06em;
  color: var(--frost-ink-2, #475569);
  cursor: pointer;
}
.peek-edit-btn:hover { color: #0e7490; border-color: rgba(14, 165, 233, 0.5); }
.peek-close {
  appearance: none;
  border: none;
  background: transparent;
  font-size: 20px;
  line-height: 1;
  color: var(--frost-ink-3, #64748b);
  cursor: pointer;
  padding: 2px 6px;
}
.peek-close:hover { color: var(--frost-ink, #0f172a); }
.peek-error {
  margin: 10px 0 0;
  font-size: 12px;
  color: #b91c1c;
}
.peek-loading {
  margin: 18px 0;
  font-family: var(--frost-mono, ui-monospace, monospace);
  font-size: 10.5px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--frost-ink-3, #64748b);
}
.peek-title {
  margin: 12px 0 14px;
  font-size: 24px;
  font-weight: 650;
  line-height: 1.25;
  letter-spacing: -0.01em;
  cursor: text;
  border-radius: 6px;
  padding: 2px 6px;
  margin-left: -6px;
  border: 1px solid transparent;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.peek-title:hover {
  background: rgba(226, 232, 240, 0.45);
  border-color: rgba(148, 163, 184, 0.3);
}
.peek-title-input {
  width: calc(100% + 6px);
  margin: 12px -6px 14px;
  padding: 2px 6px;
  border: 1px solid rgba(14, 165, 233, 0.5);
  border-radius: 6px;
  font-size: 24px;
  font-weight: 650;
  line-height: 1.25;
  color: var(--frost-ink, #0f172a);
  background: rgba(255, 255, 255, 0.9);
}
.peek-rows {
  border: 1px solid rgba(148, 163, 184, 0.28);
  border-radius: 10px;
  overflow: hidden;
}
.peek-row {
  display: grid;
  grid-template-columns: 116px minmax(0, 1fr);
  gap: 10px;
  align-items: center;
  padding: 5px 12px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.2);
}
.peek-row:last-child { border-bottom: none; }
.peek-row--static { padding-top: 4px; padding-bottom: 4px; }
.peek-key {
  font-family: var(--frost-mono, ui-monospace, monospace);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--frost-ink-3, #64748b);
}
.peek-val { min-width: 0; }
.peek-static {
  font-size: 12px;
  color: var(--frost-ink-2, #475569);
}
.peek-ctl {
  appearance: none;
  width: 100%;
  max-width: 240px;
  border: 1px solid rgba(148, 163, 184, 0.4);
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.7);
  padding: 4px 8px;
  font-size: 12.5px;
  color: var(--frost-ink, #0f172a);
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.peek-ctl:hover { border-color: rgba(14, 165, 233, 0.45); background: rgba(255, 255, 255, 0.95); }
.peek-ctl:focus-visible { outline: 2px solid rgba(14, 165, 233, 0.6); outline-offset: 1px; }
.peek-desc { margin: 16px 0 4px; }
.peek-desc-input {
  width: calc(100% + 6px);
  margin-left: -6px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  padding: 8px 6px;
  font: inherit;
  font-size: 14px;
  line-height: 1.65;
  color: var(--frost-ink, #0f172a);
  resize: vertical;
  min-height: 72px;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.peek-desc-input:hover { background: rgba(226, 232, 240, 0.35); }
.peek-desc-input:focus-visible {
  outline: none;
  border-color: rgba(14, 165, 233, 0.5);
  background: rgba(255, 255, 255, 0.85);
}
.peek-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 18px;
  padding-top: 14px;
  border-top: 1px solid rgba(148, 163, 184, 0.3);
}
.peek-section-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
}
.peek-label {
  font-family: var(--frost-mono, ui-monospace, monospace);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.16em;
  color: #0e7490;
}
.peek-label-mut {
  font-family: var(--frost-mono, ui-monospace, monospace);
  font-size: 9px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--frost-ink-3, #94a3b8);
}
.peek-add-btn {
  appearance: none;
  margin-left: auto;
  border: 1px solid rgba(14, 165, 233, 0.4);
  background: rgba(255, 255, 255, 0.6);
  border-radius: 6px;
  padding: 2px 9px;
  font-family: var(--frost-mono, ui-monospace, monospace);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.14em;
  color: #0e7490;
  cursor: pointer;
}
.peek-add-btn:hover { background: rgba(14, 165, 233, 0.12); }
.peek-links { display: flex; flex-direction: column; gap: 5px; }
.peek-link-pill {
  display: flex;
  align-items: center;
  gap: 4px;
}
.peek-link-main {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 auto;
  min-width: 0;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: rgba(255, 255, 255, 0.62);
  border-radius: 999px;
  padding: 4px 12px 4px 7px;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.peek-link-main:hover {
  border-color: rgba(14, 165, 233, 0.5);
  background: rgba(255, 255, 255, 0.95);
}
.peek-pill-tag {
  flex: none;
  font-family: var(--frost-mono, ui-monospace, monospace);
  font-size: 8.5px;
  font-weight: 700;
  letter-spacing: 0.14em;
  color: #0e7490;
  border: 1px solid rgba(14, 165, 233, 0.4);
  border-radius: 5px;
  padding: 1px 5px;
  background: rgba(14, 165, 233, 0.1);
}
.peek-pill-arrow {
  flex: none;
  font-size: 11px;
  color: #0e7490;
  width: 16px;
  text-align: center;
}
.peek-pill-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  color: var(--frost-ink, #0f172a);
}
.peek-link-x {
  appearance: none;
  border: none;
  background: transparent;
  font-family: var(--frost-mono, ui-monospace, monospace);
  font-size: 9px;
  letter-spacing: 0.06em;
  color: var(--frost-ink-3, #94a3b8);
  cursor: pointer;
  padding: 3px 7px;
  border-radius: 5px;
}
.peek-link-x:hover { color: #b91c1c; background: rgba(185, 28, 28, 0.08); }
.peek-link-form {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.peek-link-label { max-width: 180px; width: 180px; }
.peek-link-dest { flex: 1 1 180px; max-width: 260px; }
.peek-link-kind { display: inline-flex; gap: 2px; }
.peek-kind-btn {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.4);
  background: rgba(255, 255, 255, 0.6);
  border-radius: 6px;
  padding: 3px 9px;
  font-family: var(--frost-mono, ui-monospace, monospace);
  font-size: 9px;
  letter-spacing: 0.1em;
  color: var(--frost-ink-2, #475569);
  cursor: pointer;
}
.peek-kind-btn.on {
  border-color: rgba(14, 165, 233, 0.55);
  background: rgba(14, 165, 233, 0.12);
  color: #0e7490;
}
.peek-send {
  appearance: none;
  border: 1px solid rgba(14, 165, 233, 0.55);
  border-radius: 7px;
  background: linear-gradient(180deg, rgba(14, 165, 233, 0.95) 0%, #0284c7 100%);
  color: #fff;
  font-family: var(--frost-mono, ui-monospace, monospace);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  padding: 6px 14px;
  cursor: pointer;
}
.peek-send:disabled { opacity: 0.45; cursor: default; }
.peek-comments { display: flex; flex-direction: column; gap: 10px; }
.peek-empty {
  margin: 0;
  font-size: 12px;
  color: var(--frost-ink-3, #94a3b8);
}
.peek-replies {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 4px 0 0 22px;
  padding-left: 12px;
  border-left: 2px solid rgba(148, 163, 184, 0.3);
}
.peek-comment {
  display: grid;
  grid-template-columns: auto auto 1fr auto;
  gap: 8px;
  align-items: baseline;
  font-size: 12.5px;
  line-height: 1.5;
}
.peek-author {
  font-family: var(--frost-mono, ui-monospace, monospace);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: #0e7490;
  white-space: nowrap;
}
.peek-author--user { color: #0e7490; }
.peek-author--agent { color: #0f766e; }
.peek-when {
  font-family: var(--frost-mono, ui-monospace, monospace);
  font-size: 8.5px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--frost-ink-3, #94a3b8);
  white-space: nowrap;
}
.peek-body { min-width: 0; overflow-wrap: anywhere; }
.peek-reply-btn {
  appearance: none;
  border: none;
  background: transparent;
  font-size: 10.5px;
  color: var(--frost-ink-3, #94a3b8);
  cursor: pointer;
  padding: 0 2px;
  white-space: nowrap;
}
.peek-reply-btn:hover { color: #0e7490; text-decoration: underline; }
.peek-composer { display: flex; flex-direction: column; gap: 5px; }
.peek-reply-hint {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-family: var(--frost-mono, ui-monospace, monospace);
  font-size: 9px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #0e7490;
}
.peek-reply-cancel {
  appearance: none;
  border: none;
  background: transparent;
  font-size: 9px;
  color: var(--frost-ink-3, #94a3b8);
  cursor: pointer;
  padding: 0 4px;
}
.peek-reply-cancel:hover { color: #b91c1c; }
.peek-composer-row { display: flex; gap: 8px; align-items: flex-end; }
.peek-composer-input {
  flex: 1 1 auto;
  min-height: 44px;
}
`;

export function CardPeek({ cardId, onClose, onEdit, onChanged }: CardPeekProps) {
  const navigate = useNavigate();
  const [card, setCard] = useState<Card | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [comments, setComments] = useState<CardComment[]>([]);
  const [links, setLinks] = useState<CardLink[]>([]);
  const [pages, setPages] = useState<WorkspacePageRef[] | null>(null);
  const [linkFormOpen, setLinkFormOpen] = useState(false);
  const [linkLabel, setLinkLabel] = useState("");
  const [linkKind, setLinkKind] = useState<"url" | "page">("url");
  const [linkUrl, setLinkUrl] = useState("");
  const [linkPageId, setLinkPageId] = useState("");
  const [armedLinkId, setArmedLinkId] = useState<string | null>(null);
  const [commentText, setCommentText] = useState("");
  const [replyTo, setReplyTo] = useState<{ id: string; author: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [titleEditing, setTitleEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [descDraft, setDescDraft] = useState<string | null>(null); // null = untouched, live card value
  const paneRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    let alive = true;
    setCard(null);
    setComments([]);
    setLinks([]);
    setError(null);
    (async () => {
      try {
        const detail = await api<{ card: Card }>(`/api/user/cards/${cardId}`);
        if (!alive) return;
        setCard(detail.card);
        setDescDraft(null);
        setTitleDraft(detail.card.title);
        const commentsRes = await api<{ comments: CardComment[] }>(
          `/api/user/cards/${cardId}/comments`
        );
        if (alive) setComments(commentsRes.comments);
        const linksRes = await api<{ links: CardLink[] }>(`/api/user/cards/${cardId}/links`);
        if (alive) setLinks(linksRes.links);
        try {
          const agentsRes = await api<{ agents: Agent[] }>("/api/user/agents");
          if (alive) setAgents(agentsRes.agents);
        } catch {
          /* agent list is cosmetic here */
        }
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : "Failed to open the card.");
      }
    })();
    return () => {
      alive = false;
    };
  }, [cardId]);

  /* Esc closes; outside mousedown closes (flat close, no save loss). */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function patchCard(updates: Record<string, unknown>) {
    try {
      const res = await api<{ card: Card }>(`/api/user/cards/${cardId}`, {
        method: "PATCH",
        body: JSON.stringify(updates),
      });
      setCard(res.card);
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save the card.");
    }
  }

  async function saveTitle() {
    setTitleEditing(false);
    const next = titleDraft.trim();
    if (card && next && next !== card.title) await patchCard({ title: next });
    else if (card) setTitleDraft(card.title);
  }

  async function postComment() {
    const text = commentText.trim();
    if (!text) return;
    const optimistic: CardComment = {
      id: `opt-${Date.now()}`,
      cardId,
      authorType: "user",
      authorId: null,
      authorName: "Me",
      body: text,
      parentId: replyTo?.id ?? null,
      createdAt: new Date().toISOString(),
    };
    setComments((prev) => [...prev, optimistic]);
    setCommentText("");
    const parent = replyTo;
    setReplyTo(null);
    try {
      const res = await api<{ comment: CardComment }>(`/api/user/cards/${cardId}/comments`, {
        method: "POST",
        body: JSON.stringify({
          body: text,
          parentId: parent?.id ?? undefined,
        }),
      });
      setComments((prev) => prev.map((cm) => (cm.id === optimistic.id ? res.comment : cm)));
      await fetchComments();
    } catch (err) {
      setComments((prev) => prev.filter((cm) => cm.id !== optimistic.id));
      setError(err instanceof Error ? err.message : "Failed to post the comment.");
    }
  }

  async function fetchComments() {
    try {
      const res = await api<{ comments: CardComment[] }>(`/api/user/cards/${cardId}/comments`);
      setComments(res.comments);
    } catch {
      /* keep the optimistic state */
    }
  }

  async function openLinkForm() {
    setLinkFormOpen(true);
    setArmedLinkId(null);
    if (pages === null) {
      try {
        const res = await fetch("/api/user/pages", { credentials: "include" });
        const body = (await res.json()) as { pages?: WorkspacePageRef[] };
        setPages(Array.isArray(body.pages) ? body.pages : []);
      } catch {
        setPages([]);
      }
    }
  }

  async function submitLink() {
    const label = linkLabel.trim();
    let href = "";
    let kind = linkKind;
    if (linkKind === "url") href = linkUrl.trim();
    else href = `page:${linkPageId}`;
    if (!label || !href || (kind === "page" && !linkPageId)) return;
    try {
      const res = await api<{ link: CardLink }>(`/api/user/cards/${cardId}/links`, {
        method: "POST",
        body: JSON.stringify({ label, href, kind }),
      });
      setLinks((prev) => [...prev, res.link]);
      setLinkFormOpen(false);
      setLinkLabel("");
      setLinkUrl("");
      setLinkPageId("");
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add the link.");
    }
  }

  async function deleteLink(link: CardLink) {
    if (armedLinkId !== link.id) {
      setArmedLinkId(link.id);
      return;
    }
    setArmedLinkId(null);
    setLinks((prev) => prev.filter((l) => l.id !== link.id));
    try {
      await api(`/api/user/card-links/${link.id}`, { method: "DELETE" });
      onChanged?.();
    } catch (err) {
      setLinks((prev) => [...prev, link]);
      setError(err instanceof Error ? err.message : "Failed to delete the link.");
    }
  }

  function clickLink(link: CardLink) {
    if (link.href.startsWith("page:")) {
      navigate(`/docs?page=${link.href.slice(5)}`);
    } else {
      window.open(link.href, "_blank", "noopener,noreferrer");
    }
  }

  /* threaded view: top-level comments, replies indented under their parent */
  const threads = useMemo(() => {
    const tops = comments.filter((cm) => !cm.parentId && !cm.id.startsWith("opt-"));
    const pending = comments.filter((cm) => !cm.parentId && cm.id.startsWith("opt-"));
    return [
      ...tops,
      ...pending,
    ].sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    );
  }, [comments]);

  const repliesFor = (id: string) =>
    comments
      .filter((cm) => cm.parentId === id)
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

  if (typeof document === "undefined") return null;

  return createPortal(
    <div
      className="peek-overlay"
      role="dialog"
      aria-label="Task details"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <style>{PEEK_CSS}</style>
      <div className="peek-pane" ref={paneRef}>
        <div className="peek-head">
          <span className="peek-kicker">Task</span>
          {onEdit && card && (
            <button
              type="button"
              className="peek-edit-btn"
              onClick={() => onEdit(card)}
            >
              Edit card
            </button>
          )}
          <button
            type="button"
            className="peek-close"
            aria-label="Close"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        {error && (
          <p className="peek-error" role="alert">
            {error}
          </p>
        )}

        {!card ? (
          <p className="peek-loading">Loading…</p>
        ) : (
          <>
            {titleEditing ? (
              <input
                className="peek-title-input"
                value={titleDraft}
                autoFocus
                maxLength={300}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={saveTitle}
                onKeyDown={(e) => {
                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                }}
              />
            ) : (
              <h1
                className="peek-title"
                title="Click to rename"
                onClick={() => {
                  setTitleDraft(card.title);
                  setTitleEditing(true);
                }}
              >
                {card.title}
              </h1>
            )}

            <div className="peek-rows">
              <div className="peek-row">
                <span className="peek-key">Status</span>
                <div className="peek-val">
                  <select
                    className="peek-ctl"
                    aria-label="Status"
                    value={card.column}
                    onChange={(e) => void patchCard({ column: e.target.value })}
                  >
                    {Object.entries(COLUMN_LABELS).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="peek-row">
                <span className="peek-key">Priority</span>
                <div className="peek-val">
                  <select
                    className="peek-ctl"
                    aria-label="Priority"
                    value={card.priority}
                    onChange={(e) => void patchCard({ priority: Number(e.target.value) })}
                  >
                    {PRIORITY_LABELS.map((label, i) => (
                      <option key={label} value={i}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="peek-row">
                <span className="peek-key">Due date</span>
                <div className="peek-val">
                  <input
                    type="date"
                    className="peek-ctl"
                    aria-label="Due date"
                    value={card.dueDate ? card.dueDate.slice(0, 10) : ""}
                    onChange={(e) =>
                      void patchCard({
                        dueDate: e.target.value
                          ? new Date(`${e.target.value}T00:00:00Z`).toISOString()
                          : null,
                      })
                    }
                  />
                </div>
              </div>
              <div className="peek-row">
                <span className="peek-key">Assigned to</span>
                <div className="peek-val">
                  <select
                    className="peek-ctl"
                    aria-label="Assigned to"
                    value={card.assignedTo ?? ""}
                    onChange={(e) => void patchCard({ assignedTo: e.target.value || null })}
                  >
                    <option value="">Unassigned</option>
                    <option value="user">Me</option>
                    {agents
                      .filter((a) => a.active)
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                  </select>
                </div>
              </div>
              <div className="peek-row">
                <span className="peek-key">Remind</span>
                <div className="peek-val">
                  <input
                    type="datetime-local"
                    className="peek-ctl"
                    aria-label="Remind at"
                    value={toLocalInput(card.remindAt)}
                    onChange={(e) => void patchCard({ remindAt: fromLocalInput(e.target.value) })}
                  />
                </div>
              </div>
              <div className="peek-row peek-row--static">
                <span className="peek-key">Created</span>
                <div className="peek-val peek-static">{new Date(card.createdAt).toLocaleString()}</div>
              </div>
              <div className="peek-row peek-row--static">
                <span className="peek-key">Updated</span>
                <div className="peek-val peek-static">{new Date(card.updatedAt).toLocaleString()}</div>
              </div>
            </div>

            <div className="peek-desc">
              <textarea
                className="peek-desc-input"
                aria-label="Description"
                placeholder="Write something…"
                rows={4}
                value={descDraft ?? card.description ?? ""}
                onChange={(e) => setDescDraft(e.target.value)}
                onBlur={() => {
                  const next = (descDraft ?? card.description ?? "").trim();
                  if (next !== (card.description ?? "")) {
                    void patchCard({ description: next || null });
                  }
                }}
              />
            </div>

            <section className="peek-section">
              <div className="peek-section-head">
                <span className="peek-label">LINKS</span>
                <span className="peek-label-mut">Attachment / links</span>
                <button
                  type="button"
                  className="peek-add-btn"
                  onClick={() => void openLinkForm()}
                >
                  ADD
                </button>
              </div>
              {links.length > 0 && (
                <div className="peek-links">
                  {links.map((link) => (
                    <div key={link.id} className="peek-link-pill">
                      <button
                        type="button"
                        className="peek-link-main"
                        onClick={() => clickLink(link)}
                        title={
                          link.kind === "page"
                            ? "Open this workspace page"
                            : "Open in a new tab"
                        }
                      >
                        {link.kind === "page" ? (
                          <span className="peek-pill-tag">PAGE</span>
                        ) : (
                          <span className="peek-pill-arrow" aria-hidden="true">
                            ↗
                          </span>
                        )}
                        <span className="peek-pill-label">{link.label}</span>
                      </button>
                      <button
                        type="button"
                        className="peek-link-x"
                        aria-label={armedLinkId === link.id ? "Confirm delete link" : "Delete link"}
                        onClick={() => void deleteLink(link)}
                      >
                        {armedLinkId === link.id ? "confirm" : "x"}
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {linkFormOpen && (
                <form
                  className="peek-link-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void submitLink();
                  }}
                >
                  <input
                    className="peek-ctl peek-link-label"
                    placeholder="Label"
                    value={linkLabel}
                    onChange={(e) => setLinkLabel(e.target.value)}
                    aria-label="Link label"
                    autoFocus
                  />
                  <span className="peek-link-kind">
                    <button
                      type="button"
                      className={`peek-kind-btn${linkKind === "url" ? " on" : ""}`}
                      aria-pressed={linkKind === "url"}
                      onClick={() => setLinkKind("url")}
                    >
                      URL
                    </button>
                    <button
                      type="button"
                      className={`peek-kind-btn${linkKind === "page" ? " on" : ""}`}
                      aria-pressed={linkKind === "page"}
                      onClick={() => setLinkKind("page")}
                    >
                      Page
                    </button>
                  </span>
                  {linkKind === "url" ? (
                    <input
                      className="peek-ctl peek-link-dest"
                      placeholder="https://…"
                      value={linkUrl}
                      onChange={(e) => setLinkUrl(e.target.value)}
                      aria-label="Destination URL"
                    />
                  ) : (
                    <select
                      className="peek-ctl peek-link-dest"
                      value={linkPageId}
                      onChange={(e) => setLinkPageId(e.target.value)}
                      aria-label="Destination page"
                    >
                      <option value="">Choose a page…</option>
                      {(pages ?? []).map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title || "Untitled"}
                        </option>
                      ))}
                    </select>
                  )}
                  <button type="submit" className="peek-send peek-send--link">
                    Add
                  </button>
                </form>
              )}
            </section>

            <section className="peek-section">
              <span className="peek-label">COMMENTS</span>
              <div className="peek-comments">
                {threads.length === 0 && (
                  <p className="peek-empty">Be the first to comment.</p>
                )}
                {threads.map((cm) => (
                  <div key={cm.id} className="peek-thread">
                    <CommentRow
                      comment={cm}
                      onReply={() => {
                        setReplyTo({ id: cm.id, author: cm.authorName ?? "comment" });
                        composerRef.current?.focus();
                      }}
                    />
                    <div className="peek-replies">
                      {repliesFor(cm.id).map((reply) => (
                        <CommentRow
                          key={reply.id}
                          comment={reply}
                          isReply
                          onReply={() => {
                            setReplyTo({ id: reply.id, author: reply.authorName ?? "comment" });
                            composerRef.current?.focus();
                          }}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
              <form
                className="peek-composer"
                onSubmit={(e) => {
                  e.preventDefault();
                  void postComment();
                }}
              >
                {replyTo && (
                  <div className="peek-reply-hint">
                    Replying to {replyTo.author}
                    <button
                      type="button"
                      className="peek-reply-cancel"
                      aria-label="Cancel reply"
                      onClick={() => setReplyTo(null)}
                    >
                      x
                    </button>
                  </div>
                )}
                <div className="peek-composer-row">
                  <textarea
                    className="peek-ctl peek-composer-input"
                    aria-label="Write a comment"
                    placeholder="Write a comment…"
                    rows={2}
                    value={commentText}
                    ref={composerRef}
                    onChange={(e) => setCommentText(e.target.value)}
                  />
                  <button
                    type="submit"
                    className="peek-send"
                    disabled={!commentText.trim()}
                  >
                    Send
                  </button>
                </div>
              </form>
            </section>
          </>
        )}
      </div>
    </div>,
    document.body
  );
}

function CommentRow({
  comment,
  isReply,
  onReply,
}: {
  comment: CardComment;
  isReply?: boolean;
  onReply: () => void;
}) {
  return (
    <div className={`peek-comment${isReply ? " peek-comment--reply" : ""}`}>
      <span
        className={`peek-author peek-author--${comment.authorType}`}
        title={comment.authorType === "agent" ? "Agent" : "User"}
      >
        {comment.authorName ?? (comment.authorType === "agent" ? "Agent" : "User")}
      </span>
      <span className="peek-when">{relTime(comment.createdAt, new Date())}</span>
      <span className="peek-body">{comment.body}</span>
      <button type="button" className="peek-reply-btn" onClick={onReply}>
        Reply
      </button>
    </div>
  );
}
