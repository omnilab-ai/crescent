import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";

/**
 * Scope sections an agent token can be granted. `comms` is the agent-facing
 * Comms feed (POST/GET /api/agent/notifications): a grant lets that agent push
 * notifications into its owner's feed and read the feed back.
 */
export const SECTIONS = ["kanban", "calendar", "vault", "docs", "admin", "comms"] as const;
export type Section = (typeof SECTIONS)[number];

// Sections that can appear on an activity_log row. Wider than SECTIONS (scopes)
// because logins/logouts and cockpit-level reads have no scope row of their own.
export const ACTIVITY_SECTIONS = [
  "kanban",
  "calendar",
  "agents",
  "vault",
  "docs",
  "admin",
  "comms",
  "cockpit",
] as const;
export type ActivitySection = (typeof ACTIVITY_SECTIONS)[number];

export const ACTIVITY_ACTIONS = [
  "login",
  "logout",
  "create",
  "update",
  "move",
  "delete",
  "revoke",
  "activate",
  "scope_change",
  "api_call",
] as const;
export type ActivityAction = (typeof ACTIVITY_ACTIONS)[number];

export const CARD_COLUMNS = ["inbox", "backlog", "doing", "review", "done"] as const;
export type CardColumn = (typeof CARD_COLUMNS)[number];

export const EVENT_KINDS = ["event", "reminder", "deadline"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/**
 * Endpoint kinds a `links` row can join. `links` is polymorphic on purpose:
 * a relationship stores its two ends as (type, id) pairs so cards, workspace
 * pages and calendar events share one symmetric table.
 */
export const LINK_TYPES = ["card", "page", "event"] as const;
export type LinkType = (typeof LINK_TYPES)[number];

/**
 * Recurrence rules for calendar events, mirroring the Aura calendar model.
 *
 * - none: a single occurrence
 * - daily / weekly / monthly / yearly: fixed-interval series
 * - monthly-weekday: the Nth weekday of the month, e.g. 2nd Tuesday
 *   (weekday 0=Sun..6=Sat, occurrence 1=first..5=fifth, -1=last)
 */
export const REPEAT_RULES = [
  "none",
  "daily",
  "weekly",
  "monthly",
  "monthly-weekday",
  "yearly",
] as const;
export type RepeatRule = (typeof REPEAT_RULES)[number];

/**
 * Custom field types a user can add to a board, Notion-database style.
 *
 * - date: "YYYY-MM-DD"
 * - time: "HH:MM"
 * - select / multi_select: option ids taken from field_defs.options
 * - agent: an agent uuid
 * - member: a free-text team-member label (e.g. a person's name)
 */
export const FIELD_TYPES = [
  "date",
  "time",
  "select",
  "multi_select",
  "agent",
  "member",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export const users = pgTable("users", {
  id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  // Optional display names. Nullable, no defaults: a user may never set them,
  // in which case every surface falls back to the email local part
  // (see lib/displayName.ts). `email` stays the login/uniqueness identifier.
  firstName: text("first_name"),
  middleName: text("middle_name"),
  lastName: text("last_name"),
  /**
   * Account-level UI language ("en", "en-GB", "pt-BR"). NULL means "follow the
   * browser"; the client is the only thing that interprets it, the server just
   * stores what PATCH /auth/profile validated.
   */
  locale: text("locale"),
  /** Account-default IANA timezone; NULL = follow the browser. */
  timezone: text("timezone"),
  /**
   * First day of the calendar week: 0 = Sunday, 1 = Monday. Never NULL — the
   * default of 1 preserves the Monday-first behaviour every existing account
   * had before the switch existed.
   */
  weekStart: smallint("week_start").notNull().default(1),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const sessions = pgTable("sessions", {
  token: text("token").primaryKey(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * Spaces are the container everything is filed under: boards, events and pages
 * carry a `space_id` from day one so a later team/shared-space feature is a new
 * row, not a migration.
 *
 * Every user gets exactly one PRIVATE personal space, created lazily by
 * lib/spaces.ts (and swept for all users at boot). The partial unique index on
 * (owner_id) WHERE kind = 'personal' is what makes that create idempotent and
 * race-safe. `kind` stays open ('personal' today) so 'team' / 'shared' can be
 * added without reshaping rows.
 */
export const SPACE_KINDS = ["personal", "team", "shared"] as const;
export type SpaceKind = (typeof SPACE_KINDS)[number];

export const spaces = pgTable(
  "spaces",
  {
    id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull().default("Personal"),
    kind: text("kind").$type<SpaceKind>().default("personal").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("spaces_owner_idx").on(t.ownerId),
    index("spaces_kind_idx").on(t.kind),
    // One personal space per user; also the ON CONFLICT target for
    // "resolve-or-create" so two concurrent requests cannot race a duplicate.
    uniqueIndex("spaces_personal_owner_uidx")
      .on(t.ownerId)
      .where(sql`${t.kind} = 'personal'`),
  ]
);

/**
 * Membership of a space. The owner is a member with role 'owner' so that read
 * paths can be written once against membership instead of two columns. Sharing
 * (space_members / resource ACLs) is a later layer; the table exists now so it
 * can ship without reshaping.
 */
export const spaceMembers = pgTable(
  "space_members",
  {
    spaceId: uuid("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").$type<"owner" | "member">().default("owner").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.spaceId, t.userId], name: "space_members_pk" }),
    index("space_members_user_idx").on(t.userId),
  ]
);

/**
 * Friendships are bidirectional but stored as a single directed request row:
 * requester asks, addressee accepts. Both sides read the relationship by
 * probing both columns, so there is never a mirrored duplicate row.
 *
 * status: pending -> accepted | declined; 'blocked' is the terminal "do not
 * contact" state. UNIQUE(requester_id, addressee_id) stops duplicate asks in
 * the same direction, and the partial unique index on the normalised pair
 * (least, greatest) WHERE status = 'accepted' stops a reciprocal accepted pair
 * from existing in both directions.
 */
export const FRIENDSHIP_STATUSES = ["pending", "accepted", "declined", "blocked"] as const;
export type FriendshipStatus = (typeof FRIENDSHIP_STATUSES)[number];

export const friendships = pgTable(
  "friendships",
  {
    id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
    requesterId: uuid("requester_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    addresseeId: uuid("addressee_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: text("status").$type<FriendshipStatus>().default("pending").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    respondedAt: timestamp("responded_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("friendships_pair_uidx").on(t.requesterId, t.addresseeId),
    // Direction-free uniqueness for accepted pairs.
    uniqueIndex("friendships_accepted_pair_uidx")
      .on(sql`least(${t.requesterId}, ${t.addresseeId})`, sql`greatest(${t.requesterId}, ${t.addresseeId})`)
      .where(sql`${t.status} = 'accepted'`),
    index("friendships_addressee_idx").on(t.addresseeId, t.status),
    index("friendships_requester_idx").on(t.requesterId, t.status),
    check("friendships_status_chk", sql`${t.status} in ('pending','accepted','declined','blocked')`),
    check("friendships_no_self_chk", sql`${t.requesterId} <> ${t.addresseeId}`),
  ]
);

export const agents = pgTable("agents", {
  id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
  name: text("name").notNull().unique(),
  tokenHash: text("token_hash").notNull().unique(),
  active: boolean("active").default(true).notNull(),
  /**
   * Which credentials this agent may read.
   *
   * `tags` (default) — access is the intersection of an item's tags with the
   * agent's vault_grants allowlist. The EMPTY tag in that allowlist grants the
   * untagged credentials no named tag can ever reach.
   * `all` — the allowlist is ignored outright, so a tag created tomorrow and a
   * credential saved tomorrow are readable with no further configuration.
   *
   * A column rather than a sentinel grant row: the mode stays legible in the
   * schema and cannot be shadowed by a real tag string.
   */
  vaultAccess: text("vault_access").$type<"tags" | "all">().default("tags").notNull(),
  /**
   * The human this key belongs to. Set from the session user that created the
   * agent, so agent-initiated writes know whose data to touch — the Comms feed
   * in particular (a notification always belongs to exactly one user's feed).
   *
   * Nullable: keys created before this column existed have no recorded owner.
   * SET NULL on user delete, so removing an account never orphans/blocks agent
   * rows (their tokens simply stop having an owner-scoped Comms feed).
   */
  ownerId: uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
});

export const scopes = pgTable(
  "scopes",
  {
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    section: text("section").$type<Section>().notNull(),
    canRead: boolean("can_read").default(false).notNull(),
    canWrite: boolean("can_write").default(false).notNull(),
  },
  (t) => [primaryKey({ columns: [t.agentId, t.section], name: "scopes_agent_section_pk" })]
);

export const boards = pgTable(
  "boards",
  {
    id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
    name: text("name").notNull(),
    /**
     * Invisible container. Nullable on purpose: rows that predate spaces (or
     * were created by an agent, which has no owning user) stay NULL rather than
     * blocking a write. Cards inherit the board's space, so cards have no
     * space_id of their own.
     */
    spaceId: uuid("space_id").references(() => spaces.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("boards_space_idx").on(t.spaceId)]
);

/**
 * Recurring task TEMPLATES.
 *
 * This is the thing the owner manages; a card is never the template. The
 * legacy per-card repeat columns on `cards` are dead (kept only because
 * dropping them is a destructive migration we do not need) — recurrence is
 * read and written here exclusively.
 *
 * `starts_at` is computed from the rule and the moment the template is
 * created; it is never user-typed. `next_at` is the next occurrence still
 * owed, and the interval sweep in lib/recurringSweep.ts materialises it into a
 * card at that instant. When the next occurrence would fall past `until`, the
 * template is marked paused (nothing further is owed) rather than advancing
 * past the end of the series.
 */
export const recurringTasks = pgTable(
  "recurring_tasks",
  {
    id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
    boardId: uuid("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description"),
    /** Lane key occurrences land in; validated against board_statuses. */
    column: text("column").notNull(),
    priority: integer("priority").default(0).notNull(),
    tags: text("tags").array().default(sql`'{}'::text[]`).notNull(),
    /** Same shape as cards.assignees: "user" and/or agent ids. */
    assignees: jsonb("assignees").$type<string[]>().default(sql`'[]'::jsonb`).notNull(),
    rule: text("rule").$type<RepeatRule>().notNull(),
    interval: integer("interval").default(1).notNull(),
    /** 0=Sun..6=Sat on the Hong Kong calendar, used by weekly / monthly-weekday. */
    weekday: integer("weekday"),
    /** 1=first..5=fifth, -1=last, used by monthly-weekday. */
    occurrence: integer("occurrence"),
    /**
     * The rule's clock, on the HONG KONG calendar: minutes after 00:00 HKT.
     * 540 = 09:00 HKT. Stored explicitly because a series' time of day must
     * not be an accident of when the template happened to be created.
     */
    atMinutes: integer("at_minutes").default(540).notNull(),
    /** Day of month on the Hong Kong calendar, 1..31. Monthly and yearly only. */
    dayOfMonth: integer("day_of_month"),
    /** Month on the Hong Kong calendar, 1..12. Yearly only. */
    monthOfYear: integer("month_of_year"),
    /** End of the series (inclusive UTC day). Null = never ends. */
    until: timestamp("until", { withTimezone: true }),
    /** First scheduled occurrence; computed, never user-typed. */
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    /** The next occurrence still owed. */
    nextAt: timestamp("next_at", { withTimezone: true }).notNull(),
    paused: boolean("paused").default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("recurring_tasks_board_idx").on(t.boardId),
    // The sweep's only predicate: unpaused templates whose next occurrence is due.
    index("recurring_tasks_due_idx")
      .on(t.nextAt)
      .where(sql`${t.paused} = false`),
    check(
      "recurring_tasks_rule_chk",
      sql`${t.rule} in ('none','daily','weekly','monthly','monthly-weekday','yearly')`
    ),
    check("recurring_tasks_at_minutes_chk", sql`${t.atMinutes} between 0 and 1439`),
    check(
      "recurring_tasks_dom_chk",
      sql`${t.dayOfMonth} is null or ${t.dayOfMonth} between 1 and 31`
    ),
    check(
      "recurring_tasks_moy_chk",
      sql`${t.monthOfYear} is null or ${t.monthOfYear} between 1 and 12`
    ),
  ]
);

export const cards = pgTable(
  "cards",
  {
    id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
    boardId: uuid("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description"),
    column: text("column").$type<CardColumn>().default("inbox").notNull(),
    priority: integer("priority").default(0).notNull(),
    assigneeAgentId: uuid("assignee_agent_id").references(() => agents.id, {
      onDelete: "set null",
    }),
    dueDate: timestamp("due_date", { withTimezone: true }),
    /** datetime-local reminder surfaced on the Calendar as a task reminder. */
    remindAt: timestamp("remind_at", { withTimezone: true }),
    /** Free-form assignee stored as a string: "user" (Me) or an agent id. */
    assignedTo: text("assigned_to"),
    /**
     * Free-form string tags. The API trims/dedupes/caps them, so rows are
     * always a clean list. Empty list is the default (old rows need no backfill).
     */
    tags: jsonb("tags").$type<string[]>().default(sql`'[]'::jsonb`).notNull(),
    /**
     * Multi-assignee: "user" (Me) and/or agent ids. When empty, readers fall
     * back to the legacy `assignedTo` / `assigneeAgentId` columns.
     */
    assignees: jsonb("assignees").$type<string[]>().default(sql`'[]'::jsonb`).notNull(),
    /**
     * First-class blockers: ids of other cards on the same board that gate this
     * one. The API validates every id against the board; the derived `blocked`
     * flag is computed at read time from the blockers' columns.
     */
    blockedBy: jsonb("blocked_by").$type<string[]>().default(sql`'[]'::jsonb`).notNull(),
    /**
     * Recurrence for recurring tasks, mirroring the events model: when the card
     * is marked done the API spawns the next occurrence as a fresh card.
     * `repeatInterval` (events have no equivalent) makes "every N units" work.
     */
    repeat: text("repeat").$type<RepeatRule>().default("none").notNull(),
    /** 0=Sun..6=Sat. Used by monthly-weekday (and available for weekly). */
    repeatWeekday: integer("repeat_weekday"),
    /** 1=first..5=fifth, -1=last. Used by monthly-weekday. */
    repeatOccurrence: integer("repeat_occurrence"),
    /** End of the series (inclusive). Null = series never ends. */
    repeatUntil: timestamp("repeat_until", { withTimezone: true }),
    /** Step size for the rule, in days/weeks/months/years. */
    repeatInterval: integer("repeat_interval").default(1).notNull(),
    /**
     * The recurring template this card was materialised from, and the exact
     * occurrence instant it represents. A card created by hand has both NULL.
     * The unique index on the pair below is what makes double-materialisation
     * structurally impossible.
     */
    recurringId: uuid("recurring_id").references(() => recurringTasks.id, {
      onDelete: "set null",
    }),
    occurrenceAt: timestamp("occurrence_at", { withTimezone: true }),
    /**
     * Deadlines for a recurring task are RELATIVE to the moment the occurrence
     * is created, not carried forward from the previous occurrence.
     *
     * Advancing the previous absolute due date is how a recurring task ends up
     * permanently in the past: complete a daily report three days late and the
     * next occurrence is still due before you started. Both fields are minute
     * offsets from the occurrence's own `createdAt` (the spawn anchor), which
     * is also the only anchor that survives "the series started long ago".
     *
     * NULL means the card uses an absolute `dueDate` / `remindAt` instead, so
     * one-off tasks and legacy rows keep working unchanged. When a card has a
     * repeat rule AND an offset, the offset wins.
     */
    dueOffsetMinutes: integer("due_offset_minutes"),
    remindOffsetMinutes: integer("remind_offset_minutes"),
    /**
     * Where a RECURRING card's next occurrence lands. NULL = the board's entry
     * state, which is what every legacy card does (and what the popup used to
     * hard-code at the call sites). Set by the recurring-task dialog, validated
     * against the board's live states on PATCH, and re-checked at spawn time:
     * a lane deleted under the series falls back to the entry state instead of
     * the occurrence vanishing into a key no status owns.
     */
    spawnColumn: text("spawn_column"),
    position: doublePrecision("position").default(0).notNull(),
    /**
     * When the card last entered its current state — the anchor for a state's
     * archive timer. Set on create and on every column change (so a timer
     * resets when a card re-enters the state). Additive column, backfilled
     * from updated_at at migration time.
     */
    columnEnteredAt: timestamp("column_entered_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    /**
     * Set when the state's archive timer fires (card leaves the board into the
     * archived view). NULL = live. A separate sweep hard-deletes rows archived
     * 30+ days ago — archive first, purge later, nothing vanishes on the spot.
     */
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("cards_board_column_idx").on(t.boardId, t.column),
    // One card per template per occurrence. NULL recurring_id rows (every
    // ordinary card) are unaffected: Postgres treats NULLs as distinct.
    uniqueIndex("cards_recurring_occurrence_uidx").on(t.recurringId, t.occurrenceAt),
  ]
);

/**
 * User-defined fields for a board ("columns" in the Notion sense). `options`
 * holds the choice list for select/multi_select; the other types leave it [].
 */
export const fieldDefs = pgTable("field_defs", {
  id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
  boardId: uuid("board_id")
    .notNull()
    .references(() => boards.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  type: text("type").$type<FieldType>().notNull(),
  options: jsonb("options")
    .$type<{ id: string; label: string }[]>()
    .default(sql`'[]'::jsonb`)
    .notNull(),
  position: doublePrecision("position").default(0).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * Per-card values for the fields above. The value shape depends on the field
 * type (see FieldType) but is stored as raw jsonb, so new field types need no
 * migration. Deleting a field definition cascades its values away.
 */
export const cardFieldValues = pgTable(
  "card_field_values",
  {
    cardId: uuid("card_id")
      .notNull()
      .references(() => cards.id, { onDelete: "cascade" }),
    fieldId: uuid("field_id")
      .notNull()
      .references(() => fieldDefs.id, { onDelete: "cascade" }),
    value: jsonb("value").notNull(),
  },
  (t) => [primaryKey({ columns: [t.cardId, t.fieldId], name: "card_field_values_pk" })]
);

/**
 * A saved view's filter rules can nest. The root group is the historic
 * `{ filters, filterLogic }` pair; `filterGroups` holds only its sub-groups,
 * so a config written before groups existed still reads exactly as before.
 * Recursive by design — there is no depth cap anywhere.
 */
type ViewFilterGroupJson = {
  mode?: "and" | "or";
  rules?: { attr: string; op: string; value?: string | null }[];
  groups?: ViewFilterGroupJson[];
};

/**
 * Tabs over the same board: every view is a saved board configuration (which
 * column to group by, how to sort). The cards are shared, the view config is
 * not — same idea as a Notion database with several views.
 */
export const boardViews = pgTable("board_views", {
  id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
  boardId: uuid("board_id")
    .notNull()
    .references(() => boards.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  viewType: text("view_type").$type<"kanban" | "table">().default("kanban").notNull(),
  /** Presentation of the view: lanes ("board") or the editable table. */
  kind: text("kind").$type<"board" | "table">().default("table").notNull(),
  config: jsonb("config")
    .$type<{
      column?: string;
      sort?: "position" | "priority" | "due" | "created";
      /** Root filter rules the client applies client-side. */
      filters?: { attr: string; op: string; value?: string | null }[];
      /** Root group's sub-groups; recursive, no depth cap. */
      filterGroups?: ViewFilterGroupJson[];
      /** Client-side sort rules, applied in order. */
      sorts?: { attr: string; dir: "asc" | "desc" }[];
      /** How the root group's children combine; omitted means "and". */
      filterLogic?: "and" | "or";
    }>()
    .default(sql`'{}'::jsonb`)
    .notNull(),
  position: doublePrecision("position").default(0).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const events = pgTable("events", {
  id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
  title: text("title").notNull(),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
  kind: text("kind").$type<EventKind>().default("event").notNull(),
  notes: text("notes"),
  /**
   * Separate end instant. Null means the event is open-ended (or all-day,
   * where the day itself carries the meaning).
   */
  endsAt: timestamp("ends_at", { withTimezone: true }),
  allDay: boolean("all_day").default(false).notNull(),
  /**
   * Recurrence rule for the series. Rows are stored raw: the API never
   * expands occurrences server-side, the client does that from the rule
   * plus `excludedDates`.
   */
  repeat: text("repeat").$type<RepeatRule>().default("none").notNull(),
  /** 0=Sun..6=Sat. Used by monthly-weekday (and available for weekly). */
  repeatWeekday: integer("repeat_weekday"),
  /** 1=first..5=fifth, -1=last. Used by monthly-weekday. */
  repeatOccurrence: integer("repeat_occurrence"),
  /** End of the series (inclusive). Null = series never ends. */
  repeatUntil: timestamp("repeat_until", { withTimezone: true }),
  /** Instance exceptions: "YYYY-MM-DD" dates skipped in the series. */
  excludedDates: jsonb("excluded_dates")
    .$type<string[]>()
    .default(sql`'[]'::jsonb`)
    .notNull(),
  /** UI accent colour (hex). */
  color: text("color"),
  /**
   * IANA zone the event is anchored in (e.g. "Asia/Hong_Kong"). The wall-clock
   * date+time the user typed is interpreted in this zone; NULL means "whoever
   * is looking at it", which is the browser's own zone. Storing it keeps a 9pm
   * dinner at 9pm when the same row is read from another zone, and lets an
   * agent write an event in the owner's zone without guessing.
   */
  timezone: text("timezone"),
  /** Invisible container; NULL for rows that predate spaces / agent writes. */
  spaceId: uuid("space_id").references(() => spaces.id, { onDelete: "cascade" }),
  /**
   * The kanban card this event is hard-linked to, when it was materialised from
   * a card's `remind_at` / `due_date`. NULL for ordinary calendar events.
   * ON DELETE CASCADE: removing the card removes the event it owned, while the
   * event DELETE path clears the matching card field first.
   */
  cardId: uuid("card_id").references(() => cards.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("events_space_idx").on(t.spaceId),
    index("events_card_idx").on(t.cardId),
  ]
);

/** A card owns its linked reminder/deadline events (one relation each way). */
export const cardsRelations = relations(cards, ({ many }) => ({
  events: many(events),
}));

export const eventsRelations = relations(events, ({ one }) => ({
  card: one(cards, {
    fields: [events.cardId],
    references: [cards.id],
  }),
}));

/**
 * Append-only activity trail behind the Cockpit heatmap.
 *
 * actor_type decides which FK is set ('user' rows carry user_id, 'agent' rows
 * carry agent_id); both FKs are nullable so a hard-deleted actor never blocks a
 * write. FKs are ON DELETE SET NULL: the audit row survives, the aggregate
 * endpoint simply omits rows whose actor no longer exists.
 */
export const activityLog = pgTable(
  "activity_log",
  {
    id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
    actorType: text("actor_type").$type<"user" | "agent">().notNull(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    agentId: uuid("agent_id").references(() => agents.id, { onDelete: "set null" }),
    section: text("section").$type<ActivitySection>().notNull(),
    action: text("action").$type<ActivityAction>().notNull(),
    detail: text("detail"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("activity_log_created_at_idx").on(t.createdAt)]
);

/**
 * Per-user UI preferences. One row per user (user_id is the primary key), so
 * "unique user_id" and "at most one row" are the same guarantee. `prefs` is a
 * jsonb bag so later phases can add keys without a migration.
 */
export const userPrefs = pgTable("user_prefs", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  prefs: jsonb("prefs")
    .$type<UserPrefs>()
    .default(sql`'{}'::jsonb`)
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** One declared column in a table entry's `data` payload. */
export type PageEntryColumnType = "text" | "number" | "date" | "select" | "url";
export type PageEntryColumn = {
  /** Stable, agent-friendly key: ^[a-z][a-z0-9_]{0,23}$. */
  key: string;
  label: string;
  type: PageEntryColumnType;
  /** Only select columns carry an option list. */
  options?: string[];
};
/** `pages.data` for kind=table, and the field definitions of a ledger. Cell
 *  values are always strings on the wire. A ledger's rows live in ledger_rows;
 *  a legacy table's rows still live here until migrateLedgerRows promotes
 *  them (the jsonb is kept as the rollback). */
export type PageEntryData = {
  columns: PageEntryColumn[];
  rows: Record<string, string>[];
};

/**
 * Workstation entries. One row is one node: a markdown note, an HTML fragment,
 * an image, a table/ledger or a folder. `parent_id` is the tree — membership
 * is never derived from `folder` any more. The path agents and search read
 * (`/Tokyo Trip/Booking/Bookings`) is computed by walking `parent_id` (see
 * lib/nodePath.ts), so a rename writes nothing on a descendant.
 *
 * `folder` is a legacy denormalised slash label kept for rollback and the
 * untouched legacy read paths; node routes never write it for membership.
 * `content` is the frozen legacy block array; the entry model does not read or
 * write it.
 */
export const pages = pgTable(
  "pages",
  {
    id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
    parentId: uuid("parent_id").references((): AnyPgColumn => pages.id, {
      onDelete: "cascade",
    }),
    title: text("title").notNull().default("Untitled"),
    icon: text("icon"),
    /** Legacy block array, frozen. Kept so a rollback still has its data. */
    content: jsonb("content")
      .$type<unknown[]>()
      .default(sql`'[]'::jsonb`)
      .notNull(),
    /** text | html | image | table | folder | ledger. */
    kind: text("kind").notNull().default("text"),
    /**
     * Legacy slash path, '' = root. Denormalised label only: the tree is
     * `parent_id`, and no node route writes this column.
     */
    folder: text("folder").notNull().default(""),
    /** Markdown (text), HTML fragment (html), or a caption (image/table). */
    body: text("body").notNull().default(""),
    /** kind=table (legacy rows) or ledger (field definitions; rows are in
     *  ledger_rows). Never both: a ledger's rows are promoted out of here. */
    data: jsonb("data").$type<PageEntryData | null>(),
    /** kind=image only: the attachment row that holds the bytes. */
    mediaId: uuid("media_id").references((): AnyPgColumn => pageAttachments.id, {
      onDelete: "set null",
    }),
    pinned: boolean("pinned").notNull().default(false),
    /** Optimistic concurrency: every successful PATCH increments this. */
    rev: integer("rev").notNull().default(1),
    position: doublePrecision("position").default(0).notNull(),
    /** Invisible container; NULL for rows that predate spaces / agent writes. */
    spaceId: uuid("space_id").references(() => spaces.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("pages_space_idx").on(t.spaceId),
    // The tree's read path: children of one parent in visual order.
    index("pages_space_parent_position_idx").on(t.spaceId, t.parentId, t.position),
    // Kept on purpose: GET /pages and /pages/search still order by
    // (folder, position, created_at) until the legacy column is retired.
    index("pages_space_folder_idx").on(t.spaceId, t.folder, t.position),
    index("pages_updated_idx").on(t.updatedAt.desc()),
    check(
      "pages_kind_chk",
      sql`${t.kind} in ('text','html','image','table','folder','ledger')`
    ),
    check(
      "pages_folder_chk",
      sql`${t.folder} = '' or (
        length(${t.folder}) <= 180
        and ${t.folder} ~ '^[A-Za-z0-9 ._&''()-]+(/[A-Za-z0-9 ._&''()-]+){0,2}$'
        and ${t.folder} !~ '\\.\\.'
        and ${t.folder} !~ '(^|/) '
        and ${t.folder} !~ '( |$)'
      )`
    ),
  ]
);

/**
 * One row of a ledger (`pages.kind = 'ledger'`, and legacy `kind = 'table'`).
 * The row is the addressable unit: `fields` is keyed by the ledger's field key
 * (`pages.data.columns[].key`), so `PATCH /ledgers/:id/rows/:rid` rewrites one
 * key of one row and two agents editing different rows never collide.
 *
 * `rev` is the row's own optimistic-concurrency counter, independent of the
 * owning page's `rev`. The FK cascades the rows with the page (and with the
 * whole subtree, because `pages.parent_id` cascades first).
 *
 * Field definitions are not stored here: they stay in `pages.data.columns`
 * (the schema the ledger was created with), so dropping a field never rewrites
 * row data in place.
 */
export const ledgerRows = pgTable(
  "ledger_rows",
  {
    id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
    pageId: uuid("page_id")
      .notNull()
      .references((): AnyPgColumn => pages.id, { onDelete: "cascade" }),
    position: doublePrecision("position").default(0).notNull(),
    /** Cell values keyed by field key. */
    fields: jsonb("fields")
      .$type<Record<string, string>>()
      .default(sql`'{}'::jsonb`)
      .notNull(),
    /** Optimistic concurrency for this row alone. */
    rev: integer("rev").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("ledger_rows_page_position_idx").on(t.pageId, t.position)]
);

/**
 * Legacy marker rows for workstation folders. Membership is never stored here:
 * the old rail derived it from `pages.folder`. Superseded by nodes of
 * `pages.kind = 'folder'` (see POST /nodes); kept while the legacy folder
 * routes still read it, and not written by any node route.
 */
export const workstationFolders = pgTable("workstation_folders", {
  path: text("path").primaryKey(),
  spaceId: uuid("space_id").references(() => spaces.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * Documents attached to a workspace page. `filename` is the original name and
 * is display-only — it never reaches the filesystem (it travels back through
 * Content-Disposition as a percent-encoded RFC 5987 value). The disk name is
 * `storageKey`, a generated uuid plus a validated extension.
 *
 * The FK cascades the rows when a page (or a parent, or the whole subtree)
 * goes; the bytes do not cascade, so routes/pageAttachments.ts unlinks them
 * alongside the page delete.
 */
export const pageAttachments = pgTable(
  "page_attachments",
  {
    id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
    pageId: uuid("page_id")
      .notNull()
      .references((): AnyPgColumn => pages.id, { onDelete: "cascade" }),
    /** Original client filename. Display only; never used as a disk path. */
    filename: text("filename").notNull(),
    mime: text("mime").notNull(),
    /** Bytes on disk, so the list can render a size without a stat(). */
    size: integer("size").notNull(),
    /** `<uuid>.<ext>` under data/uploads/page-attachments. */
    storageKey: text("storage_key").notNull(),
    /**
     * Optional owning block: when set, the file renders inside the page's
     * `attachment` block whose id matches (blocks live in pages.content, so
     * no FK is possible). Null = an unorganised file from the legacy
     * page-level upload path — those keep working unchanged.
     */
    blockId: uuid("block_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("page_attachments_page_idx").on(t.pageId)]
);

/**
 * Files attached to a mission-control card (images, PDFs, the same document
 * types the docs system accepts). Mirrors page_attachments with the page FK
 * swapped for a card FK: `filename` is display-only and never reaches the
 * filesystem, while `storageKey` is the server-minted `<uuid>.<ext>` name
 * under data/uploads/card-attachments.
 *
 * The FK cascades the rows when a card goes; the bytes do not cascade, so
 * routes/cardAttachments.ts unlinks them on delete.
 */
export const cardAttachments = pgTable(
  "card_attachments",
  {
    id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
    cardId: uuid("card_id")
      .notNull()
      .references(() => cards.id, { onDelete: "cascade" }),
    /** Original client filename. Display only; never used as a disk path. */
    filename: text("filename").notNull(),
    mime: text("mime").notNull(),
    /** Bytes on disk, so the list can render a size without a stat(). */
    size: integer("size").notNull(),
    /** `<uuid>.<ext>` under data/uploads/card-attachments. */
    storageKey: text("storage_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("card_attachments_card_idx").on(t.cardId)]
);

export type UserPrefs = {
  /** URL served by GET /api/user/background-image, or null for the default texture. */
  backgroundImage?: string | null;
  /** The account's priority levels (positional: index 0 is "none"). Owned by
   *  the board's Priorities block; the cockpit prints these labels/colours. */
  priorities?: PriorityLevelPref[];
  /** Everything else a page keeps in the same bag (event colours, view state…). */
  [key: string]: unknown;
};

/** One user-defined priority level, as stored in `user_prefs.prefs.priorities`. */
export type PriorityLevelPref = {
  id: string;
  label: string;
  /** Ranking weight 0…1; sorting reads this, never the array index. */
  value: number;
  /** #rrggbb */
  color: string;
};

/**
 * Sealed credentials (Vault). `passwordSealed` is an AES-256-GCM blob
 * ("iv.tag.ct" base64 parts) — the raw key is derived from VAULT_SECRET and
 * never stored; plaintext only ever leaves through the reveal route.
 */
export const vaultItems = pgTable(
  "vault_items",
  {
    id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    username: text("username"),
    url: text("url"),
    notes: text("notes"),
    passwordSealed: text("password_sealed").notNull(),
    /** Credential flavour: password, api_key, ssh_key, note, database, wifi, identity, license, card. */
    kind: text("kind").default("password").notNull(),
    /** Free-form labels; an agent may read an item when these intersect its grants. */
    tags: jsonb("tags").$type<string[]>().default([]).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("vault_items_owner_idx").on(t.ownerId)]
);

/**
 * Tag allowlist for agent vault access. An agent may list/reveal a credential
 * only when the item's tags intersect its granted tags. No rows == no access,
 * so a missing grant is a denial (never a default-open fallback).
 */
export const vaultGrants = pgTable(
  "vault_grants",
  {
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    tag: text("tag").notNull(),
  },
  (t) => [primaryKey({ columns: [t.agentId, t.tag], name: "vault_grants_agent_tag_pk" })]
);

export type User = typeof users.$inferSelect;

/**
 * Threaded comments on a kanban card. author_type is "user" (a session user)
 * or "agent" (an automation posting through the API); parent_id links a reply
 * to its parent comment.
 */
export const cardComments = pgTable(
  "card_comments",
  {
    id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
    cardId: uuid("card_id")
      .notNull()
      .references(() => cards.id, { onDelete: "cascade" }),
    authorType: text("author_type").$type<"user" | "agent">().default("user").notNull(),
    authorId: text("author_id"),
    authorName: text("author_name"),
    body: text("body").notNull(),
    parentId: uuid("parent_id").references((): AnyPgColumn => cardComments.id, {
      onDelete: "cascade",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("card_comments_card_idx").on(t.cardId),
    index("card_comments_parent_idx").on(t.parentId),
  ]
);

/**
 * Threaded comments on a calendar event. Mirrors card_comments: comments are
 * the primary chat surface between the user and agents, so an event carries
 * the same author_type / parent threading.
 */
export const eventComments = pgTable(
  "event_comments",
  {
    id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    authorType: text("author_type").$type<"user" | "agent">().default("user").notNull(),
    authorId: text("author_id"),
    authorName: text("author_name"),
    body: text("body").notNull(),
    parentId: uuid("parent_id").references((): AnyPgColumn => eventComments.id, {
      onDelete: "cascade",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("event_comments_event_idx").on(t.eventId),
    index("event_comments_parent_idx").on(t.parentId),
  ]
);

/**
 * Threaded comments on a workspace page. Same threading model as cards and
 * events so the cockpit unread-comments feed can union all three.
 */
export const pageComments = pgTable(
  "page_comments",
  {
    id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
    pageId: uuid("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    authorType: text("author_type").$type<"user" | "agent">().default("user").notNull(),
    authorId: text("author_id"),
    authorName: text("author_name"),
    body: text("body").notNull(),
    parentId: uuid("parent_id").references((): AnyPgColumn => pageComments.id, {
      onDelete: "cascade",
    }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("page_comments_page_idx").on(t.pageId),
    index("page_comments_parent_idx").on(t.parentId),
  ]
);

/** Per-user read markers for events and pages (mirrors card_reads). */
export const eventReads = pgTable(
  "event_reads",
  {
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    lastOpenedAt: timestamp("last_opened_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.eventId, t.userId] })]
);

export const pageReads = pgTable(
  "page_reads",
  {
    pageId: uuid("page_id")
      .notNull()
      .references(() => pages.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    lastOpenedAt: timestamp("last_opened_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.pageId, t.userId] })]
);

/**
 * Per-board configurable statuses. Each column a card can sit in carries a
 * human label, a short description agents read as model context (so an agent
 * knows what "review" means on THIS board rather than guessing), and an
 * optional archive ttl: days a card may sit in that state before it is
 * archived/removed. NULL ttl = the state never auto-archives.
 */
export const boardStatuses = pgTable(
  "board_statuses",
  {
    id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
    boardId: uuid("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    /** Stable key referenced by cards.column, e.g. "inbox", "review". */
    columnKey: text("column_key").notNull(),
    label: text("label").notNull(),
    /** One-line meaning fed to agents as model context. */
    description: text("description"),
    /** Days a card may live in this state before auto-archive; NULL = never. */
    archiveAfterDays: integer("archive_after_days"),
    /**
     * Mission-brief gauge fill for a card in this state, 0..1 (the ring in the
     * CardPeek brief). User-editable per state; every state carries its own
     * value — no state is treated specially by the system.
     */
    ring: doublePrecision("ring").default(0).notNull(),
    position: doublePrecision("position").default(0).notNull(),
    /**
     * Lane accent, normalised lowercase hex (#rrggbb). The editor accepts a
     * hex or an RGB ref and normalises before it reaches the API, so this
     * column only ever holds one canonical shape and the client can paint it
     * straight from the row.
     */
    color: text("color").notNull().default("#64748b"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("board_statuses_board_key_uq").on(t.boardId, t.columnKey)]
);

/**
 * Attachment / link pills on a kanban card. href is an external URL (kind
 * "url") or an internal workspace page reference "page:<pageId>" (kind "page").
 */
export const cardLinks = pgTable(
  "card_links",
  {
    id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
    cardId: uuid("card_id")
      .notNull()
      .references(() => cards.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    href: text("href").notNull(),
    kind: text("kind").$type<"url" | "page" | "workspace">().default("url").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("card_links_card_idx").on(t.cardId),
    index("card_links_kind_idx").on(t.cardId, t.kind),
  ]
);

/**
 * Bidirectional, polymorphic relationships between two records of any kind
 * (card / page / event).
 *
 * Each pair is stored **once**, normalised so that (a_type, a_id) sorts before
 * (b_type, b_id) by (type, id) string comparison. The unique index on the four
 * columns therefore makes the pair unique in both directions, and the strict
 * `<` in `links_pair_order_chk` also makes a self-link impossible. Reads probe
 * both ends, so either record sees the relationship.
 *
 * `card_links` stays as-is for external URL pills; its page-typed rows are
 * backfilled here (see backfillPageCardLinks in routes/links.ts).
 */
export const links = pgTable(
  "links",
  {
    id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
    /** Endpoint A — the end that sorts first. */
    aType: text("a_type").$type<LinkType>().notNull(),
    aId: uuid("a_id").notNull(),
    /** Endpoint B — the end that sorts last. */
    bType: text("b_type").$type<LinkType>().notNull(),
    bId: uuid("b_id").notNull(),
    /** Optional human note about the relationship ("blocks", "context for", …). */
    label: text("label"),
    /** "user", "system" (backfill / inheritance) or "agent:<agent uuid>". */
    createdBy: text("created_by").default("user").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // One row per relationship, whichever side it was created from.
    uniqueIndex("links_pair_uidx").on(t.aType, t.aId, t.bType, t.bId),
    // Forward and reverse lookups ("what is linked to this record?").
    index("links_a_idx").on(t.aType, t.aId),
    index("links_b_idx").on(t.bType, t.bId),
    check(
      "links_type_chk",
      sql`${t.aType} in ('card','page','event') and ${t.bType} in ('card','page','event')`
    ),
    // Strict ordering: forbids the reversed duplicate AND any self-link,
    // because a pair is never strictly less than itself.
    check(
      "links_pair_order_chk",
      sql`(${t.aType}, ${t.aId}::text) < (${t.bType}, ${t.bId}::text)`
    ),
  ]
);

/**
 * Sticky-memo board for the Cockpit. Positions are percentages (0-100) of the
 * board canvas so cards keep their spot across screen sizes; the client snaps
 * them to a vertical stack under the mobile breakpoint.
 */
export const memos = pgTable(
  "memos",
  {
    id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull().default(""),
    content: text("content").notNull().default(""),
    x: numeric("x").notNull().default("50"),
    y: numeric("y").notNull().default("50"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("memos_owner_idx").on(t.ownerId)]
);

/**
 * Cockpit messages: a minimal internal mailbox. Rows are scoped by owner_id
 * (the user's workspace). sender_type / recipient_type are "user" or "agent";
 * recipient_id NULL means a Team broadcast to every user of the workspace.
 * Agents send through the API only (no runtime scheduler yet). FKs are
 * soft-ish: owner and named sender/recipient users are set-null on delete so a
 * removed user never blocks a message write.
 */
export const messages = pgTable(
  "messages",
  {
    id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    senderType: text("sender_type").$type<"user" | "agent">().default("user").notNull(),
    senderId: uuid("sender_id").references(() => users.id, { onDelete: "set null" }),
    senderName: text("sender_name"),
    recipientType: text("recipient_type").$type<"user" | "agent">(),
    recipientId: uuid("recipient_id").references(() => users.id, { onDelete: "set null" }),
    recipientName: text("recipient_name"),
    title: text("title").notNull(),
    body: text("body").notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("messages_owner_recipient_idx").on(t.ownerId, t.recipientId)]
);

/**
 * Notifications — the feed behind the Comms pop-up (formerly "Messages").
 *
 * Stored rows are events that happened *to* the user (a friend request, a new
 * agent key). Time-based nudges (a card due today, an event starting in the
 * next 48h) are NOT rows: they are derived at read time in
 * routes/notifications.ts, so they can never go stale and need no scheduler.
 *
 * user_id cascades (deleting a user takes their feed with them); actor_id is
 * SET NULL so "Alice added you" survives Alice deleting her account.
 * read_at NULL = unread; the partial index below is exactly that predicate.
 */
export const NOTIFICATION_KINDS = [
  "friend_request",
  "friend_accept",
  "task_due",
  "event_soon",
  "agent_key",
  "system",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").default(sql`gen_random_uuid()`).primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").$type<NotificationKind>().notNull(),
    title: text("title").notNull(),
    body: text("body"),
    /** In-app path to open when the item is clicked ("/agents", "/kanban"). */
    link: text("link"),
    /** Who caused it, when that is a person. NULL for system/time-based rows. */
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // The only read pattern: this user's feed, newest first.
    index("notifications_user_created_idx").on(t.userId, t.createdAt.desc()),
    // Unread badge: partial index so it stays tiny as the feed grows.
    index("notifications_user_unread_idx")
      .on(t.userId)
      .where(sql`${t.readAt} is null`),
    check(
      "notifications_kind_chk",
      sql`${t.kind} in ('friend_request','friend_accept','task_due','event_soon','agent_key','system')`
    ),
  ]
);

export type UserPrefsRow = typeof userPrefs.$inferSelect;
export type Agent = typeof agents.$inferSelect;
export type Scope = typeof scopes.$inferSelect;
export type Board = typeof boards.$inferSelect;
export type Card = typeof cards.$inferSelect;
export type RecurringTask = typeof recurringTasks.$inferSelect;
export type FieldDef = typeof fieldDefs.$inferSelect;
export type CardFieldValue = typeof cardFieldValues.$inferSelect;
export type BoardView = typeof boardViews.$inferSelect;
export type CalendarEvent = typeof events.$inferSelect;
export type Event = typeof events.$inferSelect;
export type ActivityRow = typeof activityLog.$inferSelect;
export type Page = typeof pages.$inferSelect;
export type Link = typeof links.$inferSelect;
export type Space = typeof spaces.$inferSelect;
export type SpaceMember = typeof spaceMembers.$inferSelect;
export type Friendship = typeof friendships.$inferSelect;
export type Notification = typeof notifications.$inferSelect;

