import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";
import crypto from "node:crypto";
import { and, eq, gte, inArray, lte, max } from "drizzle-orm";
import { db } from "../db/index.js";
import { agents, boards, cards, cardFieldValues, boardViews, fieldDefs } from "../db/schema.js";
import {
  CARD_COLUMNS,
  FIELD_TYPES,
  type ActivityAction,
  type BoardView,
  type CardColumn,
} from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import { requireAgentScope } from "../middleware/agent.js";
import { logActivity } from "../lib/activity.js";
import type { AppEnv } from "../lib/types.js";

const createBoardSchema = z.object({
  name: z.string().trim().min(1).max(120),
});

const createCardSchema = z.object({
  title: z.string().trim().min(1).max(300),
  description: z.string().max(10000).nullable().optional(),
  column: z.enum(CARD_COLUMNS).default("inbox"),
  priority: z.number().int().min(0).max(3).default(0),
  assigneeAgentId: z.string().uuid().nullable().optional(),
  dueDate: z.string().datetime({ offset: true }).nullable().optional(),
  /** datetime-local reminder, e.g. 2026-10-24T09:30 */
  remindAt: z.string().datetime({ offset: true }).nullable().optional(),
  /** "user" (Me) or an agent id. */
  assignedTo: z.string().trim().max(80).nullable().optional(),
  position: z.number().finite().optional(),
  customFields: z.record(z.string(), z.unknown()).optional(),
});

const updateCardSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  description: z.string().max(10000).nullable().optional(),
  column: z.enum(CARD_COLUMNS).optional(),
  priority: z.number().int().min(0).max(3).optional(),
  assigneeAgentId: z.string().uuid().nullable().optional(),
  dueDate: z.string().datetime({ offset: true }).nullable().optional(),
  remindAt: z.string().datetime({ offset: true }).nullable().optional(),
  assignedTo: z.string().trim().max(80).nullable().optional(),
  position: z.number().finite().optional(),
  customFields: z.record(z.string(), z.unknown()).optional(),
});

const moveCardSchema = z.object({
  column: z.enum(CARD_COLUMNS),
  position: z.number().finite().optional(),
});

// A choice of a select/multi_select field. The id is stable so renaming a
// label keeps the values attached to it; the server fills one in when missing.
const fieldOptionSchema = z.object({
  id: z.string().trim().min(1).max(64).optional(),
  label: z.string().trim().min(1).max(80),
});

const createFieldSchema = z.object({
  name: z.string().trim().min(1).max(80),
  type: z.enum(FIELD_TYPES),
  options: z.array(fieldOptionSchema).max(100).optional(),
});

const updateFieldSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  options: z.array(fieldOptionSchema).max(100).optional(),
  position: z.number().finite().optional(),
});

const createViewSchema = z.object({
  name: z.string().trim().min(1).max(80),
  kind: z.enum(["board", "table"]).optional(),
  viewType: z.enum(["kanban", "table"]).optional(),
});

const viewFilterSchema = z.object({
  attr: z.string().trim().min(1).max(80),
  op: z.enum(["is", "is_not", "before", "after", "contains", "is_empty"]),
  value: z.string().trim().max(200).nullable().optional(),
});

const viewSortSchema = z.object({
  attr: z.string().trim().min(1).max(80),
  dir: z.enum(["asc", "desc"]),
});

const viewConfigSchema = z
  .object({
    column: z.string().trim().min(1).max(40).optional(),
    sort: z.enum(["position", "priority", "due", "created"]).optional(),
    filters: z.array(viewFilterSchema).max(20).optional(),
    sorts: z.array(viewSortSchema).max(2).optional(),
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

function publicCard(
  card: {
    id: string;
    boardId: string;
    title: string;
    description: string | null;
    column: CardColumn;
    priority: number;
    assigneeAgentId: string | null;
    dueDate: Date | null;
    remindAt: Date | null;
    assignedTo: string | null;
    position: number;
    createdAt: Date;
    updatedAt: Date;
  },
  assigneeName: string | null,
  customFields: Record<string, unknown> = {}
) {
  return {
    id: card.id,
    boardId: card.boardId,
    title: card.title,
    description: card.description,
    column: card.column,
    priority: card.priority,
    assigneeAgentId: card.assigneeAgentId,
    assigneeName,
    dueDate: card.dueDate,
    remindAt: card.remindAt,
    assignedTo: card.assignedTo,
    position: card.position,
    createdAt: card.createdAt,
    updatedAt: card.updatedAt,
    customFields,
  };
}

async function loadAssigneeNames(ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => id !== null))];
  if (!unique.length) return new Map();
  const rows = await db
    .select({ id: agents.id, name: agents.name })
    .from(agents)
    .where(inArray(agents.id, unique));
  return new Map(rows.map((r) => [r.id, r.name]));
}

async function nextPosition(boardId: string, column: CardColumn): Promise<number> {
  const [row] = await db
    .select({ top: max(cards.position) })
    .from(cards)
    .where(and(eq(cards.boardId, boardId), eq(cards.column, column)));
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

function normalizeOptions(
  options: { id?: string; label: string }[] | undefined
): { id: string; label: string }[] {
  return (options ?? []).map((opt) => ({
    id: opt.id ?? crypto.randomUUID(),
    label: opt.label,
  }));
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

  r.get("/boards", guard("read"), async (c) => {
    let boardRows = await db.select().from(boards).orderBy(boards.createdAt);
    if (!boardRows.length) {
      // The kanban is personal: one board, created on demand so the client
      // always has something to show.
      const [created] = await db.insert(boards).values({ name: "Personal" }).returning();
      logUser(c, "create", `board "${created.name}"`);
      boardRows = [created];
    }
    const cardRows = await db.select({ boardId: cards.boardId }).from(cards);
    const counts = new Map<string, number>();
    for (const row of cardRows) {
      counts.set(row.boardId, (counts.get(row.boardId) ?? 0) + 1);
    }
    return c.json({
      boards: boardRows.map((b) => ({
        id: b.id,
        name: b.name,
        createdAt: b.createdAt,
        cardCount: counts.get(b.id) ?? 0,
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
    const [board] = await db
      .insert(boards)
      .values({ name: parsed.data.name })
      .returning();
    logUser(c, "create", `board "${board.name}"`);
    return c.json({ board: { ...board, cardCount: 0 } }, 201);
  });

  r.get("/boards/:boardId", guard("read"), async (c) => {
    const boardId = c.req.param("boardId");
    const [board] = await db.select().from(boards).where(eq(boards.id, boardId));
    if (!board) {
      return c.json({ error: "not_found", message: "No board with that id." }, 404);
    }
    const cardRows = await db
      .select()
      .from(cards)
      .where(eq(cards.boardId, boardId))
      .orderBy(cards.position);
    const names = await loadAssigneeNames(cardRows.map((cd) => cd.assigneeAgentId));
    const customFields = await loadCustomFields(cardRows.map((cd) => cd.id));
    const fieldRows = await db
      .select()
      .from(fieldDefs)
      .where(eq(fieldDefs.boardId, boardId))
      .orderBy(fieldDefs.position, fieldDefs.createdAt);
    const viewRows = await ensureViews(boardId);
    return c.json({
      board,
      cards: cardRows.map((cd) =>
        publicCard(
          cd,
          cd.assigneeAgentId ? names.get(cd.assigneeAgentId) ?? null : null,
          customFields.get(cd.id) ?? {}
        )
      ),
      fields: fieldRows,
      views: viewRows,
    });
  });

  // --- Custom field definitions -------------------------------------------

  r.get("/boards/:boardId/fields", guard("read"), async (c) => {
    const boardId = c.req.param("boardId");
    const [board] = await db.select({ id: boards.id }).from(boards).where(eq(boards.id, boardId));
    if (!board) {
      return c.json({ error: "not_found", message: "No board with that id." }, 404);
    }
    const fields = await db
      .select()
      .from(fieldDefs)
      .where(eq(fieldDefs.boardId, boardId))
      .orderBy(fieldDefs.position, fieldDefs.createdAt);
    return c.json({ fields });
  });

  r.post("/boards/:boardId/fields", guard("write"), async (c) => {
    const boardId = c.req.param("boardId");
    const [board] = await db.select({ id: boards.id }).from(boards).where(eq(boards.id, boardId));
    if (!board) {
      return c.json({ error: "not_found", message: "No board with that id." }, 404);
    }

    const parsed = createFieldSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        { error: "invalid_body", message: "Invalid field payload.", issues: parsed.error.issues },
        400
      );
    }
    const body = parsed.data;

    const [row] = await db
      .select({ top: max(fieldDefs.position) })
      .from(fieldDefs)
      .where(eq(fieldDefs.boardId, boardId));
    const [field] = await db
      .insert(fieldDefs)
      .values({
        boardId,
        name: body.name,
        type: body.type,
        options: normalizeOptions(body.options),
        position: (row?.top ?? 0) + 1,
      })
      .returning();
    logUser(c, "create", `field "${field.name}"`);
    return c.json({ field }, 201);
  });

  r.patch("/fields/:fieldId", guard("write"), async (c) => {
    const fieldId = c.req.param("fieldId");
    const [existing] = await db.select().from(fieldDefs).where(eq(fieldDefs.id, fieldId));
    if (!existing) {
      return c.json({ error: "not_found", message: "No field with that id." }, 404);
    }

    const parsed = updateFieldSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        { error: "invalid_body", message: "Invalid field payload.", issues: parsed.error.issues },
        400
      );
    }
    const body = parsed.data;

    const patch: Partial<typeof fieldDefs.$inferInsert> = {};
    if (body.name !== undefined) patch.name = body.name;
    if (body.options !== undefined) patch.options = normalizeOptions(body.options);
    if (body.position !== undefined) patch.position = body.position;

    if (!Object.keys(patch).length) {
      return c.json({ field: existing });
    }
    const [field] = await db.update(fieldDefs).set(patch).where(eq(fieldDefs.id, fieldId)).returning();
    logUser(c, "update", `field "${field.name}"`);
    return c.json({ field });
  });

  r.delete("/fields/:fieldId", guard("write"), async (c) => {
    const fieldId = c.req.param("fieldId");
    const deleted = await db
      .delete(fieldDefs)
      .where(eq(fieldDefs.id, fieldId))
      .returning({ id: fieldDefs.id, name: fieldDefs.name });
    if (!deleted.length) {
      return c.json({ error: "not_found", message: "No field with that id." }, 404);
    }
    logUser(c, "delete", `field "${deleted[0].name}"`);
    return c.json({ deleted: true, id: fieldId });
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

    const position = body.position ?? (await nextPosition(boardId, body.column));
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
        column: body.column,
        priority: body.priority,
        assigneeAgentId: body.assigneeAgentId ?? null,
        dueDate: body.dueDate ? new Date(body.dueDate) : null,
        remindAt: body.remindAt ? new Date(body.remindAt) : null,
        assignedTo: body.assignedTo ?? null,
        position,
      })
      .returning();

    const customFields = await writeCustomFields(card.id, customFieldIds, body.customFields ?? {});
    const names = await loadAssigneeNames([card.assigneeAgentId]);
    logUser(c, "create", `card "${card.title}"`);
    return c.json(
      {
        card: publicCard(
          card,
          card.assigneeAgentId ? names.get(card.assigneeAgentId) ?? null : null,
          customFields
        ),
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

    const patch: Partial<typeof cards.$inferInsert> = { updatedAt: new Date() };
    if (body.title !== undefined) patch.title = body.title;
    if (body.description !== undefined) patch.description = body.description;
    if (body.column !== undefined) patch.column = body.column;
    if (body.priority !== undefined) patch.priority = body.priority;
    if (body.assigneeAgentId !== undefined) patch.assigneeAgentId = body.assigneeAgentId;
    if (body.dueDate !== undefined) patch.dueDate = body.dueDate ? new Date(body.dueDate) : null;
    if (body.remindAt !== undefined) patch.remindAt = body.remindAt ? new Date(body.remindAt) : null;
    if (body.assignedTo !== undefined) patch.assignedTo = body.assignedTo;
    if (body.position !== undefined) patch.position = body.position;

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

    const customFields = await writeCustomFields(
      card.id,
      customFieldIds,
      body.customFields ?? {}
    );

    const names = await loadAssigneeNames([card.assigneeAgentId]);
    logUser(c, "update", `card "${card.title}"`);
    return c.json({
      card: publicCard(
        card,
        card.assigneeAgentId ? names.get(card.assigneeAgentId) ?? null : null,
        customFields
      ),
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
    const newPosition = position ?? (await nextPosition(existing.boardId, column));

    const [card] = await db
      .update(cards)
      .set({ column, position: newPosition, updatedAt: new Date() })
      .where(eq(cards.id, cardId))
      .returning();
    const customFields = await loadCardCustomFields(card.id);
    const names = await loadAssigneeNames([card.assigneeAgentId]);
    logUser(c, "move", `card "${card.title}" to ${column}`);
    return c.json({
      card: publicCard(
        card,
        card.assigneeAgentId ? names.get(card.assigneeAgentId) ?? null : null,
        customFields
      ),
    });
  });

  r.delete("/cards/:cardId", guard("write"), async (c) => {
    const cardId = c.req.param("cardId");
    const deleted = await db
      .delete(cards)
      .where(eq(cards.id, cardId))
      .returning({ id: cards.id, title: cards.title });
    if (!deleted.length) {
      return c.json({ error: "not_found", message: "No card with that id." }, 404);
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
