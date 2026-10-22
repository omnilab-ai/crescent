export const SECTIONS = ["kanban", "calendar", "vault", "docs", "admin"] as const;
export type Section = (typeof SECTIONS)[number];

export const CARD_COLUMNS = ["inbox", "backlog", "doing", "review", "done"] as const;
export type CardColumn = (typeof CARD_COLUMNS)[number];

export type TableBlock = { type: "table"; rows: string[][] };
export type DatabaseBlock = { type: "database"; databaseId: string | null; label: string };
export type ShortcutBlock = { type: "shortcut"; label: string; href: string };

export type ColumnAtomic =
  | { type: "paragraph" | "heading"; text: string }
  | { type: "todo"; text: string; checked: boolean }
  | { type: "bullet"; text: string };

/** A "slice": a row split into 2+ lanes of atomic text blocks (one level only). */
export type ColumnsBlock = { type: "columns"; lanes: ColumnAtomic[][] };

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
  position: number;
  createdAt: string;
  updatedAt: string;
};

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
  hasPassword: boolean;
  createdAt: string;
  updatedAt: string;
};
