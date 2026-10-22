import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { eq, asc } from "drizzle-orm";
import { db } from "../db/index.js";
import { pages } from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import { logActivity } from "../lib/activity.js";
import type { AppEnv } from "../lib/types.js";

const createPageSchema = z.object({
  parentId: z.string().uuid().nullable().optional(),
  title: z.string().trim().max(300).optional(),
  icon: z.string().max(16).nullable().optional(),
  position: z.number().finite().optional(),
});

const updatePageSchema = z.object({
  parentId: z.string().uuid().nullable().optional(),
  title: z.string().trim().max(300).optional(),
  icon: z.string().max(16).nullable().optional(),
  content: z.array(z.unknown()).max(5000).optional(),
  position: z.number().finite().optional(),
});

const pageIdSchema = z.string().uuid();

function publicPage(page: typeof pages.$inferSelect) {
  return {
    id: page.id,
    parentId: page.parentId,
    title: page.title,
    icon: page.icon,
    content: page.content,
    position: page.position,
    createdAt: page.createdAt,
    updatedAt: page.updatedAt,
  };
}

function logWorkspace(c: Context<AppEnv>, action: "create" | "update" | "delete", detail: string) {
  const user = c.get("user");
  if (!user) return;
  logActivity({ actorType: "user", userId: user.id, section: "docs", action, detail });
}

/** Flat list; the client builds the tree from parentId. Ordered by position. */
function logDetail(page: { title: string; id: string }) {
  return `page "${page.title}"`;
}

/** User-session page CRUD: GET/POST /pages, PATCH/DELETE /pages/:id. */
export const pageRoutes = new Hono<AppEnv>();
pageRoutes.use("*", requireUserSession);

pageRoutes.get("/pages", async (c) => {
  const rows = await db.select().from(pages).orderBy(asc(pages.position), asc(pages.createdAt));
  return c.json({ pages: rows.map(publicPage) });
});

pageRoutes.post("/pages", async (c) => {
  const parsed = createPageSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json(
      { error: "invalid_body", message: "Invalid page payload.", issues: parsed.error.issues },
      400
    );
  }
  const body = parsed.data;
  const [page] = await db
    .insert(pages)
    .values({
      parentId: body.parentId ?? null,
      title: body.title?.length ? body.title : "Untitled",
      icon: body.icon ?? null,
      position: body.position ?? 0,
    })
    .returning();
  logWorkspace(c, "create", logDetail(page));
  return c.json({ page: publicPage(page) }, 201);
});

pageRoutes.patch("/pages/:id", async (c) => {
  const id = c.req.param("id");
  if (!pageIdSchema.safeParse(id).success) {
    return c.json({ error: "invalid_id", message: "Page id must be a UUID." }, 400);
  }
  const [existing] = await db.select().from(pages).where(eq(pages.id, id));
  if (!existing) {
    return c.json({ error: "not_found", message: "No page with that id." }, 404);
  }

  const parsed = updatePageSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json(
      { error: "invalid_body", message: "Invalid page payload.", issues: parsed.error.issues },
      400
    );
  }
  const body = parsed.data;
  const [page] = await db
    .update(pages)
    .set({
      parentId: body.parentId !== undefined ? body.parentId : existing.parentId,
      title: body.title !== undefined ? (body.title.length ? body.title : "Untitled") : existing.title,
      icon: body.icon !== undefined ? body.icon : existing.icon,
      content: body.content !== undefined ? body.content : existing.content,
      position: body.position !== undefined ? body.position : existing.position,
      updatedAt: new Date(),
    })
    .where(eq(pages.id, id))
    .returning();
  logWorkspace(c, "update", logDetail(page));
  return c.json({ page: publicPage(page) });
});

pageRoutes.delete("/pages/:id", async (c) => {
  const id = c.req.param("id");
  if (!pageIdSchema.safeParse(id).success) {
    return c.json({ error: "invalid_id", message: "Page id must be a UUID." }, 400);
  }
  const [existing] = await db.select().from(pages).where(eq(pages.id, id));
  if (!existing) {
    return c.json({ error: "not_found", message: "No page with that id." }, 404);
  }
  await db.delete(pages).where(eq(pages.id, id));
  logWorkspace(c, "delete", logDetail(existing));
  return c.json({ ok: true });
});
