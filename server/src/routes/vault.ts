import { Hono } from "hono";
import type { Context } from "hono";
import { eq, and, desc, inArray, isNull, or } from "drizzle-orm";
import { z } from "zod";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { db } from "../db/index.js";
import { agents, vaultGrants, vaultItems } from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import { requireAgentScope, setAgentActivityDetail } from "../middleware/agent.js";
import { logActivity } from "../lib/activity.js";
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

/**
 * The empty tag is a real grant, not a blank: it authorises the credentials that
 * carry NO tags. Nothing else can reach them, because intersection with an
 * empty tag list is always empty.
 */
const UNTAGGED_GRANT = "";

/**
 * True when an item's tags meet the agent's allowlist.
 *
 * - a TAGGED item matches when any of its tags is granted
 * - an UNTAGGED item matches only when the empty-tag grant is held
 * - an empty allowlist matches nothing on its own (callers deny outright)
 */
function tagsIntersect(itemTags: string[], grantedTags: string[]): boolean {
  const granted = new Set(grantedTags.map((tag) => tag.trim().toLowerCase()));
  // A blank tag is not a tag. Strip them BEFORE matching, otherwise an item
  // carrying " " alongside real tags would answer to the untagged grant — an
  // item is untagged only when nothing meaningful is left.
  const item = itemTags.map((tag) => tag.trim().toLowerCase()).filter(Boolean);
  if (!item.length) return granted.has(UNTAGGED_GRANT);
  return item.some((tag) => granted.has(tag));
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
// Tag rename / delete. A tag is an access-control principal: `vault_grants`
// allowlists tags per agent and `tagsIntersect()` grants an item when any item
// tag is in that allowlist. So both routes are ONE call, ONE transaction,
// covering items and grants together — a partial failure would leave items
// carrying one spelling and grants another, which revokes access by accident.
// The client never loops item by item for either operation.
// ---------------------------------------------------------------------------

// Trim first, then enforce 1..40 (spec C2 step 1): a name that trims into the
// cap is legal, and a too-long raw string is still rejected after trimming.
const renameTagSchema = z.object({ name: z.string().max(200) });

function tagKeyOf(tag: string): string {
  return tag.trim().toLowerCase();
}

/**
 * Strip `oldKey` (case-insensitive) or rewrite it to `newTag`, then re-dedupe
 * case-insensitively preserving order and the first spelling. That re-dedupe is
 * what makes a rename into an existing tag a merge instead of a duplicate.
 * Returns null when the array is untouched (only changed rows are written).
 */
function rewriteTagArray(tags: string[], oldKey: string, newTag: string | null): string[] | null {
  const out: string[] = [];
  const seen = new Set<string>();
  let touched = false;
  for (const raw of tags ?? []) {
    let value = raw;
    if (tagKeyOf(value) === oldKey) {
      touched = true;
      if (newTag === null) continue;
      value = newTag;
    }
    const trimmed = value.trim().slice(0, MAX_TAG_LENGTH).trim();
    if (!trimmed) {
      touched = true;
      continue;
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      touched = true;
      continue;
    }
    seen.add(key);
    out.push(trimmed);
  }
  return touched ? out : null;
}

/**
 * Activity rows for tag access changes, in the same stream as a grant edit:
 * `logAgentAction(c, "scope_change", ...)` naming the tag and the affected
 * agent count (C10). Mirrors the helper in routes/agents.ts (not exported
 * there, and that file is out of scope for this build).
 */
function logAgentAction(
  c: Context<AppEnv>,
  action: "scope_change",
  detail: string
): void {
  const user = c.get("user");
  if (!user) return;
  logActivity({
    actorType: "user",
    userId: user.id,
    section: "agents",
    action,
    detail,
  });
}

/** PATCH /api/user/vault/tags/:tag — rename across items AND grants in one
 *  transaction (C2). `:tag` is the current spelling, URI-encoded. */
vaultRoutes.patch("/vault/tags/:tag", async (c) => {
  const user = c.get("user");
  const oldTag = (c.req.param("tag") ?? "").trim();
  const oldKey = tagKeyOf(oldTag);

  const parsed = renameTagSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json(
      { error: "invalid_body", message: "Tag names must be 1 to 40 characters.", issues: parsed.error.issues },
      400
    );
  }
  const newTag = parsed.data.name.trim();
  if (!newTag || newTag.length > MAX_TAG_LENGTH) {
    return c.json({ error: "invalid_body", message: "Tag names must be 1 to 40 characters." }, 400);
  }
  if (!oldKey) {
    return c.json({ error: "not_found", message: "No tag with that name." }, 404);
  }
  // Case-only re-spelling: no writes, nothing moves.
  if (tagKeyOf(newTag) === oldKey) {
    return c.json({ ok: true, changed: false, from: oldTag, to: newTag });
  }

  const outcome = await db.transaction(async (tx) => {
    // Owner agents only (C2 step 4). Keys created before `owner_id` existed
    // have NULL there, so they stay in scope rather than being stranded.
    const agentIds = (
      await tx
        .select({ id: agents.id })
        .from(agents)
        .where(or(eq(agents.ownerId, user.id), isNull(agents.ownerId)))
    ).map((row) => row.id);
    const items = await tx
      .select({ id: vaultItems.id, tags: vaultItems.tags })
      .from(vaultItems)
      .where(eq(vaultItems.ownerId, user.id))
      .for("update");

    let merged = false;
    let itemsChanged = 0;
    for (const item of items) {
      const tags = item.tags ?? [];
      if (!tags.some((tag) => tagKeyOf(tag) === oldKey)) continue;
      // The new spelling already exists on an item: this rename is a merge.
      if (tags.some((tag) => tagKeyOf(tag) === tagKeyOf(newTag))) merged = true;
      const next = rewriteTagArray(tags, oldKey, newTag);
      if (!next) continue;
      await tx
        .update(vaultItems)
        .set({ tags: next, updatedAt: new Date() })
        .where(eq(vaultItems.id, item.id));
      itemsChanged += 1;
    }

    const grants = agentIds.length
      ? await tx
          .select({ agentId: vaultGrants.agentId, tag: vaultGrants.tag })
          .from(vaultGrants)
          .where(inArray(vaultGrants.agentId, agentIds))
      : [];
    const held = new Set(grants.map((row) => `${row.agentId}\u0000${tagKeyOf(row.tag)}`));
    let grantsChanged = 0;
    for (const row of grants) {
      if (tagKeyOf(row.tag) !== oldKey) continue;
      const target = `${row.agentId}\u0000${tagKeyOf(newTag)}`;
      if (held.has(target)) {
        // PK collision on (agent_id, tag): the agent already holds the new
        // spelling, so DELETE the old row — union, never a duplicate insert.
        await tx
          .delete(vaultGrants)
          .where(and(eq(vaultGrants.agentId, row.agentId), eq(vaultGrants.tag, row.tag)));
      } else {
        await tx
          .update(vaultGrants)
          .set({ tag: newTag })
          .where(and(eq(vaultGrants.agentId, row.agentId), eq(vaultGrants.tag, row.tag)));
        held.add(target);
      }
      grantsChanged += 1;
    }

    return { itemsChanged, grantsChanged, merged };
  });

  if (outcome.itemsChanged === 0 && outcome.grantsChanged === 0) {
    return c.json({ error: "not_found", message: "No tag with that name." }, 404);
  }

  logAgentAction(
    c,
    "scope_change",
    `vault tag "${oldTag}" renamed to "${newTag}": ${outcome.grantsChanged} agents affected`
  );

  return c.json({
    ok: true,
    changed: true,
    from: oldTag,
    to: newTag,
    items: outcome.itemsChanged,
    grants: outcome.grantsChanged,
    merged: outcome.merged,
  });
});

/** DELETE /api/user/vault/tags/:tag — full retraction (C4): the tag comes off
 *  every owner item AND every matching grant row in the same transaction, so
 *  no grant is ever left pointing at a spelling nothing carries. */
vaultRoutes.delete("/vault/tags/:tag", async (c) => {
  const user = c.get("user");
  const tag = (c.req.param("tag") ?? "").trim();
  const key = tagKeyOf(tag);
  if (!key) {
    return c.json({ error: "not_found", message: "No tag with that name." }, 404);
  }

  const outcome = await db.transaction(async (tx) => {
    const agentRows = await tx
      .select({ id: agents.id, name: agents.name })
      .from(agents)
      .where(or(eq(agents.ownerId, user.id), isNull(agents.ownerId)));
    const agentIds = agentRows.map((row) => row.id);
    const items = await tx
      .select({ id: vaultItems.id, tags: vaultItems.tags })
      .from(vaultItems)
      .where(eq(vaultItems.ownerId, user.id))
      .for("update");

    let itemsChanged = 0;
    for (const item of items) {
      const tags = item.tags ?? [];
      if (!tags.some((tagOnItem) => tagKeyOf(tagOnItem) === key)) continue;
      const next = rewriteTagArray(tags, key, null);
      if (!next) continue;
      await tx
        .update(vaultItems)
        .set({ tags: next, updatedAt: new Date() })
        .where(eq(vaultItems.id, item.id));
      itemsChanged += 1;
    }

    const grants = agentIds.length
      ? await tx
          .select({ agentId: vaultGrants.agentId, tag: vaultGrants.tag })
          .from(vaultGrants)
          .where(inArray(vaultGrants.agentId, agentIds))
      : [];
    const doomed = grants.filter((row) => tagKeyOf(row.tag) === key);
    for (const row of doomed) {
      await tx
        .delete(vaultGrants)
        .where(and(eq(vaultGrants.agentId, row.agentId), eq(vaultGrants.tag, row.tag)));
    }
    const nameById = new Map(agentRows.map((row) => [row.id, row.name]));

    return {
      itemsChanged,
      grantsChanged: doomed.length,
      agents: [...new Set(doomed.map((row) => row.agentId))]
        .sort()
        .map((id) => ({ id, name: nameById.get(id) ?? id })),
    };
  });

  if (outcome.itemsChanged === 0 && outcome.grantsChanged === 0) {
    return c.json({ error: "not_found", message: "No tag with that name." }, 404);
  }

  logAgentAction(
    c,
    "scope_change",
    `vault tag "${tag}" deleted: revoked from ${outcome.agents.length} agents`
  );

  return c.json({
    ok: true,
    tag,
    items: outcome.itemsChanged,
    grants: outcome.grantsChanged,
    agents: outcome.agents,
  });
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

/**
 * One agent's vault access, both halves of it: the explicit mode and the tag
 * allowlist. `all` ignores the allowlist entirely — that is the whole point of
 * the mode, so every caller must branch on `mode` before consulting `tags`.
 */
type VaultAccess = { mode: "tags" | "all"; tags: string[] };

async function vaultAccessFor(agentId: string): Promise<VaultAccess> {
  const [row] = await db
    .select({ access: agents.vaultAccess })
    .from(agents)
    .where(eq(agents.id, agentId));
  return {
    mode: row?.access === "all" ? "all" : "tags",
    tags: await grantedTags(agentId),
  };
}

/** True when a specific item is readable by this access grant. */
function canReadItem(itemTags: string[], access: VaultAccess): boolean {
  return access.mode === "all" || tagsIntersect(itemTags, access.tags);
}

export const agentVaultRoutes = new Hono<AppEnv>();

agentVaultRoutes.get("/vault", requireAgentScope("vault", "read"), async (c) => {
  const agent = c.get("agent");
  const access = await vaultAccessFor(agent.id);
  // Deny by default: tag mode with no grants means nothing to list. An `all`
  // agent is never filtered by tags, so it skips the denial entirely.
  if (access.mode === "tags" && !access.tags.length) return c.json({ items: [] });

  const rows = await db.select().from(vaultItems).orderBy(desc(vaultItems.updatedAt));
  const visible =
    access.mode === "all"
      ? rows
      : rows.filter((row) => tagsIntersect(row.tags ?? [], access.tags));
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

/**
 * Body for POST /vault/generate. `password` is deliberately NOT a field: an
 * agent asks the server to mint the secret, it never supplies one. Unknown keys
 * are stripped by zod, so a caller that still sends `password` has it ignored.
 *
 * `service` is a display hint only — vault_items has no such column, so it is
 * accepted for client parity and never persisted; title/url carry identity.
 */
const generateItemSchema = z.object({
  title: z.string().trim().min(1).max(120),
  service: z.string().max(120).optional(),
  username: z.string().max(120).optional(),
  url: z.string().max(400).optional(),
  tags: tagListSchema.optional(),
});

/**
 * 20 characters, guaranteed to satisfy the password policies ATS sites actually
 * enforce: at least one lowercase, one uppercase, one digit and one special
 * character. base64url was the original choice and it is wrong for this job —
 * CITIC CLSA's Workday registration rejects a password with no special
 * character outright ("A special character"), which silently bounces the form
 * back to the register page instead of creating the account.
 *
 * Rejection sampling keeps the distribution uniform: `% n` on a uint32 biases
 * the first (2^32 mod n) values.
 */
const PW_CLASSES = [
  "abcdefghijkmnopqrstuvwxyz",
  "ABCDEFGHJKLMNPQRSTUVWXYZ",
  "23456789",
  "!@#$%^&*",
];

function randInt(n: number): number {
  const limit = Math.floor(0x100000000 / n) * n;
  for (;;) {
    const v = randomBytes(4).readUInt32BE(0);
    if (v < limit) return v % n;
  }
}

function generatePassword(): string {
  const all = PW_CLASSES.join("");
  const chars: string[] = PW_CLASSES.map((set) => set[randInt(set.length)]);
  while (chars.length < 20) chars.push(all[randInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

/**
 * POST /vault/generate
 * body: { title (required), service?, username?, url?, tags[] }
 * -> 200 { id, title, username, url, tags, kind }
 *
 * The server mints the password, seals it, and stores it in one statement, so
 * the plaintext never leaves this function. The response is a strict metadata
 * whitelist — no password, sealed blob, prefix, length, or any debug branch
 * that could echo it.
 *
 * Tag containment (stricter than "any granted tag"): the item needs at least
 * one tag and every tag must already be granted to this agent. Without it an
 * agent could mint an item under a tag it cannot read (a dead credential) or
 * under another team's tag (escalation by tagging).
 */
agentVaultRoutes.post("/vault/generate", requireAgentScope("vault", "read"), async (c) => {
  const agent = c.get("agent");

  const parsed = generateItemSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json(
      { error: "invalid_body", message: "Title is required.", issues: parsed.error.issues },
      400
    );
  }
  const body = parsed.data;

  const access = await vaultAccessFor(agent.id);
  // An `all` agent may tag a generated credential with anything, including a tag
  // invented on the spot. A tag-scoped agent may only reuse what it was granted.
  const granted = new Set(access.tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean));
  const tags = normalizeTags(body.tags);
  const tagAllowed = access.mode === "all" || tags.every((tag) => granted.has(tag.toLowerCase()));
  if (!tags.length || !tagAllowed) {
    return c.json(
      {
        error: "tag_not_granted",
        message: "Every tag on a generated credential must already be granted to this agent.",
      },
      403
    );
  }

  // vault_items.owner_id is NOT NULL and a key without an owner has no vault.
  const ownerId = agent.ownerId ?? null;
  if (!ownerId) {
    return c.json(
      {
        error: "agent_has_no_owner",
        message:
          "This agent key has no recorded owner, so it cannot own a credential. Recreate the key so it belongs to your account.",
      },
      409
    );
  }

  // Generate and seal inline: the plaintext is never bound to a variable that
  // outlives this expression, and the row is written in the same statement.
  const [item] = await db
    .insert(vaultItems)
    .values({
      ownerId,
      title: body.title,
      username: body.username ?? null,
      url: body.url ?? null,
      notes: null,
      kind: "password",
      tags,
      passwordSealed: seal(generatePassword()),
    })
    .returning();

  // One api_call row (written by requireAgentScope) names the item, never the secret.
  setAgentActivityDetail(c, `generated vault item "${item.title}"`);

  return c.json({
    id: item.id,
    title: item.title,
    username: item.username,
    url: item.url,
    tags: item.tags ?? [],
    kind: item.kind ?? "password",
  });
});

agentVaultRoutes.post("/vault/:id/reveal", requireAgentScope("vault", "read"), async (c) => {
  const agent = c.get("agent");
  const id = c.req.param("id");
  const access = await vaultAccessFor(agent.id);

  const [item] = await db.select().from(vaultItems).where(eq(vaultItems.id, id));
  // Unknown id and un-granted item are indistinguishable: 404 both ways so the
  // response never leaks which ids exist.
  if (!item || !canReadItem(item.tags ?? [], access)) {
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
