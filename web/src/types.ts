/**
 * Scope sections the agents registry OFFERS (picker, access glyphs, labels).
 *
 * `comms` was retired from the offer: the comms module is gone from the UI, so
 * the registry no longer lets anyone grant it. The server still accepts it —
 * `/api/agent/notifications` is guarded by it (agent → owner notifications),
 * and existing keys hold grants — so rows keep coming back on `agent.scopes`
 * (typed as `Section | "comms"` on ScopeFlags) and AgentsPage carries them
 * through verbatim on save instead of offering or drawing them.
 */
export const SECTIONS = ["kanban", "calendar", "vault", "docs", "admin"] as const;
export type Section = (typeof SECTIONS)[number];

/**
 * Display label per scope section. Every surface that names a section reads it
 * from here, so a new section is one entry in SECTIONS + one entry here.
 */
export const SECTION_LABEL: Record<Section, string> = {
  kanban: "Kanban",
  calendar: "Calendar",
  vault: "Vault",
  docs: "Docs",
  admin: "Admin",
};

/**
 * A lane key is no longer a fixed list: every board owns its own states and the
 * client reads them from `BoardStatus`. The name is kept because the server's
 * cards.column column is still typed by the legacy union and everything here
 * keys off it — it is just free text at the edges now.
 */
export type CardColumn = string;

/**
 * One lane of a board, exactly as the API returns it. The state editor owns
 * every field here: name, colour, description, order and the archive timer
 * that makes a state terminal.
 */
export type BoardStatus = {
  /** Stable key referenced by cards.column, e.g. "inbox". */
  key: string;
  label: string;
  description: string | null;
  /** Lowercase #rrggbb — the editor normalises before it ever saves. */
  color: string;
  /** Days before a card in this state is archived; null = never. */
  archiveAfterDays: number | null;
  /** Mission-brief gauge fill for a card in this state, 0..1. */
  ring: number;
  position: number;
};

/** A state with an archive timer: cards leave the board from here. */
export function isTerminalStatus(status: BoardStatus): boolean {
  return status.archiveAfterDays !== null;
}

/**
 * The states a card is no longer open work in: every terminal state plus the
 * board's completion state (a `done` state if there is one, else the last by
 * position — the same rule the server's completionStatusKey() applies).
 */
export function closedStatusKeys(statuses: BoardStatus[]): string[] {
  const keys = statuses.map((s) => s.key);
  const completion = keys.includes("done") ? "done" : keys[keys.length - 1];
  const closed = statuses.filter(isTerminalStatus).map((s) => s.key);
  if (completion) closed.push(completion);
  return [...new Set(closed)];
}

export type TableBlock = { type: "table"; rows: string[][] };
export type ShortcutBlock = {
  type: "shortcut";
  label: string;
  href: string;
  /** W6 tick: when true the block collapses to the rendered pill only. */
  ticked?: boolean;
};
/**
 * An inline file drop (Notion-style). `id` is a uuid the client generated
 * when the block was created; page_attachments.block_id points at it (no FK —
 * the block lives in the page's JSON content, not a table).
 */
export type AttachmentBlock = { type: "attachment"; id: string };

/** A workspace page may be associated with a Kanban task (chip under a block). */
export type TaskLink = { boardId: string; cardId: string; cardTitle: string };

/**
 * The Workstation block family. Flat on purpose: no nested page tree, no
 * `database` links (kanban boards have their own surface) and no `columns`
 * lanes — a row of slices was the most confusing thing in the old editor.
 */
export type PageBlock = { taskLink?: TaskLink } & (
  | { type: "paragraph" | "heading"; text: string; level?: 1 | 2 | 3 }
  | { type: "todo"; text: string; checked: boolean }
  | { type: "bullet"; text: string }
  | { type: "divider" }
  /** Highlighted callout: a line that has to survive being skimmed. */
  | { type: "quote"; text: string }
  | TableBlock
  | ShortcutBlock
  | AttachmentBlock
);

/** A Workstation page as the API returns it (tools still send parentId: null). */
export type PageNode = {
  id: string;
  parentId: string | null;
  title: string;
  icon: string | null;
  content: PageBlock[] | null;
  position: number;
  createdAt: string;
  updatedAt: string;
};

/** One attachment row (GET /api/user/pages/:id/attachments). */
export type PageAttachment = {
  id: string;
  pageId: string;
  filename: string;
  mime: string;
  size: number;
  blockId: string | null;
  createdAt: string;
  /** Joined by the list route so the files view can show the owning page. */
  pageTitle?: string;
};

export type User = {
  id: string;
  email: string;
  /** Profile name parts; null when that part is unset. */
  firstName: string | null;
  middleName: string | null;
  lastName: string | null;
  /** Server-derived label: "First Middle Last", falling back to the email. */
  displayName: string;
  /** Account-default IANA timezone; null = follow the browser. */
  timezone?: string | null;
  createdAt: string;
};

/** Body of PATCH /auth/profile — an empty string clears that part. */
export type ProfileUpdate = {
  firstName?: string;
  middleName?: string;
  lastName?: string;
  /** "" clears the account timezone, putting the account back on the browser tz. */
  timezone?: string;
  locale?: string;
};

/**
 * A scope grant exactly as the API returns it. `comms` is no longer offered
 * (see SECTIONS) but the server still stores and honours it, so a row can come
 * back carrying it — the registry must read it without offering it.
 */
export type ScopeFlags = {
  section: Section | "comms";
  canRead: boolean;
  canWrite: boolean;
};

export type Agent = {
  id: string;
  name: string;
  active: boolean;
  createdAt: string;
  lastSeenAt: string | null;
  scopes: ScopeFlags[];
};

export type Board = {
  id: string;
  name: string;
  createdAt: string;
  cardCount: number;
  /** The board's lanes, in order. Seeded server-side on first use. */
  statuses: BoardStatus[];
};

export type Card = {
  id: string;
  boardId: string;
  title: string;
  description: string | null;
  column: CardColumn;
  priority: number;
  assigneeAgentId: string | null;
  assigneeName: string | null;
  dueDate: string | null;
  /** First-class reminder timestamp (ISO); returned by the detail endpoints. */
  remindAt?: string | null;
  /** First-class assignment: "user" (Me) or an agent id. */
  assignedTo?: string | null;
  position: number;
  createdAt: string;
  updatedAt: string;
  /** The recurring template this occurrence was materialised from. */
  recurringId?: string | null;
  /** The scheduled instant this occurrence represents. */
  occurrenceAt?: string | null;
  /** Custom field values keyed by field id (board detail endpoint). */
  customFields?: Record<string, unknown>;
  /** Two-way relations from the symmetric `links` table, batched into the
   *  board payload; the card face renders the first two as quick-link chips.
   *  Rows whose target no longer resolves are dropped server-side. */
  relations?: LinkRel[];
  /** Comment count batched into the board payload; the card face shows a
   *  pill only when >= 1. */
  commentCount?: number;
  unreadCommentCount?: number;
};

/**
 * A recurring task TEMPLATE — the series object the owner manages. Cards are
 * occurrences, never templates.
 */
export type RecurringTask = {
  id: string;
  boardId: string;
  title: string;
  description: string | null;
  column: CardColumn;
  priority: number;
  tags: string[];
  assignees: string[];
  rule: "daily" | "weekly" | "monthly" | "monthly-weekday" | "yearly";
  interval: number;
  weekday: number | null;
  occurrence: number | null;
  until: string | null;
  /** Computed, never user-typed. */
  startsAt: string;
  nextAt: string;
  paused: boolean;
  createdAt: string;
  updatedAt: string;
};

export type CardComment = {
  id: string;
  cardId: string;
  authorType: "user" | "agent";
  authorId: string | null;
  authorName: string | null;
  body: string;
  parentId: string | null;
  createdAt: string;
};

export type CardLink = {
  id: string;
  cardId: string;
  label: string;
  /** External URL, or "page:<pageId>" for a workspace page. */
  href: string;
  kind: "url" | "page" | "workspace";
  createdAt: string;
};

export type WorkspacePageRef = { id: string; title: string; icon?: string | null };

export type ScopeMode = "none" | "read" | "write";

export type CockpitKanbanItem = {
  id: string;
  title: string;
  /** The card's lane: a stable key from board_statuses, not a fixed list. */
  column: CardColumn;
  /** That lane's own colour (#rrggbb) — the queue paints the chip from it. */
  color?: string;
  priority: number;
  due_date: string | null;
  assignee_agent_id: string | null;
  /** First-class assignment: "user" or an agent id ("" unassigned). New field;
   *  assignee_agent_id is the legacy snapshot the cockpit endpoint still sends. */
  assigned_to?: string | null;
  created_at?: string;
};

export type CockpitEvent = {
  id: string;
  title: string;
  starts_at: string;
  kind: "event" | "reminder" | "deadline";
  /** The Command Deck timeline needs the end of a block to draw its duration
   *  and to decide whether it is done; older rows carry null. */
  ends_at?: string | null;
  all_day?: boolean;
  repeat?: "none" | "daily" | "weekly" | "monthly" | "monthly-weekday" | "yearly" | null;
  repeat_until?: string | null;
  /** Only monthly-weekday series use these two. */
  repeat_weekday?: number | null;
  repeat_occurrence?: number | null;
  excluded_dates?: string[] | null;
  notes?: string | null;
  color?: string | null;
  timezone?: string | null;
};

/** The card column a deleted linked event clears, as the DELETE endpoint reports it. */
export type ClearedTaskField = "remind_at" | "due_date";

/** DELETE /api/user/events/:id — the response carries the card field it cleared. */
export type EventDeleteResult = {
  deleted?: boolean;
  id?: string;
  clearedTaskField?: ClearedTaskField | null;
};

/** One user-defined priority level (`user_prefs.prefs.priorities`). */
export type PriorityLevelPref = {
  id: string;
  label: string;
  /** Ranking weight 0…1 — sorting reads this, never the array index. */
  value: number;
  color: string;
};

/** Per-agent 24h call history for the telemetry widget. */
export type CockpitTelemetryAgent = {
  id: string;
  name: string;
  calls: number;
  last_at: string | null;
  /** Hourly call counts, oldest → newest, `window_hours` entries. */
  buckets: number[];
};

/** One "reminder today" — an open card carrying a remind_at inside the day.
 *  The client merges the calendar's reminder-kind events into the same list. */
export type CockpitReminder = {
  id: string;
  title: string;
  description?: string | null;
  remind_at: string | null;
};

export type CockpitData = {
  now: string;
  /** The owner's IANA zone — the day the stat strip counts and the zone the
   *  hero clock prints. */
  timezone?: string;
  pending_tasks: number;
  /** Where the queue's capture field drops a new card; null if the owner has
   *  no board yet (the field then stays disabled). */
  board_id?: string | null;
  /** The board's own states — lane names, colours and order. The queue labels
   *  each row from these rather than from a five-name table the owner can
   *  outgrow; empty when the account has no board yet. */
  kanban_statuses?: BoardStatus[];
  /** The states the server counts as finished — the queue's default filter
   *  restates them as rules so the owner can loosen it. */
  closed_status_keys?: string[];
  /** The account's priority levels, positional (index 0 = "none"). */
  priorities?: PriorityLevelPref[] | null;
  background_image: string | null;
  kanban_items: CockpitKanbanItem[];
  upcoming_events: CockpitEvent[];
  /** The six days before today (plus recurring series reaching into them) as
   *  raw rows: the stat strip's past-day lines expand them with the same
   *  recurrence code the flight plan uses, so a day's minutes can never
   *  disagree between the chart and the timeline. */
  past_events?: CockpitEvent[];
  /** Today's clocks, counted server-side so the client never has to guess a
   *  timezone to bucket the owner's day. */
  totals?: {
    open_cards: number;
    due_today: number;
    unread: number;
    crew_online: number;
    crew_total: number;
  };
  telemetry?: {
    window_hours: number;
    agents: CockpitTelemetryAgent[];
  };
  /** Open cards carrying a remind_at in the owner's day (the client merges the
   *  calendar's reminder-kind events on top to make the full "today" list). */
  reminders?: CockpitReminder[];
  /** "New tasks this week": a rolling 7-day count and its per-day series. */
  new_tasks?: {
    week: number;
    series: { date: string; n: number }[];
  };
  /** Workstation totals behind the Library tile: pages, pages touched in the
   *  last 7 days, and attached files. */
  library?: {
    pages: number;
    edited_this_week: number;
    files: number;
    /** Pages created/edited per day over the same 7 days (activity_log), the
     *  Library tile's line chart. */
    series?: { date: string; n: number }[];
  };
};

export type ActivityActor = {
  type: "user" | "agent";
  id: string;
  label: string;
  total: number;
  per_day: Record<string, number>;
};

export type ActivityEvent = {
  id: string;
  actor: string;
  action: string;
  detail: string | null;
  at: string;
};

export type ActivityData = {
  days: number;
  since: string;
  actors: ActivityActor[];
  /** Raw activity_log rows (newest first) for who-did-what feed rows. */
  events: ActivityEvent[];
};

export type VaultItem = {
  id: string;
  title: string;
  username: string | null;
  url: string | null;
  notes: string | null;
  /** Tag allowlist labels; agents may read an item when these intersect their
   *  grants. jsonb NOT NULL default [] server-side, always present in responses. */
  tags: string[];
  /** Credential flavour: password | api_key | ssh_key | database | wifi | note |
   *  identity | software_license | credit_card. Defaults to "password" server-side
   *  so rows written before kinds existed keep working. */
  kind: string;
  hasPassword: boolean;
  createdAt: string;
  updatedAt: string;
};

/** Cockpit message (GET/POST /api/user/messages). recipient_id null = Team broadcast. */
export type Message = {
  id: string;
  sender_type: "user" | "agent";
  sender_id: string | null;
  sender_name: string | null;
  recipient_type: "user" | "agent" | null;
  recipient_id: string | null;
  recipient_name: string | null;
  title: string;
  body: string;
  read_at: string | null;
  created_at: string;
  /** server-computed: read_at is set, or the row was sent by the session user */
  read?: boolean;
};

/** How a saved view's filter rules combine: all of them, or any of them. */
export type ViewFilterLogic = "and" | "or";

/**
 * A two-way relation chip hydrated from the symmetric `links` table. One row
 * per relationship serves both ends, so the same chip renders on the card, the
 * event and the page. `kind` is the TARGET's kind as seen from the reader.
 */
export type LinkRel = {
  /** the links row id — used for detach (one delete clears both ends) */
  id: string;
  kind: "task" | "page" | "event";
  label: string;
  /** short mono meta: task → short id, event → "Thu 09:00", page → null */
  meta: string | null;
  /** deep link composed on the server */
  href: string;
  /** the OTHER side's record id — used to hide already-attached targets */
  targetId?: string;
};

/** A saved kanban view (tab). `kind` picks the lanes or the table layout. */
export type View = {
  id: string;
  boardId?: string;
  name: string;
  kind: "board" | "table";
  /** Legacy presentation column kept for older clients/rows. */
  viewType?: "kanban" | "table";
  config?: Record<string, unknown>;
  position?: number;
  createdAt?: string;
};
