export const SECTIONS = ["kanban", "calendar", "vault", "docs", "admin"] as const;
export type Section = (typeof SECTIONS)[number];

export const CARD_COLUMNS = ["inbox", "backlog", "doing", "review", "done"] as const;
export type CardColumn = (typeof CARD_COLUMNS)[number];

export type TableBlock = { type: "table"; rows: string[][] };
export type DatabaseBlock = { type: "database"; databaseId: string | null; label: string };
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

/**
 * A lane inside a `columns` block holds the SAME blocks as the main flow,
 * except another "columns" block (which would nest infinitely). Legacy lanes
 * stored plain text atoms — those all remain valid members of this family,
 * so old content keeps rendering unchanged.
 */
export type LaneAtomic =
  | { type: "paragraph"; text: string }
  | { type: "heading"; text: string; level?: 1 | 2 | 3 }
  | { type: "todo"; text: string; checked: boolean }
  | { type: "bullet"; text: string }
  | { type: "divider" }
  | TableBlock
  | DatabaseBlock
  | ShortcutBlock
  | AttachmentBlock;

/** A Notion-style columns row: 1-5 columns of normal blocks (one level only). */
export type ColumnsBlock = { type: "columns"; lanes: LaneAtomic[][] };

export type User = { id: string; email: string; createdAt: string };

export type ScopeFlags = { section: Section; canRead: boolean; canWrite: boolean };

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
  /** Custom field values keyed by field id (board detail endpoint). */
  customFields?: Record<string, unknown>;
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
  column: CardColumn;
  priority: number;
  due_date: string | null;
  assignee_agent_id: string | null;
  /** First-class assignment: "user" or an agent id ("" unassigned). New field;
   *  assignee_agent_id is the legacy snapshot the cockpit endpoint still sends. */
  assigned_to?: string | null;
};

export type CockpitEvent = {
  id: string;
  title: string;
  starts_at: string;
  kind: "event" | "reminder";
};

export type CockpitData = {
  now: string;
  pending_tasks: number;
  background_image: string | null;
  kanban_items: CockpitKanbanItem[];
  upcoming_events: CockpitEvent[];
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
