import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useSearchParams, useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { Modal } from "../components/Modal";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { CardPeek } from "../components/CardPeek";
import { LinkChip } from "../components/LinkChips";
import { SelectSheet } from "../components/SelectSheet";
import { DatePicker } from "../components/DatePicker";
import { useAuth } from "../hooks/useAuth";
import { useI18n } from "../i18n";
import {
  closedStatusKeys,
  type Agent,
  type Board,
  type BoardStatus,
  type Card,
  type CardColumn,
  type ViewFilterLogic,
} from "../types";

/* ===========================================================================
   PRIORITIES — user-defined levels (prefs.priorities)
   ---------------------------------------------------------------------------
   A card's priority is an INTEGER LEVEL INDEX on disk (`cards.priority`, 0 =
   no priority), so the levels array is POSITIONAL: index 0 is the "none" row,
   index n is `levels[n]`. Only the label, the ranking weight (0.0–1.0) and the
   colour are per-account data. Sorting and the priority filter read the
   WEIGHT, never the raw index, so renaming a level changes nothing, and a card
   whose level was deleted ranks as "none" instead of crashing.
   =========================================================================== */

export type PriorityLevel = {
  id: string;
  label: string;
  /** ranking weight: 0.0 sorts below everything, 1.0 tops the board */
  value: number;
  /** #rrggbb — drives the chip tint and its dot */
  color: string;
};

/** top-level key inside user_prefs.prefs */
const PRIORITY_PREFS_KEY = "priorities";
const PRIORITY_MAX_LEVELS = 8;

/** the four levels the board shipped with: none · low · medium · high */
const DEFAULT_PRIORITIES: PriorityLevel[] = [
  { id: "none", label: "None", value: 0, color: "#94a3b8" },
  { id: "low", label: "Low", value: 0.25, color: "#64748b" },
  { id: "medium", label: "Medium", value: 0.5, color: "#d97706" },
  { id: "high", label: "High", value: 1, color: "#e11d48" },
];

const cloneDefaultPriorities = (): PriorityLevel[] =>
  DEFAULT_PRIORITIES.map((level) => ({ ...level }));

const HEX_COLOUR = /^#[0-9a-fA-F]{6}$/;

/** 0.0 – 1.0, two decimals (the field steps by 0.1 but keeps typed precision) */
function clampWeight(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, Math.round(n * 100) / 100));
}

/** weight as short text: 0 → "0", 0.5 → "0.5", 0.25 → "0.25" */
function formatWeight(n: number): string {
  return String(clampWeight(n));
}

/**
 * Stored prefs -> levels. Unreadable data falls back to the defaults, and a
 * single bad row is dropped rather than poisoning the whole list. Index 0 is
 * pinned to weight 0: "no priority" can never outrank a real level.
 */
function sanitizePriorities(raw: unknown): PriorityLevel[] {
  if (!Array.isArray(raw)) return cloneDefaultPriorities();
  const out: PriorityLevel[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (out.length >= PRIORITY_MAX_LEVELS) break;
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const label = typeof row.label === "string" ? row.label.trim().slice(0, 24) : "";
    if (!label) continue;
    /* ids key the popover rows, so a duplicate (or blank) id is reissued */
    let id = typeof row.id === "string" && row.id ? row.id.slice(0, 64) : `p-${out.length}`;
    if (seen.has(id)) id = `p-${out.length}`;
    seen.add(id);
    const color = HEX_COLOUR.test(String(row.color ?? ""))
      ? String(row.color).toLowerCase()
      : "#64748b";
    out.push({ id, label, value: clampWeight(Number(row.value)), color });
  }
  if (!out.length) return cloneDefaultPriorities();
  out[0] = { ...out[0], value: 0 };
  return out;
}

function hexRgb(hex: string): { r: number; g: number; b: number } {
  if (!HEX_COLOUR.test(hex)) return { r: 100, g: 116, b: 139 };
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  };
}

/**
 * Chip look for one level colour: a 10% wash, a 32% frame, and label text
 * pulled 55% toward the frost ink so even a pale yellow stays legible.
 */
function priorityChipStyle(color: string): CSSProperties {
  const { r, g, b } = hexRgb(color);
  const mix = (c: number, target: number) => Math.round(c + (target - c) * 0.55);
  return {
    background: `rgba(${r}, ${g}, ${b}, 0.10)`,
    borderColor: `rgba(${r}, ${g}, ${b}, 0.32)`,
    color: `rgb(${mix(r, 15)}, ${mix(g, 23)}, ${mix(b, 42)})`,
  };
}

/** ranking weight of a stored level index — 0 for none or a deleted level. */
function priorityWeight(levels: PriorityLevel[], index: unknown): number {
  return priorityLevelAt(levels, index)?.value ?? 0;
}

/**
 * The level a stored index names, or null for 0 / a deleted level.
 *
 * The bounds test is deliberate: an index past the end of the array means that
 * level was deleted, and it must read as NONE. Clamping it into the shorter
 * array would silently promote the card to whichever level now happens to sit
 * at the last index — the chip, the "load" figure and the sort would all agree
 * on the wrong level. Nothing here writes to the card, so the stored index
 * survives and comes back if the level is re-added.
 */
function priorityLevelAt(levels: PriorityLevel[], index: unknown): PriorityLevel | null {
  const i = Number(index);
  if (!Number.isFinite(i) || i <= 0) return null;
  const at = Math.trunc(i);
  if (at >= levels.length) return null;
  return levels[at] ?? null;
}

/**
 * A saved filter value -> the weight it names. Views saved before levels were
 * configurable stored the raw index ("1".."3"); anything above 1 is read as an
 * index, so those filters keep matching after the upgrade.
 */
function priorityRuleWeight(levels: PriorityLevel[], raw: string | undefined): number {
  const n = Number(raw ?? "");
  if (!Number.isFinite(n)) return Number.NaN;
  if (n > 1) return priorityWeight(levels, Math.trunc(n));
  return n;
}

/** the option a saved rule should highlight in the filter picker. */
function priorityRuleDraft(levels: PriorityLevel[], raw: string | undefined): string {
  const text = raw ?? "";
  const n = Number(text);
  if (text === "" || !Number.isFinite(n) || n <= 1) return text;
  return String(priorityWeight(levels, Math.trunc(n)));
}

/** one priority chip — the level's own colour and label, never the old ramp */
function PriorityChip({ level, className = "" }: { level: PriorityLevel; className?: string }) {
  return (
    <span
      className={`kb-chip kb-chip--prio${className ? ` ${className}` : ""}`}
      style={priorityChipStyle(level.color)}
      title={`Priority · ${level.label}`}
    >
      <i className="kb-prio-dot" aria-hidden="true" style={{ background: level.color }} />
      {level.label}
    </span>
  );
}

/** said once when a /kanban?card=<id> link no longer resolves */
const LINK_CARD_NOTICE = "That card could not be found";

/**
 * Synthetic lane key for cards whose state no longer exists. It never reaches
 * the server: it exists only so a race (state deleted while a card sits in it)
 * shows the card instead of losing it.
 */
const ORPHAN_LANE = "__orphan__";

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

/** phone breakpoint for the stacked list that replaces a table-kind view. */
const MOBILE_LIST_QUERY = "(max-width: 760px)";

/** live matchMedia flag; false without a window (SSR) or matchMedia support. */
function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return false;
    }
    return window.matchMedia(query).matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mql = window.matchMedia(query);
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    setMatches(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);

  return matches;
}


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

/** The six preset swatches in the state editor (mockup order). */
const STATE_SWATCHES = ["#14b8a6", "#8b5cf6", "#f59e0b", "#f43f5e", "#0ea5e9", "#64748b"];

/** The completion ring's circumference: 2πr with the preview's r=13 → 81.68. */
const RING_C = 2 * Math.PI * 13;

/** Everything the state editor holds between open and Done. `ring` is the
    completion gauge as a PERCENT (0–100, step 5 in the control); the wire
    value is ring/100, which is the 0..1 range the API stores. */
type StateDraft = {
  label: string;
  description: string;
  color: string;
  terminal: boolean;
  removeAfter: number;
  ring: number;
};

/**
 * The colour field is free text: a hex ref (#0ea5e9, #0e9) or an RGB ref
 * (rgb(14, 165, 233)) both parse to the one canonical shape the column holds —
 * lowercase #rrggbb. Anything else returns null so a broken colour is rejected
 * before it can reach the row and paint an unreadable lane.
 */
function normalizeColorRef(ref: string): string | null {
  const value = ref.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(value);
  if (hex) {
    const digits = hex[1];
    const full = digits.length === 3 ? digits.split("").map((c) => c + c).join("") : digits;
    return `#${full}`;
  }
  const rgb = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/.exec(value);
  if (rgb) {
    const parts = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
    if (parts.some((n) => n > 255)) return null;
    return `#${parts.map((n) => n.toString(16).padStart(2, "0")).join("")}`;
  }
  return null;
}

/**
 * Interpolate `{{param}}` slots as JSX, so the dynamic parts of a sentence (a
 * state's label, a card count) can carry emphasis WITHOUT HTML in the
 * catalogue: the locale files stay plain text, and translators stay free to
 * reorder the sentence around the placeholders.
 */
function interpolateNodes(template: string, params: Record<string, ReactNode>): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\{\{([\w.]+)\}\}/g;
  let last = 0;
  let i = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(template))) {
    if (m.index > last) out.push(template.slice(last, m.index));
    const value = params[m[1]];
    out.push(value === undefined ? m[0] : <Fragment key={`p${i}`}>{value}</Fragment>);
    last = m.index + m[0].length;
    i += 1;
  }
  if (last < template.length) out.push(template.slice(last));
  return out;
}

/** a view's kind, reading the newer `kind` column first. */
function viewKindOf(view: { kind?: "board" | "table"; viewType: "kanban" | "table" }): "board" | "table" {
  if (view.kind) return view.kind;
  return view.viewType === "table" ? "table" : "board";
}


/* ===========================================================================
   TAB CONFIG — filters + sorts stored on the saved view row (db-backed).
   A filter tree combines rules with AND (default) or OR per group; groups
   nest with no depth cap. Sorts are an ordered list with no count cap.
   Applied client-side.
   =========================================================================== */

type FilterOp = "is" | "is_not" | "before" | "after" | "contains" | "is_empty";

type ViewFilter = { attr: string; op: FilterOp; value?: string };

/** One node of a saved view's filter tree. A child may be a rule or a group. */
type ViewFilterGroup = {
  mode?: "and" | "or";
  rules?: ViewFilter[];
  groups?: ViewFilterGroup[];
};

type ViewSort = { attr: string; dir: "asc" | "desc" };

type ViewConfigBag = {
  filters?: ViewFilter[];
  /** the root group's sub-groups; absent for every pre-groups config */
  filterGroups?: ViewFilterGroup[];
  sorts?: ViewSort[];
  column?: string;
  /** "and" (default) requires every rule to match; "or" requires any one. */
  filterLogic?: ViewFilterLogic;
};

/** translate a catalogue key without importing the hook at module scope */
type Tr = (key: string) => string;

/** a live filter summary split so the sheet can style operators and parens */
type SummarySegment = { text: string; kind: "text" | "op" | "paren" };

/** Building blocks the filter/sort popovers can talk about. */
type FiltAttr = {
  code: string;
  label: string;
  kind: "column" | "priority" | "date" | "datetime" | "assigned" | "text" | "bool";
  /** for kind "date"/"datetime" fields embedded directly on the card */
  cardKey?: "dueDate" | "remindAt";
  /** raw stored value -> the label people see and type (select option ids,
   *  agent/member ids); identity when absent */
  labelOf?: (raw: string) => string;
  /** kind "priority": a stored level index -> its ranking WEIGHT (0 when the
   *  level was deleted). Sorting and filtering compare weights, never the raw
   *  indexes, so renaming or reordering levels can never corrupt a sort. */
  weightOf?: (raw: unknown) => number;
  /** kind "priority": a stored rule value -> the weight it names. Rules saved
   *  by older builds hold the raw index, which this maps forward. */
  ruleWeightOf?: (raw: string | undefined) => number;
  /** kind "priority": is this stored index "none"? A level that was deleted
   *  reads as none (its index no longer names a level), so "is empty" must not
   *  treat an orphaned card as an assigned level. */
  isNoneOf?: (raw: unknown) => boolean;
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
/* a boolean attribute (unread) answers only is / is not against true or false:
   the server-side filter rule understands nothing else. */
const OPS_FOR_BOOL = ["is", "is_not"] as const;
/** the two words a boolean rule stores: the same strings the API accepts. */
const BOOL_VALUES = ["true", "false"] as const;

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
  if (attr.kind === "bool") return card.unread === true;
  if (attr.cardKey) return card[attr.cardKey];
  if (attr.code === "updatedAt") return card.updatedAt;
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
 * Raw value as comparable text. Stored ids (a priority level index, for
 * instance) differ from the labels people type in the filter editor, so every
 * id goes through `labelOf` first: comparing ids to labels is why such rules
 * never matched.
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
 *   priority  compares the configured WEIGHT of the card's level (the editor
 *             stores the weight; older rules stored the raw index and are
 *             mapped forward), so a renamed or deleted level never breaks it;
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
    if (attr.kind === "priority")
      return attr.isNoneOf ? attr.isNoneOf(raw) : card.priority === 0;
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
    const want = attr.ruleWeightOf
      ? attr.ruleWeightOf(rule.value)
      : Number(rule.value);
    const got = attr.weightOf ? attr.weightOf(raw) : Number(raw);
    const hit = Number.isFinite(want) && got === want;
    return rule.op === "is" ? hit : !hit;
  }

  if (attr.kind === "bool") {
    /* the rule stores the words "true" / "false"; the card holds a boolean,
       so both sides are normalised before they meet. Equality, never OR: a
       "true" rule must not match every card. */
    const hit = (raw === true) === ((rule.value ?? "").toLowerCase() === "true");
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

/** Does this group hold at least one complete rule anywhere below it? */
function groupHasActive(group: ViewFilterGroup, attrs: FiltAttr[]): boolean {
  if ((group.rules ?? []).some((rule) => ruleComplete(rule, attrs))) return true;
  return (group.groups ?? []).some((sub) => groupHasActive(sub, attrs));
}

/**
 * One filter group against one card. Incomplete rules / inactive groups are
 * dropped at every level, so an empty group is neutral (it passes) — exactly
 * today's flat behaviour, where `active` was empty and every card showed. The
 * label of each joiner comes from the ENCLOSING group's mode.
 */
function groupPasses(group: ViewFilterGroup, card: WorkingCard, attrs: FiltAttr[]): boolean {
  const rules = (group.rules ?? []).filter((rule) => ruleComplete(rule, attrs));
  const groups = (group.groups ?? []).filter((sub) => groupHasActive(sub, attrs));
  const kids = [
    ...rules.map((rule) => {
      const attr = attrs.find((a) => a.code === rule.attr);
      return attr ? ruleMatches(card, rule, attr) : false;
    }),
    ...groups.map((sub) => groupPasses(sub, card, attrs)),
  ];
  if (!kids.length) return true;
  return (group.mode ?? "and") === "or" ? kids.some(Boolean) : kids.every(Boolean);
}

function applyFilters(
  cards: WorkingCard[],
  config: ViewConfigBag,
  attrs: FiltAttr[]
): WorkingCard[] {
  const root: ViewFilterGroup = {
    mode: config.filterLogic === "or" ? "or" : "and",
    rules: config.filters ?? [],
    groups: config.filterGroups ?? [],
  };
  if (!groupHasActive(root, attrs)) return cards;
  return cards.filter((card) => groupPasses(root, card, attrs));
}

/** Complete rules across the WHOLE tree (root + every nested group). */
function countActiveRules(group: ViewFilterGroup, attrs: FiltAttr[]): number {
  let count = (group.rules ?? []).filter((rule) => ruleComplete(rule, attrs)).length;
  for (const sub of group.groups ?? []) count += countActiveRules(sub, attrs);
  return count;
}

function compareBy(attr: FiltAttr, a: WorkingCard, b: WorkingCard): number {
  const va = rawAttrValue(a, attr);
  const vb = rawAttrValue(b, attr);
  const nn = nullsLast(va, vb);
  if (nn !== null) return nn;
  /* a priority sorts by the configured weight of its level, not by index:
     index 3 renamed to "P1" must not outrank index 1 at 0.9 */
  if (attr.kind === "priority" && attr.weightOf) {
    return attr.weightOf(va) - attr.weightOf(vb);
  }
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

/** One group as chip text; nested groups are parenthesised. */
function configGroupSummary(
  group: ViewFilterGroup,
  attrs: FiltAttr[],
  isRoot: boolean
): string {
  const rules: string[] = [];
  for (const f of group.rules ?? []) {
    const label = attrs.find((a) => a.code === f.attr)?.label ?? f.attr;
    const op = OPS.find((o) => o.value === f.op)?.label ?? f.op;
    const val = f.value ? `=${f.value}` : "";
    rules.push(`${label} ${op}${val}`);
  }
  const subs = (group.groups ?? [])
    .map((sub) => configGroupSummary(sub, attrs, false))
    .filter(Boolean);
  const items = [...rules, ...subs];
  if (!items.length) return "";
  const joined = items.join(group.mode === "or" ? " or " : " · ");
  return isRoot ? joined : `(${joined})`;
}

/** human mono summary of a view config: "status=DOING · DUE ASC". */
function configSummary(config: ViewConfigBag, attrs: FiltAttr[]): string {
  const parts: string[] = [];
  const filterText = configGroupSummary(
    {
      mode: config.filterLogic === "or" ? "or" : "and",
      rules: config.filters ?? [],
      groups: config.filterGroups ?? [],
    },
    attrs,
    true
  );
  if (filterText) parts.push(filterText);
  for (const s of config.sorts ?? []) {
    const label = attrs.find((a) => a.code === s.attr)?.label ?? s.attr;
    parts.push(`${label} ${s.dir}`);
  }
  return parts.join(" · ");
}

/**
 * The live filter summary as styled segments. Pure: `t` and the human-value
 * formatter are passed in, so this can never reach for a hook at module scope.
 */
function filterSummarySegments(
  group: ViewFilterGroup,
  attrs: FiltAttr[],
  humanValue: (rule: ViewFilter) => string,
  t: Tr
): SummarySegment[] {
  const out: SummarySegment[] = [];
  const rules = (group.rules ?? []).filter((rule) => ruleComplete(rule, attrs));
  const subs = (group.groups ?? []).filter((sub) => groupHasActive(sub, attrs));
  const opText = group.mode === "or" ? t("sheet.or") : t("sheet.and");
  let first = true;
  const join = () => {
    if (!first) out.push({ text: ` ${opText} `, kind: "op" });
    first = false;
  };
  for (const rule of rules) {
    join();
    const attr = attrs.find((a) => a.code === rule.attr);
    const label = attr?.label ?? rule.attr;
    const op = OPS.find((o) => o.value === rule.op)?.label ?? rule.op;
    out.push({ text: `${label} `, kind: "text" });
    out.push({ text: op, kind: "op" });
    if (rule.op !== "is_empty") out.push({ text: ` ${humanValue(rule)}`, kind: "text" });
  }
  for (const sub of subs) {
    join();
    out.push({ text: "(", kind: "paren" });
    out.push(...filterSummarySegments(sub, attrs, humanValue, t));
    out.push({ text: ")", kind: "paren" });
  }
  return out;
}

/** Sort presets store catalogue keys; the sheet resolves them with `t`. */
const SORT_PRESETS: { labelKey: string; sorts: ViewSort[] }[] = [
  {
    labelKey: "sheet.presetPriorityDue",
    sorts: [
      { attr: "priority", dir: "desc" },
      { attr: "dueDate", dir: "asc" },
    ],
  },
  {
    labelKey: "sheet.presetDuePriority",
    sorts: [
      { attr: "dueDate", dir: "asc" },
      { attr: "priority", dir: "desc" },
    ],
  },
  { labelKey: "sheet.presetNewest", sorts: [{ attr: "updatedAt", dir: "desc" }] },
];

/** Deep-copy a saved group tree into editable drafts. */
function cloneFilterGroups(groups: ViewFilterGroup[] | undefined): ViewFilterGroup[] {
  return (groups ?? []).map((group) => ({
    mode: group.mode === "or" ? "or" : "and",
    rules: (group.rules ?? []).map((rule) => ({ ...rule })),
    groups: cloneFilterGroups(group.groups),
  }));
}

/** The group at `path` ([i] = root's i-th sub-group, [i, j] deeper). */
function groupAtPath(
  groups: ViewFilterGroup[],
  path: number[]
): ViewFilterGroup | undefined {
  if (!path.length) return undefined;
  const [index, ...rest] = path;
  const group = groups[index];
  if (!group) return undefined;
  return rest.length ? groupAtPath(group.groups ?? [], rest) : group;
}

/** Replace the group at `path` with `updater`'s result, immutably. */
function updateGroupAtPath(
  groups: ViewFilterGroup[],
  path: number[],
  updater: (group: ViewFilterGroup) => ViewFilterGroup
): ViewFilterGroup[] {
  if (!path.length) return groups;
  const [index, ...rest] = path;
  return groups.map((group, i) => {
    if (i !== index) return group;
    if (!rest.length) return updater(group);
    return { ...group, groups: updateGroupAtPath(group.groups ?? [], rest, updater) };
  });
}

function samePath(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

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

/* small mono chip in the toolbar (filter/sort summary, reset). The duplicated
   open/due/overdue row (.kb-sums) is gone; the class stays for these. */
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

/* add button: glass, tab height, ice hairline */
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
.kb-split-main {
  appearance: none;
  border: none;
  background: transparent;
  color: var(--kb-ice-deep);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  transition: background 0.16s ease, color 0.16s ease;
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
.kb-split-main:hover { background: rgba(14, 165, 233, 0.1); }

/* ---------- stat strip (meta ticker) ---------- */

.kb-ticker {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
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
.kb-tick--done::after { background: linear-gradient(180deg, var(--kb-teal), transparent); }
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
  /* the lane's own colour is painted inline from board_statuses.color */
}

/* the head text is the flex item: it must be allowed to shrink below its
   min-content width or the nowrap title pushes the header open */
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

/* ---- state editor: the gear in a column header opens it on that lane ---- */
.kb-col-gear {
  appearance: none;
  flex: none;
  width: 18px;
  height: 18px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--kb-ink-4);
  cursor: pointer;
  transition: color 0.16s ease;
}
.kb-col-gear svg { width: 11px; height: 11px; }
.kb-col-gear:hover, .kb-col-gear.is-on { color: var(--kb-ice); }
.kb-col-gear:focus-visible { outline: 2px solid rgba(14, 165, 233, 0.7); outline-offset: 2px; }
/* an open editor sits over the neighbouring lane instead of under it */
.kb-col:has(.kb-state-ed) { z-index: 20; }

.kb-state-ed {
  position: absolute;
  top: 46px;
  left: 8px;
  right: 8px;
  max-width: 340px;
  max-height: calc(100% - 56px);
  overflow-y: auto;
  z-index: 45;
  padding: 12px;
  border: 1px solid var(--kb-hair-strong);
  border-radius: 12px;
  background: var(--kb-panel);
  box-shadow: 0 18px 40px rgba(15, 32, 52, 0.22);
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.kb-f { display: block; }
.kb-f-k {
  display: block;
  margin-bottom: 3px;
  font-family: var(--kb-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--kb-ink-3);
}
.kb-f-t { font-family: var(--kb-mono); font-size: 10px; color: var(--kb-ink-2); white-space: nowrap; }
.kb-f-n { display: block; margin-top: 3px; font-size: 10.5px; line-height: 1.4; color: var(--kb-ink-4); }
.kb-f-err { display: block; margin-top: 3px; font-family: var(--kb-mono); font-size: 9.5px; color: var(--kb-rose); }
.kb-f-i {
  width: 100%;
  padding: 6px 8px;
  border: 1px solid var(--kb-hair-strong);
  border-radius: 6px;
  background: #fff;
  color: var(--kb-ink);
  font-size: 11.5px;
  line-height: 1.5;
}
.kb-f-i:focus { outline: 2px solid rgba(14, 165, 233, 0.55); outline-offset: 0; }
.kb-f-i--hex { flex: 1; min-width: 0; font-family: var(--kb-mono); font-size: 10px; }
.kb-f-i--n { width: 58px; flex: none; text-align: center; font-family: var(--kb-mono); font-size: 10px; }
.kb-f-i--ta { resize: vertical; min-height: 40px; }

/* 17a — the completion ring row: donut preview, slider, mono readout */
.kb-ring { display: flex; align-items: center; gap: 10px; }
.kb-ring-donut { flex: none; display: block; }
.kb-ring-range { flex: 1; min-width: 0; height: 22px; cursor: pointer; }
.kb-ring-pct {
  flex: none;
  min-width: 40px;
  text-align: right;
  font-family: var(--kb-mono);
  font-size: 11px;
  font-weight: 600;
  color: var(--kb-ink-2);
  font-variant-numeric: tabular-nums;
}
@media (max-width: 760px) {
  /* a comfortable drag target under a finger */
  .kb-ring-range { height: 44px; }
}
.kb-f-row { display: flex; align-items: center; gap: 6px; margin-top: 7px; }

.kb-colour { display: flex; align-items: center; gap: 6px; }
/* 13e — the 26px preview chip: it paints the last VALID ref from the input,
   so a half-typed one never reaches it (same rule as the save path). */
.kb-chipcol {
  flex: none;
  width: 26px;
  height: 26px;
  border-radius: 7px;
  box-shadow: inset 0 0 0 1px rgba(15, 23, 42, 0.14), 0 0 0 2px #fff, 0 0 0 3px rgba(15, 23, 42, 0.22);
}
.kb-f-n b { color: var(--kb-ice-deep); font-weight: 500; }
.kb-swatches { display: flex; gap: 4px; flex: none; }
.kb-swatch {
  appearance: none;
  width: 15px;
  height: 15px;
  padding: 0;
  border: 1px solid rgba(15, 32, 52, 0.16);
  border-radius: 4px;
  cursor: pointer;
  transition: transform 0.16s ease, box-shadow 0.16s ease;
}
.kb-swatch:hover { transform: translateY(-1px); }
.kb-swatch.is-on { box-shadow: 0 0 0 2px var(--kb-panel), 0 0 0 3px var(--kb-ink); }

.kb-sw-row { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.kb-sw {
  appearance: none;
  position: relative;
  flex: none;
  width: 28px;
  height: 15px;
  padding: 0;
  border: 1px solid var(--kb-hair-strong);
  border-radius: 999px;
  background: var(--kb-panel-2);
  cursor: pointer;
  transition: background 0.16s ease, border-color 0.16s ease;
}
.kb-sw > i {
  position: absolute;
  top: 1px;
  left: 1px;
  width: 11px;
  height: 11px;
  border-radius: 999px;
  background: var(--kb-ink-4);
  transition: transform 0.16s ease, background 0.16s ease;
}
.kb-sw.is-on { background: var(--kb-ice-bright); border-color: var(--kb-ice-bright); }
.kb-sw.is-on > i { transform: translateX(13px); background: #fff; }

.kb-state-acts { display: flex; align-items: center; gap: 6px; }
.kb-acts-spacer { flex: 1; }
.kb-abtn {
  appearance: none;
  padding: 4px 9px;
  border: 1px solid var(--kb-hair-strong);
  border-radius: 5px;
  background: var(--kb-panel-2);
  color: var(--kb-ink-2);
  font-family: var(--kb-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  cursor: pointer;
  transition: border-color 0.16s ease, color 0.16s ease, background 0.16s ease;
}
.kb-abtn:hover:not(:disabled) { border-color: rgba(14, 165, 233, 0.5); color: var(--kb-ink); }
.kb-abtn:disabled { opacity: 0.4; cursor: not-allowed; }
.kb-abtn--danger { color: var(--kb-rose); border-color: rgba(244, 63, 94, 0.4); }
.kb-abtn--danger:hover:not(:disabled) { border-color: var(--kb-rose); background: rgba(244, 63, 94, 0.06); }
/* 17b — the delete-state dialog: the sentence, the title treatment, the
   only-state note. (The old inline confirm lived here; it moved to a modal.) */
/* the wrapper holds only a position:fixed overlay, so it needs its own
   viewport-sized box — a 0-height box reads as hidden to tooling.
   position:fixed makes it a stacking context, so it must claim the SAME
   level the backdrop would have on its own (z 50) or the dialog lands
   under the board's lifted lanes (z 20) and cards swallow its clicks.
   pointer-events does NOT reset itself below the wrapper, so the backdrop
   re-enables it: that keeps the wrapper inert and the dialog clickable. */
.kb-del { position: fixed; inset: 0; z-index: 50; pointer-events: none; }
.kb-del .modal-backdrop { pointer-events: auto; }
.kb-del-sentence { margin: 0 0 12px; font-size: 13px; line-height: 1.5; color: var(--kb-ink); }
.kb-del-sentence strong { font-weight: 700; }
/* the render's title: small, red, uppercase — overrides the modal's h2 */
.kb-del .modal-header h2 {
  font-family: var(--kb-mono);
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--kb-rose);
}
.kb-del .kb-f { margin-top: 4px; }
.kb-del .kb-del-empty { margin-top: 0; }

/* the "＋ Add state" column that trails the board */
.kb-addstate {
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
  min-height: 0;
  padding: 12px;
  border: 1px dashed var(--kb-hair-strong);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.55);
}
.kb-addstate-btn {
  appearance: none;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 9px 12px;
  border: 1px dashed var(--kb-hair-strong);
  border-radius: 8px;
  background: var(--kb-panel);
  color: var(--kb-ink-3);
  font-family: var(--kb-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  cursor: pointer;
  transition: border-color 0.16s ease, color 0.16s ease;
}
.kb-addstate-btn:hover { border-color: rgba(14, 165, 233, 0.5); color: var(--kb-ink); }

/* the count a deletion moved is kept here, not in the panel it removed */
.kb-state-notice {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0 0 8px;
  padding: 7px 10px;
  border: 1px solid rgba(20, 184, 166, 0.35);
  border-radius: 8px;
  background: rgba(20, 184, 166, 0.06);
  font-family: var(--kb-mono);
  font-size: 10px;
  letter-spacing: 0.04em;
  color: var(--kb-ink-2);
}
.kb-state-notice-x {
  appearance: none;
  margin-left: auto;
  padding: 0 4px;
  border: 0;
  background: transparent;
  color: var(--kb-ink-4);
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}
.kb-state-notice-x:hover { color: var(--kb-ink); }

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
  /* reserve the top-right corner so the absolutely pinned task code never
     overlaps a chip; chips wrap beneath/left of it */
  padding-right: 60px;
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
/* quick-link chips (shared LinkChip) — one wrapping row under the tags */
.kb-card-links { display: flex; flex-wrap: wrap; gap: 5px; align-items: center; }

/* task code — pinned to the card's top-right corner (positioning context is
   .kb-card), so any number of chips can wrap without pushing it down a row */
.kb-id-tag {
  position: absolute;
  top: 10px;
  right: 11px;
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
/* priority chip: tinted and dot-marked from the level's own colour
   (prefs.priorities) — inline styles supply the wash/frame/text colour */
.kb-chip--prio { border-style: solid; }
.kb-prio-dot {
  flex: none;
  display: block;
  width: 5px;
  height: 5px;
  border-radius: 50%;
}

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

/* ---------- unread · blue glow ----------
   An unread card is one the signed-in person has not opened since it last
   changed. The glow is an OUTSET ring, never inset: the blocked amber rail and
   the priority frame are inset, so an inset blue would fight them. Opening the
   card fires the read stamp and the ring is gone in place. These rules sit
   after both .kb-card:hover and .kb-card.is-blocked so they win at equal
   specificity, and the blocked+unread pair repeats the amber rail on purpose.
   ------------------------------------------------------------------------ */
.kb-card.is-unread {
  border-color: var(--kb-ice);
  box-shadow:
    0 0 0 2px color-mix(in srgb, var(--kb-ice) 34%, transparent),
    0 0 16px 2px color-mix(in srgb, var(--kb-ice-bright) 34%, transparent),
    0 1px 2px rgba(15, 32, 52, 0.04);
}
.kb-card.is-unread:hover {
  box-shadow:
    0 0 0 2px color-mix(in srgb, var(--kb-ice) 46%, transparent),
    0 0 18px 3px color-mix(in srgb, var(--kb-ice-bright) 44%, transparent),
    0 4px 8px rgba(15, 32, 52, 0.08),
    0 24px 40px -26px rgba(14, 42, 70, 0.5);
}
.kb-card.is-blocked.is-unread {
  border-color: var(--kb-ice);
  box-shadow:
    inset 2px 0 0 var(--kb-amber),
    0 0 0 2px color-mix(in srgb, var(--kb-ice) 34%, transparent),
    0 0 16px 2px color-mix(in srgb, var(--kb-ice-bright) 34%, transparent),
    0 1px 2px rgba(15, 32, 52, 0.04);
}
.kb-card.is-blocked.is-unread:hover {
  box-shadow:
    inset 2px 0 0 var(--kb-amber),
    0 0 0 2px color-mix(in srgb, var(--kb-ice) 46%, transparent),
    0 0 18px 3px color-mix(in srgb, var(--kb-ice-bright) 44%, transparent),
    0 4px 8px rgba(15, 32, 52, 0.08),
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
/* comment count on the card face — display-only pill, left of the move row */
.kb-comment-pill {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 6px;
  border: 1px solid var(--kb-hair);
  border-radius: 4px;
  background: var(--kb-panel-2);
  color: var(--kb-ink-3);
  font-family: var(--kb-mono);
  font-size: 9px;
  letter-spacing: 0.04em;
}
.kb-comment-pill svg {
  width: 10px;
  height: 10px;
  fill: currentColor;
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
.kb-table .cell-input {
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
.kb-table .cell-input:hover {
  border-color: var(--kb-hair);
  background: var(--kb-panel);
}
.kb-table .cell-input:focus {
  outline: none;
  border-color: rgba(14, 165, 233, 0.5);
  background: #ffffff;
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.12);
}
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

/* ---------- priorities popover: one row per level ---------- */

.kb-popover--prio {
  min-width: 360px;
  max-width: min(430px, calc(100vw - 26px));
  /* eight levels is a tall panel: cap it to the viewport and let it scroll
     rather than run off the bottom of a short laptop screen */
  max-height: min(70vh, calc(100vh - 150px));
  overflow-y: auto;
  overscroll-behavior: contain;
}
.kb-prio-note {
  margin: -2px 0 1px;
  font-family: var(--kb-mono);
  font-size: 9px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--kb-ink-4);
}
.kb-prio-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  flex: none;
}
/* the swatch IS the colour input: a native picker layered invisibly on top */
.kb-prio-swatch {
  position: relative;
  flex: none;
  width: 26px;
  height: 26px;
  border: 1px solid rgba(15, 23, 42, 0.16);
  border-radius: 7px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.45);
  cursor: pointer;
  overflow: hidden;
}
.kb-prio-swatch input[type="color"] {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  padding: 0;
  border: none;
  background: transparent;
  opacity: 0;
  cursor: pointer;
}
.kb-prio-swatch:focus-within { box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.22); }
.kb-prio-label {
  flex: 1 1 92px;
  min-width: 80px;
  min-height: 30px;
  padding: 5px 8px;
  border: 1px solid var(--kb-hair);
  border-radius: 8px;
  background: var(--kb-panel);
  color: var(--kb-ink);
  font-family: inherit;
  font-size: 12px;
}
.kb-prio-value {
  flex: none;
  width: 60px;
  min-height: 30px;
  padding: 5px 6px;
  border: 1px solid var(--kb-hair);
  border-radius: 8px;
  background: var(--kb-panel);
  color: var(--kb-ink);
  font-family: var(--kb-mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  text-align: center;
}
.kb-prio-label:focus,
.kb-prio-value:focus {
  outline: none;
  border-color: rgba(14, 165, 233, 0.5);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.12);
}
.kb-prio-value:disabled {
  background: var(--kb-panel-3);
  color: var(--kb-ink-4);
  cursor: not-allowed;
}
.kb-prio-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-left: auto;
}
.kb-prio-btn {
  appearance: none;
  width: 24px;
  height: 26px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--kb-ink-3);
  font-family: var(--kb-mono);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
}
.kb-prio-btn:hover:not(:disabled) {
  border-color: rgba(14, 165, 233, 0.35);
  color: var(--kb-ice-deep);
  background: #eaf6fd;
}
.kb-prio-btn:disabled { opacity: 0.3; cursor: default; }
.kb-prio-btn--x:hover:not(:disabled) {
  border-color: rgba(225, 29, 72, 0.28);
  color: #be123c;
  background: #fff1f3;
}
.kb-prio-err {
  flex: 1 1 100%;
  margin: 1px 0 0;
  font-family: var(--kb-mono);
  font-size: 9px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #be123c;
}
@media (max-width: 480px) {
  .kb-popover--prio { min-width: 0; }
  .kb-prio-label { flex: 1 1 60px; }

  /* stage-12C reviewer F2: the Terminal switch stays visually compact (the
     reference render shows a small pill) but gets a ~44x45px hit area via an
     invisible overlay, and the danger action wraps to its own full-width 44px
     row — the reference render shows Delete state full-width below Move
     left/right, while the live row kept it 93x20px inline. */
  .kb-sw::after { content: ""; position: absolute; inset: -15px -8px; }
  .kb-state-acts { flex-wrap: wrap; }
  .kb-state-acts .kb-abtn--danger { flex: 1 0 100%; min-height: 44px; }
}


/* ---------- narrow screens ---------- */

/* narrow desktop / small laptop: drop the route chip so the ribbon stays one line */
@media (max-width: 1320px) {
  .kb-search { min-width: 132px; max-width: 168px; }
  .kb-mutators .kb-sum { display: none; }
}

@media (max-width: 1080px) {
  .kb-search { min-width: 108px; max-width: 130px; }
}

@media (max-width: 900px) {
  .kb-search { min-width: 0; flex: 1 1 140px; order: 9; max-width: none; }
  .kb-tools { flex: 1 1 100%; margin-left: 0; }
  /* wrap instead of scrolling: a scroll container would clip the view menu */
  .kb-tabs { flex: 1 1 100%; flex-wrap: wrap; }
}

@media (max-width: 760px) {
  .fc-page.kb-page { padding: 16px 14px 22px; gap: 12px; }
  .kb-ribbon { padding: 8px 9px; gap: 8px; }
  .kb-search { order: 9; }
  /* four tiles, two per row: equal cells, no tile spanning both columns */
  .kb-ticker { grid-template-columns: repeat(2, minmax(0, 1fr)); }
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
  /* table-kind views: stacked touch rows instead of the nine-column sheet */
  .kb-mlist {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 8px;
  }
  .kb-mlist-row {
    appearance: none;
    display: flex;
    flex-direction: column;
    gap: 6px;
    width: 100%;
    min-height: 44px;
    padding: 10px 11px;
    border: 1px solid var(--kb-hair-soft);
    border-radius: 8px;
    background: var(--kb-panel);
    color: var(--kb-ink);
    font-family: var(--kb-sans);
    text-align: left;
    cursor: pointer;
    transition: border-color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;
  }
  .kb-mlist-row:hover,
  .kb-mlist-row:focus-visible {
    border-color: rgba(14, 165, 233, 0.45);
    background: var(--kb-panel-2);
  }
  .kb-mlist-row:active { background: #f0f8fe; }
  .kb-mlist-row--blocked {
    border-color: rgba(245, 158, 11, 0.42);
    box-shadow: inset 2px 0 0 var(--kb-amber);
  }
  /* unread: the same outset blue ring the board cards carry */
  .kb-mlist-row--unread {
    border-color: var(--kb-ice);
    box-shadow:
      0 0 0 2px color-mix(in srgb, var(--kb-ice) 34%, transparent),
      0 0 14px 2px color-mix(in srgb, var(--kb-ice-bright) 32%, transparent);
  }
  .kb-mlist-row--blocked.kb-mlist-row--unread {
    box-shadow:
      inset 2px 0 0 var(--kb-amber),
      0 0 0 2px color-mix(in srgb, var(--kb-ice) 34%, transparent),
      0 0 14px 2px color-mix(in srgb, var(--kb-ice-bright) 32%, transparent);
  }
  .kb-mlist-top {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .kb-mlist-id {
    flex: none;
    font-family: var(--kb-mono);
    font-size: 9px;
    font-weight: 500;
    letter-spacing: 0.04em;
    color: var(--kb-ink-3);
    white-space: nowrap;
  }
  .kb-mlist-title {
    flex: 1 1 auto;
    min-width: 0;
    font-size: 12.5px;
    font-weight: 600;
    line-height: 1.35;
    color: var(--kb-ink);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .kb-mlist-chips {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px;
  }
  .kb-mlist-chip { max-width: 100%; }
  .kb-mlist-desc {
    min-width: 0;
    font-size: 11px;
    line-height: 1.5;
    color: var(--kb-ink-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* view tabs, the ⋯/+ tab actions and the toolbar buttons measured 26–30px
     tall on a 390px phone. Grow the boxes only: the 10.5px mono labels, the
     13px glyphs and every colour stay as they are, and .kb-tabs already wraps
     at 900px so the strip takes the extra height rather than clipping. */
  .kb-tab,
  .kb-tbtn,
  .kb-tab-more,
  .kb-tab-add { min-height: 44px; }
  /* filter / sort rules: attr + op share the first line at touch size, then the
     value and its remove control; every cell is the same 44px tall */
  .kb-rule-row select,
  .kb-rule-row input,
  .kb-rule-row .kb-rule-date .dp-trigger { min-height: 44px; }
  /* attr + op own the first line, the value and its remove control the second */
  .kb-rule-attr,
  .kb-rule-op { flex: 1 1 calc(50% - 30px); min-width: 0; }
  /* the value and its remove control share the second line */
  .kb-rule-value { flex: 1 1 calc(100% - 46px); min-width: 0; }
  .kb-rule-x { width: 38px; height: 44px; margin-left: auto; }
  /* the sheet stays inside the 390px column */
  .kb-popover { max-width: calc(100vw - 28px); }
  .kb-toast { bottom: 14px; max-width: calc(100vw - 28px); }
}
`;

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

/** Card plus the relations the detailed board endpoint returns. */
type WorkingCard = Card & {
  remindAt?: string | null; // first-class remind timestamp (ISO)
  assignedTo?: string | null; // first-class assignment: "user" or an agent id
  /* --- relations the board payload now carries (see server publicCard) --- */
  tags?: string[];
  /** multi-assignee list; falls back to `assignedTo` when empty */
  assignees?: string[];
  /** agent id -> display name for the ids in `assignees` ("user" is "Me") */
  assigneeNames?: Record<string, string>;
  blockedBy?: string[];
  /** true while at least one blocker is still outside the done lane */
  blocked?: boolean;
  /** read state for the signed-in user: unread until they open the card
   *  (POST /api/user/cards/:id/read). Per-user, so it rides the board payload
   *  rather than a card column. */
  unread?: boolean;
};

type BoardResponse = {
  board: { id: string; name: string; createdAt?: string };
  cards: WorkingCard[];
  views?: BoardView[];
};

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
  const { user } = useAuth();
  const navigate = useNavigate();
  const { t } = useI18n();
  /* What the "user" assignee id reads as: the signed-in person's own name, or
     "Me" while the profile has no name yet. Display only — every filter, search
     and comparison keeps comparing the raw id "user". */
  const selfName = user?.displayName?.trim() || "Me";
  const [boards, setBoards] = useState<Board[]>([]);
  const [boardId, setBoardId] = useState<string | null>(null);
  const [boardName, setBoardName] = useState("");
  const [cards, setCards] = useState<WorkingCard[]>([]);
  const [views, setViews] = useState<BoardView[]>([]);
  const [activeViewId, setActiveViewId] = useState<string | null>(null);
  /* Account-scoped board state: filled from user_prefs before the first board
     loads, then kept in sync by the debounced effects further down. */
  const kanbanPrefsRef = useRef<KanbanPrefs>({ activeViews: {}, search: "" });
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const prefsTimerRef = useRef<number | null>(null);
  const prefsQueuedRef = useRef<KanbanPrefs | null>(null);
  /* Account priority levels (prefs.priorities). Loaded before the board's
     first paint so cards never flash the default ramp over the user's own. */
  const [priorityLevels, setPriorityLevels] = useState<PriorityLevel[]>(
    cloneDefaultPriorities
  );
  const priorityLevelsRef = useRef<PriorityLevel[]>(priorityLevels);
  const priorityTimerRef = useRef<number | null>(null);
  const priorityQueuedRef = useRef<PriorityLevel[] | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [boardModalOpen, setBoardModalOpen] = useState(false);
  const [newBoardName, setNewBoardName] = useState("");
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
  const isNarrowViewport = useMediaQuery(MOBILE_LIST_QUERY);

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
        /* Priority levels ride the same prefs bag, under their own key, so a
           board write and a levels write can never clobber each other. */
        const levels = sanitizePriorities(res.prefs?.[PRIORITY_PREFS_KEY]);
        priorityLevelsRef.current = levels;
        setPriorityLevels(levels);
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

  /* ---------- priority levels (prefs.priorities) ---------- */

  /**
   * One debounced PATCH of `{ priorities: [...] }`. Levels are a small array,
   * so the whole list goes each time; every other prefs key is untouched by
   * the server's shallow merge. The local list is the source of truth for this
   * session, so a failed write never reverts what the user just typed.
   */
  function commitPriorities(next: PriorityLevel[], immediate = false) {
    priorityLevelsRef.current = next;
    priorityQueuedRef.current = next;
    setPriorityLevels(next);
    if (priorityTimerRef.current !== null) window.clearTimeout(priorityTimerRef.current);
    priorityTimerRef.current = null;
    const flush = () => {
      priorityTimerRef.current = null;
      const pending = priorityQueuedRef.current;
      priorityQueuedRef.current = null;
      if (!pending) return;
      void api(PREFS_PATH, {
        method: "PATCH",
        body: JSON.stringify({ [PRIORITY_PREFS_KEY]: pending }),
      }).catch(() => {
        /* best-effort: the next edit retries, this device keeps its levels */
      });
    };
    if (immediate) flush();
    else priorityTimerRef.current = window.setTimeout(flush, PREFS_SAVE_MS);
  }

  /* a value edit that is still being typed, keyed by level id, plus the one
     inline error the popover shows — a rejected entry never reaches prefs */
  const [prioDraft, setPrioDraft] = useState<Record<string, string>>({});
  /* label text while it is being typed: a blank field must not reach prefs
     (an empty label is dropped on the next load), so it commits on non-blank */
  const [prioLabelDraft, setPrioLabelDraft] = useState<Record<string, string>>({});
  const [prioError, setPrioError] = useState<{ id: string; message: string } | null>(null);

  useEffect(
    () => () => {
      if (priorityTimerRef.current !== null) {
        window.clearTimeout(priorityTimerRef.current);
        const pending = priorityQueuedRef.current;
        priorityTimerRef.current = null;
        priorityQueuedRef.current = null;
        if (pending) {
          void api(PREFS_PATH, {
            method: "PATCH",
            body: JSON.stringify({ [PRIORITY_PREFS_KEY]: pending }),
          }).catch(() => undefined);
        }
      }
    },
    []
  );

  const patchPriorityLevel = (id: string, patch: Partial<PriorityLevel>) => {
    commitPriorities(
      priorityLevelsRef.current.map((level) => (level.id === id ? { ...level, ...patch } : level))
    );
  };

  const addPriorityLevel = () => {
    const current = priorityLevelsRef.current;
    if (current.length >= PRIORITY_MAX_LEVELS) return;
    const level: PriorityLevel = {
      id: `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      label: `P${current.length}`,
      value: 0.5,
      color: "#14b8a6",
    };
    commitPriorities([...current, level], true);
  };

  /** index 0 is the "none" row: it can never be deleted or moved, and the
   *  board always keeps at least one real level beside it. */
  const canDeletePriority = (index: number) =>
    index > 0 && priorityLevelsRef.current.length > 2;

  const deletePriorityLevel = (index: number) => {
    if (!canDeletePriority(index)) return;
    const level = priorityLevelsRef.current[index];
    if (!level) return;
    setPrioError(null);
    setPrioDraft((prev) => {
      if (!(level.id in prev)) return prev;
      const next = { ...prev };
      delete next[level.id];
      return next;
    });
    commitPriorities(priorityLevelsRef.current.filter((_, i) => i !== index), true);
  };

  /** Swap two levels. Cards keep their stored INDEX, so a card's level is the
   *  one that now sits at its index — reordering is a re-mapping by design. */
  const movePriorityLevel = (index: number, delta: -1 | 1) => {
    const current = priorityLevelsRef.current;
    const target = index + delta;
    if (index <= 0 || target <= 0 || target >= current.length) return;
    const next = [...current];
    [next[index], next[target]] = [next[target], next[index]];
    commitPriorities(next, true);
  };

  const resetPriorities = () => {
    setPrioDraft({});
    setPrioLabelDraft({});
    setPrioError(null);
    commitPriorities(cloneDefaultPriorities(), true);
  };

  /**
   * Typed text -> a stored weight, or an inline rejection (never a silent 0).
   * The draft text is the field's own buffer, so an entry the account would not
   * store must also leave the field: every rejection below drops the draft (the
   * input then re-renders the last COMMITTED value) and keeps `prioError` on
   * screen until the next keystroke clears it. Without that the field kept
   * showing 1.5 while prefs still held 0.5.
   */
  const dropPrioDraft = (id: string) => {
    setPrioDraft((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  };

  const commitPriorityValue = (level: PriorityLevel, text: string) => {
    if (level.id === priorityLevelsRef.current[0]?.id) return; // "none" is pinned at 0
    const trimmed = text.trim();
    if (trimmed === "") {
      setPrioError({ id: level.id, message: "Enter a number from 0.0 to 1.0." });
      dropPrioDraft(level.id);
      return;
    }
    const n = Number(trimmed);
    if (!Number.isFinite(n)) {
      setPrioError({ id: level.id, message: "Not a number — use 0.0 to 1.0." });
      dropPrioDraft(level.id);
      return;
    }
    if (n < 0 || n > 1) {
      setPrioError({ id: level.id, message: "Out of range — use 0.0 to 1.0." });
      dropPrioDraft(level.id);
      return;
    }
    setPrioError(null);
    const value = clampWeight(n);
    if (value !== level.value) patchPriorityLevel(level.id, { value });
    dropPrioDraft(level.id);
  };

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
  const mobileTable = tableMode && isNarrowViewport;

  /* ---------- view config (filters + sorts, db-backed on the view row) ---------- */

  const [popover, setPopover] = useState<"filter" | "sort" | "priority" | null>(null);
  const [ruleDrafts, setRuleDrafts] = useState<ViewFilter[]>([]);
  const [filterLogicDraft, setFilterLogicDraft] = useState<ViewFilterLogic>("and");
  const [filterGroupDrafts, setFilterGroupDrafts] = useState<ViewFilterGroup[]>([]);
  /** which group `+ rule` / `+ group` write into; [] = root */
  const [focusPath, setFocusPath] = useState<number[]>([]);
  const [sortDrafts, setSortDrafts] = useState<ViewSort[]>([]);
  const filterBtnRef = useRef<HTMLButtonElement | null>(null);
  const sortBtnRef = useRef<HTMLButtonElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const sheetOpenerRef = useRef<"filter" | "sort" | null>(null);
  const [addViewMenuOpen, setAddViewMenuOpen] = useState(false);
  const addViewMenuRef = useRef<HTMLDivElement | null>(null);

  /* ---------- the per-lane state editor (gear in the column header) ---------- */
  /** key of the lane being edited; null = closed. */
  const [stateEditor, setStateEditor] = useState<string | null>(null);
  const [stateDraft, setStateDraft] = useState<StateDraft | null>(null);
  /** colour-field validation message; the name field validates inline. */
  const [stateColorError, setStateColorError] = useState<string | null>(null);
  /** the 26px preview chip's paint — the last VALID ref seen, so an
      invalid keystroke leaves the chip (and the lane) on the previous colour. */
  const [stateColorPreview, setStateColorPreview] = useState<string | null>(null);
  /** Delete opens a confirm dialog (stage 17): the first click only opens it. */
  const [deleteArmed, setDeleteArmed] = useState(false);
  /** The destination the dialog is set to — always the board's own entry rule
      applied to the states that SURVIVE the delete, recomputed when the dialog
      opens. The request only ever sends this value; nothing is assumed. */
  const [deleteMoveKey, setDeleteMoveKey] = useState("");
  /** A failed delete speaks inside the dialog, where the click happened. */
  const [deleteError, setDeleteError] = useState<string | null>(null);
  /** focus the Name field when the editor was opened by ＋ Add state. */
  const [stateFocusName, setStateFocusName] = useState(false);
  /** page-level line, e.g. "3 cards moved to Done." — kept out of the panel
      so the count survives the lane (and its panel) being removed. */
  const [stateNotice, setStateNotice] = useState<string | null>(null);

  function closeStateEditor() {
    setStateEditor(null);
    setStateDraft(null);
    setStateColorError(null);
    setStateColorPreview(null);
    setDeleteArmed(false);
    setDeleteMoveKey("");
    setDeleteError(null);
    setStateFocusName(false);
  }

  /** Open the editor on an existing lane, seeded from its row. */
  function openStateEditor(key: string) {
    const row = statuses.find((s) => s.key === key);
    if (!row) return;
    setStateEditor(key);
    setStateDraft({
      label: row.label,
      description: row.description ?? "",
      color: row.color,
      terminal: row.archiveAfterDays !== null,
      removeAfter: row.archiveAfterDays ?? 7,
      ring: Math.round((row.ring ?? 0) * 100),
    });
    setStateColorError(null);
    setStateColorPreview(normalizeColorRef(row.color));
    setDeleteArmed(false);
    setDeleteMoveKey("");
    setDeleteError(null);
    setStateFocusName(false);
  }

  /* the editor holds text and number fields, so Esc closes it without saving —
     but while the delete dialog is open, Esc belongs to the dialog first: its
     own listener closes it, and the editor only closes on the NEXT press. */
  useEffect(() => {
    if (!stateEditor) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (deleteArmed) return;
        closeStateEditor();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateEditor, deleteArmed]);

  /* view-actions (⋯) menu, search and kind confirm */
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const viewMenuRef = useRef<HTMLSpanElement | null>(null);
  const [search, setSearch] = useState("");
  const searchRef = useRef<HTMLInputElement | null>(null);

  /* Every open sheet/panel closes on Esc without saving: the filter/sort
     sheets discard their drafts, the priorities panel closes on stored state. */
  useEffect(() => {
    if (!popover) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPopover(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [popover]);

  /* Move focus into a portalled sheet on open, and back to its toolbar button
     on close. The sheet is outside the ribbon's DOM, so focus cannot inherit. */
  useEffect(() => {
    if (popover === "filter" || popover === "sort") {
      sheetOpenerRef.current = popover;
      const dialog = sheetRef.current;
      const first = dialog?.querySelector<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      (first ?? dialog)?.focus();
      return;
    }
    if (!sheetOpenerRef.current) return;
    const opener =
      sheetOpenerRef.current === "filter" ? filterBtnRef.current : sortBtnRef.current;
    opener?.focus();
    sheetOpenerRef.current = null;
  }, [popover]);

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
    if (!addViewMenuOpen && !viewMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAddViewMenuOpen(false);
        setViewMenuOpen(false);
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
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [addViewMenuOpen, viewMenuOpen]);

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
      {
        code: "priority",
        label: "Priority",
        kind: "priority",
        labelOf: (raw) => priorityLevelAt(priorityLevels, Number(raw))?.label ?? "None",
        weightOf: (raw) => priorityWeight(priorityLevels, raw),
        ruleWeightOf: (raw) => priorityRuleWeight(priorityLevels, raw),
        isNoneOf: (raw) => priorityLevelAt(priorityLevels, raw) === null,
      },
      { code: "dueDate", label: "Due", kind: "date", cardKey: "dueDate" },
      { code: "remindAt", label: "Remind", kind: "datetime", cardKey: "remindAt" },
      { code: "assignedTo", label: "Assigned", kind: "assigned" },
      { code: "updatedAt", label: "Updated", kind: "datetime" },
      /* per-user read state from the board payload; the same code is what the
         server filter understands, so a saved view survives any reload. */
      { code: "unread", label: "Unread", kind: "bool" },
    ];
    return list;
  }, [priorityLevels]);

  /**
   * Filter options for priority: one row per distinct WEIGHT (two levels may
   * share one, and the rule matches by weight, so a duplicate is noise).
   * A rule saved by an older build holds the raw index; `priorityRuleDraft`
   * shows the weight that index now maps to.
   */
  const priorityFilterOptions = useMemo(() => {
    const seen = new Set<string>();
    const out: { id: string; label: string; value: string }[] = [];
    for (const level of priorityLevels) {
      const value = String(level.value);
      if (seen.has(value)) continue;
      seen.add(value);
      out.push({ id: level.id, label: level.label, value });
    }
    return out;
  }, [priorityLevels]);

  const assignedName = useCallback(
    (value: string | null | undefined): string => {
      if (!value) return "";
      if (value === "user") return selfName;
      return agents.find((a) => a.id === value)?.name ?? value;
    },
    [agents, selfName]
  );

  /* free-text search: title, description, assignee — narrows both views alike */
  const searchTerm = search.trim().toLowerCase();
  const visibleCards = useMemo(() => {
    const filtered = applyFilters(cards, viewConfig, filtAttrs);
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
              id === "user" ? selfName : card.assigneeNames?.[id] ?? assignedName(id) ?? id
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
  }, [cards, viewConfig, filtAttrs, searchTerm, assignedName, selfName, linkReveal]);

  /** card count per saved view tab (each view keeps its own filters + logic). */
  const viewCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const view of views) {
      const cfg = (view.config as ViewConfigBag | undefined) ?? {};
      map.set(view.id, applyFilters(cards, cfg, filtAttrs).length);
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
      return applyFilters([card], cfg, filtAttrs).length > 0;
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

  /* ---------- the board's own lanes (statuses drive everything) ---------- */

  /** The active board's lanes, in order. Empty until the board has loaded. */
  const statuses = useMemo<BoardStatus[]>(
    () => boards.find((b) => b.id === boardId)?.statuses ?? [],
    [boards, boardId]
  );
  /** Lane keys that mean "no longer open work" — terminal states + completion. */
  const closedKeys = useMemo(() => new Set(closedStatusKeys(statuses)), [statuses]);
  /** A card whose lane no status owns (its state was deleted under it). */
  const laneOf = useCallback(
    (key: CardColumn): BoardStatus | undefined => statuses.find((s) => s.key === key),
    [statuses]
  );
  /**
   * New cards land in `inbox` when the board has one, otherwise in the first
   * state — the same rule the server's entryStatusKey() applies. The toolbar's
   * "+ Add task" must never write a key the board may not have any more.
   */
  const entryKey = useMemo(() => {
    if (statuses.some((s) => s.key === "inbox")) return "inbox";
    return statuses[0]?.key ?? "inbox";
  }, [statuses]);

  /* ---------- stat strip (meta ticker): open · due 48h · overdue ----------
     All four tiles — open, due 48h, overdue and done · 7d — are computed over
     EVERY non-archived card on the board, never over `visibleCards`: the free
     text search and the active view's filters narrow what the lanes render,
     and a ticker that shrank with them would answer "how much work is there"
     with "what happens to be on screen". (A leftover `search` pref once read
     the board AND all four tiles as 0.) Archived cards are excluded — they
     have left the board, so they have left its aggregates. */

  const stats = useMemo(() => {
    const now = Date.now();
    const day = 86_400_000;
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const todayMs = startOfToday.getTime();

    const openCards = cards.filter((c) => !closedKeys.has(c.column));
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

    /* done · 7d: completions per day over the last week, over every card on
       the board — the sum of every terminal state, not of what the view
       happens to show. completed_at is written when a card first enters a
       closed state (timer on OR the completion state — the server's one
       closed rule) and backfilled once at boot for cards that were already
       closed, so this counts rows that finished — not rows someone merely
       edited. */
    const doneBarsRaw = Array.from({ length: 7 }, (_, i) => {
      const from = todayMs - (6 - i) * day;
      const to = from + day;
      return cards.filter((c) => {
        const raw = c.completedAt;
        if (!raw) return false;
        const t = new Date(raw).getTime();
        return !Number.isNaN(t) && t >= from && t < to;
      }).length;
    });
    const doneWeek = doneBarsRaw.reduce((a, b) => a + b, 0);
    /* the tile is painted in the completion state's own colour when it has one */
    const doneStatus =
      statuses.find((s) => s.key === "done" && s.archiveAfterDays !== null) ??
      statuses.find((s) => s.archiveAfterDays !== null) ??
      statuses[statuses.length - 1];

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
      done7d: doneWeek,
      done7dDelta: `wk +${doneWeek}`,
      doneBars: barHeights(doneBarsRaw),
      doneColor: doneStatus?.color ?? "#14b8a6",
    };
  }, [cards, closedKeys, statuses]);

  const summaryChip = useMemo(() => configSummary(viewConfig, filtAttrs), [viewConfig, filtAttrs]);

  function openPopover(kind: "filter" | "sort" | "priority") {
    if (kind === "filter") {
      setRuleDrafts((viewConfig.filters ?? []).map((f) => ({ ...f })));
      setFilterLogicDraft(viewConfig.filterLogic === "or" ? "or" : "and");
      setFilterGroupDrafts(cloneFilterGroups(viewConfig.filterGroups));
      setFocusPath([]);
    }
    if (kind === "sort") setSortDrafts((viewConfig.sorts ?? []).map((s) => ({ ...s })));
    /* the levels popover edits live state, so it opens on whatever is stored
       and closes on esc — its first keystroke is what writes */
    if (kind === "priority") {
      setPrioDraft({});
      setPrioLabelDraft({});
      setPrioError(null);
    }
    setPopover(kind);
  }

  async function saveConfig(next: {
    filters?: ViewFilter[];
    filterGroups?: ViewFilterGroup[];
    sorts?: ViewSort[];
    filterLogic?: ViewFilterLogic;
    clearFilters?: boolean;
  }) {
    if (!boardId || !activeView) return;
    const merged = {
      ...(activeView.config ?? {}),
      filters: next.clearFilters ? [] : next.filters ?? viewConfig.filters ?? [],
      filterGroups: next.clearFilters
        ? []
        : next.filterGroups ?? viewConfig.filterGroups ?? [],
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

  /* ---------- filter-sheet drafts: a tree updated by path ---------- */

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
      rules: [...(group.rules ?? []), { attr: "column", op: "is", value: "" }],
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

  /** A rule value as the person sees it — never a raw id or ISO date. */
  function humanRuleValue(rule: ViewFilter): string {
    const raw = rule.value ?? "";
    const attr = filtAttrs.find((a) => a.code === rule.attr);
    if (!attr) return raw;
    if (attr.kind === "column") return statuses.find((s) => s.key === raw)?.label ?? raw;
    if (attr.kind === "priority") {
      const weight = priorityRuleWeight(priorityLevels, raw);
      return priorityLevels.find((level) => level.value === weight)?.label ?? "None";
    }
    if (attr.kind === "assigned") {
      if (raw === "user") return selfName;
      return activeAgents.find((agent) => agent.id === raw)?.name ?? assignedName(raw);
    }
    if (attr.kind === "bool") return (raw || "true").toLowerCase() === "false" ? "false" : "true";
    if (attr.kind === "date" || attr.kind === "datetime") return raw ? formatDue(raw) : "";
    return attr.labelOf ? attr.labelOf(raw) : raw;
  }

  const filterSummary = filterSummarySegments(
    rootFilterGroup,
    filtAttrs,
    humanRuleValue,
    t
  );

  /* ---------- sort-sheet drafts ---------- */

  /* Live summary in the render's numbered form: `1. Priority desc · 2. …`.
     Built from the drafts (not the saved config) so it moves as the rows do. */
  const sortSummary = sortDrafts
    .filter((s) => s.attr)
    .map(
      (s, i) =>
        `${i + 1}. ${
          filtAttrs.find((a) => a.code === s.attr)?.label ?? s.attr
        } ${s.dir === "desc" ? t("sheet.desc") : t("sheet.asc")}`
    );

  function addSortDraft() {
    setSortDrafts((prev) => [...prev, { attr: filtAttrs[0]?.code ?? "column", dir: "asc" }]);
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

  /**
   * One filter rule row. Reused by the root group and every nested group; the
   * rule is addressed by its path + index instead of a flat array index.
   */
  function renderRuleRow(rule: ViewFilter, path: number[], index: number): ReactNode {
    const attr = filtAttrs.find((a) => a.code === rule.attr);
    const opsAllowed =
      attr?.kind === "column" || attr?.kind === "priority" || attr?.kind === "assigned"
        ? OPS_FOR_PICK
        : attr?.kind === "bool"
          ? OPS_FOR_BOOL
          : attr?.kind === "date" || attr?.kind === "datetime"
            ? OPS_FOR_DATE
            : OPS_FOR_TEXT;
    return (
      <div className="kb-rule-row" key={`${path.join("-")}-r${index}`}>
        <span className="kb-rule-attr kb-rule-cell">
          <select
            value={rule.attr}
            onChange={(e) => {
              /* a boolean rule starts at "unread is true", never blank: an
                 empty value would filter nothing. */
              const next = e.target.value;
              const startsBool = filtAttrs.find((a) => a.code === next)?.kind === "bool";
              patchRule(path, index, () => ({
                attr: next,
                op: "is",
                value: startsBool ? "true" : "",
              }));
            }}
          >
            {filtAttrs.map((a) => (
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
            ) : attr?.kind === "column" ? (
              <span className="kb-rule-value kb-rule-cell">
                <select
                  value={rule.value ?? ""}
                  onChange={(e) =>
                    patchRule(path, index, (current) => ({ ...current, value: e.target.value }))
                  }
                >
                  {statuses.map((s) => (
                    <option key={s.key} value={s.key}>
                      {s.label}
                    </option>
                  ))}
                </select>
                <RuleCaret />
              </span>
            ) : attr?.kind === "priority" ? (
              <span className="kb-rule-value kb-rule-cell">
                <select
                  value={priorityRuleDraft(priorityLevels, rule.value)}
                  onChange={(e) =>
                    patchRule(path, index, (current) => ({ ...current, value: e.target.value }))
                  }
                >
                  {priorityFilterOptions.map((option) => (
                    <option key={option.id} value={option.value}>
                      {option.label} · {formatWeight(Number(option.value))}
                    </option>
                  ))}
                </select>
                <RuleCaret />
              </span>
            ) : attr?.kind === "assigned" ? (
              <span className="kb-rule-value kb-rule-cell">
                <select
                  value={rule.value ?? ""}
                  onChange={(e) =>
                    patchRule(path, index, (current) => ({ ...current, value: e.target.value }))
                  }
                >
                  <option value="user">{selfName}</option>
                  {activeAgents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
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

  /**
   * Applied-state cues for the toolbar: counts come from the SAVED view config
   * (db-backed), never from the popover drafts, so a filtered/sorted board is
   * labelled on a cold load and the cue clears when the rules are cleared.
   */
  const activeFilterCount = countActiveRules(
    {
      mode: viewConfig.filterLogic === "or" ? "or" : "and",
      rules: viewConfig.filters ?? [],
      groups: viewConfig.filterGroups ?? [],
    },
    filtAttrs
  );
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
    for (const s of statuses) map.set(s.key, []);
    for (const card of visibleCards) map.get(card.column)?.push(card);
    /* A card can outlive its state (a lane was deleted under it, or another
       tab renamed a key). Dropping it on the floor would lose work silently,
       so it gets its own lane at the end rather than vanishing. */
    const orphans = visibleCards.filter((c) => !map.has(c.column));
    if (orphans.length) map.set(ORPHAN_LANE, orphans);
    if (!hasActiveSort) {
      for (const list of map.values())
        list.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    }
    return map;
  }, [visibleCards, hasActiveSort, statuses]);

  /** What to render, in board order. An orphan bucket (cards whose state no
   *  longer exists) rides at the end so nothing is ever silently dropped. */
  const lanes = useMemo(() => {
    const list = statuses.map((s) => ({ key: s.key as CardColumn, label: s.label, color: s.color }));
    if (byColumn.has(ORPHAN_LANE)) list.push({ key: ORPHAN_LANE, label: "Unclassified", color: "#94a3b8" });
    return list;
  }, [statuses, byColumn]);

  /** Cards sitting in the state being edited — the delete sentence quotes it
   *  from the unfiltered board, so it matches the number the endpoint moves. */
  const stateCardCount = stateEditor ? cards.filter((c) => c.column === stateEditor).length : 0;

  /** The states the delete dialog may offer: every state except the one being
      deleted. An empty list means this is the board's only state — the dialog
      then says so and refuses to delete, with no hidden fallback. */
  const deleteOptions = statuses.filter((s) => s.key !== stateEditor);
  /** The dialog's starting destination: the SAME rule the board uses for new
      cards (`entryKey` — inbox if one exists, else the first lane by
      position), applied to the states that survive the delete. Computed at
      runtime, never a literal, so a board without an Inbox can still be
      deleted from. */
  const deleteDefaultKey = deleteOptions.some((s) => s.key === entryKey)
    ? entryKey
    : (deleteOptions[0]?.key ?? "");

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

  /* ---------- state editor writes (all go through /boards/:id/statuses) ---- */

  /** PATCH the row the editor is on. The colour is normalised first, so only
   *  a canonical #rrggbb ever reaches the column. */
  async function saveState() {
    if (!boardId || !stateEditor || !stateDraft) return;
    const label = stateDraft.label.trim();
    if (!label) return; // the Name field is already showing its own message
    const color = normalizeColorRef(stateDraft.color);
    if (!color) {
      setStateColorError("Colour must be a hex ref (#0ea5e9) or an RGB ref (rgb(14, 165, 233)).");
      return;
    }
    const archiveAfterDays = stateDraft.terminal
      ? Math.min(3650, Math.max(1, Math.round(stateDraft.removeAfter) || 1))
      : null;
    setStateColorError(null);
    try {
      await api(`/api/user/boards/${boardId}/statuses/${encodeURIComponent(stateEditor)}`, {
        method: "PATCH",
        body: JSON.stringify({
          label,
          description: stateDraft.description.trim() || null,
          color,
          archiveAfterDays,
          /* The completion gauge saves with everything else: percent on the
             wire, converted to the API's 0..1 range (stage 17). */
          ring: Math.max(0, Math.min(100, Math.round(stateDraft.ring))) / 100,
        }),
      });
      await loadBoards();
      closeStateEditor();
    } catch (err) {
      setStateColorError(err instanceof Error ? err.message : "Failed to save the state.");
    }
  }

  /** Move left / Move right: the whole order is sent, as the endpoint wants. */
  async function moveState(direction: -1 | 1) {
    if (!boardId || !stateEditor) return;
    const order = statuses.map((s) => s.key);
    const index = order.indexOf(stateEditor);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= order.length) return;
    [order[index], order[target]] = [order[target], order[index]];
    try {
      await api(`/api/user/boards/${boardId}/statuses/reorder`, {
        method: "PATCH",
        body: JSON.stringify({ order }),
      });
      await loadBoards();
    } catch (err) {
      setStateColorError(err instanceof Error ? err.message : "Failed to reorder the states.");
    }
  }

  /**
   * Delete with the cards it holds: the destination is the one the dialog was
   * set to (deleteMoveKey) — chosen by the person deleting, never assumed —
   * and the endpoint answers with how many moved, which is the number the
   * notice repeats. A failure speaks inside the dialog, not in the colour
   * field behind it.
   */
  async function deleteState() {
    if (!boardId || !stateEditor) return;
    const key = stateEditor;
    const dest = statuses.find((s) => s.key === deleteMoveKey);
    /* the deleted state's own label, captured while it still exists */
    const sourceLabel = statuses.find((s) => s.key === key)?.label ?? key;
    /* No chosen destination = no request: the dialog's button is disabled
       when there is nothing to offer, and the server stays the backstop for
       anything else (unknown key, board's last state, cards stranded). */
    if (!dest) return;
    try {
      const res = await api<{ deleted: boolean; moved: number }>(
        `/api/user/boards/${boardId}/statuses/${encodeURIComponent(key)}?moveTo=${encodeURIComponent(dest.key)}`,
        { method: "DELETE" }
      );
      await loadBoards();
      /* The delete moves this state's cards to the CHOSEN state server-side,
         so the cards in state have to move with them — loadBoards() only
         refreshes the lane list, which left the moved card rendering under the
         orphan "Unclassified" lane (its column key no longer exists) until a
         manual reload. Reload the board rows so the move is visible at once. */
      await loadBoard(boardId);
      closeStateEditor();
      setStateNotice(
        res.moved > 0
          ? t(res.moved === 1 ? "state.movedOne" : "state.movedCards", {
              count: res.moved,
              state: dest.label,
            })
          /* nothing moved: the notice names the state that WAS deleted (the
             old copy named the destination, which read backwards) */
          : t("state.stateDeleted", { state: sourceLabel })
      );
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Failed to delete the state.");
    }
  }

  /** ＋ Add state: create it (the server slugs a unique key) and open its
      editor with the completion ring SHOWN at its actual start value — the
      row sends ring: 0 explicitly, so the editor's "starts at 0%" is what the
      API stores instead of whatever default the endpoint would pick. */
  async function addState() {
    if (!boardId) return;
    try {
      const res = await api<{ status: BoardStatus }>(`/api/user/boards/${boardId}/statuses`, {
        method: "POST",
        body: JSON.stringify({ label: "New state", ring: 0 }),
      });
      const row = res.status;
      setStateEditor(row.key);
      setStateDraft({
        label: row.label,
        description: row.description ?? "",
        color: row.color,
        terminal: row.archiveAfterDays !== null,
        removeAfter: row.archiveAfterDays ?? 7,
        ring: Math.round((row.ring ?? 0) * 100),
      });
      setStateColorError(null);
      setStateColorPreview(normalizeColorRef(row.color));
      setDeleteArmed(false);
      setDeleteMoveKey("");
      setDeleteError(null);
      setStateFocusName(true);
      await loadBoards();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add the state.");
    }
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

  /** the "user" sentinel → the signed-in person's name, an agent id → its name,
   *  anything else → the raw value. Pure: `selfName` is the caller's display name. */
  function assigneeLabel(card: WorkingCard, id: string, selfName: string): string {
    if (id === "user") return selfName;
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
    const open = new Set(cards.filter((c) => !closedKeys.has(c.column)).map((c) => c.id));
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

          <div className="kb-tools">
            <div className="kb-mutators">
              <button
                ref={filterBtnRef}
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
                ref={sortBtnRef}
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
              {/* account-level priority levels: a tool button like filter/sort,
                  opening the same frost popover as its neighbours */}
              <button
                type="button"
                className={`kb-tbtn${popover === "priority" ? " kb-open" : ""}`}
                onClick={() =>
                  popover === "priority" ? setPopover(null) : openPopover("priority")
                }
                aria-label="Priorities"
                aria-expanded={popover === "priority"}
                title="Priorities · labels, weights and colours"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <path d="M6 20V9M12 20V4M18 20v-7" />
                </svg>
              </button>
              {(viewConfig.filters?.length ||
                viewConfig.filterGroups?.length ||
                viewConfig.sorts?.length) ? (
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
              createPortal(
                <div
                  className="kb-config-overlay"
                  onMouseDown={(e) => {
                    if (e.target === e.currentTarget) setPopover(null);
                  }}
                >
                  <div
                    ref={sheetRef}
                    className="kb-config kb-config--filter"
                    role="dialog"
                    aria-modal="true"
                    aria-label={t("sheet.filterTitle")}
                    tabIndex={-1}
                  >
                    <div className="kb-config-head">
                      <span className="kb-config-title">{t("sheet.filterTitle")}</span>
                      <button
                        type="button"
                        className="kb-popover-close"
                        onClick={() => setPopover(null)}
                      >
                        {t("sheet.esc")}
                      </button>
                    </div>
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
                      <button
                        type="button"
                        className="kb-sheet-add"
                        onClick={addRuleToFocusedGroup}
                      >
                        {t("sheet.addRule")}
                      </button>
                      <button
                        type="button"
                        className="kb-sheet-add"
                        onClick={addGroupToFocusedGroup}
                      >
                        {t("sheet.addGroup")}
                      </button>
                      <span style={{ flex: 1 }} />
                      <button
                        type="button"
                        className="btn"
                        onClick={() => void saveConfig({ clearFilters: true })}
                      >
                        {t("sheet.clear")}
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() =>
                          void saveConfig({
                            filters: rootFilterGroup.rules,
                            filterLogic: filterLogicDraft,
                            filterGroups: rootFilterGroup.groups,
                          })
                        }
                      >
                        {t("sheet.apply")}
                      </button>
                    </div>
                  </div>
                </div>,
                document.body
              )
            )}
            {popover === "sort" && (
              createPortal(
                <div
                  className="kb-config-overlay"
                  onMouseDown={(e) => {
                    if (e.target === e.currentTarget) setPopover(null);
                  }}
                >
                  <div
                    ref={sheetRef}
                    className="kb-config kb-config--sort"
                    role="dialog"
                    aria-modal="true"
                    aria-label={t("sheet.sortTitle")}
                    tabIndex={-1}
                  >
                    <div className="kb-config-head">
                      <span className="kb-config-title">{t("sheet.sortTitle")}</span>
                      <button
                        type="button"
                        className="kb-popover-close"
                        onClick={() => setPopover(null)}
                      >
                        {t("sheet.esc")}
                      </button>
                    </div>
                    <div className="kb-config-body">
                      {sortDrafts.map((sort, i) => (
                        <div className="kb-rule-row kb-sort-row" key={i}>
                          <span className="kb-sort-rank">{i + 1}</span>
                          <span className="kb-rule-attr kb-rule-cell">
                            <select
                              value={sort.attr}
                              onChange={(e) =>
                                setSortDrafts((prev) =>
                                  prev.map((s, j) =>
                                    j === i ? { ...s, attr: e.target.value } : s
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
                            <RuleCaret />
                          </span>
                          <span className="kb-rule-op kb-rule-cell">
                            <select
                              value={sort.dir}
                              onChange={(e) =>
                                setSortDrafts((prev) =>
                                  prev.map((s, j) =>
                                    j === i
                                      ? { ...s, dir: e.target.value as "asc" | "desc" }
                                      : s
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
                            onClick={() =>
                              setSortDrafts((prev) => prev.filter((_, j) => j !== i))
                            }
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
                        {SORT_PRESETS.map((preset) => (
                          <button
                            key={preset.labelKey}
                            type="button"
                            className="kb-preset-btn"
                            onClick={() =>
                              setSortDrafts(preset.sorts.map((s) => ({ ...s })))
                            }
                          >
                            {t(preset.labelKey)}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="kb-config-foot">
                      <button
                        type="button"
                        className="kb-sheet-add"
                        onClick={addSortDraft}
                      >
                        {t("sheet.addSort")}
                      </button>
                      <span style={{ flex: 1 }} />
                      <button
                        type="button"
                        className="btn"
                        onClick={() => void saveConfig({ sorts: [] })}
                      >
                        {t("sheet.clear")}
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => void saveConfig({ sorts: sortDrafts })}
                      >
                        {t("sheet.apply")}
                      </button>
                    </div>
                  </div>
                </div>,
                document.body
              )
            )}
            {popover === "priority" && (
              <div className="kb-popover kb-popover--prio" role="group" aria-label="Priority levels">
                <div className="kb-popover-head">
                  <span className="kb-popover-title">Priorities · account</span>
                  <button
                    type="button"
                    className="kb-popover-close"
                    onClick={() => setPopover(null)}
                  >
                    esc
                  </button>
                </div>
                <p className="kb-prio-note">
                  weight ranks cards · 0.0 low · 1.0 high · a card's level is its row
                </p>
                {priorityLevels.map((level, index) => {
                  const isNone = index === 0;
                  const valueText = isNone ? "0" : prioDraft[level.id] ?? String(level.value);
                  const labelText = prioLabelDraft[level.id] ?? level.label;
                  return (
                    <div className="kb-prio-row" key={level.id}>
                      <label
                        className="kb-prio-swatch"
                        style={{ background: level.color }}
                        title={`${labelText || "Level"} colour`}
                      >
                        <input
                          type="color"
                          value={level.color}
                          aria-label={`${labelText || "Level"} colour`}
                          onChange={(e) => patchPriorityLevel(level.id, { color: e.target.value })}
                        />
                      </label>
                      <input
                        className="kb-prio-label"
                        type="text"
                        value={labelText}
                        maxLength={24}
                        aria-label={`Level ${index} label`}
                        onChange={(e) => {
                          const text = e.target.value;
                          setPrioLabelDraft((prev) => ({ ...prev, [level.id]: text }));
                          /* a blank label is legal to type, never legal to store */
                          if (text.trim()) patchPriorityLevel(level.id, { label: text });
                        }}
                        onBlur={() => {
                          setPrioLabelDraft((prev) => {
                            if (!(level.id in prev)) return prev;
                            const next = { ...prev };
                            delete next[level.id];
                            return next;
                          });
                          if (!labelText.trim()) {
                            patchPriorityLevel(level.id, { label: isNone ? "None" : `P${index}` });
                          }
                        }}
                      />
                      <input
                        className="kb-prio-value"
                        type="number"
                        inputMode="decimal"
                        min={0}
                        max={1}
                        step={0.1}
                        value={valueText}
                        disabled={isNone}
                        aria-label={`${labelText || "Level"} weight`}
                        title={isNone ? "No priority always ranks 0" : "0.0 – 1.0"}
                        onChange={(e) => {
                          setPrioDraft((prev) => ({ ...prev, [level.id]: e.target.value }));
                          setPrioError(null);
                        }}
                        onBlur={(e) => commitPriorityValue(level, e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                        }}
                      />
                      <div className="kb-prio-actions">
                        <button
                          type="button"
                          className="kb-prio-btn"
                          aria-label={`Move ${labelText || "level"} up`}
                          disabled={index <= 1}
                          onClick={() => movePriorityLevel(index, -1)}
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="kb-prio-btn"
                          aria-label={`Move ${labelText || "level"} down`}
                          disabled={isNone || index >= priorityLevels.length - 1}
                          onClick={() => movePriorityLevel(index, 1)}
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className="kb-prio-btn kb-prio-btn--x"
                          aria-label={`Delete ${labelText || "level"}`}
                          disabled={!canDeletePriority(index)}
                          onClick={() => deletePriorityLevel(index)}
                        >
                          x
                        </button>
                      </div>
                      {prioError?.id === level.id && (
                        <p className="kb-prio-err" role="alert">
                          {prioError.message}
                        </p>
                      )}
                    </div>
                  );
                })}
                <div className="kb-popover-foot">
                  <button
                    type="button"
                    className="kb-preset-btn"
                    onClick={addPriorityLevel}
                    disabled={priorityLevels.length >= PRIORITY_MAX_LEVELS}
                  >
                    + level
                  </button>
                  <span className="spacer" style={{ flex: 1 }} />
                  <button type="button" className="btn" onClick={resetPriorities}>
                    Reset
                  </button>
                </div>
              </div>
            )}
            </div>

            <div className="kb-split">
              <button
                type="button"
                className="kb-split-main"
                onClick={() => openCreate(entryKey)}
              >
                + Add task
              </button>
            </div>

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
          <div className="kb-tick kb-tick--done">
            <div className="kb-tick-top">
              <span className="kb-tick-k">Done · 7d</span>
              <span className="kb-tick-v">{stats.done7d}</span>
              <span className="kb-tick-d">{stats.done7dDelta}</span>
            </div>
            <div className="kb-spark" aria-hidden="true">
              {stats.doneBars.map((h, i) => (
                <i
                  key={i}
                  style={{
                    height: `${h}%`,
                    background: `linear-gradient(180deg, ${stats.doneColor}, ${stats.doneColor}1f)`,
                  }}
                />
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

        {stateNotice && (
          <p className="kb-state-notice" role="status">
            <span>{stateNotice}</span>
            <button
              type="button"
              className="kb-state-notice-x"
              onClick={() => setStateNotice(null)}
              aria-label="Dismiss"
            >
              ×
            </button>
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
                {totalCards} card{totalCards === 1 ? "" : "s"}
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
              {lanes.map((lane) => (
                <section
                  key={lane.key}
                  className={`kb-col ${
                    dropColumn === lane.key ? "kb-col--drop" : ""
                  }`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDropColumn(lane.key);
                  }}
                  onDragLeave={() => setDropColumn((c) => (c === lane.key ? null : c))}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDropColumn(null);
                    const id = e.dataTransfer.getData("text/card-id") || dragCardId;
                    // The orphan bucket is a rendering device, never a column
                    // the server knows about — dropping there does nothing.
                    if (id && lane.key !== ORPHAN_LANE) void moveCard(id, lane.key);
                    setDragCardId(null);
                  }}
                >
                  <div className="kb-col-head">
                    <span
                      className="kb-col-dot"
                      aria-hidden="true"
                      style={{ background: lane.color }}
                    />
                    <div className="kb-col-headtext">
                      <h2 className="kb-col-title">{lane.label}</h2>
                    </div>
                    <span className="kb-col-count">
                      {String(byColumn.get(lane.key)?.length ?? 0).padStart(2, "0")}
                    </span>
                    <button
                      type="button"
                      className="kb-col-add"
                      onClick={() => openCreate(lane.key)}
                      aria-label={`New card in ${lane.label}`}
                      title={`New card in ${lane.label}`}
                    >
                      +
                    </button>
                    {lane.key !== ORPHAN_LANE && (
                      <button
                        type="button"
                        className={`kb-col-gear${stateEditor === lane.key ? " is-on" : ""}`}
                        onClick={() =>
                          stateEditor === lane.key ? closeStateEditor() : openStateEditor(lane.key)
                        }
                        aria-label={`Edit state ${lane.label}`}
                        aria-expanded={stateEditor === lane.key}
                        title={`Edit state ${lane.label}`}
                      >
                        <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.3">
                          <circle cx="8" cy="8" r="2.3" />
                          <path d="M8 1.7v1.9M8 12.4v1.9M14.3 8h-1.9M3.6 8H1.7M12.45 3.55l-1.35 1.35M4.9 11.1l-1.35 1.35M12.45 12.45l-1.35-1.35M4.9 4.9L3.55 3.55" />
                        </svg>
                      </button>
                    )}
                  </div>

                  {stateEditor === lane.key && stateDraft && (
                    <div
                      className="kb-state-ed"
                      role="group"
                      aria-label={`Edit state ${lane.label}`}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="kb-popover-head">
                        <span className="kb-popover-title">Edit state</span>
                        <button type="button" className="kb-popover-close" onClick={closeStateEditor}>
                          esc
                        </button>
                      </div>

                      <label className="kb-f">
                        <span className="kb-f-k">Name</span>
                        <input
                          className="kb-f-i"
                          type="text"
                          maxLength={80}
                          value={stateDraft.label}
                          autoFocus={stateFocusName}
                          onChange={(e) => setStateDraft({ ...stateDraft, label: e.target.value })}
                        />
                        {!stateDraft.label.trim() && (
                          <span className="kb-f-err" role="alert">
                            Name cannot be empty.
                          </span>
                        )}
                      </label>

                      <div className="kb-f">
                        <span className="kb-f-k">Colour</span>
                        <div className="kb-colour">
                          <span
                            className="kb-chipcol"
                            aria-hidden="true"
                            style={{ background: stateColorPreview ?? "transparent" }}
                          />
                          <input
                            className="kb-f-i kb-f-i--hex"
                            type="text"
                            spellCheck={false}
                            aria-label="State colour"
                            value={stateDraft.color}
                            onChange={(e) => {
                              setStateColorError(null);
                              /* paint the chip live, but only when the ref parses */
                              const live = normalizeColorRef(e.target.value);
                              if (live) setStateColorPreview(live);
                              setStateDraft({ ...stateDraft, color: e.target.value });
                            }}
                            onBlur={() => {
                              const hex = normalizeColorRef(stateDraft.color);
                              if (hex) {
                                setStateDraft({ ...stateDraft, color: hex });
                                setStateColorPreview(hex);
                                setStateColorError(null);
                              } else {
                                setStateColorError(
                                  "Colour must be a hex ref (#0ea5e9) or an RGB ref (rgb(14, 165, 233))."
                                );
                              }
                            }}
                          />
                          <div className="kb-swatches" role="group" aria-label="Preset colours">
                            {STATE_SWATCHES.map((hex) => {
                              const on = stateDraft.color.trim().toLowerCase() === hex;
                              return (
                                <button
                                  key={hex}
                                  type="button"
                                  className={`kb-swatch${on ? " is-on" : ""}`}
                                  style={{ background: hex }}
                                  aria-label={hex}
                                  aria-pressed={on}
                                  onClick={() => {
                                    setStateColorError(null);
                                    setStateColorPreview(hex);
                                    setStateDraft({ ...stateDraft, color: hex });
                                  }}
                                />
                              );
                            })}
                          </div>
                        </div>
                        <span className="kb-f-n">
                          Accepts a hex ref (<b>#0ea5e9</b>) or an RGB ref (<b>rgb(14, 165, 233)</b>) — either one.
                        </span>
                        {stateColorError && (
                          <span className="kb-f-err" role="alert">
                            {stateColorError}
                          </span>
                        )}
                      </div>

                      <label className="kb-f">
                        <span className="kb-f-k">{t("state.ringLabel")}</span>
                        <span className="kb-ring">
                          <svg
                            className="kb-ring-donut"
                            viewBox="0 0 32 32"
                            width="30"
                            height="30"
                            aria-hidden="true"
                          >
                            {/* track, then the fill arc — r=13, C=81.68, rotated
                                so 0% starts at 12 o'clock like the card gauge */}
                            <circle
                              cx="16"
                              cy="16"
                              r="13"
                              fill="none"
                              stroke="var(--kb-hair-strong)"
                              strokeWidth="4"
                            />
                            <circle
                              cx="16"
                              cy="16"
                              r="13"
                              fill="none"
                              stroke={stateColorPreview ?? "var(--kb-ice)"}
                              strokeWidth="4"
                              strokeLinecap="round"
                              strokeDasharray={`${(stateDraft.ring / 100) * RING_C} ${RING_C}`}
                              transform="rotate(-90 16 16)"
                            />
                          </svg>
                          <input
                            className="kb-ring-range"
                            type="range"
                            min={0}
                            max={100}
                            step={5}
                            value={stateDraft.ring}
                            style={{ accentColor: stateColorPreview ?? undefined }}
                            onChange={(e) =>
                              setStateDraft({ ...stateDraft, ring: Number(e.target.value) })
                            }
                          />
                          <span className="kb-ring-pct">{stateDraft.ring}%</span>
                        </span>
                        <span className="kb-f-n">{t("state.ringHelp")}</span>
                      </label>

                      <div className="kb-f">
                        <span className="kb-f-k">Behaviour</span>
                        <div className="kb-sw-row">
                          <button
                            type="button"
                            role="switch"
                            aria-checked={stateDraft.terminal}
                            className={`kb-sw${stateDraft.terminal ? " is-on" : ""}`}
                            onClick={() =>
                              setStateDraft({ ...stateDraft, terminal: !stateDraft.terminal })
                            }
                          >
                            <i />
                          </button>
                          <span className="kb-f-t">Terminal</span>
                          {stateDraft.terminal && (
                            <span className="kb-f-n">cards in this state are finished work</span>
                          )}
                        </div>
                        {stateDraft.terminal && (
                          <div className="kb-f-row">
                            <span className="kb-f-t">Remove after</span>
                            <input
                              className="kb-f-i kb-f-i--n"
                              type="number"
                              min={1}
                              max={3650}
                              inputMode="numeric"
                              value={stateDraft.removeAfter}
                              onChange={(e) =>
                                setStateDraft({ ...stateDraft, removeAfter: Number(e.target.value) })
                              }
                            />
                            <span className="kb-f-t">days</span>
                          </div>
                        )}
                      </div>

                      <label className="kb-f">
                        <span className="kb-f-k">Description</span>
                        <textarea
                          className="kb-f-i kb-f-i--ta"
                          rows={2}
                          maxLength={2000}
                          value={stateDraft.description}
                          onChange={(e) => setStateDraft({ ...stateDraft, description: e.target.value })}
                        />
                      </label>

                      <div className="kb-state-acts">
                        <button
                          type="button"
                          className="kb-abtn"
                          disabled={statuses.findIndex((s) => s.key === lane.key) <= 0}
                          onClick={() => void moveState(-1)}
                        >
                          Move left
                        </button>
                        <button
                          type="button"
                          className="kb-abtn"
                          disabled={
                            statuses.findIndex((s) => s.key === lane.key) >= statuses.length - 1
                          }
                          onClick={() => void moveState(1)}
                        >
                          Move right
                        </button>
                        <span className="kb-acts-spacer" />
                        <button
                          type="button"
                          className="kb-abtn kb-abtn--danger"
                          onClick={() => {
                            /* Open the dialog pre-set to the runtime default;
                               the request only ever carries what's chosen. */
                            setDeleteMoveKey(deleteDefaultKey);
                            setDeleteError(null);
                            setDeleteArmed(true);
                          }}
                        >
                          Delete state
                        </button>
                      </div>

                      <div className="kb-popover-foot">
                        <button type="button" className="btn" onClick={closeStateEditor}>
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={!stateDraft.label.trim()}
                          onClick={() => void saveState()}
                        >
                          Done
                        </button>
                      </div>
                      <span className="kb-f-n">
                        {t("state.editorHint")}
                      </span>
                    </div>
                  )}

                  <div className="kb-col-body">
                    {(byColumn.get(lane.key) ?? []).map((card) => (
                      <article
                        key={card.id}
                        data-card-id={card.id}
                        className={`kb-card ${
                          dragCardId === card.id ? "is-dragging" : ""
                        }${card.blocked ? " is-blocked" : ""}${card.unread ? " is-unread" : ""}`}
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
                          {(() => {
                            const level = priorityLevelAt(priorityLevels, card.priority);
                            return level ? <PriorityChip level={level} /> : null;
                          })()}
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
                                title={`Assigned to ${assigneeLabel(card, who, selfName)}`}
                              >
                                {assigneeLabel(card, who, selfName)}
                              </span>
                            ))}
                          {assigneesOf(card).length > 3 && (
                            <span
                              className="kb-chip kb-chip--who"
                              title={assigneesOf(card)
                                .slice(3)
                                .map((who) => assigneeLabel(card, who, selfName))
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
                        </div>

                        {/* Quick-link chips from the symmetric links table:
                            max two + a +N overflow, badge+label, whole chip
                            opens the target. No × on the face — detach lives
                            in the card peek only (a stray × here is a
                            data-loss hazard). The row stops propagation so a
                            chip click never also opens the peek. */}
                        {(card.relations ?? []).length > 0 && (
                          <div
                            className="kb-card-links"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {(card.relations ?? []).slice(0, 2).map((rel) => (
                              <LinkChip
                                key={`rel:${rel.id}`}
                                chip={{
                                  id: rel.id,
                                  kind: rel.kind,
                                  label: rel.label,
                                  meta: rel.meta,
                                }}
                                onOpen={() => navigate(rel.href)}
                              />
                            ))}
                            {(card.relations ?? []).length > 2 && (
                              <span
                                className="kb-chip kb-chip--tag"
                                title={(card.relations ?? [])
                                  .slice(2)
                                  .map((r) => r.label)
                                  .join(", ")}
                                onClick={() => openCard(card.id)}
                              >
                                +{(card.relations ?? []).length - 2}
                              </span>
                            )}
                          </div>
                        )}

                        <div
                          className="kb-card-move"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {(card.commentCount ?? 0) >= 1 && (
                            <span
                              className="kb-comment-pill"
                              title={`${card.commentCount} comment${
                                card.commentCount === 1 ? "" : "s"
                              }`}
                            >
                              <svg viewBox="0 0 16 16" aria-hidden="true">
                                <path d="M3.2 3.6h9.6a1.4 1.4 0 0 1 1.4 1.4v4.8a1.4 1.4 0 0 1-1.4 1.4H7.4L4.6 13.6V11.2h-1.4a1.4 1.4 0 0 1-1.4-1.4V5a1.4 1.4 0 0 1 1.4-1.4Z" />
                              </svg>
                              {card.commentCount}
                            </span>
                          )}
                          <span className="kb-move-label">Move</span>
                          {lanes
                            .filter((l) => l.key !== card.column)
                            .map((l) => (
                              <button
                                key={l.key}
                                type="button"
                                className="kb-move-btn"
                                title={`Move to ${l.label}`}
                                onClick={() => void moveCard(card.id, l.key)}
                              >
                                {l.label}
                              </button>
                            ))}
                        </div>
                      </article>
                    ))}

                    {(byColumn.get(lane.key)?.length ?? 0) === 0 && (
                      <div className="kb-col-empty">Nothing here yet</div>
                    )}
                  </div>

                  <div className="kb-col-foot">
                    <button
                      type="button"
                      className="kb-add-card"
                      onClick={() => openCreate(lane.key)}
                    >
                      + Add card
                    </button>
                  </div>
                </section>
              ))}
              {statuses.length > 0 && (
                <div className="kb-addstate">
                  <button
                    type="button"
                    className="kb-addstate-btn"
                    onClick={() => void addState()}
                  >
                    <span aria-hidden="true">＋</span> Add state
                  </button>
                </div>
              )}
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
                {visibleCards.length} row{visibleCards.length === 1 ? "" : "s"} ·{" "}
                {mobileTable ? "tap a row to open" : "etched column keys · hover to lift"}
              </span>
            </div>
            <section className="kb-sheet">
              <div className="kb-sheet-hd">
                <h3>{activeView?.name ?? "All tasks"}</h3>
                <span className="kb-hint">
                  {visibleCards.length} row{visibleCards.length === 1 ? "" : "s"} ·{" "}
                  {mobileTable ? "tap a row to open" : "cell editing on blur"}
                </span>
              </div>
              <div className="kb-sheet-scroll">
            {mobileTable ? (
              visibleCards.length === 0 ? (
                <p className="kb-table-note">No cards in this view yet. Add one from a board view.</p>
              ) : (
                <div className="kb-mlist">
                  {visibleCards.map((card) => (
                    <button
                      key={card.id}
                      type="button"
                      data-card-id={card.id}
                      className={`kb-mlist-row${card.blocked ? " kb-mlist-row--blocked" : ""}${
                        card.unread ? " kb-mlist-row--unread" : ""
                      }`}
                      onClick={() => openCard(card.id)}
                      aria-label={`Open ${cardTag(card.id)} · ${card.title}`}
                    >
                      <span className="kb-mlist-top">
                        <span className="kb-mlist-id" title={`Card ${cardTag(card.id)}`}>
                          {cardTag(card.id)}
                        </span>
                        <span className="kb-mlist-title">{card.title}</span>
                      </span>
                      <span className="kb-mlist-chips">
                        <span className="kb-chip kb-mlist-chip">
                          {laneOf(card.column)?.label ?? card.column}
                        </span>
                        {(() => {
                          const level = priorityLevelAt(priorityLevels, card.priority);
                          return level ? (
                            <PriorityChip level={level} className="kb-mlist-chip" />
                          ) : null;
                        })()}
                        {card.dueDate && (
                          <span
                            className={`kb-chip kb-chip--due kb-mlist-chip${
                              isDueSoon(card) ? " is-soon" : ""
                            }`}
                          >
                            {formatDue(card.dueDate)}
                          </span>
                        )}
                      </span>
                      {card.description && (
                        <span className="kb-mlist-desc">{card.description}</span>
                      )}
                    </button>
                  ))}
                </div>
              )
            ) : (
              <>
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
                          options={statuses.map((s) => ({
                            id: s.key,
                            label: s.label,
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
                          value={String(
                            priorityLevelAt(priorityLevels, card.priority) ? card.priority : 0
                          )}
                          options={priorityLevels.map((level, i) => ({
                            id: String(i),
                            label: level.label,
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
                            { id: "user", label: selfName },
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
              </>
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
          onRead={(id) => {
            /* the dock stamps the card read server-side; the board drops its
               glow here so the card never relights before the reload lands. */
            setCards((prev) =>
              prev.map((c) => (c.id === id ? { ...c, unread: false } : c))
            );
          }}
          cardStatuses={statuses}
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
              ? `Switch "${kindConfirm.viewName}" from the board to the table view? The cards and filters stay exactly as they are. Only the presentation changes.`
              : `Switch "${kindConfirm.viewName}" from the table back to the board view? The cards and filters stay exactly as they are. Only the presentation changes.`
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

      {/* Stage 17 — deleting a STATE: the destination is chosen right here,
          never assumed. Lives at the root because the editor popover may
          carry a backdrop-filter, which would trap a fixed dialog inside it. */}
      {deleteArmed && stateEditor && (
        <div className="kb-del">
          <Modal title={t("state.deleteState")} onClose={() => setDeleteArmed(false)}>
            <p className="kb-del-sentence">
              {interpolateNodes(t(stateCardCount === 1 ? "state.holdsOne" : "state.holds"), {
                state: (
                  <strong>{statuses.find((s) => s.key === stateEditor)?.label ?? stateEditor}</strong>
                ),
                count: <strong>{stateCardCount}</strong>,
              })}
            </p>
            {deleteOptions.length === 0 ? (
              /* Only state on the board: nothing to offer, nothing to move —
                 say so, and the Delete button below stays disabled. */
              <p className="kb-f-n kb-del-empty" role="status">
                {t("state.onlyState")}
              </p>
            ) : (
              <>
                <label className="kb-f">
                  <span className="kb-f-k">{t("state.moveLabel")}</span>
                  <select
                    className="kb-f-i"
                    value={deleteMoveKey}
                    onChange={(e) => setDeleteMoveKey(e.target.value)}
                  >
                    {deleteOptions.map((s) => (
                      <option key={s.key} value={s.key}>
                        {s.key === deleteDefaultKey
                          ? `${s.label} — ${t("state.destEntry")}`
                          : s.label}
                      </option>
                    ))}
                  </select>
                </label>
                <span className="kb-f-n">{t("state.delHelp")}</span>
              </>
            )}
            {deleteError && (
              <span className="kb-f-err" role="alert">
                {deleteError}
              </span>
            )}
            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => setDeleteArmed(false)}>
                {t("common.cancel")}
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={deleteOptions.length === 0 || !deleteMoveKey}
                onClick={() => void deleteState()}
              >
                {t("state.deleteState")}
              </button>
            </div>
          </Modal>
        </div>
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
