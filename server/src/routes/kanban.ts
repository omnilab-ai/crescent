import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lte, max, sql } from "drizzle-orm";
import { pgTable, primaryKey, timestamp, uuid } from "drizzle-orm/pg-core";
import { db } from "../db/index.js";
import {
  agents,
  boards,
  boardStatuses,
  cards,
  cardComments,
  cardFieldValues,
  cardLinks,
  boardViews,
  fieldDefs,
  users,
  userPrefs,
} from "../db/schema.js";
import {
  REPEAT_RULES,
  type ActivityAction,
  type BoardView,
  type CardColumn,
  type RepeatRule,
} from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import { requireAgentScope } from "../middleware/agent.js";
import { logActivity } from "../lib/activity.js";
import { deleteLinksFor, inheritLinksOnSpawn, loadRelationsForCards } from "./links.js";
import { personalSpaceId } from "../lib/spaces.js";
import type { AppEnv, JsonError } from "../lib/types.js";

const createBoardSchema = z.object({
  name: z.string().trim().min(1).max(120),
});

/** The four states every new board starts with. Keys are stable: inbox is the
 *  new-card landing state and done drives recurrence and completion counts.
 *  Owner-approved set (2026-10-29) — the three-lane default is retired. */
const DEFAULT_STATUSES = [
  {
    columnKey: "inbox",
    label: "Inbox",
    description: "New tasks and anything waiting on your review. Nothing started yet.",
    archiveAfterDays: null,
    ring: 0.12,
    color: "#64748b",
    position: 1,
  },
  {
    columnKey: "active",
    label: "Active",
    description: "Ready to execute — in flight, or waiting on an update.",
    archiveAfterDays: null,
    ring: 0.62,
    color: "#0ea5e9",
    position: 2,
  },
  {
    columnKey: "backlog",
    label: "Backlog",
    description: "Parked on purpose. Kept visible, not scheduled, nothing promotes it.",
    archiveAfterDays: null,
    ring: 0.3,
    color: "#8b5cf6",
    position: 3,
  },
  {
    columnKey: "done",
    label: "Done",
    description: "Shipped and closed. Removed from the board after the timer below.",
    archiveAfterDays: 30,
    ring: 1,
    color: "#14b8a6",
    position: 4,
  },
] as const;

const createStatusSchema = z.object({
  label: z.string().trim().min(1).max(80),
  description: z.string().max(2000).nullable().optional(),
  ring: z.number().min(0).max(1).optional(),
  archiveAfterDays: z.number().int().min(1).max(3650).nullable().optional(),
  /** Hex or RGB ref; normalised to lowercase #rrggbb before it is stored. */
  color: z.string().trim().min(1).max(40).optional(),
});

const updateStatusSchema = z.object({
  label: z.string().trim().min(1).max(80).optional(),
  description: z.string().max(2000).nullable().optional(),
  ring: z.number().min(0).max(1).optional(),
  archiveAfterDays: z.number().int().min(1).max(3650).nullable().optional(),
  /** Hex or RGB ref; normalised to lowercase #rrggbb before it is stored. */
  color: z.string().trim().min(1).max(40).optional(),
});

const reorderStatusesSchema = z.object({
  order: z.array(z.string().trim().min(1).max(80)).min(1),
});

/** cards.priority is a LEVEL INDEX into the account's prefs.priorities
 *  (0 = none). The board allows up to 8 levels, so a card may point at 0..7 —
 *  the old 0..3 bound was the hard-coded four-level ramp. */
const MAX_PRIORITY_INDEX = 7;

/** Minute offsets are stored relative to a card's own createdAt; one year. */
const MAX_OFFSET_MINUTES = 525600;

/**
 * Minutes from the card's own createdAt (NULL = use the absolute dueDate /
 * remindAt instead, which is what one-off tasks and legacy rows do). Non-
 * integers and out-of-range values are rejected.
 *
 * NOTE: dueOffsetMinutes >= remindOffsetMinutes (reminder before deadline) is
 * deliberately NOT enforced here — that ordering is a UI concern and the
 * server stores what it is given.
 */
const offsetMinutesSchema = z.number().int().min(0).max(MAX_OFFSET_MINUTES).nullable().optional();

const createCardSchema = z.object({
  title: z.string().trim().min(1).max(300),
  description: z.string().max(10000).nullable().optional(),
  column: z.string().trim().min(1).max(80).optional(),
  priority: z.number().int().min(0).max(MAX_PRIORITY_INDEX).default(0),
  assigneeAgentId: z.string().uuid().nullable().optional(),
  dueDate: z.string().datetime({ offset: true }).nullable().optional(),
  /** datetime-local reminder, e.g. 2026-10-24T09:30 */
  remindAt: z.string().datetime({ offset: true }).nullable().optional(),
  /** "user" (Me) or an agent id. */
  assignedTo: z.string().trim().max(80).nullable().optional(),
  /** Free-form tags; normalised server-side (trimmed, deduped, capped). */
  tags: z.array(z.string().max(200)).max(200).optional(),
  /** "user" and/or agent ids. */
  assignees: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
  /** Ids of sibling cards that gate this one. */
  blockedBy: z.array(z.string().uuid()).max(100).optional(),
  repeat: z.enum(REPEAT_RULES).optional(),
  repeatWeekday: z.number().int().min(0).max(6).nullable().optional(),
  repeatOccurrence: z.number().int().min(-1).max(5).nullable().optional(),
  repeatUntil: z.string().datetime({ offset: true }).nullable().optional(),
  repeatInterval: z.number().int().min(1).max(365).optional(),
  dueOffsetMinutes: offsetMinutesSchema,
  remindOffsetMinutes: offsetMinutesSchema,
  position: z.number().finite().optional(),
  customFields: z.record(z.string(), z.unknown()).optional(),
});

const updateCardSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  description: z.string().max(10000).nullable().optional(),
  column: z.string().trim().min(1).max(80).optional(),
  priority: z.number().int().min(0).max(MAX_PRIORITY_INDEX).optional(),
  assigneeAgentId: z.string().uuid().nullable().optional(),
  dueDate: z.string().datetime({ offset: true }).nullable().optional(),
  remindAt: z.string().datetime({ offset: true }).nullable().optional(),
  assignedTo: z.string().trim().max(80).nullable().optional(),
  tags: z.array(z.string().max(200)).max(200).optional(),
  assignees: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
  blockedBy: z.array(z.string().uuid()).max(100).optional(),
  repeat: z.enum(REPEAT_RULES).optional(),
  repeatWeekday: z.number().int().min(0).max(6).nullable().optional(),
  repeatOccurrence: z.number().int().min(-1).max(5).nullable().optional(),
  repeatUntil: z.string().datetime({ offset: true }).nullable().optional(),
  repeatInterval: z.number().int().min(1).max(365).optional(),
  dueOffsetMinutes: offsetMinutesSchema,
  remindOffsetMinutes: offsetMinutesSchema,
  position: z.number().finite().optional(),
  customFields: z.record(z.string(), z.unknown()).optional(),
});

const moveCardSchema = z.object({
  column: z.string().trim().min(1).max(80),
  position: z.number().finite().optional(),
});

const createViewSchema = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(["board", "table"]).optional(),
  viewType: z.enum(["kanban", "table"]).optional(),
});

/** Drag-to-reorder payload: the full tab order, left to right. */
const reorderViewsSchema = z.object({
  order: z
    .array(z.string().trim().min(1).max(64))
    .min(1)
    .max(100)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: "Duplicate view ids.",
    }),
});

/**
 * One saved-view filter rule, stored as the client sent it. Most attributes
 * are evaluated by the client against its own attribute list (Status,
 * Priority, tags, field:<id>, ...). `unread` is the exception: read state is
 * per user and only the server knows it, so the server evaluates
 * `{ attr: "unread", op: "is" | "is_not", value: "true" | "false" }` itself
 * (see viewRulePasses).
 */
const viewFilterSchema = z.object({
  attr: z.string().trim().min(1).max(80),
  op: z.enum(["is", "is_not", "before", "after", "contains", "is_empty"]),
  value: z.string().trim().max(200).nullable().optional(),
});

const viewSortSchema = z.object({
  attr: z.string().trim().min(1).max(80),
  dir: z.enum(["asc", "desc"]),
});

/** One node of a saved view's filter tree. Recursive, with no depth cap. */
type ViewFilterGroupJson = {
  mode?: "and" | "or";
  rules?: { attr: string; op: string; value?: string | null }[];
  groups?: ViewFilterGroupJson[];
};

const viewFilterGroupSchema: z.ZodType<ViewFilterGroupJson> = z.lazy(() =>
  z.object({
    mode: z.enum(["and", "or"]).optional(),
    rules: z.array(viewFilterSchema).max(100).optional(),
    groups: z.array(viewFilterGroupSchema).max(100).optional(),
  })
);

const viewConfigSchema = z
  .object({
    column: z.string().trim().min(1).max(40).optional(),
    sort: z.enum(["position", "priority", "due", "created"]).optional(),
    filters: z.array(viewFilterSchema).max(100).optional(),
    sorts: z.array(viewSortSchema).max(50).optional(),
    /** how filters combine; omitted means "and" (the historic behaviour) */
    filterLogic: z.enum(["and", "or"]).optional(),
    /** the root group's sub-groups; absent on every pre-groups config */
    filterGroups: z.array(viewFilterGroupSchema).optional(),
    /** explicit px width per table column code (stage 30b); `{}` or absent
        means the approved share defaults. Unknown keys are stripped, so it
        must be declared here or per-view widths die silently. */
    tableWidths: z
      .record(z.string().max(24), z.number().min(40).max(4000))
      .optional(),
    /** column codes this view hides (stage 30b Fields picker) */
    tableHidden: z.array(z.string().max(24)).max(20).optional(),
  })
  .optional();

const updateViewSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  kind: z.enum(["board", "table"]).optional(),
  viewType: z.enum(["kanban", "table"]).optional(),
  config: viewConfigSchema,
  position: z.number().finite().optional(),
});

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Hard caps for card tags. */
const MAX_TAGS = 30;
const MAX_TAG_LENGTH = 40;

type CardRow = typeof cards.$inferSelect;
type BoardStatusRow = typeof boardStatuses.$inferSelect;

/** The DB column is typed against the legacy union, but keys are user-defined
 *  now. Every write validates the key against board_statuses first. */
function asCardColumn(key: string): CardColumn {
  return key as CardColumn;
}

/**
 * Canonical lowercase `#rrggbb`, or null for anything unparseable. Accepts
 * `#RGB` / `#RRGGBB` (either case) and `rgb()`/`rgba()` with channels 0-255;
 * an alpha in `rgba()` is accepted and dropped, because a hex ref cannot carry
 * one. Deliberately the same grammar as the tag editor's `parseColorRef`
 * (web/src/components/EventTags.tsx) so every colour field on the product
 * stores exactly one shape.
 */
function parseColorRef(raw: string): string | null {
  const value = raw.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(value)) {
    const [r, g, b] = value.slice(1).split("");
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  if (/^#[0-9a-f]{6}$/.test(value)) return value;
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/.exec(value);
  if (!rgb) return null;
  const channels = [rgb[1], rgb[2], rgb[3]].map(Number);
  if (channels.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) return null;
  return `#${channels.map((n) => Math.round(n).toString(16).padStart(2, "0")).join("")}`;
}

function publicStatus(row: BoardStatusRow) {
  return {
    key: row.columnKey,
    label: row.label,
    description: row.description,
    color: row.color,
    archiveAfterDays: row.archiveAfterDays,
    ring: row.ring,
    position: row.position,
  };
}

function defaultStatusRows(boardId: string) {
  return DEFAULT_STATUSES.map((status) => ({
    boardId,
    columnKey: status.columnKey,
    label: status.label,
    description: status.description,
    color: status.color,
    archiveAfterDays: status.archiveAfterDays,
    ring: status.ring,
    position: status.position,
  }));
}

/**
 * Status rows for many boards in ONE query (boards are few), seeding any board
 * that has none. Seeding is idempotent: the (board_id, column_key) unique index
 * makes a raced insert a no-op.
 */
async function loadStatusesForBoards(
  boardIds: string[]
): Promise<Map<string, BoardStatusRow[]>> {
  const ids = [...new Set(boardIds)];
  const grouped = new Map<string, BoardStatusRow[]>();
  if (!ids.length) return grouped;
  const read = () =>
    db
      .select()
      .from(boardStatuses)
      .where(inArray(boardStatuses.boardId, ids))
      .orderBy(asc(boardStatuses.position), asc(boardStatuses.createdAt));
  let rows = await read();
  const present = new Set(rows.map((row) => row.boardId));
  const missing = ids.filter((id) => !present.has(id));
  if (missing.length) {
    await db
      .insert(boardStatuses)
      .values(missing.flatMap((boardId) => defaultStatusRows(boardId)))
      .onConflictDoNothing();
    rows = await read();
  }
  for (const row of rows) {
    const list = grouped.get(row.boardId) ?? [];
    list.push(row);
    grouped.set(row.boardId, list);
  }
  return grouped;
}

async function ensureStatuses(boardId: string): Promise<BoardStatusRow[]> {
  const grouped = await loadStatusesForBoards([boardId]);
  return grouped.get(boardId) ?? [];
}

/** New cards land in inbox when it exists, otherwise the first state. */
function entryStatusKey(rows: BoardStatusRow[]): string {
  if (rows.some((row) => row.columnKey === "inbox")) return "inbox";
  return rows[0]?.columnKey ?? "inbox";
}

/** Completion is done when it exists, otherwise the last state by position. */
function completionStatusKey(rows: BoardStatusRow[]): string {
  if (rows.some((row) => row.columnKey === "done")) return "done";
  return rows[rows.length - 1]?.columnKey ?? "done";
}

/**
 * The ONE closed-state rule for stamping `completed_at`: a state is closed
 * when its archive timer is on — the Terminal switch in the state editor maps
 * straight onto archiveAfterDays, and the board's sweep reads the same column
 * — OR when it is the board's completion state (done if present, else last by
 * position).
 *
 * This is deliberately the same rule `loadClosedStatusKeys()` in
 * lib/statuses.ts computes for the metrics (Done · 7d, the cockpit ring, the
 * Open complement). The two used to disagree — this helper was timer-only —
 * so switching the Terminal switch off on Done itself stopped the stamp while
 * the metrics still counted the state, and a card entering Done then sat in
 * neither number. One rule, both sides; do not re-split them.
 *
 * Deliberately not keyed on "done" alone: the owner can mark any state
 * terminal, and "done" is just the completion state recurrence uses.
 */
function isClosedStatusKey(rows: BoardStatusRow[], key: string): boolean {
  if (rows.length === 0) return false;
  if (rows.some((row) => row.columnKey === key && row.archiveAfterDays !== null)) return true;
  return key === completionStatusKey(rows);
}

function validStatusKeys(rows: BoardStatusRow[]): string {
  return rows.map((row) => row.columnKey).join(", ");
}

function slugifyStatus(label: string): string {
  const base = label
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base || "state";
}

function uniqueStatusKey(label: string, taken: Set<string>): string {
  const base = slugifyStatus(label);
  if (!taken.has(base)) return base;
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${Date.now()}`;
}

/**
 * One row per card per user: the moment that user last opened that card.
 *
 * DESIGN NOTE: read state is PER USER, because cards are shared between users
 * while a view config is per user. A `cards.unread` column would let one
 * reader marking a card read mark it read for everyone, so this is a side
 * table instead of a column on cards.
 *
 * The table is created by direct SQL (the card_reads DDL run against the
 * database); db/schema.ts is deliberately not edited, so this local drizzle
 * declaration exists only to let the list query LEFT JOIN card_reads.
 */
const cardReads = pgTable(
  "card_reads",
  {
    cardId: uuid("card_id")
      .notNull()
      .references(() => cards.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    lastOpenedAt: timestamp("last_opened_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.cardId, t.userId] })]
);

/**
 * A card is UNREAD when it changed after the reader last opened it, or when
 * the reader has no row at all (never opened: a brand-new card the user has
 * genuinely not seen). Every pre-existing card was backfilled with a
 * last_opened_at at deploy time, so legacy cards start read and only changes
 * made after this ships glow.
 */
function isUnread(
  card: Pick<CardRow, "updatedAt">,
  lastOpenedAt: Date | null | undefined,
  userId: string | null
): boolean {
  // No reader at all (an agent key whose owner was never recorded): there is
  // no read state to compare against, so nothing glows there, rather than
  // every card glowing at once.
  if (!userId) return false;
  if (!lastOpenedAt) return true;
  return card.updatedAt.getTime() > lastOpenedAt.getTime();
}

/** Last-opened stamps for many cards at once: one inArray query, never N+1. */
async function loadLastOpenedAt(
  cardIds: string[],
  userId: string | null
): Promise<Map<string, Date>> {
  const stamps = new Map<string, Date>();
  if (!userId) return stamps;
  const unique = [...new Set(cardIds)];
  if (!unique.length) return stamps;
  const rows = await db
    .select({ cardId: cardReads.cardId, lastOpenedAt: cardReads.lastOpenedAt })
    .from(cardReads)
    .where(and(eq(cardReads.userId, userId), inArray(cardReads.cardId, unique)));
  for (const row of rows) stamps.set(row.cardId, row.lastOpenedAt);
  return stamps;
}

/** The shape of one saved-view filter rule as it sits in board_views.config. */
type ViewFilterRule = { attr: string; op: string; value?: string | null };

/**
 * The one filter attribute the server evaluates itself: `unread`, an
 * is / is-not test against "true" or "false". The wider attribute list lives
 * in the client (KanbanPage), which still applies every rule it knows.
 */
const UNREAD_FILTER_ATTR = "unread";

/** "true"/"1"/"yes" -> true, "false"/"0"/"no" -> false, anything else -> null. */
function parseBoolRuleValue(value: string | null | undefined): boolean | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (["true", "1", "yes"].includes(normalized)) return true;
  if (["false", "0", "no"].includes(normalized)) return false;
  return null;
}

/**
 * Server-side evaluation of one saved-view rule against one card. Attributes
 * the server does not own pass: they belong to the client's attribute list,
 * and a rule the server cannot interpret must never hide cards on its own.
 */
function viewRulePasses(unread: boolean, rule: ViewFilterRule): boolean {
  if (rule.attr !== UNREAD_FILTER_ATTR) return true;
  const want = parseBoolRuleValue(rule.value);
  if (want === null) return true; // incomplete rule: never hide cards
  const hit = unread === want;
  if (rule.op === "is") return hit;
  if (rule.op === "is_not") return !hit;
  return true; // before / after / contains / is_empty make no sense on a boolean
}

/** All of a view's rules, combined the way the view asks (default "and"). */
function viewFiltersPass(
  unread: boolean,
  filters: ViewFilterRule[] | undefined,
  logic: "and" | "or"
): boolean {
  if (!filters?.length) return true;
  return logic === "or"
    ? filters.some((rule) => viewRulePasses(unread, rule))
    : filters.every((rule) => viewRulePasses(unread, rule));
}

/**
 * A saved view's whole filter tree, evaluated against one card. Empty groups
 * are neutral (they pass). Every rule the server cannot read still passes
 * (`viewRulePasses` returns true for non-`unread` attrs), so a grouped view can
 * never hide a card the client would show — and an Unread rule nested inside a
 * group filters here exactly like a root-level one.
 */
function viewGroupPasses(
  unread: boolean,
  rules: ViewFilterRule[] | undefined,
  groups: ViewFilterGroupJson[] | undefined,
  logic: "and" | "or"
): boolean {
  const parts = [
    ...(rules ?? []).map((rule) => viewRulePasses(unread, rule)),
    ...(groups ?? []).map((group) =>
      viewGroupPasses(unread, group.rules, group.groups, group.mode === "or" ? "or" : "and")
    ),
  ];
  if (!parts.length) return true;
  return logic === "or" ? parts.some(Boolean) : parts.every(Boolean);
}

/** A saved-view filter tree as it is only ever read for tag scrubbing. */
type ScrubFilterRule = { attr?: string; value?: string | null };
type ScrubFilterGroup = {
  mode?: "and" | "or";
  rules?: ScrubFilterRule[];
  groups?: ScrubFilterGroup[];
};

function ruleNamesTag(rule: ScrubFilterRule | null | undefined, tag: string): boolean {
  return (
    typeof rule?.attr === "string" &&
    /^(tags?|labels?)$/i.test(rule.attr) &&
    rule?.value === tag
  );
}

/** Drop tag-shaped rules naming `tag` from a group and every nested group. */
function scrubTagFromGroup(
  group: ScrubFilterGroup,
  tag: string
): { group: ScrubFilterGroup; changed: boolean } {
  let changed = false;
  let rules = group.rules;
  if (Array.isArray(rules)) {
    const kept = rules.filter((rule) => !ruleNamesTag(rule, tag));
    if (kept.length !== rules.length) {
      changed = true;
      rules = kept;
    }
  }
  let groups = group.groups;
  if (Array.isArray(groups)) {
    const next = groups.map((sub) => {
      const scrubbed = scrubTagFromGroup(sub, tag);
      if (scrubbed.changed) changed = true;
      return scrubbed.group;
    });
    if (changed) groups = next;
  }
  if (!changed) return { group, changed: false };
  return {
    group: {
      ...group,
      ...(rules !== undefined ? { rules } : {}),
      ...(groups !== undefined ? { groups } : {}),
    },
    changed: true,
  };
}

/** One parsed API-level filter request, or the error to answer with instead. */
type ApiFilters = { filters: ViewFilterRule[]; logic: "and" | "or"; error?: null } | { error: JsonError };

/**
 * The API-level filter: ?filters=[...] plus ?filterLogic=and|or, the same rule
 * shape a saved view stores, parsed here and evaluated by the same
 * viewFiltersPass, so an Unread rule means the same thing on both paths.
 *
 * It is deliberately STRICTER than a stored view. A saved view is written by
 * the client, which re-applies every rule the server does not own, so the
 * server must never hide a card over a rule it cannot read itself. This path
 * has no client behind it: a caller filtering on an attribute the server does
 * not evaluate would get a full, unfiltered payload back and believe it had
 * been filtered. So here anything outside `unread`, the one attribute the
 * server owns, is a 400 rather than a silently ignored rule.
 */
function parseApiFilters(raw: string, rawLogic: string | undefined): ApiFilters {
  const fail = (error: JsonError): ApiFilters => ({ error });
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fail({
      error: "invalid_filters",
      message:
        '?filters must be a JSON array of rules, e.g. [{"attr":"unread","op":"is","value":"true"}].',
    });
  }
  if (!Array.isArray(parsed)) {
    return fail({ error: "invalid_filters", message: "?filters must be a JSON array of rules." });
  }
  if (parsed.length > 20) {
    return fail({ error: "invalid_filters", message: "?filters accepts at most 20 rules." });
  }
  const logic = rawLogic ?? "and";
  if (logic !== "and" && logic !== "or") {
    return fail({ error: "invalid_filter_logic", message: '?filterLogic must be "and" or "or".' });
  }
  const filters: ViewFilterRule[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return fail({
        error: "invalid_filters",
        message: "Every filter must be an object with attr, op and value.",
      });
    }
    const rule = entry as { attr?: unknown; op?: unknown; value?: unknown };
    if (typeof rule.attr !== "string" || !rule.attr.trim()) {
      return fail({ error: "invalid_filters", message: "Every filter needs a non-empty attr." });
    }
    if (rule.attr.trim() !== UNREAD_FILTER_ATTR) {
      return fail({
        error: "unsupported_filter_attr",
        message: `Only the "${UNREAD_FILTER_ATTR}" attribute is evaluated server-side. The other attributes belong to the web client, so request the board unfiltered and filter the cards yourself. Got "${String(rule.attr)}".`,
      });
    }
    if (rule.op !== "is" && rule.op !== "is_not") {
      return fail({
        error: "unsupported_filter_op",
        message: `The ${UNREAD_FILTER_ATTR} filter accepts op "is" or "is_not".`,
      });
    }
    if (parseBoolRuleValue(typeof rule.value === "string" ? rule.value : null) === null) {
      return fail({
        error: "invalid_filter_value",
        message: `The ${UNREAD_FILTER_ATTR} filter takes value "true" or "false".`,
      });
    }
    filters.push({ attr: UNREAD_FILTER_ATTR, op: rule.op, value: String(rule.value) });
  }
  return { filters, logic };
}

/**
 * The assignees a reader should see: the multi-assignee list when it is set,
 * otherwise the legacy single-value `assignedTo` ("user" or an agent id), so
 * pre-existing rows keep working without a backfill.
 */
function effectiveAssignees(card: { assignees: string[] | null; assignedTo: string | null }): string[] {
  if (card.assignees?.length) return card.assignees;
  if (card.assignedTo) return [card.assignedTo];
  return [];
}

/** Trim, dedupe, cap length and count. Order is preserved. */
function normalizeTags(raw: string[] | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const value of raw) {
    const tag = value.trim().slice(0, MAX_TAG_LENGTH).trim();
    if (!tag || out.includes(tag)) continue;
    out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

/** Dedupe while preserving order (used for assignees / blockedBy). */
function normalizeIds(values: string[] | undefined): string[] {
  if (!values) return [];
  const out: string[] = [];
  for (const value of values) {
    if (!out.includes(value)) out.push(value);
  }
  return out;
}

function publicCard(
  card: CardRow,
  names: Map<string, string>,
  customFields: Record<string, unknown> = {},
  blocked: boolean = false,
  unread: boolean
) {
  const assignees = effectiveAssignees(card);
  const assigneeNames: Record<string, string> = {};
  for (const id of assignees) {
    if (id === "user") continue;
    const name = names.get(id);
    if (name) assigneeNames[id] = name;
  }
  const primaryId = card.assigneeAgentId ?? assignees.find((id) => id !== "user") ?? null;
  return {
    id: card.id,
    boardId: card.boardId,
    title: card.title,
    description: card.description,
    column: card.column,
    priority: card.priority,
    assigneeAgentId: card.assigneeAgentId,
    assigneeName: primaryId ? names.get(primaryId) ?? null : null,
    dueDate: card.dueDate,
    remindAt: card.remindAt,
    assignedTo: card.assignedTo,
    assignees,
    assigneeNames,
    tags: card.tags ?? [],
    blockedBy: card.blockedBy ?? [],
    blocked,
    repeat: card.repeat,
    repeatWeekday: card.repeatWeekday,
    repeatOccurrence: card.repeatOccurrence,
    repeatUntil: card.repeatUntil,
    repeatInterval: card.repeatInterval,
    dueOffsetMinutes: card.dueOffsetMinutes,
    remindOffsetMinutes: card.remindOffsetMinutes,
    position: card.position,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
    /** Last entry into a terminal state; null = never completed. */
    completedAt: card.completedAt,
    /** Per-user read state (see isUnread): changed since the reader opened it. */
    unread,
    customFields,
  };
}

async function loadAssigneeNames(ids: (string | null)[]): Promise<Map<string, string>> {
  // `assignedTo` is free text, so only uuid-shaped ids may reach the agents table.
  const unique = [
    ...new Set(ids.filter((id): id is string => id !== null && UUID_PATTERN.test(id))),
  ];
  if (!unique.length) return new Map();
  const rows = await db
    .select({ id: agents.id, name: agents.name })
    .from(agents)
    .where(inArray(agents.id, unique));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** Agent-name lookup for every id a batch of cards exposes through assignees. */
async function loadAssigneeNamesForCards(cardRows: CardRow[]): Promise<Map<string, string>> {
  const ids: (string | null)[] = [];
  for (const card of cardRows) {
    ids.push(card.assigneeAgentId, ...effectiveAssignees(card));
  }
  return loadAssigneeNames(ids);
}

/**
 * Which of these cards are blocked: true when at least one of their blockers
 * is itself not in the board's completion state. One inArray query per batch
 * for the cards, one batched status read for their boards, never N+1.
 */
async function loadBlockedCardIds(
  cardRows: Pick<CardRow, "id" | "blockedBy">[]
): Promise<Set<string>> {
  const blockerIds = new Set<string>();
  for (const card of cardRows) {
    for (const id of card.blockedBy ?? []) {
      if (UUID_PATTERN.test(id)) blockerIds.add(id);
    }
  }
  const blocked = new Set<string>();
  if (!blockerIds.size) return blocked;
  const rows = await db
    .select({ id: cards.id, boardId: cards.boardId, column: cards.column })
    .from(cards)
    .where(and(inArray(cards.id, [...blockerIds]), isNull(cards.archivedAt)));
  const statusesByBoard = await loadStatusesForBoards(rows.map((row) => row.boardId));
  const completionByBoard = new Map<string, string>();
  for (const [boardId, statuses] of statusesByBoard) {
    completionByBoard.set(boardId, completionStatusKey(statuses));
  }
  const openBlockers = new Set(
    rows
      .filter((row) => row.column !== completionByBoard.get(row.boardId))
      .map((row) => row.id)
  );
  for (const card of cardRows) {
    if ((card.blockedBy ?? []).some((id) => openBlockers.has(id))) blocked.add(card.id);
  }
  return blocked;
}

type RelationValidation =
  | { ok: true; ids: string[] }
  | { ok: false; error: "invalid_blocker" | "invalid_assignee"; message: string };

/**
 * Every blocker must be a real card on the same board as the target (and not
 * the card blocking itself). Anything else is a 400.
 */
async function validateBlockerIds(
  boardId: string,
  rawIds: string[] | undefined,
  selfId?: string
): Promise<RelationValidation> {
  const ids = normalizeIds(rawIds);
  if (ids.some((id) => !UUID_PATTERN.test(id) || id === selfId)) {
    return {
      ok: false,
      error: "invalid_blocker",
      message: "blockedBy must hold valid card ids (not the card itself).",
    };
  }
  if (!ids.length) return { ok: true, ids: [] };
  const rows = await db
    .select({ id: cards.id })
    .from(cards)
    .where(and(eq(cards.boardId, boardId), inArray(cards.id, ids)));
  if (rows.length !== ids.length) {
    return {
      ok: false,
      error: "invalid_blocker",
      message: "Every blockedBy id must be a card on this board.",
    };
  }
  return { ok: true, ids };
}

/**
 * A new blockedBy edge must not close a loop. If any proposed blocker already
 * depends (transitively, through its own blockedBy chain) on the target card,
 * the two would wait on each other forever, so the write is rejected.
 * One board query, then a walk in memory — boards are small.
 */
async function wouldCreateBlockerCycle(
  boardId: string,
  targetId: string,
  blockerIds: string[]
): Promise<boolean> {
  if (!blockerIds.length) return false;
  const rows = await db
    .select({ id: cards.id, blockedBy: cards.blockedBy })
    .from(cards)
    .where(eq(cards.boardId, boardId));
  const edges = new Map<string, string[]>();
  for (const row of rows) {
    edges.set(row.id, (row.blockedBy ?? []).filter((id) => UUID_PATTERN.test(id)));
  }
  const seen = new Set<string>();
  const queue = [...blockerIds];
  while (queue.length) {
    const id = queue.shift() as string;
    if (id === targetId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const next of edges.get(id) ?? []) {
      if (!seen.has(next)) queue.push(next);
    }
  }
  return false;
}

/** Every non-"user" assignee must be a real agent id. */
async function validateAssigneeIds(rawIds: string[] | undefined): Promise<RelationValidation> {
  const ids = normalizeIds(rawIds);
  const agentIds = ids.filter((id) => id !== "user");
  if (agentIds.some((id) => !UUID_PATTERN.test(id))) {
    return {
      ok: false,
      error: "invalid_assignee",
      message: "Assignees must be \"user\" or agent ids.",
    };
  }
  if (!agentIds.length) return { ok: true, ids };
  const rows = await db.select({ id: agents.id }).from(agents).where(inArray(agents.id, agentIds));
  if (rows.length !== agentIds.length) {
    return {
      ok: false,
      error: "invalid_assignee",
      message: "Every non-user assignee must be an agent id.",
    };
  }
  return { ok: true, ids };
}

// --- Recurrence -------------------------------------------------------------

function addDays(base: Date, days: number): Date {
  const next = new Date(base.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function daysInUtcMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

/** Add months in UTC, clamping the day (Jan 31 + 1 month -> Feb 28/29). */
function shiftUtcMonths(base: Date, months: number): Date {
  const year = base.getUTCFullYear();
  const month = base.getUTCMonth();
  const day = Math.min(base.getUTCDate(), daysInUtcMonth(year, month + months));
  const next = new Date(base.getTime());
  next.setUTCMonth(month + months, day);
  return next;
}

/** Add years in UTC, clamping Feb 29 on non-leap years. */
function shiftUtcYears(base: Date, years: number): Date {
  const year = base.getUTCFullYear() + years;
  const month = base.getUTCMonth();
  const day = Math.min(base.getUTCDate(), daysInUtcMonth(year, month));
  const next = new Date(base.getTime());
  next.setUTCFullYear(year, month, day);
  return next;
}

/** The Nth (occurrence 1..5, or -1 = last) UTC weekday of a month, or null. */
function nthWeekdayOfMonth(
  year: number,
  monthIndex: number,
  weekday: number,
  occurrence: number
): Date | null {
  const totalDays = daysInUtcMonth(year, monthIndex);
  let day: number;
  if (occurrence === -1) {
    const lastDow = new Date(Date.UTC(year, monthIndex, totalDays)).getUTCDay();
    day = totalDays - ((lastDow - weekday + 7) % 7);
  } else {
    const firstDow = new Date(Date.UTC(year, monthIndex, 1)).getUTCDay();
    day = 1 + ((weekday - firstDow + 7) % 7) + (occurrence - 1) * 7;
    if (day > totalDays) return null; // this month has no fifth one
  }
  return new Date(Date.UTC(year, monthIndex, day));
}

/**
 * The next due date of a recurring card: advance the previous due date (or
 * now) by one interval of the rule. Time-of-day is preserved; arithmetic is
 * UTC so the server's timezone never shifts a series.
 */
function advanceRecurrence(
  base: Date,
  rule: RepeatRule,
  interval: number,
  weekday: number | null,
  occurrence: number | null
): Date {
  const step = Number.isFinite(interval) && interval >= 1 ? Math.floor(interval) : 1;
  switch (rule) {
    case "daily":
      return addDays(base, step);
    case "weekly": {
      if (weekday === null) return addDays(base, 7 * step);
      let next = addDays(base, 1);
      for (let i = 0; i < 7 && next.getUTCDay() !== weekday; i += 1) next = addDays(next, 1);
      return step > 1 ? addDays(next, 7 * (step - 1)) : next;
    }
    case "monthly":
      return shiftUtcMonths(base, step);
    case "yearly":
      return shiftUtcYears(base, step);
    case "monthly-weekday": {
      const wd = weekday ?? base.getUTCDay();
      const occ = occurrence && occurrence !== 0 ? occurrence : 1;
      const startMonth = base.getUTCFullYear() * 12 + base.getUTCMonth();
      for (let i = 0; i < 24; i += 1) {
        const absolute = startMonth + i * step;
        const candidate = nthWeekdayOfMonth(
          Math.floor(absolute / 12),
          ((absolute % 12) + 12) % 12,
          wd,
          occ
        );
        if (!candidate) continue;
        const withTime = new Date(candidate.getTime());
        withTime.setUTCHours(
          base.getUTCHours(),
          base.getUTCMinutes(),
          base.getUTCSeconds(),
          base.getUTCMilliseconds()
        );
        if (withTime.getTime() > base.getTime()) return withTime;
      }
      return addDays(base, 28 * step);
    }
    default:
      return base;
  }
}

/**
 * Spawn the next occurrence of a recurring card once it has been marked done.
 * The new card copies the payload and recurrence fields, starts in the initial
 * column and carries the next due date. Returns null when the rule is
 * "none" or when the next date would pass `repeatUntil` (series over).
 *
 * Deadlines can be RELATIVE: when the card carries dueOffsetMinutes (minutes
 * from its own createdAt), the next due date is anchored to the moment the
 * spawn happens (now — the new card's createdAt) instead of being advanced
 * from the previous absolute due date. Advancing the old date drifts
 * permanently: complete a daily report three days late and every later
 * occurrence is still due in the past. When the offset is null the legacy
 * advance-the-previous-due-date behaviour is preserved exactly, so one-off
 * tasks and legacy rows are untouched.
 */
async function spawnNextOccurrence(
  source: CardRow,
  initialColumn: string
): Promise<CardRow | null> {
  if (source.repeat === "none") return null;
  // The spawn anchor: the new card's createdAt is written as now() in the
  // insert below, so offsets are measured from this same instant.
  const spawnAnchor = new Date();
  const hasDueOffset = source.dueOffsetMinutes !== null;
  const previousDue = source.dueDate ?? spawnAnchor;
  const nextDue = hasDueOffset
    ? new Date(spawnAnchor.getTime() + (source.dueOffsetMinutes as number) * 60_000)
    : advanceRecurrence(
        previousDue,
        source.repeat,
        source.repeatInterval,
        source.repeatWeekday,
        source.repeatOccurrence
      );
  // `repeatUntil` is a day, and the UI sends it as T00:00:00Z, so the deadline
  // covers the whole UTC day: an occurrence on that same day still runs.
  if (source.repeatUntil) {
    const untilEnd = new Date(source.repeatUntil);
    untilEnd.setUTCHours(23, 59, 59, 999);
    if (nextDue.getTime() > untilEnd.getTime()) return null;
  }
  // Reminder of the spawned occurrence. Relative offsets win; otherwise an
  // absolute remindAt is advanced by the SAME delta as the due date, so the
  // reminder keeps its distance before the deadline. (This used to be dropped
  // entirely — the insert had no remindAt key at all — so every recurring card
  // silently lost its reminder on each respawn. A reminder that quietly
  // vanishes is a nasty class of bug, hence this comment.)
  let nextRemindAt: Date | null = null;
  if (source.remindOffsetMinutes !== null) {
    nextRemindAt = new Date(spawnAnchor.getTime() + source.remindOffsetMinutes * 60_000);
  } else if (source.remindAt) {
    const dueDelta = nextDue.getTime() - previousDue.getTime();
    nextRemindAt = new Date(source.remindAt.getTime() + dueDelta);
  }
  const position = await nextPosition(source.boardId, initialColumn);
  const [spawned] = await db
    .insert(cards)
    .values({
      boardId: source.boardId,
      title: source.title,
      description: source.description,
      column: asCardColumn(initialColumn),
      priority: source.priority,
      assigneeAgentId:
        source.assigneeAgentId && effectiveAssignees(source).includes(source.assigneeAgentId)
          ? source.assigneeAgentId
          : null,
      dueDate: nextDue,
      remindAt: nextRemindAt,
      assignedTo: source.assignedTo,
      tags: source.tags,
      assignees: source.assignees,
      blockedBy: [],
      position,
      repeat: source.repeat,
      repeatWeekday: source.repeatWeekday,
      repeatOccurrence: source.repeatOccurrence,
      repeatUntil: source.repeatUntil,
      repeatInterval: source.repeatInterval,
      // ALWAYS carried forward — without these the feature would be one-shot.
      dueOffsetMinutes: source.dueOffsetMinutes,
      remindOffsetMinutes: source.remindOffsetMinutes,
    })
    .returning();
  if (!spawned) return null;
  // Recurrence inheritance: the next occurrence is linked to the same pages
  // and events as the card it replaces (card<->card links are not cloned).
  await inheritLinksOnSpawn(source.id, spawned.id);
  return spawned;
}

async function nextPosition(boardId: string, column: string): Promise<number> {
  const [row] = await db
    .select({ top: max(cards.position) })
    .from(cards)
    .where(
      and(
        eq(cards.boardId, boardId),
        eq(cards.column, asCardColumn(column)),
        isNull(cards.archivedAt)
      )
    );
  return (row?.top ?? 0) + 1;
}

/** Custom field values of many cards at once, grouped by card id. */
async function loadCustomFields(
  cardIds: string[]
): Promise<Map<string, Record<string, unknown>>> {
  const unique = [...new Set(cardIds)];
  const grouped = new Map<string, Record<string, unknown>>();
  if (!unique.length) return grouped;
  const rows = await db
    .select()
    .from(cardFieldValues)
    .where(inArray(cardFieldValues.cardId, unique));
  for (const row of rows) {
    const bag = grouped.get(row.cardId) ?? {};
    bag[row.fieldId] = row.value;
    grouped.set(row.cardId, bag);
  }
  return grouped;
}

/** The shape a card's link pills take on the board payload. */
type CardLinkPublic = {
  id: string;
  label: string;
  href: string;
  kind: "url" | "page" | "workspace";
  createdAt: Date;
};

/**
 * Link pills (card_links) for a whole batch of cards: ONE inArray query
 * (card_links_card_idx), grouped by card — never one query per card. Cards
 * with no links are absent from the map; callers default them to [].
 */
async function loadCardLinksForCards(cardIds: string[]): Promise<Map<string, CardLinkPublic[]>> {
  const unique = [...new Set(cardIds)];
  const grouped = new Map<string, CardLinkPublic[]>();
  if (!unique.length) return grouped;
  const rows = await db
    .select({
      id: cardLinks.id,
      cardId: cardLinks.cardId,
      label: cardLinks.label,
      href: cardLinks.href,
      kind: cardLinks.kind,
      createdAt: cardLinks.createdAt,
    })
    .from(cardLinks)
    .where(inArray(cardLinks.cardId, unique))
    .orderBy(asc(cardLinks.createdAt));
  for (const row of rows) {
    const list = grouped.get(row.cardId) ?? [];
    list.push({
      id: row.id,
      label: row.label,
      href: row.href,
      kind: row.kind,
      createdAt: row.createdAt,
    });
    grouped.set(row.cardId, list);
  }
  return grouped;
}

/** Comment counts for a batch of cards — one GROUP BY, no N+1. Cards with no
 *  comments are absent from the map (callers treat missing as 0). */
async function loadCommentCountsForCards(cardIds: string[]): Promise<Map<string, number>> {
  const unique = [...new Set(cardIds)];
  const counts = new Map<string, number>();
  if (!unique.length) return counts;
  const rows = await db
    .select({ cardId: cardComments.cardId, n: count() })
    .from(cardComments)
    .where(inArray(cardComments.cardId, unique))
    .groupBy(cardComments.cardId);
  for (const row of rows) counts.set(row.cardId, row.n);
  return counts;
}

/** Custom field values of one card. */
async function loadCardCustomFields(cardId: string): Promise<Record<string, unknown>> {
  const bag: Record<string, unknown> = {};
  const rows = await db
    .select()
    .from(cardFieldValues)
    .where(eq(cardFieldValues.cardId, cardId));
  for (const row of rows) bag[row.fieldId] = row.value;
  return bag;
}

/**
 * Write the custom field values of a card. Keys are field ids; a null or
 * undefined value removes that value. The value shape is not validated here —
 * it depends on the field type and is owned by the UI.
 */
async function writeCustomFields(
  cardId: string,
  fieldIds: string[],
  values: Record<string, unknown>
): Promise<Record<string, unknown>> {
  for (const fieldId of fieldIds) {
    const value = values[fieldId];
    if (value === null || value === undefined) {
      await db
        .delete(cardFieldValues)
        .where(
          and(eq(cardFieldValues.cardId, cardId), eq(cardFieldValues.fieldId, fieldId))
        );
      continue;
    }
    await db
      .insert(cardFieldValues)
      .values({ cardId, fieldId, value })
      .onConflictDoUpdate({
        target: [cardFieldValues.cardId, cardFieldValues.fieldId],
        set: { value },
      });
  }
  return loadCardCustomFields(cardId);
}

/** Ids of the given fields that really belong to the board. */
async function resolveFieldIds(boardId: string, ids: string[]): Promise<string[]> {
  const candidates = ids.filter((id) => UUID_PATTERN.test(id));
  if (!candidates.length) return [];
  const rows = await db
    .select({ id: fieldDefs.id })
    .from(fieldDefs)
    .where(and(eq(fieldDefs.boardId, boardId), inArray(fieldDefs.id, candidates)));
  return rows.map((row) => row.id);
}

/**
 * Every board keeps at least one view (tab). The default "Board" view is
 * created the first time a board is opened.
 */
async function ensureViews(boardId: string): Promise<BoardView[]> {
  const existing = await db
    .select()
    .from(boardViews)
    .where(eq(boardViews.boardId, boardId))
    .orderBy(boardViews.position, boardViews.createdAt);
  if (existing.length) return existing;
  const [created] = await db
    .insert(boardViews)
    .values({ boardId, name: "Board", viewType: "kanban", kind: "board", position: 1 })
    .returning();
  return [created];
}

/**
 * Kanban routes shared by /api/user/* (session, full access) and
 * /api/agent/* (bearer token + kanban scope). Same data, different guards.
 */
export function kanbanRoutes(auth: "user" | "agent"): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  const guard = (mode: "read" | "write"): MiddlewareHandler<AppEnv> =>
    auth === "agent" ? requireAgentScope("kanban", mode) : requireUserSession;

  // Activity rows for human writes only — agent writes are already recorded as
  // one api_call row by requireAgentScope, so logging here too would double count.
  const logUser = (c: Context<AppEnv>, action: ActivityAction, detail: string): void => {
    if (auth !== "user") return;
    const user = c.get("user");
    if (!user) return;
    logActivity({ actorType: "user", userId: user.id, section: "kanban", action, detail });
  };

  /**
   * Whose read state this request is about: the session user on /api/user, or
   * the human the agent key belongs to on /api/agent. An agent never opens a
   * card itself, it acts for its owner (agents.owner_id), so "unread" through
   * an agent token means "unread for that human" and the agent's own updates
   * keep glowing until the person has looked. A key minted before owner_id
   * existed has no owner, so it gets no read state and nothing glows for it.
   */
  const readerId = (c: Context<AppEnv>): string | null =>
    c.get("user")?.id ?? c.get("agent")?.ownerId ?? null;

  r.get("/boards", guard("read"), async (c) => {
    let boardRows = await db.select().from(boards).orderBy(boards.createdAt);
    if (!boardRows.length) {
      // The kanban is personal: one board, created on demand so the client
      // always has something to show.
      const [created] = await db
        .insert(boards)
        .values({ name: "Personal", spaceId: await personalSpaceId(c.get("user")?.id) })
        .returning();
      logUser(c, "create", `board "${created.name}"`);
      boardRows = [created];
    }
    const statusesByBoard = await loadStatusesForBoards(boardRows.map((b) => b.id));
    const cardRows = await db
      .select({ boardId: cards.boardId })
      .from(cards)
      .where(isNull(cards.archivedAt));
    const counts = new Map<string, number>();
    for (const row of cardRows) {
      counts.set(row.boardId, (counts.get(row.boardId) ?? 0) + 1);
    }
    return c.json({
      boards: boardRows.map((b) => ({
        id: b.id,
        name: b.name,
        spaceId: b.spaceId,
        createdAt: b.createdAt,
        cardCount: counts.get(b.id) ?? 0,
        statuses: (statusesByBoard.get(b.id) ?? [])
          .map(publicStatus)
          .sort((a, cst) => a.position - cst.position),
      })),
    });
  });

  r.post("/boards", guard("write"), async (c) => {
    const parsed = createBoardSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        { error: "invalid_body", message: "Board name is required.", issues: parsed.error.issues },
        400
      );
    }
    // File the board under the creator's personal space. Agents have no
    // owning user, so their boards keep space_id NULL.
    const [board] = await db
      .insert(boards)
      .values({ name: parsed.data.name, spaceId: await personalSpaceId(c.get("user")?.id) })
      .returning();
    await db
      .insert(boardStatuses)
      .values(defaultStatusRows(board.id))
      .onConflictDoNothing();
    logUser(c, "create", `board "${board.name}"`);
    const statuses = await ensureStatuses(board.id);
    return c.json({ board: { ...board, cardCount: 0, statuses: statuses.map(publicStatus) } }, 201);
  });

  r.get("/boards/:boardId", guard("read"), async (c) => {
    const boardId = c.req.param("boardId");
    const [board] = await db.select().from(boards).where(eq(boards.id, boardId));
    if (!board) {
      return c.json({ error: "not_found", message: "No board with that id." }, 404);
    }
    const userId = readerId(c);
    // Two ways to ask for a narrowed payload, never both at once:
    //   ?view=<viewId>  a saved view's stored rules, so an Unread-only view
    //                   survives a reload (the client applies the rules this
    //                   server does not own)
    //   ?filters=[...]  the API-level rule list for callers with no saved view
    //                   and no client, evaluated here and strict about it
    // With neither, the payload is every card, exactly as before.
    let filters: ViewFilterRule[] = [];
    let filterGroups: ViewFilterGroupJson[] = [];
    let filterLogic: "and" | "or" = "and";
    const requestedViewId = c.req.query("view");
    const rawFilters = c.req.query("filters");
    if (requestedViewId && rawFilters) {
      return c.json(
        {
          error: "conflicting_filters",
          message: "Send either ?view=<viewId> or ?filters=<json>, not both.",
        },
        400
      );
    }
    if (rawFilters) {
      const parsed = parseApiFilters(rawFilters, c.req.query("filterLogic"));
      if (parsed.error) return c.json(parsed.error, 400);
      filters = parsed.filters;
      filterLogic = parsed.logic;
    }
    if (requestedViewId) {
      if (!UUID_PATTERN.test(requestedViewId)) {
        return c.json({ error: "not_found", message: "No view with that id." }, 404);
      }
      const [requested] = await db
        .select()
        .from(boardViews)
        .where(eq(boardViews.id, requestedViewId));
      if (!requested || requested.boardId !== boardId) {
        return c.json({ error: "not_found", message: "No view with that id." }, 404);
      }
      const cfg = requested.config as {
        filters?: ViewFilterRule[];
        filterGroups?: ViewFilterGroupJson[];
        filterLogic?: "and" | "or";
      } | null;
      filters = cfg?.filters ?? [];
      filterGroups = cfg?.filterGroups ?? [];
      filterLogic = cfg?.filterLogic === "or" ? "or" : "and";
    }
    // ONE query, with the reader's card_reads row LEFT JOINed in: read state
    // is per user and never fetched per card. A card with no row for this
    // reader is unread (brand new, never opened); the join key (card_id,
    // user_id) is the table's primary key, so there is at most one row per card.
    const cardRows = await db
      .select({ card: cards, lastOpenedAt: cardReads.lastOpenedAt })
      .from(cards)
      .leftJoin(
        cardReads,
        and(
          eq(cardReads.cardId, cards.id),
          userId ? eq(cardReads.userId, userId) : sql`false`
        )
      )
      .where(and(eq(cards.boardId, boardId), isNull(cards.archivedAt)))
      .orderBy(cards.position);
    const visible = cardRows
      .map((row) => ({ ...row, unread: isUnread(row.card, row.lastOpenedAt, userId) }))
      .filter((row) =>
        requestedViewId
          ? viewGroupPasses(row.unread, filters, filterGroups, filterLogic)
          : viewFiltersPass(row.unread, filters, filterLogic)
      );
    const visibleCards = visible.map((row) => row.card);
    const names = await loadAssigneeNamesForCards(visibleCards);
    const blockedIds = await loadBlockedCardIds(visibleCards);
    const customFields = await loadCustomFields(visibleCards.map((cd) => cd.id));
    const linksByCard = await loadCardLinksForCards(visibleCards.map((cd) => cd.id));
    // Two-way relations from the symmetric links table, batched per payload —
    // the board renders them as chips on the card face. Rows whose target no
    // longer resolves were already dropped inside loadRelationsForCards.
    const relationsByCard = await loadRelationsForCards(visibleCards.map((cd) => cd.id));
    // Comment counts, one GROUP BY for the whole payload — the card face
    // renders a pill when a card has at least one comment.
    const commentCounts = await loadCommentCountsForCards(visibleCards.map((cd) => cd.id));
    const fieldRows = await db
      .select()
      .from(fieldDefs)
      .where(eq(fieldDefs.boardId, boardId))
      .orderBy(fieldDefs.position, fieldDefs.createdAt);
    const viewRows = await ensureViews(boardId);
    return c.json({
      board,
      cards: visible.map((row) => ({
        ...publicCard(
          row.card,
          names,
          customFields.get(row.card.id) ?? {},
          blockedIds.has(row.card.id),
          row.unread
        ),
        // Additive: every card carries its link pills, [] when it has none.
        links: linksByCard.get(row.card.id) ?? [],
        relations: relationsByCard.get(row.card.id) ?? [],
        commentCount: commentCounts.get(row.card.id) ?? 0,
      })),
      fields: fieldRows,
      views: viewRows,
    });
  });




  // --- Board statuses (user-managed) ----------------------------------------
  r.get("/boards/:boardId/statuses", guard("read"), async (c) => {
    const boardId = c.req.param("boardId");
    const [board] = await db.select({ id: boards.id }).from(boards).where(eq(boards.id, boardId));
    if (!board) return c.json({ error: "not_found", message: "No board with that id." }, 404);
    const statuses = await ensureStatuses(boardId);
    return c.json({ statuses: statuses.map(publicStatus) });
  });

  r.post("/boards/:boardId/statuses", guard("write"), async (c) => {
    const boardId = c.req.param("boardId");
    const [board] = await db.select({ id: boards.id }).from(boards).where(eq(boards.id, boardId));
    if (!board) return c.json({ error: "not_found", message: "No board with that id." }, 404);
    const parsed = createStatusSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "invalid_body", message: "Invalid status payload.", issues: parsed.error.issues }, 400);
    }
    const statuses = await ensureStatuses(boardId);
    const taken = new Set(statuses.map((row) => row.columnKey));
    const key = uniqueStatusKey(parsed.data.label, taken);
    const position = (statuses[statuses.length - 1]?.position ?? 0) + 1;
    const color = parsed.data.color !== undefined ? parseColorRef(parsed.data.color) : DEFAULT_STATUSES[0].color;
    if (!color) {
      return c.json(
        { error: "invalid_body", message: "Colour must be a hex ref (#0ea5e9) or an RGB ref (rgb(14, 165, 233))." },
        400
      );
    }
    const [row] = await db
      .insert(boardStatuses)
      .values({
        boardId,
        columnKey: key,
        label: parsed.data.label,
        description: parsed.data.description ?? null,
        color,
        ring: parsed.data.ring ?? 0.2,
        archiveAfterDays: parsed.data.archiveAfterDays ?? null,
        position,
      })
      .returning();
    logUser(c, "create", `status "${row.label}" (${row.columnKey})`);
    return c.json({ status: publicStatus(row) }, 201);
  });

  /* The static "reorder" segment MUST be registered before the ":key" PATCH
     below: Hono matches in registration order, so a later registration never
     sees the request — ":key" would swallow PATCH /statuses/reorder as a key
     named "reorder" and answer 404, silently killing the editor's Move
     left / Move right (found by the stage-12C probe: the UI reorder never
     landed). Keep every static sub-path of /statuses above /statuses/:key. */
  r.patch("/boards/:boardId/statuses/reorder", guard("write"), async (c) => {
    const boardId = c.req.param("boardId");
    const [board] = await db.select({ id: boards.id }).from(boards).where(eq(boards.id, boardId));
    if (!board) return c.json({ error: "not_found", message: "No board with that id." }, 404);
    const parsed = reorderStatusesSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "invalid_body", message: "Invalid reorder payload.", issues: parsed.error.issues }, 400);
    }
    const statuses = await ensureStatuses(boardId);
    const allowed = new Set(statuses.map((row) => row.columnKey));
    const order = parsed.data.order;
    if (order.length !== statuses.length) {
      return c.json({ error: "invalid_body", message: "order must include every status key." }, 400);
    }
    for (const key of order) {
      if (!allowed.has(key)) {
        return c.json({ error: "invalid_body", message: `Unknown status key ${key}.` }, 400);
      }
    }
    for (let i = 0; i < order.length; i += 1) {
      await db
        .update(boardStatuses)
        .set({ position: i + 1, updatedAt: new Date() })
        .where(and(eq(boardStatuses.boardId, boardId), eq(boardStatuses.columnKey, order[i])));
    }
    logUser(c, "update", "reordered statuses");
    const refreshed = await ensureStatuses(boardId);
    return c.json({ statuses: refreshed.map(publicStatus) });
  });

  r.patch("/boards/:boardId/statuses/:key", guard("write"), async (c) => {
    const boardId = c.req.param("boardId");
    const key = c.req.param("key");
    const [board] = await db.select({ id: boards.id }).from(boards).where(eq(boards.id, boardId));
    if (!board) return c.json({ error: "not_found", message: "No board with that id." }, 404);
    const parsed = updateStatusSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "invalid_body", message: "Invalid status payload.", issues: parsed.error.issues }, 400);
    }
    const patch: Partial<typeof boardStatuses.$inferInsert> = { updatedAt: new Date() };
    if (parsed.data.label !== undefined) patch.label = parsed.data.label;
    if (parsed.data.description !== undefined) patch.description = parsed.data.description;
    if (parsed.data.ring !== undefined) patch.ring = parsed.data.ring;
    if (parsed.data.archiveAfterDays !== undefined) patch.archiveAfterDays = parsed.data.archiveAfterDays;
    if (parsed.data.color !== undefined) {
      // An unparseable ref is rejected outright — a broken colour must never
      // land in the row and paint an unreadable lane.
      const color = parseColorRef(parsed.data.color);
      if (!color) {
        return c.json(
          { error: "invalid_body", message: "Colour must be a hex ref (#0ea5e9) or an RGB ref (rgb(14, 165, 233))." },
          400
        );
      }
      patch.color = color;
    }
    if (Object.keys(patch).length === 1) {
      const [existing] = await db
        .select()
        .from(boardStatuses)
        .where(and(eq(boardStatuses.boardId, boardId), eq(boardStatuses.columnKey, key)));
      if (!existing) return c.json({ error: "not_found", message: "No status with that key." }, 404);
      return c.json({ status: publicStatus(existing) });
    }
    const [row] = await db
      .update(boardStatuses)
      .set(patch)
      .where(and(eq(boardStatuses.boardId, boardId), eq(boardStatuses.columnKey, key)))
      .returning();
    if (!row) return c.json({ error: "not_found", message: "No status with that key." }, 404);
    logUser(c, "update", `status "${row.label}" (${row.columnKey})`);
    return c.json({ status: publicStatus(row) });
  });

  r.delete("/boards/:boardId/statuses/:key", guard("write"), async (c) => {
    const boardId = c.req.param("boardId");
    const key = c.req.param("key");
    const moveTo = c.req.query("moveTo");
    const [board] = await db.select({ id: boards.id }).from(boards).where(eq(boards.id, boardId));
    if (!board) return c.json({ error: "not_found", message: "No board with that id." }, 404);
    const statuses = await ensureStatuses(boardId);
    if (statuses.length <= 1) {
      return c.json({ error: "last_status", message: "At least one state must remain." }, 400);
    }
    const allowed = new Set(statuses.map((row) => row.columnKey));
    if (!allowed.has(key)) return c.json({ error: "not_found", message: "No status with that key." }, 404);
    if (moveTo && !allowed.has(moveTo)) {
      return c.json({ error: "invalid_body", message: "moveTo must be a valid status key on this board." }, 400);
    }
    const [countRow] = await db
      .select({ count: sql<number>`count(*)` })
      .from(cards)
      .where(
        and(
          eq(cards.boardId, boardId),
          eq(cards.column, asCardColumn(key)),
          isNull(cards.archivedAt)
        )
      );
    const count = Number(countRow?.count ?? 0);
    if (count > 0 && !moveTo) {
      return c.json({ error: "cards_in_status", message: `Move ${count} card(s) first.`, count }, 409);
    }
    if (count > 0 && moveTo) {
      await db
        .update(cards)
        .set({ column: asCardColumn(moveTo), columnEnteredAt: new Date(), updatedAt: new Date() })
        .where(
          and(
            eq(cards.boardId, boardId),
            eq(cards.column, asCardColumn(key)),
            isNull(cards.archivedAt)
          )
        );
    }
    const [removed] = await db
      .delete(boardStatuses)
      .where(and(eq(boardStatuses.boardId, boardId), eq(boardStatuses.columnKey, key)))
      .returning();
    if (!removed) return c.json({ error: "not_found", message: "No status with that key." }, 404);
    logUser(c, "delete", `status "${removed.label}" (${removed.columnKey})`);
    return c.json({ deleted: true, key, moved: count });
  });

  r.get("/boards/:boardId/archived", guard("read"), async (c) => {
    const boardId = c.req.param("boardId");
    const [board] = await db.select({ id: boards.id }).from(boards).where(eq(boards.id, boardId));
    if (!board) return c.json({ error: "not_found", message: "No board with that id." }, 404);
    const cardRows = await db
      .select({ card: cards })
      .from(cards)
      .where(and(eq(cards.boardId, boardId), isNotNull(cards.archivedAt)))
      .orderBy(desc(cards.archivedAt));
    const visibleCards = cardRows.map((row) => row.card);
    const names = await loadAssigneeNamesForCards(visibleCards);
    const blockedIds = await loadBlockedCardIds(visibleCards);
    const customFields = await loadCustomFields(visibleCards.map((cd) => cd.id));
    const linksByCard = await loadCardLinksForCards(visibleCards.map((cd) => cd.id));
    // Two-way relations from the symmetric links table, batched per payload —
    // the board renders them as chips on the card face. Rows whose target no
    // longer resolves were already dropped inside loadRelationsForCards.
    const relationsByCard = await loadRelationsForCards(visibleCards.map((cd) => cd.id));
    // Comment counts, one GROUP BY for the whole payload — the card face
    // renders a pill when a card has at least one comment.
    const commentCounts = await loadCommentCountsForCards(visibleCards.map((cd) => cd.id));
    return c.json({
      cards: visibleCards.map((card) => ({
        ...publicCard(card, names, customFields.get(card.id) ?? {}, blockedIds.has(card.id), false),
        links: linksByCard.get(card.id) ?? [],
        relations: relationsByCard.get(card.id) ?? [],
        commentCount: commentCounts.get(card.id) ?? 0,
      })),
    });
  });

  r.post("/cards/:cardId/restore", guard("write"), async (c) => {
    const cardId = c.req.param("cardId");
    const [existing] = await db.select().from(cards).where(eq(cards.id, cardId));
    if (!existing) return c.json({ error: "not_found", message: "No card with that id." }, 404);
    const statuses = await ensureStatuses(existing.boardId);
    const allowed = new Set(statuses.map((row) => row.columnKey));
    const targetColumn = allowed.has(existing.column) ? existing.column : entryStatusKey(statuses);
    const [card] = await db
      .update(cards)
      .set({ archivedAt: null, column: asCardColumn(targetColumn), columnEnteredAt: new Date(), updatedAt: new Date() })
      .where(eq(cards.id, cardId))
      .returning();
    logUser(c, "update", `restored card "${card.title}"`);
    return c.json({ card: { id: card.id, boardId: card.boardId } });
  });


  // --- Views (tabs) --------------------------------------------------------

  r.get("/boards/:boardId/views", guard("read"), async (c) => {
    const boardId = c.req.param("boardId");
    const [board] = await db.select({ id: boards.id }).from(boards).where(eq(boards.id, boardId));
    if (!board) {
      return c.json({ error: "not_found", message: "No board with that id." }, 404);
    }
    const views = await ensureViews(boardId);
    return c.json({ views });
  });

  /** Reorder the board's view tabs. The body carries the complete left-to-right
   *  order; positions are rewritten as 1..n in one batch. */
  r.post("/boards/:boardId/views/reorder", guard("write"), async (c) => {
    const boardId = c.req.param("boardId");
    const [board] = await db.select({ id: boards.id }).from(boards).where(eq(boards.id, boardId));
    if (!board) {
      return c.json({ error: "not_found", message: "No board with that id." }, 404);
    }

    const parsed = reorderViewsSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        { error: "invalid_body", message: "Invalid reorder payload.", issues: parsed.error.issues },
        400
      );
    }
    const order = parsed.data.order;
    if (order.some((id) => !UUID_PATTERN.test(id))) {
      return c.json(
        { error: "unknown_view", message: "One or more views do not belong to this board." },
        400
      );
    }

    const owned = await db
      .select({ id: boardViews.id })
      .from(boardViews)
      .where(and(eq(boardViews.boardId, boardId), inArray(boardViews.id, order)));
    const ownedIds = new Set(owned.map((row) => row.id));
    if (order.some((id) => !ownedIds.has(id))) {
      return c.json(
        { error: "unknown_view", message: "One or more views do not belong to this board." },
        400
      );
    }

    await Promise.all(
      order.map((id, index) =>
        db
          .update(boardViews)
          .set({ position: index + 1 })
          .where(and(eq(boardViews.id, id), eq(boardViews.boardId, boardId)))
      )
    );
    const views = await ensureViews(boardId);
    logUser(c, "update", "reordered views");
    return c.json({ views });
  });

  r.post("/boards/:boardId/views", guard("write"), async (c) => {
    const boardId = c.req.param("boardId");
    const [board] = await db.select({ id: boards.id }).from(boards).where(eq(boards.id, boardId));
    if (!board) {
      return c.json({ error: "not_found", message: "No board with that id." }, 404);
    }

    const parsed = createViewSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        { error: "invalid_body", message: "Invalid view payload.", issues: parsed.error.issues },
        400
      );
    }
    const body = parsed.data;
    const kind = body.kind ?? (body.viewType === "table" ? "table" : "board");
    const viewType = body.viewType ?? (kind === "table" ? "table" : "kanban");

    const [row] = await db
      .select({ top: max(boardViews.position) })
      .from(boardViews)
      .where(eq(boardViews.boardId, boardId));
    const [view] = await db
      .insert(boardViews)
      .values({
        boardId,
        name: body.name,
        viewType,
        kind,
        position: (row?.top ?? 0) + 1,
      })
      .returning();
    logUser(c, "create", `view "${view.name}"`);
    return c.json({ view }, 201);
  });

  r.patch("/views/:viewId", guard("write"), async (c) => {
    const viewId = c.req.param("viewId");
    const [existing] = await db.select().from(boardViews).where(eq(boardViews.id, viewId));
    if (!existing) {
      return c.json({ error: "not_found", message: "No view with that id." }, 404);
    }

    const parsed = updateViewSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        { error: "invalid_body", message: "Invalid view payload.", issues: parsed.error.issues },
        400
      );
    }
    const body = parsed.data;

    const patch: Partial<typeof boardViews.$inferInsert> = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.kind !== undefined) {
      patch.kind = body.kind;
      if (body.viewType === undefined) {
        patch.viewType = body.kind === "table" ? "table" : "kanban";
      }
    }
    if (body.viewType !== undefined) {
      patch.viewType = body.viewType;
      if (body.kind === undefined) {
        patch.kind = body.viewType === "table" ? "table" : "board";
      }
    }
    if (body.config !== undefined) patch.config = body.config;
    if (body.position !== undefined) patch.position = body.position;

    if (!Object.keys(patch).length) {
      return c.json({ view: existing });
    }
    const [view] = await db.update(boardViews).set(patch).where(eq(boardViews.id, viewId)).returning();
    logUser(c, "update", `view "${view.name}"`);
    return c.json({ view });
  });

  r.delete("/views/:viewId", guard("write"), async (c) => {
    const viewId = c.req.param("viewId");
    const [existing] = await db.select().from(boardViews).where(eq(boardViews.id, viewId));
    if (!existing) {
      return c.json({ error: "not_found", message: "No view with that id." }, 404);
    }
    const siblings = await db
      .select({ id: boardViews.id })
      .from(boardViews)
      .where(eq(boardViews.boardId, existing.boardId));
    if (siblings.length <= 1) {
      return c.json(
        { error: "last_view", message: "A board needs at least one view." },
        400
      );
    }
    await db.delete(boardViews).where(eq(boardViews.id, viewId));
    logUser(c, "delete", `view "${existing.name}"`);
    return c.json({ deleted: true, id: viewId });
  });

  /**
   * Workspace-wide tag removal. Tags are free-form strings hanging off cards
   * (there is no option row anywhere to delete), so "getting rid of a tag"
   * has to sweep every card on the board. Saved-view rules that name the tag
   * and the per-account tag colour map are scrubbed with it, otherwise the tag
   * resurfaces the next time a view is opened or a card is edited.
   */
  r.delete("/boards/:boardId/tags/:tag", guard("write"), async (c) => {
    const boardId = c.req.param("boardId");
    if (!UUID_PATTERN.test(boardId)) {
      return c.json({ error: "not_found", message: "No board with that id." }, 404);
    }
    // Hono hands back the raw segment; tags may contain spaces or %, so
    // decode on a best-effort basis and fall back to the raw value.
    const rawParam = c.req.param("tag") ?? "";
    let tag = rawParam;
    try {
      tag = decodeURIComponent(rawParam);
    } catch {
      tag = rawParam;
    }
    tag = tag.trim().slice(0, MAX_TAG_LENGTH).trim();
    if (!tag) {
      return c.json({ error: "invalid_body", message: "Tag name is required." }, 400);
    }
    const [board] = await db.select({ id: boards.id }).from(boards).where(eq(boards.id, boardId));
    if (!board) {
      return c.json({ error: "not_found", message: "No board with that id." }, 404);
    }

    const touched = (await db.execute(sql`
      update cards
         set tags = coalesce((
           select jsonb_agg(v.value)
             from jsonb_array_elements(cards.tags) as v(value)
            where v.value <> to_jsonb(${tag}::text)
         ), '[]'::jsonb),
         updated_at = now()
       where board_id = ${boardId}::uuid
         and tags @> to_jsonb(${tag}::text)
       returning id
    `)) as unknown as { id: string }[];

    // Saved views: drop rules that named this tag. Only tag-shaped attrs are
    // touched, so a column rule whose value happens to read "backlog" survives.
    const viewRows = await db.select().from(boardViews).where(eq(boardViews.boardId, boardId));
    let viewsScrubbed = 0;
    for (const row of viewRows) {
      const cfg = row.config as {
        filters?: ScrubFilterRule[];
        filterGroups?: ScrubFilterGroup[];
      } | null;
      if (!cfg) continue;
      let filters = cfg.filters;
      let filterGroups = cfg.filterGroups;
      let changed = false;
      if (Array.isArray(filters)) {
        const kept = filters.filter((rule) => !ruleNamesTag(rule, tag));
        if (kept.length !== filters.length) {
          filters = kept;
          changed = true;
        }
      }
      if (Array.isArray(filterGroups)) {
        let groupsChanged = false;
        const next = filterGroups.map((group) => {
          const scrubbed = scrubTagFromGroup(group, tag);
          if (scrubbed.changed) groupsChanged = true;
          return scrubbed.group;
        });
        if (groupsChanged) {
          filterGroups = next;
          changed = true;
        }
      }
      if (!changed) continue;
      await db
        .update(boardViews)
        .set({
          config: {
            ...(cfg as object),
            ...(filters !== undefined ? { filters } : {}),
            ...(filterGroups !== undefined ? { filterGroups } : {}),
          } as never,
        })
        .where(eq(boardViews.id, row.id));
      viewsScrubbed++;
    }

    // The colour map lives in account prefs; a key left behind would colour a
    // future tag of the same name.
    const user = c.get("user");
    if (user) {
      const [prefRow] = await db
        .select({ prefs: userPrefs.prefs })
        .from(userPrefs)
        .where(eq(userPrefs.userId, user.id));
      // UserPrefs only declares backgroundImage; the colour map (and the
      // cockpit/kanban rule keys) are open-ended extensions written as jsonb.
      const prefs = prefRow?.prefs as Record<string, unknown> | undefined;
      const colors = prefs?.tagColors as Record<string, string> | undefined;
      if (colors && Object.prototype.hasOwnProperty.call(colors, tag)) {
        const { [tag]: _dropped, ...rest } = colors;
        await db
          .update(userPrefs)
          .set({ prefs: { ...prefs, tagColors: rest } as never, updatedAt: new Date() })
          .where(eq(userPrefs.userId, user.id));
      }
    }

    logUser(c, "delete", `tag "${tag}" from ${touched.length} card(s)`);
    return c.json({ tag, removed: touched.length, viewsScrubbed });
  });

  r.post("/boards/:boardId/cards", guard("write"), async (c) => {
    const boardId = c.req.param("boardId");
    const [board] = await db.select({ id: boards.id }).from(boards).where(eq(boards.id, boardId));
    if (!board) {
      return c.json({ error: "not_found", message: "No board with that id." }, 404);
    }

    const parsed = createCardSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        { error: "invalid_body", message: "Invalid card payload.", issues: parsed.error.issues },
        400
      );
    }
    const body = parsed.data;

    if (body.assigneeAgentId) {
      const [assignee] = await db
        .select({ id: agents.id })
        .from(agents)
        .where(eq(agents.id, body.assigneeAgentId));
      if (!assignee) {
        return c.json(
          { error: "invalid_assignee", message: "assigneeAgentId does not match an agent." },
          400
        );
      }
    }

    const assigneesCheck = await validateAssigneeIds(body.assignees);
    if (!assigneesCheck.ok) {
      return c.json({ error: assigneesCheck.error, message: assigneesCheck.message }, 400);
    }
    const blockersCheck = await validateBlockerIds(boardId, body.blockedBy);
    if (!blockersCheck.ok) {
      return c.json({ error: blockersCheck.error, message: blockersCheck.message }, 400);
    }

    const statuses = await ensureStatuses(boardId);
    const allowed = new Set(statuses.map((row) => row.columnKey));
    const entry = entryStatusKey(statuses);
    const columnKey = body.column ?? entry;
    if (!allowed.has(columnKey)) {
      return c.json(
        { error: "invalid_column", message: `Unknown state. Valid keys: ${validStatusKeys(statuses)}` },
        400
      );
    }
    const position = body.position ?? (await nextPosition(boardId, columnKey));
    const customFieldIds = Object.keys(body.customFields ?? {});
    const knownFieldIds = await resolveFieldIds(boardId, customFieldIds);
    if (knownFieldIds.length !== customFieldIds.length) {
      return c.json(
        {
          error: "unknown_field",
          message: "One or more customFields ids are not fields of this board.",
        },
        400
      );
    }
    const [card] = await db
      .insert(cards)
      .values({
        boardId,
        title: body.title,
        description: body.description ?? null,
        column: asCardColumn(columnKey),
        priority: body.priority,
        assigneeAgentId: body.assigneeAgentId ?? null,
        dueDate: body.dueDate ? new Date(body.dueDate) : null,
        remindAt: body.remindAt ? new Date(body.remindAt) : null,
        assignedTo: body.assignedTo ?? null,
        tags: normalizeTags(body.tags),
        assignees: assigneesCheck.ids,
        blockedBy: blockersCheck.ids,
        repeat: body.repeat ?? "none",
        repeatWeekday: body.repeatWeekday ?? null,
        repeatOccurrence: body.repeatOccurrence ?? null,
        repeatUntil: body.repeatUntil ? new Date(body.repeatUntil) : null,
        repeatInterval: body.repeatInterval ?? 1,
        dueOffsetMinutes: body.dueOffsetMinutes ?? null,
        remindOffsetMinutes: body.remindOffsetMinutes ?? null,
        position,
      })
      .returning();

    const customFields = await writeCustomFields(card.id, customFieldIds, body.customFields ?? {});
    const names = await loadAssigneeNamesForCards([card]);
    const [blockedCardId] = await loadBlockedCardIds([card]);
    logUser(c, "create", `card "${card.title}"`);
    // A brand-new card has no card_reads row for anyone yet, so it is unread
    // for the session user until they open it (isUnread with no stamp).
    const unread = isUnread(card, null, readerId(c));
    return c.json(
      {
        card: publicCard(card, names, customFields, Boolean(blockedCardId), unread),
      },
      201
    );
  });

  r.patch("/cards/:cardId", guard("write"), async (c) => {
    const cardId = c.req.param("cardId");
    const [existing] = await db.select().from(cards).where(eq(cards.id, cardId));
    if (!existing) {
      return c.json({ error: "not_found", message: "No card with that id." }, 404);
    }

    const parsed = updateCardSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        { error: "invalid_body", message: "Invalid card payload.", issues: parsed.error.issues },
        400
      );
    }
    const body = parsed.data;

    if (body.assigneeAgentId) {
      const [assignee] = await db
        .select({ id: agents.id })
        .from(agents)
        .where(eq(agents.id, body.assigneeAgentId));
      if (!assignee) {
        return c.json(
          { error: "invalid_assignee", message: "assigneeAgentId does not match an agent." },
          400
        );
      }
    }

    // New relations are validated before anything is written, so a bad id
    // never leaves a half-applied update behind.
    let tags: string[] | undefined;
    if (body.tags !== undefined) tags = normalizeTags(body.tags);
    let assignees: string[] | undefined;
    if (body.assignees !== undefined) {
      const check = await validateAssigneeIds(body.assignees);
      if (!check.ok) return c.json({ error: check.error, message: check.message }, 400);
      assignees = check.ids;
    }
    let blockedBy: string[] | undefined;
    if (body.blockedBy !== undefined) {
      const check = await validateBlockerIds(existing.boardId, body.blockedBy, cardId);
      if (!check.ok) return c.json({ error: check.error, message: check.message }, 400);
      // Reject a set that would close a loop (A waits on B and B on A).
      if (await wouldCreateBlockerCycle(existing.boardId, cardId, check.ids)) {
        return c.json(
          {
            error: "invalid_blocker",
            message:
              "That blockedBy would create a cycle: one of those cards already waits on this one.",
          },
          400
        );
      }
      blockedBy = check.ids;
    }

    const statuses = await ensureStatuses(existing.boardId);
    const allowed = new Set(statuses.map((row) => row.columnKey));
    if (body.column !== undefined && !allowed.has(body.column)) {
      return c.json(
        { error: "invalid_column", message: `Unknown state. Valid keys: ${validStatusKeys(statuses)}` },
        400
      );
    }

    const patch: Partial<typeof cards.$inferInsert> = { updatedAt: new Date() };
    if (body.title !== undefined) patch.title = body.title;
    if (body.description !== undefined) patch.description = body.description;
    if (body.column !== undefined) {
      if (body.column !== existing.column) {
        patch.column = asCardColumn(body.column);
        patch.columnEnteredAt = new Date();
        // Entering a closed state completes the card, and that moment has to
        // be recorded separately: `updatedAt` moves for unrelated edits and
        // would fabricate the board's throughput series. Leaving a closed
        // state does not erase it — the completion happened.
        if (isClosedStatusKey(statuses, body.column)) patch.completedAt = new Date();
      }
    }
    if (body.priority !== undefined) patch.priority = body.priority;
    if (body.assigneeAgentId !== undefined) patch.assigneeAgentId = body.assigneeAgentId;
    if (body.dueDate !== undefined) patch.dueDate = body.dueDate ? new Date(body.dueDate) : null;
    if (body.remindAt !== undefined) patch.remindAt = body.remindAt ? new Date(body.remindAt) : null;
    if (body.assignedTo !== undefined) patch.assignedTo = body.assignedTo;
    if (tags !== undefined) patch.tags = tags;
    if (assignees !== undefined) patch.assignees = assignees;
    if (blockedBy !== undefined) patch.blockedBy = blockedBy;
    if (body.repeat !== undefined) patch.repeat = body.repeat;
    if (body.repeatWeekday !== undefined) patch.repeatWeekday = body.repeatWeekday;
    if (body.repeatOccurrence !== undefined) patch.repeatOccurrence = body.repeatOccurrence;
    if (body.repeatUntil !== undefined) {
      patch.repeatUntil = body.repeatUntil ? new Date(body.repeatUntil) : null;
    }
    if (body.repeatInterval !== undefined) patch.repeatInterval = body.repeatInterval;
    if (body.dueOffsetMinutes !== undefined) patch.dueOffsetMinutes = body.dueOffsetMinutes;
    if (body.remindOffsetMinutes !== undefined) patch.remindOffsetMinutes = body.remindOffsetMinutes;
    if (body.position !== undefined) patch.position = body.position;

    // A recurring card marked done spawns its next occurrence. Only a real
    // transition counts, so replaying the same PATCH never double-spawns.
    const completionKey = completionStatusKey(statuses);
    const movedToDone =
      body.column !== undefined &&
      body.column === completionKey &&
      existing.column !== completionKey;

    // Validate the field ids before touching the card, so a bad key does not
    // leave a half-applied update behind.
    const customFieldIds = Object.keys(body.customFields ?? {});
    const knownFieldIds = await resolveFieldIds(existing.boardId, customFieldIds);
    if (knownFieldIds.length !== customFieldIds.length) {
      return c.json(
        {
          error: "unknown_field",
          message: "One or more customFields ids are not fields of this board.",
        },
        400
      );
    }

    const [card] = await db.update(cards).set(patch).where(eq(cards.id, cardId)).returning();

    // Spawn from the freshly updated card so same-request edits carry over.
    const initialColumn = entryStatusKey(statuses);
    const spawned = movedToDone ? await spawnNextOccurrence(card, initialColumn) : null;

    const customFields = await writeCustomFields(
      card.id,
      customFieldIds,
      body.customFields ?? {}
    );

    const names = await loadAssigneeNamesForCards(spawned ? [card, spawned] : [card]);
    const blockedIds = await loadBlockedCardIds(spawned ? [card, spawned] : [card]);
    const userId = readerId(c);
    const lastOpened = await loadLastOpenedAt(
      spawned ? [card.id, spawned.id] : [card.id],
      userId
    );
    logUser(c, "update", `card "${card.title}"`);
    return c.json({
      card: publicCard(
        card,
        names,
        customFields,
        blockedIds.has(card.id),
        isUnread(card, lastOpened.get(card.id), userId)
      ),
      // The spawned occurrence is brand new, so nobody has opened it yet.
      spawned: spawned
        ? publicCard(spawned, names, {}, blockedIds.has(spawned.id), isUnread(spawned, null, userId))
        : null,
    });
  });

  // Move = change column and/or position (used by drag-and-drop).
  r.patch("/cards/:cardId/move", guard("write"), async (c) => {
    const cardId = c.req.param("cardId");
    const [existing] = await db.select().from(cards).where(eq(cards.id, cardId));
    if (!existing) {
      return c.json({ error: "not_found", message: "No card with that id." }, 404);
    }

    const parsed = moveCardSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        { error: "invalid_body", message: "column is required.", issues: parsed.error.issues },
        400
      );
    }
    const { column, position } = parsed.data;
    const statuses = await ensureStatuses(existing.boardId);
    const allowed = new Set(statuses.map((row) => row.columnKey));
    if (!allowed.has(column)) {
      return c.json(
        { error: "invalid_column", message: `Unknown state. Valid keys: ${validStatusKeys(statuses)}` },
        400
      );
    }
    const completionKey = completionStatusKey(statuses);
    const initialColumn = entryStatusKey(statuses);
    const newPosition = position ?? (await nextPosition(existing.boardId, column));
    const setValues: Partial<typeof cards.$inferInsert> = {
      column: asCardColumn(column),
      position: newPosition,
      updatedAt: new Date(),
    };
    if (column !== existing.column) {
      setValues.columnEnteredAt = new Date();
      // Drag-and-drop is the same completion signal as a PATCH /column: the
      // moment of entry is what the board's throughput tile counts. The closed
      // rule includes the completion state even with its timer off, so this
      // can never disagree with what Done · 7d counts.
      if (isClosedStatusKey(statuses, column)) setValues.completedAt = new Date();
    }
    const [card] = await db
      .update(cards)
      .set(setValues)
      .where(eq(cards.id, cardId))
      .returning();

    // Drag-and-drop into done is the same completion signal as a PATCH.
    const spawned =
      column === completionKey && existing.column !== completionKey
        ? await spawnNextOccurrence(card, initialColumn)
        : null;

    const customFields = await loadCardCustomFields(card.id);
    const names = await loadAssigneeNamesForCards(spawned ? [card, spawned] : [card]);
    const blockedIds = await loadBlockedCardIds(spawned ? [card, spawned] : [card]);
    const userId = readerId(c);
    const lastOpened = await loadLastOpenedAt(
      spawned ? [card.id, spawned.id] : [card.id],
      userId
    );
    logUser(c, "move", `card "${card.title}" to ${column}`);
    return c.json({
      card: publicCard(
        card,
        names,
        customFields,
        blockedIds.has(card.id),
        isUnread(card, lastOpened.get(card.id), userId)
      ),
      // The spawned occurrence is brand new, so nobody has opened it yet.
      spawned: spawned
        ? publicCard(spawned, names, {}, blockedIds.has(spawned.id), isUnread(spawned, null, userId))
        : null,
    });
  });

  /**
   * Mark one card as opened by the session user: the read marker (card_reads)
   * for this user moves to now(), so the card stops reading as unread until it
   * changes again. Idempotent by construction (the row is keyed by
   * (card_id, user_id) and the write is an upsert of last_opened_at), and only
   * the caller's own row is touched: read state is per user. A missing card is
   * a 404, the same as the neighbouring card routes. Mounted on the agent API
   * too, where it answers 403 instead of writing (see below).
   */
  r.post("/cards/:cardId/read", guard("write"), async (c) => {
    // Read state belongs to a person, so an agent token never stamps it. An
    // agent reads the board as its owner, and a cron marking cards read on
    // that owner's behalf would clear the very markers this exists to show.
    if (auth === "agent") {
      return c.json(
        {
          error: "read_state_is_per_user",
          message: "Only a signed-in user can mark a card read; read state belongs to the account owner.",
        },
        403
      );
    }
    const cardId = c.req.param("cardId");
    if (!UUID_PATTERN.test(cardId)) {
      return c.json({ error: "not_found", message: "No card with that id." }, 404);
    }
    const [existing] = await db.select({ id: cards.id }).from(cards).where(eq(cards.id, cardId));
    if (!existing) {
      return c.json({ error: "not_found", message: "No card with that id." }, 404);
    }
    const userId = readerId(c);
    // The session user is set by requireUserSession, which guard() already
    // ran; the null check only keeps a stamp from ever writing without one.
    if (userId) {
      await db.execute(sql`
        insert into card_reads (card_id, user_id, last_opened_at)
        values (${cardId}::uuid, ${userId}::uuid, now())
        on conflict (card_id, user_id) do update set last_opened_at = excluded.last_opened_at
      `);
    }
    // A read is not an activity-worthy write, so no logUser row here.
    return c.body(null, 204);
  });

  r.delete("/cards/:cardId", guard("write"), async (c) => {
    const cardId = c.req.param("cardId");
    const [existing] = await db
      .select({ id: cards.id, boardId: cards.boardId })
      .from(cards)
      .where(eq(cards.id, cardId));
    const deleted = await db
      .delete(cards)
      .where(eq(cards.id, cardId))
      .returning({ id: cards.id, title: cards.title });
    if (!deleted.length) {
      return c.json({ error: "not_found", message: "No card with that id." }, 404);
    }
    // Drop the card's links in the same request: the relationship table is
    // polymorphic, so nothing else would clean these rows up.
    await deleteLinksFor("card", cardId);
    // Scrub the dead id out of every sibling's blockedBy: a leftover reference
    // would keep the board "unblocked" but the relations list would show a
    // ghost id. Only the arrays that mention it are rewritten, and updatedAt is
    // left alone so deleting one card does not reshuffle the others.
    if (existing) {
      const siblings = await db
        .select({ id: cards.id, blockedBy: cards.blockedBy })
        .from(cards)
        .where(eq(cards.boardId, existing.boardId));
      for (const sibling of siblings) {
        const blockers = sibling.blockedBy ?? [];
        if (!blockers.includes(cardId)) continue;
        await db
          .update(cards)
          .set({ blockedBy: blockers.filter((id) => id !== cardId) })
          .where(eq(cards.id, sibling.id));
      }
    }
    logUser(c, "delete", `card "${deleted[0].title}"`);
    return c.json({ deleted: true, id: cardId });
  });

  /**
   * Task reminders for the Calendar: cards with a remind_at inside the range.
   * Read-only merge material — the calendar never writes events from these.
   */
  r.get("/kanban-reminds", guard("read"), async (c) => {
    const fromRaw = c.req.query("from") ?? "";
    const toRaw = c.req.query("to") ?? "";
    const from = new Date(fromRaw);
    const to = new Date(toRaw);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
      return c.json(
        { error: "invalid_range", message: "from and to must be ISO datetimes." },
        400
      );
    }
    const rows = await db
      .select({
        id: cards.id,
        boardId: cards.boardId,
        title: cards.title,
        column: cards.column,
        remindAt: cards.remindAt,
        assignedTo: cards.assignedTo,
      })
      .from(cards)
      .where(and(gte(cards.remindAt, from), lte(cards.remindAt, to)))
      .orderBy(cards.remindAt);
    return c.json({
      reminds: rows
        .filter((row) => row.remindAt !== null)
        .map((row) => ({
          id: row.id,
          boardId: row.boardId,
          title: row.title,
          column: row.column,
          assignedTo: row.assignedTo,
          remindAt: row.remindAt!,
        })),
    });
  });

  return r;
}

export const userKanbanRoutes = kanbanRoutes("user");
export const agentKanbanRoutes = kanbanRoutes("agent");
