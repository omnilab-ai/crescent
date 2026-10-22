import { Hono } from "hono";
import { eq, and, desc } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.js";
import { memos } from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import type { AppEnv } from "../lib/types.js";

// ---------------------------------------------------------------------------
// Sticky memo board. Owner-scoped CRUD; position is stored as x/y percentages
// of the board canvas so cards keep their spot across screen sizes.
// ---------------------------------------------------------------------------

const createMemoSchema = z.object({
  x: z.number(),
  y: z.number(),
  title: z.string().max(80).optional(),
  content: z.string().max(4000).optional(),
});

const updateMemoSchema = z.object({
  x: z.number().optional(),
  y: z.number().optional(),
  title: z.string().max(80).optional(),
  content: z.string().max(4000).optional(),
});

function publicItem(row: typeof memos.$inferSelect) {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    x: Number(row.x),
    y: Number(row.y),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export const memoRoutes = new Hono<AppEnv>();

memoRoutes.use("*", requireUserSession);

memoRoutes.get("/memos", async (c) => {
  const user = c.get("user");
  const rows = await db
    .select()
    .from(memos)
    .where(eq(memos.ownerId, user.id))
    .orderBy(desc(memos.createdAt));
  return c.json({ items: rows.map(publicItem) });
});

memoRoutes.post("/memos", async (c) => {
  const user = c.get("user");
  const parsed = createMemoSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json(
      { error: "invalid_body", message: "x/y position is required.", issues: parsed.error.issues },
      400
    );
  }
  const body = parsed.data;
  const [item] = await db
    .insert(memos)
    .values({
      ownerId: user.id,
      x: String(body.x),
      y: String(body.y),
      title: body.title ?? "",
      content: body.content ?? "",
    })
    .returning();
  return c.json({ item: publicItem(item) }, 201);
});

memoRoutes.patch("/memos/:id", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const [existing] = await db
    .select()
    .from(memos)
    .where(and(eq(memos.id, id), eq(memos.ownerId, user.id)));
  if (!existing) {
    return c.json({ error: "not_found", message: "No memo with that id." }, 404);
  }
  const parsed = updateMemoSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json(
      { error: "invalid_body", message: "Invalid memo payload.", issues: parsed.error.issues },
      400
    );
  }
  const body = parsed.data;
  const patch: Partial<typeof memos.$inferInsert> = { updatedAt: new Date() };
  if (body.x !== undefined) patch.x = String(body.x);
  if (body.y !== undefined) patch.y = String(body.y);
  if (body.title !== undefined) patch.title = body.title;
  if (body.content !== undefined) patch.content = body.content;
  const [item] = await db
    .update(memos)
    .set(patch)
    .where(and(eq(memos.id, id), eq(memos.ownerId, user.id)))
    .returning();
  return c.json({ item: publicItem(item) });
});

memoRoutes.delete("/memos/:id", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const deleted = await db
    .delete(memos)
    .where(and(eq(memos.id, id), eq(memos.ownerId, user.id)))
    .returning({ id: memos.id });
  if (!deleted.length) {
    return c.json({ error: "not_found", message: "No memo with that id." }, 404);
  }
  return c.json({ ok: true });
});
