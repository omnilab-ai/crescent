import { Hono } from "hono";
import { asc, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { boards, cards } from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import type { AppEnv } from "../lib/types.js";

/**
 * Workspace "database" bindings. There is no dedicated databases table — the
 * row-holding units in this codebase are kanban boards (cards row under a
 * board, Notion-database style), so a bindable "database" maps to a board.
 * GET /databases -> id, name, rowCount, createdAt.
 */
export const databaseRoutes = new Hono<AppEnv>();
databaseRoutes.use("*", requireUserSession);

databaseRoutes.get("/databases", async (c) => {
  const rows = await db
    .select({
      id: boards.id,
      name: boards.name,
      createdAt: boards.createdAt,
      rowCount: sql<number>`count(${cards.id})::int`,
    })
    .from(boards)
    .leftJoin(cards, sql`${cards.boardId} = ${boards.id}`)
    .groupBy(boards.id, boards.name, boards.createdAt)
    .orderBy(asc(boards.createdAt));
  return c.json({ databases: rows });
});
