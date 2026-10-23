import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { Modal } from "../components/Modal";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { FieldManager } from "../components/FieldManager";
import {
  CARD_COLUMNS,
  type Agent,
  type Board,
  type Card,
  type CardColumn,
} from "../types";

const PRIORITY_LABELS = ["None", "Low", "Medium", "High"];

const COLUMN_LABELS: Record<CardColumn, string> = {
  inbox: "Inbox",
  backlog: "Backlog",
  doing: "Doing",
  review: "Review",
  done: "Done",
};

const MONTH_SHORT = [
  "JAN",
  "FEB",
  "MAR",
  "APR",
  "MAY",
  "JUN",
  "JUL",
  "AUG",
  "SEP",
  "OCT",
  "NOV",
  "DEC",
];

/** "2026-10-24" -> "24 OCT" — the board reads dates, not ISO strings. */
function formatDue(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso.slice(0, 10);
  const month = MONTH_SHORT[Number(m[2]) - 1] ?? m[2];
  return `${Number(m[3])} ${month}`;
}

/** "2026-10-24T09:30:00Z" -> "09:30" local clock time. */
function timeFor(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/* ===========================================================================
   TAB CONFIG — filters + sorts stored on the saved view row (db-backed).
   Filters are AND-combined; at most two sorts. Applied client-side.
   =========================================================================== */

type FilterOp = "is" | "is_not" | "before" | "after" | "contains" | "is_empty";

type ViewFilter = { attr: string; op: FilterOp; value?: string };

type ViewSort = { attr: string; dir: "asc" | "desc" };

type ViewConfigBag = {
  filters?: ViewFilter[];
  sorts?: ViewSort[];
  column?: string;
};

/** Building blocks the filter/sort popovers can talk about. */
type FiltAttr = {
  code: string;
  label: string;
  kind: "column" | "priority" | "date" | "datetime" | "assigned" | "text";
  /** for kind "date"/"datetime" fields embedded directly on the card */
  cardKey?: "dueDate" | "remindAt";
  /** for kind "text": attr is a field:<id> custom field */
  fieldId?: string;
  fieldType?: CardField["type"];
};

const OPS: { value: FilterOp; label: string }[] = [
  { value: "is", label: "is" },
  { value: "is_not", label: "is not" },
  { value: "before", label: "before" },
  { value: "after", label: "after" },
  { value: "contains", label: "contains" },
  { value: "is_empty", label: "is empty" },
];

const OPS_FOR_TEXT = ["is", "is_not", "contains", "is_empty"] as const;
const OPS_FOR_DATE = ["is", "is_not", "before", "after", "is_empty"] as const;
const OPS_FOR_PICK = ["is", "is_not", "is_empty"] as const;

/** Flakey-card sort: cards with the attribute first (nulls last). */
function nullsLast(a: unknown, b: unknown): number | null {
  const aEmpty = a === null || a === undefined || a === "";
  const bEmpty = b === null || b === undefined || b === "";
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;
  return null;
}

function rawAttrValue(card: WorkingCard, attr: FiltAttr): unknown {
  if (attr.kind === "column") return card.column;
  if (attr.kind === "priority") return card.priority;
  if (attr.kind === "assigned") return card.assignedTo ?? "";
  if (attr.cardKey) return card[attr.cardKey];
  if (attr.code === "updatedAt") return card.updatedAt;
  if (attr.fieldId) {
    const v = card.customFields?.[attr.fieldId];
    if (Array.isArray(v)) return v.map(String).join(", ");
    return v;
  }
  return "";
}

/**
 * Custom date/time field values are stored as strings ("2026-10-24" or a
 * timestamp); hour a "before/after" day boundary comparison out of them.
 */
function dayMs(value: unknown): number | null {
  if (typeof value !== "string" || !value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : new Date(d).setHours(0, 0, 0, 0);
}

function cardMs(value: unknown): number | null {
  if (typeof value !== "string" || !value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.getTime();
}

function matchFilter(card: WorkingCard, rule: ViewFilter, attr: FiltAttr | undefined): boolean {
  if (!attr) return true;
  const raw = rawAttrValue(card, attr);
  const empty = raw === null || raw === undefined || raw === "";
  if (rule.op === "is_empty") return empty;
  if (rule.op === "before" || rule.op === "after") {
    const cardTime =
      attr.kind === "date" || (attr.cardKey === "dueDate" && attr.kind === "datetime")
        ? dayMs(raw)
        : cardMs(raw);
    const ruleTime = cardMs(rule.value ?? "");
    if (ruleTime === null) return true;
    if (cardTime === null) return false;
    return rule.op === "before" ? cardTime < ruleTime : cardTime > ruleTime;
  }
  const left =
    typeof raw === "number"
      ? PRIORITY_LABELS[raw] ?? String(raw)
      : String(raw ?? "");
  const right = rule.value ?? "";
  const hit = left.localeCompare(right, undefined, { sensitivity: "base" }) === 0;
  return rule.op === "is" ? hit : !hit;
}

function containsHit(card: WorkingCard, rule: ViewFilter, attr: FiltAttr | undefined): boolean {
  if (!attr) return true;
  const raw = rawAttrValue(card, attr);
  const left = typeof raw === "number" ? PRIORITY_LABELS[raw] ?? "" : String(raw ?? "");
  return left.toLowerCase().includes((rule.value ?? "").toLowerCase());
}

function applyFilters(cards: WorkingCard[], filters: ViewFilter[], attrs: FiltAttr[]): WorkingCard[] {
  const active = filters.filter((f) => f.attr);
  if (!active.length) return cards;
  return cards.filter((card) =>
    active.every((rule) => {
      const attr = attrs.find((a) => a.code === rule.attr);
      switch (rule.op) {
        case "is_empty":
          return matchFilter(card, rule, attr);
        case "before":
        case "after":
          return matchFilter(card, rule, attr);
        case "contains":
          return containsHit(card, rule, attr);
        default: {
          const raw = attr ? rawAttrValue(card, attr) : "";
          if (attr && (attr.kind === "date" || attr.kind === "datetime")) {
            const a = dayMs(raw);
            const b = dayMs(rule.value ?? "");
            if (a === null && b === null) return true;
            if (a === null || b === null) return false;
            return rule.op === "is" ? a === b : a !== b;
          }
          const hit =
            typeof raw === "number"
              ? (PRIORITY_LABELS[raw] ?? String(raw))
                  .localeCompare(rule.value ?? "", undefined, { sensitivity: "base" }) === 0
              : String(raw ?? "")
                  .localeCompare(rule.value ?? "", undefined, { sensitivity: "base" }) === 0;
          return rule.op === "is" ? hit : !hit;
        }
      }
    })
  );
}

function compareBy(attr: FiltAttr, a: WorkingCard, b: WorkingCard): number {
  const va = rawAttrValue(a, attr);
  const vb = rawAttrValue(b, attr);
  const nn = nullsLast(va, vb);
  if (nn !== null) return nn;
  if (attr.kind === "column") return String(va).localeCompare(String(vb));
  if (typeof va === "number" && typeof vb === "number") return va - vb;
  if (attr.kind === "date" || attr.cardKey) {
    const ta = cardMs(va);
    const tb = cardMs(vb);
    if (ta !== null && tb !== null) return ta - tb;
    return String(va).localeCompare(String(vb));
  }
  return String(va).localeCompare(String(vb), undefined, { sensitivity: "base" });
}

function applySorts(cards: WorkingCard[], sorts: ViewSort[], attrs: FiltAttr[]): WorkingCard[] {
  const active = sorts.filter((s) => s.attr);
  if (!active.length) return cards;
  return [...cards].sort((a, b) => {
    for (const s of active) {
      const attr = attrs.find((x) => x.code === s.attr);
      if (!attr) continue;
      const c = compareBy(attr, a, b);
      if (c !== 0) return s.dir === "desc" ? -c : c;
    }
    return (a.position ?? 0) - (b.position ?? 0);
  });
}

/** human mono summary of a view config: "status=DOING · DUE ASC". */
function configSummary(config: ViewConfigBag, attrs: FiltAttr[]): string {
  const parts: string[] = [];
  for (const f of config.filters ?? []) {
    const label = attrs.find((a) => a.code === f.attr)?.label ?? f.attr;
    const op = OPS.find((o) => o.value === f.op)?.label ?? f.op;
    const val = f.value ? `=${f.value}` : "";
    parts.push(`${label} ${op}${val}`);
  }
  for (const s of config.sorts ?? []) {
    const label = attrs.find((a) => a.code === s.attr)?.label ?? s.attr;
    parts.push(`${label} ${s.dir}`);
  }
  return parts.join(" · ");
}

const SORT_PRESETS: { label: string; sorts: ViewSort[] }[] = [
  { label: "Due date asc", sorts: [{ attr: "dueDate", dir: "asc" }] },
  { label: "Priority", sorts: [{ attr: "priority", dir: "desc" }] },
  { label: "Updated", sorts: [{ attr: "updatedAt", dir: "desc" }] },
];

/** datetime-local <-> ISO for the remind input. */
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

/* ===========================================================================
   FROST CONSOLE — TASK BOARD
   ---------------------------------------------------------------------------
   The board is a flat command deck, not a stack of floating widgets:

     .kb-page          the .fc-page frame every stage-2 page sits in
     .kb-head          title + mono board chip + right-aligned view toggle
     .kb-actions       primary/ghost action row
     .kb-board         flush frost columns, 14px breathing room, own scroll
     .kb-col           one column: hairline header, scrolling body, add row
     .kb-card          hairline frosted card, cyan priority ramp, move row

   Every colour resolves against the global --frost-* tokens, so the board can
   never drift away from the rest of the app shell.
   =========================================================================== */

const PAGE_CSS = `
.kb-page {
  --kb-ink: var(--frost-ink);
  --kb-ink-2: var(--frost-ink-2);
  --kb-ink-3: var(--frost-ink-3);
  --kb-steel: var(--frost-steel);
  --kb-mono: var(--frost-mono);
  --kb-hair: var(--frost-hair);
  --kb-hair-soft: var(--frost-hair-soft);
  --kb-hair-strong: var(--frost-hair-strong);
  --kb-ice: var(--frost-ice);
  --kb-ice-bright: var(--frost-ice-bright);
  --kb-ice-deep: var(--frost-ice-deep);
  --kb-teal: var(--frost-teal);
  --kb-panel: linear-gradient(180deg, rgba(248, 250, 252, 0.92) 0%, rgba(238, 242, 247, 0.88) 100%);
  --kb-card-bg: rgba(248, 250, 252, 0.72);
  color: var(--kb-ink);
  font-size: 13px;
}

/* the shell .btn / .btn-primary are frost already — inside the board they
   simply never stretch to fill their row */
.kb-page .btn:not(.btn-block) { width: auto; }
/* buttons without a global focus ring get the ice-cyan halo; inputs keep
   their own field focus treatment */
.kb-page button:focus-visible {
  outline: 2px solid var(--kb-ice);
  outline-offset: 1px;
}

/* ---------- head ---------- */

.fc-page .kb-head { align-items: center; }

.kb-board-chip {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 4px 11px 4px 9px;
  border: 1px solid var(--kb-hair);
  border-radius: 999px;
  background: var(--frost-panel-2);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.72);
  font-family: var(--kb-mono);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--kb-ink-2);
  white-space: nowrap;
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.kb-board-chip::before {
  content: "";
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 2px;
  background: var(--kb-ice);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.14);
}

.kb-head-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}

/* segmented ice-gradient view toggle */
.kb-viewtoggle {
  display: inline-flex;
  gap: 1px;
  padding: 1px;
  border: 1px solid var(--kb-hair-strong);
  border-radius: 10px;
  background: var(--kb-hair-soft);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.72), var(--frost-shadow);
  backdrop-filter: blur(10px) saturate(118%);
  -webkit-backdrop-filter: blur(10px) saturate(118%);
}
.kb-viewtoggle button {
  appearance: none;
  border: none;
  background: var(--frost-panel-2);
  color: var(--kb-ink-2);
  min-height: 30px;
  padding: 0 15px;
  border-radius: 8px;
  font-family: var(--kb-mono);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.18s ease, color 0.18s ease, box-shadow 0.18s ease;
}
.kb-viewtoggle button:hover {
  background: var(--frost-ice-wash);
  color: var(--kb-ice-deep);
}
.kb-viewtoggle button[aria-pressed="true"] {
  background: linear-gradient(180deg, var(--kb-ice) 0%, #0284c7 100%);
  color: #ffffff;
  box-shadow: var(--frost-glow);
}
.kb-viewtoggle button:focus-visible { outline: 2px solid var(--kb-ice); outline-offset: -2px; }
.kb-view-glyph { margin-right: 6px; opacity: 0.7; }
/* mono summary chip of the active tab's filter+sort config */
.kb-tab-summary {
  display: inline-block;
  margin-left: 8px;
  padding: 1px 7px;
  border: 1px solid rgba(255, 255, 255, 0.46);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.14);
  font: inherit;
  font-size: 8.5px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: currentColor;
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: 1px;
}
.kb-open { background: var(--frost-ice-wash); color: var(--kb-ice-deep); }

.kb-icon-btn {
  appearance: none;
  flex: none;
  width: 32px;
  height: 32px;
  border: 1px solid var(--kb-hair);
  border-radius: 9px;
  background: var(--frost-panel-2);
  color: var(--kb-ink-2);
  font-family: var(--kb-mono);
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
  transition: background 0.18s ease, border-color 0.18s ease, color 0.18s ease;
}
.kb-icon-btn:hover {
  background: var(--frost-ice-wash);
  border-color: rgba(14, 165, 233, 0.34);
  color: var(--kb-ice-deep);
}

.kb-add-view-wrap {
  position: relative;
  flex: none;
}
.kb-add-view-menu {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  z-index: 60;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 156px;
  padding: 5px;
  border: 1px solid var(--kb-hair);
  border-radius: 11px;
  background: linear-gradient(180deg, rgba(250, 252, 254, 0.96) 0%, rgba(239, 243, 247, 0.92) 100%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.75), var(--frost-shadow);
  backdrop-filter: blur(18px) saturate(120%);
  -webkit-backdrop-filter: blur(18px) saturate(120%);
}
.kb-add-view-menu button {
  appearance: none;
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 8px 10px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--kb-ink-2);
  font-family: var(--kb-mono);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  text-align: left;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}
.kb-add-view-menu button:hover,
.kb-add-view-menu button:focus-visible {
  background: var(--frost-ice-wash);
  color: var(--kb-ice-deep);
}
.kb-add-view-menu-glyph {
  font-size: 12px;
  opacity: 0.72;
}

/* ---------- action row ---------- */

.kb-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.kb-actions .spacer { flex: 1 1 auto; }
.kb-stat {
  font-family: var(--kb-mono);
  font-size: 10.5px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--kb-ink-3);
  white-space: nowrap;
}

/* ---------- body ---------- */

.fc-page .kb-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-height: 0;
}
.kb-body .error-text { margin: 0; }
.kb-loading {
  margin: 0;
  font-family: var(--kb-mono);
  font-size: 10.5px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--kb-ink-3);
}

/* ---------- board ---------- */

.kb-board {
  display: flex;
  align-items: stretch;
  gap: 14px;
  flex: 1 1 auto;
  min-height: 0;
  max-height: min(74vh, 820px);
  overflow-x: auto;
  overflow-y: hidden;
  padding: 2px 2px 6px;
  scrollbar-width: thin;
  scrollbar-color: rgba(15, 23, 42, 0.16) transparent;
}
.kb-board::-webkit-scrollbar { height: 8px; }
.kb-board::-webkit-scrollbar-track { background: transparent; }
.kb-board::-webkit-scrollbar-thumb {
  background: rgba(15, 23, 42, 0.16);
  border-radius: 999px;
}

/* ---------- column ---------- */

.kb-col {
  flex: 1 1 216px;
  min-width: 216px;
  max-width: 340px;
  display: flex;
  flex-direction: column;
  min-height: 0;
  border: 1px solid var(--kb-hair);
  border-radius: 14px;
  background: var(--kb-panel);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.72), var(--frost-shadow);
  backdrop-filter: blur(14px) saturate(118%);
  -webkit-backdrop-filter: blur(14px) saturate(118%);
  overflow: hidden;
  transition: border-color 0.18s ease, box-shadow 0.18s ease;
}
.kb-col.kb-col--drop {
  border-color: rgba(14, 165, 233, 0.5);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.72),
    rgba(14, 165, 233, 0.16) 0 0 0 3px,
    var(--frost-shadow);
}

.kb-col-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 11px 12px;
  border-bottom: 1px solid var(--kb-hair-soft);
  background: var(--frost-panel-3);
}
.kb-col-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 2px;
  background: var(--kb-ice);
}
.kb-col-dot.kb-col-dot--inbox { background: var(--kb-ice-bright); }
.kb-col-dot.kb-col-dot--backlog { background: #38bdf8; }
.kb-col-dot.kb-col-dot--doing { background: var(--kb-ice); }
.kb-col-dot.kb-col-dot--review { background: var(--kb-ice-deep); }
.kb-col-dot.kb-col-dot--done { background: var(--kb-teal); }
.kb-col-title {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--kb-steel);
  white-space: nowrap;
}
.kb-col-count {
  margin-left: auto;
  flex: none;
  padding: 1px 8px;
  border: 1px solid var(--kb-hair);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.72);
  font-family: var(--kb-mono);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.06em;
  font-variant-numeric: tabular-nums;
  color: var(--kb-ink-2);
}
.kb-col-add {
  appearance: none;
  flex: none;
  width: 24px;
  height: 24px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--kb-ink-3);
  font-family: var(--kb-mono);
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  transition: background 0.16s ease, border-color 0.16s ease, color 0.16s ease;
}
.kb-col-add:hover {
  background: var(--frost-ice-wash);
  border-color: rgba(14, 165, 233, 0.3);
  color: var(--kb-ice-deep);
}

.kb-col-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px;
  scrollbar-width: thin;
  scrollbar-color: rgba(15, 23, 42, 0.14) transparent;
}
.kb-col-body::-webkit-scrollbar { width: 6px; }
.kb-col-body::-webkit-scrollbar-thumb {
  background: rgba(15, 23, 42, 0.14);
  border-radius: 999px;
}

.kb-col-empty {
  flex: 0 0 auto;
  border: 1px dashed var(--kb-hair);
  border-radius: 10px;
  padding: 16px 10px;
  text-align: center;
  font-family: var(--kb-mono);
  font-size: 9.5px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--kb-ink-3);
}

.kb-col-foot {
  flex: none;
  padding: 0 10px 10px;
}
.kb-add-card {
  appearance: none;
  width: 100%;
  min-height: 34px;
  border: 1px dashed var(--kb-hair-strong);
  border-radius: 10px;
  background: transparent;
  color: var(--kb-ink-3);
  font-family: var(--kb-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  cursor: pointer;
  transition: border-color 0.16s ease, color 0.16s ease, background 0.16s ease;
}
.kb-add-card:hover {
  border-color: rgba(14, 165, 233, 0.5);
  color: var(--kb-ice-deep);
  background: var(--frost-ice-wash);
}

/* ---------- cards ---------- */

.kb-card {
  flex: 0 0 auto;
  border: 1px solid rgba(15, 23, 42, 0.08);
  border-radius: 10px;
  background: var(--kb-card-bg);
  backdrop-filter: blur(8px) saturate(115%);
  -webkit-backdrop-filter: blur(8px) saturate(115%);
  padding: 11px 12px 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  cursor: pointer;
  box-shadow: 0 1px 2px rgba(15, 32, 52, 0.04);
  transition: transform 0.16s ease, border-color 0.16s ease, box-shadow 0.16s ease,
    background 0.16s ease;
}
.kb-card:hover {
  transform: translateY(-1px);
  border-color: rgba(14, 165, 233, 0.32);
  background: rgba(252, 253, 255, 0.88);
  box-shadow: var(--frost-shadow);
}
.kb-card.is-dragging { opacity: 0.45; }

.kb-card-top {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.kb-card-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.38;
  color: var(--kb-ink);
}
.kb-card-desc {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--kb-ink-2);
}
.kb-card-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

/* chips: hairline pills — cyan for fields, teal for agents, steel for dates */
.kb-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  padding: 2px 9px;
  border: 1px solid var(--kb-hair);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.7);
  font-family: var(--kb-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--kb-ink-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.kb-chip--due { font-variant-numeric: tabular-nums; }
.kb-chip--agent {
  border-color: rgba(20, 184, 166, 0.34);
  background: var(--frost-teal-wash);
  color: #0f766e;
}
.kb-chip--field {
  border-color: rgba(14, 165, 233, 0.26);
  background: var(--frost-ice-wash);
  color: var(--kb-ice-deep);
}
/* priority ramp — steel, ice, deep ice */
.kb-chip--p1 { border-color: var(--kb-hair-strong); color: var(--kb-ink-2); }
.kb-chip--p2 {
  border-color: rgba(14, 165, 233, 0.38);
  background: var(--frost-ice-wash);
  color: var(--kb-ice-deep);
}
.kb-chip--p3 {
  border-color: transparent;
  background: linear-gradient(180deg, var(--kb-ice) 0%, #0284c7 100%);
  color: #ffffff;
  box-shadow: var(--frost-glow);
}

/* ---------- move row ---------- */

.kb-card-move {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  border-top: 1px solid var(--kb-hair-soft);
  padding-top: 9px;
}
.kb-move-label {
  font-family: var(--kb-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--kb-ink-3);
}
.kb-move-btn {
  appearance: none;
  padding: 2px 9px;
  border: 1px solid var(--kb-hair);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.6);
  color: var(--kb-ink-2);
  font-family: var(--kb-mono);
  font-size: 9.5px;
  letter-spacing: 0.04em;
  cursor: pointer;
  transition: border-color 0.16s ease, color 0.16s ease, background 0.16s ease;
}
.kb-move-btn:hover {
  border-color: rgba(14, 165, 233, 0.4);
  background: var(--frost-ice-wash);
  color: var(--kb-ice-deep);
}

/* ---------- table view ---------- */

.kb-table-panel {
  flex: 1 1 auto;
  min-height: 0;
  max-height: min(74vh, 820px);
  overflow: auto;
  border: 1px solid var(--kb-hair);
  border-radius: 14px;
  background: var(--kb-panel);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.72), var(--frost-shadow);
  backdrop-filter: blur(14px) saturate(118%);
  -webkit-backdrop-filter: blur(14px) saturate(118%);
  scrollbar-width: thin;
  scrollbar-color: rgba(15, 23, 42, 0.16) transparent;
}
.kb-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}
.kb-table th {
  position: sticky;
  top: 0;
  z-index: 1;
  text-align: left;
  padding: 10px 12px;
  background: var(--frost-panel-3);
  border-bottom: 1px solid var(--kb-hair);
  font-family: var(--kb-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--kb-ink-3);
  white-space: nowrap;
}
.kb-table td {
  padding: 6px 12px;
  border-bottom: 1px solid var(--kb-hair-soft);
  vertical-align: middle;
  color: var(--kb-ink-2);
}
.kb-table tbody tr:hover td { background: rgba(255, 255, 255, 0.55); }
.kb-table tbody tr:last-child td { border-bottom: none; }
.kb-table :is(.cell-input, .cell-field input, .cell-field select) {
  min-height: 30px;
  padding: 5px 8px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  font-family: inherit;
  font-size: 12.5px;
  color: var(--kb-ink);
  transition: border-color 0.16s ease, background 0.16s ease, box-shadow 0.16s ease;
}
.kb-table :is(.cell-input, .cell-field input, .cell-field select):hover {
  border-color: var(--kb-hair);
  background: rgba(255, 255, 255, 0.72);
}
.kb-table :is(.cell-input, .cell-field input, .cell-field select):focus {
  outline: none;
  border-color: rgba(14, 165, 233, 0.5);
  background: var(--frost-panel-flat);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.12);
}
.kb-table .cell-field { min-width: 132px; }
.kb-table .cell-title { font-weight: 600; color: var(--kb-ink); }
.kb-table-note {
  margin: 0;
  padding: 18px;
  font-family: var(--kb-mono);
  font-size: 10.5px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--kb-ink-3);
  text-align: center;
}

/* ---------- modal forms ---------- */

.kb-page .modal { border-radius: 14px; }
.kb-page .field-custom-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 12px 14px;
  margin-top: 4px;
  padding-top: 14px;
  border-top: 1px solid var(--kb-hair-soft);
}
.kb-page .field-custom-grid .field { margin: 0; }
.kb-page .modal-actions { gap: 10px; }
.kb-page .modal-actions .spacer { flex: 1 1 auto; }

/* multi-select chips inside the editor and the table */
.kb-page .field-chips .chip {
  display: inline-flex;
  align-items: center;
  padding: 3px 10px;
  min-height: 26px;
  border: 1px solid var(--kb-hair);
  border-radius: 999px;
  background: var(--frost-panel-2);
  color: var(--kb-ink-2);
  font-family: var(--kb-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  cursor: pointer;
  transition: border-color 0.16s ease, color 0.16s ease, background 0.16s ease;
}
.kb-page .field-chips .chip:hover {
  border-color: rgba(14, 165, 233, 0.42);
  background: var(--frost-ice-wash);
  color: var(--kb-ice-deep);
}
.kb-page .field-chips .chip.chip-multi-active {
  border-color: transparent;
  background: linear-gradient(180deg, var(--kb-ice) 0%, #0284c7 100%);
  color: #ffffff;
  box-shadow: var(--frost-glow);
}

/* field manager rows live inside the modal — keep them off the legacy chip */
.kb-page .field-manager-row .chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 9px;
  border: 1px solid rgba(14, 165, 233, 0.26);
  border-radius: 999px;
  background: var(--frost-ice-wash);
  color: var(--kb-ice-deep);
  font-family: var(--kb-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}
.kb-page .field-options-inline {
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  width: auto;
  flex: 1 1 auto;
  min-width: 200px;
}
.kb-page .field-manager-row {
  border-color: var(--kb-hair);
  background: var(--frost-panel-flat);
}
.kb-page .field-manager-add {
  border-style: solid;
  border-color: var(--kb-hair);
  background: var(--frost-panel-2);
  color: inherit;
  cursor: default;
}
.kb-page .field-manager-add:hover {
  border-color: var(--kb-hair);
  background: var(--frost-panel-2);
  color: inherit;
}

/* ---------- filter / sort controls ---------- */

.kb-config-label {
  font-family: var(--kb-mono);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--frost-ink-2);
}

.kb-mutators {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.kb-summary {
  display: inline-flex;
  align-items: center;
  max-width: 340px;
  padding: 4px 11px;
  border: 1px solid rgba(14, 165, 233, 0.26);
  border-radius: 999px;
  background: var(--frost-ice-wash);
  font-family: var(--kb-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--kb-ice-deep);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.kb-popover {
  position: absolute;
  z-index: 40;
  top: calc(100% + 8px);
  left: 0;
  min-width: 320px;
  padding: 13px 14px 14px;
  border: 1px solid var(--kb-hair);
  border-radius: 12px;
  background: linear-gradient(180deg, rgba(250, 252, 254, 0.96) 0%, rgba(239, 243, 247, 0.92) 100%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.72), var(--frost-shadow);
  backdrop-filter: blur(18px) saturate(120%);
  -webkit-backdrop-filter: blur(18px) saturate(120%);
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.kb-popover-head {
  display: flex;
  align-items: center;
}
.kb-popover-title {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--kb-steel);
}
.kb-popover-close {
  margin-left: auto;
  appearance: none;
  border: 1px solid var(--kb-hair);
  border-radius: 7px;
  background: var(--frost-panel-2);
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
  background: var(--frost-ice-wash);
}
.kb-rule-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.kb-rule-row select,
.kb-rule-row input {
  min-height: 30px;
  padding: 5px 8px;
  border: 1px solid var(--kb-hair);
  border-radius: 8px;
  background: var(--frost-panel-flat);
  color: var(--kb-ink);
  font-family: inherit;
  font-size: 12px;
}
.kb-rule-row select:focus,
.kb-rule-row input:focus {
  outline: none;
  border-color: rgba(14, 165, 233, 0.5);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.12);
}
.kb-rule-attr { flex: 0 0 auto; min-width: 130px; }
.kb-rule-op { flex: 0 0 auto; min-width: 90px; }
.kb-rule-value { flex: 1 1 110px; min-width: 100px; }
.kb-rule-x {
  appearance: none;
  flex: none;
  width: 24px;
  height: 24px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--kb-ink-3);
  font-family: var(--kb-mono);
  cursor: pointer;
}
.kb-rule-x:hover { color: #be123c; border-color: rgba(225, 29, 72, 0.28); }
.kb-popover-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 2px;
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
  border: 1px solid var(--kb-hair);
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
  background: var(--frost-ice-wash);
}
.kb-and-note {
  font-family: var(--kb-mono);
  font-size: 9px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--kb-ink-3);
}

/* remind + assigned chips on cards */
.kb-chip--remind {
  border-color: rgba(14, 165, 233, 0.36);
  background: var(--frost-ice-wash);
  color: var(--kb-ice-deep);
  letter-spacing: 0.14em;
}
.kb-chip--assigned {
  border-color: var(--kb-hair-strong);
  background: var(--frost-panel-2);
  color: var(--kb-ink-2);
}

/* ---------- narrow screens ---------- */

@media (max-width: 760px) {
  .kb-head-right { margin-left: 0; width: 100%; }
  .kb-actions .btn { flex: 1 1 auto; }
}
`;

/** A custom-field definition on a board (Notion-database style). */
type CardField = {
  id: string;
  name: string;
  type: "date" | "time" | "select" | "multi_select" | "agent" | "member";
  options?: { id: string; label: string }[];
  position?: number;
};

/** A saved view of a board (kanban or table). */
type BoardView = {
  id: string;
  name: string;
  viewType: "kanban" | "table";
  config?: Record<string, unknown>;
  position?: number;
};

/** Card plus the custom-field values map the detailed board endpoint returns. */
type WorkingCard = Card & {
  remindAt?: string | null; // first-class remind timestamp (ISO)
  assignedTo?: string | null; // first-class assignment: "user" or an agent id
  customFields?: Record<string, unknown>;
};

type CustomFieldValue = string | number | string[];

type BoardResponse = {
  board: { id: string; name: string; createdAt?: string };
  cards: WorkingCard[];
  fields?: CardField[];
  views?: BoardView[];
};

type CardDraft = {
  title: string;
  description: string;
  column: CardColumn;
  priority: number;
  dueDate: string; // yyyy-mm-dd
  remindAt: string; // datetime-local, "" clears
  assignedTo: string; // "user" or an agent id, "" unassigned
  customFields: Record<string, CustomFieldValue>;
};

const emptyDraft: CardDraft = {
  title: "",
  description: "",
  column: "inbox",
  priority: 0,
  dueDate: "",
  remindAt: "",
  assignedTo: "",
  customFields: {},
};

function toDraft(card: WorkingCard, fields: CardField[]): CardDraft {
  const source = (card.customFields ?? {}) as Record<string, unknown>;
  const customFields: Record<string, CustomFieldValue> = {};
  for (const field of fields) {
    const value = source[field.id];
    if (value === undefined || value === null) continue;
    if (field.type === "multi_select") {
      customFields[field.id] = Array.isArray(value) ? value : [];
    } else if (field.type === "date" && typeof value === "string") {
      customFields[field.id] = value.slice(0, 10);
    } else if (typeof value === "string" || typeof value === "number") {
      customFields[field.id] = value;
    }
  }
  return {
    title: card.title,
    description: card.description ?? "",
    column: card.column,
    priority: card.priority,
    dueDate: card.dueDate ? card.dueDate.slice(0, 10) : "",
    remindAt: toLocalInput(card.remindAt),
    assignedTo: card.assignedTo ?? "",
    customFields,
  };
}

function draftToBody(draft: CardDraft) {
  const customFields: Record<string, CustomFieldValue> = {};
  for (const [id, value] of Object.entries(draft.customFields)) {
    if (Array.isArray(value)) {
      if (value.length > 0) customFields[id] = value;
    } else if (typeof value === "string") {
      if (value.trim()) customFields[id] = value.trim();
    } else if (value !== undefined && value !== null) {
      customFields[id] = value;
    }
  }
  return {
    title: draft.title,
    description: draft.description.trim() ? draft.description.trim() : null,
    priority: draft.priority,
    dueDate: draft.dueDate
      ? new Date(`${draft.dueDate}T00:00:00Z`).toISOString()
      : null,
    remindAt: fromLocalInput(draft.remindAt),
    assignedTo: draft.assignedTo || null,
    customFields,
  };
}

type MultiSelectEditorProps = {
  value: string[];
  options: { id: string; label: string }[];
  onChange: (value: string[]) => void;
};

function MultiSelectEditor({ value, options, onChange }: MultiSelectEditorProps) {
  function toggle(optionId: string) {
    if (value.includes(optionId)) {
      onChange(value.filter((id) => id !== optionId));
    } else {
      onChange([...value, optionId]);
    }
  }
  return (
    <div className="field-chips" role="group">
      {options.map((option) => {
        const selected = value.includes(option.id);
        return (
          <button
            key={option.id}
            type="button"
            className={`chip chip-multi ${selected ? "chip-multi-active" : ""}`}
            aria-pressed={selected}
            onClick={() => toggle(option.id)}
          >
            {selected ? "✓ " : ""}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

type CustomFieldInputProps = {
  field: CardField;
  value: CustomFieldValue | undefined;
  onChange: (value: CustomFieldValue) => void;
  agents: Agent[];
};

function CustomFieldInput({ field, value, onChange, agents }: CustomFieldInputProps) {
  const options = field.options ?? [];
  switch (field.type) {
    case "date":
      return (
        <input
          type="date"
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    case "time":
      return (
        <input
          type="time"
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    case "select":
      return (
        <select
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">—</option>
          {options.map((option) => (
            <option key={option.id} value={option.id || option.label}>
              {option.label}
            </option>
          ))}
        </select>
      );
    case "multi_select":
      return (
        <MultiSelectEditor
          value={Array.isArray(value) ? value : []}
          options={options}
          onChange={onChange}
        />
      );
    case "agent": {
      const active = agents.filter((a) => a.active);
      return (
        <select
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">—</option>
          {active.map((a) => (
            <option key={a.id} value={a.name}>
              {a.name}
            </option>
          ))}
        </select>
      );
    }
    case "member":
    default:
      return (
        <input
          type="text"
          placeholder="Name…"
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
        />
      );
  }
}

export function KanbanPage() {
  const [boards, setBoards] = useState<Board[]>([]);
  const [boardId, setBoardId] = useState<string | null>(null);
  const [boardName, setBoardName] = useState("");
  const [cards, setCards] = useState<WorkingCard[]>([]);
  const [fields, setFields] = useState<CardField[]>([]);
  const [views, setViews] = useState<BoardView[]>([]);
  const [activeViewId, setActiveViewId] = useState<string | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [boardModalOpen, setBoardModalOpen] = useState(false);
  const [newBoardName, setNewBoardName] = useState("");
  const [fieldModalOpen, setFieldModalOpen] = useState(false);
  const [cardModal, setCardModal] = useState<
    | { mode: "create"; column: CardColumn }
    | { mode: "edit"; card: WorkingCard }
    | null
  >(null);
  const [draft, setDraft] = useState<CardDraft>(emptyDraft);
  const [deleteTarget, setDeleteTarget] = useState<WorkingCard | null>(null);
  const [dragCardId, setDragCardId] = useState<string | null>(null);
  const [dropColumn, setDropColumn] = useState<CardColumn | null>(null);
  const [tableDrafts, setTableDrafts] = useState<
    Record<string, { title: string; description: string }>
  >({});

  const activeAgents = useMemo(() => agents.filter((a) => a.active), [agents]);

  const loadBoards = useCallback(async (): Promise<Board[]> => {
    const res = await api<{ boards: Board[] }>("/api/user/boards");
    setBoards(res.boards);
    setBoardId((current) => {
      if (current && res.boards.some((b) => b.id === current)) return current;
      return res.boards[0]?.id ?? "main";
    });
    return res.boards;
  }, []);

  const loadBoard = useCallback(async (id: string) => {
    const res = await api<BoardResponse>(`/api/user/boards/${id}`);
    setBoardName(res.board?.name ?? "");
    setCards(res.cards ?? []);
    setFields(res.fields ?? []);
    setViews(res.views ?? []);
    setActiveViewId((prev) => {
      if (prev && res.views?.some((v) => v.id === prev)) return prev;
      return res.views?.[0]?.id ?? null;
    });
    setTableDrafts({});
  }, []);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      let agentRes: { agents: Agent[] };
      try {
        agentRes = await api<{ agents: Agent[] }>("/api/user/agents");
      } catch {
        agentRes = { agents: [] };
      }
      const boardList = await loadBoards();
      if (boardList.length > 0) setAgents(agentRes.agents);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load kanban.");
    } finally {
      setLoading(false);
    }
  }, [loadBoards]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    if (!boardId) return;
    void loadBoard(boardId).catch((err) => {
      setCards([]);
      setFields([]);
      setViews([]);
      setError(err instanceof Error ? err.message : "Failed to load board.");
    });
  }, [boardId, loadBoard]);

  const activeView = useMemo(
    () => views.find((v) => v.id === activeViewId) ?? null,
    [views, activeViewId]
  );
  const tableMode = activeView?.viewType === "table";

  /* ---------- view config (filters + sorts, db-backed on the view row) ---------- */

  const [popover, setPopover] = useState<"filter" | "sort" | null>(null);
  const [ruleDrafts, setRuleDrafts] = useState<ViewFilter[]>([]);
  const [sortDrafts, setSortDrafts] = useState<ViewSort[]>([]);
  const [addViewMenuOpen, setAddViewMenuOpen] = useState(false);
  const addViewMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!addViewMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAddViewMenuOpen(false);
    };
    const onDown = (e: MouseEvent) => {
      if (
        addViewMenuRef.current &&
        !addViewMenuRef.current.contains(e.target as Node)
      ) {
        setAddViewMenuOpen(false);
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [addViewMenuOpen]);

  const viewConfig = useMemo<ViewConfigBag>(() => {
    const cfg = activeView?.config as ViewConfigBag | undefined;
    if (cfg && typeof cfg === "object") return cfg;
    return {};
  }, [activeView]);

  const filtAttrs = useMemo<FiltAttr[]>(() => {
    const list: FiltAttr[] = [
      { code: "column", label: "Status", kind: "column" },
      { code: "priority", label: "Priority", kind: "priority" },
      { code: "dueDate", label: "Due", kind: "date", cardKey: "dueDate" },
      { code: "remindAt", label: "Remind", kind: "datetime", cardKey: "remindAt" },
      { code: "assignedTo", label: "Assigned", kind: "assigned" },
      { code: "updatedAt", label: "Updated", kind: "datetime" },
    ];
    for (const field of fields) {
      list.push({
        code: `field:${field.id}`,
        label: field.name,
        kind: field.type === "date" || field.type === "time" ? "date" : "text",
        fieldId: field.id,
        fieldType: field.type,
      });
    }
    return list;
  }, [fields]);

  const assignedName = useCallback(
    (value: string | null | undefined): string => {
      if (!value) return "";
      if (value === "user") return "Me";
      return agents.find((a) => a.id === value)?.name ?? value;
    },
    [agents]
  );

  const visibleCards = useMemo(
    () =>
      applySorts(
        applyFilters(cards, viewConfig.filters ?? [], filtAttrs),
        viewConfig.sorts ?? [],
        filtAttrs
      ),
    [cards, viewConfig, filtAttrs]
  );

  const summaryChip = useMemo(() => configSummary(viewConfig, filtAttrs), [viewConfig, filtAttrs]);

  function openPopover(kind: "filter" | "sort") {
    if (kind === "filter") setRuleDrafts((viewConfig.filters ?? []).map((f) => ({ ...f })));
    if (kind === "sort") setSortDrafts((viewConfig.sorts ?? []).map((s) => ({ ...s })));
    setPopover(kind);
  }

  async function saveConfig(next: {
    filters?: ViewFilter[];
    sorts?: ViewSort[];
    clearFilters?: boolean;
  }) {
    if (!boardId || !activeView) return;
    const merged = {
      ...(activeView.config ?? {}),
      filters: next.clearFilters ? [] : next.filters ?? viewConfig.filters ?? [],
      sorts: next.sorts ?? viewConfig.sorts ?? [],
    };
    try {
      const res = await api<{ view: { id: string; config: Record<string, unknown> } }>(
        `/api/user/views/${activeView.id}`,
        { method: "PATCH", body: JSON.stringify({ config: merged }) }
      );
      setViews((prev) =>
        prev.map((v) => (v.id === res.view.id ? { ...v, config: res.view.config } : v))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save view config.");
    }
    setPopover(null);
  }

  const byColumn = useMemo(() => {
    const map = new Map<CardColumn, WorkingCard[]>();
    for (const col of CARD_COLUMNS) map.set(col, []);
    for (const card of visibleCards) map.get(card.column)?.push(card);
    for (const list of map.values())
      list.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    return map;
  }, [visibleCards]);

  async function createBoard(e: FormEvent) {
    e.preventDefault();
    if (!newBoardName.trim()) return;
    try {
      const res = await api<{ board: Board }>("/api/user/boards", {
        method: "POST",
        body: JSON.stringify({ name: newBoardName.trim() }),
      });
      setBoardModalOpen(false);
      setNewBoardName("");
      await loadBoards();
      setBoardId(res.board.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create board.");
    }
  }

  async function addView(kind: "kanban" | "table") {
    if (!boardId) return;
    setAddViewMenuOpen(false);
    try {
        const baseName = kind === "table" ? "Table" : "Board";
        const sameKind = views.filter((v) => v.viewType === kind);
        const name =
          sameKind.length === 0 ? baseName : `${baseName} ${sameKind.length + 1}`;
        const res = await api<{ view: BoardView }>(
        `/api/user/boards/${boardId}/views`,
        {
          method: "POST",
          body: JSON.stringify({
            name,
            viewType: kind,
            config: {},
            position: views.length + 1,
          }),
        }
      );
      setViews((prev) => [...prev, res.view]);
      setActiveViewId(res.view.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add view.");
    }
  }

  function openCreate(column: CardColumn) {
    setDraft({ ...emptyDraft, column });
    setCardModal({ mode: "create", column });
  }

  function openEdit(card: WorkingCard) {
    setDraft(toDraft(card, fields));
    setCardModal({ mode: "edit", card });
  }

  async function saveCard(e: FormEvent) {
    e.preventDefault();
    if (!cardModal || !boardId) return;
    try {
      if (cardModal.mode === "create") {
        await api(`/api/user/boards/${boardId}/cards`, {
          method: "POST",
          body: JSON.stringify({ ...draftToBody(draft), column: draft.column }),
        });
      } else {
        await api(`/api/user/cards/${cardModal.card.id}`, {
          method: "PATCH",
          body: JSON.stringify(draftToBody(draft)),
        });
      }
      setCardModal(null);
      await loadBoard(boardId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save card.");
    }
  }

  async function confirmDelete() {
    if (!deleteTarget || !boardId) return;
    try {
      await api(`/api/user/cards/${deleteTarget.id}`, { method: "DELETE" });
      setDeleteTarget(null);
      setCardModal(null);
      await loadBoard(boardId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete card.");
    }
  }

  async function moveCard(cardId: string, column: CardColumn) {
    if (!boardId) return;
    const card = cards.find((c) => c.id === cardId);
    if (!card || card.column === column) return;
    setCards((prev) =>
      prev.map((c) => (c.id === cardId ? { ...c, column } : c))
    );
    try {
      await api(`/api/user/cards/${cardId}/move`, {
        method: "PATCH",
        body: JSON.stringify({ column }),
      });
      await loadBoard(boardId);
    } catch {
      try {
        await api(`/api/user/cards/${cardId}`, {
          method: "PATCH",
          body: JSON.stringify({ column }),
        });
        await loadBoard(boardId);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to move card.");
        await loadBoard(boardId);
      }
    }
  }

  async function patchCard(card: WorkingCard, updates: Record<string, unknown>) {
    if (!boardId) return;
    setCards((prev) =>
      prev.map((c) =>
        c.id === card.id ? { ...c, ...(updates as Partial<WorkingCard>) } : c
      )
    );
    try {
      await api(`/api/user/cards/${card.id}`, {
        method: "PATCH",
        body: JSON.stringify(updates),
      });
      await loadBoard(boardId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update card.");
      await loadBoard(boardId);
    }
  }

  function fieldDisplay(field: CardField, value: unknown): string {
    if (value === undefined || value === null) return "";
    if (field.type === "select") {
      const option = field.options?.find(
        (o) => o.id === value || o.label === value
      );
      if (option) return option.label;
    }
    if (field.type === "multi_select" && Array.isArray(value)) {
      return value
        .map(
          (v) =>
            field.options?.find(
              (o) => o.id === v || o.label === v
            )?.label ?? String(v)
        )
        .join(", ");
    }
    return String(value);
  }

  const canShowBoard = boards.length > 0 && !!boardId;
  const totalCards = cards.length;

  return (
    <div className="fc-page kb-page">
      <style>{PAGE_CSS}</style>

      <header className="fc-head kb-head">
        <h1 className="fc-title">Task board</h1>
        <span className="kb-board-chip" title={boardName || "Board"}>
          {boardName || "Board"}
        </span>

        <div className="kb-head-right">
          {views.length > 0 && (
            <div className="kb-viewtoggle" role="group" aria-label="Board views">
              {views.map((view) => (
                <button
                  key={view.id}
                  type="button"
                  aria-pressed={view.id === activeViewId}
                  onClick={() => setActiveViewId(view.id)}
                >
                  <span className="kb-view-glyph" aria-hidden="true">
                    {view.viewType === "table" ? "▤" : "▦"}
                  </span>
                  {view.name}
                  {view.id === activeViewId &&
                    summaryChip && <span className="kb-tab-summary">{summaryChip}</span>}
                </button>
              ))}
            </div>
          )}
          <div className="kb-add-view-wrap" ref={addViewMenuRef}>
            <button
              type="button"
              className="kb-icon-btn"
              onClick={() => setAddViewMenuOpen((open) => !open)}
              title="Add view"
              aria-label="Add view"
              aria-haspopup="menu"
              aria-expanded={addViewMenuOpen}
            >
              +
            </button>
            {addViewMenuOpen && (
              <div className="kb-add-view-menu" role="menu" aria-label="Create view">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void addView("kanban")}
                >
                  <span className="kb-add-view-menu-glyph" aria-hidden="true">
                    ▦
                  </span>
                  Board
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void addView("table")}
                >
                  <span className="kb-add-view-menu-glyph" aria-hidden="true">
                    ▤
                  </span>
                  Table
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {canShowBoard && (
        <div className="kb-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => openCreate("inbox")}
          >
            + New card
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => setFieldModalOpen(true)}
          >
            Fields
          </button>
          <div className="kb-mutators">
            <button
              type="button"
              className={`btn btn-ghost${popover === "filter" ? " kb-open" : ""}`}
              onClick={() => (popover === "filter" ? setPopover(null) : openPopover("filter"))}
              aria-expanded={popover === "filter"}
            >
              Filter
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => (popover === "sort" ? setPopover(null) : openPopover("sort"))}
              aria-expanded={popover === "sort"}
            >
              Sort
            </button>
            {(viewConfig.filters?.length || viewConfig.sorts?.length) ? (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => void saveConfig({ clearFilters: true, sorts: [] })}
                title="Clear the filters and sorts of this tab"
              >
                Reset
              </button>
            ) : null}
            {summaryChip && <span className="kb-summary">{summaryChip}</span>}
            {popover === "filter" && (
              <div className="kb-popover">
                <div className="kb-popover-head">
                  <span className="kb-popover-title">Filter · this tab</span>
                  <button
                    type="button"
                    className="kb-popover-close"
                    onClick={() => setPopover(null)}
                  >
                    esc
                  </button>
                </div>
                {ruleDrafts.map((rule, i) => {
                  const attr = filtAttrs.find((a) => a.code === rule.attr);
                  const opsAllowed =
                    attr?.kind === "column" || attr?.kind === "priority" || attr?.kind === "assigned"
                      ? OPS_FOR_PICK
                      : attr?.kind === "date" || attr?.kind === "datetime"
                        ? OPS_FOR_DATE
                        : OPS_FOR_TEXT;
                  return (
                    <div className="kb-rule-row" key={i}>
                      <select
                        className="kb-rule-attr"
                        value={rule.attr}
                        onChange={(e) =>
                          setRuleDrafts((prev) =>
                            prev.map((r, j) =>
                              j === i ? { attr: e.target.value, op: "is", value: "" } : r
                            )
                          )
                        }
                      >
                        {filtAttrs.map((a) => (
                          <option key={a.code} value={a.code}>
                            {a.label}
                          </option>
                        ))}
                      </select>
                      <select
                        className="kb-rule-op"
                        value={rule.op}
                        onChange={(e) =>
                          setRuleDrafts((prev) =>
                            prev.map((r, j) =>
                              j === i
                                ? { ...r, op: e.target.value as FilterOp }
                                : r
                            )
                          )
                        }
                      >
                        {OPS.filter((o) => (opsAllowed as readonly string[]).includes(o.value)).map(
                          (o) => (
                            <option key={o.value} value={o.value}>
                              {o.label}
                            </option>
                          )
                        )}
                      </select>
                      {rule.op !== "is_empty" && (
                        <>
                          {attr?.kind === "column" ? (
                            <select
                              className="kb-rule-value"
                              value={rule.value ?? ""}
                              onChange={(e) =>
                                setRuleDrafts((prev) =>
                                  prev.map((r, j) => (j === i ? { ...r, value: e.target.value } : r))
                                )
                              }
                            >
                              {CARD_COLUMNS.map((col) => (
                                <option key={col} value={col}>
                                  {COLUMN_LABELS[col]}
                                </option>
                              ))}
                            </select>
                          ) : attr?.kind === "priority" ? (
                            <select
                              className="kb-rule-value"
                              value={rule.value ?? ""}
                              onChange={(e) =>
                                setRuleDrafts((prev) =>
                                  prev.map((r, j) => (j === i ? { ...r, value: e.target.value } : r))
                                )
                              }
                            >
                              {PRIORITY_LABELS.map((label, p) => (
                                <option key={label} value={String(p)}>
                                  {label}
                                </option>
                              ))}
                            </select>
                          ) : attr?.kind === "assigned" ? (
                            <select
                              className="kb-rule-value"
                              value={rule.value ?? ""}
                              onChange={(e) =>
                                setRuleDrafts((prev) =>
                                  prev.map((r, j) => (j === i ? { ...r, value: e.target.value } : r))
                                )
                              }
                            >
                              <option value="user">Me</option>
                              {activeAgents.map((a) => (
                                <option key={a.id} value={a.id}>
                                  {a.name}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              className="kb-rule-value"
                              type={attr?.kind === "date" || attr?.kind === "datetime" ? "date" : "text"}
                              value={rule.value ?? ""}
                              onChange={(e) =>
                                setRuleDrafts((prev) =>
                                  prev.map((r, j) => (j === i ? { ...r, value: e.target.value } : r))
                                )
                              }
                            />
                          )}
                        </>
                      )}
                      <button
                        type="button"
                        className="kb-rule-x"
                        aria-label="Remove rule"
                        onClick={() => setRuleDrafts((prev) => prev.filter((_, j) => j !== i))}
                      >
                        x
                      </button>
                    </div>
                  );
                })}
                {ruleDrafts.length > 0 && (
                  <span className="kb-and-note">rules combine with AND</span>
                )}
                <div className="kb-popover-foot">
                  <button
                    type="button"
                    className="kb-preset-btn"
                    onClick={() => setRuleDrafts((prev) => [...prev, { attr: "column", op: "is", value: "" }])}
                  >
                    + rule
                  </button>
                  <span className="spacer" style={{ flex: 1 }} />
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void saveConfig({ clearFilters: true })}
                  >
                    Clear
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void saveConfig({ filters: ruleDrafts })}
                  >
                    Apply
                  </button>
                </div>
              </div>
            )}
            {popover === "sort" && (
              <div className="kb-popover">
                <div className="kb-popover-head">
                  <span className="kb-popover-title">Sort · this tab</span>
                  <button
                    type="button"
                    className="kb-popover-close"
                    onClick={() => setPopover(null)}
                  >
                    esc
                  </button>
                </div>
                {sortDrafts.map((sort, i) => (
                  <div className="kb-rule-row" key={i}>
                    <select
                      className="kb-rule-attr"
                      value={sort.attr}
                      onChange={(e) =>
                        setSortDrafts((prev) =>
                          prev.map((s, j) => (j === i ? { ...s, attr: e.target.value } : s))
                        )
                      }
                    >
                      {filtAttrs.map((a) => (
                        <option key={a.code} value={a.code}>
                          {a.label}
                        </option>
                      ))}
                    </select>
                    <select
                      className="kb-rule-op"
                      value={sort.dir}
                      onChange={(e) =>
                        setSortDrafts((prev) =>
                          prev.map((s, j) =>
                            j === i ? { ...s, dir: e.target.value as "asc" | "desc" } : s
                          )
                        )
                      }
                    >
                      <option value="asc">asc</option>
                      <option value="desc">desc</option>
                    </select>
                    <button
                      type="button"
                      className="kb-rule-x"
                      aria-label="Remove sort"
                      onClick={() => setSortDrafts((prev) => prev.filter((_, j) => j !== i))}
                    >
                      x
                    </button>
                  </div>
                ))}
                <div className="kb-rule-row">
                  <span className="kb-preset-label">Presets</span>
                  {SORT_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      className="kb-preset-btn"
                      onClick={() => setSortDrafts(preset.sorts.map((s) => ({ ...s })))}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <div className="kb-popover-foot">
                  <span className="spacer" style={{ flex: 1 }} />
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void saveConfig({ sorts: [] })}
                  >
                    Clear
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void saveConfig({ sorts: sortDrafts.slice(0, 2) })}
                  >
                    Apply
                  </button>
                </div>
              </div>
            )}
          </div>
          <span className="spacer" />
          <span className="kb-stat">
            {totalCards} card{totalCards === 1 ? "" : "s"} · {fields.length} field
            {fields.length === 1 ? "" : "s"}
          </span>
        </div>
      )}

      <div className="fc-body kb-body">
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}

        {loading && canShowBoard && <p className="kb-loading">Loading board…</p>}

        {!loading && boards.length === 0 && (
          <div className="empty-state">
            <p>No boards yet. Create your first board to get started.</p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setBoardModalOpen(true)}
            >
              New board
            </button>
          </div>
        )}

        {canShowBoard && !tableMode && (
          <div className="kb-board" style={{ minHeight: 420 }}>
            {CARD_COLUMNS.map((column) => (
              <section
                key={column}
                className={`kb-col ${
                  dropColumn === column ? "kb-col--drop" : ""
                }`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDropColumn(column);
                }}
                onDragLeave={() => setDropColumn((c) => (c === column ? null : c))}
                onDrop={(e) => {
                  e.preventDefault();
                  setDropColumn(null);
                  const id = e.dataTransfer.getData("text/card-id") || dragCardId;
                  if (id) void moveCard(id, column);
                  setDragCardId(null);
                }}
              >
                <div className="kb-col-head">
                  <span
                    className={`kb-col-dot kb-col-dot--${column}`}
                    aria-hidden="true"
                  />
                  <h2 className="kb-col-title">{COLUMN_LABELS[column]}</h2>
                  <span className="kb-col-count">
                    {String(byColumn.get(column)?.length ?? 0).padStart(2, "0")}
                  </span>
                  <button
                    type="button"
                    className="kb-col-add"
                    onClick={() => openCreate(column)}
                    aria-label={`New card in ${COLUMN_LABELS[column]}`}
                    title={`New card in ${COLUMN_LABELS[column]}`}
                  >
                    +
                  </button>
                </div>

                <div className="kb-col-body">
                  {(byColumn.get(column) ?? []).map((card) => (
                    <article
                      key={card.id}
                      className={`kb-card ${
                        dragCardId === card.id ? "is-dragging" : ""
                      }`}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData("text/card-id", card.id);
                        e.dataTransfer.effectAllowed = "move";
                        setDragCardId(card.id);
                      }}
                      onDragEnd={() => {
                        setDragCardId(null);
                        setDropColumn(null);
                      }}
                      onClick={() => openEdit(card)}
                    >
                      <div className="kb-card-top">
                        {card.priority > 0 && (
                          <span className={`kb-chip kb-chip--p${card.priority}`}>
                            {PRIORITY_LABELS[card.priority]}
                          </span>
                        )}
                        {card.dueDate && (
                          <span className="kb-chip kb-chip--due">
                            {formatDue(card.dueDate)}
                          </span>
                        )}
                        {card.remindAt && (
                          <span
                            className="kb-chip kb-chip--remind"
                            title={`Remind at ${timeFor(card.remindAt)}`}
                          >
                            REMIND {formatDue(card.remindAt)}
                          </span>
                        )}
                      </div>

                      <h3 className="kb-card-title">{card.title}</h3>

                      {card.description && (
                        <p className="kb-card-desc">{card.description}</p>
                      )}

                      <div className="kb-card-meta">
                        {card.assignedTo && (
                          <span className="kb-chip kb-chip--assigned" title={`Assigned to ${assignedName(card.assignedTo)}`}>
                            → {assignedName(card.assignedTo)}
                          </span>
                        )}
                        {fields.map((field) => {
                          const shown = fieldDisplay(
                            field,
                            card.customFields?.[field.id]
                          );
                          if (!shown) return null;
                          return (
                            <span key={field.id} className="kb-chip kb-chip--field">
                              {field.name}: {shown}
                            </span>
                          );
                        })}
                      </div>

                      <div
                        className="kb-card-move"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <span className="kb-move-label">Move</span>
                        {CARD_COLUMNS.filter((c) => c !== card.column).map((c) => (
                          <button
                            key={c}
                            type="button"
                            className="kb-move-btn"
                            title={`Move to ${COLUMN_LABELS[c]}`}
                            onClick={() => void moveCard(card.id, c)}
                          >
                            {COLUMN_LABELS[c]}
                          </button>
                        ))}
                      </div>
                    </article>
                  ))}

                  {(byColumn.get(column)?.length ?? 0) === 0 && (
                    <div className="kb-col-empty">Nothing here yet</div>
                  )}
                </div>

                <div className="kb-col-foot">
                  <button
                    type="button"
                    className="kb-add-card"
                    onClick={() => openCreate(column)}
                  >
                    + Add card
                  </button>
                </div>
              </section>
            ))}
          </div>
        )}

        {canShowBoard && tableMode && (
          <div className="kb-table-panel">
            <table className="kb-table">
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Description</th>
                  <th>Column</th>
                  <th>Priority</th>
                  <th>Due</th>
                  <th>Remind</th>
                  <th>Assigned to</th>
                  {fields.map((field) => (
                    <th key={field.id}>{field.name}</th>
                  ))}
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {visibleCards.map((card) => {
                  const td = tableDrafts[card.id] ?? {
                    title: card.title,
                    description: card.description ?? "",
                  };
                  const dirty =
                    td.title !== card.title ||
                    td.description !== (card.description ?? "");
                  return (
                    <tr key={card.id}>
                      <td>
                        <input
                          className="cell-input cell-title"
                          value={td.title}
                          onChange={(e) =>
                            setTableDrafts((prev) => ({
                              ...prev,
                              [card.id]: { ...td, title: e.target.value },
                            }))
                          }
                          onBlur={() => {
                            if (td.title.trim() && td.title !== card.title) {
                              void patchCard(card, { title: td.title.trim() });
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter")
                              (e.target as HTMLInputElement).blur();
                          }}
                        />
                      </td>
                      <td>
                        <input
                          className="cell-input"
                          value={td.description}
                          onChange={(e) =>
                            setTableDrafts((prev) => ({
                              ...prev,
                              [card.id]: { ...td, description: e.target.value },
                            }))
                          }
                          onBlur={() => {
                            if (td.description !== (card.description ?? "")) {
                              void patchCard(card, {
                                description: td.description.trim() || null,
                              });
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter")
                              (e.target as HTMLInputElement).blur();
                          }}
                        />
                      </td>
                      <td>
                        <select
                          className="cell-input"
                          value={card.column}
                          onChange={(e) =>
                            void patchCard(card, {
                              column: e.target.value as CardColumn,
                            })
                          }
                        >
                          {CARD_COLUMNS.map((col) => (
                            <option key={col} value={col}>
                              {COLUMN_LABELS[col]}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <select
                          className="cell-input"
                          value={card.priority}
                          onChange={(e) =>
                            void patchCard(card, { priority: Number(e.target.value) })
                          }
                        >
                          {PRIORITY_LABELS.map((label, i) => (
                            <option key={label} value={i}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td>
                        <input
                          type="date"
                          className="cell-input"
                          value={card.dueDate ? card.dueDate.slice(0, 10) : ""}
                          onChange={(e) =>
                            void patchCard(card, {
                              dueDate: e.target.value
                                ? new Date(`${e.target.value}T00:00:00Z`).toISOString()
                                : null,
                            })
                          }
                        />
                      </td>
                      <td>
                        <input
                          type="datetime-local"
                          className="cell-input"
                          value={toLocalInput(card.remindAt)}
                          onChange={(e) =>
                            void patchCard(card, { remindAt: fromLocalInput(e.target.value) })
                          }
                        />
                      </td>
                      <td>
                        <select
                          className="cell-input"
                          value={card.assignedTo ?? ""}
                          onChange={(e) =>
                            void patchCard(card, { assignedTo: e.target.value || null })
                          }
                        >
                          <option value="">—</option>
                          <option value="user">Me</option>
                          {activeAgents.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name}
                            </option>
                          ))}
                        </select>
                      </td>
                      {fields.map((field) => {
                        const value = card.customFields?.[field.id];
                        if (field.type === "multi_select") {
                          return (
                            <td key={field.id}>
                              <MultiSelectEditor
                                value={Array.isArray(value) ? value : []}
                                options={field.options ?? []}
                                onChange={(next) =>
                                  void patchCard(card, {
                                    customFields:
                                      next.length > 0
                                        ? {
                                            [field.id]: next,
                                          }
                                        : { [field.id]: null },
                                  })
                                }
                              />
                            </td>
                          );
                        }
                        return (
                          <td key={field.id}>
                            <div className="cell-field">
                              <CustomFieldInput
                                field={field}
                                value={
                                  typeof value === "string" ||
                                  typeof value === "number" ||
                                  Array.isArray(value)
                                    ? (value as CustomFieldValue)
                                    : undefined
                                }
                                onChange={(next) =>
                                  void patchCard(card, {
                                    customFields:
                                      next === "" ? { [field.id]: null } : { [field.id]: next },
                                  })
                                }
                                agents={agents}
                              />
                            </div>
                          </td>
                        );
                      })}
                      <td>
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={() => setDeleteTarget(card)}
                          aria-label={`Delete ${card.title}`}
                        >
                          Delete
                        </button>
                        {dirty && <span className="muted"> •</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {visibleCards.length === 0 && (
              <p className="kb-table-note">No cards in this view yet. Add one from a board view.</p>
            )}
          </div>
        )}
      </div>

      {canShowBoard && fieldModalOpen && (
        <Modal
          title={`Fields · ${boardName || "board"}`}
          onClose={() => setFieldModalOpen(false)}
          wide
        >
          <FieldManager
            boardId={boardId}
            fields={fields}
            onChanged={async (next) => {
              setFields(next);
              if (boardId) await loadBoard(boardId);
            }}
          />
        </Modal>
      )}

      {cardModal && (
        <Modal
          title={cardModal.mode === "create" ? "New card" : "Edit card"}
          onClose={() => setCardModal(null)}
          wide
        >
          <form onSubmit={saveCard}>
            <label className="field">
              <span>Title</span>
              <input
                value={draft.title}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                required
                autoFocus
                maxLength={300}
              />
            </label>
            <label className="field">
              <span>Description</span>
              <textarea
                value={draft.description}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                rows={3}
              />
            </label>
            <div className="field-row">
              <label className="field">
                <span>Column</span>
                <select
                  value={draft.column}
                  onChange={(e) =>
                    setDraft({ ...draft, column: e.target.value as CardColumn })
                  }
                >
                  {CARD_COLUMNS.map((col) => (
                    <option key={col} value={col}>
                      {COLUMN_LABELS[col]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Priority</span>
                <select
                  value={draft.priority}
                  onChange={(e) =>
                    setDraft({ ...draft, priority: Number(e.target.value) })
                  }
                >
                  {PRIORITY_LABELS.map((label, i) => (
                    <option key={label} value={i}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="field-row">
              <label className="field">
                <span>Assigned to</span>
                <select
                  value={draft.assignedTo}
                  onChange={(e) =>
                    setDraft({ ...draft, assignedTo: e.target.value })
                  }
                >
                  <option value="">—</option>
                  <option value="user">Me</option>
                  {activeAgents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Remind</span>
                <input
                  type="datetime-local"
                  value={draft.remindAt}
                  onChange={(e) => setDraft({ ...draft, remindAt: e.target.value })}
                />
              </label>
            </div>
            <div className="field-row">
              <label className="field">
                <span>Due date</span>
                <input
                  type="date"
                  value={draft.dueDate}
                  onChange={(e) => setDraft({ ...draft, dueDate: e.target.value })}
                />
              </label>
            </div>

            {fields.length > 0 && (
              <div className="field-custom-grid">
                {fields.map((field) => (
                  <label key={field.id} className="field">
                    <span>{field.name}</span>
                    <CustomFieldInput
                      field={field}
                      value={draft.customFields[field.id]}
                      onChange={(value) =>
                        setDraft({
                          ...draft,
                          customFields: { ...draft.customFields, [field.id]: value },
                        })
                      }
                      agents={agents}
                    />
                  </label>
                ))}
              </div>
            )}

            <div className="modal-actions">
              {cardModal.mode === "edit" && (
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={() => setDeleteTarget(cardModal.card)}
                >
                  Delete
                </button>
              )}
              <span className="spacer" />
              <button type="button" className="btn" onClick={() => setCardModal(null)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Save
              </button>
            </div>
          </form>
        </Modal>
      )}

      {boardModalOpen && (
        <Modal title="New board" onClose={() => setBoardModalOpen(false)}>
          <form onSubmit={createBoard}>
            <label className="field">
              <span>Name</span>
              <input
                value={newBoardName}
                onChange={(e) => setNewBoardName(e.target.value)}
                placeholder="Mission control"
                autoFocus
                required
              />
            </label>
            <div className="modal-actions">
              <button
                type="button"
                className="btn"
                onClick={() => setBoardModalOpen(false)}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Create
              </button>
            </div>
          </form>
        </Modal>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Delete card"
          message={`Delete "${deleteTarget.title}"? This cannot be undone.`}
          confirmLabel="Delete"
          onConfirm={() => void confirmDelete()}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
