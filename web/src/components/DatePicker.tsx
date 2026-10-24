import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";

/**
 * DatePicker — chip-style date / datetime control with a portalled calendar.
 *
 * Import:
 *   import { DatePicker } from "../components/DatePicker";
 *
 * Value contract
 *   mode="date"      value is a plain calendar date, "YYYY-MM-DD" (an ISO
 *                    timestamp is tolerated and truncated to its date part).
 *                    onChange emits "YYYY-MM-DD" — no timezone, because a
 *                    calendar date is not an instant.
 *   mode="datetime"  value is an ISO instant; onChange emits an ISO instant
 *                    built from the picked local day + hh:mm.
 *   null / ""        "not set": the trigger renders the muted "Not set" tag.
 *
 * Why a portal: the control is mounted inside the table's scrolling sheet and
 * inside the filter popover, both of which clip absolutely-positioned panels.
 * The sheet is therefore fixed-positioned on document.body (z-index 1000),
 * measured from the trigger, clamped to an 8px viewport gutter, and re-anchored
 * on resize plus every scroll in the capture phase.
 *
 * Aesthetics: frost/ice only (--frost-* / --kb-*), mono small-caps labels,
 * inline SVG, no emoji. Visual language matches SelectSheet.
 */
export type DatePickerMode = "date" | "datetime";

export type DatePickerProps = {
  value: string | null | undefined;
  onChange: (next: string | null) => void;
  mode?: DatePickerMode;
  placeholder?: string;
  clearable?: boolean;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
};

const MONTHS = [
  "JAN", "FEB", "MAR", "APR", "MAY", "JUN",
  "JUL", "AUG", "SEP", "OCT", "NOV", "DEC",
];
const DOW = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];

const pad = (n: number) => String(n).padStart(2, "0");

/** "YYYY-MM-DD" for a local calendar date. */
function keyOf(year: number, month: number, day: number): string {
  return `${year}-${pad(month + 1)}-${pad(day)}`;
}

function keyToDate(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1, 0, 0, 0, 0);
}

function addDays(key: string, days: number): string {
  const d = keyToDate(key);
  d.setDate(d.getDate() + days);
  return keyOf(d.getFullYear(), d.getMonth(), d.getDate());
}

/** Today as a "YYYY-MM-DD" key. */
function todayKey(): string {
  const d = new Date();
  return keyOf(d.getFullYear(), d.getMonth(), d.getDate());
}

type Sel = { key: string; hh: number; mm: number };

function parseValue(value: string | null | undefined, mode: DatePickerMode): Sel | null {
  if (!value) return null;
  if (mode === "date") {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
    if (!m) return null;
    return { key: `${m[1]}-${m[2]}-${m[3]}`, hh: 9, mm: 0 };
  }
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return { key: keyOf(d.getFullYear(), d.getMonth(), d.getDate()), hh: d.getHours(), mm: d.getMinutes() };
}

/** "02 NOV 2026" / "02 NOV 2026 · 09:30". */
function displayText(sel: Sel, mode: DatePickerMode): string {
  const [y, m, d] = sel.key.split("-").map(Number);
  const date = `${pad(d)} ${MONTHS[(m ?? 1) - 1]} ${y}`;
  return mode === "datetime" ? `${date} · ${pad(sel.hh)}:${pad(sel.mm)}` : date;
}

const DAYPICKER_CSS = `
.dp-root {
  position: relative; display: block; width: 100%;
  --dp-ice: var(--frost-ice, #0ea5e9);
  --dp-ice-deep: var(--frost-ice-deep, #0369a1);
  --dp-ink: var(--frost-ink, #0f172a);
  --dp-ink-3: var(--frost-ink-3, rgba(15, 23, 42, 0.45));
  --dp-hair: var(--frost-hair, rgba(15, 23, 42, 0.10));
  --dp-mono: var(--frost-mono, ui-monospace, "SFMono-Regular", "SF Mono", Menlo, Consolas, monospace);
}
.dp-root *, .dp-root *::before, .dp-root *::after { box-sizing: border-box; }
.dp-root.dp-inline { display: inline-block; width: auto; }

.dp-trigger {
  -webkit-appearance: none; appearance: none;
  box-sizing: border-box;
  display: flex; align-items: center; gap: 7px;
  width: 100%; min-width: 0; min-height: 30px;
  padding: 4px 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--dp-ink);
  font: inherit; text-align: left;
  cursor: pointer;
  transition: border-color 0.16s ease, background 0.16s ease, box-shadow 0.16s ease;
}
.dp-trigger:hover:not(:disabled) { border-color: var(--dp-hair); background: #fff; }
.dp-trigger:focus-visible {
  outline: none;
  border-color: rgba(14, 165, 233, 0.55);
  background: #fff;
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.14);
}
.dp-trigger:disabled { opacity: 0.55; cursor: default; }

.dp-value {
  flex: 1 1 auto; min-width: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-family: var(--dp-mono);
  font-size: 10.5px; font-weight: 600;
  letter-spacing: 0.07em; text-transform: uppercase;
  font-variant-numeric: tabular-nums;
  color: var(--dp-ink);
}
/* the deliberate muted tag: empty is a state, not a broken input */
.dp-notset {
  flex: 0 1 auto; min-width: 0;
  display: inline-flex; align-items: center;
  padding: 1px 6px;
  border: 1px dashed var(--dp-hair);
  border-radius: 4px;
  background: var(--frost-panel-3, #eef3f9);
  font-family: var(--dp-mono);
  font-size: 9px; font-weight: 600;
  letter-spacing: 0.13em; text-transform: uppercase;
  color: var(--dp-ink-3);
  white-space: nowrap;
}
.dp-caret { flex: none; margin-left: auto; color: rgba(15, 23, 42, 0.42); transition: transform 0.15s ease, color 0.15s ease; }
.dp-trigger:hover .dp-caret { color: var(--dp-ice); }
.dp-trigger[aria-expanded="true"] .dp-caret { transform: rotate(180deg); color: var(--dp-ice); }

/* ---------- portalled sheet ---------- */
.dp-sheet {
  position: fixed; z-index: 1000;
  box-sizing: border-box;
  display: flex; flex-direction: column;
  width: 300px;
  padding: 9px;
  border: 1px solid #d7e1ec;
  border-radius: 10px;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.95) 0%, rgba(247, 250, 253, 0.90) 100%);
  -webkit-backdrop-filter: blur(18px) saturate(150%);
  backdrop-filter: blur(18px) saturate(150%);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.85),
    0 18px 38px -22px rgba(15, 23, 42, 0.40),
    0 6px 18px -12px rgba(15, 23, 42, 0.22);
  overflow: hidden;
  animation: dp-in 0.12s ease-out;
}
.dp-sheet.dp-up { animation-name: dp-in-up; }
@keyframes dp-in { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: none; } }
@keyframes dp-in-up { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }

.dp-head { display: flex; align-items: center; gap: 4px; padding: 0 1px 7px; }
.dp-month {
  flex: 1 1 auto; text-align: center;
  font-family: var(--dp-mono);
  font-size: 10px; font-weight: 700;
  letter-spacing: 0.16em; text-transform: uppercase;
  color: #33475c;
  font-variant-numeric: tabular-nums;
}
.dp-nav {
  -webkit-appearance: none; appearance: none;
  flex: none; width: 24px; height: 24px;
  display: grid; place-items: center;
  padding: 0;
  border: 1px solid transparent; border-radius: 5px;
  background: transparent; color: #5f748a;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}
.dp-nav:hover { border-color: rgba(14, 165, 233, 0.32); background: rgba(14, 165, 233, 0.10); color: var(--dp-ice-deep); }
.dp-nav:focus-visible { outline: none; box-shadow: 0 0 0 2px rgba(14, 165, 233, 0.30); }

.dp-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }

.dp-dow { display: grid; grid-template-columns: repeat(7, 1fr); gap: 2px; margin-bottom: 3px; }
.dp-dow span {
  text-align: center;
  font-family: var(--dp-mono);
  font-size: 8.5px; font-weight: 600;
  letter-spacing: 0.1em; text-transform: uppercase;
  color: rgba(15, 23, 42, 0.38);
  padding: 2px 0;
}

.dp-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 2px; }
.dp-blank { height: 30px; }
.dp-day {
  -webkit-appearance: none; appearance: none;
  position: relative;
  height: 30px; padding: 0;
  border: 1px solid transparent; border-radius: 6px;
  background: transparent;
  color: #33475c;
  font-family: var(--dp-mono);
  font-size: 10.5px; font-weight: 600;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: background 0.1s ease, border-color 0.1s ease, color 0.1s ease;
}
.dp-day:hover { background: rgba(14, 165, 233, 0.12); border-color: rgba(14, 165, 233, 0.30); color: var(--dp-ice-deep); }
.dp-day:focus-visible { outline: none; border-color: rgba(14, 165, 233, 0.65); box-shadow: 0 0 0 2px rgba(14, 165, 233, 0.22); }
.dp-day.is-today { color: var(--dp-ice-deep); }
.dp-day.is-today::after {
  content: ""; position: absolute; left: 50%; bottom: 3px;
  width: 3px; height: 3px; margin-left: -1.5px;
  border-radius: 50%; background: var(--dp-ice);
}
.dp-day.is-sel {
  background: rgba(14, 165, 233, 0.14);
  border-color: rgba(14, 165, 233, 0.55);
  color: var(--dp-ice-deep);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.7);
}
.dp-day.is-sel.is-today::after { background: var(--dp-ice-deep); }

.dp-time {
  display: flex; align-items: center; gap: 6px;
  margin-top: 8px; padding-top: 7px;
  border-top: 1px solid rgba(15, 23, 42, 0.08);
}
.dp-time-label {
  font-family: var(--dp-mono);
  font-size: 8.5px; font-weight: 600;
  letter-spacing: 0.14em; text-transform: uppercase;
  color: rgba(15, 23, 42, 0.42);
}
.dp-step { display: flex; align-items: stretch; border: 1px solid #d7e1ec; border-radius: 6px; overflow: hidden; background: #fff; }
.dp-step-btn {
  -webkit-appearance: none; appearance: none;
  width: 17px; padding: 0;
  border: none; background: transparent; color: #5f748a;
  cursor: pointer; display: grid; place-items: center;
}
.dp-step-btn:hover { background: rgba(14, 165, 233, 0.12); color: var(--dp-ice-deep); }
.dp-step-btn:focus-visible { outline: none; box-shadow: inset 0 0 0 2px rgba(14, 165, 233, 0.35); }
.dp-step-val {
  min-width: 24px; padding: 3px 0;
  text-align: center;
  font-family: var(--dp-mono);
  font-size: 10.5px; font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--dp-ink);
}
.dp-colon { font-family: var(--dp-mono); font-size: 10px; color: rgba(15, 23, 42, 0.42); }
.dp-now {
  -webkit-appearance: none; appearance: none;
  margin-left: auto;
  padding: 3px 8px;
  border: 1px solid #d7e1ec; border-radius: 999px;
  background: rgba(255, 255, 255, 0.6);
  font-family: var(--dp-mono);
  font-size: 8.5px; font-weight: 600;
  letter-spacing: 0.1em; text-transform: uppercase;
  color: #33475c; cursor: pointer;
}
.dp-now:hover { border-color: rgba(14, 165, 233, 0.40); background: rgba(14, 165, 233, 0.10); color: var(--dp-ice-deep); }

.dp-foot {
  display: flex; align-items: center; gap: 8px;
  margin-top: 8px; padding-top: 7px;
  border-top: 1px solid rgba(15, 23, 42, 0.08);
}
.dp-foot-left { flex: 1 1 auto; min-width: 0; }
.dp-act {
  -webkit-appearance: none; appearance: none;
  padding: 4px 9px;
  border: 1px solid #d7e1ec; border-radius: 6px;
  background: rgba(255, 255, 255, 0.7);
  font-family: var(--dp-mono);
  font-size: 9px; font-weight: 600;
  letter-spacing: 0.1em; text-transform: uppercase;
  color: #33475c; cursor: pointer;
  transition: border-color 0.12s ease, background 0.12s ease, color 0.12s ease;
}
.dp-act:hover { border-color: rgba(14, 165, 233, 0.40); background: rgba(14, 165, 233, 0.10); color: var(--dp-ice-deep); }
.dp-act:focus-visible { outline: none; box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.18); }
.dp-act--primary { border-color: rgba(14, 165, 233, 0.45); background: rgba(14, 165, 233, 0.12); color: var(--dp-ice-deep); }
.dp-act--quiet { border-color: transparent; background: transparent; color: rgba(15, 23, 42, 0.45); }
.dp-act--quiet:hover { color: #be123c; border-color: rgba(225, 29, 72, 0.28); background: rgba(225, 29, 72, 0.06); }
.dp-act:disabled { opacity: 0.45; cursor: default; }

@media (prefers-reduced-motion: reduce) { .dp-sheet { animation: none; } }
`;

/** Shared sheet stylesheet, injected once into <head>. */
function ensureDatePickerCss(): void {
  if (typeof document === "undefined") return;
  if (document.head.querySelector("style[data-datepicker-css]")) return;
  const style = document.createElement("style");
  style.setAttribute("data-datepicker-css", "");
  style.textContent = DAYPICKER_CSS;
  document.head.appendChild(style);
}

ensureDatePickerCss();

type Placement = { up: boolean; left: number; width: number; top: number; bottom: number; maxH: number };

const INITIAL: Placement = { up: false, left: 8, width: 300, top: 0, bottom: 0, maxH: 420 };

export function DatePicker({
  value,
  onChange,
  mode = "date",
  placeholder = "Not set",
  clearable = true,
  disabled = false,
  className = "",
  "aria-label": ariaLabel,
}: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const [sel, setSel] = useState<Sel | null>(() => parseValue(value, mode));
  const [cursor, setCursor] = useState<string>(() => parseValue(value, mode)?.key ?? todayKey());
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [placement, setPlacement] = useState<Placement>(INITIAL);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const dayRefs = useRef<Map<string, HTMLButtonElement>>(new Map());

  const labelId = useId();
  const today = todayKey();

  /* keep the working copy in step with the controlled value */
  useEffect(() => {
    const next = parseValue(value, mode);
    setSel(next);
  }, [value, mode]);

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  }, []);

  const positionSheet = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const wantH = mode === "datetime" ? 452 : 396;
    const width = Math.min(316, Math.max(272, window.innerWidth - 16));
    const below = window.innerHeight - rect.bottom - 12;
    const above = rect.top - 12;
    const up = below < 240 && above > below;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    setPlacement({
      up,
      left,
      width,
      top: rect.bottom + 6,
      bottom: window.innerHeight - rect.top + 6,
      maxH: Math.max(240, Math.min(wantH, up ? above : below)),
    });
  }, [mode]);

  // Escape (capture so a host panel never swallows it) + outside click.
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
      if (target && (triggerRef.current?.contains(target) || sheetRef.current?.contains(target))) return;
      close(false);
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("click", onDocClick, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("click", onDocClick, true);
    };
  }, [open, close]);

  // Re-anchor: after paint, on resize, and on any scroll (capture reaches inner scrollers).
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

  // Roving focus: only one day is tabbable, arrows move the real focus.
  useEffect(() => {
    if (!open || !focusKey) return;
    dayRefs.current.get(focusKey)?.focus();
    setFocusKey(null);
  }, [open, focusKey]);

  // Opening hands the keyboard to the sheet (the highlighted day takes focus).
  useEffect(() => {
    if (open) setFocusKey(cursor);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const view = useMemo(() => {
    const d = keyToDate(open ? cursor : sel?.key ?? today);
    return { y: d.getFullYear(), m: d.getMonth() };
  }, [open, cursor, sel?.key, today]);

  const firstDow = (new Date(view.y, view.m, 1).getDay() + 6) % 7; // Monday-first
  const daysInMonth = new Date(view.y, view.m + 1, 0).getDate();
  const blanks = Array.from({ length: firstDow });
  const days = Array.from({ length: daysInMonth }, (_, i) => i + 1);

  const openSheet = () => {
    if (disabled) return;
    const next = parseValue(value, mode);
    setSel(next);
    setCursor(next?.key ?? today);
    positionSheet();
    setOpen(true);
  };

  const emit = (next: Sel | null) => {
    setSel(next);
    if (!next) {
      onChange(null);
      return;
    }
    if (mode === "date") {
      onChange(next.key);
      return;
    }
    const [y, m, d] = next.key.split("-").map(Number);
    onChange(new Date(y, (m ?? 1) - 1, d ?? 1, next.hh, next.mm, 0, 0).toISOString());
  };

  const pickDay = (key: string, closeAfter: boolean) => {
    setCursor(key);
    const next: Sel = { key, hh: sel?.hh ?? 9, mm: sel?.mm ?? 0 };
    emit(next);
    if (closeAfter) close(true);
  };

  const step = (unit: "hh" | "mm", delta: number) => {
    const base: Sel = sel ?? { key: cursor, hh: 9, mm: 0 };
    const next: Sel =
      unit === "hh"
        ? { ...base, hh: (base.hh + delta + 24) % 24 }
        : { ...base, mm: (base.mm + delta + 60) % 60 };
    emit(next);
  };

  const shiftMonth = (delta: number) => {
    const d = new Date(view.y, view.m + delta, 1);
    const y = d.getFullYear();
    const m = d.getMonth();
    setCursor(keyOf(y, m, 1));
  };

  const onSheetKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
    };
    if (event.key in moves) {
      event.preventDefault();
      const next = addDays(cursor, moves[event.key]);
      setCursor(next);
      setFocusKey(next);
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const d = keyToDate(cursor);
      const offset = (d.getDay() + 6) % 7;
      const next = addDays(cursor, event.key === "Home" ? -offset : 6 - offset);
      setCursor(next);
      setFocusKey(next);
      return;
    }
    if (event.key === "PageUp" || event.key === "PageDown") {
      event.preventDefault();
      shiftMonth(event.key === "PageUp" ? -1 : 1);
    }
  };

  const text = sel ? displayText(sel, mode) : "";
  const triggerLabel = ariaLabel ? `${ariaLabel}: ${text || placeholder}` : undefined;

  return (
    <div className={`dp-root${className ? ` ${className}` : ""}`}>
      <button
        type="button"
        ref={triggerRef}
        className="dp-trigger"
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={triggerLabel}
        onClick={() => (open ? close(false) : openSheet())}
      >
        {sel ? <span className="dp-value">{text}</span> : <span className="dp-notset">{placeholder}</span>}
        <svg
          className="dp-caret"
          width="12"
          height="12"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect x="2.2" y="3.4" width="11.6" height="10.2" rx="2" />
          <path d="M2.2 6.6h11.6M5.6 2.2v2.4M10.4 2.2v2.4" />
        </svg>
      </button>

      {open
        ? createPortal(
            <div
              ref={sheetRef}
              className={`dp-sheet${placement.up ? " dp-up" : ""}`}
              style={{
                left: placement.left,
                width: placement.width,
                top: placement.up ? undefined : placement.top,
                bottom: placement.up ? placement.bottom : undefined,
                maxHeight: placement.maxH,
              }}
              role="dialog"
              aria-modal="false"
              aria-labelledby={labelId}
              onKeyDown={onSheetKeyDown}
            >
              <div className="dp-head">
                <button
                  type="button"
                  className="dp-nav"
                  aria-label="Previous month"
                  onClick={() => shiftMonth(-1)}
                >
                  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M7.4 2.6L4 6l3.4 3.4" />
                  </svg>
                </button>
                <span className="dp-month" id={labelId}>
                  {MONTHS[view.m]} {view.y}
                </span>
                <button
                  type="button"
                  className="dp-nav"
                  aria-label="Next month"
                  onClick={() => shiftMonth(1)}
                >
                  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M4.6 2.6L8 6l-3.4 3.4" />
                  </svg>
                </button>
              </div>

              <div className="dp-body">
                <div className="dp-dow" aria-hidden="true">
                  {DOW.map((d) => (
                    <span key={d}>{d}</span>
                  ))}
                </div>
                <div className="dp-grid" role="group" aria-label={mode === "datetime" ? "Pick a day and time" : "Pick a day"}>
                  {blanks.map((_, i) => (
                    <span className="dp-blank" key={`b${i}`} aria-hidden="true" />
                  ))}
                  {days.map((day) => {
                    const key = keyOf(view.y, view.m, day);
                    const isSel = sel?.key === key;
                    const isToday = key === today;
                    return (
                      <button
                        key={key}
                        type="button"
                        ref={(el) => {
                          if (el) dayRefs.current.set(key, el);
                          else dayRefs.current.delete(key);
                        }}
                        className={`dp-day${isSel ? " is-sel" : ""}${isToday ? " is-today" : ""}`}
                        aria-pressed={isSel}
                        aria-current={isToday ? "date" : undefined}
                        aria-label={`${pad(day)} ${MONTHS[view.m]} ${view.y}`}
                        tabIndex={key === cursor ? 0 : -1}
                        data-dp-key={key}
                        onClick={() => pickDay(key, mode === "date")}
                      >
                        {day}
                      </button>
                    );
                  })}
                </div>

                {mode === "datetime" ? (
                  <div className="dp-time" role="group" aria-label="Time">
                    <span className="dp-time-label">time</span>
                    <div className="dp-step" role="group" aria-label={`Hour ${pad(sel?.hh ?? 9)}`}>
                      <button type="button" className="dp-step-btn" aria-label="Increase hour" onClick={() => step("hh", 1)}>
                        <svg width="9" height="6" viewBox="0 0 9 6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M1 4.6L4.5 1.2 8 4.6" />
                        </svg>
                      </button>
                      <span className="dp-step-val">{pad(sel?.hh ?? 9)}</span>
                      <button type="button" className="dp-step-btn" aria-label="Decrease hour" onClick={() => step("hh", -1)}>
                        <svg width="9" height="6" viewBox="0 0 9 6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M1 1.4L4.5 4.8 8 1.4" />
                        </svg>
                      </button>
                    </div>
                    <span className="dp-colon" aria-hidden="true">:</span>
                    <div className="dp-step" role="group" aria-label={`Minute ${pad(sel?.mm ?? 0)}`}>
                      <button type="button" className="dp-step-btn" aria-label="Increase minute" onClick={() => step("mm", 5)}>
                        <svg width="9" height="6" viewBox="0 0 9 6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M1 4.6L4.5 1.2 8 4.6" />
                        </svg>
                      </button>
                      <span className="dp-step-val">{pad(sel?.mm ?? 0)}</span>
                      <button type="button" className="dp-step-btn" aria-label="Decrease minute" onClick={() => step("mm", -5)}>
                        <svg width="9" height="6" viewBox="0 0 9 6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M1 1.4L4.5 4.8 8 1.4" />
                        </svg>
                      </button>
                    </div>
                    <button
                      type="button"
                      className="dp-now"
                      onClick={() => {
                        const now = new Date();
                        const next: Sel = {
                          key: keyOf(now.getFullYear(), now.getMonth(), now.getDate()),
                          hh: now.getHours(),
                          mm: now.getMinutes(),
                        };
                        setCursor(next.key);
                        emit(next);
                      }}
                    >
                      now
                    </button>
                  </div>
                ) : null}
              </div>

              <div className="dp-foot">
                <span className="dp-foot-left">
                  <button
                    type="button"
                    className="dp-act dp-act--quiet"
                    disabled={!clearable || !sel}
                    onClick={() => {
                      emit(null);
                      close(true);
                    }}
                  >
                    Clear
                  </button>
                </span>
                <button
                  type="button"
                  className="dp-act"
                  onClick={() => {
                    setCursor(today);
                    pickDay(today, mode === "date");
                  }}
                >
                  Today
                </button>
                {mode === "datetime" ? (
                  <button type="button" className="dp-act dp-act--primary" onClick={() => close(true)}>
                    Done
                  </button>
                ) : null}
              </div>
            </div>,
            document.body
          )
        : null}
    </div>
  );
}

export default DatePicker;
