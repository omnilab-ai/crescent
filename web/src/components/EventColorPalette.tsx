/* Event colour picker: the Frost Console swatch rail plus a hex field, and the
   owner's labelled colour vocabulary underneath it. Both halves are
   presentational: the caller owns the colour value, owns the palette list and
   owns every write (PATCH /api/user/prefs { eventColors: [...] }), so lifting
   this markup out of the event dial changes nothing about how either is saved.

   The labels are the contract agents use: they read them from
   GET /api/user/event-colors and send one back as `colorLabel`, and the server
   resolves it to the current hex. That is why a rename or a delete here is a
   real change for anything already referring to the label.

   Styling is a scoped <style> that only reads the calendar page's --fc-*
   tokens, the same pattern the priority-levels editor uses. */

import { useCallback, useEffect, useRef, useState } from "react";

export interface EventColorPaletteProps {
  /** Raw colour from the draft. Trimmed before every comparison, so " #abc "
      and "#abc" are the same swatch. An empty value means AUTO. */
  value: string;
  /** Swatch rail. Defaults to EVENT_SWATCHES. */
  swatches?: readonly string[];
  /** The owner's labelled palette. Rendered ahead of the built-in rail. */
  entries?: readonly PaletteEntry[];
  /** Fired on every swatch toggle and every hex keystroke. */
  onChange: (color: string) => void;
}

/** One entry of the owner's labelled colour palette (user_prefs.eventColors). */
export interface PaletteEntry {
  id: string;
  label: string;
  color: string;
}

/** Frost Console palette: ice, teal, violet, rose, green and steel.
    No blue, no warm amber. */
export const EVENT_SWATCHES: readonly string[] = [
  "#0369a1",
  "#0f766e",
  "#6d28d9",
  "#be123c",
  "#15803d",
  "#0e7490",
  "#334155",
];

/** Lowercased and trimmed, so " #ABC " and "#abc" are one colour. */
function canonHex(color: string): string {
  return color.trim().toLowerCase();
}

/** A value a native colour input accepts (#rrggbb), or null for anything else. */
function colorInputValue(color: string): string | null {
  const c = canonHex(color);
  return /^#[0-9a-f]{6}$/.test(c) ? c : null;
}

export function EventColorPalette({
  value,
  swatches = EVENT_SWATCHES,
  entries,
  onChange,
}: EventColorPaletteProps) {
  const current = canonHex(value);
  const listed = entries ?? [];
  /* A colour the owner has labelled wins its place at the head of the rail;
     the built-in swatch that shares its hex would be a second button for the
     same colour, so it stays out. */
  const labelled = new Set(listed.map((entry) => canonHex(entry.color)));
  const plain = swatches.filter((c) => !labelled.has(canonHex(c)));
  return (
    <div className="fc-ev-row">
      {listed.map((entry) => {
        const hex = canonHex(entry.color);
        return (
          <button
            key={entry.id}
            type="button"
            className={`fc-ev-swatch${current === hex ? " on" : ""}`}
            style={{ background: entry.color }}
            title={entry.label}
            aria-label={`Use colour ${entry.label}`}
            aria-pressed={current === hex}
            /* picking the active labelled swatch clears back to AUTO, same as
               the built-in rail */
            onClick={() => onChange(current === hex ? "" : entry.color)}
          />
        );
      })}
      {plain.map((c) => (
        <button
          key={c}
          type="button"
          className={`fc-ev-swatch${current === canonHex(c) ? " on" : ""}`}
          style={{ background: c }}
          aria-label={`Use colour ${c}`}
          aria-pressed={current === canonHex(c)}
          /* picking the active swatch clears the colour back to AUTO */
          onClick={() => onChange(current === canonHex(c) ? "" : c)}
        />
      ))}
      <input
        type="text"
        className="fc-ev-input hex"
        value={value}
        placeholder="#0f766e"
        aria-label="Custom colour hex"
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

/* --------------------------------------------------------------------------- */
/* labels: the human editor for the labelled vocabulary                        */
/* --------------------------------------------------------------------------- */

export interface EventColorLabelsProps {
  /** The account's current labels, as the dial already has them in state. */
  entries: readonly PaletteEntry[];
  /** Colour the dial is already carrying, offered for the next new label. */
  initialColor?: string;
  /** Every callback persists and rejects on failure; the error is shown here. */
  onAdd: (label: string, color: string) => Promise<void>;
  onRename: (id: string, label: string) => Promise<void>;
  onRecolor: (id: string, color: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

/** Server cap on a palette label (routes/events.ts paletteEntrySchema). */
const MAX_LABEL = 100;
/** A dragged colour picker fires a burst of events; one write per burst. */
const COLOR_SAVE_MS = 400;

const LABELS_CSS = `
.fc-ec { display: flex; flex-direction: column; gap: 7px; margin-top: 10px; padding-top: 9px; border-top: 1px dashed var(--fc-hair); }
.fc-ec *, .fc-ec *::before, .fc-ec *::after { box-sizing: border-box; }
.fc-ec .fc-ev-row + .fc-ev-row { margin-top: 0; padding-top: 0; border-top: none; }
.fc-ec-note { margin: 0; font-family: var(--frost-mono); font-size: 9px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; line-height: 1.5; color: var(--fc-ink-3); }
/* the swatch IS the colour input: a native picker layered invisibly on top */
.fc-ec-swatch { position: relative; flex: none; width: 26px; height: 26px; border-radius: 8px; /* the ring is an inset shadow, not a border, so the picker layer can cover the full 40px */ box-shadow: inset 0 0 0 1px var(--fc-hair-strong); overflow: hidden; cursor: pointer; padding: 0; transition: box-shadow 0.14s ease; }
.fc-ec-swatch input[type="color"] { position: absolute; inset: 0; width: 100%; height: 100%; padding: 0; border: none; background: transparent; opacity: 0; cursor: pointer; }
.fc-ec-swatch:focus-within { outline: 2px solid var(--fc-cyan); outline-offset: 2px; }
.fc-ec-label { flex: 1 1 96px; min-width: 0; }
.fc-ec-x { appearance: none; flex: none; width: 26px; height: 26px; display: grid; place-items: center; padding: 0; border: 1px solid transparent; border-radius: 7px; background: transparent; color: var(--fc-ink-3); cursor: pointer; transition: border-color 0.14s ease, color 0.14s ease; }
.fc-ec-x:hover { color: var(--fc-red); border-color: var(--fc-red); }
.fc-ec-x:focus-visible { outline: 2px solid var(--fc-cyan); outline-offset: 2px; }
.fc-ec-x:disabled { opacity: 0.4; cursor: default; }
.fc-ec-x svg { width: 10px; height: 10px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; }
.fc-ec-ask { flex: 1 1 100%; margin: 0; font-family: var(--frost-mono); font-size: 9.5px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; line-height: 1.5; color: var(--fc-ink-2); }
.fc-ec-btn { padding: 7px 14px; font-size: 9.5px; letter-spacing: 0.14em; }
.fc-ec-add { padding: 6px 11px; }
.fc-ec-empty { margin: 0; font-family: var(--frost-mono); font-size: 9.5px; font-weight: 600; letter-spacing: 0.06em; color: var(--fc-ink-3); }
/* the dial uses this to say out loud what a palette edit just did to the
   event it has open */
.fc-ec-flag { flex: 1 1 100%; margin: 0; padding: 6px 9px; border: 1px solid color-mix(in srgb, var(--fc-cyan) 22%, transparent); background: color-mix(in srgb, var(--fc-cyan) 8%, transparent); border-radius: 8px; font-family: var(--frost-mono); font-size: 9.5px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; line-height: 1.5; color: var(--fc-ink-2); }
.fc-ec-err { flex: 1 1 100%; margin: 0; font-family: var(--frost-mono); font-size: 9.5px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; line-height: 1.5; color: var(--fc-red); border: 1px solid color-mix(in srgb, var(--fc-red) 32%, transparent); background: color-mix(in srgb, var(--fc-red) 7%, transparent); border-radius: 8px; padding: 6px 9px; }
@media (max-width: 760px) {
  .fc-ec-swatch, .fc-ec-x { width: 44px; height: 44px; }
  .fc-ec-x svg { width: 12px; height: 12px; }
  .fc-ec-add, .fc-ec-btn { min-height: 44px; }
}
`;

export function EventColorLabels({
  entries,
  initialColor,
  onAdd,
  onRename,
  onRecolor,
  onDelete,
}: EventColorLabelsProps) {
  /* a native colour input only speaks #rrggbb */
  const seedColor = colorInputValue(initialColor ?? "") ?? EVENT_SWATCHES[0];
  const [newLabel, setNewLabel] = useState("");
  const [newColor, setNewColor] = useState(seedColor);
  /* label text while it is being typed, keyed by entry id */
  const [edits, setEdits] = useState<Record<string, string>>({});
  /* colours while their write is inside the debounce window */
  const [colorDraft, setColorDraft] = useState<Record<string, string>>({});
  /* the one row waiting on a Remove / Keep answer */
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const recolorRef = useRef(onRecolor);
  recolorRef.current = onRecolor;
  const colorTimer = useRef<number | null>(null);
  const colorQueue = useRef<Array<{ id: string; color: string }>>([]);

  const flushColors = useCallback(async () => {
    if (colorTimer.current !== null) {
      window.clearTimeout(colorTimer.current);
      colorTimer.current = null;
    }
    const queue = colorQueue.current;
    colorQueue.current = [];
    for (const item of queue) {
      await recolorRef.current(item.id, item.color);
    }
  }, []);

  /* never drop a colour still inside its debounce window */
  useEffect(
    () => () => {
      if (colorTimer.current !== null) window.clearTimeout(colorTimer.current);
      void flushColors();
    },
    [flushColors]
  );

  /* Labels resolve case-insensitively server-side, so two entries that differ
     only by case would make one of them unreachable: reject the duplicate here
     instead of letting the write come back as a 422. */
  const clash = (text: string, skipId: string | null) => {
    const wanted = text.trim().toLowerCase();
    if (!wanted) return "Enter a label for this colour.";
    if (entries.some((e) => e.id !== skipId && e.label.trim().toLowerCase() === wanted)) {
      return `That label already exists: ${text.trim()}.`;
    }
    return null;
  };

  const submitAdd = async () => {
    if (adding) return;
    const label = newLabel.trim();
    const problem = clash(label, null);
    if (problem) {
      setError(problem);
      return;
    }
    setAdding(true);
    setError(null);
    try {
      await onAdd(label, newColor);
      setNewLabel("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Label not saved.");
    } finally {
      setAdding(false);
    }
  };

  const commitRename = async (entry: PaletteEntry) => {
    const text = (edits[entry.id] ?? entry.label).trim();
    setEdits((prev) => {
      if (!(entry.id in prev)) return prev;
      const next = { ...prev };
      delete next[entry.id];
      return next;
    });
    if (text === entry.label) return;
    const problem = clash(text, entry.id);
    if (problem) {
      setError(problem);
      return;
    }
    setBusyId(entry.id);
    setError(null);
    try {
      await onRename(entry.id, text);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Label not saved.");
    } finally {
      setBusyId(null);
    }
  };

  const recolor = (id: string, color: string) => {
    setColorDraft((prev) => ({ ...prev, [id]: color }));
    const queue = colorQueue.current.filter((item) => item.id !== id);
    queue.push({ id, color });
    colorQueue.current = queue;
    if (colorTimer.current !== null) window.clearTimeout(colorTimer.current);
    colorTimer.current = window.setTimeout(() => {
      void flushColors().catch(() => {
        setError("Colour not saved.");
      });
    }, COLOR_SAVE_MS);
  };

  const remove = async (entry: PaletteEntry) => {
    setBusyId(entry.id);
    setError(null);
    try {
      await onDelete(entry.id);
      setConfirmId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Label not removed.");
    } finally {
      setBusyId(null);
    }
  };

  const dropEdit = (id: string) => {
    setEdits((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  return (
    <div className="fc-ec">
      <style>{LABELS_CSS}</style>
      <div className="fc-ev-row">
        <span className="fc-ev-tag">PAL</span>
        <span className="fc-ev-label">Labels</span>
        <span className="fc-ev-spacer" />
        <span className="fc-ev-val mono dim">{entries.length} saved</span>
      </div>
      <p className="fc-ec-note">
        Each label is a name your agent can send instead of a hex value.
      </p>

      {entries.length === 0 && (
        <p className="fc-ec-empty">No labels yet. Add one and your agent can send it by name.</p>
      )}

      {entries.map((entry) => {
        const shown = colorDraft[entry.id] ?? entry.color;
        const text = edits[entry.id] ?? entry.label;
        if (confirmId === entry.id) {
          return (
            <div className="fc-ev-row" key={entry.id}>
              <p className="fc-ec-ask">
                Remove &quot;{entry.label}&quot;? Agents can no longer send this label.
              </p>
              <div className="fc-ev-row">
                <button
                  type="button"
                  className="fc-ev-btn fc-ev-btn-del fc-ec-btn"
                  disabled={busyId === entry.id}
                  onClick={() => void remove(entry)}
                >
                  Remove
                </button>
                <button
                  type="button"
                  className="fc-ev-btn fc-ev-btn-cancel fc-ec-btn"
                  disabled={busyId === entry.id}
                  onClick={() => setConfirmId(null)}
                >
                  Keep
                </button>
              </div>
            </div>
          );
        }
        return (
          <div className="fc-ev-row" key={entry.id}>
            <label
              className="fc-ec-swatch"
              style={{ background: shown }}
              title={`${entry.label} colour`}
            >
              <input
                type="color"
                value={colorInputValue(shown) ?? EVENT_SWATCHES[0]}
                aria-label={`${entry.label} colour`}
                onChange={(e) => recolor(entry.id, e.target.value)}
              />
            </label>
            <input
              className="fc-ev-input fc-ec-label"
              type="text"
              size={12}
              maxLength={MAX_LABEL}
              value={text}
              aria-label={`Label ${entry.label}`}
              onChange={(e) => {
                const value = e.target.value;
                setEdits((prev) => ({ ...prev, [entry.id]: value }));
                setError(null);
              }}
              /* a blank label is legal to type, never legal to store */
              onBlur={() => void commitRename(entry)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  (e.target as HTMLInputElement).blur();
                }
              }}
            />
            <button
              type="button"
              className="fc-ec-x"
              aria-label={`Remove label ${entry.label}`}
              disabled={busyId === entry.id}
              onClick={() => {
                dropEdit(entry.id);
                setError(null);
                setConfirmId(entry.id);
              }}
            >
              <svg viewBox="0 0 12 12" aria-hidden="true" focusable="false">
                <path d="M2 2l8 8M10 2l-8 8" />
              </svg>
            </button>
          </div>
        );
      })}

      <div className="fc-ev-row">
        <label className="fc-ec-swatch" style={{ background: newColor }} title="New label colour">
          <input
            type="color"
            value={newColor}
            aria-label="New label colour"
            onChange={(e) => setNewColor(e.target.value)}
          />
        </label>
        <input
          className="fc-ev-input fc-ec-label"
          type="text"
          size={12}
          maxLength={MAX_LABEL}
          value={newLabel}
          placeholder="New label"
          aria-label="New label"
          onChange={(e) => {
            setNewLabel(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void submitAdd();
            }
          }}
        />
        <button
          type="button"
          className="fc-ev-pick fc-ec-add"
          disabled={adding}
          onClick={() => void submitAdd()}
        >
          Add
        </button>
      </div>

      {error && (
        <p className="fc-ec-err" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export default EventColorPalette;
