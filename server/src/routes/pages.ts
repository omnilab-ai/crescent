import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";
import { eq, asc } from "drizzle-orm";
import { db } from "../db/index.js";
import { pages, pageAttachments, workstationFolders } from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import { requireAgentScope } from "../middleware/agent.js";
import { logActivity } from "../lib/activity.js";
import { deleteLinksFor } from "./links.js";
import { personalSpaceId } from "../lib/spaces.js";
import { removeAttachmentsForPageTree } from "./pageAttachments.js";
import {
  ENTRY_BODY_MAX,
  ENTRY_TITLE_MAX,
  checkImageMedia,
  emptyEntryData,
  folderPathSchema,
  validateEntryCandidate,
  type EntryIssue,
  type EntryKind,
} from "../lib/entries.js";
import type { AppEnv } from "../lib/types.js";
import type { PageEntryData } from "../db/schema.js";

const entryKindSchema = z.enum(["text", "html", "image", "table"]);

const createPageSchema = z.object({
  title: z.string().trim().max(ENTRY_TITLE_MAX).optional(),
  icon: z.string().max(16).nullable().optional(),
  position: z.number().finite().optional(),
  kind: entryKindSchema.optional(),
  folder: z.string().max(180).optional(),
  body: z.string().max(ENTRY_BODY_MAX).optional(),
  data: z.unknown().optional(),
  mediaId: z.string().uuid().nullable().optional(),
});

const updatePageSchema = z.object({
  rev: z.number().int().nonnegative().optional(),
  title: z.string().trim().max(ENTRY_TITLE_MAX).optional(),
  icon: z.string().max(16).nullable().optional(),
  position: z.number().finite().optional(),
  kind: entryKindSchema.optional(),
  folder: z.string().max(180).optional(),
  body: z.string().max(ENTRY_BODY_MAX).optional(),
  data: z.unknown().optional(),
  mediaId: z.string().uuid().nullable().optional(),
});

const appendRowSchema = z.object({
  values: z.record(z.string(), z.string().max(2000)),
});

const pageIdSchema = z.string().uuid();

type PageRow = typeof pages.$inferSelect;

/**
 * The wire shape of one entry. `content` (the frozen legacy block array) is
 * deliberately absent: the entry surface never reads or writes it.
 */
function publicEntry(page: PageRow) {
  return {
    id: page.id,
    title: page.title,
    kind: page.kind as EntryKind,
    folder: page.folder,
    body: page.body,
    data: page.data ?? null,
    mediaId: page.mediaId ?? null,
    icon: page.icon,
    pinned: page.pinned,
    position: page.position,
    rev: page.rev,
    spaceId: page.spaceId,
    createdAt: page.createdAt,
    updatedAt: page.updatedAt,
  };
}

function logDetail(page: { title: string; id: string }) {
  return `page "${page.title}"`;
}

function invalidEntry(issues: EntryIssue[]) {
  return { error: "invalid_entry", issues };
}

/** Keep a folder marker row so an empty folder can still exist in the rail. */
async function ensureFolderMarker(path: string, spaceId: string | null): Promise<void> {
  if (!path) return;
  const segments = path.split("/");
  for (let index = 1; index <= segments.length; index += 1) {
    const prefix = segments.slice(0, index).join("/");
    await db
      .insert(workstationFolders)
      .values({ path: prefix, spaceId })
      .onConflictDoNothing();
  }
}

/* ------------------------------------------------------- folder derivation */

/** Folders are derived, never stored for membership: paths from entries plus
 *  marker rows, with each ancestor included so the rail has a parent node. */
function deriveFolders(
  rows: PageRow[],
  markers: { path: string }[]
): { path: string; count: number }[] {
  const paths = new Set<string>();
  const addWithAncestors = (path: string): void => {
    if (!path) return;
    const segments = path.split("/");
    for (let index = 1; index <= segments.length; index += 1) {
      paths.add(segments.slice(0, index).join("/"));
    }
  };
  rows.forEach((row) => addWithAncestors(row.folder));
  markers.forEach((marker) => addWithAncestors(marker.path));
  return [...paths].sort().map((path) => {
    const prefix = `${path}/`;
    const count = rows.filter(
      (row) => row.folder === path || row.folder.startsWith(prefix)
    ).length;
    return { path, count };
  });
}

/* ------------------------------------------------------- search flattening */

const SNIPPET_MAX = 120;
const SNIPPET_CONTEXT = 40;

function normalise(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function tableText(data: PageEntryData | null): string {
  if (!data) return "";
  return data.rows
    .map((row) => Object.values(row).join(" "))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * One function, no per-kind switch: title, then body, then every table cell,
 * then the attachment filename. Priority decides the match label and ranking.
 */
function searchText(entry: PageRow, filename: string): string {
  return normalise([entry.title, entry.body, tableText(entry.data), filename].join(" \n "));
}

/**
 * A <=120 char plain-text window around the first hit, with 40 chars of
 * leading context and an ellipsis on whichever side was trimmed. No hit means
 * the head of the text stands in.
 */
function makeSnippet(text: string, needle: string): string {
  const plain = normalise(text);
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
    const rows = await db
      .select()
      .from(pages)
      .orderBy(asc(pages.folder), asc(pages.position), asc(pages.createdAt));
    const markers = await db
      .select({ path: workstationFolders.path })
      .from(workstationFolders)
      .orderBy(asc(workstationFolders.path));
    return c.json({
      pages: rows.map(publicEntry),
      folders: deriveFolders(rows, markers),
    });
  });

  // Registered before the /pages/:id handlers so "search" is never read as an id.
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

    const rows = await db
      .select()
      .from(pages)
      .orderBy(asc(pages.folder), asc(pages.position), asc(pages.createdAt));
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
      folder: string;
      snippet: string;
      match: SearchMatch;
      order: number;
    }[] = [];

    rows.forEach((page, index) => {
      const filenames = filenamesByPage.get(page.id) ?? [];
      const filename = filenames.find((name) => name.toLowerCase().includes(needle)) ?? "";
      const text = searchText(page, filename);
      let match: SearchMatch | null = null;
      if (page.title.toLowerCase().includes(needle)) {
        match = "title";
      } else if (
        normalise(`${page.body} ${tableText(page.data)}`).toLowerCase().includes(needle)
      ) {
        match = "content";
      } else if (filename) {
        match = "file";
      }
      if (!match) return;
      hits.push({
        pageId: page.id,
        title: page.title,
        folder: page.folder,
        snippet: makeSnippet(text, needle),
        match,
        order: index,
      });
    });

    // Title hits first, then content, then filename; entries keep their list
    // order (folder, position, createdAt) inside each group.
    hits.sort((a, b) => rank[a.match] - rank[b.match] || a.order - b.order);

    const results = hits.slice(0, limit).map((hit) => ({
      pageId: hit.pageId,
      title: hit.title,
      folder: hit.folder,
      snippet: hit.snippet,
      match: hit.match,
    }));
    return c.json({ results });
  });

  r.post("/pages", guard("write"), async (c) => {
    const parsed = createPageSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        { error: "invalid_body", message: "Invalid entry payload.", issues: parsed.error.issues },
        400
      );
    }
    const input = parsed.data;
    const kind = input.kind ?? "text";
    const folder = input.folder ?? "";
    const body = input.body ?? "";
    const givenData = input.data;
    const mediaId = input.mediaId ?? null;

    if (folder !== "") {
      const folderCheck = folderPathSchema.safeParse(folder);
      if (!folderCheck.success) {
        return c.json(
          invalidEntry(
            folderCheck.error.issues.map((issue) => ({
              path: issue.path.join("."),
              message: issue.message,
            }))
          ),
          422
        );
      }
    }

    if (kind === "table" && givenData === undefined) {
      // A newly created table starts as an empty grid; the columns arrive in the
      // same POST or in a later PATCH.
      const candidate = {
        kind,
        body,
        data: emptyEntryData(),
        mediaId: null,
      };
      const check = validateEntryCandidate(candidate);
      if (!check.ok) return c.json(invalidEntry(check.issues), 422);
    } else if (kind === "image" && mediaId === null) {
      // Shell for the agent path: create the entry, upload, then PATCH mediaId.
      // Body length is the only thing that can be wrong at this point.
      if (body.length > ENTRY_BODY_MAX) {
        return c.json(
          invalidEntry([
            { path: "body", message: `The body exceeds ${ENTRY_BODY_MAX} characters.` },
          ]),
          422
        );
      }
    } else {
      const candidate = {
        kind,
        body,
        data: kind === "table" ? givenData : null,
        mediaId: kind === "image" ? mediaId : null,
      };
      const check = validateEntryCandidate(candidate);
      if (!check.ok) return c.json(invalidEntry(check.issues), 422);
      if (kind === "image" && mediaId) {
        // No entry id exists yet, so any attachment belongs to someone else.
        return c.json(
          invalidEntry([
            { path: "mediaId", message: "Create the entry first, then attach its image." },
          ]),
          422
        );
      }
    }

    const spaceId = await personalSpaceId(c.get("user")?.id);
    const [page] = await db
      .insert(pages)
      .values({
        parentId: null,
        title: input.title?.length ? input.title : "Untitled",
        icon: input.icon ?? null,
        kind,
        folder,
        body,
        data: kind === "table" ? ((givenData as PageEntryData | undefined) ?? emptyEntryData()) : null,
        mediaId: null,
        position: input.position ?? 0,
        spaceId,
      })
      .returning();
    await ensureFolderMarker(folder, spaceId);
    logWorkspace(c, "create", logDetail(page));
    return c.json({ page: publicEntry(page) }, 201);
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
        { error: "invalid_body", message: "Invalid entry payload.", issues: parsed.error.issues },
        400
      );
    }
    const patch = parsed.data;

    if (patch.rev === undefined) {
      return c.json(
        {
          error: "rev_required",
          message: "Send the current rev so a stale write cannot overwrite a newer one.",
          page: publicEntry(existing),
        },
        428
      );
    }
    if (patch.rev !== existing.rev) {
      return c.json(
        {
          error: "conflict",
          message: "This entry changed elsewhere. Reload it and merge.",
          page: publicEntry(existing),
        },
        409
      );
    }

    if (patch.folder !== undefined && patch.folder !== "") {
      const folderCheck = folderPathSchema.safeParse(patch.folder);
      if (!folderCheck.success) {
        return c.json(
          invalidEntry(
            folderCheck.error.issues.map((issue) => ({
              path: issue.path.join("."),
              message: issue.message,
            }))
          ),
          422
        );
      }
    }

    const kind = (patch.kind ?? existing.kind) as EntryKind;
    const body = patch.body ?? existing.body;
    const data = patch.data !== undefined ? patch.data : existing.data;
    const mediaId = patch.mediaId !== undefined ? patch.mediaId : existing.mediaId;

    // Validate the effective row, not just the fields present in the patch: a
    // kind change that would strand data or mediaId is refused, not nulled.
    const candidate = { kind, body, data, mediaId };
    const check = validateEntryCandidate(candidate);
    if (!check.ok) return c.json(invalidEntry(check.issues), 422);

    if (kind === "image" && mediaId) {
      const mediaIssue = await checkImageMedia(id, mediaId);
      if (mediaIssue) return c.json(invalidEntry([mediaIssue]), 422);
    }

    const [page] = await db
      .update(pages)
      .set({
        title:
          patch.title !== undefined
            ? patch.title.length
              ? patch.title
              : "Untitled"
            : existing.title,
        icon: patch.icon !== undefined ? patch.icon : existing.icon,
        kind,
        folder: patch.folder !== undefined ? patch.folder : existing.folder,
        body,
        data: kind === "table" ? (data as PageEntryData) : null,
        mediaId: kind === "image" ? mediaId : null,
        position: patch.position !== undefined ? patch.position : existing.position,
        rev: existing.rev + 1,
        updatedAt: new Date(),
      })
      .where(eq(pages.id, id))
      .returning();
    await ensureFolderMarker(page.folder, page.spaceId ?? null);
    logWorkspace(c, "update", logDetail(page));
    return c.json({ page: publicEntry(page) });
  });

  // The one-call append an agent uses to log a row without a read or a rev.
  r.post("/pages/:id/rows", guard("write"), async (c) => {
    const id = c.req.param("id");
    if (!pageIdSchema.safeParse(id).success) {
      return c.json({ error: "invalid_id", message: "Page id must be a UUID." }, 400);
    }
    const [existing] = await db.select().from(pages).where(eq(pages.id, id));
    if (!existing) {
      return c.json({ error: "not_found", message: "No page with that id." }, 404);
    }
    if (existing.kind !== "table" || !existing.data) {
      return c.json(
        invalidEntry([{ path: "kind", message: "Only a table entry can take an appended row." }]),
        422
      );
    }
    const parsed = appendRowSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        { error: "invalid_body", message: "Invalid row payload.", issues: parsed.error.issues },
        400
      );
    }

    const nextData: PageEntryData = {
      columns: existing.data.columns,
      rows: [...existing.data.rows, parsed.data.values],
    };
    const check = validateEntryCandidate({
      kind: "table",
      body: existing.body,
      data: nextData,
      mediaId: null,
    });
    if (!check.ok) return c.json(invalidEntry(check.issues), 422);

    const [page] = await db
      .update(pages)
      .set({ data: nextData, rev: existing.rev + 1, updatedAt: new Date() })
      .where(eq(pages.id, id))
      .returning();
    logWorkspace(c, "update", `${logDetail(page)} row appended`);
    return c.json({ page: publicEntry(page) });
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
    // The tree is flat at the data layer: only this entry's links and files go.
    await deleteLinksFor("page", id);
    // Attachment rows cascade with the page, but the bytes on disk do not.
    await removeAttachmentsForPageTree(id);
    await db.delete(pages).where(eq(pages.id, id));
    logWorkspace(c, "delete", logDetail(existing));
    return c.json({ ok: true });
  });

  return r;
}

/** User-session entry CRUD: GET/POST /pages, GET /pages/search, PATCH/DELETE /pages/:id. */
export const pageRoutes = pageRoutesFor("user");
/** Agent-scoped docs CRUD (bearer token + "docs" scope). */
export const agentPageRoutes = pageRoutesFor("agent");
