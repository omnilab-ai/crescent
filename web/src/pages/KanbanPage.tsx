import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../api/client";
import { Modal } from "../components/Modal";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { CardPeek } from "../components/CardPeek";
import { FieldManager } from "../components/FieldManager";
import { SelectSheet } from "../components/SelectSheet";
import { DatePicker } from "../components/DatePicker";
import {
  CARD_COLUMNS,
  type Agent,
  type Board,
  type Card,
  type CardColumn,
  type ViewFilterLogic,
} from "../types";

const PRIORITY_LABELS = ["None", "Low", "Medium", "High"];

const COLUMN_LABELS: Record<CardColumn, string> = {
  inbox: "Inbox",
  backlog: "Backlog",
  doing: "Doing",
  review: "Review",
  done: "Done",
};

/** mono caption under each lane title — reads as an instrument deck. */
const COLUMN_CAPS: Record<CardColumn, string> = {
  inbox: "untriaged · new",
  backlog: "queued · planned",
  doing: "active · in flight",
  review: "awaiting sign-off",
  done: "this week · shipped",
};

/** said once when a /kanban?card=<id> link no longer resolves */
const LINK_CARD_NOTICE = "That card could not be found";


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

/**
 * Short mono ticket tag rendered in both views (board id-tag + table ID key),
 * derived from the card uuid so a card reads the same in either presentation.
 */
function cardTag(id: string): string {
  const hex = id.replace(/[^a-z0-9]/gi, "").toUpperCase();
  return `TSK-${hex.slice(-4) || "0000"}`;
}

/** end of the due day in local time — a task is not late until its day ends. */
function dueEndMs(iso: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) {
    const t = new Date(iso).getTime();
    return Number.isNaN(t) ? null : t;
  }
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59, 999).getTime();
}

/** 7 sparkbar heights (percent) from 7 counts, never fully flat. */
function barHeights(values: number[]): number[] {
  const max = Math.max(1, ...values);
  return values.map((v) => (v <= 0 ? 4 : Math.max(9, Math.round((v / max) * 100))));
}

/** a view's kind, reading the newer `kind` column first. */
function viewKindOf(view: { kind?: "board" | "table"; viewType: "kanban" | "table" }): "board" | "table" {
  if (view.kind) return view.kind;
  return view.viewType === "table" ? "table" : "board";
}


/* ===========================================================================
   TAB CONFIG — filters + sorts stored on the saved view row (db-backed).
   Filter rules combine with AND (default) or OR, per view; at most two sorts.
   Applied client-side.
   =========================================================================== */

type FilterOp = "is" | "is_not" | "before" | "after" | "contains" | "is_empty";

type ViewFilter = { attr: string; op: FilterOp; value?: string };

type ViewSort = { attr: string; dir: "asc" | "desc" };

type ViewConfigBag = {
  filters?: ViewFilter[];
  sorts?: ViewSort[];
  column?: string;
  /** "and" (default) requires every rule to match; "or" requires any one. */
  filterLogic?: ViewFilterLogic;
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
  /** raw stored value -> the label people see and type (select option ids,
   *  agent/member ids); identity when absent */
  labelOf?: (raw: string) => string;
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

/**
 * The effective assignee list: the `assignees` array wins when it has entries,
 * otherwise the legacy single `assignedTo` is used. Mirrors the server's
 * effectiveAssignees() so every reader (cell, filter, chip) agrees.
 */
function assigneesFor(card: WorkingCard): string[] {
  if (card.assignees?.length) return card.assignees;
  return card.assignedTo ? [card.assignedTo] : [];
}

function rawAttrValue(card: WorkingCard, attr: FiltAttr): unknown {
  if (attr.kind === "column") return card.column;
  if (attr.kind === "priority") return card.priority;
  if (attr.kind === "assigned") return assigneesFor(card)[0] ?? "";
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

/**
 * Raw value as comparable text. Select / multi-select fields store option ids
 * and agent / member fields store agent ids, while the filter editor has people
 * typing labels — comparing ids to labels is why those rules never matched, so
 * every id goes through `labelOf` first.
 */
function attrText(card: WorkingCard, attr: FiltAttr): string {
  const raw = rawAttrValue(card, attr);
  const one = (v: unknown) => {
    const s = String(v ?? "");
    return s && attr.labelOf ? attr.labelOf(s) : s;
  };
  if (Array.isArray(raw)) return raw.map(one).join(", ");
  return one(raw);
}

/**
 * A rule can only run when it names an attribute and (unless it is `is_empty`)
 * carries a value. Incomplete rules are skipped rather than silently matching
 * nothing — an empty value used to AND the whole view down to zero cards.
 */
function ruleComplete(rule: ViewFilter, attrs: FiltAttr[]): boolean {
  const attr = attrs.find((a) => a.code === rule.attr);
  if (!attr) return false;
  if (rule.op === "is_empty") return true;
  return (rule.value ?? "") !== "";
}

/**
 * One rule against one card, resolved against the card's real value:
 *   priority  compares the numeric rank (the editor stores "0".."3", so
 *             comparing the label was why priority filters never matched);
 *   assigned  reads the whole assignee list, so a multi-assigned card matches
 *             any of its people;
 *   date/time compares whole calendar days — the editor has no time picker,
 *             so "is 2 Nov" / "after 2 Nov" means days, not instants;
 *   text      case-insensitive compare; `contains` is a substring test.
 */
function ruleMatches(card: WorkingCard, rule: ViewFilter, attr: FiltAttr): boolean {
  const raw = rawAttrValue(card, attr);

  if (rule.op === "is_empty") {
    if (attr.kind === "assigned") return assigneesFor(card).length === 0;
    if (attr.kind === "priority") return card.priority === 0;
    if (Array.isArray(raw)) return raw.length === 0;
    return raw === null || raw === undefined || raw === "";
  }

  if (attr.kind === "date" || attr.kind === "datetime") {
    const cardDay = dayMs(raw);
    const ruleDay = dayMs(rule.value ?? "");
    if (ruleDay === null) return true; // incomplete rule: never hide cards
    if (rule.op === "before") return cardDay !== null && cardDay < ruleDay;
    if (rule.op === "after") return cardDay !== null && cardDay > ruleDay;
    const hit = cardDay !== null && cardDay === ruleDay;
    return rule.op === "is" ? hit : !hit;
  }

  if (attr.kind === "priority") {
    const hit = card.priority === Number(rule.value);
    return rule.op === "is" ? hit : !hit;
  }

  if (attr.kind === "assigned") {
    const ids = assigneesFor(card);
    const hit = rule.value ? ids.includes(rule.value) : ids.length === 0;
    return rule.op === "is" ? hit : !hit;
  }

  const left = attrText(card, attr);
  if (rule.op === "contains") {
    return left.toLowerCase().includes((rule.value ?? "").toLowerCase());
  }
  const hit = left.localeCompare(rule.value ?? "", undefined, { sensitivity: "base" }) === 0;
  return rule.op === "is" ? hit : !hit;
}

function applyFilters(
  cards: WorkingCard[],
  filters: ViewFilter[],
  attrs: FiltAttr[],
  logic: ViewFilterLogic = "and"
): WorkingCard[] {
  const active = filters.filter((rule) => ruleComplete(rule, attrs));
  if (!active.length) return cards;
  return cards.filter((card) => {
    const test = (rule: ViewFilter) => {
      const attr = attrs.find((a) => a.code === rule.attr);
      return attr ? ruleMatches(card, rule, attr) : false;
    };
    return logic === "or" ? active.some(test) : active.every(test);
  });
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
  const joiner = config.filterLogic === "or" ? " or " : " · ";
  const rules: string[] = [];
  for (const f of config.filters ?? []) {
    const label = attrs.find((a) => a.code === f.attr)?.label ?? f.attr;
    const op = OPS.find((o) => o.value === f.op)?.label ?? f.op;
    const val = f.value ? `=${f.value}` : "";
    rules.push(`${label} ${op}${val}`);
  }
  if (rules.length) parts.push(rules.join(joiner));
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

/* ===========================================================================
   FROST CONSOLE — TASK BOARD
   ---------------------------------------------------------------------------
   The board is a flat command deck, not a stack of floating widgets:

     .kb-page          the .fc-page frame every stage-2 page sits in
     .kb-ribbon        top row: board chip, view tabs, sums, tools (glass menus)
     .kb-board         flush frost columns, 14px breathing room, own scroll
     .kb-col           one column: hairline header, scrolling body, add row
     .kb-card          hairline frosted card, cyan priority ramp, move row

   Every colour resolves against the page's own --kb-* design tokens
   (glacier #f2f6fa, ice #0ea5e9 / #22d3ee, steel hairlines #d7e1ec), so the
   flight bay never drifts from the B2 reference.
   =========================================================================== */

const PAGE_CSS = `
.kb-page {
  /* design tokens — glacier #f2f6fa, white panels, ice cyan accents */
  --kb-bg: #f2f6fa;
  --kb-panel: #ffffff;
  --kb-panel-2: #f7fafd;
  --kb-panel-3: #eef3f9;
  --kb-panel-4: #e6edf5;
  --kb-ink: #0e1b28;
  --kb-ink-2: #33475c;
  --kb-ink-3: #5f748a;
  --kb-ink-4: #8ea2b6;
  --kb-steel: #64748b;
  --kb-ice: #0ea5e9;
  --kb-ice-bright: #22d3ee;
  --kb-ice-deep: #0369a1;
  --kb-teal: #14b8a6;
  --kb-amber: #d97706;
  --kb-rose: #e11d48;
  --kb-violet: #7c3aed;
  --kb-hair: #d7e1ec;
  --kb-hair-soft: #e6edf5;
  --kb-hair-strong: #c3d2e2;
  --kb-card-bg: #ffffff;
  --kb-mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas,
    "Liberation Mono", monospace;
  --kb-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto,
    "Helvetica Neue", Arial, sans-serif;
  color: var(--kb-ink);
  font-family: var(--kb-sans);
  font-size: 13px;
  background:
    radial-gradient(900px 520px at 12% -6%, rgba(226, 244, 255, 0.9), transparent 62%),
    radial-gradient(760px 460px at 92% 2%, rgba(224, 247, 255, 0.6), transparent 60%),
    linear-gradient(180deg, #fbfdff 0%, #f4f8fc 44%, #eaf1f8 100%);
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

/* ---------- ribbon lead: the board-name chip (title slice removed) ---------- */

.kb-board-chip {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px 4px 9px;
  border: 1px solid var(--kb-hair);
  border-radius: 4px;
  background: var(--kb-panel-2);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.8);
  font-family: var(--kb-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.12em;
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
  transform: rotate(45deg);
  background: var(--kb-ice);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.12);
}

/* ---------- command ribbon ---------- */

.kb-ribbon {
  position: relative;
  display: flex;
  align-items: center;
  gap: 11px;
  flex-wrap: wrap;
  padding: 9px 11px;
  border: 1px solid var(--kb-hair);
  border-radius: 10px;
  background: linear-gradient(180deg, #ffffff 0%, #f7fafd 100%);
  box-shadow: 0 1px 2px rgba(15, 32, 52, 0.05),
    0 24px 44px -40px rgba(14, 42, 70, 0.6);
}
.kb-ribbon::before {
  content: "";
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 2px;
  border-radius: 10px 0 0 10px;
  background: linear-gradient(180deg, var(--kb-ice-bright), var(--kb-ice), transparent);
}

/* view tabs — never clipped, so the ⋯ menu can escape */
.kb-tabs {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  padding: 1px;
  border: 1px solid var(--kb-hair-strong);
  border-radius: 6px;
  background: var(--kb-panel-2);
  flex-wrap: nowrap;
  min-width: 0;
}
.kb-tab-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  min-width: 0;
}
.kb-tab {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 30px;
  padding: 0 10px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--kb-ink-3);
  font-family: var(--kb-mono);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  white-space: nowrap;
  max-width: 190px;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
  transition: background 0.16s ease, color 0.16s ease;
}
.kb-tab:hover { background: #eaf6fd; color: var(--kb-ice-deep); }
.kb-tab[aria-pressed="true"],
.kb-tab[aria-pressed="true"]:hover {
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.96) 0%, rgba(230, 245, 255, 0.94) 100%);
  color: var(--kb-ice-deep);
  box-shadow: inset 0 0 0 1px rgba(14, 165, 233, 0.38), 0 1px 2px rgba(15, 32, 52, 0.07);
}
.kb-tab .n {
  font-size: 9px;
  font-weight: 600;
  opacity: 0.72;
  font-variant-numeric: tabular-nums;
}
/* inline rename: same height as the tab it replaces, real casing so the
   text being edited reads exactly as it will be saved */
.kb-tab-rename {
  appearance: none;
  min-width: 92px;
  max-width: 190px;
  min-height: 30px;
  padding: 0 8px;
  border: 1px solid rgba(14, 165, 233, 0.55);
  border-radius: 5px;
  background: #ffffff;
  color: var(--kb-ink);
  font-family: var(--kb-mono);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  outline: none;
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.16);
}
/* one glyph language for both view kinds: 13px ice line icons */
.kb-tab svg {
  flex: none;
  width: 13px;
  height: 13px;
  stroke: currentColor;
  fill: none;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.9;
}
/* the ⋯ view-actions and + add-view buttons: same glass pill, tab height */
.kb-tab-more,
.kb-tab-add {
  appearance: none;
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid rgba(14, 165, 233, 0.3);
  border-radius: 5px;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.92) 0%, rgba(240, 250, 255, 0.9) 100%);
  color: var(--kb-ice-deep);
  cursor: pointer;
  transition: background 0.16s ease, border-color 0.16s ease, color 0.16s ease;
}
.kb-tab-more { margin: 0 1px; }
.kb-tab-add { margin-left: 1px; }
.kb-tab-more svg,
.kb-tab-add svg { width: 13px; height: 13px; }
.kb-tab-more:hover,
.kb-tab-more[aria-expanded="true"],
.kb-tab-add:hover,
.kb-tab-add[aria-expanded="true"] {
  border-color: var(--kb-ice);
  background: #eaf6fd;
}
.kb-add-view-wrap {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: none;
}

/* glass sheets — view actions, add-view chooser, add split menu */
.kb-menu,
.kb-menu--right {
  position: absolute;
  top: calc(100% + 7px);
  z-index: 70;
  min-width: 196px;
  padding: 6px;
  border: 1px solid rgba(195, 210, 226, 0.85);
  border-radius: 10px;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.88) 0%, rgba(241, 248, 253, 0.82) 100%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.9),
    0 2px 6px rgba(15, 32, 52, 0.07),
    0 22px 46px -26px rgba(14, 42, 70, 0.5);
  backdrop-filter: blur(18px) saturate(150%);
  -webkit-backdrop-filter: blur(18px) saturate(150%);
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.kb-menu { left: 0; }
.kb-menu--right { right: 0; }
.kb-menu button {
  appearance: none;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 30px;
  padding: 7px 10px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--kb-ink-2);
  font-family: var(--kb-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  text-align: left;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}
.kb-menu button::before {
  content: "";
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 1.5px;
  background: var(--kb-ice);
}
.kb-menu button.kb-menu-teal::before { background: var(--kb-teal); }
.kb-menu button.kb-menu-amber::before { background: var(--kb-amber); }
.kb-menu button:hover,
.kb-menu button:focus-visible {
  border-color: rgba(14, 165, 233, 0.3);
  background: rgba(14, 165, 233, 0.1);
  color: var(--kb-ice-deep);
}
.kb-menu-note {
  padding: 4px 10px 5px;
  font-family: var(--kb-mono);
  font-size: 8px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--kb-ink-4);
}

/* summary chips */
.kb-sums { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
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
.kb-sum.kb-sum--warn b { color: #be123c; }

/* tools */
.kb-tools {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
  position: relative;
  flex-wrap: wrap;
}
.kb-tbtn {
  appearance: none;
  position: relative;
  flex: none;
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
  border: 1px solid var(--kb-hair-strong);
  border-radius: 6px;
  background: var(--kb-panel-2);
  color: var(--kb-ice);
  cursor: pointer;
  transition: border-color 0.16s ease, color 0.16s ease, background 0.16s ease;
}
.kb-tbtn svg { width: 14px; height: 14px; }
.kb-tbtn:hover,
.kb-tbtn.kb-open {
  border-color: var(--kb-ice);
  color: var(--kb-ice-deep);
  background: #f0faff;
}
/* a saved sort/filter is in force on this tab: the button keeps an accent
   frame and carries the number of rules, so a narrowed board never looks
   broken after a reload */
.kb-tbtn.kb-armed {
  border-color: var(--kb-ice);
  color: var(--kb-ice-deep);
  background: var(--kb-panel-4);
  box-shadow: inset 0 0 0 1px var(--kb-ice);
}
.kb-tbtn-count {
  position: absolute;
  top: -5px;
  right: -5px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  display: grid;
  place-items: center;
  border-radius: 999px;
  background: var(--kb-ice);
  box-shadow: 0 0 0 2px var(--kb-panel);
  color: var(--kb-panel);
  font-family: var(--kb-mono);
  font-size: 8.5px;
  font-weight: 700;
  line-height: 1;
}
.kb-tbtn--wide {
  width: auto;
  min-height: 30px;
  padding: 0 11px;
  font-family: var(--kb-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}
.kb-search {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 5px 9px;
  border: 1px solid var(--kb-hair-strong);
  border-radius: 6px;
  background: var(--kb-panel-2);
  min-width: 168px;
}
.kb-search:focus-within { border-color: var(--kb-ice); background: #ffffff; }
.kb-search svg { width: 12px; height: 12px; color: var(--kb-ink-4); flex: none; }
.kb-search input {
  border: none;
  outline: none;
  background: transparent;
  width: 100%;
  min-width: 0;
  font-family: var(--kb-mono);
  font-size: 10.5px;
  color: var(--kb-ink-2);
}
.kb-search input::placeholder {
  color: var(--kb-ink-4);
  font-family: var(--kb-mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}
.kb-search .kb-kbd {
  flex: none;
  font-family: var(--kb-mono);
  font-size: 9px;
  font-weight: 600;
  color: var(--kb-ink-3);
  border: 1px solid var(--kb-hair);
  border-radius: 3px;
  padding: 0 4px;
  background: var(--kb-panel);
}

/* add split button — glass, tab height, ice hairline */
.kb-split-wrap { position: relative; flex: none; }
.kb-split {
  display: inline-flex;
  align-items: stretch;
  border: 1px solid rgba(14, 165, 233, 0.45);
  border-radius: 6px;
  overflow: hidden;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.94) 0%, rgba(230, 245, 255, 0.9) 100%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.9), 0 2px 6px rgba(15, 32, 52, 0.06);
  backdrop-filter: blur(10px) saturate(130%);
  -webkit-backdrop-filter: blur(10px) saturate(130%);
  transition: border-color 0.16s ease, box-shadow 0.16s ease;
}
.kb-split:hover {
  border-color: var(--kb-ice);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.9), 0 4px 12px -6px rgba(14, 165, 233, 0.45);
}
.kb-split-main,
.kb-split-more {
  appearance: none;
  border: none;
  background: transparent;
  color: var(--kb-ice-deep);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  transition: background 0.16s ease, color 0.16s ease;
}
.kb-split-main {
  min-height: 30px;
  padding: 0 11px;
  gap: 6px;
  font-family: var(--kb-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  white-space: nowrap;
}
.kb-split-more {
  width: 26px;
  justify-content: center;
  border-left: 1px solid rgba(14, 165, 233, 0.28);
}
.kb-split-more::after {
  content: "";
  border-left: 4px solid transparent;
  border-right: 4px solid transparent;
  border-top: 4px solid var(--kb-ice-deep);
}
.kb-split-main:hover,
.kb-split-more:hover { background: rgba(14, 165, 233, 0.1); }
.kb-split-more[aria-expanded="true"] { background: rgba(14, 165, 233, 0.16); }

/* ---------- stat strip (meta ticker) ---------- */

.kb-ticker {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1px;
  border: 1px solid var(--kb-hair);
  border-radius: 8px;
  background: var(--kb-hair);
  overflow: hidden;
  box-shadow: 0 1px 2px rgba(15, 32, 52, 0.04);
}
.kb-tick {
  position: relative;
  background: var(--kb-panel);
  padding: 9px 14px 10px;
  min-width: 0;
}
.kb-tick::after {
  content: "";
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 2px;
  background: linear-gradient(180deg, var(--kb-ice-bright), transparent);
}
.kb-tick--due::after { background: linear-gradient(180deg, var(--kb-amber), transparent); }
.kb-tick--over::after { background: linear-gradient(180deg, var(--kb-rose), transparent); }
.kb-tick-top { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.kb-tick-k {
  font-family: var(--kb-mono);
  font-size: 8.5px;
  font-weight: 600;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--kb-ink-4);
  white-space: nowrap;
}
.kb-tick-v {
  font-family: var(--kb-mono);
  font-size: 21px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--kb-ink);
  font-variant-numeric: tabular-nums;
  line-height: 1.15;
}
.kb-tick-d {
  margin-left: auto;
  font-family: var(--kb-mono);
  font-size: 8.5px;
  color: var(--kb-ink-4);
  white-space: nowrap;
}
.kb-spark { display: flex; align-items: flex-end; gap: 2px; height: 15px; margin-top: 7px; }
.kb-spark i {
  flex: 1 1 0;
  min-height: 2px;
  border-radius: 1px;
  background: linear-gradient(180deg, var(--kb-ice-bright), rgba(34, 211, 238, 0.12));
}
.kb-tick--due .kb-spark i { background: linear-gradient(180deg, #fbbf24, rgba(251, 191, 36, 0.12)); }
.kb-tick--over .kb-spark i { background: linear-gradient(180deg, var(--kb-rose), rgba(225, 29, 72, 0.1)); }

/* ---------- action row (legacy spacer kept for layout swaps) ---------- */

.kb-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.kb-actions .spacer { flex: 1 1 auto; }
.kb-stat {
  font-family: var(--kb-mono);
  font-size: 9.5px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--kb-ink-3);
  white-space: nowrap;
}

/* ---------- body ---------- */

.fc-page .kb-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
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

/* ---------- flight bay: faint orbital arcs behind floating lanes ---------- */

.kb-bay { position: relative; flex: 1 1 auto; min-height: 0; min-width: 0; display: flex; flex-direction: column; }
.kb-arcs {
  position: absolute;
  left: 0;
  right: 0;
  top: 46px;
  width: 100%;
  height: 300px;
  pointer-events: none;
  z-index: 0;
  opacity: 0.5;
}
.kb-note {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 2px 0 10px;
  font-family: var(--kb-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.24em;
  text-transform: uppercase;
  color: var(--kb-ink-3);
  position: relative;
  z-index: 1;
}
.kb-note .kb-note-tick {
  width: 7px;
  height: 7px;
  border-radius: 2px;
  transform: rotate(45deg);
  background: var(--kb-ice);
  flex: none;
}
.kb-note .kb-note-rule { flex: 1; height: 1px; background: linear-gradient(90deg, var(--kb-hair-strong), transparent); }

/* ---------- board ---------- */

/* One fixed-height deck. The single implicit row is pinned to the board's
   height (grid-auto-rows: minmax(0, 1fr)), so a lane can never grow to its
   content: .kb-col shrinks to the row, .kb-col-body scrolls inside it.
   Without that row constraint every lane grew to its tallest column, and
   everything past the board's box was clipped by overflow-y: hidden.
   grid-template-columns: none clears the legacy 5-up/3-up track rules that
   squeezed lanes below their 216px minimum.
   .kb-page raises the specificity above those legacy .kb-board rules. */
.kb-page .kb-board {
  position: relative;
  z-index: 1;
  display: grid;
  grid-template-columns: none;
  grid-auto-flow: column;
  grid-auto-columns: minmax(216px, 1fr);
  grid-auto-rows: minmax(0, 1fr);
  align-items: stretch;
  gap: 16px;
  flex: 1 1 auto;
  /* min-height can never beat max-height: same 72vh basis, so a short
     viewport shrinks the deck instead of forcing it past its own clip */
  min-height: min(430px, 72vh);
  max-height: min(72vh, 800px);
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

/* ---------- lane ---------- */

.kb-page .kb-col {
  position: relative;
  min-width: 0;
  display: flex;
  flex-direction: column;
  /* the lane is exactly one grid row tall; its body scrolls, the lane does not */
  min-height: 0;
  overflow: hidden;
  padding: 0;
  border: 1px solid rgba(163, 190, 215, 0.55);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.78);
  box-shadow: 0 2px 4px rgba(15, 32, 52, 0.05),
    0 26px 50px -30px rgba(14, 42, 70, 0.42);
  backdrop-filter: blur(8px) saturate(112%);
  -webkit-backdrop-filter: blur(8px) saturate(112%);
  transition: border-color 0.18s ease, box-shadow 0.18s ease;
}
/* ice connector stub between lanes */
.kb-col::after {
  content: "";
  position: absolute;
  top: 27px;
  right: -16px;
  width: 16px;
  height: 2px;
  border-radius: 2px;
  background: linear-gradient(90deg, rgba(14, 165, 233, 0.8), rgba(14, 165, 233, 0.22));
  z-index: 3;
  pointer-events: none;
}
.kb-col:last-of-type::after { display: none; }
.kb-col.kb-col--drop {
  border-color: rgba(14, 165, 233, 0.55);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.14),
    0 26px 50px -30px rgba(14, 42, 70, 0.42);
}

.kb-col-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 11px 12px;
  border-bottom: 1px solid rgba(163, 190, 215, 0.35);
}
.kb-col-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border-radius: 2.5px;
  transform: rotate(45deg);
  background: var(--kb-ice);
}
.kb-col-dot.kb-col-dot--inbox { background: var(--kb-steel); }
.kb-col-dot.kb-col-dot--backlog { background: var(--kb-ice); }
.kb-col-dot.kb-col-dot--doing { background: var(--kb-ice-bright); box-shadow: 0 0 0 3px rgba(34, 211, 238, 0.16); }
.kb-col-dot.kb-col-dot--review { background: var(--kb-violet); }
.kb-col-dot.kb-col-dot--done { background: var(--kb-teal); }

/* the head text is the flex item: it must be allowed to shrink below its
   min-content width or the nowrap sub-label pushes the header open */
.kb-col-headtext { min-width: 0; }
.kb-col-title {
  margin: 0;
  font-family: var(--kb-mono);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.15em;
  text-transform: uppercase;
  color: var(--kb-ink-2);
  white-space: nowrap;
}
/* lane sub-label: single line, ellipsised ('THIS WEEK · SH…') — never wraps,
   never bleeds past the lane header, never clips mid-glyph */
.kb-col-cap {
  display: block;
  min-width: 0;
  max-width: 100%;
  margin-top: 2px;
  font-family: var(--kb-mono);
  font-size: 7.5px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--kb-ink-4);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.kb-col-count {
  margin-left: auto;
  flex: none;
  padding: 1px 7px;
  border: 1px solid rgba(163, 190, 215, 0.55);
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.6);
  backdrop-filter: blur(6px) saturate(120%);
  -webkit-backdrop-filter: blur(6px) saturate(120%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.85);
  font-family: var(--kb-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.06em;
  font-variant-numeric: tabular-nums;
  color: var(--kb-ink-2);
}

.kb-col-add {
  appearance: none;
  flex: none;
  width: 22px;
  height: 22px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--kb-ink-4);
  font-family: var(--kb-mono);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  transition: background 0.16s ease, border-color 0.16s ease, color 0.16s ease;
}
.kb-col-add:hover {
  background: #eaf6fd;
  border-color: rgba(14, 165, 233, 0.3);
  color: var(--kb-ice-deep);
}

.kb-page .kb-col-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 10px;
  scrollbar-width: thin;
  scrollbar-color: rgba(15, 23, 42, 0.12) transparent;
}
.kb-col-body::-webkit-scrollbar { width: 6px; }
.kb-col-body::-webkit-scrollbar-thumb {
  background: rgba(15, 23, 42, 0.12);
  border-radius: 999px;
}

.kb-col-empty {
  flex: 0 0 auto;
  border: 1px dashed var(--kb-hair);
  border-radius: 8px;
  padding: 16px 10px;
  text-align: center;
  font-family: var(--kb-mono);
  font-size: 9px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--kb-ink-4);
}

.kb-col-foot { flex: none; padding: 0 10px 10px; }
.kb-add-card {
  appearance: none;
  width: 100%;
  min-height: 32px;
  border: 1px dashed var(--kb-hair-strong);
  border-radius: 6px;
  background: transparent;
  color: var(--kb-ink-4);
  font-family: var(--kb-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  cursor: pointer;
  transition: border-color 0.16s ease, color 0.16s ease, background 0.16s ease;
}
.kb-add-card:hover {
  border-color: rgba(14, 165, 233, 0.55);
  color: var(--kb-ice-deep);
  background: #f4fbff;
}

/* ---------- cards ---------- */

.kb-card {
  position: relative;
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 10px 11px;
  border: 1px solid var(--kb-hair);
  border-radius: 8px;
  background: var(--kb-panel);
  cursor: pointer;
  box-shadow: 0 1px 2px rgba(15, 32, 52, 0.04);
  transition: transform 0.15s ease, border-color 0.15s ease, box-shadow 0.15s ease;
}
.kb-card:hover {
  transform: translateY(-2px);
  border-color: rgba(14, 165, 233, 0.34);
  box-shadow: 0 4px 8px rgba(15, 32, 52, 0.08),
    0 24px 40px -26px rgba(14, 42, 70, 0.5);
}
.kb-card.is-dragging { opacity: 0.45; transform: none; }

.kb-card-top {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  max-width: 100%;
}
.kb-card-title {
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.34;
  color: var(--kb-ink);
  overflow-wrap: anywhere;
}
.kb-card-desc {
  margin: 0;
  font-size: 11px;
  line-height: 1.5;
  color: var(--kb-ink-3);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.kb-card-meta { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; }

.kb-id-tag {
  margin-left: auto;
  flex: none;
  font-family: var(--kb-mono);
  font-size: 8px;
  letter-spacing: 0.08em;
  color: var(--kb-ink-4);
  border: 1px solid var(--kb-hair-soft);
  border-radius: 3px;
  padding: 1px 5px;
  background: var(--kb-panel-2);
  white-space: nowrap;
}

/* chips — mono small caps, hairline tints from the design palette */
.kb-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 2px 7px;
  border: 1px solid transparent;
  border-radius: 3px;
  background: var(--kb-panel-4);
  font-family: var(--kb-mono);
  font-size: 8.5px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--kb-ink-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.kb-chip--due {
  background: #fff8eb;
  color: #b45309;
  border-color: #fde68a;
  font-variant-numeric: tabular-nums;
}
.kb-chip--due.is-soon {
  background: #fff1f3;
  color: #be123c;
  border-color: #fecdd3;
}
.kb-chip--remind {
  background: #f5f3ff;
  color: #6d28d9;
  border-color: #ddd6fe;
  letter-spacing: 0.12em;
}
.kb-chip--assigned {
  background: #eaf6fd;
  color: #0369a1;
  border-color: #bae6fd;
}
.kb-chip--field {
  background: #eef2f7;
  color: #475569;
  border-color: #dbe3ec;
}
/* priority ramp: steel · amber · rose, marked with a dot */
.kb-chip--p1 { background: #eef2f7; color: #475569; border-color: #dbe3ec; }
.kb-chip--p2 { background: #fff8eb; color: #b45309; border-color: #fde68a; }
.kb-chip--p3 { background: #fff1f3; color: #be123c; border-color: #fecdd3; }
.kb-chip--p1::before,
.kb-chip--p2::before,
.kb-chip--p3::before {
  content: "";
  flex: none;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--kb-steel);
}
.kb-chip--p2::before { background: var(--kb-amber); }
.kb-chip--p3::before { background: var(--kb-rose); }

/* ---------- blocked · tags · assignees ---------- */

/* a blocked card reads amber at a glance: warm wash + a left rail */
.kb-card.is-blocked {
  border-color: rgba(245, 158, 11, 0.42);
  background: linear-gradient(180deg, #fffdf7 0%, var(--kb-panel) 64%);
  box-shadow: inset 2px 0 0 var(--kb-amber), 0 1px 2px rgba(15, 32, 52, 0.04);
}
.kb-card.is-blocked:hover {
  border-color: rgba(190, 18, 60, 0.32);
  box-shadow: inset 2px 0 0 var(--kb-amber), 0 4px 8px rgba(15, 32, 52, 0.08),
    0 24px 40px -26px rgba(14, 42, 70, 0.5);
}
.kb-chip--blocked {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background: #fff8eb;
  color: #b45309;
  border-color: #fde68a;
  letter-spacing: 0.12em;
}
.kb-chip--blocked svg {
  flex: none;
  width: 9px;
  height: 9px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.kb-chip--tag {
  max-width: 132px;
  background: #f1f5f9;
  color: #475569;
  border-color: #e2e8f0;
}
.kb-chip--tag::before {
  content: "#";
  opacity: 0.5;
  margin-right: 1px;
}
.kb-chip--who {
  max-width: 132px;
  background: #eaf6fd;
  color: #0369a1;
  border-color: #bae6fd;
}
.kb-chip--who::before {
  content: "";
  flex: none;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--kb-teal);
}

/* ---------- move row ---------- */

.kb-card-move {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  border-top: 1px solid var(--kb-hair-soft);
  padding-top: 7px;
}
.kb-move-label {
  font-family: var(--kb-mono);
  font-size: 8px;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--kb-ink-4);
}
.kb-move-btn {
  appearance: none;
  padding: 2px 8px;
  border: 1px solid var(--kb-hair);
  border-radius: 4px;
  background: var(--kb-panel-2);
  color: var(--kb-ink-3);
  font-family: var(--kb-mono);
  font-size: 9px;
  letter-spacing: 0.04em;
  cursor: pointer;
  transition: border-color 0.16s ease, color 0.16s ease, background 0.16s ease;
}
.kb-move-btn:hover {
  border-color: rgba(14, 165, 233, 0.45);
  background: #f0faff;
  color: var(--kb-ice-deep);
}

/* ---------- table view: console sheet ---------- */

.kb-sheet {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
  max-width: 100%;
  max-height: min(72vh, 800px);
  flex: 1 1 auto;
  border: 1px solid var(--kb-hair);
  border-radius: 10px;
  background: var(--kb-panel);
  box-shadow: 0 2px 4px rgba(15, 32, 52, 0.05),
    0 30px 56px -34px rgba(14, 42, 70, 0.45);
  overflow: hidden;
}
.kb-sheet-hd {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--kb-hair-soft);
  background: linear-gradient(90deg, #e8f6fd, #ffffff);
}
.kb-sheet-hd h3 {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--kb-ink-2);
}
.kb-sheet-hd .kb-hint {
  font-family: var(--kb-mono);
  font-size: 9.5px;
  color: var(--kb-ink-4);
  white-space: nowrap;
}
.kb-sheet-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  scrollbar-width: thin;
  scrollbar-color: rgba(15, 23, 42, 0.16) transparent;
}
.kb-table {
  width: 100%;
  min-width: 940px;
  border-collapse: separate;
  border-spacing: 0;
  font-size: 12.5px;
}
.kb-table th {
  position: sticky;
  top: 0;
  z-index: 2;
  text-align: left;
  padding: 9px 12px;
  background: var(--kb-panel-3);
  border-bottom: 1px solid var(--kb-hair);
  font-family: var(--kb-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--kb-ink-4);
  white-space: nowrap;
}
.kb-etch { color: var(--kb-hair-strong); padding: 0 4px; font-weight: 400; }
.kb-table td {
  padding: 6px 12px;
  border-bottom: 1px solid var(--kb-hair-soft);
  vertical-align: middle;
  background: var(--kb-panel);
  color: var(--kb-ink);
  transition: background 0.12s ease, transform 0.12s ease, box-shadow 0.12s ease;
}
/* row-hover lift */
.kb-table tbody tr:hover td { background: #f0f8fe; transform: translateY(-1px); }
.kb-table tbody tr:hover td:first-child { box-shadow: inset 2px 0 0 var(--kb-ice); }
.kb-table tbody tr:last-child td { border-bottom: none; }
.kb-table td.kb-rowid {
  font-family: var(--kb-mono);
  font-size: 9.5px;
  font-weight: 500;
  color: var(--kb-ink-3);
  white-space: nowrap;
  letter-spacing: 0.04em;
}
.kb-table :is(.cell-input, .cell-field input, .cell-field select) {
  min-height: 30px;
  padding: 5px 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  font-family: inherit;
  font-size: 12.5px;
  color: var(--kb-ink);
  transition: border-color 0.16s ease, background 0.16s ease, box-shadow 0.16s ease;
}
.kb-table :is(.cell-input, .cell-field input, .cell-field select):hover {
  border-color: var(--kb-hair);
  background: var(--kb-panel);
}
.kb-table :is(.cell-input, .cell-field input, .cell-field select):focus {
  outline: none;
  border-color: rgba(14, 165, 233, 0.5);
  background: #ffffff;
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.12);
}
.kb-table .cell-field { min-width: 132px; }
.kb-table .cell-title { font-weight: 600; color: var(--kb-ink); }

/* blocked rows: amber rail + warm wash, the hover lift is preserved */
.kb-table tbody tr.kb-row--blocked td { background: #fffdf6; }
.kb-table tbody tr.kb-row--blocked td:first-child { box-shadow: inset 2px 0 0 var(--kb-amber); }
.kb-table tbody tr.kb-row--blocked:hover td { background: #fdf7ea; }
.kb-rowid-block { margin-left: 6px; font-size: 7.5px; padding: 1px 4px; }

/* date cells: the DatePicker chip reads as a quiet cell until hovered, and an
   empty value renders as the muted "Not set" tag instead of a dead input */
.kb-table .kb-cell-date { min-width: 112px; }
.kb-table .kb-cell-date .dp-trigger { padding: 4px 8px; }
.kb-table .kb-cell-date .dp-value { font-size: 10px; }

/* row delete: a quiet 30px icon button, rose only on hover/focus */
.kb-row-del {
  appearance: none;
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 1px solid var(--kb-hair);
  border-radius: 7px;
  background: var(--kb-panel-2);
  color: var(--kb-ink-3);
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease,
    box-shadow 0.14s ease;
}
.kb-row-del:hover {
  border-color: rgba(225, 29, 72, 0.45);
  background: rgba(225, 29, 72, 0.07);
  color: var(--kb-rose);
}
.kb-row-del:active { background: rgba(225, 29, 72, 0.12); }
.kb-row-del:focus-visible {
  outline: none;
  border-color: rgba(14, 165, 233, 0.6);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.16);
}
.kb-row-del svg { display: block; }

/* table cells: the sheet trigger reads as a quiet cell until hovered */
.kb-table .kb-cell-ss { min-width: 116px; }
.kb-table .kb-cell-ss .ss-trigger {
  min-height: 30px;
  padding: 4px 8px;
  border-color: transparent;
  border-radius: 6px;
  background: transparent;
  box-shadow: none;
  font-size: 12px;
}
.kb-table .kb-cell-ss .ss-trigger:hover:not(:disabled) {
  border-color: var(--kb-hair);
  background: var(--kb-panel);
}
.kb-table .kb-cell-ss .ss-trigger:focus,
.kb-table .kb-cell-ss .ss-trigger:focus-visible {
  border-color: rgba(14, 165, 233, 0.5);
  background: #ffffff;
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.12);
}
.kb-table .kb-cell-ss .ss-value { font-size: 10px; }
.kb-table .kb-cell-ss .ss-value.ss-chips { gap: 3px; }

/* quiet inline notice for a ?card= link that no longer resolves — mono
   small-caps on a hairline pill, the same weight as the frost note on the
   workspace page. Fixed, like the toast, so it never moves the board. */
.kb-link-note {
  position: fixed;
  left: 50%;
  bottom: 62px;
  transform: translateX(-50%);
  z-index: 91;
  display: inline-flex;
  align-items: center;
  max-width: calc(100vw - 28px);
  margin: 0;
  padding: 6px 12px;
  border: 1px solid var(--kb-hair);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.92);
  color: var(--kb-ink-3);
  font-family: var(--kb-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  -webkit-backdrop-filter: blur(10px);
  backdrop-filter: blur(10px);
  box-shadow: 0 14px 30px -22px rgba(14, 42, 70, 0.5);
}

/* spawned recurrence toast */
.kb-toast {
  position: fixed;
  left: 50%;
  bottom: 22px;
  transform: translateX(-50%);
  z-index: 90;
  padding: 9px 14px;
  border: 1px solid rgba(14, 165, 233, 0.35);
  border-radius: 999px;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.96) 0%, rgba(240, 250, 255, 0.92) 100%);
  color: var(--kb-ice-deep);
  font-family: var(--kb-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  box-shadow: 0 18px 34px -20px rgba(14, 42, 70, 0.5);
  -webkit-backdrop-filter: blur(14px);
  backdrop-filter: blur(14px);
  animation: kb-toast-in 0.18s ease-out;
}
@keyframes kb-toast-in {
  from { opacity: 0; transform: translate(-50%, 6px); }
  to { opacity: 1; transform: translate(-50%, 0); }
}
.kb-table-note {
  margin: 0;
  padding: 18px;
  font-family: var(--kb-mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--kb-ink-4);
  text-align: center;
}
.kb-sheet-ft {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 9px 16px;
  border-top: 1px solid var(--kb-hair-soft);
  background: var(--kb-panel-2);
  font-family: var(--kb-mono);
  font-size: 9px;
  letter-spacing: 0.08em;
  color: var(--kb-ink-4);
}
.kb-sheet-ft .kb-ft-rows { margin-left: auto; color: var(--kb-ink-3); }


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
  background: var(--kb-panel-2);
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
  background: #eaf6fd;
  color: var(--kb-ice-deep);
}
.kb-page .field-chips .chip.chip-multi-active {
  border-color: transparent;
  background: linear-gradient(180deg, var(--kb-ice) 0%, #0284c7 100%);
  color: #ffffff;
  box-shadow: 0 6px 16px -10px rgba(2, 132, 199, 0.9);
}

/* field manager rows live inside the modal — keep them off the legacy chip */
.kb-page .field-manager-row .chip {
  display: inline-flex;
  align-items: center;
  padding: 2px 9px;
  border: 1px solid rgba(14, 165, 233, 0.26);
  border-radius: 999px;
  background: #eaf6fd;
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
  background: var(--kb-panel);
}
.kb-page .field-manager-add {
  border-style: solid;
  border-color: var(--kb-hair);
  background: var(--kb-panel-2);
  color: inherit;
  cursor: default;
}
.kb-page .field-manager-add:hover {
  border-color: var(--kb-hair);
  background: var(--kb-panel-2);
  color: inherit;
}

/* ---------- filter / sort controls ---------- */

.kb-config-label {
  font-family: var(--kb-mono);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--kb-ink-2);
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
  background: #eaf6fd;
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
  border: 1px solid rgba(195, 210, 226, 0.85);
  border-radius: 12px;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.88) 0%, rgba(241, 248, 253, 0.82) 100%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.9),
    0 2px 6px rgba(15, 32, 52, 0.07),
    0 22px 46px -26px rgba(14, 42, 70, 0.5);
  backdrop-filter: blur(18px) saturate(150%);
  -webkit-backdrop-filter: blur(18px) saturate(150%);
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
  background: var(--kb-panel);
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
  background: #eaf6fd;
}
/* filter logic: a small AND / OR segmented control above the rules */
.kb-logic-row {
  display: flex;
  align-items: center;
  gap: 7px;
  flex-wrap: wrap;
}
.kb-logic-label,
.kb-logic-note {
  font-family: var(--kb-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--kb-ink-3);
}
.kb-logic-note { letter-spacing: 0.08em; color: var(--kb-ink-4); }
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

/* a rule's date value is a DatePicker chip, sized like the other rule fields */
.kb-rule-row .dp-root.kb-rule-date { flex: 1 1 118px; min-width: 104px; }
.kb-rule-row .kb-rule-date .dp-trigger {
  min-height: 30px;
  padding: 5px 8px;
  border-color: var(--kb-hair);
  background: var(--kb-panel);
}
.kb-rule-row .kb-rule-date .dp-trigger:hover { border-color: rgba(14, 165, 233, 0.45); }


/* ---------- narrow screens ---------- */

/* narrow desktop / small laptop: drop the route chip so the ribbon stays one line */
@media (max-width: 1320px) {
  .kb-search { min-width: 132px; max-width: 168px; }
  .kb-mutators .kb-sum { display: none; }
  /* the stat strip directly below carries the same numbers */
  .kb-sums { display: none; }
}

@media (max-width: 1080px) {
  .kb-search { min-width: 108px; max-width: 130px; }
}

@media (max-width: 900px) {
  .kb-search { min-width: 0; flex: 1 1 140px; order: 9; max-width: none; }
  .kb-tools { flex: 1 1 100%; margin-left: 0; }
  .kb-sums { display: none; }
  /* wrap instead of scrolling: a scroll container would clip the view menu */
  .kb-tabs { flex: 1 1 100%; flex-wrap: wrap; }
}

@media (max-width: 760px) {
  .fc-page.kb-page { padding: 16px 14px 22px; gap: 12px; }
  .kb-ribbon { padding: 8px 9px; gap: 8px; }
  .kb-sums { display: none; }
  .kb-search { order: 9; }
  .kb-ticker { grid-template-columns: 1fr 1fr; }
  .kb-tick:first-child { grid-column: 1 / -1; }
  .kb-arcs { display: none; }
  .kb-page .kb-board {
    grid-auto-flow: column;
    grid-auto-columns: 84vw;
    gap: 12px;
    scroll-snap-type: x mandatory;
    -webkit-overflow-scrolling: touch;
    padding-bottom: 10px;
  }
  .kb-page .kb-col {
    width: 84vw;
    max-width: 84vw;
    scroll-snap-align: start;
  }
  .kb-col::after { display: none; }
  .kb-sheet-hd .kb-hint { display: none; }
  .kb-sheet-ft .kb-ft-views { display: none; }
  /* rename field and relation chips stay inside a 390px column */
  .kb-tab-rename { min-width: 76px; max-width: 132px; }
  .kb-chip--tag,
  .kb-chip--who { max-width: 104px; }
  .kb-toast { bottom: 14px; max-width: calc(100vw - 28px); }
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
  /** newer presentation column: a table view is also a board view converted. */
  kind?: "board" | "table";
  config?: Record<string, unknown>;
  position?: number;
};

/** Card plus the custom-field values map the detailed board endpoint returns. */
type WorkingCard = Card & {
  remindAt?: string | null; // first-class remind timestamp (ISO)
  assignedTo?: string | null; // first-class assignment: "user" or an agent id
  customFields?: Record<string, unknown>;
  /* --- relations the board payload now carries (see server publicCard) --- */
  tags?: string[];
  /** multi-assignee list; falls back to `assignedTo` when empty */
  assignees?: string[];
  /** agent id -> display name for the ids in `assignees` ("user" is "Me") */
  assigneeNames?: Record<string, string>;
  blockedBy?: string[];
  /** true while at least one blocker is still outside the done lane */
  blocked?: boolean;
};

type CustomFieldValue = string | number | string[];

type BoardResponse = {
  board: { id: string; name: string; createdAt?: string };
  cards: WorkingCard[];
  fields?: CardField[];
  views?: BoardView[];
};

type CustomFieldInputProps = {
  field: CardField;
  value: CustomFieldValue | undefined;
  onChange: (value: CustomFieldValue) => void;
  agents: Agent[];
};

function CustomFieldInput({ field, value, onChange, agents }: CustomFieldInputProps) {
  const options = field.options ?? [];
  const current = typeof value === "string" ? value : "";
  /* picking the value that is already set must not write: a native <select>
     never fired for that, and a redundant PATCH would bump updatedAt. */
  const commitText = (next: string) => {
    if (next !== current) onChange(next);
  };
  const commitList = (next: string[]) => {
    const prev = Array.isArray(value) ? value : [];
    if (
      next.length !== prev.length ||
      next.some((id, i) => id !== prev[i])
    ) {
      onChange(next);
    }
  };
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
    case "select": {
      const sheetOptions = options.map((option) => ({
        id: option.id || option.label,
        label: option.label,
      }));
      return (
        <SelectSheet
          mode="single"
          aria-label={field.name}
          placeholder="—"
          clearable
          value={typeof value === "string" ? value : ""}
          options={sheetOptions}
          onChange={commitText}
        />
      );
    }
    case "multi_select": {
      const sheetOptions = options.map((option) => ({
        id: option.id || option.label,
        label: option.label,
      }));
      return (
        <SelectSheet
          mode="multi"
          aria-label={field.name}
          placeholder="—"
          clearable
          value={Array.isArray(value) ? value : []}
          options={sheetOptions}
          onChange={commitList}
        />
      );
    }
    case "agent": {
      const active = agents.filter((a) => a.active);
      return (
        <SelectSheet
          mode="single"
          aria-label={field.name}
          placeholder="—"
          clearable
          value={typeof value === "string" ? value : ""}
          options={active.map((a) => ({ id: a.name, label: a.name }))}
          onChange={commitText}
        />
      );
    }
    case "member":
    default:
      /* no member directory yet: the sheet is creatable, so a typed name is
         the value — same commit path as before, without a native control. */
      return (
        <SelectSheet
          mode="single"
          aria-label={field.name}
          placeholder="Name…"
          clearable
          creatable
          value={typeof value === "string" ? value : ""}
          options={[]}
          onChange={commitText}
        />
      );
  }
}

/* --- account-scoped board state ------------------------------------------
   Saved views themselves already live server-side (board_views.config holds
   each view's filters/sorts, saved by saveConfig). What was device-local was
   which view is active per board plus the free-text search, so both ride in
   user_prefs under `kanbanRules` — same account, same board, any device. */
const PREFS_PATH = "/api/user/prefs";
const KANBAN_PREFS_KEY = "kanbanRules";
const PREFS_SAVE_MS = 700;

type KanbanPrefs = { activeViews: Record<string, string>; search: string };

function sanitizeKanbanPrefs(raw: unknown): KanbanPrefs {
  const empty: KanbanPrefs = { activeViews: {}, search: "" };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return empty;
  const obj = raw as Record<string, unknown>;
  const activeViews: Record<string, string> = {};
  const views = obj.activeViews;
  if (views && typeof views === "object" && !Array.isArray(views)) {
    for (const [key, value] of Object.entries(views as Record<string, unknown>)) {
      if (typeof value === "string" && value) activeViews[key] = value;
    }
  }
  const search = typeof obj.search === "string" ? obj.search.slice(0, 200) : "";
  return { activeViews, search };
}

function saveKanbanPrefs(next: KanbanPrefs): void {
  void api(PREFS_PATH, {
    method: "PATCH",
    body: JSON.stringify({ [KANBAN_PREFS_KEY]: next }),
  }).catch(() => {
    /* Best-effort: the next change retries, and this device keeps its state. */
  });
}

export function KanbanPage() {
  const [boards, setBoards] = useState<Board[]>([]);
  const [boardId, setBoardId] = useState<string | null>(null);
  const [boardName, setBoardName] = useState("");
  const [cards, setCards] = useState<WorkingCard[]>([]);
  const [fields, setFields] = useState<CardField[]>([]);
  const [views, setViews] = useState<BoardView[]>([]);
  const [activeViewId, setActiveViewId] = useState<string | null>(null);
  /* Account-scoped board state: filled from user_prefs before the first board
     loads, then kept in sync by the debounced effects further down. */
  const kanbanPrefsRef = useRef<KanbanPrefs>({ activeViews: {}, search: "" });
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const prefsTimerRef = useRef<number | null>(null);
  const prefsQueuedRef = useRef<KanbanPrefs | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [boardModalOpen, setBoardModalOpen] = useState(false);
  const [newBoardName, setNewBoardName] = useState("");
  const [fieldModalOpen, setFieldModalOpen] = useState(false);
  /* CardPeek ("Mission dock") fully replaces the old create/edit card modal */
  const [peekId, setPeekId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<WorkingCard | null>(null);
  const [dragCardId, setDragCardId] = useState<string | null>(null);
  const [dropColumn, setDropColumn] = useState<CardColumn | null>(null);
  const [tableDrafts, setTableDrafts] = useState<
    Record<string, { title: string; description: string }>
  >({});

  /* ---------- deep links: /kanban?card=<uuid> ----------
     The links API composes this href (server/src/routes/links.ts) so a related
     card can be opened from a page, an event or another card. The id is
     honoured on first load, on every later param change and on back/forward;
     it is never resolved before the board's cards are in, so an id is never
     judged against an empty board. `appliedCardRef` holds the last id this
     page acted on — the same guard WorkspacePage keeps in appliedPageRef, so a
     param already honoured can never be re-applied over the user's own work. */
  const [searchParams, setSearchParams] = useSearchParams();
  const [linkNotice, setLinkNotice] = useState<string | null>(null);
  /* A resolved link waiting for its own board's cards to arrive. */
  const [pendingCard, setPendingCard] = useState<{ id: string; boardId: string } | null>(null);
  /* True from the moment a ?card= id starts resolving until it is opened or
     dropped: the lanes stay hidden so a link never flashes the plain board.
     A link URL starts hidden from the very first render. */
  const [linkBusy, setLinkBusy] = useState<boolean>(() => !!searchParams.get("card"));
  /* The linked card, while the dock shows it: a saved view's filter may not
     hide the very card the link asked for. Cleared when the dock closes. */
  const [linkReveal, setLinkReveal] = useState<string | null>(null);
  const [scrollToCard, setScrollToCard] = useState<string | null>(null);
  /* Which board the `cards` array in state actually belongs to. A link is
     never judged against a window that has not arrived yet. */
  const [cardsBoardId, setCardsBoardId] = useState<string | null>(null);
  const appliedCardRef = useRef<string | null>(null);
  const probingCardRef = useRef<string | null>(null);
  const linkWatchdogRef = useRef<number | null>(null);
  const cardParamRef = useRef<string | null>(searchParams.get("card"));
  useEffect(() => {
    cardParamRef.current = searchParams.get("card");
    if (!cardParamRef.current) {
      /* Nothing to honour: the next ?card= is a fresh link, not a replay. */
      appliedCardRef.current = null;
      probingCardRef.current = null;
      if (linkWatchdogRef.current !== null) {
        window.clearTimeout(linkWatchdogRef.current);
        linkWatchdogRef.current = null;
      }
    }
  }, [searchParams]);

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
    /* Stamped with the board the rows belong to: a deep link waits for this to
       match the board on screen before it judges — or focuses — a card id. */
    setCardsBoardId(id);
    setFields(res.fields ?? []);
    setViews(res.views ?? []);
    setActiveViewId((prev) => {
      if (prev && res.views?.some((v) => v.id === prev)) return prev;
      // Account-scoped first: the same login lands on the same view anywhere.
      const stored = kanbanPrefsRef.current.activeViews[id];
      if (stored && res.views?.some((v) => v.id === stored)) return stored;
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
      /* Account prefs first: the board below picks its active view (and the
         search box) from them, so they must be in before loadBoards hands out
         a board id. Failure means no writes this session — never read-modify-
         write a prefs key with an unread copy. */
      try {
        const res = await api<{ prefs: Record<string, unknown> }>(PREFS_PATH);
        const raw = res.prefs?.[KANBAN_PREFS_KEY];
        if (raw !== undefined && raw !== null) {
          kanbanPrefsRef.current = sanitizeKanbanPrefs(raw);
          if (kanbanPrefsRef.current.search) setSearch(kanbanPrefsRef.current.search);
        }
        setPrefsLoaded(true);
      } catch {
        /* prefs unreachable: local defaults, and no account clobbering */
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
      setCardsBoardId(null);
      setFields([]);
      setViews([]);
      setError(err instanceof Error ? err.message : "Failed to load board.");
    });
  }, [boardId, loadBoard]);

  /** Queue one debounced PATCH of the whole kanbanRules object (read-modify-
   *  write through kanbanPrefsRef, so view and search edits never lose each
   *  other, nor the entries stored for other boards). */
  function queueKanbanPrefs(next: KanbanPrefs) {
    kanbanPrefsRef.current = next;
    prefsQueuedRef.current = next;
    if (prefsTimerRef.current !== null) window.clearTimeout(prefsTimerRef.current);
    prefsTimerRef.current = window.setTimeout(() => {
      prefsTimerRef.current = null;
      const pending = prefsQueuedRef.current;
      prefsQueuedRef.current = null;
      if (pending) saveKanbanPrefs(pending);
    }, PREFS_SAVE_MS);
  }

  /* Which view is active, per board. It only writes after prefs GET succeeded,
     so a failed read can never replace the account's stored views with this
     device's defaults. */
  useEffect(() => {
    if (!prefsLoaded || !boardId || !activeViewId) return;
    if (kanbanPrefsRef.current.activeViews[boardId] === activeViewId) return;
    queueKanbanPrefs({
      ...kanbanPrefsRef.current,
      activeViews: { ...kanbanPrefsRef.current.activeViews, [boardId]: activeViewId },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- queueKanbanPrefs only touches refs
  }, [prefsLoaded, boardId, activeViewId]);

  /* Never drop a change still inside its debounce window. */
  useEffect(
    () => () => {
      if (prefsTimerRef.current !== null) {
        window.clearTimeout(prefsTimerRef.current);
        const pending = prefsQueuedRef.current;
        prefsTimerRef.current = null;
        prefsQueuedRef.current = null;
        if (pending) saveKanbanPrefs(pending);
      }
    },
    []
  );

  const activeView = useMemo(
    () => views.find((v) => v.id === activeViewId) ?? null,
    [views, activeViewId]
  );

  /* ---------- ?card=<id>: find the card's board, after the list is in ------
     A link carries a card id and nothing else, so the board that holds it has
     to be found first. The board on screen is checked against the rows already
     in state; any other board is asked for by id. Nothing here writes to the
     board — the card is only read, then focused through the same dock a click
     opens. */
  useEffect(() => {
    const wanted = searchParams.get("card");
    if (!wanted) return;
    if (appliedCardRef.current === wanted) return;
    if (pendingCard?.id === wanted) return; // resolved, waiting on its board
    if (loading) return; // the board list is still in flight
    if (probingCardRef.current === wanted) return;
    probingCardRef.current = wanted;
    setLinkBusy(true);

    const stillWanted = () => cardParamRef.current === wanted;

    /* Safety net: a link that never reaches a verdict (a stalled request, a
       board that never answers) must not leave the lanes hidden behind it. Ten
       seconds is far past any healthy load; the timer no-ops once the id has
       been applied or dropped. */
    if (linkWatchdogRef.current !== null) window.clearTimeout(linkWatchdogRef.current);
    linkWatchdogRef.current = window.setTimeout(() => {
      if (!stillWanted() || appliedCardRef.current === wanted) return;
      appliedCardRef.current = wanted;
      setPendingCard(null);
      setLinkBusy(false);
      dropCardParam();
      setLinkNotice(LINK_CARD_NOTICE);
    }, 10_000);

    void (async () => {
      try {
        /* 1. The board on screen — its cards may already be the ones in state. */
        if (boardId && cardsBoardId === boardId && cards.some((c) => c.id === wanted)) {
          if (stillWanted()) setPendingCard({ id: wanted, boardId });
          return;
        }
        /* 2. Any other board: a link can point at a card on a board this page
              is not showing, and the board still has to be switched to. */
        for (const board of boards) {
          if (board.id === boardId && cardsBoardId === boardId) continue;
          try {
            const detail = await api<BoardResponse>(`/api/user/boards/${board.id}`);
            if (!stillWanted()) return;
            if ((detail.cards ?? []).some((c) => c.id === wanted)) {
              setPendingCard({ id: wanted, boardId: board.id });
              setBoardId(board.id);
              return;
            }
          } catch {
            /* one unreadable board must not stop the walk */
          }
        }
        if (!stillWanted()) return;
        /* 3. Unknown or deleted: the board stays exactly as it was, the bad
              param is dropped and the notice is said once. */
        appliedCardRef.current = wanted;
        setLinkBusy(false);
        dropCardParam();
        setLinkNotice(LINK_CARD_NOTICE);
      } finally {
        if (stillWanted() && probingCardRef.current === wanted) probingCardRef.current = null;
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dropCardParam only calls setters
  }, [searchParams, loading, boards, boardId, cardsBoardId, cards, pendingCard]);

  const activeKind = activeView ? viewKindOf(activeView) : "board";
  const tableMode = activeKind === "table";

  /* ---------- view config (filters + sorts, db-backed on the view row) ---------- */

  const [popover, setPopover] = useState<"filter" | "sort" | null>(null);
  const [ruleDrafts, setRuleDrafts] = useState<ViewFilter[]>([]);
  const [filterLogicDraft, setFilterLogicDraft] = useState<ViewFilterLogic>("and");
  const [sortDrafts, setSortDrafts] = useState<ViewSort[]>([]);
  const [addViewMenuOpen, setAddViewMenuOpen] = useState(false);
  const addViewMenuRef = useRef<HTMLDivElement | null>(null);

  /* view-actions (⋯) menu, add split-button menu, search and kind confirm */
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const viewMenuRef = useRef<HTMLSpanElement | null>(null);
  const [addCardMenuOpen, setAddCardMenuOpen] = useState(false);
  const addCardMenuRef = useRef<HTMLDivElement | null>(null);
  const [search, setSearch] = useState("");
  const searchRef = useRef<HTMLInputElement | null>(null);
  /* The free-text search narrows both view kinds but is not part of the view
     config, so until now it only ever existed on the device that typed it. */
  useEffect(() => {
    if (!prefsLoaded) return;
    if (kanbanPrefsRef.current.search === search) return;
    queueKanbanPrefs({ ...kanbanPrefsRef.current, search });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- queueKanbanPrefs only touches refs
  }, [prefsLoaded, search]);
  const [kindConfirm, setKindConfirm] = useState<{
    viewId: string;
    viewName: string;
    from: "board" | "table";
    to: "board" | "table";
  } | null>(null);
  const [kindSaving, setKindSaving] = useState(false);

  /* ---------- view tab rename (double-click the tab, or ⋯ → Rename view) ---------- */
  const [renamingViewId, setRenamingViewId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  /** set by Escape so the blur that follows never commits the draft */
  const renameAbortRef = useRef(false);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  /* ---------- spawned recurrence toast ---------- */
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    },
    []
  );

  /* inline rename: focus and pre-select the current name */
  useEffect(() => {
    if (!renamingViewId) return;
    const el = renameInputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, [renamingViewId]);

  useEffect(() => {
    if (!addViewMenuOpen && !viewMenuOpen && !addCardMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAddViewMenuOpen(false);
        setViewMenuOpen(false);
        setAddCardMenuOpen(false);
      }
    };
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (addViewMenuRef.current && !addViewMenuRef.current.contains(target)) {
        setAddViewMenuOpen(false);
      }
      if (viewMenuRef.current && !viewMenuRef.current.contains(target)) {
        setViewMenuOpen(false);
      }
      if (addCardMenuRef.current && !addCardMenuRef.current.contains(target)) {
        setAddCardMenuOpen(false);
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [addViewMenuOpen, viewMenuOpen, addCardMenuOpen]);

  /* "/" focuses the ribbon search, the way the console reads */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      const tag = el?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el?.isContentEditable) {
        return;
      }
      e.preventDefault();
      searchRef.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);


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
      const options = field.options ?? [];
      list.push({
        code: `field:${field.id}`,
        label: field.name,
        kind: field.type === "date" || field.type === "time" ? "date" : "text",
        fieldId: field.id,
        fieldType: field.type,
        labelOf: (raw) => {
          if (field.type === "agent" || field.type === "member") {
            if (raw === "user") return "Me";
            return options.find((o) => o.id === raw)?.label
              ?? agents.find((a) => a.id === raw)?.name
              ?? raw;
          }
          return options.find((o) => o.id === raw)?.label ?? raw;
        },
      });
    }
    return list;
  }, [fields, agents]);

  const assignedName = useCallback(
    (value: string | null | undefined): string => {
      if (!value) return "";
      if (value === "user") return "Me";
      return agents.find((a) => a.id === value)?.name ?? value;
    },
    [agents]
  );

  /* free-text search: title, description, assignee — narrows both views alike */
  const searchTerm = search.trim().toLowerCase();
  const filterLogic: ViewFilterLogic = viewConfig.filterLogic === "or" ? "or" : "and";
  const visibleCards = useMemo(() => {
    const filtered = applyFilters(cards, viewConfig.filters ?? [], filtAttrs, filterLogic);
    /* A linked card is forced past the view's filter for as long as its dock is
       open — a deep link must never land on a board that hides it. Only that
       one card is added, so the view's filter still governs everything else. */
    const revealed =
      linkReveal && !filtered.some((c) => c.id === linkReveal)
        ? [...filtered, ...cards.filter((c) => c.id === linkReveal)]
        : filtered;
    const searched = searchTerm
      ? revealed.filter((card) => {
          const hay = [
            card.title,
            card.description ?? "",
            assignedName(assigneesFor(card)[0]),
            ...(card.assignees ?? []).map((id) =>
              id === "user" ? "Me" : card.assigneeNames?.[id] ?? assignedName(id) ?? id
            ),
            ...(card.tags ?? []),
            cardTag(card.id),
          ]
            .join(" ")
            .toLowerCase();
          return hay.includes(searchTerm);
        })
      : revealed;
    return applySorts(searched, viewConfig.sorts ?? [], filtAttrs);
  }, [cards, viewConfig, filtAttrs, filterLogic, searchTerm, assignedName, linkReveal]);

  /** card count per saved view tab (each view keeps its own filters + logic). */
  const viewCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const view of views) {
      const cfg = (view.config as ViewConfigBag | undefined) ?? {};
      const logic: ViewFilterLogic = cfg.filterLogic === "or" ? "or" : "and";
      map.set(view.id, applyFilters(cards, cfg.filters ?? [], filtAttrs, logic).length);
    }
    return map;
  }, [views, cards, filtAttrs]);

  /* ---------- ?card=<id>: focus it once its board's cards are in ----------
     Runs only when the rows in state are the ones of the linked card's board:
     an id is never judged — or opened — against a board it may not be on. */
  useEffect(() => {
    if (!pendingCard) return;
    /* A board that failed to load can never answer for the id: release the
       lanes and say so the same quiet way instead of hiding the board behind a
       link that cannot resolve. */
    if (error) {
      appliedCardRef.current = pendingCard.id;
      setPendingCard(null);
      setLinkBusy(false);
      dropCardParam();
      setLinkNotice(LINK_CARD_NOTICE);
      return;
    }
    if (boardId !== pendingCard.boardId || cardsBoardId !== boardId) return;
    const card = cards.find((c) => c.id === pendingCard.id);
    if (!card) {
      /* Deleted between the probe and this load: the same quiet outcome. */
      appliedCardRef.current = pendingCard.id;
      setPendingCard(null);
      setLinkBusy(false);
      dropCardParam();
      setLinkNotice(LINK_CARD_NOTICE);
      return;
    }
    /* A saved view's filter must never hide the card the link asked for. A view
       that holds it is switched to (board kind first, so the lane the card
       lives in is the thing on screen); if no saved view holds it, the card is
       forced past the current view's filter instead — the view rows stay read
       only, nothing is written back. */
    const holds = (view: BoardView | null): boolean => {
      const cfg = (view?.config as ViewConfigBag | undefined) ?? {};
      const logic: ViewFilterLogic = cfg.filterLogic === "or" ? "or" : "and";
      return applyFilters([card], cfg.filters ?? [], filtAttrs, logic).length > 0;
    };
    if (holds(activeView)) {
      setLinkReveal(null);
    } else {
      const fit =
        views.find((v) => viewKindOf(v) === "board" && holds(v)) ??
        views.find((v) => holds(v)) ??
        null;
      if (fit) {
        setLinkReveal(null);
        setActiveViewId(fit.id);
      } else {
        setLinkReveal(card.id);
      }
    }
    /* Free-text search is a UI narrowing, not the view: it must not hide the
       linked card either. */
    setSearch("");
    setLinkNotice(null);
    /* The dock a click opens, plus the lane scroll the click lands on anyway. */
    setPeekId(card.id);
    setScrollToCard(card.id);
    appliedCardRef.current = pendingCard.id;
    setPendingCard(null);
    setLinkBusy(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dropCardParam only calls setters
  }, [pendingCard, boardId, cardsBoardId, cards, activeView, views, filtAttrs, error]);

  /* The card only exists in the DOM after the commit that switched the view and
     let the lanes in. The first attempt runs right here — by the time an effect
     runs the commit is already in the DOM — and a few timed retries cover a
     board that arrives a frame later. */
  useEffect(() => {
    if (!scrollToCard) return;
    const id = scrollToCard;
    let tries = 0;
    let timer: number | null = null;
    const run = () => {
      const el = document.querySelector<HTMLElement>(`[data-card-id="${CSS.escape(id)}"]`);
      if (el) {
        el.scrollIntoView({ block: "nearest", inline: "nearest" });
        setScrollToCard(null);
        return;
      }
      tries += 1;
      if (tries < 12) timer = window.setTimeout(run, 40);
      else setScrollToCard(null);
    };
    run();
    return () => {
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [scrollToCard]);

  /* ---------- stat strip (meta ticker): open · due 48h · overdue ---------- */

  const stats = useMemo(() => {
    const now = Date.now();
    const day = 86_400_000;
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayMs = startOfToday.getTime();

    const openCards = visibleCards.filter((c) => c.column !== "done");
    const dueMs = (c: WorkingCard) => (c.dueDate ? dueEndMs(c.dueDate) : null);

    const overdueCards = openCards.filter((c) => {
      const t = dueMs(c);
      return t !== null && t < now;
    });
    const dueSoonCards = openCards.filter((c) => {
      const t = dueMs(c);
      return t !== null && t >= now && t <= now + 2 * day;
    });

    /* opens: new cards per day over the last week */
    const openBars = Array.from({ length: 7 }, (_, i) => {
      const from = todayMs - (6 - i) * day;
      const to = from + day;
      return openCards.filter((c) => {
        const t = new Date(c.createdAt).getTime();
        return !Number.isNaN(t) && t >= from && t < to;
      }).length;
    });
    const openWeek = openBars.reduce((a, b) => a + b, 0);

    /* due · 48h: due-date pressure over the next week */
    const dueBarsRaw = Array.from({ length: 7 }, (_, i) => {
      const from = todayMs + i * day;
      const to = from + day;
      return openCards.filter((c) => {
        const t = dueMs(c);
        return t !== null && t >= from && t < to;
      }).length;
    });
    const nextDue = openCards
      .map((c) => dueMs(c))
      .filter((t): t is number => t !== null && t >= now)
      .sort((a, b) => a - b)[0];

    /* overdue: how many were late by the end of each of the last 7 days */
    const overBars = Array.from({ length: 7 }, (_, i) => {
      const dayEnd = todayMs - (6 - i) * day + day - 1;
      return openCards.filter((c) => {
        const t = dueMs(c);
        return t !== null && t <= dayEnd;
      }).length;
    });
    const deepest = overdueCards.length
      ? Math.max(
          ...overdueCards.map((c) => {
            const t = dueMs(c);
            return t === null ? 0 : Math.ceil((now - t) / day);
          })
        )
      : 0;

    return {
      open: openCards.length,
      openDelta: `wk +${openWeek}`,
      openBars: barHeights(openBars),
      due: dueSoonCards.length,
      dueDelta: nextDue ? formatDue(new Date(nextDue).toISOString()) : "none",
      dueBars: barHeights(dueBarsRaw),
      overdue: overdueCards.length,
      overDelta: overdueCards.length ? `d -${deepest}` : "clear",
      overBars: barHeights(overBars),
    };
  }, [visibleCards]);

  const summaryChip = useMemo(() => configSummary(viewConfig, filtAttrs), [viewConfig, filtAttrs]);

  function openPopover(kind: "filter" | "sort") {
    if (kind === "filter") {
      setRuleDrafts((viewConfig.filters ?? []).map((f) => ({ ...f })));
      setFilterLogicDraft(viewConfig.filterLogic === "or" ? "or" : "and");
    }
    if (kind === "sort") setSortDrafts((viewConfig.sorts ?? []).map((s) => ({ ...s })));
    setPopover(kind);
  }

  async function saveConfig(next: {
    filters?: ViewFilter[];
    sorts?: ViewSort[];
    filterLogic?: ViewFilterLogic;
    clearFilters?: boolean;
  }) {
    if (!boardId || !activeView) return;
    const merged = {
      ...(activeView.config ?? {}),
      filters: next.clearFilters ? [] : next.filters ?? viewConfig.filters ?? [],
      sorts: next.sorts ?? viewConfig.sorts ?? [],
      filterLogic: next.clearFilters
        ? "and"
        : next.filterLogic ?? viewConfig.filterLogic ?? "and",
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

  /**
   * Applied-state cues for the toolbar: counts come from the SAVED view config
   * (db-backed), never from the popover drafts, so a filtered/sorted board is
   * labelled on a cold load and the cue clears when the rules are cleared.
   */
  const activeFilterCount = (viewConfig.filters ?? []).filter((rule) =>
    ruleComplete(rule, filtAttrs)
  ).length;
  const activeSortCount = (viewConfig.sorts ?? []).filter((s) => s.attr).length;

  /**
   * Lanes hold `visibleCards` in its own order: `applySorts` has already
   * ordered it (and falls back to `position` inside its tie-break), so an
   * active sort must not be re-sorted away. With no active sort we order by
   * `position`, which is what manual drag ordering writes.
   */
  const hasActiveSort = (viewConfig.sorts ?? []).some((s) => s.attr);
  const byColumn = useMemo(() => {
    const map = new Map<CardColumn, WorkingCard[]>();
    for (const col of CARD_COLUMNS) map.set(col, []);
    for (const card of visibleCards) map.get(card.column)?.push(card);
    if (!hasActiveSort) {
      for (const list of map.values())
        list.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    }
    return map;
  }, [visibleCards, hasActiveSort]);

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

  async function addView(nav: "kanban" | "table") {
    if (!boardId) return;
    setAddViewMenuOpen(false);
    try {
        const baseName = nav === "table" ? "Table" : "Board";
        const sameKind = views.filter((v) => viewKindOf(v) === (nav === "table" ? "table" : "board"));
        const name =
          sameKind.length === 0 ? baseName : `${baseName} ${sameKind.length + 1}`;
        const res = await api<{ view: BoardView }>(
        `/api/user/boards/${boardId}/views`,
        {
          method: "POST",
          body: JSON.stringify({
            name,
            viewType: nav,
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

  /**
   * "+ Add task" lands straight in the Mission dock: create the card in the
   * chosen lane, then open CardPeek on it so title, description and dials are
   * edited in place — this page has no create/edit card modal any more.
   */
  function openCreate(column: CardColumn) {
    void createAndPeek(column);
  }

  /** Drop ?card= without adding a history entry (dock closed, or id gone). */
  function dropCardParam() {
    if (!searchParams.has("card")) return;
    setSearchParams(
      (prev) => {
        if (!prev.has("card")) return prev;
        const next = new URLSearchParams(prev);
        next.delete("card");
        return next;
      },
      { replace: true }
    );
  }

  /**
   * Open a card exactly the way a click does, and drop any ?card= left over
   * from a link: after a deliberate pick the URL must never keep claiming the
   * card the link named. With no param this is only setPeekId.
   */
  function openCard(id: string) {
    setPeekId(id);
    setLinkNotice(null);
    setLinkReveal(null);
    if (searchParams.has("card")) {
      appliedCardRef.current = null;
      dropCardParam();
    }
  }

  async function createAndPeek(column: CardColumn) {
    if (!boardId) return;
    try {
      const res = await api<{ card: { id: string } }>(
        `/api/user/boards/${boardId}/cards`,
        { method: "POST", body: JSON.stringify({ title: "Untitled task", column }) }
      );
      await loadBoard(boardId);
      openCard(res.card.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create card.");
    }
  }

  async function confirmDelete() {
    if (!deleteTarget || !boardId) return;
    try {
      await api(`/api/user/cards/${deleteTarget.id}`, { method: "DELETE" });
      setDeleteTarget(null);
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
      const res = await api<{ card?: WorkingCard; spawned?: WorkingCard | null }>(
        `/api/user/cards/${cardId}/move`,
        {
          method: "PATCH",
          body: JSON.stringify({ column }),
        }
      );
      await loadBoard(boardId);
      announceSpawn(res?.spawned);
    } catch {
      try {
        const res = await api<{ card?: WorkingCard; spawned?: WorkingCard | null }>(
          `/api/user/cards/${cardId}`,
          {
            method: "PATCH",
            body: JSON.stringify({ column }),
          }
        );
        await loadBoard(boardId);
        announceSpawn(res?.spawned);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to move card.");
        await loadBoard(boardId);
      }
    }
  }

  /* ---------- spawned recurring card ---------- */

  /** A completed recurring card spawns its next occurrence server-side. */
  const announceSpawn = (spawned: unknown) => {
    if (!spawned) return;
    setToast("Next occurrence created");
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4200);
  };

  async function patchCard(card: WorkingCard, updates: Record<string, unknown>) {
    if (!boardId) return;
    setCards((prev) =>
      prev.map((c) =>
        c.id === card.id ? { ...c, ...(updates as Partial<WorkingCard>) } : c
      )
    );
    try {
      const res = await api<{ card?: WorkingCard; spawned?: WorkingCard | null }>(
        `/api/user/cards/${card.id}`,
        {
          method: "PATCH",
          body: JSON.stringify(updates),
        }
      );
      /* reload is the single source of truth: a spawned recurring occurrence
         arrives with the board payload, so it can never be added twice. */
      await loadBoard(boardId);
      announceSpawn(res?.spawned);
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

  /** a due chip turns rose once the due day is within 48h (or past). */
  function isDueSoon(card: WorkingCard): boolean {
    if (!card.dueDate) return false;
    const t = dueEndMs(card.dueDate);
    if (t === null) return false;
    return t - Date.now() <= 2 * 86_400_000;
  }

  const canShowBoard = boards.length > 0 && !!boardId;
  const totalCards = cards.length;

  /* ---------- view kind conversion (board <-> table) ---------- */

  /** asks for confirmation; the PATCH only fires from the confirm dialog. */
  function askKindSwitch(
    view: { id: string; name: string; kind?: "board" | "table"; viewType: "kanban" | "table" },
    to: "board" | "table"
  ) {
    setViewMenuOpen(false);
    const from = viewKindOf(view);
    if (from === to) return;
    setKindConfirm({ viewId: view.id, viewName: view.name, from, to });
  }

  async function commitKindSwitch() {
    if (!kindConfirm) return;
    const { viewId, to } = kindConfirm;
    setKindSaving(true);
    try {
      const res = await api<{ view: BoardView }>(`/api/user/views/${viewId}`, {
        method: "PATCH",
        body: JSON.stringify({ kind: to }),
      });
      setViews((prev) =>
        prev.map((v) =>
          v.id === res.view.id
            ? { ...v, ...res.view, kind: res.view.kind ?? to }
            : v
        )
      );
      if (to === "table") setTableDrafts({});
      setKindConfirm(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to change the view kind.");
    } finally {
      setKindSaving(false);
    }
  }

  /* ---------- rename a saved view tab ---------- */

  function startRename(view: { id: string; name: string }) {
    setViewMenuOpen(false);
    setAddViewMenuOpen(false);
    renameAbortRef.current = false;
    setRenameDraft(view.name);
    setRenamingViewId(view.id);
  }

  function cancelRename() {
    renameAbortRef.current = true;
    setRenamingViewId(null);
    setRenameDraft("");
  }

  /**
   * Enter / blur commits, Escape aborts. The name is written optimistically and
   * rolled back if the PATCH fails, so a reload always shows the stored value.
   */
  async function commitRename(viewId: string) {
    if (renameAbortRef.current) {
      renameAbortRef.current = false;
      return;
    }
    const view = views.find((v) => v.id === viewId);
    const next = renameDraft.trim().slice(0, 80);
    setRenamingViewId(null);
    setRenameDraft("");
    if (!view || !next || next === view.name) return;

    const previous = view.name;
    setViews((prev) => prev.map((v) => (v.id === viewId ? { ...v, name: next } : v)));
    try {
      const res = await api<{ view?: BoardView }>(`/api/user/views/${viewId}`, {
        method: "PATCH",
        body: JSON.stringify({ name: next }),
      });
      const saved = res?.view;
      if (saved?.name) {
        setViews((prev) => prev.map((v) => (v.id === viewId ? { ...v, ...saved } : v)));
      }
    } catch (err) {
      setViews((prev) => prev.map((v) => (v.id === viewId ? { ...v, name: previous } : v)));
      setError(err instanceof Error ? err.message : "Failed to rename the view.");
    }
  }

  /* ---------- card relations (tags / assignees / blocked) ---------- */

  /** `assignees` when the row has them, otherwise the legacy single assignee. */
  function assigneesOf(card: WorkingCard): string[] {
    return assigneesFor(card);
  }

  /** "user" → Me, an agent id → its name, anything else → the raw value. */
  function assigneeLabel(card: WorkingCard, id: string): string {
    if (id === "user") return "Me";
    return card.assigneeNames?.[id] || assignedName(id) || id;
  }

  /**
   * Chip tooltip: count only blockers that are still open. Ids whose card is
   * gone are ignored (they no longer block anything), so the count matches the
   * server-derived `blocked` flag instead of listing stale relations.
   */
  function blockedTooltip(card: WorkingCard): string {
    const ids = card.blockedBy ?? [];
    if (!ids.length) return "Blocked";
    const open = new Set(cards.filter((c) => c.column !== "done").map((c) => c.id));
    const count = ids.filter((id) => open.has(id)).length;
    return count > 0 ? `Blocked by ${count} open task${count === 1 ? "" : "s"}` : "Blocked";
  }

  return (
    <div className="fc-page kb-page">
      <style>{PAGE_CSS}</style>

      {canShowBoard && (
        <div className="kb-ribbon">
          <span className="kb-board-chip" title={boardName || "Board"}>
            {boardName || "Board"}
          </span>

          <div className="kb-tabs" role="group" aria-label="Board views">
            {views.map((view) => {
              const isActive = view.id === activeViewId;
              const kind = viewKindOf(view);
              const count =
                isActive && searchTerm ? visibleCards.length : viewCounts.get(view.id) ?? 0;
              return (
                <span
                  className="kb-tab-wrap"
                  key={view.id}
                  ref={isActive ? viewMenuRef : undefined}
                >
                  {renamingViewId === view.id ? (
                    <input
                      ref={renameInputRef}
                      className="kb-tab-rename"
                      type="text"
                      value={renameDraft}
                      maxLength={80}
                      aria-label={`Rename view ${view.name}`}
                      spellCheck={false}
                      autoComplete="off"
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onClick={(e) => e.stopPropagation()}
                      onBlur={() => void commitRename(view.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          e.currentTarget.blur();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          e.stopPropagation();
                          cancelRename();
                        }
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      className="kb-tab"
                      aria-pressed={isActive}
                      title={`${view.name} · ${kind} view — double-click to rename`}
                      onClick={() => setActiveViewId(view.id)}
                      onDoubleClick={() => {
                        setActiveViewId(view.id);
                        startRename(view);
                      }}
                    >
                      {kind === "table" ? (
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <rect x="3.5" y="4.5" width="17" height="15" rx="2" />
                          <path d="M3.5 9.5h17M3.5 14.5h17M9.5 4.5v15" />
                        </svg>
                      ) : (
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <rect x="3.5" y="4.5" width="6.5" height="15" rx="1.5" />
                          <rect x="14" y="4.5" width="6.5" height="9.5" rx="1.5" />
                        </svg>
                      )}
                      {view.name}
                      <span className="n">{count}</span>
                    </button>
                  )}
                  {isActive && (
                    <button
                      type="button"
                      className="kb-tab-more"
                      aria-label="View actions"
                      aria-haspopup="menu"
                      aria-expanded={viewMenuOpen}
                      title="View actions"
                      onClick={() => setViewMenuOpen((open) => !open)}
                    >
                      <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <circle cx="5.5" cy="12" r="1.6" />
                        <circle cx="12" cy="12" r="1.6" />
                        <circle cx="18.5" cy="12" r="1.6" />
                      </svg>
                    </button>
                  )}
                  {isActive && viewMenuOpen && (
                    <div className="kb-menu" role="menu" aria-label="View actions">
                      <span className="kb-menu-note">
                        {view.name} · {kind} view
                      </span>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => startRename(view)}
                      >
                        Rename view
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() =>
                          askKindSwitch(view, kind === "table" ? "board" : "table")
                        }
                      >
                        {kind === "table" ? "Switch to board" : "Switch to table"}
                      </button>
                    </div>
                  )}
                </span>
              );
            })}

            <div className="kb-add-view-wrap" ref={addViewMenuRef}>
              <button
                type="button"
                className="kb-tab-add"
                onClick={() => setAddViewMenuOpen((open) => !open)}
                title="Add view"
                aria-label="Add view"
                aria-haspopup="menu"
                aria-expanded={addViewMenuOpen}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M12 5.5v13M5.5 12h13" />
                </svg>
              </button>
              {addViewMenuOpen && (
                <div className="kb-menu" role="menu" aria-label="Create view">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => void addView("kanban")}
                  >
                    Board
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="kb-menu-teal"
                    onClick={() => void addView("table")}
                  >
                    Table
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="kb-sums">
            <span className="kb-sum">
              <b>{byColumn.get("doing")?.length ?? 0}</b> doing
            </span>
            <span className="kb-sum">
              <b>{stats.due}</b> due 48h
            </span>
            <span className="kb-sum kb-sum--warn">
              <b>{stats.overdue}</b> overdue
            </span>
          </div>

          <div className="kb-tools">
            <div className="kb-mutators">
              <button
                type="button"
                className={`kb-tbtn${popover === "filter" ? " kb-open" : ""}${
                  activeFilterCount > 0 ? " kb-armed" : ""
                }`}
                onClick={() =>
                  popover === "filter" ? setPopover(null) : openPopover("filter")
                }
                aria-label={
                  activeFilterCount > 0
                    ? `Filter, ${activeFilterCount} rule${activeFilterCount === 1 ? "" : "s"} applied`
                    : "Filter"
                }
                aria-pressed={activeFilterCount > 0}
                title={
                  activeFilterCount > 0
                    ? `Filter · ${activeFilterCount} rule${activeFilterCount === 1 ? "" : "s"} applied`
                    : "Filter"
                }
                aria-expanded={popover === "filter"}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
                  <path d="M4 5h16l-6 8v6l-4-2v-4z" />
                </svg>
                {activeFilterCount > 0 && (
                  <span className="kb-tbtn-count" aria-hidden="true">
                    {activeFilterCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                className={`kb-tbtn${popover === "sort" ? " kb-open" : ""}${
                  activeSortCount > 0 ? " kb-armed" : ""
                }`}
                onClick={() =>
                  popover === "sort" ? setPopover(null) : openPopover("sort")
                }
                aria-label={
                  activeSortCount > 0
                    ? `Sort, ${activeSortCount} rule${activeSortCount === 1 ? "" : "s"} applied`
                    : "Sort"
                }
                aria-pressed={activeSortCount > 0}
                title={
                  activeSortCount > 0
                    ? `Sort · ${activeSortCount} rule${activeSortCount === 1 ? "" : "s"} applied`
                    : "Sort"
                }
                aria-expanded={popover === "sort"}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M7 4v16M7 20l-3-3M7 20l3-3M17 20V4M17 4l-3 3M17 4l3 3" />
                </svg>
                {activeSortCount > 0 && (
                  <span className="kb-tbtn-count" aria-hidden="true">
                    {activeSortCount}
                  </span>
                )}
              </button>
              {(viewConfig.filters?.length || viewConfig.sorts?.length) ? (
                <button
                  type="button"
                  className="kb-sum"
                  onClick={() => void saveConfig({ clearFilters: true, sorts: [] })}
                  title="Clear the filters and sorts of this tab"
                >
                  reset
                </button>
              ) : null}
              {summaryChip && (
                <span className="kb-sum" title={summaryChip}>
                  {summaryChip}
                </span>
              )}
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
                <div className="kb-logic-row">
                  <span className="kb-logic-label">rules</span>
                  <div className="kb-seg" role="group" aria-label="Combine filter rules with">
                    <button
                      type="button"
                      className={`kb-seg-btn${filterLogicDraft === "and" ? " is-on" : ""}`}
                      aria-pressed={filterLogicDraft === "and"}
                      onClick={() => setFilterLogicDraft("and")}
                    >
                      and
                    </button>
                    <button
                      type="button"
                      className={`kb-seg-btn${filterLogicDraft === "or" ? " is-on" : ""}`}
                      aria-pressed={filterLogicDraft === "or"}
                      onClick={() => setFilterLogicDraft("or")}
                    >
                      or
                    </button>
                  </div>
                  <span className="kb-logic-note">
                    {filterLogicDraft === "or" ? "any rule may match" : "every rule must match"}
                  </span>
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
                          ) : attr?.kind === "date" || attr?.kind === "datetime" ? (
                            <DatePicker
                              mode="date"
                              className="kb-rule-date"
                              aria-label={`${attr.label} value`}
                              placeholder="any date"
                              value={rule.value ?? ""}
                              onChange={(next) =>
                                setRuleDrafts((prev) =>
                                  prev.map((r, j) => (j === i ? { ...r, value: next ?? "" } : r))
                                )
                              }
                            />
                          ) : (
                            <input
                              className="kb-rule-value"
                              type="text"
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
                    onClick={() =>
                      void saveConfig({ filters: ruleDrafts, filterLogic: filterLogicDraft })
                    }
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

            <div className="kb-split-wrap" ref={addCardMenuRef}>
              <div className="kb-split">
                <button
                  type="button"
                  className="kb-split-main"
                  onClick={() => {
                    setAddCardMenuOpen(false);
                    openCreate("inbox");
                  }}
                >
                  + Add task
                </button>
                <button
                  type="button"
                  className="kb-split-more"
                  aria-label="Add options"
                  aria-haspopup="menu"
                  aria-expanded={addCardMenuOpen}
                  title="Add options"
                  onClick={() => setAddCardMenuOpen((open) => !open)}
                />
              </div>
              {addCardMenuOpen && (
                <div className="kb-menu kb-menu--right" role="menu" aria-label="Add task">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setAddCardMenuOpen(false);
                      openCreate("inbox");
                    }}
                  >
                    Board card
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="kb-menu-teal"
                    onClick={() => {
                      setAddCardMenuOpen(false);
                      openCreate("inbox");
                    }}
                  >
                    Table row
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              className="kb-tbtn kb-tbtn--wide"
              onClick={() => setFieldModalOpen(true)}
              title="Fields"
              aria-label="Fields"
            >
              Fields
            </button>

            <label className="kb-search">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <circle cx="11" cy="11" r="7" />
                <path d="M21 21l-4-4" />
              </svg>
              <input
                ref={searchRef}
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="search tasks"
                aria-label="Search tasks"
              />
              <span className="kb-kbd">/</span>
            </label>
          </div>
        </div>
      )}

      {canShowBoard && (
        <div className="kb-ticker" aria-label="Board metrics">
          <div className="kb-tick">
            <div className="kb-tick-top">
              <span className="kb-tick-k">Open</span>
              <span className="kb-tick-v">{stats.open}</span>
              <span className="kb-tick-d">{stats.openDelta}</span>
            </div>
            <div className="kb-spark" aria-hidden="true">
              {stats.openBars.map((h, i) => (
                <i key={i} style={{ height: `${h}%` }} />
              ))}
            </div>
          </div>
          <div className="kb-tick kb-tick--due">
            <div className="kb-tick-top">
              <span className="kb-tick-k">Due · 48h</span>
              <span className="kb-tick-v">{stats.due}</span>
              <span className="kb-tick-d">{stats.dueDelta}</span>
            </div>
            <div className="kb-spark" aria-hidden="true">
              {stats.dueBars.map((h, i) => (
                <i key={i} style={{ height: `${h}%` }} />
              ))}
            </div>
          </div>
          <div className="kb-tick kb-tick--over">
            <div className="kb-tick-top">
              <span className="kb-tick-k">Overdue</span>
              <span className="kb-tick-v">{stats.overdue}</span>
              <span className="kb-tick-d">{stats.overDelta}</span>
            </div>
            <div className="kb-spark" aria-hidden="true">
              {stats.overBars.map((h, i) => (
                <i key={i} style={{ height: `${h}%` }} />
              ))}
            </div>
          </div>
        </div>
      )}

      <div className="fc-body kb-body">
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}

        {loading && canShowBoard && <p className="kb-loading">Loading board…</p>}
        {linkBusy && canShowBoard && <p className="kb-loading">Focusing task…</p>}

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

        {canShowBoard && !tableMode && !linkBusy && (
          <div className="kb-bay">
            <div className="kb-note">
              <span className="kb-note-tick" aria-hidden="true" />
              board view
              <span className="kb-note-rule" aria-hidden="true" />
              <span>
                {totalCards} card{totalCards === 1 ? "" : "s"} · {fields.length} field
                {fields.length === 1 ? "" : "s"}
              </span>
            </div>
            <svg
              className="kb-arcs"
              viewBox="0 0 1344 340"
              fill="none"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <path d="M-40 268 C 260 140, 480 190, 700 150 S 1100 60, 1390 120" stroke="rgba(14,165,233,.30)" strokeWidth="1.2" strokeDasharray="2 7" />
              <path d="M-40 310 C 320 240, 620 260, 880 190 S 1220 110, 1390 170" stroke="rgba(14,165,233,.20)" strokeWidth="1" />
              <path d="M-40 210 C 300 90, 560 120, 820 100 S 1180 20, 1400 70" stroke="rgba(90,140,190,.20)" strokeWidth="1" strokeDasharray="1 6" />
              <circle cx="700" cy="150" r="3" fill="rgba(14,165,233,.42)" />
              <circle cx="1020" cy="92" r="2.4" fill="rgba(34,211,238,.4)" />
              <circle cx="360" cy="206" r="2.4" fill="rgba(90,140,190,.36)" />
            </svg>
            <div className="kb-board">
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
                    <div className="kb-col-headtext">
                      <h2 className="kb-col-title">{COLUMN_LABELS[column]}</h2>
                      <span className="kb-col-cap">{COLUMN_CAPS[column]}</span>
                    </div>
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
                        data-card-id={card.id}
                        className={`kb-card ${
                          dragCardId === card.id ? "is-dragging" : ""
                        }${card.blocked ? " is-blocked" : ""}`}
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
                        onClick={() => openCard(card.id)}
                      >
                        <div className="kb-card-top">
                          {card.blocked && (
                            <span
                              className="kb-chip kb-chip--blocked"
                              title={blockedTooltip(card)}
                            >
                              <svg viewBox="0 0 16 16" aria-hidden="true">
                                <rect x="3.2" y="7" width="9.6" height="6.4" rx="1.4" />
                                <path d="M5.6 7V5.4a2.4 2.4 0 0 1 4.8 0V7" />
                              </svg>
                              BLOCKED
                            </span>
                          )}
                          {card.priority > 0 && (
                            <span className={`kb-chip kb-chip--p${card.priority}`}>
                              {PRIORITY_LABELS[card.priority]}
                            </span>
                          )}
                          {card.dueDate && (
                            <span
                              className={`kb-chip kb-chip--due${
                                isDueSoon(card) ? " is-soon" : ""
                              }`}
                            >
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
                          <span className="kb-id-tag" title={`Card ${cardTag(card.id)}`}>
                            {cardTag(card.id)}
                          </span>
                        </div>

                        <h3 className="kb-card-title">{card.title}</h3>

                        {card.description && (
                          <p className="kb-card-desc">{card.description}</p>
                        )}

                        <div className="kb-card-meta">
                          {assigneesOf(card)
                            .slice(0, 3)
                            .map((who) => (
                              <span
                                key={`who-${who}`}
                                className="kb-chip kb-chip--who"
                                title={`Assigned to ${assigneeLabel(card, who)}`}
                              >
                                {assigneeLabel(card, who)}
                              </span>
                            ))}
                          {assigneesOf(card).length > 3 && (
                            <span
                              className="kb-chip kb-chip--who"
                              title={assigneesOf(card)
                                .slice(3)
                                .map((who) => assigneeLabel(card, who))
                                .join(", ")}
                            >
                              +{assigneesOf(card).length - 3}
                            </span>
                          )}
                          {(card.tags ?? []).slice(0, 3).map((tag) => (
                            <span
                              key={`tag-${tag}`}
                              className="kb-chip kb-chip--tag"
                              title={`Tag ${tag}`}
                            >
                              {tag}
                            </span>
                          ))}
                          {(card.tags ?? []).length > 3 && (
                            <span
                              className="kb-chip kb-chip--tag"
                              title={(card.tags ?? []).slice(3).join(", ")}
                            >
                              +{(card.tags ?? []).length - 3}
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
          </div>
        )}

        {canShowBoard && tableMode && !linkBusy && (
          <div className="kb-bay">
            <div className="kb-note">
              <span className="kb-note-tick" aria-hidden="true" />
              table view
              <span className="kb-note-rule" aria-hidden="true" />
              <span>
                {visibleCards.length} row{visibleCards.length === 1 ? "" : "s"} · etched
                column keys · hover to lift
              </span>
            </div>
            <section className="kb-sheet">
              <div className="kb-sheet-hd">
                <h3>{activeView?.name ?? "All tasks"}</h3>
                <span className="kb-hint">
                  {visibleCards.length} row{visibleCards.length === 1 ? "" : "s"} · cell
                  editing on blur
                </span>
              </div>
              <div className="kb-sheet-scroll">
            <table className="kb-table">
              <thead>
                <tr>
                  <th>ID<span className="kb-etch"> ·</span></th>
                  <th>Task<span className="kb-etch"> ·</span></th>
                  <th>Description<span className="kb-etch"> ·</span></th>
                  <th>Status<span className="kb-etch"> ·</span></th>
                  <th>Priority<span className="kb-etch"> ·</span></th>
                  <th>Due<span className="kb-etch"> ·</span></th>
                  <th>Remind<span className="kb-etch"> ·</span></th>
                  <th>Assigned<span className="kb-etch"> ·</span></th>
                  {fields.map((field) => (
                    <th key={field.id}>
                      {field.name}
                      <span className="kb-etch"> ·</span>
                    </th>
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
                    <tr key={card.id} data-card-id={card.id} className={card.blocked ? "kb-row--blocked" : undefined}>
                      <td className="kb-rowid" title={`Card ${cardTag(card.id)}`}>
                        {cardTag(card.id)}
                        {card.blocked && (
                          <span
                            className="kb-chip kb-chip--blocked kb-rowid-block"
                            title={blockedTooltip(card)}
                          >
                            <svg viewBox="0 0 16 16" aria-hidden="true">
                              <rect x="3.2" y="7" width="9.6" height="6.4" rx="1.4" />
                              <path d="M5.6 7V5.4a2.4 2.4 0 0 1 4.8 0V7" />
                            </svg>
                            BLOCKED
                          </span>
                        )}
                      </td>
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
                        <SelectSheet
                          mode="single"
                          className="kb-cell-ss"
                          aria-label="Status"
                          value={card.column}
                          options={CARD_COLUMNS.map((col) => ({
                            id: col,
                            label: COLUMN_LABELS[col],
                          }))}
                          onChange={(next) => {
                            if (next && next !== card.column) {
                              void patchCard(card, { column: next as CardColumn });
                            }
                          }}
                        />
                      </td>
                      <td>
                        <SelectSheet
                          mode="single"
                          className="kb-cell-ss"
                          aria-label="Priority"
                          value={String(card.priority)}
                          options={PRIORITY_LABELS.map((label, i) => ({
                            id: String(i),
                            label,
                          }))}
                          onChange={(next) => {
                            if (next && Number(next) !== card.priority) {
                              void patchCard(card, { priority: Number(next) });
                            }
                          }}
                        />
                      </td>
                      <td>
                        <DatePicker
                          mode="date"
                          className="kb-cell-date"
                          aria-label="Due date"
                          value={card.dueDate ? card.dueDate.slice(0, 10) : ""}
                          onChange={(next) =>
                            void patchCard(card, {
                              dueDate: next
                                ? new Date(`${next}T00:00:00Z`).toISOString()
                                : null,
                            })
                          }
                        />
                      </td>
                      <td>
                        <DatePicker
                          mode="datetime"
                          className="kb-cell-date"
                          aria-label="Remind at"
                          value={card.remindAt ?? ""}
                          onChange={(next) => void patchCard(card, { remindAt: next })}
                        />
                      </td>
                      <td>
                        <SelectSheet
                          mode="multi"
                          className="kb-cell-ss"
                          aria-label="Assigned"
                          placeholder="Not set"
                          clearable
                          value={assigneesFor(card)}
                          options={[
                            { id: "user", label: "Me" },
                            ...activeAgents.map((a) => ({ id: a.id, label: a.name })),
                          ]}
                          onChange={(next) => {
                            /* The cell writes the whole list plus the legacy
                               single column: `assignedTo` is the first pick
                               (or null when the list empties), because every
                               reader — search haystack, blocked tooltip,
                               filters — resolves assignees[0] first and falls
                               back to assignedTo only when the array is empty. */
                            const current = assigneesFor(card);
                            if (
                              next.length === current.length &&
                              next.every((id, i) => id === current[i])
                            ) {
                              return;
                            }
                            void patchCard(card, {
                              assignees: next,
                              assignedTo: next[0] ?? null,
                            });
                          }}
                        />
                      </td>
                      {fields.map((field) => {
                        const value = card.customFields?.[field.id];
                        if (field.type === "multi_select") {
                          return (
                            <td key={field.id}>
                              <SelectSheet
                                mode="multi"
                                className="kb-cell-ss"
                                aria-label={field.name}
                                placeholder="—"
                                clearable
                                value={
                                  Array.isArray(value)
                                    ? (value as unknown[]).map(String)
                                    : []
                                }
                                options={(field.options ?? []).map((option) => ({
                                  id: option.id || option.label,
                                  label: option.label,
                                }))}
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
                        {dirty && <span className="muted"> •</span>}
                        <button
                          type="button"
                          className="kb-row-del"
                          onClick={() => setDeleteTarget(card)}
                          aria-label="Delete card"
                          title="Delete card"
                        >
                          <svg
                            width="13"
                            height="13"
                            viewBox="0 0 16 16"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.4"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <path d="M3.2 4.6h9.6M6.3 4.6V3.4a1 1 0 0 1 1-1h1.4a1 1 0 0 1 1 1v1.2" />
                            <path d="M4.4 4.6l.6 8a1.2 1.2 0 0 0 1.2 1.1h3.6a1.2 1.2 0 0 0 1.2-1.1l.6-8" />
                            <path d="M6.7 7.2v4M9.3 7.2v4" />
                          </svg>
                        </button>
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
              <div className="kb-sheet-ft">
                <span>
                  rows {visibleCards.length === 0 ? 0 : 1}-{visibleCards.length} of{" "}
                  {visibleCards.length}
                </span>
                <span aria-hidden="true">·</span>
                <span className="kb-ft-views">
                  view: {activeView?.name ?? "table"} ·{" "}
                  {searchTerm ? `search "${search.trim()}"` : "unfiltered"}
                </span>
                <span className="kb-ft-rows">
                  {stats.open} open · {stats.due} due 48h · {stats.overdue} overdue
                </span>
              </div>
            </section>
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

      {peekId && (
        <CardPeek
          cardId={peekId}
          onClose={() => {
            setPeekId(null);
            /* Closing the dock drops the link: the URL must not keep pointing
               at a card nobody is looking at. */
            setLinkReveal(null);
            dropCardParam();
            if (boardId) void loadBoard(boardId);
          }}
          onChanged={() => {
            if (boardId) void loadBoard(boardId);
          }}
        />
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

      {kindConfirm && (
        <ConfirmDialog
          title={`Switch view to ${kindConfirm.to}`}
          message={
            kindConfirm.to === "table"
              ? `Switch "${kindConfirm.viewName}" from the board to the table view? The cards, fields and filters stay exactly as they are — only the presentation changes.`
              : `Switch "${kindConfirm.viewName}" from the table back to the board view? The cards, fields and filters stay exactly as they are — only the presentation changes.`
          }
          confirmLabel={kindSaving ? "Switching…" : `Switch to ${kindConfirm.to}`}
          danger={false}
          onConfirm={() => {
            if (!kindSaving) void commitKindSwitch();
          }}
          onCancel={() => setKindConfirm(null)}
        />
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

      {/* A ?card= id that no longer resolves — one quiet line, said once. It is
          fixed to the viewport, like the toast below it, so it can never push
          or narrow the board at any width. */}
      {linkNotice && (
        <p className="kb-link-note" role="status">
          {linkNotice}
        </p>
      )}

      {toast && (
        <div className="kb-toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}
