import type { ViewFilterLogic } from "../types";
import type { PriorityLevel } from "./priorities";

/* ===========================================================================
   THE RULE ENGINE — filters + sorts, ONE evaluator for every surface.
   A filter tree combines rules with AND (default) or OR per group; groups
   nest with no depth cap. Sorts are an ordered list with no count cap.
   Applied client-side.

   The engine is generic in the card type: each surface supplies `FiltAttr.get`
   (the card's raw value per attribute), so the board's WorkingCard and the
   cockpit queue's rows run the SAME rules without this module learning either
   shape. Rule sources stay owned by whoever holds the config (a saved view's
   board, the cockpit queue's per-user prefs) — nothing here writes state.
   =========================================================================== */

export type FilterOp = "is" | "is_not" | "before" | "after" | "contains" | "is_empty";

export type ViewFilter = { attr: string; op: FilterOp; value?: string };

/** One node of a saved view's filter tree. A child may be a rule or a group. */
export type ViewFilterGroup = {
  mode?: "and" | "or";
  rules?: ViewFilter[];
  groups?: ViewFilterGroup[];
};

export type ViewSort = { attr: string; dir: "asc" | "desc" };

export type ViewConfigBag = {
  filters?: ViewFilter[];
  /** the root group's sub-groups; absent for every pre-groups config */
  filterGroups?: ViewFilterGroup[];
  sorts?: ViewSort[];
  column?: string;
  /** "and" (default) requires every rule to match; "or" requires any one. */
  filterLogic?: ViewFilterLogic;
  /** explicit px width per table column code; `{}` or absent = approved
      share defaults. Keyed by code (id/task/description/…), never by index,
      so hiding a column can't shift another's width. */
  tableWidths?: Record<string, number>;
  /** column codes this view hides (the per-view Fields picker). "task" can
      never appear here; "actions" is not a field and is never hidden. */
  tableHidden?: string[];
  /** Set once this view's pre-cap widths have been cleared. Afterwards
      `tableWidths` are the owner's own drags and are honoured verbatim —
      the fit-with-cap limits govern DEFAULTS only, never a manual drag. */
  tableWidthsV2?: boolean;
};

/** translate a catalogue key without importing the hook at module scope */
export type Tr = (key: string) => string;

/** a live filter summary split so the sheet can style operators and parens */
export type SummarySegment = { text: string; kind: "text" | "op" | "paren" };

/**
 * Building blocks the filter/sort popovers can talk about. Generic in the
 * CARD type: the surface supplies `get`, so the engine never learns a
 * particular card shape — the board's WorkingCard, the cockpit's queue rows.
 */
export type FiltAttr<Card = unknown> = {
  code: string;
  label: string;
  kind: "column" | "priority" | "date" | "datetime" | "assigned" | "text" | "bool";
  /** for kind "date"/"datetime" fields embedded directly on the card */
  cardKey?: "dueDate" | "remindAt";
  /** The card's raw value for this attribute — the WHOLE assignee list for
   *  kind "assigned" (mirrors the server's effectiveAssignees). The engine's
   *  ONLY door into a card. */
  get: (card: Card) => unknown;
  /** raw stored value -> the label people see and type (select option ids,
   *  agent/member ids); identity when absent */
  labelOf?: (raw: string) => string;
  /** The rule editor's value choices for pick-shaped kinds (column, priority,
   *  assigned): the surface lists them HERE, so the shared rule sheet never
   *  learns who statuses / agents / levels are. Absent for text, bool and
   *  date attrs (those editors don't take a list). */
  options?: { value: string; label: string }[];
  /** A saved rule value -> the option value the editor should highlight
   *  (identity by default; kind "priority" maps a pre-weights index forward). */
  optionValueOf?: (raw: string | undefined) => string;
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

export const OPS: { value: FilterOp; label: string }[] = [
  { value: "is", label: "is" },
  { value: "is_not", label: "is not" },
  { value: "before", label: "before" },
  { value: "after", label: "after" },
  { value: "contains", label: "contains" },
  { value: "is_empty", label: "is empty" },
];

export const OPS_FOR_TEXT = ["is", "is_not", "contains", "is_empty"] as const;
export const OPS_FOR_DATE = ["is", "is_not", "before", "after", "is_empty"] as const;
export const OPS_FOR_PICK = ["is", "is_not", "is_empty"] as const;
/* a boolean attribute (unread) answers only is / is not against true or false:
   the server-side filter rule understands nothing else. */
export const OPS_FOR_BOOL = ["is", "is_not"] as const;
/** the two words a boolean rule stores: the same strings the API accepts. */
export const BOOL_VALUES = ["true", "false"] as const;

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
export function assigneesFor(card: {
  assignees?: string[];
  assignedTo?: string | null;
}): string[] {
  if (card.assignees?.length) return card.assignees;
  return card.assignedTo ? [card.assignedTo] : [];
}

function rawAttrValue<Card>(card: Card, attr: FiltAttr<Card>): unknown {
  return attr.get(card);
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
function attrText<Card>(card: Card, attr: FiltAttr<Card>): string {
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
export function ruleComplete<Card>(rule: ViewFilter, attrs: FiltAttr<Card>[]): boolean {
  const attr = attrs.find((a) => a.code === rule.attr);
  if (!attr) return false;
  if (rule.op === "is_empty") return true;
  return (rule.value ?? "") !== "";
}

/**
 * The value a pick-shaped rule (Status / Priority / Assigned) should hold.
 *
 * `+ rule` and a change of attribute both start a rule with NO value, but the
 * editor renders the value cell as a `<select>` of real options, so the browser
 * paints the first option while the draft still holds `""`. The person setting
 * the filter therefore reads "Status is Inbox", presses Apply, and saves a rule
 * that `ruleComplete` then discards as incomplete: the filter matches nothing
 * while the toolbar chip still claims it is on. Normalising makes the string
 * the control displays and the string the engine evaluates the same one.
 *
 * Text, date and bool attrs have no option list and are left alone — they must
 * be filled in by hand. `is_empty` takes no value at all.
 */
export function seedRuleValue<Card>(rule: ViewFilter, attrs: FiltAttr<Card>[]): string {
  if (rule.op === "is_empty") return rule.value ?? "";
  const attr = attrs.find((a) => a.code === rule.attr);
  if (!attr?.options?.length) return rule.value ?? "";
  const shown = (attr.optionValueOf ?? ((raw: string | undefined) => raw ?? ""))(rule.value);
  return attr.options.some((o) => o.value === shown) ? shown : attr.options[0].value;
}

/**
 * Deep-copy a filter tree with every pick-shaped value normalised. Applied at
 * each READ boundary of a saved config (evaluating, counting, summarising) so a
 * config saved by an older build behaves exactly as the editor shows it, without
 * needing a migration or a re-save.
 */
export function normalizeFilterTree<Card>(
  group: ViewFilterGroup,
  attrs: FiltAttr<Card>[]
): ViewFilterGroup {
  return {
    mode: group.mode === "or" ? "or" : "and",
    rules: (group.rules ?? []).map((rule) => ({ ...rule, value: seedRuleValue(rule, attrs) })),
    groups: (group.groups ?? []).map((sub) => normalizeFilterTree(sub, attrs)),
  };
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
function ruleMatches<Card>(card: Card, rule: ViewFilter, attr: FiltAttr<Card>): boolean {
  const raw = rawAttrValue(card, attr);

  if (rule.op === "is_empty") {
    if (attr.kind === "assigned") {
      const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
      return list.length === 0;
    }
    if (attr.kind === "priority") return attr.isNoneOf ? attr.isNoneOf(raw) : raw === 0;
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
    const ids = Array.isArray(raw) ? raw.map(String) : raw ? [String(raw)] : [];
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
function groupHasActive<Card>(group: ViewFilterGroup, attrs: FiltAttr<Card>[]): boolean {
  if ((group.rules ?? []).some((rule) => ruleComplete(rule, attrs))) return true;
  return (group.groups ?? []).some((sub) => groupHasActive(sub, attrs));
}

/**
 * One filter group against one card. Incomplete rules / inactive groups are
 * dropped at every level, so an empty group is neutral (it passes) — exactly
 * today's flat behaviour, where `active` was empty and every card showed. The
 * label of each joiner comes from the ENCLOSING group's mode.
 */
function groupPasses<Card>(group: ViewFilterGroup, card: Card, attrs: FiltAttr<Card>[]): boolean {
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

export function applyFilters<Card>(
  cards: Card[],
  config: ViewConfigBag,
  attrs: FiltAttr<Card>[]
): Card[] {
  const root = normalizeFilterTree(
    {
      mode: config.filterLogic === "or" ? "or" : "and",
      rules: config.filters ?? [],
      groups: config.filterGroups ?? [],
    },
    attrs
  );
  if (!groupHasActive(root, attrs)) return cards;
  return cards.filter((card) => groupPasses(root, card, attrs));
}

/** Complete rules across the WHOLE tree (root + every nested group). */
export function countActiveRules<Card>(group: ViewFilterGroup, attrs: FiltAttr<Card>[]): number {
  const tree = normalizeFilterTree(group, attrs);
  let count = (tree.rules ?? []).filter((rule) => ruleComplete(rule, attrs)).length;
  for (const sub of tree.groups ?? []) count += countActiveRules(sub, attrs);
  return count;
}

function compareBy<Card>(attr: FiltAttr<Card>, a: Card, b: Card): number {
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

export function applySorts<Card>(
  cards: Card[],
  sorts: ViewSort[],
  attrs: FiltAttr<Card>[],
  /** final tie-break (the board passes its lane position); default keeps
   *  input order — Array.prototype.sort is stable */
  tiebreak: (card: Card) => number = () => 0
): Card[] {
  const active = sorts.filter((s) => s.attr);
  if (!active.length) return cards;
  return [...cards].sort((a, b) => {
    for (const s of active) {
      const attr = attrs.find((x) => x.code === s.attr);
      if (!attr) continue;
      const c = compareBy(attr, a, b);
      if (c !== 0) return s.dir === "desc" ? -c : c;
    }
    return tiebreak(a) - tiebreak(b);
  });
}

/** One group as chip text; nested groups are parenthesised. */
function configGroupSummary<Card>(
  group: ViewFilterGroup,
  attrs: FiltAttr<Card>[],
  isRoot: boolean,
  /** The surface's own "what a person sees" formatter (lane name, level label,
      date). Without it the chip falls back to the raw stored id — `is=inbox`
      instead of `is Inbox` — which is exactly the unreadable half of a filter
      that looks configured but says nothing. */
  humanValue?: (rule: ViewFilter) => string
): string {
  const rules: string[] = [];
  for (const f of group.rules ?? []) {
    const label = attrs.find((a) => a.code === f.attr)?.label ?? f.attr;
    const op = OPS.find((o) => o.value === f.op)?.label ?? f.op;
    const shown = f.op === "is_empty" ? "" : (humanValue ? humanValue(f) : f.value ?? "");
    const val = shown ? ` ${shown}` : "";
    rules.push(`${label} ${op}${val}`);
  }
  const subs = (group.groups ?? [])
    .map((sub) => configGroupSummary(sub, attrs, false, humanValue))
    .filter(Boolean);
  const items = [...rules, ...subs];
  if (!items.length) return "";
  const joined = items.join(group.mode === "or" ? " or " : " · ");
  return isRoot ? joined : `(${joined})`;
}

/** The filter tree alone as chip text: "STATUS IS NOT DONE · (X OR Y)". */
export function filterConfigSummary<Card>(
  config: ViewConfigBag,
  attrs: FiltAttr<Card>[],
  humanValue?: (rule: ViewFilter) => string
): string {
  return configGroupSummary(
    normalizeFilterTree(
      {
        mode: config.filterLogic === "or" ? "or" : "and",
        rules: config.filters ?? [],
        groups: config.filterGroups ?? [],
      },
      attrs
    ),
    attrs,
    true,
    humanValue
  );
}

/** The sorts alone as chip text: "Priority desc · Due asc". */
export function sortsSummary<Card>(config: ViewConfigBag, attrs: FiltAttr<Card>[]): string {
  return (config.sorts ?? [])
    .map((s) => {
      const label = attrs.find((a) => a.code === s.attr)?.label ?? s.attr;
      return `${label} ${s.dir}`;
    })
    .join(" · ");
}

/** human mono summary of a view config: "status=DOING · DUE ASC". */
export function configSummary<Card>(
  config: ViewConfigBag,
  attrs: FiltAttr<Card>[],
  humanValue?: (rule: ViewFilter) => string
): string {
  const parts: string[] = [];
  const filterText = filterConfigSummary(config, attrs, humanValue);
  if (filterText) parts.push(filterText);
  const sortsText = sortsSummary(config, attrs);
  if (sortsText) parts.push(sortsText);
  return parts.join(" · ");
}

/**
 * The live filter summary as styled segments. Pure: `t` and the human-value
 * formatter are passed in, so this can never reach for a hook at module scope.
 */
export function filterSummarySegments<Card>(
  group: ViewFilterGroup,
  attrs: FiltAttr<Card>[],
  humanValue: (rule: ViewFilter) => string,
  t: Tr
): SummarySegment[] {
  const out: SummarySegment[] = [];
  const tree = normalizeFilterTree(group, attrs);
  const rules = (tree.rules ?? []).filter((rule) => ruleComplete(rule, attrs));
  const subs = (tree.groups ?? []).filter((sub) => groupHasActive(sub, attrs));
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
export const SORT_PRESETS: { labelKey: string; sorts: ViewSort[] }[] = [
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
export function cloneFilterGroups(groups: ViewFilterGroup[] | undefined): ViewFilterGroup[] {
  return (groups ?? []).map((group) => ({
    mode: group.mode === "or" ? "or" : "and",
    rules: (group.rules ?? []).map((rule) => ({ ...rule })),
    groups: cloneFilterGroups(group.groups),
  }));
}

/** The group at `path` ([i] = root's i-th sub-group, [i, j] deeper). */
export function groupAtPath(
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
export function updateGroupAtPath(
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

export function samePath(a: number[], b: number[]): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

/* ===========================================================================
   DISPLAY HELPERS the rule sheets speak in (moved out of the board page in
   stage 22a so every surface formats dates, weights and levels identically).
   Pure functions over the levels list a surface already holds — nothing here
   reads state or React.
   =========================================================================== */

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

/** "2026-10-24" -> "24 OCT" — every surface reads dates, not ISO strings. */
export function formatDue(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso.slice(0, 10);
  const month = MONTH_SHORT[Number(m[2]) - 1] ?? m[2];
  return `${Number(m[3])} ${month}`;
}

/** 0.0 – 1.0, two decimals (the field steps by 0.1 but keeps typed precision) */
export function clampWeight(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, Math.round(n * 100) / 100));
}

/** weight as short text: 0 → "0", 0.5 → "0.5", 0.25 → "0.25" */
export function formatWeight(n: number): string {
  return String(clampWeight(n));
}

/** ranking weight of a stored level index — 0 for none or a deleted level. */
export function priorityWeight(levels: PriorityLevel[], index: unknown): number {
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
export function priorityLevelAt(levels: PriorityLevel[], index: unknown): PriorityLevel | null {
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
export function priorityRuleWeight(levels: PriorityLevel[], raw: string | undefined): number {
  const n = Number(raw ?? "");
  if (!Number.isFinite(n)) return Number.NaN;
  if (n > 1) return priorityWeight(levels, Math.trunc(n));
  return n;
}

/** the option a saved rule should highlight in the filter picker. */
export function priorityRuleDraft(levels: PriorityLevel[], raw: string | undefined): string {
  const text = raw ?? "";
  const n = Number(text);
  if (text === "" || !Number.isFinite(n) || n <= 1) return text;
  return String(priorityWeight(levels, Math.trunc(n)));
}
