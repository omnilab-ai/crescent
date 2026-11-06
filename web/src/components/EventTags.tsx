/* Editable event tags: the single-select chip row plus an inline
   add / rename / recolour / delete panel.

   A tag IS an entry of the owner's labelled colour palette
   (user_prefs.eventColors). The field never owns that list: it reads the
   entries the caller already has and runs every write through the caller's
   callbacks, which persist via PATCH /api/user/prefs. The server palette
   schema only accepts #rrggbb, so both accepted notations are canonicalised
   before they are written. */

import { useState } from "react";
import type { PaletteEntry } from "./EventColorPalette";

export interface EventTagsLabels {
  tags: string;
  tagManage: string;
  tagNew: string;
  tagName: string;
  tagColour: string;
  tagQuick: string;
  tagNote: string;
  tagHint: string;
  tagSave: string;
  tagDelete: string;
  tagDeleteAsk: string;
  tagNameRequired: string;
  tagNameTaken: string;
  tagSaveFailed: string;
  cancel: string;
}

export interface EventTagsFieldProps {
  /** the owner's labelled palette, from ./EventColorPalette */
  entries: readonly PaletteEntry[];
  /** the event's current colour (draft.color) */
  value: string;
  /** pick a tag for the event */
  onChange: (color: string) => void;
  onAdd: (label: string, color: string) => Promise<void>;
  onRename: (id: string, label: string) => Promise<void>;
  onRecolor: (id: string, color: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  labels: EventTagsLabels;
}

/** The eight quick picks; the last one is deliberately RGB notation. */
export const EVENT_TAG_SWATCHES: readonly string[] = [
  "#0ea5e9",
  "#14b8a6",
  "#8b5cf6",
  "#f59e0b",
  "#ef4444",
  "#64748b",
  "#111827",
  "rgb(20,184,166)",
];

const NEW_TAG_COLOR = "#0ea5e9";

/**
 * Canonical `#rrggbb`, or null for anything else. Accepts #RGB / #RRGGBB
 * (case-insensitive) and rgb()/rgba() with channels 0–255; an alpha in rgba()
 * is accepted and ignored because a hex ref cannot carry one.
 */
export function parseColorRef(raw: string): string | null {
  const s = raw.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s);
  if (hex) {
    const digits = hex[1];
    const full =
      digits.length === 3
        ? digits
            .split("")
            .map((ch) => ch + ch)
            .join("")
        : digits;
    return `#${full.toLowerCase()}`;
  }
  const rgb = /^rgba?\(\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*,\s*([+-]?\d+(?:\.\d+)?)\s*(?:,\s*[+-]?\d+(?:\.\d+)?\s*)?\)$/i.exec(
    s
  );
  if (!rgb) return null;
  const channels = [rgb[1], rgb[2], rgb[3]].map(Number);
  if (channels.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return null;
  return `#${channels
    .map((n) => Math.round(n).toString(16).padStart(2, "0"))
    .join("")}`;
}

function fillName(template: string, name: string): string {
  return template.replace(/\{\{\s*name\s*\}\}/g, name);
}

/**
 * Comparison key for "is this tag active?". The same colour can arrive in more
 * notations: the palette is #rrggbb, but an imported/agent-written event may
 * carry `#FFF`, `#FFFFFF`, `rgb(255,255,255)` or stray whitespace. Canonicalise
 * both sides through parseColorRef; anything it cannot read is compared as
 * trimmed lowercase so a non-colour ref still matches itself.
 */
function matchKey(raw: string): string {
  const s = raw.trim();
  /* #rrggbbaa keeps its first six digits — the same reading normalizeHex()
     uses for the agenda/rail category, so the two surfaces cannot disagree. */
  if (/^#[0-9a-f]{8}$/i.test(s)) return `#${s.slice(1, 7).toLowerCase()}`;
  return parseColorRef(s) ?? s.toLowerCase();
}

type EditorState = { mode: "create" } | { mode: "edit"; id: string };

export function EventTagsField({
  entries,
  value,
  onChange,
  onAdd,
  onRename,
  onRecolor,
  onDelete,
  labels,
}: EventTagsFieldProps): JSX.Element {
  const [manage, setManage] = useState(false);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [name, setName] = useState("");
  const [colourText, setColourText] = useState(NEW_TAG_COLOR);
  const [lastValid, setLastValid] = useState(NEW_TAG_COLOR);
  const [deleteArmed, setDeleteArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const parsed = parseColorRef(colourText);
  const invalid = parsed === null;
  const preview = parsed ?? lastValid;
  const editingEntry =
    editor?.mode === "edit" ? entries.find((entry) => entry.id === editor.id) ?? null : null;

  const openCreate = () => {
    setEditor({ mode: "create" });
    setName("");
    setColourText(NEW_TAG_COLOR);
    setLastValid(NEW_TAG_COLOR);
    setDeleteArmed(false);
    setError(null);
  };

  const openEdit = (entry: PaletteEntry) => {
    const valid = parseColorRef(entry.color) ?? NEW_TAG_COLOR;
    setEditor({ mode: "edit", id: entry.id });
    setName(entry.label);
    setColourText(entry.color);
    setLastValid(valid);
    setDeleteArmed(false);
    setError(null);
  };

  const closeEditor = () => {
    setEditor(null);
    setDeleteArmed(false);
    setError(null);
  };

  const changeColour = (next: string) => {
    setColourText(next);
    const nextValid = parseColorRef(next);
    if (nextValid) setLastValid(nextValid);
    setDeleteArmed(false);
    setError(null);
  };

  const pickSwatch = (swatch: string) => {
    setColourText(swatch);
    const nextValid = parseColorRef(swatch);
    if (nextValid) setLastValid(nextValid);
    setDeleteArmed(false);
    setError(null);
  };

  const save = async () => {
    if (busy || !editor) return;
    setDeleteArmed(false);
    const trimmed = name.trim();
    if (!trimmed) {
      setError(labels.tagNameRequired);
      return;
    }
    const wanted = trimmed.toLowerCase();
    const skipId = editor.mode === "edit" ? editor.id : null;
    if (entries.some((entry) => entry.id !== skipId && entry.label.trim().toLowerCase() === wanted)) {
      setError(fillName(labels.tagNameTaken, trimmed));
      return;
    }
    const canonical = parsed ?? lastValid;
    setBusy(true);
    setError(null);
    try {
      if (editor.mode === "create") {
        await onAdd(trimmed, canonical);
      } else {
        await onRename(editor.id, trimmed);
        const previous = editingEntry
          ? parseColorRef(editingEntry.color) ?? editingEntry.color.toLowerCase()
          : "";
        if (previous !== canonical) await onRecolor(editor.id, canonical);
      }
      setEditor(null);
    } catch {
      setError(labels.tagSaveFailed);
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (busy || !editor || editor.mode !== "edit") return;
    setBusy(true);
    setError(null);
    try {
      await onDelete(editor.id);
      setEditor(null);
      setDeleteArmed(false);
    } catch {
      setError(labels.tagSaveFailed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="ce-fld">
      <div className="ce-fl">
        <span className="lbl">{labels.tags}</span>
        <span className="ce-tg-ln" />
        <button
          type="button"
          className={`ce-tg-mini${manage ? " on" : ""}`}
          aria-pressed={manage}
          onClick={() => setManage((on) => !on)}
        >
          {labels.tagManage}
        </button>
      </div>

      <div className={`ce-pal${manage ? " editing" : ""}`}>
        {entries.map((entry) => {
          const on = matchKey(entry.color) === matchKey(value);
          return (
            <button
              key={entry.id}
              type="button"
              className={`c${on ? " on" : ""}`}
              aria-pressed={on}
              onClick={() => {
                if (manage) openEdit(entry);
                else onChange(entry.color);
              }}
            >
              <span className="sw" style={{ background: entry.color }} />
              {entry.label}
              <em className="x ce-tg-x" aria-hidden="true">
                ✎
              </em>
            </button>
          );
        })}
        <button type="button" className="c add" onClick={openCreate}>
          {labels.tagNew}
        </button>
      </div>

      {editor ? (
        <div className="ce-tg-editor">
          <div className="ce-tg-row">
            <span className="k">{labels.tagName}</span>
            <input
              className="ce-tg-in"
              type="text"
              maxLength={100}
              autoFocus
              value={name}
              aria-label={labels.tagName}
              onChange={(e) => {
                setName(e.target.value);
                setDeleteArmed(false);
                setError(null);
              }}
            />
          </div>

          <div className="ce-tg-row">
            <span className="k">{labels.tagColour}</span>
            <span className="ce-tg-chip" style={{ background: preview }} />
            <input
              className="ce-tg-in col"
              type="text"
              spellCheck={false}
              value={colourText}
              aria-label={labels.tagColour}
              onChange={(e) => changeColour(e.target.value)}
            />
          </div>

          <div className="ce-tg-row">
            <span className="k">{labels.tagQuick}</span>
            <div className="ce-tg-sws">
              {EVENT_TAG_SWATCHES.map((swatch) => {
                const active = swatch.trim().toLowerCase() === colourText.trim().toLowerCase();
                return (
                  <button
                    key={swatch}
                    type="button"
                    className={`ce-tg-sw${active ? " on" : ""}`}
                    style={{ background: swatch }}
                    aria-label={swatch}
                    aria-pressed={active}
                    onClick={() => pickSwatch(swatch)}
                  />
                );
              })}
            </div>
          </div>

          <p className={`ce-tg-note${invalid ? " bad" : ""}`}>{labels.tagNote}</p>

          {error ? (
            <p className="ce-tg-err" role="alert">
              {error}
            </p>
          ) : null}

          {deleteArmed ? (
            <>
              <p className="ce-tg-ask" role="alert">
                {fillName(labels.tagDeleteAsk, editingEntry?.label ?? name.trim())}
              </p>
              <div className="ce-tg-act">
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => setDeleteArmed(false)}
                >
                  {labels.cancel}
                </button>
                <span className="sp" />
                <button
                  type="button"
                  className="btn del"
                  disabled={busy}
                  onClick={() => void remove()}
                >
                  {labels.tagDelete}
                </button>
              </div>
            </>
          ) : (
            <div className="ce-tg-act">
              {editor.mode === "edit" ? (
                <button
                  type="button"
                  className="btn del"
                  disabled={busy}
                  onClick={() => setDeleteArmed(true)}
                >
                  {labels.tagDelete}
                </button>
              ) : null}
              <span className="sp" />
              <button type="button" className="btn" disabled={busy} onClick={closeEditor}>
                {labels.cancel}
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={busy}
                onClick={() => void save()}
              >
                {labels.tagSave}
              </button>
            </div>
          )}
        </div>
      ) : null}

      <p className="ce-tg-hint">{labels.tagHint}</p>
    </div>
  );
}

export default EventTagsField;
