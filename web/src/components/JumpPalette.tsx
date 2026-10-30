import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { useI18n } from "../i18n";
import { isHexColour, tintChipStyle } from "../lib/pillTint";

/* ---------------------------------------------------------------------------
   ⌘K — "Jump to card, event, page or agent".

   The topbar prints this field as an affordance; opening it (click, ⌘K/⌃K, or
   the "/" key) raises this palette. Results come from GET /api/user/jump and
   each row is a real destination: cards land on the board with their peek open,
   events on the calendar day, pages on the Workspace doc, agents on the registry.

   Keyboard: ↑/↓ move, Enter opens, Esc closes. The dialog traps nothing else —
   it is a launcher, so focus returns to the trigger on close (the Shell owns
   the ref and the open state).
   ------------------------------------------------------------------------- */

export type JumpResult = {
  kind: "card" | "event" | "page" | "agent";
  id: string;
  title: string;
  meta: string | null;
  /** Card hits: the board's OWN state label/colour for `meta`; the i18n key
   *  table is only the fallback for a key no state row claims. */
  metaLabel?: string | null;
  metaColor?: string | null;
  route: string;
};

const DEBOUNCE_MS = 130;
const MIN_CHARS = 2;

export function JumpPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<JumpResult[]>([]);
  const [cursor, setCursor] = useState(0);
  const [busy, setBusy] = useState(false);

  /* Fresh palette every time it opens: a stale query from the last visit would
     fire a search the user never asked for. */
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setResults([]);
    setCursor(0);
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(raf);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const term = query.trim();
    if (term.length < MIN_CHARS) {
      setResults([]);
      setBusy(false);
      return;
    }
    let cancelled = false;
    setBusy(true);
    const timer = setTimeout(() => {
      api<{ results: JumpResult[] }>(`/api/user/jump?q=${encodeURIComponent(term)}`)
        .then((res) => {
          if (cancelled) return;
          setResults(res.results);
          setCursor(0);
        })
        .catch(() => {
          if (!cancelled) setResults([]);
        })
        .finally(() => {
          if (!cancelled) setBusy(false);
        });
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  const go = (hit: JumpResult | undefined) => {
    if (!hit) return;
    onClose();
    navigate(hit.route);
  };

  const onInputKey = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setCursor((c) => Math.min(results.length - 1, c + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setCursor((c) => Math.max(0, c - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      go(results[cursor]);
    }
  };

  const kindLabel: Record<JumpResult["kind"], string> = {
    card: t("nav.jumpKind.card"),
    event: t("nav.jumpKind.event"),
    page: t("nav.jumpKind.page"),
    agent: t("nav.jumpKind.agent"),
  };

  /* A card's meta is its column key; an event's is an ISO start. Format the
     first from the board's OWN state row (i18n key table only as fallback),
     pass the second to the locale formatter. */
  const metaFor = (hit: JumpResult): string | null => {
    if (!hit.meta) return null;
    if (hit.kind === "card") return hit.metaLabel ?? t(`cockpit.column.${hit.meta}`);
    const at = new Date(hit.meta);
    if (Number.isNaN(at.getTime())) return null;
    return hit.kind === "event"
      ? at.toLocaleDateString(undefined, { day: "numeric", month: "short" })
      : at.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  };

  const term = query.trim();
  const empty = term.length >= MIN_CHARS && !busy && results.length === 0;

  return (
    <div className="jp-scrim" onClick={onClose} role="presentation">
      <div
        className="jp-panel"
        role="dialog"
        aria-modal="true"
        aria-label={t("nav.jumpAria")}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="jp-field">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="m16.5 16.5 4 4" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            className="jp-input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onInputKey}
            placeholder={t("nav.jump")}
            aria-label={t("nav.jumpAria")}
            autoComplete="off"
            spellCheck={false}
          />
          <kbd className="jp-kbd">ESC</kbd>
        </div>

        {term.length > 0 && term.length < MIN_CHARS && (
          <p className="jp-note">{t("nav.jumpHint")}</p>
        )}
        {empty && <p className="jp-note">{t("nav.jumpEmpty")}</p>}

        {results.length > 0 && (
          <ul className="jp-list" role="listbox" aria-label={t("nav.jumpAria")}>
            {results.map((hit, index) => (
              <li key={`${hit.kind}-${hit.id}`}>
                <button
                  type="button"
                  role="option"
                  aria-selected={index === cursor}
                  className={`jp-row${index === cursor ? " is-active" : ""}`}
                  onMouseEnter={() => setCursor(index)}
                  onClick={() => go(hit)}
                >
                  <span className={`jp-kind jp-kind--${hit.kind}`}>{kindLabel[hit.kind]}</span>
                  <span className="jp-title">{hit.title}</span>
                  {metaFor(hit) && (
                    <span
                      className="jp-meta"
                      style={
                        hit.metaColor && isHexColour(hit.metaColor)
                          ? { ...tintChipStyle(hit.metaColor, 0.32), padding: "1px 4px", borderRadius: 4 }
                          : undefined
                      }
                    >
                      {metaFor(hit)}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
