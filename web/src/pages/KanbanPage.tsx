import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { Modal } from "../components/Modal";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { CardPeek } from "../components/CardPeek";
import { RecurringTaskPopup } from "../components/RecurringTaskPopup";
import { RecurringManager } from "../components/RecurringManager";
import { LinkChip } from "../components/LinkChips";
import { SelectSheet } from "../components/SelectSheet";
import { DatePicker } from "../components/DatePicker";
import { FilterRulesSheet, SortRulesSheet } from "../components/RuleSheets";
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
import {
  applyFilters,
  applySorts,
  assigneesFor,
  clampWeight,
  configSummary,
  countActiveRules,
  formatDue,
  formatWeight,
  priorityLevelAt,
  priorityRuleDraft,
  priorityRuleWeight,
  priorityWeight,
  type FiltAttr,
  type ViewConfigBag,
  type ViewFilter,
  type ViewFilterGroup,
  type ViewSort,
} from "../lib/rules";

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

/* ---------- table columns (stage 30b): one source of truth for the
   approved shares, the drag clamps, and the intrinsic minimum each column's
   content needs. The owner approved Task 40% / Assigned 14%; honouring those
   AND never clipping means the default table is wider than its sheet (it
   scrolls in its own box) — the resize handles then let the owner take over,
   so the default is a starting point, not a verdict. */

type TableColumnDef = {
  code: string;
  label: string;
  /** approved default share; the nine sum to 1 */
  share: number;
  /** drag/keyboard clamp minimum */
  floor: number;
  /** px the column's content needs, padding + safety margin included */
  intrinsic: number;
  /** auto-fit ceiling: a long value wraps inside the cell instead of
      blowing the column out to the full table width */
  cap: number;
};

const TABLE_COLS: TableColumnDef[] = [
  { code: "id", label: "ID", share: 0.05, floor: 60, intrinsic: 132, cap: 220 },
  { code: "task", label: "Task", share: 0.4, floor: 240, intrinsic: 240, cap: 480 },
  { code: "description", label: "Description", share: 0.09, floor: 80, intrinsic: 128, cap: 360 },
  { code: "status", label: "Status", share: 0.0625, floor: 80, intrinsic: 148, cap: 240 },
  { code: "priority", label: "Priority", share: 0.0625, floor: 80, intrinsic: 148, cap: 220 },
  { code: "due", label: "Due", share: 0.065, floor: 80, intrinsic: 144, cap: 240 },
  { code: "remind", label: "Remind", share: 0.085, floor: 80, intrinsic: 196, cap: 300 },
  { code: "assigned", label: "Assigned", share: 0.14, floor: 80, intrinsic: 148, cap: 320 },
  { code: "actions", label: "", share: 0.045, floor: 80, intrinsic: 60, cap: 140 },
];

/** every column the Fields picker may toggle; task is never hideable and
    actions is row chrome, not a field. */
const TABLE_HIDEABLE = new Set([
  "id",
  "description",
  "status",
  "priority",
  "due",
  "remind",
  "assigned",
]);

/** mirrors .kb-table's min-width in the sheet CSS: the auto-fit defaults
    never total less than this, so the colgroup sum always matches the
    table's used width. */
const TABLE_MIN_W = 940;

/** the default-share table width that keeps every visible column at or above
    its intrinsic minimum: the widest `intrinsic / effective-share` ratio. */
function tableDefaultWidth(cols: TableColumnDef[]): number {
  const shareSum = cols.reduce((sum, c) => sum + c.share, 0) || 1;
  return cols.reduce(
    (max, c) => Math.max(max, Math.ceil(c.intrinsic / (c.share / shareSum))),
    0
  );
}

/** proportional widths that fill `total` px, honouring floors, with the
    rounding debt collected on the widest column so the sum is exact. */
function scaleWidths(
  cols: TableColumnDef[],
  desired: Record<string, number>,
  total: number
): Record<string, number> {
  const out: Record<string, number> = {};
  const wantSum = cols.reduce(
    (s, c) => s + (desired[c.code] !== undefined ? desired[c.code] : 0),
    0
  );
  const k = wantSum > 0 ? total / wantSum : 0;
  let acc = 0;
  let widest = cols[0]?.code;
  for (const c of cols) {
    if (desired[c.code] === undefined) continue;
    out[c.code] = Math.max(c.floor, Math.round((desired[c.code] ?? c.intrinsic) * k));
    acc += out[c.code];
    if (!widest || out[c.code] > out[widest]) widest = c.code;
  }
  if (widest && acc !== total) {
    out[widest] = Math.max(
      cols.find((c) => c.code === widest)?.floor ?? 0,
      out[widest] + (total - acc)
    );
  }
  return out;
}

/**
 * Raise a width set to `target` px WITHOUT breaking a cap: the headroom each
 * column still has under its own cap is handed out first, in proportion to
 * that headroom, so a long value never grows its column just because the
 * sheet has room left over. Only when every cap is already full (a sheet
 * wider than the sum of the caps) does the remainder land uncapped — the
 * colgroup's px sum has to reach the table's used width, or the browser
 * re-distributes it and the resize handle drifts away from the cursor.
 */
function fillWidths(
  cols: TableColumnDef[],
  widths: Record<string, number>,
  target: number
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of cols) out[c.code] = widths[c.code] ?? c.floor;
  let need = target - cols.reduce((s, c) => s + out[c.code], 0);
  while (need > 0) {
    const room = cols.reduce((s, c) => s + Math.max(0, c.cap - out[c.code]), 0);
    if (room <= 0) break;
    const give = Math.min(need, room);
    let placed = 0;
    for (const c of cols) {
      const head = c.cap - out[c.code];
      if (head <= 0) continue;
      const add = Math.min(head, Math.floor((give * head) / room));
      out[c.code] += add;
      placed += add;
    }
    if (placed === 0) {
      /* every proportional share rounded down to nothing: one px to the
         column with the most room keeps the total exact */
      const hungriest = cols.reduce((best, c) =>
        c.cap - out[c.code] > best.cap - out[best.code] ? c : best
      );
      out[hungriest.code] += 1;
      placed = 1;
    }
    need -= placed;
  }
  return need > 0 ? scaleWidths(cols, out, target) : out;
}

/** auto-fit samples a spread of rows, not the whole sheet — twelve rows
    read as representative without an O(n) probe on a long list. */
const FIT_SAMPLE_ROWS = 12;

/**
 * Auto-fit: clone a sample of rows (plus the header) into a hidden
 * AUTO-layout probe so the browser sizes each column to the content it
 * actually holds. Inputs carry their value as a property, not an attribute,
 * so each clone's inputs are swapped for spans that copy the original's
 * computed font, padding and border; chips and triggers contribute their
 * real boxes. Returns raw px per visible column code — the caller applies
 * the floor/cap clamp.
 */
function measureFittedWidths(
  table: HTMLTableElement,
  cols: TableColumnDef[]
): Record<string, number> {
  const out: Record<string, number> = {};
  const body = table.tBodies[0];
  const rows = body ? Array.from(body.rows) : [];
  const step = Math.max(1, Math.ceil(rows.length / FIT_SAMPLE_ROWS));
  const sampled = rows.filter((_, i) => i % step === 0).slice(0, FIT_SAMPLE_ROWS);
  const probe = document.createElement("table");
  probe.className = "kb-table";
  probe.style.position = "fixed";
  probe.style.left = "-10000px";
  probe.style.top = "0";
  probe.style.visibility = "hidden";
  probe.style.pointerEvents = "none";
  probe.style.width = "max-content";
  probe.style.minWidth = "0";
  probe.style.tableLayout = "auto";
  if (table.tHead) probe.appendChild(table.tHead.cloneNode(true));
  for (const row of sampled) {
    const clone = row.cloneNode(true) as HTMLTableRowElement;
    const origInputs = row.querySelectorAll<HTMLInputElement>("input.cell-input");
    const cloneInputs = clone.querySelectorAll<HTMLInputElement>("input.cell-input");
    cloneInputs.forEach((inp, i) => {
      const orig = origInputs[i];
      if (!orig) return;
      const cs = window.getComputedStyle(orig);
      const span = document.createElement("span");
      span.style.cssText =
        `display:inline-block;white-space:pre;font:${cs.font};` +
        `letter-spacing:${cs.letterSpacing};padding:${cs.padding};border:${cs.border};`;
      span.textContent = orig.value || orig.placeholder || " ";
      inp.replaceWith(span);
    });
    probe.appendChild(clone);
  }
  /* mounted inside .kb-page, not body: the board's --kb-* tokens (mono font,
     hairlines) are declared on that element, and a probe outside it would
     measure chips and row ids in the wrong typeface */
  const root = table.closest(".kb-page");
  (root instanceof HTMLElement ? root : document.body).appendChild(probe);
  try {
    for (let i = 0; i < cols.length; i += 1) {
      let w = 0;
      for (const row of probe.rows) {
        const cell = row.cells[i];
        if (cell) w = Math.max(w, cell.getBoundingClientRect().width);
      }
      if (w > 0) out[cols[i].code] = Math.ceil(w);
    }
  } finally {
    probe.remove();
  }
  return out;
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
  /* positioning context for the drag insertion line (.kb-tab-drop-line is
     absolute; without this it anchors to .kb-ribbon and lands ~100px left) */
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 1px;
  padding: 1px;
  border: 1px solid var(--kb-hair-strong);
  border-radius: 6px;
  background: var(--kb-panel-2);
  flex-wrap: nowrap;
  min-width: 0;
  position: relative;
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
/* view-tab drag: the lifted tab and the 2px insertion slot in the strip */
.kb-tab.kb-tab-dragging {
  cursor: grabbing;
  transform: scale(1.03);
  box-shadow: 0 9px 20px -10px rgba(14, 42, 70, 0.5),
    0 0 0 1px rgba(14, 165, 233, 0.35);
  position: relative;
  z-index: 8;
}
.kb-tab-drop-line {
  position: absolute;
  top: 2px;
  bottom: 2px;
  width: 2px;
  border-radius: 2px;
  background: var(--kb-ice);
  box-shadow: 0 0 8px rgba(14, 165, 233, 0.55);
  pointer-events: none;
  z-index: 6;
  transform: translateX(-1px);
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

/* the shared menu sheet: flat glacier plate, one radius, no gradient, no blur.
   Deliberately shared: the view menu, the add-view chooser, the card Move
   menu and the fields picker all inherit it. */
.kb-menu,
.kb-menu--right {
  position: absolute;
  top: calc(100% + 7px);
  z-index: 70;
  min-width: 196px;
  padding: 5px;
  border: 1px solid var(--kb-hair-strong);
  border-radius: 12px;
  background: var(--kb-panel);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05),
    0 18px 38px -20px rgba(15, 23, 42, 0.34);
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.kb-menu { left: 0; }
.kb-menu--right { right: 0; }
/* card-face Move menu flipped above the button when the lane body has no room
   below it (placement measured from live rects, see the layout effect).
   Only the anchor edge moves — the sheet's surface is untouched. */
.kb-menu.kb-menu--up {
  top: auto;
  bottom: calc(100% + 7px);
}
.kb-menu button {
  appearance: none;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 30px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--kb-ink-2);
  font-family: var(--kb-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.08em;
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
.kb-menu-divider {
  height: 1px;
  margin: 4px 6px;
  background: var(--kb-hair-soft);
}
.kb-menu button.kb-menu-danger { color: var(--kb-rose); }
.kb-menu button.kb-menu-danger::before { display: none; }
.kb-menu button.kb-menu-danger svg {
  flex: none;
  width: 14px;
  height: 14px;
  stroke: currentColor;
  fill: none;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.kb-menu button:hover,
.kb-menu button:focus-visible {
  border-color: rgba(14, 165, 233, 0.3);
  background: rgba(14, 165, 233, 0.1);
  color: var(--kb-ice-deep);
}
.kb-menu button.kb-menu-danger:hover,
.kb-menu button.kb-menu-danger:focus-visible {
  border-color: rgba(244, 63, 94, 0.38);
  background: rgba(244, 63, 94, 0.08);
  color: var(--kb-rose);
}
.kb-menu-note {
  padding: 6px 8px 7px;
  font-family: var(--kb-mono);
  font-size: 9.5px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--kb-ink-3);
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
.kb-tbtn-wide {
  width: auto;
  padding: 0 10px;
  gap: 6px;
  grid-auto-flow: column;
}
.kb-tbtn-wide span {
  font-family: var(--kb-mono);
  font-size: 10px;
  letter-spacing: 0.05em;
  text-transform: uppercase;
}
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
.kb-split-wrap {
  position: relative;
  display: inline-flex;
  flex: none;
}
.kb-split-caret {
  appearance: none;
  width: 26px;
  flex: none;
  border: none;
  border-left: 1px solid rgba(14, 165, 233, 0.45);
  background: transparent;
  color: var(--kb-ice-deep);
  cursor: pointer;
  display: grid;
  place-items: center;
  transition: background 0.16s ease;
}
.kb-split-caret svg {
  width: 11px;
  height: 11px;
  stroke: currentColor;
  fill: none;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.kb-split-caret:hover {
  background: rgba(14, 165, 233, 0.1);
}
.kb-split-caret[aria-expanded="true"] {
  background: rgba(14, 165, 233, 0.18);
}
.kb-split-caret:focus-visible {
  outline: 2px solid var(--kb-ice);
  outline-offset: -2px;
}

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
/* ---------- move menu: stacking ----------
   A card is an unranked sibling inside .kb-col-body, so it painted in DOM
   order: the Move menu of card N (z-index 70, but inside card N's own painting
   context) sat UNDER cards N+1..N+n of the same lane. Ranking the owning card
   above its siblings — and, mirroring .kb-col:has(.kb-state-ed) above, lifting
   that one lane above its neighbours — puts the open sheet on top of every
   card in the lane without touching the menu's own z-index. The class is
   applied from moveMenuCardId, so closing the menu drops the rank with it. */
.kb-card.is-menu-open { z-index: 30; }
.kb-col:has(.kb-card.is-menu-open) { z-index: 20; }

.kb-card-top {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  /* reserve the top-right corner so the absolutely pinned task code never
     overlaps a chip; chips wrap beneath/left of it */
  padding-right: 60px;
  max-width: 100%;
  /* the pinned .kb-id-tag is out of flow, so a card with no chips would
     collapse this row to 0px and the title's first line would start ABOVE
     the tag's bottom border (F43B: title glyphs painting over the chip).
     The row is the chip row — it always reserves at least the tag's own
     height, so the title begins structurally below it on every card. */
  min-height: 16px;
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
   .kb-card), so any number of chips can wrap without pushing it down a row.
   line-height pins its box at 14px so .kb-card-top's min-height reservation
   is guaranteed to cover it — no inherited line-height can make the tag
   taller than the row that reserves space for it. */
.kb-id-tag {
  position: absolute;
  top: 10px;
  right: 11px;
  flex: none;
  font-family: var(--kb-mono);
  font-size: 8px;
  line-height: 1.25;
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

/* ---------- unread ----------
   An unread card is one the signed-in person has not opened since it last
   changed. It gets no card-level cue: the unread signal is the coloured
   unread-comment pill in the move row. The is-unread class stays on the
   article because the table view keys off the same flag.
   ------------------------------------------------------------------------ */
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
  flex-wrap: nowrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
  border-top: 1px solid var(--kb-hair-soft);
  padding-top: 7px;
}
/* unread-comment count on the card face — display-only pill, left of the move
   row. Tinted from the board's sky/ice tokens so it reads as "new". */
.kb-comment-pill {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 6px;
  border: 1px solid color-mix(in srgb, var(--kb-ice) 40%, transparent);
  border-radius: 4px;
  background: color-mix(in srgb, var(--kb-ice-bright) 16%, var(--kb-panel));
  color: var(--kb-ice-deep);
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
  position: relative;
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
/* the visible pill stays ~16px tall; the transparent plate grows the hit box
   to a measured 47 x 28 so the Move control clears 28 x 28 on desktop without
   adding height to every card (the foot row stays 27px). The plate stays
   inside the card's 10px bottom and 11px right padding, so it never reaches
   the card edge or the next card in the lane. */
.kb-move-btn::after {
  content: "";
  position: absolute;
  inset: -7px -4px;
  border-radius: 6px;
}
/* comment counts on the card face: the total first (hollow bubble, quiet),
   then the existing unread pill (solid bubble, ice). Display-only, so the
   cluster is neither a hit target nor a tab stop — a press falls through to
   the card surface and opens the peek like any other foot-row space. */
.kb-card-counts {
  flex: 0 1 auto;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  overflow: hidden;
  pointer-events: none;
}
.kb-count-pill {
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
  font-variant-numeric: tabular-nums;
}
.kb-count-pill svg {
  width: 10px;
  height: 10px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linejoin: round;
  stroke-linecap: round;
}
/* nothing to count: the numeral keeps its ink so it stays AA (4.83:1 on the
   card), only the chip container dissolves — a board of thirty outlined "0"
   pills would tile the deck badly. */
.kb-count-pill.is-empty {
  border-color: transparent;
  background: transparent;
}
/* scoped to the card face: the Move control sits at the right end of the foot
   row by the auto margin, which keeps it in normal flow and leaves
   .kb-fields-wrap as the popover's containing block. The toolbar's own
   .kb-fields-wrap (and its popovers) are untouched. */
.kb-card-move .kb-fields-wrap {
  margin-left: auto;
  flex: none;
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
.kb-sheet-tools {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}
.kb-sheet-hd h3 {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--kb-ink-2);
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
  /* Fixed layout (stage 30b): column widths come from the <colgroup>, so the
     owner's drag can set explicit px without the browser re-flowing content
     over them. The colgroup carries each visible column's width, floored at
     its intrinsic minimum, so nothing clips — and when the sum exceeds the
     sheet the table simply scrolls horizontally in its own box (it always
     did); the approved 40% Task / 14% Assigned shares land exactly, at the
     cost of that scroll, rather than squeezing every secondary column into
     a clipped sliver. */
  table-layout: fixed;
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
/* stage 30b: the resize grab strip on every header cell's right boundary.
   Invisible until the header is hovered, --kb-ice while dragging; the last
   column's strip still works (it just moves the column alone). Kept inside
   the cell so the header never reports scroll overflow of its own. */
.kb-col-resize {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 8px;
  cursor: col-resize;
  touch-action: none;
  z-index: 1;
  background: transparent;
  transition: background 0.14s ease;
}
.kb-table thead:hover .kb-col-resize {
  background: linear-gradient(
    to right,
    transparent 3px,
    var(--kb-hair-strong) 3px,
    var(--kb-hair-strong) 4px,
    transparent 4px
  );
}
.kb-table thead .kb-col-resize:hover,
.kb-col-resize:focus-visible {
  outline: none;
  background: rgba(14, 165, 233, 0.35);
}
.kb-col-resize.is-resizing { background: var(--kb-ice) !important; }
.kb-fields-wrap { position: relative; display: inline-flex; }
.kb-fields-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 9px;
  border: 1px solid var(--kb-hair-strong);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.75);
  color: var(--kb-ink-2);
  font-family: var(--kb-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  cursor: pointer;
  transition: border-color 0.14s ease, color 0.14s ease;
}
.kb-fields-btn:hover,
.kb-fields-btn:focus-visible {
  outline: none;
  border-color: rgba(14, 165, 233, 0.55);
  color: var(--kb-ice-deep);
}
.kb-fields-count { color: var(--kb-ink-4); }
.kb-fields-menu {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  left: auto;
  min-width: 208px;
  padding: 5px;
  z-index: 30;
}
/* the fields rows replace the generic coloured square with a real checkbox */
.kb-menu button.kb-fields-row::before { content: none; }
.kb-fields-tick {
  flex: none;
  width: 13px;
  height: 13px;
  display: grid;
  place-items: center;
  border: 1px solid var(--kb-hair-strong);
  border-radius: 3px;
  background: var(--kb-panel);
  color: #ffffff;
}
.kb-fields-tick svg { display: block; }
.kb-fields-row[aria-checked="true"] .kb-fields-tick {
  border-color: var(--frost-ice);
  background: var(--frost-ice);
}
.kb-fields-row[aria-checked="false"] { color: var(--kb-ink-3); }
.kb-fields-row[aria-checked="false"] .kb-fields-tick { border-style: dotted; }
.kb-fields-row.is-locked {
  cursor: default;
  color: var(--kb-ink-3);
}
.kb-fields-row.is-locked .kb-fields-tick {
  border-color: var(--frost-teal);
  background: var(--frost-teal);
}
.kb-fields-row.is-locked:hover {
  border-color: transparent;
  background: transparent;
  color: var(--kb-ink-3);
}
.kb-fields-lock {
  margin-left: auto;
  font-family: var(--kb-mono);
  font-size: 9px;
  letter-spacing: 0.08em;
  color: var(--kb-ink-3);
}
.kb-menu button.kb-fields-row--action { color: var(--kb-ice-deep); }
.kb-fields-tick--none {
  border-color: transparent;
  background: transparent;
}
.kb-menu button.kb-fields-row--action:hover {
  border-color: rgba(14, 165, 233, 0.3);
  background: var(--frost-ice-wash);
}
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
  width: 100%;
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
/* Fixed layout: the colgroup owns every column's width now, so the interim
   content min-widths (task 280, rowid, date, ss, actions) are gone — they
   would fight the explicit widths and re-introduce clipping. Inputs and
   triggers stretch to the cell instead. */
.kb-table td, .kb-table th { overflow-wrap: anywhere; }

/* blocked rows: amber rail + warm wash, the hover lift is preserved */
.kb-table tbody tr.kb-row--blocked td { background: #fffdf6; }
.kb-table tbody tr.kb-row--blocked td:first-child { box-shadow: inset 2px 0 0 var(--kb-amber); }
.kb-table tbody tr.kb-row--blocked:hover td { background: #fdf7ea; }
.kb-rowid-block { margin-left: 6px; font-size: 7.5px; padding: 1px 4px; }

/* date cells: the DatePicker chip reads as a quiet cell until hovered, and an
   empty value renders as the muted "Not set" tag instead of a dead input */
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
.kb-table .kb-cell-ss .ss-trigger,
.kb-table .kb-cell-date .dp-trigger {
  min-height: 30px;
  padding: 4px 8px;
  border-color: transparent;
  border-radius: 6px;
  background: transparent;
  box-shadow: none;
  font-size: 12px;
  overflow: hidden;
}
/* long assignee names / date strings must ellipsis inside their cell, never
   widen it (the no-clipping acceptance test measures scrollWidth per cell) */
.kb-table .kb-cell-ss .ss-value,
.kb-table .kb-cell-ss .ss-chips,
.kb-table .kb-cell-date .dp-value,
.kb-table .kb-cell-date .dp-notset {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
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
.kb-toast--action {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}
.kb-toast-action {
  appearance: none;
  padding: 3px 9px;
  border: 1px solid rgba(14, 165, 233, 0.4);
  border-radius: 999px;
  background: rgba(14, 165, 233, 0.1);
  color: var(--kb-ice-deep);
  font-family: inherit;
  font-size: inherit;
  font-weight: 600;
  letter-spacing: inherit;
  text-transform: inherit;
  cursor: pointer;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.kb-toast-action:hover,
.kb-toast-action:focus-visible {
  border-color: var(--kb-ice);
  background: rgba(14, 165, 233, 0.18);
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
/* the popover's Esc affordance: a small mono button in the head's corner */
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
/* the PRIORITY-levels popover pins itself under its ribbon button (the JS
   placer above writes its fixed top/left from the button's rect) */
.kb-popover--prio {
  position: fixed;
  top: 0;
  left: 0;
  z-index: 46;
  width: 300px;
  min-width: 0;
  padding: 0;
  gap: 0;
  border: 1px solid var(--kb-hair-strong);
  border-radius: 12px;
  background: var(--kb-panel);
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.05),
    0 22px 44px -22px rgba(15, 23, 42, 0.36);
  backdrop-filter: none;
  -webkit-backdrop-filter: none;
}
.kb-popover--prio .kb-popover-head {
  padding: 10px 12px;
  border-bottom: 1px solid var(--kb-hair-soft);
}
.kb-popover--prio .kb-popover-title {
  font-size: 10px;
  letter-spacing: 0.14em;
  color: var(--frost-steel);
}
/* identical metrics to the sheet's close */
.kb-popover--prio .kb-popover-close {
  height: 30px;
  min-width: 30px;
  padding: 0 8px;
  border: 1px solid var(--kb-hair-strong);
  border-radius: 6px;
  background: var(--kb-panel-2);
  color: var(--kb-ink-3);
  font-family: var(--kb-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}
.kb-popover--prio .kb-popover-close:hover {
  border-color: rgba(14, 165, 233, 0.45);
  color: var(--kb-ice-deep);
  background: var(--frost-ice-wash);
}
.kb-popover-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 2px;
}
.kb-popover--prio .kb-popover-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding: 8px 12px 10px;
  border-top: 1px solid var(--kb-hair-soft);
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
.kb-prio-note {
  margin: 0;
  padding: 8px 12px 6px;
  font-family: var(--kb-mono);
  font-size: 9.5px;
  font-weight: 500;
  letter-spacing: 0.02em;
  line-height: 1.45;
  text-transform: none;
  color: var(--kb-ink-3);
}
/* one row rhythm shared with the card peek's editor: a fixed leading
   swatch, one fluid label, a fixed weight cell, a fixed action track */
.kb-prio-row {
  display: grid;
  flex: none;
  flex-wrap: nowrap;
  align-items: center;
  gap: 6px;
  grid-template-columns: 20px minmax(0, 1fr) 52px auto;
  padding: 3px 12px;
}
/* the swatch IS the colour input: a native picker layered invisibly on top */
.kb-prio-swatch {
  position: relative;
  width: 20px;
  height: 20px;
  border-radius: 5px;
  border: 1px solid var(--kb-hair-strong);
  box-shadow: none;
  overflow: hidden;
  cursor: pointer;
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
.kb-prio-swatch:focus-within { box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.16); }
.kb-prio-label {
  height: 30px;
  min-height: 30px;
  min-width: 0;
  padding: 0 8px;
  border: 1px solid var(--kb-hair);
  border-radius: 6px;
  background: var(--kb-panel);
  color: var(--kb-ink);
  font-family: var(--frost-mono);
  font-size: 12.5px;
}
.kb-prio-value {
  width: 52px;
  height: 30px;
  min-height: 30px;
  padding: 0 4px;
  border: 1px solid var(--kb-hair);
  border-radius: 6px;
  background: var(--kb-panel);
  color: var(--kb-ink);
  font-family: var(--kb-mono);
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  text-align: center;
}
.kb-prio-label:focus,
.kb-prio-value:focus {
  outline: none;
  border-color: rgba(14, 165, 233, 0.7);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.14);
}
.kb-prio-value:disabled {
  background: var(--frost-panel-3);
  color: var(--frost-ink-3);
  border-color: var(--kb-hair);
  cursor: not-allowed;
}
.kb-prio-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-left: 0;
}
.kb-prio-btn {
  position: relative;
  appearance: none;
  width: 22px;
  height: 30px;
  padding: 0;
  display: grid;
  place-items: center;
  font-size: 0;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--kb-ink-3);
  line-height: 1;
  cursor: pointer;
  box-shadow: none;
}
.kb-prio-btn svg { display: block; }
/* a 40px hit area without eating the row's 6px gutter */
.kb-prio-btn::after { content: ""; position: absolute; inset: -5px -3px; }
.kb-prio-btn:hover:not(:disabled) {
  border-color: var(--kb-hair);
  color: var(--kb-ice-deep);
  background: var(--frost-ice-wash);
}
.kb-prio-btn:disabled { opacity: 0.3; cursor: default; }
.kb-prio-btn--x:hover:not(:disabled) {
  border-color: rgba(225, 29, 72, 0.3);
  color: var(--frost-rose);
  background: var(--frost-rose-wash);
}
.kb-prio-err {
  grid-column: 1 / -1;
  margin: 2px 0 0;
  font-family: var(--kb-mono);
  font-size: 9.5px;
  letter-spacing: 0.02em;
  text-transform: none;
  color: #be123c;
}
/* the footer's two controls: the flat preset chip and the ghost Reset */
.kb-popover--prio .kb-preset-btn {
  appearance: none;
  height: 24px;
  padding: 0 9px;
  border: 1px solid var(--kb-hair);
  border-radius: 6px;
  background: var(--kb-panel);
  color: var(--kb-ink-2);
  font-family: var(--kb-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  line-height: 1;
  cursor: pointer;
}
.kb-popover--prio .kb-preset-btn:hover:not(:disabled) {
  border-color: rgba(14, 165, 233, 0.45);
  color: var(--kb-ice-deep);
  background: var(--frost-ice-wash);
}
.kb-popover--prio .kb-preset-btn:disabled { opacity: 0.45; cursor: default; }
.kb-popover--prio .btn {
  height: 24px;
  min-height: 24px;
  padding: 0 12px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--kb-ink-3);
  box-shadow: none;
  font-family: var(--kb-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  line-height: 1;
}
.kb-popover--prio .btn:hover {
  color: var(--kb-ink);
  background: transparent;
  border-color: transparent;
}
.kb-popover--prio .btn:focus-visible {
  outline: 2px solid var(--frost-ice);
  outline-offset: 1px;
}
@media (max-width: 480px) {
  .kb-popover--prio { width: calc(100vw - 24px); max-width: 340px; min-width: 0; }
  .kb-prio-label,
  .kb-prio-value { height: 40px; min-height: 40px; font-size: 16px; }
  .kb-prio-btn { width: 30px; height: 40px; }
  .kb-prio-btn::after { inset: 0; }
  .kb-popover--prio .kb-preset-btn,
  .kb-popover--prio .btn { height: 40px; min-height: 40px; }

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
  /* the fields picker: clamped to the viewport, 40px touch rows */
  .kb-fields-menu { width: min(240px, calc(100vw - 24px)); min-width: 0; }
  .kb-fields-menu .kb-fields-row { min-height: 40px; }
  .kb-fields-menu .kb-fields-tick { width: 16px; height: 16px; }
  .fc-page.kb-page { padding: 16px 14px 22px; gap: 12px; }
  .kb-ribbon { padding: 8px 9px; gap: 8px; }
  .kb-search { order: 9; }
  /* three tiles, two per row: equal cells, no tile spanning both columns */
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
  .kb-split-caret { width: 38px; }
  .kb-split-menu button { min-height: 44px; }
  .kb-menu button { min-height: 44px; }
  /* the card face's Move control: the 44px box IS the target here, so the
     desktop hit plate is retired (inset: 0 adds no ring) and the label stays
     centred. Counts stay 9px and beside it. */
  .kb-move-btn { min-height: 44px; padding: 2px 12px; }
  .kb-move-btn::after { inset: 0; }
  /* filter / sort rules: attr + op share the first line at touch size, then the
     value and its remove control; every cell is the same 44px tall */
  /* attr + op own the first line, the value and its remove control the second */
  /* the value and its remove control share the second line */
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

/** The toast host accepts either plain text (the original API) or an action. */
type ToastMessage =
  | string
  | {
      text: string;
      actionLabel?: string;
      onAction?: () => void;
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
     page acted on — the same guard the removed WorkspacePage kept in
     appliedPageRef, so a param already honoured can never be re-applied over
     the user's own work. */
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
  /* The card the owner just closed. CardPeek owns its own history entry so
     that Back closes the dock instead of leaving the page — which means
     closing runs history.back(), landing on the very ?card= URL that opened
     it. The router re-resolves that param and the link probe would open the
     dock again, forever (close → back → same URL → reopen). Remembering the
     id here makes the probe ignore it until the owner opens something. */
  const closedCardRef = useRef<string | null>(null);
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
    } else if (closedCardRef.current && cardParamRef.current !== closedCardRef.current) {
      /* A different card was linked after the owner closed the last one:
         that is a fresh intent, never the reopen we are guarding against. */
      closedCardRef.current = null;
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
    /* The owner just closed this exact card. A dock's history.back() leaves
       this param behind, so honouring it would reopen the dock immediately
       after every close — drop it instead. */
    if (closedCardRef.current === wanted) {
      dropCardParam();
      return;
    }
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
  const filterBtnRef = useRef<HTMLButtonElement | null>(null);
  const sortBtnRef = useRef<HTMLButtonElement | null>(null);
  const prioBtnRef = useRef<HTMLButtonElement | null>(null);
  const prioSheetRef = useRef<HTMLDivElement | null>(null);
  const sheetOpenerRef = useRef<"filter" | "sort" | null>(null);
  const [addViewMenuOpen, setAddViewMenuOpen] = useState(false);
  const addViewMenuRef = useRef<HTMLDivElement | null>(null);
  const [splitMenuOpen, setSplitMenuOpen] = useState(false);
  const splitWrapRef = useRef<HTMLDivElement | null>(null);
  const splitCaretRef = useRef<HTMLButtonElement | null>(null);
  /* 27b mounts <RecurringTaskPopup/> where this flag is read. */
  const [recurOpen, setRecurOpen] = useState(false);
  /* the template manager, reachable from the toolbar and from an occurrence's
     RPT chip; focusId highlights the template the chip pointed at. */
  const [recurManagerOpen, setRecurManagerOpen] = useState(false);
  const [recurFocusId, setRecurFocusId] = useState<string | null>(null);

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
  /* ---------- stage 30b: the table's Fields picker and drag-to-resize */
  const [fieldsMenuOpen, setFieldsMenuOpen] = useState(false);
  const fieldsWrapRef = useRef<HTMLSpanElement | null>(null);
  const fieldsTriggerRef = useRef<HTMLButtonElement | null>(null);
  /* card-face Move menu: one open at a time, keyed by card id */
  const [moveMenuCardId, setMoveMenuCardId] = useState<string | null>(null);
  const moveMenuWrapRef = useRef<HTMLSpanElement | null>(null);
  const moveMenuRef = useRef<HTMLDivElement | null>(null);
  /** measured placement for the open Move sheet: `up` flips it above the
      button when the lane body has no room below, `left` is the horizontal
      offset (px, from the button wrap's left edge) that keeps the sheet inside
      the lane body — the body scrolls and clips, and its fixed-height deck must
      stay that way, so the sheet is placed inside it instead of unclipping. */
  const [moveMenuPlace, setMoveMenuPlace] = useState<{ up: boolean; left: number }>({
    up: false,
    left: 0,
  });
  useLayoutEffect(() => {
    if (!moveMenuCardId) {
      setMoveMenuPlace((prev) => (prev.up || prev.left ? { up: false, left: 0 } : prev));
      return;
    }
    const menu = moveMenuRef.current;
    const wrap = moveMenuWrapRef.current;
    if (!menu || !wrap) return;
    /* Measured against the lane body's padding box — that is the box the body
       clips at (overflow-y: auto also clips x), so keeping the sheet inside it
       is what "visible on every lane, first and last card" means in practice.
       Runs as a layout effect (before paint) and again on any scroll/resize
       while open, so the sheet tracks its button when the lane scrolls. */
    const place = () => {
      const m = menu.getBoundingClientRect();
      const w = wrap.getBoundingClientRect();
      const bodyEl = wrap.closest<HTMLElement>(".kb-col-body");
      const body = bodyEl?.getBoundingClientRect() ?? null;
      const gap = 7;
      /* a small breathing margin, but never more than the clip can spare:
         in a minimum-width lane the sheet is nearly as wide as the body */
      const slack = body ? body.width - m.width : window.innerWidth - m.width;
      const edge = Math.max(0, Math.min(6, slack / 2));
      const below = (body ? body.bottom : window.innerHeight) - w.bottom;
      const above = w.top - (body ? body.top : 0);
      const need = m.height + gap + edge;
      const up = below < need && above > below;
      const clipL = (body ? body.left : 0) + edge;
      const clipR = (body ? body.right : window.innerWidth) - edge;
      let left = 0; /* natural anchor: .kb-menu { left: 0 } on the wrap */
      if (w.left + left + m.width > clipR) left = clipR - m.width - w.left;
      if (w.left + left < clipL) left = clipL - w.left;
      const next = { up, left: Math.round(left) };
      setMoveMenuPlace((prev) =>
        prev.up === next.up && prev.left === next.left ? prev : next
      );
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [moveMenuCardId]);
  /** live px widths while a resize drag (or keyboard nudge burst) is in
      flight; committed to the view's config on pointer-up / debounce. */
  const [liveWidths, setLiveWidths] = useState<Record<string, number> | null>(null);
  /** the drag in progress: column code + start pointer x + start widths */
  const dragRef = useRef<{ code: string; startX: number; start: Record<string, number> } | null>(null);
  /** which handle currently shows the --kb-ice drag tint */
  const [draggingCode, setDraggingCode] = useState<string | null>(null);
  /** trailing debounce so a keyboard burst sends one PATCH, not sixteen */
  const widthSaveTimer = useRef<number | null>(null);
  /** the sheet the table scrolls in, so auto-fit widths can fill it exactly */
  const tableRef = useRef<HTMLTableElement | null>(null);
  /** content-measured default widths per code (auto-fit), null until the
      off-screen probe has run; only consulted while the owner has NOT
      dragged — stored widths always win, so a deliberate resize is safe */
  const [fitWidths, setFitWidths] = useState<Record<string, number> | null>(null);
  /** the sheet's inner width, so the defaults can fill it without the
      browser re-distributing col widths (which would drag handles away
      from the cursor mid-resize) */
  const [sheetWidth, setSheetWidth] = useState(0);
  /* liveWidths is a transient drag artefact of ONE view: a view switch
     (including the one the PATCH itself triggers) must drop it, or Inbox's
     in-flight drag would paint over Urgent's table until a reload */
  useEffect(() => {
    setLiveWidths(null);
    setDraggingCode(null);
    dragRef.current = null;
  }, [activeView?.id]);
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

  /* The priorities sheet pins itself to its toolbar button with FIXED
     viewport coordinates (a bare position:fixed with no top/left paints at
     the in-flow spot, which on a short window is below the fold and the
     button looks dead). Clamped on every edge: right-aligned to the button,
     flipped upwards when it would cross the bottom, never off-screen. Runs
     in a layout effect so it lands before the first paint. */
  useLayoutEffect(() => {
    if (popover !== "priority") return;
    const place = () => {
      const btn = prioBtnRef.current;
      const sheet = prioSheetRef.current;
      if (!btn || !sheet) return;
      const b = btn.getBoundingClientRect();
      const w = sheet.offsetWidth;
      const h = sheet.offsetHeight;
      const gap = 8;
      const edge = 8;
      let left = b.right - w;
      if (left < edge) left = edge;
      if (left + w > window.innerWidth - edge) {
        left = Math.max(edge, window.innerWidth - w - edge);
      }
      let top = b.bottom + gap;
      if (top + h > window.innerHeight - edge) top = b.top - h - gap; // open upwards
      if (top < edge) top = edge;
      sheet.style.left = `${Math.round(left)}px`;
      sheet.style.top = `${Math.round(top)}px`;
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [popover]);

  /* A portalled sheet cannot inherit focus from the ribbon, so the shared
     sheet component moves focus INTO itself on open (stage 22); this effect
     only carries focus back to the toolbar button that opened it on close. */
  useEffect(() => {
    if (popover === "filter" || popover === "sort") {
      sheetOpenerRef.current = popover;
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

  /* ---------- view tab reorder (pointer drag on desktop, Alt+arrows anywhere) - */
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const [dragViewId, setDragViewId] = useState<string | null>(null);
  const [dropLine, setDropLine] = useState<{ index: number; x: number } | null>(null);
  /** true once a press has moved far enough to count as a drag, so the click
   *  that follows pointerup must not also switch the tab. */
  const dragMovedRef = useRef(false);
  const dragStateRef = useRef<{
    id: string;
    pointerId: number;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);

  /* ---------- delete a saved view ---------- */
  const [deleteViewTarget, setDeleteViewTarget] = useState<BoardView | null>(null);

  /* ---------- spawned recurrence toast ---------- */
  const [toast, setToast] = useState<ToastMessage | null>(null);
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
    if (
      !addViewMenuOpen &&
      !viewMenuOpen &&
      !splitMenuOpen &&
      !fieldsMenuOpen &&
      !moveMenuCardId
    )
      return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (splitMenuOpen) splitCaretRef.current?.focus();
        if (fieldsMenuOpen) fieldsTriggerRef.current?.focus();
        setAddViewMenuOpen(false);
        setViewMenuOpen(false);
        setSplitMenuOpen(false);
        setFieldsMenuOpen(false);
        setMoveMenuCardId(null);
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
      if (splitWrapRef.current && !splitWrapRef.current.contains(target)) {
        setSplitMenuOpen(false);
      }
      if (fieldsWrapRef.current && !fieldsWrapRef.current.contains(target)) {
        setFieldsMenuOpen(false);
      }
      if (moveMenuWrapRef.current && !moveMenuWrapRef.current.contains(target)) {
        setMoveMenuCardId(null);
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [addViewMenuOpen, viewMenuOpen, splitMenuOpen, fieldsMenuOpen, moveMenuCardId]);

  /* An occurrence's RPT chip dispatches this instead of opening its own
     editor: repeat configuration lives in the template manager now. */
  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ templateId?: string }>).detail;
      setRecurFocusId(detail?.templateId ?? null);
      setRecurManagerOpen(true);
    };
    window.addEventListener("crescent:open-recurring", onOpen);
    return () => window.removeEventListener("crescent:open-recurring", onOpen);
  }, []);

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

  /* ---------- stage 30b: the active view's table, derived. Every column's
     identity, floor and approved share lives in TABLE_COLS; this view only
     decides which are visible and whether the owner has taken over widths. */

  const hiddenCols = useMemo(() => new Set(viewConfig.tableHidden ?? []), [viewConfig]);
  const visibleTableCols = useMemo(
    () => TABLE_COLS.filter((c) => !hiddenCols.has(c.code)),
    [hiddenCols]
  );
  /** renormalised default shares over the visible set (sum to 1) */
  const effectiveShares = useMemo(() => {
    const shareSum = visibleTableCols.reduce((s, c) => s + c.share, 0) || 1;
    return new Map(visibleTableCols.map((c) => [c.code, c.share / shareSum]));
  }, [visibleTableCols]);
  /** default px per column: the content-fit value from the auto-fit probe
      when it has run, else the approved share — each clamped to
      [floor, cap] so a long value cannot blow a column out. The set is
      then raised (never lowered, never past a cap while any headroom is
      left) to fill the sheet and never below the table's min-width, so the
      colgroup's px sum equals the table's used width: no browser
      re-distribution means the resize handle tracks the cursor exactly
      while dragging. */
  const defaultWidths = useMemo(() => {
    const t0 = tableDefaultWidth(visibleTableCols);
    const out: Record<string, number> = {};
    let sum = 0;
    for (const c of visibleTableCols) {
      const shareW = Math.round((effectiveShares.get(c.code) ?? 0) * t0);
      const base = fitWidths?.[c.code] ?? shareW;
      out[c.code] = Math.min(c.cap, Math.max(c.floor, base));
      sum += out[c.code];
    }
    const target = Math.max(sum, sheetWidth, TABLE_MIN_W);
    return sum < target ? fillWidths(visibleTableCols, out, target) : out;
  }, [visibleTableCols, effectiveShares, fitWidths, sheetWidth]);
  /** what actually renders: the owner's committed widths (falling back to
      defaults for codes they never touched), or live widths mid-drag */
  const renderWidths = useMemo(() => {
    const stored = viewConfig.tableWidths;
    if (!stored || Object.keys(stored).length === 0) {
      return liveWidths ?? defaultWidths;
    }
    const out: Record<string, number> = {};
    for (const c of visibleTableCols) {
      const w = liveWidths?.[c.code] ?? stored[c.code] ?? defaultWidths[c.code];
      /* ONLY the floor applies here. The cap governs the fit-to-content
         DEFAULTS (see defaultWidths); a width the owner dragged is their
         choice and must survive. Clamping here pinned the dragged column at
         its cap while the neighbour kept shrinking, so dragging the task
         border resized Status instead. Legacy over-cap widths are cleared
         once by the migration effect below, not re-clamped on every render. */
      out[c.code] = Math.max(c.floor, w);
    }
    return out;
  }, [viewConfig.tableWidths, liveWidths, visibleTableCols, defaultWidths]);
  const tableTotal = visibleTableCols.reduce((s, c) => s + (renderWidths[c.code] ?? 0), 0);
  /** true once the owner has any custom width for this view */
  const hasCustomWidths =
    !!viewConfig.tableWidths && Object.keys(viewConfig.tableWidths).length > 0;

  /** Commit a width map (all visible codes) to THIS view's config. */
  function commitWidths(widths: Record<string, number>) {
    void saveConfig({ tableWidths: widths });
  }

  /** Trailing-debounced commit for keyboard bursts. */
  function scheduleWidthSave(widths: Record<string, number>) {
    if (widthSaveTimer.current !== null) window.clearTimeout(widthSaveTimer.current);
    widthSaveTimer.current = window.setTimeout(() => {
      widthSaveTimer.current = null;
      commitWidths(widths);
    }, 500);
  }

  /** One-time cleanup of widths saved before the fit-with-cap model existed.
      Those values were written by the old proportional defaults — the task
      column can sit at 1671px when its cap is 480 — so they are not the
      owner's choice and would silently defeat the new defaults. Drop them
      once, then flag the view: from then on `tableWidths` are the owner's
      own drags and are honoured verbatim (no cap is re-applied). */
  const widthMigrationDone = useRef(false);
  useEffect(() => {
    if (widthMigrationDone.current || !boardId || !activeView) return;
    if (viewConfig.tableWidthsV2) {
      widthMigrationDone.current = true;
      return;
    }
    const saved = viewConfig.tableWidths;
    if (!saved || Object.keys(saved).length === 0) return;
    widthMigrationDone.current = true;
    const overCap = Object.entries(saved).some(([code, w]) => {
      const def = TABLE_COLS.find((c) => c.code === code);
      return def ? w > def.cap : false;
    });
    void saveConfig(overCap ? { tableWidths: {}, tableWidthsV2: true } : { tableWidthsV2: true });
  }, [boardId, activeView, viewConfig.tableWidths, viewConfig.tableWidthsV2]);

  /** nudge the column at `index` by dx, moving its right neighbour the other
      way so the row total never jumps; both clamp at their floors (drag past
      a floor and the remainder is dropped). */
  function nudgeWidths(
    start: Record<string, number>,
    index: number,
    dx: number
  ): Record<string, number> {
    const cols = visibleTableCols;
    const next: Record<string, number> = { ...start };
    const col = cols[index];
    if (!col) return next;
    const neighbour = cols[index + 1];
    if (!neighbour) {
      next[col.code] = Math.max(col.floor, Math.round((start[col.code] ?? 0) + dx));
      return next;
    }
    const maxDelta = (start[neighbour.code] ?? 0) - neighbour.floor;
    const minDelta = col.floor - (start[col.code] ?? 0);
    const d = Math.min(Math.max(dx, minDelta), maxDelta);
    next[col.code] = Math.round((start[col.code] ?? 0) + d);
    next[neighbour.code] = Math.round((start[neighbour.code] ?? 0) - d);
    return next;
  }

  /** pointerdown on a resize handle: snapshot the current rendered widths
      (they are already px — share mode reads the same numbers), capture. */
  function startResize(e: React.PointerEvent<HTMLDivElement>, code: string) {
    e.preventDefault();
    dragRef.current = { code, startX: e.clientX, start: { ...renderWidths } };
    setDraggingCode(code);
    setLiveWidths({ ...renderWidths });
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function moveResize(e: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    const index = visibleTableCols.findIndex((c) => c.code === drag.code);
    if (index < 0) return;
    setLiveWidths(nudgeWidths(drag.start, index, e.clientX - drag.startX));
  }

  function endResize(e: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    setDraggingCode(null);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    /* read the final widths off the current render (liveWidths is what the
       colgroup is showing), then clear the drag state and commit */
    const finalWidths = { ...renderWidths };
    setLiveWidths(null);
    commitWidths(finalWidths);
  }

  /** double-click a handle → that column returns to its CONTENT-FIT default
      (the width the auto-fit probe gives it, clamped to floor/cap), not a
      slice of whatever total the owner had dragged to; the right neighbour
      absorbs the delta (left, if last). */
  function resetColumn(code: string) {
    if (!hasCustomWidths) return;
    const cols = visibleTableCols;
    const index = cols.findIndex((c) => c.code === code);
    if (index < 0) return;
    const start = { ...renderWidths };
    const col = cols[index];
    const target = Math.min(
      col.cap,
      Math.max(col.floor, defaultWidths[code] ?? col.intrinsic)
    );
    const delta = target - (start[code] ?? 0);
    if (delta === 0) return;
    const neighbour = cols[index + 1] ?? cols[index - 1];
    if (neighbour) {
      start[neighbour.code] = Math.max(
        neighbour.floor,
        (start[neighbour.code] ?? 0) - delta
      );
    }
    start[code] = target;
    commitWidths(start);
  }

  /** keyboard resize on a focused handle: 16px steps, 1px with Shift. */
  function resizeByKey(e: React.KeyboardEvent<HTMLDivElement>, code: string) {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const step = (e.shiftKey ? 1 : 16) * (e.key === "ArrowRight" ? 1 : -1);
    const index = visibleTableCols.findIndex((c) => c.code === code);
    if (index < 0) return;
    const next = nudgeWidths(renderWidths, index, step);
    setLiveWidths(next);
    scheduleWidthSave(next);
  }

  /** The Fields picker: toggle one field's visibility for THIS view, keeping
      the row filling the same total width — the remaining columns scale
      proportionally from their CURRENT widths (a drag survives a toggle), and
      a newly shown column enters at its approved share of the total. */
  function toggleField(code: string) {
    const nextHidden = new Set(hiddenCols);
    if (nextHidden.has(code)) nextHidden.delete(code);
    else nextHidden.add(code);
    const nextCols = TABLE_COLS.filter((c) => !nextHidden.has(c.code));
    const nextShareSum = nextCols.reduce((s, c) => s + c.share, 0) || 1;
    const total = tableTotal;
    /* keep the current total so hiding a column widens the rest instead of
       leaving a slot empty, and showing one squeezes them proportionally */
    const desired: Record<string, number> = {};
    for (const c of nextCols) {
      desired[c.code] =
        renderWidths[c.code] ??
        Math.max(c.floor, Math.round((c.share / nextShareSum) * total));
    }
    const widths = scaleWidths(nextCols, desired, total);
    void saveConfig({
      tableHidden: Array.from(nextHidden),
      tableWidths: widths,
    });
  }

  /** Reset columns: back to the content-fit defaults the auto-fit probe
      measured (each clamped to its floor/cap). Hidden fields are NOT reset —
      that is a separate decision. */
  function resetAllColumns() {
    void saveConfig({ tableWidths: {} });
  }

  /** The active board's lanes, in order. Empty until the board has loaded. */
  const statuses = useMemo<BoardStatus[]>(
    () => boards.find((b) => b.id === boardId)?.statuses ?? [],
    [boards, boardId]
  );

  const filtAttrs = useMemo<FiltAttr<WorkingCard>[]>(() => {
    /* Each attr supplies the engine's ONLY door into a card: `get` returns the
       raw value (the whole assignee list for `assigned`); the labelOf/weight
       helpers below translate STORED ids to what a person typed. `options`
       carries the rule editor's value choices, so the shared rule sheet never
       learns who statuses, agents or levels are. */
    /* one priority row per distinct WEIGHT (two levels may share one, and the
       rule matches by weight, so a duplicate is noise). A rule saved by an
       older build holds the raw index; `priorityRuleDraft` maps it to the
       weight that index now names. */
    const seenWeights = new Set<string>();
    const priorityOptions: { value: string; label: string }[] = [];
    for (const level of priorityLevels) {
      const value = String(level.value);
      if (seenWeights.has(value)) continue;
      seenWeights.add(value);
      priorityOptions.push({ value, label: `${level.label} · ${formatWeight(Number(value))}` });
    }
    const list: FiltAttr<WorkingCard>[] = [
      {
        code: "column",
        label: "Status",
        kind: "column",
        get: (c) => c.column,
        options: statuses.map((s) => ({ value: s.key, label: s.label })),
      },
      {
        code: "priority",
        label: "Priority",
        kind: "priority",
        get: (c) => c.priority,
        labelOf: (raw) => priorityLevelAt(priorityLevels, Number(raw))?.label ?? "None",
        weightOf: (raw) => priorityWeight(priorityLevels, raw),
        ruleWeightOf: (raw) => priorityRuleWeight(priorityLevels, raw),
        isNoneOf: (raw) => priorityLevelAt(priorityLevels, raw) === null,
        options: priorityOptions,
        optionValueOf: (raw) => priorityRuleDraft(priorityLevels, raw),
      },
      { code: "dueDate", label: "Due", kind: "date", cardKey: "dueDate", get: (c) => c.dueDate },
      {
        code: "remindAt",
        label: "Remind",
        kind: "datetime",
        cardKey: "remindAt",
        get: (c) => c.remindAt,
      },
      {
        code: "assignedTo",
        label: "Assigned",
        kind: "assigned",
        get: (c) => assigneesFor(c),
        options: [
          { value: "user", label: selfName },
          ...activeAgents.map((a) => ({ value: a.id, label: a.name })),
        ],
      },
      { code: "updatedAt", label: "Updated", kind: "datetime", get: (c) => c.updatedAt },
      /* per-user read state from the board payload; the same code is what the
         server filter understands, so a saved view survives any reload. */
      { code: "unread", label: "Unread", kind: "bool", get: (c) => c.unread === true },
    ];
    return list;
  }, [priorityLevels, statuses, activeAgents, selfName]);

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
    /* The lane position tie-break moved out of the engine to the call site:
       a table-kind view carries no position, and the cockpit queue passes its
       own tie-break. */
    return applySorts(searched, viewConfig.sorts ?? [], filtAttrs, (c) => c.position ?? 0);
  }, [cards, viewConfig, filtAttrs, searchTerm, assignedName, selfName, linkReveal]);

  /* Auto-fit: measure each column against the content it actually holds
     (off-screen auto-layout probe) BEFORE paint, so the first painted table
     already carries content-fit widths; any later card, filter or sort
     change re-measures. `visibleCards` is a dep only — its identity changes
     exactly when a title or row set changes. The sheet is observed too: the
     defaults fill it exactly, which is what keeps rendered widths equal to
     colgroup widths (see defaultWidths) so resize handles never drift. The
     probe only ever feeds the defaults — stored widths are never touched. */
  useLayoutEffect(() => {
    if (!tableMode) return;
    const table = tableRef.current;
    if (!table) return;
    void visibleCards;
    const sheet = table.closest(".kb-sheet-scroll");
    setFitWidths(measureFittedWidths(table, visibleTableCols));
    if (!(sheet instanceof HTMLElement)) return;
    setSheetWidth(sheet.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setSheetWidth(sheet.clientWidth));
    ro.observe(sheet);
    return () => ro.disconnect();
  }, [tableMode, visibleTableCols, visibleCards]);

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

  /* (the `statuses` memo itself now lives just above `filtAttrs` — the rule
     attrs need the lane list to carry the rule editor's value choices.) */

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
     All three tiles — open, due 48h and overdue — are computed over
     EVERY non-archived card on the board, never over `visibleCards`: the free
     text search and the active view's filters narrow what the lanes render,
     and a ticker that shrank with them would answer "how much work is there"
     with "what happens to be on screen". (A leftover `search` pref once read
     the board AND all three tiles as 0.) Archived cards are excluded — they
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
  }, [cards, closedKeys]);


  function openPopover(kind: "filter" | "sort" | "priority") {
    /* the levels popover edits live state, so it opens on whatever is stored
       and closes on esc — its first keystroke is what writes. The filter and
       sort SHEETS seed their own drafts when they mount (shared RuleSheets
       module, stage 22), so they only need the open flag. */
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
    /** stage 30b: per-view table column widths (px by code); `{}` clears */
    tableWidths?: Record<string, number>;
    /** stage 30b: column codes this view hides (the Fields picker) */
    tableHidden?: string[];
    /** set once the pre-cap widths have been cleared for this view */
    tableWidthsV2?: boolean;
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
      /* carry the table presentation forward unless the caller replaces it;
         `{}` is a deliberate clear (back to approved shares) so only
         `undefined` falls back to what the view already has */
      tableWidths: next.tableWidths !== undefined ? next.tableWidths : viewConfig.tableWidths,
      tableHidden: next.tableHidden !== undefined ? next.tableHidden : viewConfig.tableHidden,
      tableWidthsV2: next.tableWidthsV2 !== undefined ? next.tableWidthsV2 : viewConfig.tableWidthsV2,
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

  /* ---------- the filter sheet's drafts live in the shared RuleSheets
     component (stage 22): this page only seeds them through `config` and
     persists what comes back. `humanRuleValue` below is passed in as the
     board's own formatter. */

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

  /* Declared after `humanRuleValue` on purpose: the toolbar chip renders the
     saved rules through that formatter, so it must not run before it exists. */
  const summaryChip = useMemo(
    () => configSummary(viewConfig, filtAttrs, humanRuleValue),
    [viewConfig, filtAttrs]
  );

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
    /* a deliberate open is never the reopen we are guarding against */
    closedCardRef.current = null;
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

  /* ---------- view tab reorder + delete ---------- */

  function showToast(message: ToastMessage, ms = 4200) {
    setToast(message);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), ms);
  }

  function clearToast() {
    setToast(null);
    if (toastTimer.current !== null) {
      window.clearTimeout(toastTimer.current);
      toastTimer.current = null;
    }
  }

  /** Optimistically reorder, then persist the full id list; roll back on failure. */
  async function persistViewOrder(next: BoardView[]) {
    if (!boardId) return;
    const previous = views;
    setViews(next);
    try {
      await api<{ views?: BoardView[] }>(`/api/user/boards/${boardId}/views/reorder`, {
        method: "POST",
        body: JSON.stringify({ order: next.map((v) => v.id) }),
      });
    } catch {
      setViews(previous);
      showToast("Failed to reorder views");
    }
  }

  /** Drop `viewId` into an insertion slot (a gap index in the current strip). */
  function moveViewToSlot(viewId: string, slot: number) {
    const from = views.findIndex((v) => v.id === viewId);
    if (from < 0) return;
    let to = slot;
    if (to > from) to -= 1;
    if (to < 0) to = 0;
    if (to >= views.length) to = views.length - 1;
    if (to === from) return;
    const next = [...views];
    const [row] = next.splice(from, 1);
    next.splice(to, 0, row);
    void persistViewOrder(next);
  }

  /** Alt+ArrowLeft/Right: move one slot using the same optimistic path. */
  function moveViewByStep(viewId: string, step: -1 | 1) {
    const from = views.findIndex((v) => v.id === viewId);
    const to = from + step;
    if (from < 0 || to < 0 || to >= views.length) return;
    const next = [...views];
    const [row] = next.splice(from, 1);
    next.splice(to, 0, row);
    void persistViewOrder(next);
  }

  /**
   * Desktop-only drag: a fine pointer, a real mouse and a viewport wider than
   * the 760px mobile breakpoint. Touch and the inline rename field never start
   * a drag.
   */
  function desktopDragAllowed(e: ReactPointerEvent<HTMLButtonElement>): boolean {
    if (e.pointerType !== "mouse" || e.button !== 0) return false;
    if (renamingViewId) return false;
    if (typeof window === "undefined") return false;
    return window.matchMedia("(pointer: fine)").matches && window.innerWidth > 760;
  }

  /** Which gap the pointer is over, plus the line's x offset inside the strip. */
  function dropSlotAt(clientX: number): { index: number; x: number } | null {
    const strip = tabsRef.current;
    if (!strip) return null;
    const stripRect = strip.getBoundingClientRect();
    const tabs = Array.from(strip.querySelectorAll<HTMLElement>(".kb-tab"));
    if (!tabs.length) return null;
    let index = tabs.length;
    for (let i = 0; i < tabs.length; i += 1) {
      const rect = tabs[i].getBoundingClientRect();
      if (clientX < rect.left + rect.width / 2) {
        index = i;
        break;
      }
    }
    const rect =
      index >= tabs.length
        ? tabs[tabs.length - 1].getBoundingClientRect()
        : tabs[index].getBoundingClientRect();
    const x = (index >= tabs.length ? rect.right : rect.left) - stripRect.left;
    return { index, x };
  }

  function onTabPointerDown(e: ReactPointerEvent<HTMLButtonElement>, view: BoardView) {
    if (!desktopDragAllowed(e)) return;
    dragMovedRef.current = false;
    dragStateRef.current = {
      id: view.id,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* capture is a nicety; the button still receives move/up without it */
    }
  }

  function onTabPointerMove(e: ReactPointerEvent<HTMLButtonElement>) {
    const st = dragStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    if (!st.moved) {
      if (Math.abs(e.clientX - st.startX) <= 4) return;
      st.moved = true;
      dragMovedRef.current = true;
      setDragViewId(st.id);
    }
    e.preventDefault();
    const slot = dropSlotAt(e.clientX);
    if (slot) setDropLine(slot);
  }

  function onTabPointerUp(e: ReactPointerEvent<HTMLButtonElement>) {
    const st = dragStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    dragStateRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* already released */
    }
    if (!st.moved) return;
    const slot = dropSlotAt(e.clientX);
    setDragViewId(null);
    setDropLine(null);
    if (slot) moveViewToSlot(st.id, slot.index);
  }

  function onTabPointerCancel(e: ReactPointerEvent<HTMLButtonElement>) {
    const st = dragStateRef.current;
    if (!st || st.pointerId !== e.pointerId) return;
    dragStateRef.current = null;
    dragMovedRef.current = false;
    setDragViewId(null);
    setDropLine(null);
  }

  async function confirmDeleteView() {
    const target = deleteViewTarget;
    if (!target || !boardId) return;
    const index = views.findIndex((v) => v.id === target.id);
    const snapshot: BoardView = { ...target };
    setDeleteViewTarget(null);
    try {
      await api(`/api/user/views/${target.id}`, { method: "DELETE" });
      const remaining = views.filter((v) => v.id !== target.id);
      /* nearest remaining tab: the previous index, otherwise the first one */
      const fallback = remaining[index - 1] ?? remaining[0] ?? null;
      setViews(remaining);
      if (fallback) setActiveViewId(fallback.id);
      await loadBoard(boardId);
      showToast(
        {
          text: `View "${snapshot.name}" deleted`,
          actionLabel: "Undo",
          onAction: () => void undoDeleteView(snapshot, index),
        },
        6000
      );
    } catch {
      showToast("Failed to delete view");
    }
  }

  async function undoDeleteView(snapshot: BoardView, index: number) {
    if (!boardId) return;
    try {
      const created = await api<{ view: BoardView }>(
        `/api/user/boards/${boardId}/views`,
        {
          method: "POST",
          body: JSON.stringify({
            name: snapshot.name,
            viewType: snapshot.viewType,
            kind: snapshot.kind,
          }),
        }
      );
      const newId = created.view.id;
      /* POST strips config and position, so restore both with a PATCH. The
         recreated view gets a NEW id — there is no server-side restore route. */
      const patched = await api<{ view?: BoardView }>(`/api/user/views/${newId}`, {
        method: "PATCH",
        body: JSON.stringify({
          config: snapshot.config ?? {},
          position: snapshot.position ?? index + 1,
        }),
      });
      const restored: BoardView = {
        ...snapshot,
        ...created.view,
        ...(patched.view ?? {}),
        id: newId,
      };
      setViews((prev) => {
        const next = [...prev];
        const at = Math.min(Math.max(index, 0), next.length);
        next.splice(at, 0, restored);
        return next;
      });
      setActiveViewId(newId);
      clearToast();
    } catch {
      showToast("Failed to restore view");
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

          <div className="kb-tabs" role="group" aria-label="Board views" ref={tabsRef}>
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
                      className={`kb-tab${dragViewId === view.id ? " kb-tab-dragging" : ""}`}
                      aria-pressed={isActive}
                      title={`${view.name} · ${kind} view — double-click to rename`}
                      onPointerDown={(e) => onTabPointerDown(e, view)}
                      onPointerMove={onTabPointerMove}
                      onPointerUp={onTabPointerUp}
                      onPointerCancel={onTabPointerCancel}
                      onClick={() => {
                        /* a real drag already moved the tab; never also switch */
                        if (dragMovedRef.current) {
                          dragMovedRef.current = false;
                          return;
                        }
                        setActiveViewId(view.id);
                      }}
                      onDoubleClick={() => {
                        setActiveViewId(view.id);
                        startRename(view);
                      }}
                      onKeyDown={(e) => {
                        if (!e.altKey) return;
                        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                        e.preventDefault();
                        moveViewByStep(view.id, e.key === "ArrowLeft" ? -1 : 1);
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
                        {(() => {
                          const hidden =
                            ((view.config as ViewConfigBag | undefined)?.tableHidden ?? [])
                              .length;
                          return hidden > 0 ? ` · ${hidden} field${hidden === 1 ? "" : "s"} hidden` : "";
                        })()}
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
                      {views.length > 1 && (
                        <>
                          <span className="kb-menu-divider" aria-hidden="true" />
                          <button
                            type="button"
                            role="menuitem"
                            className="kb-menu-danger"
                            onClick={() => {
                              setViewMenuOpen(false);
                              setDeleteViewTarget(view);
                            }}
                          >
                            <svg viewBox="0 0 24 24" aria-hidden="true">
                              <path d="M4 7h16M9 7V4.5h6V7M6.5 7l.9 12.1a1.5 1.5 0 0 0 1.5 1.4h6.2a1.5 1.5 0 0 0 1.5-1.4L17.5 7" />
                              <path d="M10 11v6M14 11v6" />
                            </svg>
                            Delete view
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </span>
              );
            })}

            {dropLine && (
              <span
                className="kb-tab-drop-line"
                style={{ left: dropLine.x }}
                aria-hidden="true"
              />
            )}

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
                ref={prioBtnRef}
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
                </div>
          <span className="kb-fields-wrap" ref={fieldsWrapRef}>
                                                  <button
                                type="button"
                                ref={fieldsTriggerRef}
                                className={`kb-tbtn${fieldsMenuOpen ? " kb-open" : ""}`}
                                aria-haspopup="menu"
                                aria-expanded={fieldsMenuOpen}
                                onClick={() => setFieldsMenuOpen((open) => !open)}
                                title={
                                  hiddenCols.size > 0
                                    ? `Fields · ${hiddenCols.size} field${hiddenCols.size === 1 ? "" : "s"} hidden`
                                    : "Fields"
                                }
                                aria-label="Fields"
                              >
                                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                  <rect x="3" y="4" width="18" height="16" rx="2" />
                                  <path d="M3 9h18" />
                                  <path d="M9 4v16M15 4v16" />
                                </svg>
                                {hiddenCols.size > 0 && (
                                  <span className="kb-tbtn-count" aria-hidden="true">
                                    {hiddenCols.size}
                                  </span>
                                )}
                              </button>
                              {fieldsMenuOpen && (
                                <div
                                  className="kb-menu kb-fields-menu"
                                  role="menu"
                                  aria-label="Table fields"
                                  onKeyDown={(e) => {
                                    if (e.key === "Escape") {
                                      e.stopPropagation();
                                      setFieldsMenuOpen(false);
                                      fieldsTriggerRef.current?.focus();
                                    }
                                  }}
                                >
                                  <span className="kb-menu-note">
                                    {hiddenCols.size > 0
                                      ? `${hiddenCols.size} field${hiddenCols.size === 1 ? "" : "s"} hidden`
                                      : "All fields shown"}
                                  </span>
                                  <button
                                    type="button"
                                    role="menuitemcheckbox"
                                    aria-checked="true"
                                    aria-disabled="true"
                                    className="kb-fields-row is-locked"
                                    tabIndex={-1}
                                  >
                                    <span className="kb-fields-tick" aria-hidden="true">
                                      <svg
                                        width="9"
                                        height="9"
                                        viewBox="0 0 12 12"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="1.8"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                      >
                                        <path d="M2.5 6.5l2.5 2.5 4.5-5" />
                                      </svg>
                                    </span>
                                    Task
                                    <span className="kb-fields-lock">always on</span>
                                  </button>
                                  {TABLE_COLS.filter((c) => TABLE_HIDEABLE.has(c.code)).map((c) => (
                                    <button
                                      key={c.code}
                                      type="button"
                                      role="menuitemcheckbox"
                                      aria-checked={!hiddenCols.has(c.code)}
                                      className="kb-fields-row"
                                      onClick={() => toggleField(c.code)}
                                    >
                                      <span className="kb-fields-tick" aria-hidden="true">
                                        {!hiddenCols.has(c.code) && (
                                          <svg
                                            width="9"
                                            height="9"
                                            viewBox="0 0 12 12"
                                            fill="none"
                                            stroke="currentColor"
                                            strokeWidth="1.8"
                                            strokeLinecap="round"
                                            strokeLinejoin="round"
                                          >
                                            <path d="M2.5 6.5l2.5 2.5 4.5-5" />
                                          </svg>
                                        )}
                                      </span>
                                      {c.label}
                                    </button>
                                  ))}
                                  {/* Tags is not a table column: it lives only on
                                      the card face, so it is offered as its own row
                                      rather than pushed into TABLE_COLS (a phantom
                                      colgroup entry would wreck the table's layout
                                      and width maths). Same code, same hiddenCols
                                      set, same save path. */}
                                  <button
                                    type="button"
                                    role="menuitemcheckbox"
                                    aria-checked={!hiddenCols.has("tags")}
                                    className="kb-fields-row"
                                    onClick={() => toggleField("tags")}
                                  >
                                    <span className="kb-fields-tick" aria-hidden="true">
                                      {!hiddenCols.has("tags") && (
                                        <svg
                                          width="9"
                                          height="9"
                                          viewBox="0 0 12 12"
                                          fill="none"
                                          stroke="currentColor"
                                          strokeWidth="1.8"
                                          strokeLinecap="round"
                                          strokeLinejoin="round"
                                        >
                                          <path d="M2.5 6.5l2.5 2.5 4.5-5" />
                                        </svg>
                                      )}
                                    </span>
                                    Tags
                                  </button>
                                  <span className="kb-menu-divider" aria-hidden="true" />
                                  <button
                                    type="button"
                                    role="menuitem"
                                    className="kb-fields-row kb-fields-row--action"
                                    onClick={() => {
                                      resetAllColumns();
                                      setFieldsMenuOpen(false);
                                      fieldsTriggerRef.current?.focus();
                                    }}
                                  >
                                    <span
                                      className="kb-fields-tick kb-fields-tick--none"
                                      aria-hidden="true"
                                    />
                                    Reset columns
                                  </button>
                                </div>
                              )}
                            </span>
{/* recurring templates: reachable here without opening any card */}
              <button
                type="button"
                className={`kb-tbtn${recurManagerOpen ? " kb-open" : ""}`}
                onClick={() => {
                  setRecurFocusId(null);
                  setRecurManagerOpen(true);
                }}
                aria-label="Recurring tasks"
                aria-expanded={recurManagerOpen}
                title="Recurring tasks · templates, schedules and pauses"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M17 2l4 4-4 4" />
                  <path d="M3 11V9a4 4 0 0 1 4-4h14" />
                  <path d="M7 22l-4-4 4-4" />
                  <path d="M21 13v2a4 4 0 0 1-4 4H3" />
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
              <FilterRulesSheet
                title={t("sheet.filterTitle")}
                config={viewConfig}
                attrs={filtAttrs}
                humanValue={humanRuleValue}
                onApply={(next) => void saveConfig(next)}
                onClear={() => void saveConfig({ clearFilters: true })}
                onClose={() => setPopover(null)}
              />
            )}
            {popover === "sort" && (
              <SortRulesSheet
                title={t("sheet.sortTitle")}
                sorts={viewConfig.sorts ?? []}
                attrs={filtAttrs}
                onApply={(sorts) => void saveConfig({ sorts })}
                onClear={() => void saveConfig({ sorts: [] })}
                onClose={() => setPopover(null)}
              />
            )}
            {popover === "priority" && (
              <div
                ref={prioSheetRef}
                className="kb-popover kb-popover--prio"
                role="group"
                aria-label="Priority levels"
              >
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
                          className="kb-prio-btn"
                          aria-label={`Move ${labelText || "level"} down`}
                          disabled={isNone || index >= priorityLevels.length - 1}
                          onClick={() => movePriorityLevel(index, 1)}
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
                          className="kb-prio-btn kb-prio-btn--x"
                          aria-label={`Delete ${labelText || "level"}`}
                          disabled={!canDeletePriority(index)}
                          onClick={() => deletePriorityLevel(index)}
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

            <div className="kb-split-wrap" ref={splitWrapRef}>
              <div className="kb-split">
                <button
                  type="button"
                  className="kb-split-main"
                  onClick={() => openCreate(entryKey)}
                >
                  + Add task
                </button>
                <button
                  type="button"
                  className="kb-split-caret"
                  aria-haspopup="menu"
                  aria-expanded={splitMenuOpen}
                  aria-label={t("recur.caretAria")}
                  onClick={() => setSplitMenuOpen((open) => !open)}
                  ref={splitCaretRef}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M6 9l6 6 6-6" />
                  </svg>
                </button>
              </div>
              {splitMenuOpen && (
                <div className="kb-menu kb-split-menu" role="menu" aria-label={t("recur.menuAria")}>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setSplitMenuOpen(false);
                      openCreate(entryKey);
                    }}
                  >
                    {t("recur.menuNew")}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setSplitMenuOpen(false);
                      setRecurOpen(true);
                    }}
                  >
                    {t("recur.menuRecurring")}
                  </button>
                </div>
              )}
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
                        }${card.blocked ? " is-blocked" : ""}${card.unread ? " is-unread" : ""}${
                          moveMenuCardId === card.id ? " is-menu-open" : ""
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
                          {/* The card face follows the field set of the view
                              currently on screen (stage 30b): a view that
                              hides Priority in its table hides the chip here
                              too — one decision, one consequence. */}
                          {!hiddenCols.has("priority") &&
                            (() => {
                              const level = priorityLevelAt(priorityLevels, card.priority);
                              return level ? <PriorityChip level={level} /> : null;
                            })()}
                          {!hiddenCols.has("due") && card.dueDate && (
                            <span
                              className={`kb-chip kb-chip--due${
                                isDueSoon(card) ? " is-soon" : ""
                              }`}
                            >
                              {formatDue(card.dueDate)}
                            </span>
                          )}
                          {!hiddenCols.has("remind") && card.remindAt && (
                            <span
                              className="kb-chip kb-chip--remind"
                              title={`Remind at ${timeFor(card.remindAt)}`}
                            >
                              REMIND {formatDue(card.remindAt)}
                            </span>
                          )}
                          {!hiddenCols.has("id") && (
                            <span className="kb-id-tag" title={`Card ${cardTag(card.id)}`}>
                              {cardTag(card.id)}
                            </span>
                          )}
                        </div>

                        <h3 className="kb-card-title">{card.title}</h3>

                        {!hiddenCols.has("description") && card.description && (
                          <p className="kb-card-desc">{card.description}</p>
                        )}

                        <div className="kb-card-meta">
                          {!hiddenCols.has("assigned") && (
                            <>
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
                            </>
                          )}
                          {/* one condition over both: the +N overflow goes with
                              the chips, never left behind as a bare counter */}
                          {!hiddenCols.has("tags") && (
                            <>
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
                            </>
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

                        <div className="kb-card-move">
                          {(() => {
                            const total = card.commentCount ?? 0;
                            const unread = card.unreadCommentCount ?? 0;
                            const n = (v: number) => (v > 99 ? "99+" : String(v));
                            return (
                              <span
                                className="kb-card-counts"
                                role="img"
                                aria-label={`${total} comment${
                                  total === 1 ? "" : "s"
                                }${unread > 0 ? `, ${unread} unread` : ""}`}
                              >
                                <span
                                  className={`kb-count-pill${
                                    total === 0 ? " is-empty" : ""
                                  }`}
                                  title={`${total} comment${total === 1 ? "" : "s"}`}
                                >
                                  <svg viewBox="0 0 16 16" aria-hidden="true">
                                    <path d="M3.2 3.6h9.6a1.4 1.4 0 0 1 1.4 1.4v4.8a1.4 1.4 0 0 1-1.4 1.4H7.4L4.6 13.6V11.2h-1.4a1.4 1.4 0 0 1-1.4-1.4V5a1.4 1.4 0 0 1 1.4-1.4Z" />
                                  </svg>
                                  {n(total)}
                                </span>
                                {unread > 0 && (
                                  <span
                                    className="kb-comment-pill"
                                    title={`${unread} unread comment${
                                      unread === 1 ? "" : "s"
                                    }`}
                                  >
                                    <svg viewBox="0 0 16 16" aria-hidden="true">
                                      <path d="M3.2 3.6h9.6a1.4 1.4 0 0 1 1.4 1.4v4.8a1.4 1.4 0 0 1-1.4 1.4H7.4L4.6 13.6V11.2h-1.4a1.4 1.4 0 0 1-1.4-1.4V5a1.4 1.4 0 0 1 1.4-1.4Z" />
                                    </svg>
                                    {n(unread)}
                                  </span>
                                )}
                              </span>
                            );
                          })()}
                          {lanes.some((l) => l.key !== card.column) && (
                            <span
                              className="kb-fields-wrap"
                              ref={moveMenuCardId === card.id ? moveMenuWrapRef : null}
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                className="kb-move-btn"
                                aria-haspopup="menu"
                                aria-expanded={moveMenuCardId === card.id}
                                onClick={() =>
                                  setMoveMenuCardId((open) =>
                                    open === card.id ? null : card.id
                                  )
                                }
                              >
                                Move
                              </button>
                              {moveMenuCardId === card.id && (
                                <div
                                  ref={moveMenuRef}
                                  className={`kb-menu${
                                    moveMenuPlace.up ? " kb-menu--up" : ""
                                  }`}
                                  style={
                                    moveMenuPlace.left
                                      ? { left: moveMenuPlace.left }
                                      : undefined
                                  }
                                  role="menu"
                                  aria-label={`Move ${card.title}`}
                                >
                                  {lanes
                                    .filter((l) => l.key !== card.column)
                                    .map((l) => (
                                      <button
                                        key={l.key}
                                        type="button"
                                        role="menuitem"
                                        onClick={() => {
                                          setMoveMenuCardId(null);
                                          void moveCard(card.id, l.key);
                                        }}
                                      >
                                        {l.label}
                                      </button>
                                    ))}
                                </div>
                              )}
                            </span>
                          )}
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
                <span className="kb-sheet-tools" />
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
                        {!hiddenCols.has("status") && (
                          <span className="kb-chip kb-mlist-chip">
                            {laneOf(card.column)?.label ?? card.column}
                          </span>
                        )}
                        {!hiddenCols.has("priority") &&
                          (() => {
                            const level = priorityLevelAt(priorityLevels, card.priority);
                            return level ? (
                              <PriorityChip level={level} className="kb-mlist-chip" />
                            ) : null;
                          })()}
                        {!hiddenCols.has("due") && card.dueDate && (
                          <span
                            className={`kb-chip kb-chip--due kb-mlist-chip${
                              isDueSoon(card) ? " is-soon" : ""
                            }`}
                          >
                            {formatDue(card.dueDate)}
                          </span>
                        )}
                      </span>
                      {!hiddenCols.has("description") && card.description && (
                        <span className="kb-mlist-desc">{card.description}</span>
                      )}
                    </button>
                  ))}
                </div>
              )
            ) : (
              <>
            <table
              className="kb-table"
              ref={tableRef}
              /* Exact px, not 100%: the used width then equals the colgroup
                 sum, so nothing is re-distributed and a resize handle stays
                 under the cursor for the whole drag. */
              style={{ width: `${Math.max(tableTotal, TABLE_MIN_W)}px` }}
            >
              {/* Widths come from the view: approved shares (renormalised
                  over the visible fields) unless the owner has dragged some —
                  then explicit px per code. The table keeps every column at
                  or above its intrinsic minimum, so it may be wider than the
                  sheet and scrolls in its own box. */}
              <colgroup>
                {visibleTableCols.map((c) => (
                  <col
                    key={c.code}
                    style={{ width: `${Math.round(renderWidths[c.code] ?? 0)}px` }}
                  />
                ))}
              </colgroup>
              <thead>
                <tr>
                  {visibleTableCols.map((c) => (
                    <th
                      key={c.code}
                      className={c.code === "task" ? "kb-cell-task" : undefined}
                      aria-label={c.label ? undefined : "Actions"}
                    >
                      {c.label && (
                        <span className="kb-th-label">{c.label}</span>
                      )}
                      {c.label && <span className="kb-etch"> ·</span>}
                      <div
                        className={`kb-col-resize${draggingCode === c.code ? " is-resizing" : ""}`}
                        role="separator"
                        aria-orientation="vertical"
                        tabIndex={0}
                        aria-label={`Resize ${c.label || "actions"} column`}
                        onPointerDown={(e) => startResize(e, c.code)}
                        onPointerMove={moveResize}
                        onPointerUp={endResize}
                        onPointerCancel={endResize}
                        /* capture is granted on pointerdown so the handle keeps
                           receiving moves no matter where the column edge
                           travels; if the browser drops it early the drag
                           still commits instead of hanging mid-gesture */
                        onLostPointerCapture={endResize}
                        onDoubleClick={() => resetColumn(c.code)}
                        onKeyDown={(e) => resizeByKey(e, c.code)}
                      />
                    </th>
                  ))}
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
                      {!hiddenCols.has("id") && (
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
                      )}
                      {!hiddenCols.has("task") && (
                      <td className="kb-cell-task">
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
                      )}
                      {!hiddenCols.has("description") && (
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
                      )}
                      {!hiddenCols.has("status") && (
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
                      )}
                      {!hiddenCols.has("priority") && (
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
                      )}
                      {!hiddenCols.has("due") && (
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
                      )}
                      {!hiddenCols.has("remind") && (
                      <td>
                        <DatePicker
                          mode="datetime"
                          className="kb-cell-date"
                          aria-label="Remind at"
                          value={card.remindAt ?? ""}
                          onChange={(next) => void patchCard(card, { remindAt: next })}
                        />
                      </td>
                      )}
                      {!hiddenCols.has("assigned") && (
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
                      )}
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
            /* Closing runs the dock's history.back(), which lands on the same
               ?card= URL: remember this id so the link probe cannot reopen it. */
            closedCardRef.current = peekId;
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

      {deleteViewTarget && (
        <ConfirmDialog
          title="Delete view"
          message={`Delete the view "${deleteViewTarget.name}"? Cards are not deleted — only this saved view.`}
          confirmLabel="Delete view"
          onConfirm={() => void confirmDeleteView()}
          onCancel={() => setDeleteViewTarget(null)}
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

      {recurOpen && boardId && (
        <RecurringTaskPopup
          boardId={boardId}
          lanes={statuses}
          entryLane={entryKey}
          onClose={() => setRecurOpen(false)}
          onSaved={() => loadBoard(boardId)}
        />
      )}

      {recurManagerOpen && boardId && (
        <RecurringManager
          boardId={boardId}
          lanes={statuses}
          entryLane={entryKey}
          focusId={recurFocusId}
          onClose={() => {
            setRecurManagerOpen(false);
            setRecurFocusId(null);
          }}
          onChanged={() => loadBoard(boardId)}
        />
      )}

      {toast && (() => {
        const text = typeof toast === "string" ? toast : toast.text;
        const action = typeof toast === "string" ? null : toast;
        return (
          <div
            className={`kb-toast${action ? " kb-toast--action" : ""}`}
            role="status"
            aria-live="polite"
          >
            <span>{text}</span>
            {action?.actionLabel && action.onAction && (
              <button
                type="button"
                className="kb-toast-action"
                onClick={() => {
                  const run = action.onAction;
                  clearToast();
                  run?.();
                }}
              >
                {action.actionLabel}
              </button>
            )}
          </div>
        );
      })()}
    </div>
  );
}
