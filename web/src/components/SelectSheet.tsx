import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";

/**
 * SelectSheet — frosted-glass dropdown (single + multi, searchable, creatable).
 *
 * Import:
 *   import { SelectSheet, type SelectSheetOption } from "./components/SelectSheet";
 *
 * Props (SelectSheetProps — a discriminated union on `mode`):
 *
 *   options    { id: string; label: string }[]   choices shown in the sheet
 *   mode       "single" | "multi"                how many values may be held
 *   value      string          when mode="single"   ("": empty)
 *              string[]        when mode="multi"    ([]: empty)
 *   onChange   (next: string) => void       when mode="single"
 *              (next: string[]) => void     when mode="multi"
 *   creatable? boolean         when true and the typed text matches no option
 *                              label, a "Create …" row is offered. Creating
 *                              emits the raw typed text as the value (single)
 *                              or appends it to the array (multi) — append it
 *                              to `options` yourself to persist it. Because the
 *                              emitted value is the text itself, an unknown
 *                              value already renders as its own label.
 *   placeholder? string        placeholder shown while nothing is selected
 *   disabled?  boolean         trigger is inert, sheet never opens
 *   clearable? boolean         shows an × button while a value is set; emits
 *                              "" (single) / [] (multi)
 *   className? string          appended to the root; use "ss-auto" for a
 *                              content-width (inline) control instead of the
 *                              default 100% width
 *   aria-label? string         field caption. The current selection is appended
 *                              ("Status: In Review") so assistive tech reads
 *                              label + value. Without it, the visible content
 *                              becomes the accessible name.
 *
 * Behaviour: button trigger → portalled, fixed-positioned sheet (flips upward
 * when the viewport is short, re-measured on resize and on any scroll so it
 * stays glued to its trigger), closes on Escape / outside click, arrow keys
 * move the highlight, Enter selects, Escape closes (and never leaks to a host
 * modal), focus returns to the trigger. Multi mode is ADDITIVE and stays open:
 * a tap adds an unselected option, a tap on a selected option removes only that
 * one (so tapping the sole selection clears the list) — see toggleSelection().
 * Single mode replaces the value and closes. ARIA: listbox/option + combobox
 * with aria-expanded / aria-activedescendant. No emoji, inline SVG only.
 */
export type SelectSheetOption = { id: string; label: string };

type SelectSheetLimit = {
  /** Maximum number of selected ids (multi mode). */
  max?: number;
  /** Maximum characters for a newly typed option. */
  maxLength?: number;
  /** Explicit message when `max` is reached. */
  maxMessage?: string;
  /** Explicit message when `maxLength` is exceeded. */
  maxLengthMessage?: string;
};

type SelectSheetBaseProps = {
  options: SelectSheetOption[];
  creatable?: boolean;
  placeholder?: string;
  disabled?: boolean;
  clearable?: boolean;
  className?: string;
  "aria-label"?: string;
  /**
   * Paint each row/trigger dot with the caller's own colour (lane, priority or
   * tag identity). Returning undefined falls back to the stable option tone.
   */
  dotColour?: (id: string) => string | undefined;
  /**
   * Multi mode only: wrap every selected chip instead of showing two plus a
   * "+N" token. The trigger caps its own height so a long list cannot stretch it.
   */
  chipWrap?: boolean;
  /**
   * Multi mode only: render a remove affordance on each chip. It is a pointer
   * shortcut; the sheet row stays the keyboard path.
   */
  onRemoveChip?: (id: string) => void;
  /** Caps for creatable multi pickers, surfaced as inline errors, never silently. */
  limit?: SelectSheetLimit;
};

export type SelectSheetProps =
  | (SelectSheetBaseProps & {
      mode: "single";
      value: string;
      onChange: (value: string) => void;
    })
  | (SelectSheetBaseProps & {
      mode: "multi";
      value: string[];
      onChange: (value: string[]) => void;
    });

/** Cyan / teal / amber marker tone, stable for a given option id. */
const TONES = ["#0ea5e9", "#14b8a6", "#f59e0b"] as const;

export function optionTone(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return TONES[hash % TONES.length];
}

/**
 * Multi-mode toggle: an absent id is added, a present id removes only itself
 * (so re-tapping the sole selection empties the list — the intended "clear").
 * Pure and order-preserving, so every multi dial (assigned, tags, filters)
 * shares exactly one rule.
 */
export function toggleSelection(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
}

type Row = { kind: "option"; option: SelectSheetOption } | { kind: "create"; label: string };

const SELECT_SHEET_CSS = `
.ss-root { position: relative; display: block; width: 100%; }
.ss-root *, .ss-root *::before, .ss-root *::after { box-sizing: border-box; }
.ss-root.ss-auto { width: auto; min-width: 168px; }

.ss-trigger {
  -webkit-appearance: none; appearance: none;
  box-sizing: border-box;
  display: flex; align-items: center; gap: 8px;
  width: 100%; min-height: 42px;
  padding: 8px 11px;
  background: linear-gradient(180deg, #ffffff 0%, #f7fafd 100%);
  border: 1px solid #d7e1ec;
  border-radius: 10px;
  color: #0e1b28;
  font-family: inherit; font-size: 13px;
  text-align: left; cursor: pointer;
  box-shadow: inset 0 1px 2px rgba(15, 23, 42, 0.04), 0 1px 2px rgba(15, 23, 42, 0.05);
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}
.ss-trigger:hover:not(:disabled) { border-color: rgba(14, 165, 233, 0.45); }
.ss-trigger:focus-visible,
.ss-trigger:focus {
  outline: none;
  border-color: rgba(14, 165, 233, 0.75);
  box-shadow: inset 0 1px 2px rgba(15, 23, 42, 0.04), 0 0 0 3px rgba(14, 165, 233, 0.18);
}
.ss-trigger:disabled { opacity: 0.55; cursor: default; }

.ss-value {
  flex: 1 1 auto; min-width: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-family: var(--frost-mono, ui-monospace, "SF Mono", "Cascadia Code", Menlo, monospace);
  font-size: 11px; font-weight: 600;
  letter-spacing: 0.09em; text-transform: uppercase;
  color: #0e1b28;
}
.ss-value.ss-placeholder { color: rgba(15, 23, 42, 0.40); font-weight: 500; }
.ss-chips { display: flex; align-items: center; gap: 5px; flex-wrap: nowrap; }
.ss-chips.ss-wrap { flex-wrap: wrap; row-gap: 4px; max-height: 76px; overflow-y: auto; }
.ss-value.ss-chips.ss-wrap { white-space: normal; }
.ss-chip {
  display: inline-flex; align-items: center; gap: 5px;
  min-width: 0; max-width: 150px;
  padding: 3px 7px;
  border: 1px solid rgba(14, 165, 233, 0.30);
  border-radius: 999px;
  background: rgba(14, 165, 233, 0.10);
  color: #0369a1;
}
.ss-chip-t { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ss-chip-x {
  flex: none; width: 14px; height: 14px; margin: 0 -4px 0 1px;
  display: grid; place-items: center; padding: 0;
  border-radius: 3px; background: transparent; color: #0369a1;
  opacity: 0.72; cursor: pointer;
}
.ss-chip-x:hover { opacity: 1; background: rgba(14, 165, 233, 0.18); }
.ss-err {
  margin: 0; padding: 7px 10px;
  border-top: 1px solid rgba(225, 29, 72, 0.22);
  background: rgba(225, 29, 72, 0.06);
  color: #b42318; font-size: 11px; line-height: 1.45;
}
.ss-more {
  flex: none;
  font-family: var(--frost-mono, ui-monospace, "SF Mono", "Cascadia Code", Menlo, monospace);
  font-size: 9.5px; font-weight: 700; letter-spacing: 0.08em;
  color: rgba(15, 23, 42, 0.50);
}
.ss-caret { flex: none; margin-left: auto; color: rgba(15, 23, 42, 0.45); transition: transform 0.15s ease, color 0.15s ease; }
.ss-trigger:hover .ss-caret { color: #0ea5e9; }
.ss-trigger[aria-expanded="true"] .ss-caret { transform: rotate(180deg); color: #0ea5e9; }

.ss-has-clear .ss-value { margin-right: 30px; }
.ss-clear {
  position: absolute; top: 50%; right: 32px;
  transform: translateY(-50%);
  z-index: 2;
  width: 22px; height: 22px;
  display: grid; place-items: center;
  padding: 0;
  border: none; border-radius: 6px;
  background: transparent; color: #64748b;
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease;
}
.ss-clear:hover { background: rgba(14, 165, 233, 0.14); color: #0369a1; }
.ss-clear:focus-visible { outline: none; box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.20); }

/* Phones: thumb-sized targets. Rows get a 44px floor, and the clear button
   keeps its small visual size while its hit area grows to 44px. */
@media (max-width: 760px) {
  .ss-trigger { min-height: 44px; }
  .ss-row { min-height: 44px; }
  .ss-clear { width: 30px; height: 30px; right: 30px; }
  .ss-clear::after {
    content: "";
    position: absolute;
    inset: -7px;
    border-radius: 8px;
  }
}

.ss-sheet {
  /* portalled to <body>: coords come from inline fixed-position styles */
  position: fixed; z-index: 1000;
  box-sizing: border-box;
  display: flex; flex-direction: column;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.94) 0%, rgba(247, 250, 253, 0.88) 100%);
  -webkit-backdrop-filter: blur(18px) saturate(150%);
  backdrop-filter: blur(18px) saturate(150%);
  border: 1px solid #d7e1ec;
  border-radius: 10px;
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.85),
    0 18px 38px -22px rgba(15, 23, 42, 0.40),
    0 6px 18px -12px rgba(15, 23, 42, 0.22);
  overflow: hidden;
  animation: ss-in 0.12s ease-out;
}
.ss-sheet.ss-up { animation-name: ss-in-up; }
@keyframes ss-in { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: none; } }
@keyframes ss-in-up { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }

.ss-search {
  display: flex; align-items: center; gap: 7px;
  padding: 8px 10px;
  border-bottom: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(255, 255, 255, 0.55);
}
.ss-search-ic { flex: none; color: rgba(15, 23, 42, 0.40); }
.ss-input {
  flex: 1 1 auto; min-width: 0;
  padding: 0; border: none; background: transparent;
  outline: none;
  color: #0e1b28;
  font-family: inherit; font-size: 12.5px;
}
.ss-input::placeholder {
  font-family: var(--frost-mono, ui-monospace, "SF Mono", "Cascadia Code", Menlo, monospace);
  font-size: 10px; letter-spacing: 0.1em; text-transform: uppercase;
  color: rgba(15, 23, 42, 0.38);
}

.ss-list {
  flex: 1 1 auto; min-height: 0;
  display: flex; flex-direction: column; gap: 2px;
  padding: 5px;
  overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: rgba(14, 165, 233, 0.45) transparent;
}
.ss-list::-webkit-scrollbar { width: 8px; }
.ss-list::-webkit-scrollbar-thumb { background: rgba(14, 165, 233, 0.45); border-radius: 8px; }
.ss-list::-webkit-scrollbar-track { background: transparent; }

.ss-row {
  display: flex; align-items: center; gap: 8px;
  width: 100%; padding: 7px 8px;
  border: 1px solid transparent; border-radius: 7px;
  background: transparent;
  color: rgba(15, 23, 42, 0.74);
  font-family: var(--frost-mono, ui-monospace, "SF Mono", "Cascadia Code", Menlo, monospace);
  font-size: 10px; font-weight: 600;
  letter-spacing: 0.1em; text-transform: uppercase;
  text-align: left; cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}
.ss-row:hover,
.ss-row.is-active {
  background: rgba(14, 165, 233, 0.12);
  border-color: rgba(14, 165, 233, 0.32);
  color: #0369a1;
}
.ss-row.is-selected { color: #0e1b28; }
.ss-row.is-selected.is-active,
.ss-row.is-selected:hover { color: #0369a1; }
.ss-row.ss-create {
  color: #0369a1;
  border-style: dashed;
  border-color: rgba(14, 165, 233, 0.38);
  background: rgba(14, 165, 233, 0.06);
}
.ss-row.ss-create:hover,
.ss-row.ss-create.is-active { background: rgba(14, 165, 233, 0.14); }
.ss-row-t { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ss-dot { flex: none; width: 7px; height: 7px; border-radius: 2px; box-shadow: 0 0 0 2px rgba(255, 255, 255, 0.72); }
.ss-check { flex: none; color: #0ea5e9; }
.ss-empty {
  padding: 11px 8px;
  color: rgba(15, 23, 42, 0.45);
  font-family: var(--frost-mono, ui-monospace, "SF Mono", "Cascadia Code", Menlo, monospace);
  font-size: 10px; letter-spacing: 0.1em; text-transform: uppercase;
  text-align: center;
}

.ss-foot {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 6px 10px;
  border-top: 1px solid rgba(15, 23, 42, 0.08);
  background: rgba(255, 255, 255, 0.45);
  color: rgba(15, 23, 42, 0.42);
  font-family: var(--frost-mono, ui-monospace, "SF Mono", "Cascadia Code", Menlo, monospace);
  font-size: 9px; letter-spacing: 0.12em; text-transform: uppercase;
}

@media (prefers-reduced-motion: reduce) {
  .ss-sheet { animation: none; }
}
`;

/**
 * The stylesheet is shared by every instance (the table mounts six or more), so
 * it is injected into <head> exactly once instead of once per instance. The
 * `data-selectsheet-css` marker doubles as the guard, which keeps this safe
 * under strict-mode double-mounts and HMR re-evaluation, and it is never
 * removed again because other instances still depend on it.
 */
export function ensureSelectSheetCss(): void {
  if (typeof document === "undefined") return;
  if (document.head.querySelector("style[data-selectsheet-css]")) return;
  const style = document.createElement("style");
  style.setAttribute("data-selectsheet-css", "");
  style.textContent = SELECT_SHEET_CSS;
  document.head.appendChild(style);
}

ensureSelectSheetCss();

/** Fixed-position box for the portalled sheet, measured from the trigger. */
type SheetPlacement = {
  up: boolean;
  left: number;
  width: number;
  top: number;
  bottom: number;
  maxH: number;
  maxW: number;
};

const INITIAL_PLACEMENT: SheetPlacement = {
  up: false,
  left: 0,
  width: 0,
  top: 0,
  bottom: 0,
  maxH: 320,
  maxW: 360,
};

export function SelectSheet(props: SelectSheetProps) {
  const {
    options,
    mode,
    creatable = false,
    placeholder = "Select…",
    disabled = false,
    clearable = false,
    className = "",
    "aria-label": ariaLabel,
    dotColour,
    chipWrap = false,
    onRemoveChip,
    limit,
  } = props;

  // The discriminated union is erased here; `mode` decides which shape is
  // emitted, so a single `(next: string | string[]) => void` view is sound.
  const value = props.value;
  const emit = props.onChange as (next: string | string[]) => void;
  const isMulti = mode === "multi";

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [placement, setPlacement] = useState<SheetPlacement>(INITIAL_PLACEMENT);
  /**
   * A tap on an unselected row while the cap is already reached is refused with
   * the same inline reason as a typed create. Without this, tapping through a
   * long existing list could exceed `limit.max` and the server would silently
   * truncate on save, which is the one thing the cap must never do.
   */
  const [capHit, setCapHit] = useState(false);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Array<HTMLDivElement | null>>([]);

  const listId = useId();

  const selectedIds = useMemo<string[]>(() => {
    if (Array.isArray(value)) return value;
    return value ? [value] : [];
  }, [value]);

  /**
   * Multi mode is ADDITIVE: each tap toggles exactly one option and the sheet
   * stays open, so the base for the next tap has to be what the user already
   * picked. Parents save asynchronously (CardPeek PATCHes every change), so for
   * the beat between a tap and the echoed prop the previous array was still on
   * screen as the base: picking a second person replaced the first and
   * re-tapping the selected one looked like it wiped the list. `pending` holds
   * the selection this sheet has emitted until the prop catches up; the effect
   * drops it whenever `value` changes at all, so a rejected save falls straight
   * back to the parent's truth. Single mode never sets it.
   */
  const selectedKey = selectedIds.join("\u0001");
  const [pending, setPending] = useState<string[] | null>(null);
  useEffect(() => {
    setPending(null);
  }, [selectedKey]);
  /** what the sheet shows and toggles against right now */
  const activeIds = isMulti && pending ? pending : selectedIds;

  const trimmed = query.trim();
  const lower = trimmed.toLowerCase();
  const filtered = useMemo(
    () => (lower ? options.filter((o) => o.label.toLowerCase().includes(lower)) : options),
    [options, lower],
  );
  const exactExists =
    trimmed.length > 0 && options.some((o) => o.label.trim().toLowerCase() === lower);

  // Caps are explicit: a typed value over the limit replaces the create row
  // with the reason, so nothing is silently truncated or dropped.
  const overMax = limit?.max !== undefined && activeIds.length >= limit.max;
  const tooLong = limit?.maxLength !== undefined && trimmed.length > limit.maxLength;
  const showCreate = creatable && trimmed.length > 0 && !exactExists && !overMax && !tooLong;
  const limitError = tooLong
    ? limit?.maxLengthMessage ?? "That value is too long."
    : capHit || (overMax && trimmed.length > 0 && !exactExists)
      ? limit?.maxMessage ?? "No more values can be added."
      : null;

  const rows = useMemo<Row[]>(() => {
    const list: Row[] = filtered.map((option) => ({ kind: "option" as const, option }));
    if (showCreate) list.push({ kind: "create" as const, label: trimmed });
    return list;
  }, [filtered, showCreate, trimmed]);

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    setQuery("");
    setPending(null);
    setCapHit(false);
    if (refocus) triggerRef.current?.focus();
  }, []);

  /**
   * Measure the trigger and pin the portalled sheet to it: same left edge and
   * width, six pixels below (or above when there is no room below and more room
   * above). Runs on open, on window resize and on any scroll in capture phase,
   * so scrolling an inner container such as .kb-sheet-scroll keeps it anchored.
   */
  const positionSheet = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - 14;
    const above = rect.top - 14;
    const up = below < 200 && above > below;
    const maxW = Math.max(200, Math.min(360, window.innerWidth - rect.left - 14));
    const width = Math.max(120, Math.min(rect.width, window.innerWidth - 16));
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    setPlacement({
      up,
      left,
      width,
      top: rect.bottom + 6,
      bottom: window.innerHeight - rect.top + 6,
      maxH: Math.max(170, Math.min(340, up ? above : below)),
      maxW,
    });
  }, []);

  const openSheet = useCallback(
    (startActive: number) => {
      if (disabled) return;
      positionSheet();
      setQuery("");
      setActive(Math.max(0, startActive));
      setCapHit(false);
      setOpen(true);
    },
    [disabled, positionSheet],
  );

  // Escape (capture, so a host modal listening on window never sees it) and
  // outside click (capture, so stopPropagation below us cannot strand the sheet).
  // The sheet lives in a portal on <body>, outside rootRef, so clicks inside it
  // must be recognised by its own ref.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    };
    const onDocClick = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && (rootRef.current?.contains(target) || sheetRef.current?.contains(target))) {
        return;
      }
      close(false);
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("click", onDocClick, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("click", onDocClick, true);
    };
  }, [open, close]);

  // Re-anchor while open: after the first paint, on resize and on any scroll
  // (capture phase reaches scrolls inside inner containers, which do not bubble).
  useEffect(() => {
    if (!open) return;
    positionSheet();
    const onReflow = () => positionSheet();
    window.addEventListener("resize", onReflow);
    window.addEventListener("scroll", onReflow, true);
    return () => {
      window.removeEventListener("resize", onReflow);
      window.removeEventListener("scroll", onReflow, true);
    };
  }, [open, positionSheet]);

  useEffect(() => {
    if (!open) return;
    inputRef.current?.focus();
  }, [open]);

  // Keep the highlighted row inside the list without scrolling the page/modal.
  useEffect(() => {
    if (!open) return;
    const list = listRef.current;
    const row = rowRefs.current[active];
    if (!list || !row) return;
    const top = row.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, [open, active]);

  // Clamp the highlight when the row list shrinks underneath it.
  useEffect(() => {
    setActive((current) => (current > 0 && current >= rows.length ? Math.max(rows.length - 1, 0) : current));
  }, [rows.length]);

  const commit = (row: Row | undefined) => {
    if (!row) return;
    if (row.kind === "option") {
      const id = row.option.id;
      if (isMulti) {
        // A cap applies to the collection, not only to typing: refuse to add
        // past it and say why, so the sheet can never grow past what the
        // server will store.
        if (
          !activeIds.includes(id) &&
          limit?.max !== undefined &&
          activeIds.length >= limit.max
        ) {
          setCapHit(true);
          return;
        }
        setCapHit(false);
        // additive: add when absent, remove only that id when present, and stay
        // open so the next tap builds on this one
        const next = toggleSelection(activeIds, id);
        setPending(next);
        emit(next);
      } else {
        emit(id);
        close(true);
      }
      return;
    }
    const label = row.label.trim();
    if (!label) return;
    if (isMulti) {
      // Case-insensitive: selecting "Urgent" then creating "urgent" must not
      // produce two chips that every other surface treats as one tag.
      if (!activeIds.some((id) => id.toLowerCase() === label.trim().toLowerCase())) {
        const next = [...activeIds, label];
        setCapHit(false);
        setPending(next);
        emit(next);
      }
      setQuery("");
      setActive(0);
    } else {
      emit(label);
      close(true);
    }
  };

  const onSheetKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const last = Math.max(rows.length - 1, 0);
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setActive((a) => Math.min(a + 1, last));
        break;
      case "ArrowUp":
        event.preventDefault();
        setActive((a) => Math.max(a - 1, 0));
        break;
      case "Home":
        event.preventDefault();
        setActive(0);
        break;
      case "End":
        event.preventDefault();
        setActive(last);
        break;
      case "Enter":
        event.preventDefault();
        commit(rows[active]);
        break;
      case "Tab":
        event.preventDefault();
        close(true);
        break;
      default:
        break;
    }
  };

  const onTriggerClick = () => {
    if (disabled) return;
    if (open) close(false);
    else openSheet(0);
  };

  const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      openSheet(0);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      openSheet(Math.max(options.length - 1, 0));
    }
  };

  const labels = activeIds.map((id) => options.find((o) => o.id === id)?.label ?? id);
  const currentText = labels.join(", ");
  const hasValue = activeIds.length > 0;
  const showClear = clearable && hasValue && !disabled;
  const triggerAria = ariaLabel ? (currentText ? `${ariaLabel}: ${currentText}` : ariaLabel) : undefined;

  return (
    <div
      ref={rootRef}
      className={`ss-root${showClear ? " ss-has-clear" : ""}${className ? ` ${className}` : ""}`}
    >
      <button
        type="button"
        ref={triggerRef}
        className="ss-trigger"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={triggerAria}
        onClick={onTriggerClick}
        onKeyDown={onTriggerKeyDown}
      >
        {hasValue ? (
          isMulti ? (
            <span className={`ss-value ss-chips${chipWrap ? " ss-wrap" : ""}`}>
              {(chipWrap ? labels : labels.slice(0, 2)).map((label, i) => {
                const id = activeIds[i];
                return (
                  <span key={id} className="ss-chip">
                    <span
                      className="ss-dot"
                      style={{ background: dotColour?.(id) ?? optionTone(id) }}
                    />
                    <span className="ss-chip-t">{label}</span>
                    {chipWrap && onRemoveChip ? (
                      <span
                        className="ss-chip-x"
                        aria-hidden="true"
                        title={"Remove " + label}
                        onClick={(event) => {
                          event.stopPropagation();
                          setCapHit(false);
                          // Keep the sheet's own base in step with the removal,
                          // so the next tap cannot re-add what the x just took
                          // away while the parent's echo is still in flight.
                          setPending((current) =>
                            current ? current.filter((entry) => entry !== id) : current,
                          );
                          onRemoveChip(id);
                        }}
                      >
                        <svg
                          width="10"
                          height="10"
                          viewBox="0 0 12 12"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.6"
                          strokeLinecap="round"
                        >
                          <path d="M3 3l6 6M9 3l-6 6" />
                        </svg>
                      </span>
                    ) : null}
                  </span>
                );
              })}
              {!chipWrap && labels.length > 2 ? (
                <span className="ss-more">+{labels.length - 2}</span>
              ) : null}
            </span>
          ) : (
            <>
              {/* Single-mode trigger dot: only rendered when the caller supplies
                  an identity colour, so every existing dial (which does not)
                  renders exactly as before. Lane and Priority read as themselves
                  at rest, not only inside the sheet. */}
              {dotColour ? (
                <span
                  className="ss-dot"
                  aria-hidden="true"
                  style={{
                    background: dotColour(activeIds[0]) ?? optionTone(activeIds[0]),
                  }}
                />
              ) : null}
              <span className="ss-value">{labels[0]}</span>
            </>
          )
        ) : (
          <span className="ss-value ss-placeholder">{placeholder}</span>
        )}
        <svg
          className="ss-caret"
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M4 6l4 4 4-4" />
        </svg>
      </button>

      {showClear ? (
        <button
          type="button"
          className="ss-clear"
          aria-label="Clear selection"
          onClick={(event) => {
            event.stopPropagation();
            emit(isMulti ? [] : "");
            setPending(null);
            triggerRef.current?.focus();
          }}
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="M3 3l6 6M9 3l-6 6" />
          </svg>
        </button>
      ) : null}

      {open
        ? createPortal(
        <div
          ref={sheetRef}
          className={`ss-sheet${placement.up ? " ss-up" : ""}`}
          style={{
            left: placement.left,
            width: placement.width,
            top: placement.up ? undefined : placement.top,
            bottom: placement.up ? placement.bottom : undefined,
            maxHeight: placement.maxH,
            maxWidth: placement.maxW,
          }}
          onKeyDown={onSheetKeyDown}
        >
          <div className="ss-search">
            <svg
              className="ss-search-ic"
              width="13"
              height="13"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <circle cx="7" cy="7" r="4.2" />
              <path d="M10.2 10.2L13.5 13.5" />
            </svg>
            <input
              ref={inputRef}
              className="ss-input"
              type="text"
              role="combobox"
              aria-expanded
              aria-controls={listId}
              aria-activedescendant={rows.length > 0 ? `${listId}-o${active}` : undefined}
              aria-autocomplete="list"
              aria-label={creatable ? "Search or add an option" : "Search options"}
              placeholder={creatable ? "Search or add…" : "Search…"}
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
            />
          </div>

          <div className="ss-list" id={listId} role="listbox" aria-label="Options" ref={listRef}>
            {rows.length === 0 ? (
              <div className="ss-empty">{lower ? "No matches" : "No options yet"}</div>
            ) : (
              rows.map((row, i) =>
                row.kind === "create" ? (
                  <div
                    key="__create__"
                    id={`${listId}-o${i}`}
                    role="option"
                    aria-selected={false}
                    className={`ss-row ss-create${i === active ? " is-active" : ""}`}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => commit(row)}
                  >
                    <svg
                      width="9"
                      height="9"
                      viewBox="0 0 12 12"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      aria-hidden="true"
                    >
                      <path d="M6 1.5v9M1.5 6h9" />
                    </svg>
                    <span className="ss-row-t">Create “{row.label}”</span>
                  </div>
                ) : (
                  <div
                    key={row.option.id}
                    id={`${listId}-o${i}`}
                    role="option"
                    aria-selected={activeIds.includes(row.option.id)}
                    className={`ss-row${i === active ? " is-active" : ""}${
                      activeIds.includes(row.option.id) ? " is-selected" : ""
                    }`}
                    ref={(el) => {
                      rowRefs.current[i] = el;
                    }}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => commit(row)}
                  >
                    <span
                      className="ss-dot"
                      style={{
                        background: dotColour?.(row.option.id) ?? optionTone(row.option.id),
                      }}
                      aria-hidden="true"
                    />
                    <span className="ss-row-t">{row.option.label}</span>
                    {activeIds.includes(row.option.id) ? (
                      <svg
                        className="ss-check"
                        width="11"
                        height="11"
                        viewBox="0 0 12 12"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.7"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M2.4 6.3l2.5 2.5 4.7-5.1" />
                      </svg>
                    ) : null}
                  </div>
                ),
              )
            )}
          </div>

          {limitError ? (
            <p className="ss-err" role="alert">
              {limitError}
            </p>
          ) : null}

          <div className="ss-foot">
            <span>{isMulti ? `${activeIds.length} selected` : "Enter to select"}</span>
            <span>Esc to close</span>
          </div>
        </div>,
        document.body
        )
        : null}
    </div>
  );
}

export default SelectSheet;
