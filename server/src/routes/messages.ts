import { Hono } from "hono";
import { and, desc, eq, isNull, ne, or } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.js";
import { messages } from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import { displayName } from "../lib/displayName.js";
import type { AppEnv } from "../lib/types.js";

// ---------------------------------------------------------------------------
// Cockpit messages. Owner-scoped to the session user's workspace; the inbox
// contains rows addressed to the session user OR Team broadcasts, and a viewer
// never sees rows addressed to someone else. Agent senders are API-only for
// now: a future agent route can insert rows with sender_type="agent" and no
// composer/runtime sends them yet (see the Cockpit composer's disabled
// agent options for the same note in the UI).
// ---------------------------------------------------------------------------

const listSchema = z.object({ unread: z.string().optional() });

export const messageRoutes = new Hono<AppEnv>();

messageRoutes.use("*", requireUserSession);

/** List payload for a viewer: `read` counts the viewer's own sent rows as
 * read (their composer already showed them) so they never inflate unread. */
function publicRow(row: typeof messages.$inferSelect, viewerId: string) {
  return {
    id: row.id,
    sender_type: row.senderType,
    sender_id: row.senderId,
    sender_name: row.senderName,
    recipient_type: row.recipientType,
    recipient_id: row.recipientId,
    recipient_name: row.recipientName,
    title: row.title,
    body: row.body,
    read_at: row.readAt,
    created_at: row.createdAt,
    read: row.readAt !== null || row.senderId === viewerId,
  };
}

/** Unread for this viewer: unread row, addressed to them or broadcast.
 *  sender_id can be NULL (agent-origin rows) — use OR isNull so SQL's
 *  `NULL <> id` false doesn't drop them. */
function unreadWhere(userId: string) {
  return and(
    eq(messages.ownerId, userId),
    isNull(messages.readAt),
    or(isNull(messages.senderId), ne(messages.senderId, userId)),
    or(isNull(messages.recipientId), eq(messages.recipientId, userId))
  );
}

messageRoutes.get("/messages", async (c) => {
  const user = c.get("user")!;
  const parsed = listSchema.safeParse(c.req.query());
  const unreadOnly = parsed.success ? parsed.data.unread === "1" : false;

  // Inbox: everything in this workspace addressed to the viewer (Team
  // broadcasts have recipient_id NULL) except rows addressed elsewhere.
  const addressed = or(isNull(messages.recipientId), eq(messages.recipientId, user.id));
  const where = unreadOnly
    ? and(unreadWhere(user.id))
    : and(eq(messages.ownerId, user.id), addressed);

  const rows = await db
    .select()
    .from(messages)
    .where(where)
    .orderBy(desc(messages.createdAt))
    .limit(200);

  const unreadCount = await db
    .select({ id: messages.id })
    .from(messages)
    .where(unreadWhere(user.id));

  return c.json({
    messages: rows.map((row) => publicRow(row, user.id)),
    unread_count: unreadCount.length,
  });
});

const sendSchema = z.object({
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(4000),
  /** "user" for a direct recipient; a broadcast omits recipient entirely. */
  recipient_type: z.enum(["user", "agent"]).optional(),
  recipient_id: z.string().uuid().nullable().optional(),
  recipient_name: z.string().trim().max(120).nullable().optional(),
});

messageRoutes.post("/messages", async (c) => {
  const user = c.get("user")!;
  const parsed = sendSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json(
      { error: "invalid_body", message: "title and body are required.", issues: parsed.error.issues },
      400
    );
  }
  const body = parsed.data;
  // recipient_id NULL → broadcast to the whole workspace (Team). Agents may
  // only ever be recipients via the dedicated API route, not this one.
  const [row] = await db
    .insert(messages)
    .values({
      ownerId: user.id,
      senderType: "user",
      senderId: user.id,
      senderName: displayName(user),
      recipientType: body.recipient_id ? (body.recipient_type ?? "user") : null,
      recipientId: body.recipient_id ?? null,
      recipientName: body.recipient_id ? (body.recipient_name ?? null) : null,
      title: body.title,
      body: body.body,
    })
    .returning();
  return c.json({ message: publicRow(row, user.id) }, 201);
});

const idSchema = z.string().uuid();

messageRoutes.delete("/messages/:id", async (c) => {
  const user = c.get("user")!;
  const parsed = idSchema.safeParse(c.req.param("id"));
  if (!parsed.success) {
    return c.json({ error: "invalid_id", message: "Message id must be a uuid." }, 400);
  }
  const deleted = await db
    .delete(messages)
    .where(and(eq(messages.id, parsed.data), eq(messages.ownerId, user.id)))
    .returning({ id: messages.id });
  if (!deleted.length) {
    return c.json({ error: "not_found", message: "No message with that id." }, 404);
  }
  return c.json({ deleted: true, id: deleted[0].id });
});

messageRoutes.patch("/messages/:id/read", async (c) => {
  const user = c.get("user")!;
  const parsed = idSchema.safeParse(c.req.param("id"));
  if (!parsed.success) {
    return c.json({ error: "invalid_id", message: "Message id must be a uuid." }, 400);
  }
  const [row] = await db
    .update(messages)
    .set({ readAt: new Date() })
    .where(and(eq(messages.id, parsed.data), eq(messages.ownerId, user.id)))
    .returning();
  if (!row) {
    return c.json({ error: "not_found", message: "No message with that id." }, 404);
  }
  return c.json({ message: publicRow(row, user.id) });
});
