import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";
import { eq, asc } from "drizzle-orm";
import { db } from "../db/index.js";
import { pages, pageAttachments } from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import { requireAgentScope } from "../middleware/agent.js";
import { logActivity } from "../lib/activity.js";
import { deleteLinksFor } from "./links.js";
import { personalSpaceId } from "../lib/spaces.js";
import { removeAttachmentsForPageTree } from "./pageAttachments.js";
import type { AppEnv } from "../lib/types.js";

const createPageSchema = z.object({
  title: z.string().trim().max(300).optional(),
  icon: z.string().max(16).nullable().optional(),
  position: z.number().finite().optional(),
});

const updatePageSchema = z.object({
  title: z.string().trim().max(300).optional(),
  icon: z.string().max(16).nullable().optional(),
  content: z.array(z.unknown()).max(5000).optional(),
  position: z.number().finite().optional(),
});

const pageIdSchema = z.string().uuid();

/** Flat list: the workstation has no nesting, so every page is a root. */
function publicPage(page: typeof pages.$inferSelect) {
  return {
    id: page.id,
    // Kept in the payload for client compatibility: the tree is flat now.
    parentId: null,
    title: page.title,
    icon: page.icon,
    content: page.content,
    position: page.position,
    spaceId: page.spaceId,
    createdAt: page.createdAt,
    updatedAt: page.updatedAt,
  };
}

function logDetail(page: { title: string; id: string }) {
  return `page "${page.title}"`;
}

/* ------------------------------------------------------- search flattening */

/**
 * Plain text carried by one content block. Blocks that hold no searchable text
 * (attachment, divider) and unknown shapes return "".
 */
function blockText(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const block = value as Record<string, unknown>;
  const type = typeof block.type === "string" ? block.type : "";
  switch (type) {
    case "paragraph":
    case "heading":
    case "todo":
    case "bullet":
      return typeof block.text === "string" ? block.text : "";
    case "table": {
      if (!Array.isArray(block.rows)) return "";
      return block.rows
        .filter((row): row is unknown[] => Array.isArray(row))
        .map((row) => row.map((cell) => (typeof cell === "string" ? cell : "")).join(" "))
        .join(" ");
    }
    /* Shortcut (mention) pills carry their label in `label`, which belongs in
       the search index. Columns and database blocks no longer exist in any
       page content, so there is nothing to flatten for them. */
    case "shortcut":
      return typeof block.label === "string" ? block.label : "";
    default:
      return "";
  }
}

/** Collapse a content block array into one whitespace-normalised string. */
function flattenContent(value: unknown): string {
  if (!Array.isArray(value)) return "";
  const parts: string[] = [];
  for (const item of value) {
    const text = blockText(item).replace(/\s+/g, " ").trim();
    if (text) parts.push(text);
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

const SNIPPET_MAX = 120;
const SNIPPET_CONTEXT = 40;

/**
 * A <=120 char plain-text window around the first hit, with 40 chars of
 * leading context and an ellipsis on whichever side was trimmed. No hit means
 * the head of the text stands in.
 */
function makeSnippet(text: string, needle: string): string {
  const plain = text.replace(/\s+/g, " ").trim();
  if (!plain) return "";
  const at = plain.toLowerCase().indexOf(needle);
  const start = at < 0 ? 0 : Math.max(0, at - SNIPPET_CONTEXT);
  const head = start > 0 ? "…" : "";
  const tailNeeded = plain.length - start > SNIPPET_MAX - head.length;
  const budget = SNIPPET_MAX - head.length - (tailNeeded ? 1 : 0);
  const end = Math.min(plain.length, start + budget);
  return head + plain.slice(start, end) + (tailNeeded ? "…" : "");
}

type SearchMatch = "title" | "content" | "file";

/**
 * Docs routes shared by /api/user/* (session, full access) and /api/agent/*
 * (bearer token + docs scope). Same data, different guards.
 */
export function pageRoutesFor(auth: "user" | "agent"): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  const guard = (mode: "read" | "write"): MiddlewareHandler<AppEnv> =>
    auth === "agent" ? requireAgentScope("docs", mode) : requireUserSession;

  // Activity rows for human writes only: agent writes are already recorded as a
  // single api_call row by requireAgentScope, so logging here would double count.
  function logWorkspace(
    c: Context<AppEnv>,
    action: "create" | "update" | "delete",
    detail: string
  ): void {
    if (auth !== "user") return;
    const user = c.get("user");
    if (!user) return;
    logActivity({ actorType: "user", userId: user.id, section: "docs", action, detail });
  }

  r.get("/pages", guard("read"), async (c) => {
    const rows = await db.select().from(pages).orderBy(asc(pages.position), asc(pages.createdAt));
    return c.json({ pages: rows.map(publicPage) });
  });

  // Registered before the /pages/:id handlers so "search" is never read as an id.
  // There are only a handful of pages, so this scans in memory: title first,
  // then block text, then attachment filenames. One row per page, best match.
  r.get("/pages/search", guard("read"), async (c) => {
    const rawQuery = c.req.query("q");
    const q = typeof rawQuery === "string" ? rawQuery.trim() : "";
    if (q.length < 1 || q.length > 200) {
      return c.json(
        { error: "invalid_query", message: "q must be 1-200 characters." },
        400
      );
    }
    const rawLimit = c.req.query("limit");
    const parsedLimit = rawLimit === undefined ? 20 : Number.parseInt(rawLimit, 10);
    const limit =
      Number.isFinite(parsedLimit) && parsedLimit >= 1 ? Math.min(50, parsedLimit) : 20;
    const needle = q.toLowerCase();

    const rows = await db.select().from(pages).orderBy(asc(pages.position), asc(pages.createdAt));
    const files = await db
      .select({ pageId: pageAttachments.pageId, filename: pageAttachments.filename })
      .from(pageAttachments);

    const filenamesByPage = new Map<string, string[]>();
    for (const file of files) {
      const list = filenamesByPage.get(file.pageId);
      if (list) list.push(file.filename);
      else filenamesByPage.set(file.pageId, [file.filename]);
    }

    const rank: Record<SearchMatch, number> = { title: 0, content: 1, file: 2 };
    const hits: {
      pageId: string;
      title: string;
      icon: string | null;
      snippet: string;
      match: SearchMatch;
      order: number;
    }[] = [];

    rows.forEach((page, index) => {
      const text = flattenContent(page.content);
      let match: SearchMatch | null = null;
      let snippet = "";
      if (page.title.toLowerCase().includes(needle)) {
        match = "title";
        // The title is already shown, so the snippet previews the body (or the
        // title itself for an empty page).
        snippet = makeSnippet(text || page.title, needle);
      } else if (text.toLowerCase().includes(needle)) {
        match = "content";
        snippet = makeSnippet(text, needle);
      } else {
        const hit = (filenamesByPage.get(page.id) ?? []).find((name) =>
          name.toLowerCase().includes(needle)
        );
        if (hit !== undefined) {
          match = "file";
          snippet = makeSnippet(hit, needle);
        }
      }
      if (!match) return;
      hits.push({
        pageId: page.id,
        title: page.title,
        icon: page.icon,
        snippet,
        match,
        order: index,
      });
    });

    // Title hits first, then content, then filename; pages keep their list
    // order (position, createdAt) inside each group.
    hits.sort((a, b) => rank[a.match] - rank[b.match] || a.order - b.order);

    const results = hits
      .slice(0, limit)
      .map((hit) => ({
        pageId: hit.pageId,
        title: hit.title,
        icon: hit.icon,
        snippet: hit.snippet,
        match: hit.match,
      }));
    return c.json({ results });
  });

  r.post("/pages", guard("write"), async (c) => {
    const parsed = createPageSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        { error: "invalid_body", message: "Invalid page payload.", issues: parsed.error.issues },
        400
      );
    }
    const body = parsed.data;
    // File the page under the creator's personal space (agents have none).
    const [page] = await db
      .insert(pages)
      .values({
        parentId: null,
        title: body.title?.length ? body.title : "Untitled",
        icon: body.icon ?? null,
        position: body.position ?? 0,
        spaceId: await personalSpaceId(c.get("user")?.id),
      })
      .returning();
    logWorkspace(c, "create", logDetail(page));
    return c.json({ page: publicPage(page) }, 201);
  });

  r.patch("/pages/:id", guard("write"), async (c) => {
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

  r.delete("/pages/:id", guard("write"), async (c) => {
    const id = c.req.param("id");
    if (!pageIdSchema.safeParse(id).success) {
      return c.json({ error: "invalid_id", message: "Page id must be a UUID." }, 400);
    }
    const [existing] = await db.select().from(pages).where(eq(pages.id, id));
    if (!existing) {
      return c.json({ error: "not_found", message: "No page with that id." }, 404);
    }
    // No subpages any more: only this page goes, so only its own links go.
    await deleteLinksFor("page", id);
    // Attachment rows cascade with the page, but the bytes on disk do not.
    // pageAttachments.ts exports only the tree variant; with a flat workspace
    // the tree is this single page, so it removes exactly one page's files.
    await removeAttachmentsForPageTree(id);
    await db.delete(pages).where(eq(pages.id, id));
    logWorkspace(c, "delete", logDetail(existing));
    return c.json({ ok: true });
  });

  return r;
}

/** User-session page CRUD: GET/POST /pages, GET /pages/search, PATCH/DELETE /pages/:id. */
export const pageRoutes = pageRoutesFor("user");
/** Agent-scoped docs CRUD (bearer token + "docs" scope). */
export const agentPageRoutes = pageRoutesFor("agent");
