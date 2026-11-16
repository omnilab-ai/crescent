import { useCallback, useEffect, useId, useRef, useState } from "react";
import { api, ApiError } from "../api/client";

/* ---------------------------------------------------------------------------
   PriorityLevelsEditor: the account's priority-level list
   (user_prefs.prefs.priorities) edited from inside the mission brief. Cards
   store a level INDEX into this array, so index 0 is the weightless "None"
   row that can never be deleted, and moving or deleting a row reorders the
   array (a card keeps its stored index, so the level that now sits there
   wins). The rules mirror the task board's Priorities popover exactly: same
   cap, same delete guard, same weight validation, same blank-label
   fallbacks. Every commit writes PATCH /api/user/prefs {priorities: [...]};
   when the endpoint is absent the list reverts locally and the reason is
   said inline, the same fallback the brief uses for tag colours. Self-
   contained styling: a scoped <style> that only reads the locked --frost-*
   tokens, so the ribbon popover and this editor share one palette wherever
   it renders inside .pk-pane.
   ------------------------------------------------------------------------- */

export type PriorityLevel = { id: string; label: string; value: number; color: string };

/** top-level key inside user_prefs.prefs */
const PRIORITY_PREFS_KEY = "priorities";
const PRIORITY_MAX_LEVELS = 8;
/** the same debounce the board gives a burst of level edits */
const PREFS_SAVE_MS = 700;

/** the four levels the app shipped with: none, low, medium, high */
const DEFAULT_PRIORITIES: PriorityLevel[] = [
  { id: "none", label: "None", value: 0, color: "#94a3b8" },
  { id: "low", label: "Low", value: 0.25, color: "#64748b" },
  { id: "medium", label: "Medium", value: 0.5, color: "#d97706" },
  { id: "high", label: "High", value: 1, color: "#e11d48" },
];

/** 0.0 to 1.0, two decimals (the field steps by 0.1 but keeps typed precision) */
function clampWeight(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, Math.round(n * 100) / 100));
}

export type PriorityLevelsEditorProps = {
  /** the account's current levels; the editor keeps its own working copy */
  levels: PriorityLevel[];
  /** every committed change is mirrored out so the host's dial updates live */
  onLevelsChange: (next: PriorityLevel[]) => void;
  /** called when the editor closes, after any pending save has been flushed */
  onClose: () => void;
};

/* scoped under .pk-pe; colours come only from the locked frost tokens, so the
   ribbon popover and this editor cannot drift apart */
const PRIORITY_EDITOR_CSS = `
.pk-pe { display: flex; flex-direction: column; gap: 0; margin-top: 9px; padding: 0; border: 1px solid var(--frost-hair-strong); border-radius: 12px; background: var(--frost-panel-flat); }
.pk-pe *, .pk-pe *::before, .pk-pe *::after { box-sizing: border-box; }
.pk-pe-head { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid var(--frost-hair-soft); }
.pk-pe-title { font-family: var(--frost-mono); font-size: 10px; font-weight: 600; letter-spacing: 0.14em; text-transform: uppercase; color: var(--frost-steel); }
.pk-pe-close { margin-left: auto; appearance: none; height: 30px; min-width: 30px; padding: 0 8px; border: 1px solid var(--frost-hair-strong); border-radius: 6px; background: var(--frost-panel-2); color: var(--frost-ink-3); font-family: var(--frost-mono); font-size: 9px; font-weight: 600; letter-spacing: 0.1em; text-transform: uppercase; line-height: 1; cursor: pointer; }
.pk-pe-close:hover { border-color: rgba(14, 165, 233, 0.45); color: var(--frost-ice-deep); background: var(--frost-ice-wash); }
.pk-pe-close:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 1px; }
.pk-pe-note { margin: 0; padding: 8px 12px 6px; font-family: var(--frost-mono); font-size: 9.5px; font-weight: 500; letter-spacing: 0.02em; line-height: 1.45; text-transform: none; color: var(--frost-ink-3); }
/* the same row grid as the board's priorities popover: swatch / label / weight / actions */
.pk-pe-row { display: grid; flex-wrap: nowrap; align-items: center; gap: 6px; grid-template-columns: 20px minmax(0, 1fr) 52px auto; padding: 3px 12px; }
/* the swatch IS the colour input: a native picker layered invisibly on top */
.pk-pe-swatch { position: relative; width: 20px; height: 20px; border-radius: 5px; border: 1px solid var(--frost-hair-strong); overflow: hidden; cursor: pointer; }
.pk-pe-swatch input[type="color"] { position: absolute; inset: 0; width: 100%; height: 100%; padding: 0; border: none; background: transparent; opacity: 0; cursor: pointer; }
.pk-pe-swatch:focus-within { box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.16); }
.pk-pe-label { height: 30px; min-height: 30px; min-width: 0; padding: 0 8px; border: 1px solid var(--frost-hair); border-radius: 6px; background: var(--frost-panel-flat); color: var(--frost-ink); font-family: var(--frost-mono); font-size: 12.5px; }
.pk-pe-value { width: 52px; height: 30px; min-height: 30px; padding: 0 4px; border: 1px solid var(--frost-hair); border-radius: 6px; background: var(--frost-panel-flat); color: var(--frost-ink); font-family: var(--frost-mono); font-size: 10.5px; font-weight: 600; font-variant-numeric: tabular-nums; text-align: center; }
.pk-pe-label:focus-visible, .pk-pe-value:focus-visible { outline: none; border-color: rgba(14, 165, 233, 0.7); box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.14); }
.pk-pe-value:disabled { background: var(--frost-panel-3); color: var(--frost-ink-3); border-color: var(--frost-hair); cursor: not-allowed; }
.pk-pe-actions { display: inline-flex; align-items: center; gap: 2px; margin-left: 0; }
.pk-pe-btn { position: relative; appearance: none; min-width: 22px; height: 30px; padding: 0; display: grid; place-items: center; font-size: 0; border: 1px solid transparent; border-radius: 5px; background: transparent; color: var(--frost-ink-3); line-height: 1; cursor: pointer; }
.pk-pe-btn svg { display: block; }
.pk-pe-btn::after { content: ""; position: absolute; inset: -5px -3px; }
.pk-pe-btn:hover:not(:disabled) { border-color: var(--frost-hair); color: var(--frost-ice-deep); background: var(--frost-ice-wash); }
.pk-pe-btn:disabled { opacity: 0.3; cursor: default; }
.pk-pe-btn:focus-visible { outline: none; border-color: var(--frost-ice); box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.16); }
.pk-pe-btn--x:hover:not(:disabled) { border-color: rgba(225, 29, 72, 0.3); color: var(--frost-rose); background: var(--frost-rose-wash); }
.pk-pe-err { grid-column: 1 / -1; margin: 2px 0 0; font-family: var(--frost-mono); font-size: 9.5px; letter-spacing: 0.02em; text-transform: none; color: #be123c; }
.pk-pe-foot { display: flex; align-items: center; gap: 6px; padding: 8px 12px 10px; border-top: 1px solid var(--frost-hair-soft); }
.pk-pe-foot .pk-pe-add, .pk-pe-foot .pk-pe-reset { height: 24px; min-height: 24px; padding: 0 9px; border: 1px solid var(--frost-hair); border-radius: 6px; background: var(--frost-panel-flat); color: var(--frost-ink-2); font-family: var(--frost-mono); font-size: 9.5px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; }
.pk-pe-foot .pk-pe-add { color: var(--frost-ice-deep); }
.pk-pe-foot .pk-pe-add:hover:not(:disabled), .pk-pe-foot .pk-pe-reset:hover:not(:disabled) { border-color: rgba(14, 165, 233, 0.45); background: var(--frost-ice-wash); }
.pk-pe-foot .pk-pe-add:disabled { opacity: 0.45; cursor: default; }
/* the peek stacks to one column at 760px: legal touch targets, no iOS zoom */
@media (max-width: 760px) {
  .pk-pe-label, .pk-pe-value { height: 40px; min-height: 40px; font-size: 16px; }
  .pk-pe-btn { min-width: 30px; height: 40px; }
  .pk-pe-btn::after { inset: 0; }
  .pk-pe-foot .pk-pe-add, .pk-pe-foot .pk-pe-reset { height: 40px; min-height: 40px; }
}
`;

export function PriorityLevelsEditor({ levels, onLevelsChange, onClose }: PriorityLevelsEditorProps) {
  const panelId = useId();
  /* the working list. Index 0 is pinned to weight 0 on the way in: "no
     priority" can never outrank a real level, exactly as the board pins it. */
  const [draftLevels, setDraftLevels] = useState<PriorityLevel[]>(() => {
    const copy = levels.slice(0, PRIORITY_MAX_LEVELS).map((level) => ({ ...level }));
    if (!copy.length) return DEFAULT_PRIORITIES.map((level) => ({ ...level }));
    copy[0] = { ...copy[0], value: 0 };
    return copy;
  });
  const levelsRef = useRef<PriorityLevel[]>(draftLevels);
  /* weight and label text while they are being typed, keyed by level id */
  const [valueDraft, setValueDraft] = useState<Record<string, string>>({});
  const [labelDraft, setLabelDraft] = useState<Record<string, string>>({});
  const [prioError, setPrioError] = useState<{ id: string; message: string } | null>(null);
  /* the one inline save error: a rejected write reverts the list, so the UI
     never claims a colour or label that prefs does not hold */
  const [saveError, setSaveError] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);
  const queuedRef = useRef<PriorityLevel[] | null>(null);
  /* the list as it stood before the current save batch began: a failed PATCH
     reverts exactly to here (the tag-colour flow, mirrored) */
  const revertRef = useRef<PriorityLevel[]>(draftLevels);
  const dirtyRef = useRef(false);

  const save = useCallback(
    async (payload: PriorityLevel[]) => {
      try {
        await api("/api/user/prefs", {
          method: "PATCH",
          body: JSON.stringify({ [PRIORITY_PREFS_KEY]: payload }),
        });
      } catch (err) {
        /* prefs endpoint absent: revert so the swatch never lies about the
           stored colour, and say so inline instead of failing silently */
        const snapshot = revertRef.current;
        levelsRef.current = snapshot;
        setDraftLevels(snapshot);
        onLevelsChange(snapshot);
        const status = err instanceof ApiError ? err.status : null;
        setSaveError(
          `Levels not saved${status ? ` · HTTP ${status}` : ""}: priority levels need the user-prefs endpoint.`
        );
      } finally {
        dirtyRef.current = false;
      }
    },
    [onLevelsChange]
  );

  /* one debounced PATCH of the whole list (immediate for structural changes:
     add / delete / move / reset, same as the board) */
  const flush = useCallback(
    (immediate: boolean) => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = null;
      const run = () => {
        timerRef.current = null;
        const pending = queuedRef.current;
        queuedRef.current = null;
        if (pending) void save(pending);
      };
      if (immediate) run();
      else timerRef.current = window.setTimeout(run, PREFS_SAVE_MS);
    },
    [save]
  );

  const commit = useCallback(
    (next: PriorityLevel[], immediate = false) => {
      if (!dirtyRef.current) revertRef.current = levelsRef.current;
      dirtyRef.current = true;
      setSaveError(null);
      levelsRef.current = next;
      setDraftLevels(next);
      onLevelsChange(next);
      queuedRef.current = next;
      flush(immediate);
    },
    [flush, onLevelsChange]
  );

  const close = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const pending = queuedRef.current;
    queuedRef.current = null;
    if (!pending) {
      onClose();
      return;
    }
    /* flush first: the host re-reads prefs as this closes, so the write must
       land before that read */
    void save(pending).finally(onClose);
  }, [onClose, save]);

  /* Esc closes the editor itself; the brief's own Esc guard steps aside
     while .pk-pe is on screen (same contract as the chip dropdown) */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [close]);

  /* never drop a change still inside its debounce window */
  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const pending = queuedRef.current;
      queuedRef.current = null;
      if (pending) void save(pending);
    },
    [save]
  );

  const patchLevel = (id: string, patch: Partial<PriorityLevel>) => {
    commit(levelsRef.current.map((level) => (level.id === id ? { ...level, ...patch } : level)));
  };

  const addLevel = () => {
    const current = levelsRef.current;
    if (current.length >= PRIORITY_MAX_LEVELS) return;
    const level: PriorityLevel = {
      id: `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      label: `P${current.length}`,
      value: 0.5,
      color: "#14b8a6",
    };
    commit([...current, level], true);
  };

  /* index 0 is the "None" row: it can never be deleted or moved, and the list
     always keeps at least one real level beside it (the board's own guard) */
  const canDeleteLevel = (index: number) => index > 0 && levelsRef.current.length > 2;

  const dropValueDraft = (id: string) => {
    setValueDraft((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const dropLabelDraft = (id: string) => {
    setLabelDraft((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const deleteLevel = (index: number) => {
    if (!canDeleteLevel(index)) return;
    const level = levelsRef.current[index];
    if (!level) return;
    setPrioError(null);
    dropValueDraft(level.id);
    dropLabelDraft(level.id);
    commit(levelsRef.current.filter((_, i) => i !== index), true);
  };

  /** Swap two levels. Cards keep their stored INDEX, so a card's level is the
   *  one that now sits at its index; reordering is a re-mapping by design. */
  const moveLevel = (index: number, delta: -1 | 1) => {
    const current = levelsRef.current;
    const target = index + delta;
    if (index <= 0 || target <= 0 || target >= current.length) return;
    const next = [...current];
    [next[index], next[target]] = [next[target], next[index]];
    commit(next, true);
  };

  const resetLevels = () => {
    setValueDraft({});
    setLabelDraft({});
    setPrioError(null);
    commit(
      DEFAULT_PRIORITIES.map((level) => ({ ...level })),
      true
    );
  };

  /** typed text becomes a stored weight, or an inline rejection (never a
   *  silent 0); a rejected entry drops its draft so the field shows the last
   *  COMMITTED value again */
  const commitValue = (level: PriorityLevel, text: string) => {
    if (level.id === levelsRef.current[0]?.id) return; // "None" is pinned at 0
    const trimmed = text.trim();
    if (trimmed === "") {
      setPrioError({ id: level.id, message: "Enter a number from 0.0 to 1.0." });
      dropValueDraft(level.id);
      return;
    }
    const n = Number(trimmed);
    if (!Number.isFinite(n)) {
      setPrioError({ id: level.id, message: "Not a number: use 0.0 to 1.0." });
      dropValueDraft(level.id);
      return;
    }
    if (n < 0 || n > 1) {
      setPrioError({ id: level.id, message: "Out of range: use 0.0 to 1.0." });
      dropValueDraft(level.id);
      return;
    }
    setPrioError(null);
    const value = clampWeight(n);
    if (value !== level.value) patchLevel(level.id, { value });
    dropValueDraft(level.id);
  };

  return (
    <div className="pk-pe" id={panelId} role="group" aria-label="Priority levels">
      <style>{PRIORITY_EDITOR_CSS}</style>
      <div className="pk-pe-head">
        <span className="pk-pe-title">Priority levels · account</span>
        <button type="button" className="pk-pe-close" onClick={close}>
          done
        </button>
      </div>
      <p className="pk-pe-note">weight ranks cards · 0.0 low · 1.0 high · a card stores its row index</p>
      {draftLevels.map((level, index) => {
        const isNone = index === 0;
        const valueText = isNone ? "0" : (valueDraft[level.id] ?? String(level.value));
        const labelText = labelDraft[level.id] ?? level.label;
        return (
          <div className="pk-pe-row" key={level.id}>
            <label
              className="pk-pe-swatch"
              style={{ background: level.color }}
              title={`${labelText || "Level"} colour`}
            >
              <input
                type="color"
                value={level.color}
                aria-label={`${labelText || "Level"} colour`}
                onChange={(e) => patchLevel(level.id, { color: e.target.value })}
              />
            </label>
            <input
              className="pk-pe-label"
              type="text"
              value={labelText}
              maxLength={24}
              aria-label={`Level ${index} label`}
              onChange={(e) => {
                const text = e.target.value;
                setLabelDraft((prev) => ({ ...prev, [level.id]: text }));
                /* a blank label is legal to type, never legal to store */
                if (text.trim()) patchLevel(level.id, { label: text });
              }}
              onBlur={() => {
                dropLabelDraft(level.id);
                if (!labelText.trim()) {
                  patchLevel(level.id, { label: isNone ? "None" : `P${index}` });
                }
              }}
            />
            <input
              className="pk-pe-value"
              type="number"
              inputMode="decimal"
              min={0}
              max={1}
              step={0.1}
              value={valueText}
              disabled={isNone}
              aria-label={`${labelText || "Level"} weight`}
              title={isNone ? "No priority always ranks 0" : "0.0 to 1.0"}
              onChange={(e) => {
                setValueDraft((prev) => ({ ...prev, [level.id]: e.target.value }));
                setPrioError(null);
              }}
              onBlur={(e) => commitValue(level, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              }}
            />
            <div className="pk-pe-actions">
              <button
                type="button"
                className="pk-pe-btn"
                aria-label={`Move ${labelText || "level"} up`}
                disabled={index <= 1}
                onClick={() => moveLevel(index, -1)}
              >
                <svg width="11" height="11" viewBox="0 0 16 16" aria-hidden="true">
                  <path
                    d="M4 10l4-4 4 4"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
              <button
                type="button"
                className="pk-pe-btn"
                aria-label={`Move ${labelText || "level"} down`}
                disabled={isNone || index >= draftLevels.length - 1}
                onClick={() => moveLevel(index, 1)}
              >
                <svg width="11" height="11" viewBox="0 0 16 16" aria-hidden="true">
                  <path
                    d="M4 6l4 4 4-4"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
              <button
                type="button"
                className="pk-pe-btn pk-pe-btn--x"
                aria-label={`Delete ${labelText || "level"}`}
                disabled={!canDeleteLevel(index)}
                onClick={() => deleteLevel(index)}
              >
                <svg width="11" height="11" viewBox="0 0 16 16" aria-hidden="true">
                  <path
                    d="M4 4l8 8M12 4l-8 8"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </div>
            {prioError?.id === level.id && (
              <p className="pk-pe-err" role="alert">
                {prioError.message}
              </p>
            )}
          </div>
        );
      })}
      <div className="pk-pe-foot">
        <button
          type="button"
          className="pk-pe-btn pk-pe-add"
          onClick={addLevel}
          disabled={draftLevels.length >= PRIORITY_MAX_LEVELS}
        >
          + level
        </button>
        <button type="button" className="pk-pe-btn pk-pe-reset" onClick={resetLevels}>
          Reset
        </button>
      </div>
      {saveError && (
        <p className="pk-pe-err" role="alert">
          {saveError}
        </p>
      )}
    </div>
  );
}
