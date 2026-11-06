import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n";
import { DatePicker } from "./DatePicker";
import type { ViewFilterLogic } from "../types";
import {
  BOOL_VALUES,
  OPS,
  OPS_FOR_BOOL,
  OPS_FOR_DATE,
  OPS_FOR_PICK,
  OPS_FOR_TEXT,
  SORT_PRESETS,
  filterSummarySegments,
  formatDue,
  groupAtPath,
  normalizeFilterTree,
  ruleComplete,
  seedRuleValue,
  samePath,
  updateGroupAtPath,
  type FiltAttr,
  type FilterOp,
  type ViewConfigBag,
  type ViewFilter,
  type ViewFilterGroup,
  type ViewSort,
} from "../lib/rules";

/* ===========================================================================
   THE SHARED RULE SHEETS (stage 22) — the mission board's stage-18 filter and
   sort dialogs, extracted so a second surface (the cockpit queue) opens the
   SAME sheet instead of forking it.

   Contract: each sheet owns its drafts, seeded once when it mounts (the saved
   config prop is a seed, never live state), and asks the CALLER to persist
   through onApply / onClear — the caller decides where the config lives (a
   saved view on the board, per-user prefs under `queueRules` in the cockpit).
   Closing is the caller's too: onClose flips the surface's own open state.
   Value choices ride on the attrs (`options`), so this module never learns
   who a status, an agent or a priority level is.
   =========================================================================== */

const RULES_SHEET_CSS = `
/* The sheets portal to <body>, OUTSIDE the board's .kb-page scope where the
   --kb-* tokens live — re-declare them on the sheet so every child resolves
   (stage 19 found the portalled copy rendering tokenless). */
.kb-config {
  --kb-mono: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
  --kb-ink: #0e1624;
  --kb-hair: rgba(150, 170, 192, 0.5);
  --kb-panel: rgba(255, 255, 255, 0.72);
  --kb-ice: #0ea5e9;
}
.kb-config *,
.kb-config *::before,
.kb-config *::after { box-sizing: border-box; }

/* ---------- filter / sort controls ---------- */

.kb-config-label {
  font-family: var(--kb-mono);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--kb-ink-2);
}
.kb-popover-close {
  margin-left: auto;
  appearance: none;
  border: 1px solid var(--kb-hair);
  border-radius: 7px;
  background: var(--kb-panel-2);
  color: var(--kb-ink-3);
  font-family: var(--kb-mono);
  font-size: 10px;
  line-height: 1;
  padding: 5px 8px;
  cursor: pointer;
}
.kb-popover-close:hover {
  border-color: rgba(14, 165, 233, 0.4);
  color: var(--kb-ice-deep);
  background: #eaf6fd;
}
/* ---------- filter / sort rule rows ---------- */
/* one rule reads as one row: every cell shares a height and the native
   element keeps its keyboard / screen-reader support under our chrome */
.kb-rule-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
/* a cell is just a box so the caret can live inside the row */
.kb-rule-cell {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
}
.kb-rule-cell > select,
.kb-rule-cell > input,
.kb-rule-cell > .dp-root {
  flex: 1 1 auto;
  width: 100%;
  min-width: 0;
}
.kb-rule-row select,
.kb-rule-row input {
  box-sizing: border-box;
  min-height: 34px;
  padding: 6px 10px;
  border: 1px solid var(--kb-hair);
  border-radius: 8px;
  background: var(--kb-panel);
  color: var(--kb-ink);
  font-family: var(--kb-mono);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  font-variant-numeric: tabular-nums;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.75);
  transition: border-color 0.14s ease, background 0.14s ease, box-shadow 0.14s ease;
}
.kb-rule-row select {
  -webkit-appearance: none;
  appearance: none;
  padding-right: 26px; /* room for the caret */
  cursor: pointer;
}
.kb-rule-row select option {
  background: var(--kb-panel);
  color: var(--kb-ink);
  font-family: var(--kb-mono);
  letter-spacing: 0.06em;
}
.kb-rule-row select:hover,
.kb-rule-row input:hover {
  border-color: rgba(14, 165, 233, 0.45);
  background: var(--kb-panel-2);
}
.kb-rule-row select:focus,
.kb-rule-row input:focus {
  outline: none;
  border-color: rgba(14, 165, 233, 0.7);
  background: var(--kb-panel);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.12);
}
/* the sheet's chevron, dropped in the cell so it never shifts the rhythm */
.kb-rule-caret {
  position: absolute;
  right: 8px;
  top: 50%;
  width: 12px;
  height: 12px;
  transform: translateY(-50%);
  pointer-events: none;
  color: var(--kb-ink-3);
  transition: color 0.14s ease;
}
.kb-rule-cell:hover .kb-rule-caret,
.kb-rule-cell:focus-within .kb-rule-caret { color: var(--kb-ice-deep); }
.kb-rule-attr { flex: 1 1 140px; min-width: 110px; }
.kb-rule-op { flex: 1 1 104px; min-width: 92px; }
.kb-rule-value { flex: 2 1 120px; min-width: 92px; }
/* the remove control is part of the row, not a floating button */
.kb-rule-x {
  position: relative;
  appearance: none;
  flex: none;
  width: 34px;
  height: 34px;
  padding: 0;
  border: 1px solid var(--kb-hair);
  border-radius: 8px;
  background: var(--kb-panel-2);
  color: var(--kb-ink-3);
  font-family: var(--kb-mono);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  line-height: 1;
  cursor: pointer;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.75);
  transition: border-color 0.14s ease, color 0.14s ease, background 0.14s ease;
}
/* a 40px hit area without eating the row's 6px gutter */
.kb-rule-x::after { content: ""; position: absolute; inset: -3px; }
.kb-rule-x:hover {
  border-color: rgba(225, 29, 72, 0.35);
  background: rgba(225, 29, 72, 0.07);
  color: var(--kb-rose);
}
.kb-rule-x:focus-visible {
  outline: none;
  border-color: var(--kb-rose);
  box-shadow: 0 0 0 3px rgba(225, 29, 72, 0.16);
}
.kb-preset-label {
  font-family: var(--kb-mono);
  font-size: 9px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--kb-ink-3);
}
.kb-preset-btn {
  appearance: none;
  padding: 3px 9px;
  border: 1px dashed var(--kb-hair);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.6);
  color: var(--kb-ink-2);
  font-family: var(--kb-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  cursor: pointer;
  transition: border-color 0.16s ease, color 0.16s ease, background 0.16s ease;
}
.kb-preset-btn:hover {
  border-color: rgba(14, 165, 233, 0.4);
  color: var(--kb-ice-deep);
  background: #eaf6fd;
}
.kb-seg {
  display: inline-flex;
  border: 1px solid var(--kb-hair);
  border-radius: 7px;
  overflow: hidden;
  background: var(--kb-panel-2);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.8);
}
.kb-seg-btn {
  appearance: none;
  padding: 4px 10px;
  border: none;
  background: transparent;
  font-family: var(--kb-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--kb-ink-3);
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease, box-shadow 0.14s ease;
}
.kb-seg-btn + .kb-seg-btn { border-left: 1px solid var(--kb-hair); }
.kb-seg-btn:hover { background: #eaf6fd; color: var(--kb-ice-deep); }
.kb-seg-btn.is-on {
  background: rgba(14, 165, 233, 0.14);
  color: var(--kb-ice-deep);
  box-shadow: inset 0 -2px 0 var(--kb-ice);
}
.kb-seg-btn:focus-visible { outline: none; box-shadow: inset 0 0 0 2px rgba(14, 165, 233, 0.35); }

/* ---------- filter / sort sheets: portalled modal with nested groups ---------- */
.kb-config-overlay {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  /* 76px puts the card top exactly where the render puts it on a 1440x900 board */
  padding: 76px 16px 24px;
  overflow-y: auto;
  overscroll-behavior: contain;
  background: rgba(10, 27, 45, 0.34);
  backdrop-filter: blur(5px) saturate(120%);
  -webkit-backdrop-filter: blur(5px) saturate(120%);
  animation: kb-config-fade 0.16s ease-out;
}
@keyframes kb-config-fade {
  from { opacity: 0; }
  to { opacity: 1; }
}
.kb-config {
  position: relative;
  /* 402px is the render's card width, edge to edge, centred on the board */
  width: min(402px, 100%);
  max-height: min(80vh, 760px);
  display: flex;
  flex-direction: column;
  border: 1px solid rgba(195, 210, 226, 0.9);
  border-radius: 14px;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.94) 0%, rgba(241, 248, 253, 0.9) 100%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.95),
    0 4px 12px rgba(15, 32, 52, 0.08),
    0 34px 70px -32px rgba(14, 42, 70, 0.55);
  backdrop-filter: blur(18px) saturate(150%);
  -webkit-backdrop-filter: blur(18px) saturate(150%);
  outline: none;
  animation: kb-config-rise 0.18s cubic-bezier(0.22, 0.8, 0.3, 1);
}
@keyframes kb-config-rise {
  from { opacity: 0; transform: translateY(8px) scale(0.99); }
  to { opacity: 1; transform: none; }
}
.kb-config--sort { width: min(402px, 100%); }
.kb-config-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 15px 18px 12px;
  border-bottom: 1px solid var(--kb-hair);
}
.kb-config-title {
  font-family: var(--kb-mono);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--kb-steel);
}
/* one quiet line under the head: a surface may explain its scope here (the
   queue says the rules apply to this widget only) */
.kb-config-note {
  margin: 0;
  padding: 10px 18px 0;
  font-family: var(--kb-mono);
  font-size: 10.5px;
  font-weight: 500;
  letter-spacing: 0.05em;
  line-height: 1.55;
  color: var(--kb-ice-deep);
  opacity: 0.78;
}
.kb-config-body {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 15px 18px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.kb-config-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 12px 18px 15px;
  border-top: 1px solid var(--kb-hair);
}
/* A rule whose value cell is still blank: the row says so where the eye
   already is, and Apply refuses to store a filter the engine would drop. */
.kb-rule-row--incomplete .kb-rule-value select,
.kb-rule-row--incomplete .kb-rule-value input {
  border-color: var(--kb-rose);
}
.kb-rule-warn {
  font-family: var(--kb-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--kb-rose);
}
/* the global .btn is width:100% (mobile form default) — inside the sheet's
   one-row footer the buttons must sit side by side, per the renders */
.kb-config-foot .btn,
.kb-config-foot .kb-sheet-add {
  width: auto;
  flex: 0 0 auto;
}
.kb-sheet-add {
  appearance: none;
  padding: 6px 11px;
  border: 1px dashed rgba(14, 165, 233, 0.45);
  border-radius: 8px;
  background: rgba(234, 246, 253, 0.55);
  color: var(--kb-ice-deep);
  font-family: var(--kb-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
}
.kb-sheet-add:hover {
  border-style: solid;
  border-color: rgba(14, 165, 233, 0.7);
  background: #eaf6fd;
}
.kb-sheet-add:focus-visible {
  outline: none;
  border-style: solid;
  border-color: var(--kb-ice-deep);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.16);
}
.kb-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 11px;
  border: 1px solid var(--kb-hair);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.46);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.7);
  transition: border-color 0.14s ease, box-shadow 0.14s ease, background 0.14s ease;
}
/* a sub-group reads as nested: dashed box, indented under its siblings, and
   drawn to them with a hairline elbow that keeps the filleted corner of the
   render. The elbow is a pseudo-element so it never intercepts clicks. */
.kb-group--sub {
  position: relative;
  margin-left: 26px;
  border-style: dashed;
  background: rgba(235, 245, 252, 0.6);
}
.kb-group--sub::before {
  content: "";
  position: absolute;
  left: -16px;
  top: -15px;
  width: 15px;
  height: 27px;
  border-left: 1px solid var(--kb-hair-strong);
  border-bottom: 1px solid var(--kb-hair-strong);
  border-bottom-left-radius: 8px;
  pointer-events: none;
}
.kb-group.is-focused {
  border-color: rgba(14, 165, 233, 0.5);
  background: rgba(240, 250, 255, 0.72);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.08),
    inset 0 1px 0 rgba(255, 255, 255, 0.8);
}
.kb-group-head {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
.kb-group-match {
  font-family: var(--kb-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.13em;
  text-transform: uppercase;
  color: var(--kb-ink-3);
}
.kb-group-x {
  appearance: none;
  margin-left: auto;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid var(--kb-hair);
  border-radius: 7px;
  background: var(--kb-panel-2);
  color: var(--kb-ink-3);
  font-family: var(--kb-mono);
  font-size: 10px;
  line-height: 1;
  cursor: pointer;
  transition: border-color 0.14s ease, color 0.14s ease, background 0.14s ease;
}
.kb-group-x:hover {
  border-color: rgba(225, 29, 72, 0.35);
  background: rgba(225, 29, 72, 0.07);
  color: var(--kb-rose);
}
.kb-group-x:focus-visible {
  outline: none;
  border-color: var(--kb-rose);
  box-shadow: 0 0 0 3px rgba(225, 29, 72, 0.16);
}
.kb-joiner {
  padding-left: 9px;
  font-family: var(--kb-mono);
  font-size: 8.5px;
  font-weight: 600;
  letter-spacing: 0.2em;
  text-transform: uppercase;
  color: var(--kb-ice-deep);
}
.kb-sum {
  font-family: var(--kb-mono);
  font-size: 9.5px;
  letter-spacing: 0.05em;
  color: var(--kb-ink-2);
  border: 1px solid var(--kb-hair);
  border-radius: 4px;
  padding: 3px 8px;
  background: var(--kb-panel-2);
  white-space: nowrap;
}
.kb-sum b { color: var(--kb-ice-deep); font-weight: 600; }
.kb-filter-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  margin-top: 3px;
  padding: 9px 11px;
  border: 1px solid rgba(14, 165, 233, 0.16);
  border-radius: 9px;
  background: rgba(234, 246, 253, 0.42);
  font-family: var(--kb-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.06em;
  line-height: 1.5;
  text-transform: uppercase;
  color: var(--kb-ink-2);
}
.kb-sum-op { color: var(--kb-ice-deep); }
.kb-sum-paren { color: var(--kb-ink-4); }
.kb-filter-empty {
  margin: 0;
  padding: 6px 1px;
  font-family: var(--kb-mono);
  font-size: 9.5px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--kb-ink-4);
}
.kb-sort-row { flex-wrap: nowrap; }
/* the rank is the render's small rounded-square badge, not a bare digit */
.kb-sort-rank {
  flex: none;
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--kb-hair);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.75);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.8);
  font-family: var(--kb-mono);
  font-size: 9.5px;
  font-weight: 700;
  color: var(--kb-ink-3);
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.kb-sort-moves { display: flex; flex: none; gap: 2px; }
.kb-rule-move {
  appearance: none;
  width: 26px;
  height: 34px;
  padding: 0;
  border: 1px solid var(--kb-hair);
  border-radius: 7px;
  background: var(--kb-panel-2);
  color: var(--kb-ink-3);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
  transition: border-color 0.14s ease, color 0.14s ease, background 0.14s ease;
}
.kb-rule-move:hover:not(:disabled) {
  border-color: rgba(14, 165, 233, 0.45);
  background: #eaf6fd;
  color: var(--kb-ice-deep);
}
.kb-rule-move:disabled { opacity: 0.32; cursor: default; }
.kb-rule-move:focus-visible {
  outline: none;
  border-color: var(--kb-ice-deep);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.16);
}
.kb-sheet-presets {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 2px;
  /* the render cuts the preset pills off from the rules with a hairline */
  padding-top: 10px;
  border-top: 1px solid var(--kb-hair);
}
/* On a phone the render is a BOTTOM sheet: full-bleed (1px side margins),
   rounded top corners only, flush to the bottom edge inside the safe area. */
@media (max-width: 640px) {
  .kb-config-overlay {
    padding: 0;
    align-items: flex-end;
    justify-content: center;
  }
  .kb-config {
    width: calc(100% - 2px);
    max-height: calc(100vh - 88px);
    margin: 0 1px;
    border-radius: 14px 14px 0 0;
    padding-bottom: env(safe-area-inset-bottom);
  }
  .kb-config--sort { width: calc(100% - 2px); }
  .kb-config-head, .kb-config-body, .kb-config-foot { padding-left: 13px; padding-right: 13px; }
  .kb-config-note { padding-left: 13px; padding-right: 13px; }
  .kb-sort-row { flex-wrap: wrap; }
  .kb-group--sub { margin-left: 18px; }
  .kb-group--sub::before { left: -12px; width: 11px; }
}

/* a rule's date value is a DatePicker, dressed like its neighbour cells */
.kb-rule-row .kb-rule-date .dp-trigger {
  min-height: 34px;
  padding: 6px 8px;
  border: 1px solid var(--kb-hair);
  border-radius: 8px;
  background: var(--kb-panel);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.75);
  transition: border-color 0.14s ease, background 0.14s ease, box-shadow 0.14s ease;
}
.kb-rule-row .kb-rule-date .dp-trigger:hover {
  border-color: rgba(14, 165, 233, 0.45);
  background: var(--kb-panel-2);
}
.kb-rule-row .kb-rule-date .dp-value { color: var(--kb-ink); }

@media (max-width: 760px) {
  .kb-rule-row select,
  .kb-rule-row input,
  .kb-rule-row .kb-rule-date .dp-trigger { min-height: 44px; }
  .kb-rule-attr,
  .kb-rule-op { flex: 1 1 calc(50% - 30px); min-width: 0; }
  .kb-rule-value { flex: 1 1 calc(100% - 46px); min-width: 0; }
  .kb-rule-x { width: 38px; height: 44px; margin-left: auto; }
}
`;

/** the first focusable control inside the sheet, in DOM order. */
const FIRST_FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * The sheet's modal manners, in one place: focus the first control when it
 * opens (the sheet lives in a portal, so focus cannot inherit from whatever
 * opened it), and Esc always means "close, without saving".
 */
function useSheetManners(
  sheetRef: React.RefObject<HTMLDivElement | null>,
  onClose: () => void
): void {
  useEffect(() => {
    const dialog = sheetRef.current;
    const first = dialog?.querySelector<HTMLElement>(FIRST_FOCUSABLE);
    (first ?? dialog)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only: onClose closes over the opener's stable setter, and the sheet's whole life is one popover
  }, []);
}

/**
 * The chevron inside a filter / sort rule cell. The select keeps its native
 * element for keyboard and screen-reader support; this only replaces the
 * browser's own dropdown chrome.
 */
function RuleCaret() {
  return (
    <svg
      className="kb-rule-caret"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 6.2 8 10.2l4-4" />
    </svg>
  );
}

/**
 * A rule value as the person sees it — never a raw id or ISO date. The default
 * reads the attrs' own options / labelOf; a surface that holds richer context
 * (a board that maps an agent id to a name it alone knows) passes its own.
 */
function derivedHumanValue<Card>(rule: ViewFilter, attrs: FiltAttr<Card>[]): string {
  const raw = rule.value ?? "";
  const attr = attrs.find((a) => a.code === rule.attr);
  if (!attr) return raw;
  if (attr.kind === "bool") return (raw || "true").toLowerCase() === "false" ? "false" : "true";
  if (attr.kind === "date" || attr.kind === "datetime") return raw ? formatDue(raw) : "";
  const option = attr.options?.find((o) => o.value === raw);
  if (option) return option.label;
  return attr.labelOf ? attr.labelOf(raw) : raw;
}

/* ===========================================================================
   FILTER SHEET
   =========================================================================== */

export type FilterRulesSheetProps<Card> = {
  /** the dialog's title, already translated (board: "Filter · this tab"). */
  title: string;
  /** one quiet line under the head (the queue explains its scope here). */
  note?: string;
  /** the SAVED config the drafts are seeded from when the sheet mounts. */
  config: ViewConfigBag;
  /** this surface's attributes — labels, kinds and value choices. */
  attrs: FiltAttr<Card>[];
  /** how a rule's value reads in the live summary; derived from `attrs` when
   *  the caller doesn't override. */
  humanValue?: (rule: ViewFilter) => string;
  /** persist the drafts (the board saves the view row; the queue writes
   *  per-user prefs). The caller also closes the sheet from here if it wants. */
  onApply: (next: {
    filters: ViewFilter[];
    filterLogic: ViewFilterLogic;
    filterGroups: ViewFilterGroup[];
  }) => void;
  /** drop the filters (sorts are the caller's business). */
  onClear: () => void;
  /** close without saving — Esc and the backdrop both route here. */
  onClose: () => void;
};

export function FilterRulesSheet<Card>({
  title,
  note,
  config,
  attrs,
  humanValue,
  onApply,
  onClear,
  onClose,
}: FilterRulesSheetProps<Card>) {
  const { t } = useI18n();
  const sheetRef = useRef<HTMLDivElement | null>(null);
  /* Drafts seed ONCE, when the sheet mounts — editing them never disturbs the
     saved config, and the sheet remounts fresh on every open. */
  /* Seeding normalises pick-shaped values (see `seedRuleValue`): a config saved
     with an empty Status value reads as "Status is Inbox" in the editor but is
     inert to the engine, so the drafts must be corrected here or Apply would
     write the lie straight back. */
  const [ruleDrafts, setRuleDrafts] = useState<ViewFilter[]>(() =>
    (config.filters ?? []).map((rule) => ({
      ...rule,
      value: seedRuleValue(rule, attrs),
    }))
  );
  const [filterLogicDraft, setFilterLogicDraft] = useState<ViewFilterLogic>(() =>
    config.filterLogic === "or" ? "or" : "and"
  );
  const [filterGroupDrafts, setFilterGroupDrafts] = useState<ViewFilterGroup[]>(() =>
    normalizeFilterTree({ mode: "and", rules: [], groups: config.filterGroups ?? [] }, attrs)
      .groups ?? []
  );
  /** which group `+ rule` / `+ group` write into; [] = root */
  const [focusPath, setFocusPath] = useState<number[]>([]);
  useSheetManners(sheetRef, onClose);

  /* ---------- drafts: a tree updated by path ---------- */

  const rootFilterGroup: ViewFilterGroup = {
    mode: filterLogicDraft === "or" ? "or" : "and",
    rules: ruleDrafts,
    groups: filterGroupDrafts,
  };

  /** Apply `updater` to the group at `path`; `[]` is the split root state. */
  function updateFilterGroup(
    path: number[],
    updater: (group: ViewFilterGroup) => ViewFilterGroup
  ) {
    if (!path.length) {
      const next = updater(rootFilterGroup);
      if (next.mode) setFilterLogicDraft(next.mode);
      if (next.rules) setRuleDrafts(next.rules);
      if (next.groups) setFilterGroupDrafts(next.groups);
      return;
    }
    setFilterGroupDrafts((prev) => updateGroupAtPath(prev, path, updater));
  }

  function patchRule(path: number[], index: number, updater: (rule: ViewFilter) => ViewFilter) {
    updateFilterGroup(path, (group) => ({
      ...group,
      rules: (group.rules ?? []).map((rule, i) => (i === index ? updater(rule) : rule)),
    }));
  }

  function removeRule(path: number[], index: number) {
    updateFilterGroup(path, (group) => ({
      ...group,
      rules: (group.rules ?? []).filter((_, i) => i !== index),
    }));
  }

  /** `+ rule` writes into whichever group currently has focus. */
  function addRuleToFocusedGroup() {
    updateFilterGroup(focusPath, (group) => ({
      ...group,
      rules: [
        ...(group.rules ?? []),
        (() => {
          const fresh: ViewFilter = { attr: attrs[0]?.code ?? "", op: "is", value: "" };
          return { ...fresh, value: seedRuleValue(fresh, attrs) };
        })(),
      ],
    }));
  }

  /** `+ group` appends under the focused group, then focuses the new group. */
  function addGroupToFocusedGroup() {
    const focused = focusPath.length ? groupAtPath(filterGroupDrafts, focusPath) : rootFilterGroup;
    const index = focused?.groups?.length ?? 0;
    updateFilterGroup(focusPath, (group) => ({
      ...group,
      groups: [...(group.groups ?? []), { mode: "and", rules: [] }],
    }));
    setFocusPath([...focusPath, index]);
  }

  /** Removing a group returns focus to its nearest surviving ancestor. */
  function removeGroupAt(path: number[]) {
    if (!path.length) return;
    const parent = path.slice(0, -1);
    const index = path[path.length - 1];
    updateFilterGroup(parent, (group) => ({
      ...group,
      groups: (group.groups ?? []).filter((_, i) => i !== index),
    }));
    setFocusPath(parent);
  }

  const describeValue = humanValue ?? ((rule: ViewFilter) => derivedHumanValue(rule, attrs));

  const filterSummary = filterSummarySegments(rootFilterGroup, attrs, describeValue, t);

  /** Rules that still hold no value (a text/date cell left blank). Saving them
      would store filters the engine drops as incomplete — the exact defect that
      made saved filters look on and match nothing — so Apply stays disabled
      until the drafts are all evaluable. */
  const incompleteCount = (() => {
    let n = 0;
    const walk = (rules: ViewFilter[] | undefined, groups: ViewFilterGroup[] | undefined) => {
      for (const rule of rules ?? []) if (!ruleComplete(rule, attrs)) n++;
      for (const sub of groups ?? []) walk(sub.rules, sub.groups);
    };
    walk(ruleDrafts, filterGroupDrafts);
    return n;
  })();

  /**
   * One filter rule row. Reused by the root group and every nested group; the
   * rule is addressed by its path + index instead of a flat array index.
   */
  function renderRuleRow(rule: ViewFilter, path: number[], index: number): ReactNode {
    const attr = attrs.find((a) => a.code === rule.attr);
    const opsAllowed =
      attr?.kind === "column" || attr?.kind === "priority" || attr?.kind === "assigned"
        ? OPS_FOR_PICK
        : attr?.kind === "bool"
          ? OPS_FOR_BOOL
          : attr?.kind === "date" || attr?.kind === "datetime"
            ? OPS_FOR_DATE
            : OPS_FOR_TEXT;
    const incomplete = !ruleComplete(rule, attrs);
    return (
      <div
        className={`kb-rule-row${incomplete ? " kb-rule-row--incomplete" : ""}`}
        key={`${path.join("-")}-r${index}`}
      >
        <span className="kb-rule-attr kb-rule-cell">
          <select
            value={rule.attr}
            onChange={(e) => {
              /* a boolean rule starts at "unread is true", never blank: an
                 empty value would filter nothing. */
              const next = e.target.value;
              const startsBool = attrs.find((a) => a.code === next)?.kind === "bool";
              const fresh: ViewFilter = { attr: next, op: "is", value: startsBool ? "true" : "" };
              patchRule(path, index, () => ({
                ...fresh,
                value: seedRuleValue(fresh, attrs),
              }));
            }}
          >
            {attrs.map((a) => (
              <option key={a.code} value={a.code}>
                {a.label}
              </option>
            ))}
          </select>
          <RuleCaret />
        </span>
        <span className="kb-rule-op kb-rule-cell">
          <select
            value={rule.op}
            onChange={(e) =>
              patchRule(path, index, (current) => ({
                ...current,
                op: e.target.value as FilterOp,
              }))
            }
          >
            {OPS.filter((o) => (opsAllowed as readonly string[]).includes(o.value)).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <RuleCaret />
        </span>
        {rule.op !== "is_empty" && (
          <>
            {attr?.kind === "bool" ? (
              <span className="kb-rule-value kb-rule-cell">
                <select
                  value={(rule.value ?? "true") === "false" ? "false" : "true"}
                  aria-label={`${attr.label} value`}
                  onChange={(e) =>
                    patchRule(path, index, (current) => ({ ...current, value: e.target.value }))
                  }
                >
                  {BOOL_VALUES.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
                <RuleCaret />
              </span>
            ) : attr?.options ? (
              /* a pick-shaped attr carries its own choices: statuses, agent
                 ids and priority levels never enter this module */
              <span className="kb-rule-value kb-rule-cell">
                <select
                  value={(attr.optionValueOf ?? ((raw: string | undefined) => raw ?? ""))(rule.value)}
                  onChange={(e) =>
                    patchRule(path, index, (current) => ({ ...current, value: e.target.value }))
                  }
                >
                  {attr.options.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                <RuleCaret />
              </span>
            ) : attr?.kind === "date" || attr?.kind === "datetime" ? (
              <span className="kb-rule-value kb-rule-cell">
                <DatePicker
                  mode="date"
                  className="kb-rule-date"
                  aria-label={`${attr.label} value`}
                  placeholder="any date"
                  value={rule.value ?? ""}
                  onChange={(next) =>
                    patchRule(path, index, (current) => ({ ...current, value: next ?? "" }))
                  }
                />
              </span>
            ) : (
              <span className="kb-rule-value kb-rule-cell">
                <input
                  type="text"
                  value={rule.value ?? ""}
                  onChange={(e) =>
                    patchRule(path, index, (current) => ({ ...current, value: e.target.value }))
                  }
                />
              </span>
            )}
          </>
        )}
        <button
          type="button"
          className="kb-rule-x"
          aria-label={t("sheet.removeRule")}
          onClick={() => removeRule(path, index)}
        >
          x
        </button>
      </div>
    );
  }

  /** One group box: its own ALL/ANY, its rules, joiner lines and sub-groups. */
  function renderFilterGroup(
    group: ViewFilterGroup,
    path: number[],
    isRoot: boolean
  ): ReactNode {
    const mode = group.mode === "or" ? "or" : "and";
    const rules = group.rules ?? [];
    const subs = group.groups ?? [];
    const children: ReactNode[] = [];
    let count = 0;
    rules.forEach((rule, i) => {
      if (count > 0) {
        children.push(
          <div className="kb-joiner" key={`${path.join("-")}-join-${i}`}>
            {mode === "or" ? t("sheet.or") : t("sheet.and")}
          </div>
        );
      }
      children.push(renderRuleRow(rule, path, i));
      count++;
    });
    subs.forEach((sub, i) => {
      if (count > 0) {
        children.push(
          <div className="kb-joiner" key={`${path.join("-")}-gjoin-${i}`}>
            {mode === "or" ? t("sheet.or") : t("sheet.and")}
          </div>
        );
      }
      children.push(renderFilterGroup(sub, [...path, i], false));
      count++;
    });
    return (
      <div
        key={isRoot ? "root" : path.join("-")}
        className={`kb-group${isRoot ? "" : " kb-group--sub"}${
          samePath(focusPath, path) ? " is-focused" : ""
        }`}
        onMouseDown={(e) => {
          e.stopPropagation();
          setFocusPath(path);
        }}
      >
        <div className="kb-group-head">
          <span className="kb-group-match">{t("sheet.match")}</span>
          <div className="kb-seg" role="group" aria-label={t("sheet.combineAria")}>
            <button
              type="button"
              className={`kb-seg-btn${mode === "and" ? " is-on" : ""}`}
              aria-pressed={mode === "and"}
              onClick={() => updateFilterGroup(path, (current) => ({ ...current, mode: "and" }))}
            >
              {t("sheet.all")}
            </button>
            <button
              type="button"
              className={`kb-seg-btn${mode === "or" ? " is-on" : ""}`}
              aria-pressed={mode === "or"}
              onClick={() => updateFilterGroup(path, (current) => ({ ...current, mode: "or" }))}
            >
              {t("sheet.any")}
            </button>
          </div>
          <span className="kb-group-match">{t("sheet.ofThese")}</span>
          {!isRoot && (
            <button
              type="button"
              className="kb-group-x"
              aria-label={t("sheet.removeGroup")}
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                removeGroupAt(path);
              }}
            >
              x
            </button>
          )}
        </div>
        {children}
      </div>
    );
  }

  return createPortal(
    <div
      className="kb-config-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <style>{RULES_SHEET_CSS}</style>
      <div
        ref={sheetRef}
        className="kb-config kb-config--filter"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
      >
        <div className="kb-config-head">
          <span className="kb-config-title">{title}</span>
          <button type="button" className="kb-popover-close" onClick={onClose}>
            {t("sheet.esc")}
          </button>
        </div>
        {note ? <p className="kb-config-note">{note}</p> : null}
        <div className="kb-config-body">
          {renderFilterGroup(rootFilterGroup, [], true)}
          {filterSummary.length > 0 ? (
            <div className="kb-filter-summary" aria-live="polite">
              {filterSummary.map((segment, i) => (
                <span
                  key={i}
                  className={
                    segment.kind === "op"
                      ? "kb-sum-op"
                      : segment.kind === "paren"
                        ? "kb-sum-paren"
                        : undefined
                  }
                >
                  {segment.text}
                </span>
              ))}
            </div>
          ) : (
            <p className="kb-filter-empty">{t("sheet.summaryEmpty")}</p>
          )}
        </div>
        <div className="kb-config-foot">
          <button type="button" className="kb-sheet-add" onClick={addRuleToFocusedGroup}>
            {t("sheet.addRule")}
          </button>
          <button type="button" className="kb-sheet-add" onClick={addGroupToFocusedGroup}>
            {t("sheet.addGroup")}
          </button>
          <span style={{ flex: 1 }} />
          {incompleteCount > 0 && (
            <span className="kb-rule-warn" role="status">
              {t("sheet.ruleNeedsValue", { count: incompleteCount })}
            </span>
          )}
          <button type="button" className="btn" onClick={onClear}>
            {t("sheet.clear")}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={incompleteCount > 0}
            onClick={() =>
              onApply({
                filters: rootFilterGroup.rules ?? [],
                filterLogic: filterLogicDraft,
                filterGroups: rootFilterGroup.groups ?? [],
              })
            }
          >
            {t("sheet.apply")}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

/* ===========================================================================
   SORT SHEET
   =========================================================================== */

export type SortRulesSheetProps<Card> = {
  /** the dialog's title, already translated (board: "Sort · this tab"). */
  title: string;
  /** one quiet line under the head (the queue explains its scope here). */
  note?: string;
  /** the SAVED sorts the drafts are seeded from when the sheet mounts. */
  sorts: ViewSort[];
  /** this surface's attributes — labels, kinds and value choices. */
  attrs: FiltAttr<Card>[];
  /** preset pills; the board's classic three when absent. */
  presets?: { labelKey: string; sorts: ViewSort[] }[];
  /** persist the drafts (the board saves the view row; the queue writes
   *  per-user prefs). The caller also closes the sheet from here if it wants. */
  onApply: (sorts: ViewSort[]) => void;
  /** drop every sort rule. */
  onClear: () => void;
  /** close without saving — Esc and the backdrop both route here. */
  onClose: () => void;
};

export function SortRulesSheet<Card>({
  title,
  note,
  sorts,
  attrs,
  presets,
  onApply,
  onClear,
  onClose,
}: SortRulesSheetProps<Card>) {
  const { t } = useI18n();
  const sheetRef = useRef<HTMLDivElement | null>(null);
  /* Drafts seed ONCE, when the sheet mounts (see the filter sheet). */
  const [sortDrafts, setSortDrafts] = useState<ViewSort[]>(() =>
    (sorts ?? []).map((sort) => ({ ...sort }))
  );
  useSheetManners(sheetRef, onClose);

  /* Live summary in the render's numbered form: `1. Priority desc · 2. …`.
     Built from the drafts (not the saved config) so it moves as the rows do. */
  const sortSummary = sortDrafts
    .filter((s) => s.attr)
    .map(
      (s, i) =>
        `${i + 1}. ${attrs.find((a) => a.code === s.attr)?.label ?? s.attr} ${
          s.dir === "desc" ? t("sheet.desc") : t("sheet.asc")
        }`
    );

  function addSortDraft() {
    setSortDrafts((prev) => [...prev, { attr: attrs[0]?.code ?? "", dir: "asc" }]);
  }

  function moveSortDraft(index: number, delta: number) {
    setSortDrafts((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  return createPortal(
    <div
      className="kb-config-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <style>{RULES_SHEET_CSS}</style>
      <div
        ref={sheetRef}
        className="kb-config kb-config--sort"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
      >
        <div className="kb-config-head">
          <span className="kb-config-title">{title}</span>
          <button type="button" className="kb-popover-close" onClick={onClose}>
            {t("sheet.esc")}
          </button>
        </div>
        {note ? <p className="kb-config-note">{note}</p> : null}
        <div className="kb-config-body">
          {sortDrafts.map((sort, i) => (
            <div className="kb-rule-row kb-sort-row" key={i}>
              <span className="kb-sort-rank">{i + 1}</span>
              <span className="kb-rule-attr kb-rule-cell">
                <select
                  value={sort.attr}
                  onChange={(e) =>
                    setSortDrafts((prev) =>
                      prev.map((s, j) => (j === i ? { ...s, attr: e.target.value } : s))
                    )
                  }
                >
                  {attrs.map((a) => (
                    <option key={a.code} value={a.code}>
                      {a.label}
                    </option>
                  ))}
                </select>
                <RuleCaret />
              </span>
              <span className="kb-rule-op kb-rule-cell">
                <select
                  value={sort.dir}
                  onChange={(e) =>
                    setSortDrafts((prev) =>
                      prev.map((s, j) =>
                        j === i ? { ...s, dir: e.target.value as "asc" | "desc" } : s
                      )
                    )
                  }
                >
                  <option value="asc">{t("sheet.asc")}</option>
                  <option value="desc">{t("sheet.desc")}</option>
                </select>
                <RuleCaret />
              </span>
              <span className="kb-sort-moves">
                <button
                  type="button"
                  className="kb-rule-move"
                  aria-label={t("sheet.moveUp")}
                  disabled={i === 0}
                  onClick={() => moveSortDraft(i, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="kb-rule-move"
                  aria-label={t("sheet.moveDown")}
                  disabled={i === sortDrafts.length - 1}
                  onClick={() => moveSortDraft(i, 1)}
                >
                  ↓
                </button>
              </span>
              <button
                type="button"
                className="kb-rule-x"
                aria-label={t("sheet.removeSort")}
                onClick={() => setSortDrafts((prev) => prev.filter((_, j) => j !== i))}
              >
                x
              </button>
            </div>
          ))}
          {sortSummary.length > 0 ? (
            <div className="kb-filter-summary" aria-live="polite">
              {sortSummary.join(" · ")}
            </div>
          ) : null}
          <div className="kb-sheet-presets">
            <span className="kb-preset-label">{t("sheet.presets")}</span>
            {(presets ?? SORT_PRESETS).map((preset) => (
              <button
                key={preset.labelKey}
                type="button"
                className="kb-preset-btn"
                onClick={() => setSortDrafts(preset.sorts.map((s) => ({ ...s })))}
              >
                {t(preset.labelKey)}
              </button>
            ))}
          </div>
        </div>
        <div className="kb-config-foot">
          <button type="button" className="kb-sheet-add" onClick={addSortDraft}>
            {t("sheet.addSort")}
          </button>
          <span style={{ flex: 1 }} />
          <button type="button" className="btn" onClick={onClear}>
            {t("sheet.clear")}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onApply(sortDrafts)}>
            {t("sheet.apply")}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
