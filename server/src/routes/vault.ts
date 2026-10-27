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
import { vaultGrants, vaultItems } from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import { requireAgentScope, setAgentActivityDetail } from "../middleware/agent.js";
import type { AppEnv } from "../lib/types.js";

// ---------------------------------------------------------------------------
// Sealed credential storage. Passwords are AES-256-GCM sealed with a key
// derived from VAULT_SECRET; only the sealed blob ever touches the database,
// and the only routes returning plaintext are POST /:id/reveal (user) and
// POST /vault/:id/reveal (agent, tag-gated).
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

// ---------------------------------------------------------------------------
// Tags. Same caps as kanban card tags, deduped case-insensitively (the first
// spelling wins) because grant matching is case-insensitive too.
// ---------------------------------------------------------------------------

const MAX_TAGS = 30;
const MAX_TAG_LENGTH = 40;

/** Trim, dedupe (case-insensitive), cap length and count. Order preserved. */
function normalizeTags(raw: string[] | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    const tag = value.trim().slice(0, MAX_TAG_LENGTH).trim();
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= MAX_TAGS) break;
  }
  return out;
}

/** True when at least one item tag is granted. Empty grants never match. */
function tagsIntersect(itemTags: string[], grantedTags: string[]): boolean {
  if (!itemTags.length || !grantedTags.length) return false;
  const granted = new Set(grantedTags.map((t) => t.trim().toLowerCase()).filter(Boolean));
  return itemTags.some((tag) => granted.has(tag.trim().toLowerCase()));
}

const tagListSchema = z.array(z.string().max(200)).max(200);

/**
 * Credential flavours. The column defaults to 'password', so every row written
 * before kinds existed stays valid without a backfill. Labels and field hints
 * live in the client; this list is the contract.
 */
const VAULT_KINDS = [
  "password",
  "api_key",
  "ssh_key",
  "database",
  "wifi",
  "note",
  "identity",
  "software_license",
  "credit_card",
] as const;

const kindSchema = z.enum(VAULT_KINDS);

const createItemSchema = z.object({
  title: z.string().min(1).max(120),
  username: z.string().max(120).optional(),
  url: z.string().max(400).optional(),
  notes: z.string().max(4000).optional(),
  password: z.string().max(400).optional(),
  kind: kindSchema.optional(),
  /** Tags decide which agents may read this credential. */
  tags: tagListSchema.optional(),
});

const updateItemSchema = z.object({
  title: z.string().min(1).max(120).optional(),
  username: z.string().max(120).optional(),
  url: z.string().max(400).optional(),
  notes: z.string().max(4000).optional(),
  password: z.string().max(400).optional(),
  kind: kindSchema.optional(),
  tags: tagListSchema.optional(),
});

function publicItem(item: {
  id: string;
  title: string;
  username: string | null;
  url: string | null;
  notes: string | null;
  kind: string;
  tags: string[];
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: item.id,
    title: item.title,
    username: item.username,
    url: item.url,
    notes: item.notes,
    kind: item.kind ?? "password",
    tags: item.tags ?? [],
    hasPassword: true,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// User routes: a session owns every credential, so all items are visible.
// ---------------------------------------------------------------------------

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
      kind: body.kind ?? "password",
      tags: normalizeTags(body.tags),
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
  if (body.kind !== undefined) patch.kind = body.kind;
  if (body.tags !== undefined) patch.tags = normalizeTags(body.tags);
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

// ---------------------------------------------------------------------------
// Agent routes: tag-granted, read-only. An agent sees a credential only when
// one of the item's tags is in its vault_grants allowlist; no grants at all
// means no vault access whatsoever. Metadata only on the list — the sealed
// blob never leaves the server and the plaintext only ever appears on reveal.
// ---------------------------------------------------------------------------

async function grantedTags(agentId: string): Promise<string[]> {
  const rows = await db
    .select({ tag: vaultGrants.tag })
    .from(vaultGrants)
    .where(eq(vaultGrants.agentId, agentId));
  return rows.map((row) => row.tag);
}

export const agentVaultRoutes = new Hono<AppEnv>();

agentVaultRoutes.get("/vault", requireAgentScope("vault", "read"), async (c) => {
  const agent = c.get("agent");
  const tags = await grantedTags(agent.id);
  // Deny by default: no grants, nothing to list.
  if (!tags.length) return c.json({ items: [] });

  const rows = await db.select().from(vaultItems).orderBy(desc(vaultItems.updatedAt));
  const visible = rows.filter((row) => tagsIntersect(row.tags ?? [], tags));
  return c.json({
    items: visible.map((item) => ({
      id: item.id,
      title: item.title,
      username: item.username,
      url: item.url,
      notes: item.notes,
      kind: item.kind ?? "password",
      tags: item.tags ?? [],
      updatedAt: item.updatedAt,
    })),
  });
});

agentVaultRoutes.post("/vault/:id/reveal", requireAgentScope("vault", "read"), async (c) => {
  const agent = c.get("agent");
  const id = c.req.param("id");
  const tags = await grantedTags(agent.id);

  const [item] = await db.select().from(vaultItems).where(eq(vaultItems.id, id));
  // Unknown id and un-granted item are indistinguishable: 404 both ways so the
  // response never leaks which ids exist.
  if (!item || !tagsIntersect(item.tags ?? [], tags)) {
    return c.json({ error: "not_found", message: "No credential with that id." }, 404);
  }

  // The single api_call row requireAgentScope writes carries this detail; the
  // title is named, the secret never is.
  setAgentActivityDetail(c, `revealed vault item "${item.title}"`);

  return c.json({
    id: item.id,
    title: item.title,
    username: item.username,
    password: unseal(item.passwordSealed),
    url: item.url,
  });
});
