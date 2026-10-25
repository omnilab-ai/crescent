import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { asc, eq, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { pageAttachments, pages } from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import { logActivity } from "../lib/activity.js";
import type { AppEnv } from "../lib/types.js";

/* --------------------------------------------------------------------------
   Workspace document attachments (/docs only — cards stay links-only).

   Storage discipline mirrors routes/background.ts: bytes live under
   server/data/uploads/<subdir>/ (outside src, so a dev restart never touches
   them), the disk name is a generated uuid plus a *validated* extension, and
   the client's filename never becomes a path. It only ever comes back out
   through Content-Disposition as a percent-encoded RFC 5987 value.
   -------------------------------------------------------------------------- */

const here = path.dirname(fileURLToPath(import.meta.url));
// server/src/routes -> server/data/uploads/page-attachments
const attachmentsDir = path.resolve(here, "..", "..", "data", "uploads", "page-attachments");

/** 25 MB, checked before anything is written to disk. */
const MAX_BYTES = 25 * 1024 * 1024;

/** Extension allowlist. Anything not named here (svg/html/htm/js/…) is a 415. */
const ALLOWED_EXT = new Set([
  "pdf",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "txt",
  "csv",
  "md",
  "json",
  "zip",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
]);

/** Served Content-Type. Derived from the (validated) storage key, never from
    the client's own type header, so a mislabelled upload can't change how the
    browser treats it. */
const MIME_BY_EXT: Record<string, string> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  txt: "text/plain",
  csv: "text/csv",
  md: "text/markdown",
  json: "application/json",
  zip: "application/zip",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

/** Extensions the browser renders in a tab; everything else downloads. */
const INLINE_EXT = new Set(["pdf", "png", "jpg", "jpeg", "gif", "webp"]);

const uuidSchema = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function extOf(name: string): string {
  return path.extname(name).slice(1).toLowerCase();
}

/** Display name: control characters stripped (headers/log safety), capped. */
function safeFilename(name: string): string {
  // eslint-disable-next-line no-control-regex -- control chars have no place in a display name
  const cleaned = name.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return (cleaned || "document").slice(0, 255);
}

/** RFC 5987 `filename*` value: encodeURIComponent leaves a few chars that are
    not valid attr-char, so escape them as %XX too. */
function dispositionFilename(name: string): string {
  return encodeURIComponent(name).replace(
    /['()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function publicAttachment(row: typeof pageAttachments.$inferSelect) {
  return {
    id: row.id,
    filename: row.filename,
    mime: row.mime,
    size: row.size,
    /** Owning attachment block on the page (null = legacy page-level file). */
    blockId: row.blockId,
    createdAt: row.createdAt,
  };
}

/** Resolve a row's bytes; null when the row or the file on disk is gone. */
async function storedPath(row: typeof pageAttachments.$inferSelect): Promise<string | null> {
  // storageKey is generated server-side, but never trust a stored value as a
  // path component: a bare filename or nothing at all.
  if (path.basename(row.storageKey) !== row.storageKey) return null;
  const file = path.join(attachmentsDir, row.storageKey);
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile()) return null;
    return file;
  } catch {
    return null;
  }
}

async function unlinkQuietly(storageKey: string): Promise<void> {
  if (path.basename(storageKey) !== storageKey) return;
  try {
    await fs.rm(path.join(attachmentsDir, storageKey), { force: true });
  } catch (err) {
    console.error(
      "[crescent] attachment cleanup failed:",
      err instanceof Error ? err.message : err
    );
  }
}

/**
 * Drop every attachment of a page *and its subtree*, rows and bytes together.
 *
 * The FK already cascades the rows when the page goes; the files would stay on
 * disk forever, so pages.ts calls this in the same request as the page delete
 * (exactly where deleteLinksForPageTree runs). The depth guard stops a corrupt
 * parent cycle from looping.
 */
export async function removeAttachmentsForPageTree(pageId: string): Promise<number> {
  const rows = (await db.execute(sql`
    with recursive tree as (
      select id, 0 as depth from pages where id = ${pageId}::uuid
      union all
      select p.id, t.depth + 1
        from pages p
        join tree t on p.parent_id = t.id
       where t.depth < 64
    )
    delete from page_attachments
     where page_id in (select id from tree)
    returning storage_key
  `)) as unknown as { storage_key: string }[];

  const keys = rows.map((r) => r.storage_key).filter((k) => typeof k === "string");
  await Promise.all(keys.map(unlinkQuietly));
  return keys.length;
}

export const pageAttachmentRoutes = new Hono<AppEnv>();

/* ------------------------------------------------------------------ upload */

pageAttachmentRoutes.post("/pages/:pageId/attachments", requireUserSession, async (c) => {
  const user = c.get("user");
  const pageId = c.req.param("pageId");
  if (!uuidSchema.test(pageId)) {
    return c.json({ error: "invalid_id", message: "Page id must be a UUID." }, 400);
  }
  const [page] = await db.select().from(pages).where(eq(pages.id, pageId));
  if (!page) {
    return c.json({ error: "not_found", message: "No page with that id." }, 404);
  }

  const form = await c.req.formData().catch(() => null);
  const entry = form?.get("file") ?? null;
  if (!entry || typeof entry === "string") {
    return c.json(
      { error: "invalid_body", message: 'Send the document as a multipart field named "file".' },
      400
    );
  }
  const file = entry;

  /* Optional owning block: the client's `attachment` block id (a uuid it
     generated when the block was created). Stored as-is — blocks live in the
     page's JSON content, so there is no FK to validate against; a malformed
     value is rejected so the column can never hold junk. */
  const blockIdRaw = form?.get("blockId") ?? null;
  let blockId: string | null = null;
  if (blockIdRaw !== null) {
    if (typeof blockIdRaw !== "string" || !uuidSchema.test(blockIdRaw)) {
      return c.json(
        { error: "invalid_block_id", message: "blockId must be a UUID." },
        400
      );
    }
    blockId = blockIdRaw;
  }

  if (file.size > MAX_BYTES) {
    return c.json(
      { error: "file_too_large", message: "Files must be 25 MB or smaller." },
      413
    );
  }
  const ext = extOf(file.name);
  if (!ext || !ALLOWED_EXT.has(ext)) {
    return c.json(
      {
        error: "unsupported_type",
        message: "Unsupported file type. Allowed: pdf, png, jpg, jpeg, gif, webp, txt, csv, md, json, zip, doc, docx, xls, xlsx, ppt, pptx.",
      },
      415
    );
  }

  const filename = safeFilename(file.name);
  const mime = file.type?.trim() || MIME_BY_EXT[ext] || "application/octet-stream";
  const storageKey = `${randomUUID()}.${ext}`;

  await fs.mkdir(attachmentsDir, { recursive: true });
  const target = path.join(attachmentsDir, storageKey);
  await fs.writeFile(target, Buffer.from(await file.arrayBuffer()));

  let row: typeof pageAttachments.$inferSelect;
  try {
    [row] = await db
      .insert(pageAttachments)
      .values({ pageId, filename, mime, size: file.size, storageKey, blockId })
      .returning();
  } catch (err) {
    // Never leave bytes behind for a row that never landed.
    await unlinkQuietly(storageKey);
    throw err;
  }

  logActivity({
    actorType: "user",
    userId: user.id,
    section: "docs",
    action: "create",
    detail: `attachment "${filename}" on page "${page.title}"`,
  });

  return c.json({ attachment: publicAttachment(row) }, 201);
});

/* -------------------------------------------------------------------- list */

pageAttachmentRoutes.get("/pages/:pageId/attachments", requireUserSession, async (c) => {
  const pageId = c.req.param("pageId");
  if (!uuidSchema.test(pageId)) {
    return c.json({ error: "invalid_id", message: "Page id must be a UUID." }, 400);
  }
  const [page] = await db.select({ id: pages.id }).from(pages).where(eq(pages.id, pageId));
  if (!page) {
    return c.json({ error: "not_found", message: "No page with that id." }, 404);
  }
  const rows = await db
    .select()
    .from(pageAttachments)
    .where(eq(pageAttachments.pageId, pageId))
    .orderBy(asc(pageAttachments.createdAt));
  return c.json({ attachments: rows.map(publicAttachment) });
});

/* ---------------------------------------------------------------- download */

pageAttachmentRoutes.get("/attachments/:id/file", requireUserSession, async (c) => {
  const id = c.req.param("id");
  if (!uuidSchema.test(id)) {
    return c.json({ error: "invalid_id", message: "Attachment id must be a UUID." }, 400);
  }
  const [row] = await db.select().from(pageAttachments).where(eq(pageAttachments.id, id));
  if (!row) {
    return c.json({ error: "not_found", message: "No attachment with that id." }, 404);
  }
  const file = await storedPath(row);
  if (!file) {
    return c.json({ error: "not_found", message: "Attachment file is missing." }, 404);
  }

  const ext = extOf(row.storageKey);
  const base = MIME_BY_EXT[ext] ?? row.mime ?? "application/octet-stream";
  const contentType = base.startsWith("text/") || base === "application/json"
    ? `${base}; charset=utf-8`
    : base;
  const disposition = `${INLINE_EXT.has(ext) ? "inline" : "attachment"}; filename*=UTF-8''${dispositionFilename(row.filename)}`;

  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Content-Disposition": disposition,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, max-age=300",
  };

  const stat = await fs.stat(file);
  headers["Content-Length"] = String(stat.size);
  return c.body(ReadableStream.from(createReadStream(file)), 200, headers);
});

/* ------------------------------------------------------------------ delete */

pageAttachmentRoutes.delete("/attachments/:id", requireUserSession, async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  if (!uuidSchema.test(id)) {
    return c.json({ error: "invalid_id", message: "Attachment id must be a UUID." }, 400);
  }
  const [row] = await db.select().from(pageAttachments).where(eq(pageAttachments.id, id));
  if (!row) {
    return c.json({ error: "not_found", message: "No attachment with that id." }, 404);
  }
  await db.delete(pageAttachments).where(eq(pageAttachments.id, id));
  // force:true swallows ENOENT — a file that is already gone is a done deal.
  await unlinkQuietly(row.storageKey);
  logActivity({
    actorType: "user",
    userId: user.id,
    section: "docs",
    action: "delete",
    detail: `attachment "${row.filename}"`,
  });
  return c.body(null, 204);
});
