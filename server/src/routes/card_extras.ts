import { Hono } from "hono";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.js";
import { cards, cardComments, cardLinks } from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import { requireAgentScope, setAgentActivityDetail } from "../middleware/agent.js";
import { logActivity } from "../lib/activity.js";
import { displayName } from "../lib/displayName.js";
import type { AppEnv } from "../lib/types.js";

// ---------------------------------------------------------------------------
// Card extras: full-card detail, threaded comments, attachment links.
// Same guard model as the kanban routes: user session (single user == owner);
// every route resolves through the card row, so a nonexistent card is a 404.
// ---------------------------------------------------------------------------

const cardIdSchema = z.string().uuid();

const createCommentSchema = z.object({
  body: z.string().trim().min(1).max(4000),
  /** uuid of a comment on the same card that this one replies to. */
  parentId: z.string().uuid().nullable().optional(),
  /** "agent" lets automations post replies via the API; default "user". */
  authorType: z.enum(["user", "agent"]).optional(),
  authorId: z.string().trim().max(120).optional(),
  authorName: z.string().trim().max(120).optional(),
});

const createLinkSchema = z.object({
  label: z.string().trim().min(1).max(120),
  /** External URL or "page:<pageId>" for an internal workspace page. */
  href: z.string().trim().min(1).max(1000),
  kind: z.enum(["url", "page", "workspace"]).optional(),
});

const PAGE_HREF = /^page:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function publicComment(row: typeof cardComments.$inferSelect) {
  return {
    id: row.id,
    cardId: row.cardId,
    authorType: row.authorType,
    authorId: row.authorId,
    authorName: row.authorName,
    body: row.body,
    parentId: row.parentId,
    createdAt: row.createdAt,
  };
}

function publicLink(row: typeof cardLinks.$inferSelect) {
  return {
    id: row.id,
    cardId: row.cardId,
    label: row.label,
    href: row.href,
    kind: row.kind,
    createdAt: row.createdAt,
  };
}

/** Resolve the card (and its board, for ownership context) or answer 404. */
async function findCard(cardId: string) {
  const [card] = await db.select().from(cards).where(eq(cards.id, cardId));
  return card ?? null;
}

export const cardExtrasRoutes = new Hono<AppEnv>();

cardExtrasRoutes.use("*", requireUserSession);

// --- full card detail (the peek's data source) ------------------------------

cardExtrasRoutes.get("/cards/:cardId", async (c) => {
  const parsed = cardIdSchema.safeParse(c.req.param("cardId"));
  if (!parsed.success) {
    return c.json({ error: "invalid_id", message: "Card id must be a uuid." }, 400);
  }
  const card = await findCard(parsed.data);
  if (!card) {
    return c.json({ error: "not_found", message: "No card with that id." }, 404);
  }
  return c.json({ card });
});

// --- comments ----------------------------------------------------------------

cardExtrasRoutes.get("/cards/:cardId/comments", async (c) => {
  const parsed = cardIdSchema.safeParse(c.req.param("cardId"));
  if (!parsed.success) {
    return c.json({ error: "invalid_id", message: "Card id must be a uuid." }, 400);
  }
  const card = await findCard(parsed.data);
  if (!card) {
    return c.json({ error: "not_found", message: "No card with that id." }, 404);
  }
  const rows = await db
    .select()
    .from(cardComments)
    .where(eq(cardComments.cardId, card.id))
    .orderBy(asc(cardComments.createdAt));
  return c.json({ comments: rows.map(publicComment) });
});

cardExtrasRoutes.post("/cards/:cardId/comments", async (c) => {
  const parsedCard = cardIdSchema.safeParse(c.req.param("cardId"));
  if (!parsedCard.success) {
    return c.json({ error: "invalid_id", message: "Card id must be a uuid." }, 400);
  }
  const card = await findCard(parsedCard.data);
  if (!card) {
    return c.json({ error: "not_found", message: "No card with that id." }, 404);
  }
  const parsed = createCommentSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json(
      { error: "invalid_body", message: "body is required.", issues: parsed.error.issues },
      400
    );
  }
  const body = parsed.data;
  let parentId: string | null = null;
  if (body.parentId) {
    const [parent] = await db
      .select({ id: cardComments.id, cardId: cardComments.cardId })
      .from(cardComments)
      .where(eq(cardComments.id, body.parentId));
    if (!parent || parent.cardId !== card.id) {
      return c.json(
        { error: "invalid_parent", message: "parentId is not a comment of this card." },
        400
      );
    }
    parentId = parent.id;
  }
  const user = c.get("user")!;
  const authorType = body.authorType ?? "user";
  const [comment] = await db
    .insert(cardComments)
    .values({
      cardId: card.id,
      authorType,
      authorId: body.authorType === "agent" ? body.authorId ?? null : user.id,
      authorName: body.authorName ?? (authorType === "user" ? displayName(user) : null),
      body: body.body,
      parentId,
    })
    .returning();
  if (authorType === "user") {
    logActivity({
      actorType: "user",
      userId: user.id,
      section: "kanban",
      action: "create",
      detail: `comment on card "${card.title}"`,
    });
  }
  return c.json({ comment: publicComment(comment) }, 201);
});

cardExtrasRoutes.delete("/card-comments/:commentId", async (c) => {
  const parsed = z.string().uuid().safeParse(c.req.param("commentId"));
  if (!parsed.success) {
    return c.json({ error: "invalid_id", message: "Comment id must be a uuid." }, 400);
  }
  const deleted = await db
    .delete(cardComments)
    .where(eq(cardComments.id, parsed.data))
    .returning({ id: cardComments.id });
  if (!deleted.length) {
    return c.json({ error: "not_found", message: "No comment with that id." }, 404);
  }
  return c.json({ deleted: true, id: deleted[0].id });
});

// --- links -------------------------------------------------------------------

cardExtrasRoutes.get("/cards/:cardId/links", async (c) => {
  const parsed = cardIdSchema.safeParse(c.req.param("cardId"));
  if (!parsed.success) {
    return c.json({ error: "invalid_id", message: "Card id must be a uuid." }, 400);
  }
  const card = await findCard(parsed.data);
  if (!card) {
    return c.json({ error: "not_found", message: "No card with that id." }, 404);
  }
  const rows = await db
    .select()
    .from(cardLinks)
    // URL pills only: page/task/event relations moved to the symmetric links
    // table (see routes/links.ts), and the boot backfill migrates any stragglers.
    .where(and(eq(cardLinks.cardId, card.id), eq(cardLinks.kind, "url")))
    .orderBy(asc(cardLinks.createdAt));
  return c.json({ links: rows.map(publicLink) });
});

cardExtrasRoutes.post("/cards/:cardId/links", async (c) => {
  const parsedCard = cardIdSchema.safeParse(c.req.param("cardId"));
  if (!parsedCard.success) {
    return c.json({ error: "invalid_id", message: "Card id must be a uuid." }, 400);
  }
  const card = await findCard(parsedCard.data);
  if (!card) {
    return c.json({ error: "not_found", message: "No card with that id." }, 404);
  }
  const parsed = createLinkSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json(
      { error: "invalid_body", message: "label and href are required.", issues: parsed.error.issues },
      400
    );
  }
  const body = parsed.data;
  // Page relations moved to the symmetric links table so the page side can
  // see them too; this endpoint is external URL pills only from here on.
  const kind =
    body.kind ?? (PAGE_HREF.test(body.href) ? "page" : "url");
  if (kind !== "url") {
    return c.json(
      {
        error: "kind_moved",
        message: 'Page links live in the links table now — POST /links with targetType "page".',
      },
      400
    );
  }
  const [link] = await db
    .insert(cardLinks)
    .values({ cardId: card.id, label: body.label, href: body.href, kind })
    .returning();
  const user = c.get("user")!;
  logActivity({
    actorType: "user",
    userId: user.id,
    section: "kanban",
    action: "create",
    detail: `link "${link.label}" on card "${card.title}"`,
  });
  return c.json({ link: publicLink(link) }, 201);
});

cardExtrasRoutes.delete("/card-links/:linkId", async (c) => {
  const parsed = z.string().uuid().safeParse(c.req.param("linkId"));
  if (!parsed.success) {
    return c.json({ error: "invalid_id", message: "Link id must be a uuid." }, 400);
  }
  const deleted = await db
    .delete(cardLinks)
    .where(eq(cardLinks.id, parsed.data))
    .returning({ id: cardLinks.id, label: cardLinks.label });
  if (!deleted.length) {
    return c.json({ error: "not_found", message: "No link with that id." }, 404);
  }
  return c.json({ deleted: true, id: deleted[0].id });
});

// --- agent card comments ----------------------------------------------------
//
// The conversation layer between the owner and an automation: the agent reads
// the thread to pick up instructions, questions and approvals, and posts its
// own questions / progress reports back into it. Same three handlers as the
// user router above, guarded by the kanban scope instead of a session; the
// actor is always the agent, so authorType defaults to "agent" here and
// authorId/authorName fall back to the authenticated agent row. No logActivity
// call — requireAgentScope already writes the single api_call row, and the
// item-level detail rides on it through setAgentActivityDetail.

export const agentCardCommentRoutes = new Hono<AppEnv>();

agentCardCommentRoutes.get(
  "/cards/:cardId/comments",
  requireAgentScope("kanban", "read"),
  async (c) => {
    const parsed = cardIdSchema.safeParse(c.req.param("cardId"));
    if (!parsed.success) {
      return c.json({ error: "invalid_id", message: "Card id must be a uuid." }, 400);
    }
    const card = await findCard(parsed.data);
    if (!card) {
      return c.json({ error: "not_found", message: "No card with that id." }, 404);
    }
    const rows = await db
      .select()
      .from(cardComments)
      .where(eq(cardComments.cardId, card.id))
      .orderBy(asc(cardComments.createdAt));
    return c.json({ comments: rows.map(publicComment) });
  }
);

agentCardCommentRoutes.post(
  "/cards/:cardId/comments",
  requireAgentScope("kanban", "write"),
  async (c) => {
    const parsedCard = cardIdSchema.safeParse(c.req.param("cardId"));
    if (!parsedCard.success) {
      return c.json({ error: "invalid_id", message: "Card id must be a uuid." }, 400);
    }
    const card = await findCard(parsedCard.data);
    if (!card) {
      return c.json({ error: "not_found", message: "No card with that id." }, 404);
    }
    const parsed = createCommentSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        { error: "invalid_body", message: "body is required.", issues: parsed.error.issues },
        400
      );
    }
    const body = parsed.data;
    let parentId: string | null = null;
    if (body.parentId) {
      const [parent] = await db
        .select({ id: cardComments.id, cardId: cardComments.cardId })
        .from(cardComments)
        .where(eq(cardComments.id, body.parentId));
      if (!parent || parent.cardId !== card.id) {
        return c.json(
          { error: "invalid_parent", message: "parentId is not a comment of this card." },
          400
        );
      }
      parentId = parent.id;
    }
    const agent = c.get("agent");
    const [comment] = await db
      .insert(cardComments)
      .values({
        cardId: card.id,
        authorType: "agent",
        authorId: body.authorId ?? agent?.id ?? null,
        authorName: body.authorName ?? agent?.name ?? null,
        body: body.body,
        parentId,
      })
      .returning();
    setAgentActivityDetail(c, `comment on card "${card.title}"`);
    return c.json({ comment: publicComment(comment) }, 201);
  }
);

agentCardCommentRoutes.delete(
  "/card-comments/:commentId",
  requireAgentScope("kanban", "write"),
  async (c) => {
    const parsed = z.string().uuid().safeParse(c.req.param("commentId"));
    if (!parsed.success) {
      return c.json({ error: "invalid_id", message: "Comment id must be a uuid." }, 400);
    }
    const [owned] = await db
      .select({ id: cardComments.id, cardId: cardComments.cardId })
      .from(cardComments)
      .where(eq(cardComments.id, parsed.data));
    if (!owned) {
      return c.json({ error: "not_found", message: "No comment with that id." }, 404);
    }
    const card = await findCard(owned.cardId);
    await db.delete(cardComments).where(eq(cardComments.id, parsed.data));
    setAgentActivityDetail(c, `deleted a comment${card ? ` on card "${card.title}"` : ""}`);
    return c.json({ deleted: true, id: owned.id });
  }
);

// --- agent card links -------------------------------------------------------
//
// The same three link endpoints for /api/agent/*: bearer token + kanban scope
// instead of a user session, so an agent without kanban write gets the exact
// 403 requireAgentScope hands the kanban routes. Validation, status codes and
// the publicLink payload are identical to the user handlers above; the only
// difference is the actor — the guard writes the one api_call activity row
// (actorType "agent", agentId set) and the POST attaches its human detail.

export const agentCardLinkRoutes = new Hono<AppEnv>();

agentCardLinkRoutes.get(
  "/cards/:cardId/links",
  requireAgentScope("kanban", "read"),
  async (c) => {
    const parsed = cardIdSchema.safeParse(c.req.param("cardId"));
    if (!parsed.success) {
      return c.json({ error: "invalid_id", message: "Card id must be a uuid." }, 400);
    }
    const card = await findCard(parsed.data);
    if (!card) {
      return c.json({ error: "not_found", message: "No card with that id." }, 404);
    }
    const rows = await db
      .select()
      .from(cardLinks)
      // URL pills only — same split as the user mount (relations live in links).
      .where(and(eq(cardLinks.cardId, card.id), eq(cardLinks.kind, "url")))
      .orderBy(asc(cardLinks.createdAt));
    return c.json({ links: rows.map(publicLink) });
  }
);

agentCardLinkRoutes.post(
  "/cards/:cardId/links",
  requireAgentScope("kanban", "write"),
  async (c) => {
    const parsedCard = cardIdSchema.safeParse(c.req.param("cardId"));
    if (!parsedCard.success) {
      return c.json({ error: "invalid_id", message: "Card id must be a uuid." }, 400);
    }
    const card = await findCard(parsedCard.data);
    if (!card) {
      return c.json({ error: "not_found", message: "No card with that id." }, 404);
    }
    const parsed = createLinkSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        { error: "invalid_body", message: "label and href are required.", issues: parsed.error.issues },
        400
      );
    }
    const body = parsed.data;
    // Page relations moved to the symmetric links table; URL pills only here.
    const kind =
      body.kind ?? (PAGE_HREF.test(body.href) ? "page" : "url");
    if (kind !== "url") {
      return c.json(
        {
          error: "kind_moved",
          message: 'Page links live in the links table now — POST /links with targetType "page".',
        },
        400
      );
    }
    const [link] = await db
      .insert(cardLinks)
      .values({ cardId: card.id, label: body.label, href: body.href, kind })
      .returning();
    setAgentActivityDetail(c, `link "${link.label}" on card "${card.title}"`);
    return c.json({ link: publicLink(link) }, 201);
  }
);

agentCardLinkRoutes.delete(
  "/card-links/:linkId",
  requireAgentScope("kanban", "write"),
  async (c) => {
    const parsed = z.string().uuid().safeParse(c.req.param("linkId"));
    if (!parsed.success) {
      return c.json({ error: "invalid_id", message: "Link id must be a uuid." }, 400);
    }
    const deleted = await db
      .delete(cardLinks)
      .where(eq(cardLinks.id, parsed.data))
      .returning({ id: cardLinks.id, label: cardLinks.label });
    if (!deleted.length) {
      return c.json({ error: "not_found", message: "No link with that id." }, 404);
    }
    return c.json({ deleted: true, id: deleted[0].id });
  }
);
