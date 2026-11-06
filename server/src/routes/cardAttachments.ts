import { Hono } from "hono";
import type { Context } from "hono";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { asc, eq, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { cardAttachments, cards } from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import { requireAgentScope, setAgentActivityDetail } from "../middleware/agent.js";
import { logActivity } from "../lib/activity.js";
import { LocalDiskStore, type BlobStore } from "../lib/storage.js";
import type { AppEnv } from "../lib/types.js";

/* --------------------------------------------------------------------------
   Mission-control card attachments (images, PDFs and workspace documents).

   This deliberately mirrors routes/pageAttachments.ts: the constants below are
   a copy, not an import, because the docs attachment routes are live and must
   not change when card handling evolves. Storage discipline is identical:
   bytes live under server/data/uploads/card-attachments/ (outside src, so a
   dev restart never touches them), the disk name is a generated uuid plus a
   *validated* extension, and the client's filename never becomes a path. It
   only ever comes back out through Content-Disposition as a percent-encoded
   RFC 5987 value.
   -------------------------------------------------------------------------- */

const here = path.dirname(fileURLToPath(import.meta.url));
// server/src/routes -> server/data/uploads/card-attachments
const attachmentsDir = path.resolve(here, "..", "..", "data", "uploads", "card-attachments");
/** Swap this constructor for an R2/S3 implementation and the routes are done. */
const storage: BlobStore = new LocalDiskStore(attachmentsDir);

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

function publicAttachment(row: typeof cardAttachments.$inferSelect) {
  return {
    id: row.id,
    cardId: row.cardId,
    filename: row.filename,
    mime: row.mime,
    size: row.size,
    createdAt: row.createdAt,
  };
}

/** Remove a row's bytes. The store treats missing bytes as a no-op and a key
    that is not a bare filename as unusable. */
async function unlinkQuietly(storageKey: string): Promise<void> {
  await storage.delete(storageKey);
}

/**
 * Drop every attachment of a card — rows and bytes together.
 *
 * The FK cascades the rows when the card goes; the files would stay on disk
 * forever, so kanban.ts calls this *before* deleting the card (after the
 * cascade the rows — and their storage keys — are already gone).
 */
export async function removeAttachmentsForCard(cardId: string): Promise<number> {
  const rows = (await db.execute(sql`
    delete from card_attachments
     where card_id = ${cardId}::uuid
    returning storage_key
  `)) as unknown as { storage_key: string }[];

  const keys = rows.map((r) => r.storage_key).filter((k) => typeof k === "string");
  await Promise.all(keys.map(unlinkQuietly));
  return keys.length;
}

/** Resolve the card (the title is used in activity copy) or answer 404. */
async function findCard(cardId: string) {
  const [card] = await db.select().from(cards).where(eq(cards.id, cardId));
  return card ?? null;
}

async function listAttachments(cardId: string) {
  return db
    .select()
    .from(cardAttachments)
    .where(eq(cardAttachments.cardId, cardId))
    .orderBy(asc(cardAttachments.createdAt));
}

/** Shared upload body: validates the multipart field, writes bytes, inserts
    the row. Returns either an error payload or the created row. */
async function storeUpload(
  c: Context<AppEnv>,
  cardId: string
): Promise<
  | { ok: false; status: 400 | 413 | 415; body: { error: string; message: string } }
  | { ok: true; row: typeof cardAttachments.$inferSelect }
> {
  const form = await c.req.formData().catch(() => null);
  const entry = form?.get("file") ?? null;
  if (!entry || typeof entry === "string") {
    return {
      ok: false,
      status: 400,
      body: { error: "invalid_body", message: 'Send the file as a multipart field named "file".' },
    };
  }
  const file = entry;

  if (file.size > MAX_BYTES) {
    return {
      ok: false,
      status: 413,
      body: { error: "file_too_large", message: "Files must be 25 MB or smaller." },
    };
  }
  const ext = extOf(file.name);
  if (!ext || !ALLOWED_EXT.has(ext)) {
    return {
      ok: false,
      status: 415,
      body: {
        error: "unsupported_type",
        message:
          "Unsupported file type. Allowed: pdf, png, jpg, jpeg, gif, webp, txt, csv, md, json, zip, doc, docx, xls, xlsx, ppt, pptx.",
      },
    };
  }

  const filename = safeFilename(file.name);
  const mime = file.type?.trim() || MIME_BY_EXT[ext] || "application/octet-stream";
  const storageKey = `${randomUUID()}.${ext}`;

  await storage.put(storageKey, new Uint8Array(await file.arrayBuffer()));

  let row: typeof cardAttachments.$inferSelect;
  try {
    [row] = await db
      .insert(cardAttachments)
      .values({ cardId, filename, mime, size: file.size, storageKey })
      .returning();
  } catch (err) {
    // Never leave bytes behind for a row that never landed.
    await unlinkQuietly(storageKey);
    throw err;
  }
  return { ok: true, row };
}

/** Stream a stored attachment with the same headers as the docs routes. */
async function serveAttachment(c: Context<AppEnv>, id: string) {
  const [row] = await db.select().from(cardAttachments).where(eq(cardAttachments.id, id));
  if (!row) {
    return c.json({ error: "not_found", message: "No attachment with that id." }, 404);
  }
  const object = await storage.open(row.storageKey);
  if (!object) {
    return c.json({ error: "not_found", message: "Attachment file is missing." }, 404);
  }

  const ext = extOf(row.storageKey);
  const base = MIME_BY_EXT[ext] ?? row.mime ?? "application/octet-stream";
  const contentType =
    base.startsWith("text/") || base === "application/json" ? `${base}; charset=utf-8` : base;
  const inlineParam = (c.req.query("inline") ?? "").trim().toLowerCase();
  const wantsInline = inlineParam === "1" || inlineParam === "true";
  const disposition = `${wantsInline ? "inline" : "attachment"}; filename*=UTF-8''${dispositionFilename(row.filename)}`;

  const headers: Record<string, string> = {
    "Content-Type": contentType,
    "Content-Disposition": disposition,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, max-age=300",
    "Content-Length": String(object.size),
  };

  return c.body(ReadableStream.from(object.stream), 200, headers);
}

export const cardAttachmentRoutes = new Hono<AppEnv>();

/* ------------------------------------------------------------------ upload */

cardAttachmentRoutes.post("/cards/:cardId/attachments", requireUserSession, async (c) => {
  const user = c.get("user");
  const cardId = c.req.param("cardId");
  if (!uuidSchema.test(cardId)) {
    return c.json({ error: "invalid_id", message: "Card id must be a UUID." }, 400);
  }
  const card = await findCard(cardId);
  if (!card) {
    return c.json({ error: "not_found", message: "No card with that id." }, 404);
  }

  const stored = await storeUpload(c, card.id);
  if (!stored.ok) return c.json(stored.body, stored.status);

  logActivity({
    actorType: "user",
    userId: user.id,
    section: "kanban",
    action: "create",
    detail: `attachment "${stored.row.filename}" on card "${card.title}"`,
  });

  return c.json({ attachment: publicAttachment(stored.row) }, 201);
});

/* -------------------------------------------------------------------- list */

cardAttachmentRoutes.get("/cards/:cardId/attachments", requireUserSession, async (c) => {
  const cardId = c.req.param("cardId");
  if (!uuidSchema.test(cardId)) {
    return c.json({ error: "invalid_id", message: "Card id must be a UUID." }, 400);
  }
  const card = await findCard(cardId);
  if (!card) {
    return c.json({ error: "not_found", message: "No card with that id." }, 404);
  }
  const rows = await listAttachments(card.id);
  return c.json({ attachments: rows.map(publicAttachment) });
});

/* ---------------------------------------------------------------- download */

cardAttachmentRoutes.get("/card-attachments/:id/file", requireUserSession, async (c) => {
  const id = c.req.param("id");
  if (!uuidSchema.test(id)) {
    return c.json({ error: "invalid_id", message: "Attachment id must be a UUID." }, 400);
  }
  return serveAttachment(c, id);
});

/* ------------------------------------------------------------------ delete */

cardAttachmentRoutes.delete("/card-attachments/:id", requireUserSession, async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  if (!uuidSchema.test(id)) {
    return c.json({ error: "invalid_id", message: "Attachment id must be a UUID." }, 400);
  }
  const [row] = await db.select().from(cardAttachments).where(eq(cardAttachments.id, id));
  if (!row) {
    return c.json({ error: "not_found", message: "No attachment with that id." }, 404);
  }
  const card = await findCard(row.cardId);
  await db.delete(cardAttachments).where(eq(cardAttachments.id, id));
  // force:true swallows ENOENT — a file that is already gone is a done deal.
  await unlinkQuietly(row.storageKey);
  logActivity({
    actorType: "user",
    userId: user.id,
    section: "kanban",
    action: "delete",
    detail: `attachment "${row.filename}"${card ? ` on card "${card.title}"` : ""}`,
  });
  return c.body(null, 204);
});

/* --------------------------------------------------------------- agent API */
//
// Same endpoints for /api/agent/*: bearer token + kanban scope instead of a
// user session (the same scope string card_extras.ts uses for card comments).
// No explicit logActivity call — requireAgentScope already writes the single
// api_call row; the item-level detail rides on it via setAgentActivityDetail.

export const agentCardAttachmentRoutes = new Hono<AppEnv>();

agentCardAttachmentRoutes.get(
  "/cards/:cardId/attachments",
  requireAgentScope("kanban", "read"),
  async (c) => {
    const cardId = c.req.param("cardId");
    if (!uuidSchema.test(cardId)) {
      return c.json({ error: "invalid_id", message: "Card id must be a UUID." }, 400);
    }
    const card = await findCard(cardId);
    if (!card) {
      return c.json({ error: "not_found", message: "No card with that id." }, 404);
    }
    const rows = await listAttachments(card.id);
    return c.json({ attachments: rows.map(publicAttachment) });
  }
);

agentCardAttachmentRoutes.post(
  "/cards/:cardId/attachments",
  requireAgentScope("kanban", "write"),
  async (c) => {
    const cardId = c.req.param("cardId");
    if (!uuidSchema.test(cardId)) {
      return c.json({ error: "invalid_id", message: "Card id must be a UUID." }, 400);
    }
    const card = await findCard(cardId);
    if (!card) {
      return c.json({ error: "not_found", message: "No card with that id." }, 404);
    }

    const stored = await storeUpload(c, card.id);
    if (!stored.ok) return c.json(stored.body, stored.status);

    setAgentActivityDetail(c, `attachment "${stored.row.filename}" on card "${card.title}"`);
    return c.json({ attachment: publicAttachment(stored.row) }, 201);
  }
);

agentCardAttachmentRoutes.get(
  "/card-attachments/:id/file",
  requireAgentScope("kanban", "read"),
  async (c) => {
    const id = c.req.param("id");
    if (!uuidSchema.test(id)) {
      return c.json({ error: "invalid_id", message: "Attachment id must be a UUID." }, 400);
    }
    return serveAttachment(c, id);
  }
);

agentCardAttachmentRoutes.delete(
  "/card-attachments/:id",
  requireAgentScope("kanban", "write"),
  async (c) => {
    const id = c.req.param("id");
    if (!uuidSchema.test(id)) {
      return c.json({ error: "invalid_id", message: "Attachment id must be a UUID." }, 400);
    }
    const [row] = await db.select().from(cardAttachments).where(eq(cardAttachments.id, id));
    if (!row) {
      return c.json({ error: "not_found", message: "No attachment with that id." }, 404);
    }
    const card = await findCard(row.cardId);
    await db.delete(cardAttachments).where(eq(cardAttachments.id, id));
    await unlinkQuietly(row.storageKey);
    setAgentActivityDetail(
      c,
      `deleted attachment "${row.filename}"${card ? ` on card "${card.title}"` : ""}`
    );
    return c.body(null, 204);
  }
);
