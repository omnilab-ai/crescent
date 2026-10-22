import { Hono } from "hono";
import { eq, and, desc } from "drizzle-orm";
import { z } from "zod";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { db } from "../db/index.js";
import { vaultItems } from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import type { AppEnv } from "../lib/types.js";

// ---------------------------------------------------------------------------
// Sealed credential storage. Passwords are AES-256-GCM sealed with a key
// derived from VAULT_SECRET; only the sealed blob ever touches the database,
// and the only route returning plaintext is POST /:id/reveal.
// ---------------------------------------------------------------------------

const FALLBACK_SECRET = "crescent-vault-insecure-fallback";
let warned = false;

function loadSecret(): string {
  const value = process.env.VAULT_SECRET;
  if (!value || value === "") {
    if (!warned) {
      warned = true;
      console.warn(
        "[crescent] VAULT_SECRET is not set - using an insecure fallback key. Set VAULT_SECRET in the environment."
      );
    }
    return FALLBACK_SECRET;
  }
  return value;
}

const KEY = createHash("sha256").update(loadSecret()).digest();

function seal(password: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", KEY, iv);
  const ct = Buffer.concat([cipher.update(password, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), ct]
    .map((b) => b.toString("base64"))
    .join(".");
}

function unseal(sealed: string): string {
  const [ivB, tagB, ctB] = sealed.split(".");
  const decipher = createDecipheriv("aes-256-gcm", KEY, Buffer.from(ivB, "base64"));
  decipher.setAuthTag(Buffer.from(tagB, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(ctB, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

const createItemSchema = z.object({
  title: z.string().min(1).max(120),
  username: z.string().max(120).optional(),
  url: z.string().max(400).optional(),
  notes: z.string().max(4000).optional(),
  password: z.string().max(200).optional(),
});

const updateItemSchema = z.object({
  title: z.string().min(1).max(120).optional(),
  username: z.string().max(120).optional(),
  url: z.string().max(400).optional(),
  notes: z.string().max(4000).optional(),
  password: z.string().max(200).optional(),
});

function publicItem(item: {
  id: string;
  title: string;
  username: string | null;
  url: string | null;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: item.id,
    title: item.title,
    username: item.username,
    url: item.url,
    notes: item.notes,
    hasPassword: true,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

export const vaultRoutes = new Hono<AppEnv>();

vaultRoutes.use("*", requireUserSession);

vaultRoutes.get("/vault", async (c) => {
  const user = c.get("user");
  const rows = await db
    .select()
    .from(vaultItems)
    .where(eq(vaultItems.ownerId, user.id))
    .orderBy(desc(vaultItems.updatedAt));
  // Never expose passwordSealed: map to a whitelisted shape on the way out.
  return c.json({ items: rows.map(publicItem) });
});

vaultRoutes.post("/vault", async (c) => {
  const user = c.get("user");
  const parsed = createItemSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json(
      { error: "invalid_body", message: "Title is required.", issues: parsed.error.issues },
      400
    );
  }
  const body = parsed.data;
  const [item] = await db
    .insert(vaultItems)
    .values({
      ownerId: user.id,
      title: body.title,
      username: body.username ?? null,
      url: body.url ?? null,
      notes: body.notes ?? null,
      passwordSealed: body.password !== undefined ? seal(body.password) : seal(""),
    })
    .returning();
  return c.json({ item: publicItem(item) }, 201);
});

vaultRoutes.post("/vault/:id/reveal", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const [item] = await db
    .select()
    .from(vaultItems)
    .where(and(eq(vaultItems.id, id), eq(vaultItems.ownerId, user.id)));
  if (!item) {
    return c.json({ error: "not_found", message: "No credential with that id." }, 404);
  }
  return c.json({ password: unseal(item.passwordSealed) });
});

vaultRoutes.patch("/vault/:id", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const [existing] = await db
    .select()
    .from(vaultItems)
    .where(and(eq(vaultItems.id, id), eq(vaultItems.ownerId, user.id)));
  if (!existing) {
    return c.json({ error: "not_found", message: "No credential with that id." }, 404);
  }
  const parsed = updateItemSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json(
      { error: "invalid_body", message: "Invalid credential payload.", issues: parsed.error.issues },
      400
    );
  }
  const body = parsed.data;
  const patch: Partial<typeof vaultItems.$inferInsert> = { updatedAt: new Date() };
  if (body.title !== undefined) patch.title = body.title;
  if (body.username !== undefined) patch.username = body.username;
  if (body.url !== undefined) patch.url = body.url;
  if (body.notes !== undefined) patch.notes = body.notes;
  if (body.password !== undefined) patch.passwordSealed = seal(body.password);
  const [item] = await db
    .update(vaultItems)
    .set(patch)
    .where(and(eq(vaultItems.id, id), eq(vaultItems.ownerId, user.id)))
    .returning();
  return c.json({ item: publicItem(item) });
});

vaultRoutes.delete("/vault/:id", async (c) => {
  const user = c.get("user");
  const id = c.req.param("id");
  const deleted = await db
    .delete(vaultItems)
    .where(and(eq(vaultItems.id, id), eq(vaultItems.ownerId, user.id)))
    .returning({ id: vaultItems.id });
  if (!deleted.length) {
    return c.json({ error: "not_found", message: "No credential with that id." }, 404);
  }
  return c.json({ ok: true });
});
