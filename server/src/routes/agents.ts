import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { agents, scopes, vaultGrants } from "../db/schema.js";
import { SECTIONS, type Section } from "../db/schema.js";
import { generateAgentToken, sha256Hex } from "../lib/crypto.js";
import { requireUserSession } from "../middleware/session.js";
import { logActivity } from "../lib/activity.js";
import { notify } from "../lib/notify.js";
import type { AppEnv } from "../lib/types.js";

const scopeEntrySchema = z.object({
  section: z.enum(SECTIONS),
  canRead: z.boolean().default(false),
  canWrite: z.boolean().default(false),
});

const createAgentSchema = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z.array(scopeEntrySchema).optional(),
});

/** Rename payload: same name rules as create, nothing else may change here. */
const renameAgentSchema = z.object({
  name: z.string().trim().min(1).max(100),
});

const putScopesSchema = z.object({
  scopes: z.array(scopeEntrySchema).min(1).max(SECTIONS.length),
});

/**
 * Vault grants are tags, not ids: replace the whole allowlist in one call. Any
 * tag string is accepted — a grant may name a tag that no item carries yet.
 *
 * `access` is optional so an older client that only sends `tags` keeps working
 * and means `tags` (never a silent widening to `all`).
 */
const putVaultGrantsSchema = z.object({
  tags: z.array(z.string().max(200)).max(200),
  access: z.enum(["tags", "all"]).optional(),
});

const MAX_GRANT_TAGS = 30;
const MAX_GRANT_TAG_LENGTH = 40;

/**
 * Trim, dedupe (case-insensitive), cap length and count. Order preserved.
 *
 * The EMPTY tag is meaningful and survives normalisation: it is the grant that
 * authorises credentials carrying no tags at all. Only an exactly-empty string
 * counts as that marker — whitespace-only input is still discarded, so junk in
 * the payload cannot silently widen an agent to every untagged credential.
 */
function normalizeGrantTags(raw: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of raw) {
    const untagged = value === "";
    if (!untagged && !value.trim()) continue;
    const tag = untagged ? "" : value.trim().slice(0, MAX_GRANT_TAG_LENGTH).trim();
    if (!untagged && !tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length >= MAX_GRANT_TAGS) break;
  }
  return out;
}

type ScopeRow = { section: Section; canRead: boolean; canWrite: boolean };

/** Public shape of an agent. Never includes token_hash. */
function publicAgent(agent: {
  id: string;
  name: string;
  active: boolean;
  createdAt: Date;
  lastSeenAt: Date | null;
}) {
  return {
    id: agent.id,
    name: agent.name,
    active: agent.active,
    createdAt: agent.createdAt,
    lastSeenAt: agent.lastSeenAt,
  };
}

function fullScopeList(rows: ScopeRow[]): ScopeRow[] {
  const bySection = new Map(rows.map((r) => [r.section, r]));
  return SECTIONS.map(
    (section) =>
      bySection.get(section) ?? { section, canRead: false, canWrite: false }
  );
}

/**
 * One-line scope summary ("kanban:rw calendar:r vault:- …"), used as the
 * activity detail on a scope change and as the body of the agent-key
 * notification, so both read identically.
 */
function scopeSummary(rows: ScopeRow[]): string {
  const bySection = new Map(rows.map((r) => [r.section, r]));
  return SECTIONS.map((section) => {
    const flags = bySection.get(section);
    const mode = !flags ? "-" : flags.canWrite ? "rw" : flags.canRead ? "r" : "-";
    return `${section}:${mode}`;
  }).join(" ");
}

export const agentAdminRoutes = new Hono<AppEnv>();
agentAdminRoutes.use("*", requireUserSession);

/**
 * Activity rows for human agent-admin actions
 * (create / rename / activate / revoke / delete / scope_change).
 */
function logAgentAction(
  c: Context<AppEnv>,
  action: "create" | "update" | "activate" | "revoke" | "delete" | "scope_change",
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

agentAdminRoutes.get("/agents", async (c) => {
  const agentRows = await db.select().from(agents).orderBy(agents.createdAt);
  const scopeRows = await db.select().from(scopes);
  const byAgent = new Map<string, ScopeRow[]>();
  for (const s of scopeRows) {
    const list = byAgent.get(s.agentId) ?? [];
    list.push({ section: s.section, canRead: s.canRead, canWrite: s.canWrite });
    byAgent.set(s.agentId, list);
  }
  return c.json({
    agents: agentRows.map((a) => ({
      ...publicAgent(a),
      scopes: fullScopeList(byAgent.get(a.id) ?? []),
    })),
  });
});

agentAdminRoutes.post("/agents", async (c) => {
  const parsed = createAgentSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json(
      { error: "invalid_body", message: "Invalid agent payload.", issues: parsed.error.issues },
      400
    );
  }
  const { name, scopes: requested } = parsed.data;

  const token = generateAgentToken();
  const tokenHash = sha256Hex(token);
  // The session user owns the key: it is what an owner-scoped agent write (the
  // Comms feed) resolves to. Legacy keys predate this column and stay NULL.
  const ownerId = c.get("user")?.id ?? null;

  try {
    const [agent] = await db
      .insert(agents)
      .values({ name, tokenHash, ownerId })
      .returning({
        id: agents.id,
        name: agents.name,
        active: agents.active,
        createdAt: agents.createdAt,
        lastSeenAt: agents.lastSeenAt,
      });

    if (requested?.length) {
      await db.insert(scopes).values(
        requested.map((s) => ({
          agentId: agent.id,
          section: s.section,
          canRead: s.canRead,
          canWrite: s.canWrite,
        }))
      );
    }

    const scopeRows = await db.select().from(scopes).where(eq(scopes.agentId, agent.id));

    logAgentAction(c, "create", `agent "${agent.name}"`);

    // Owner-facing Comms row: the token is only ever shown in this response, so
    // the feed entry is the reminder that a new key now exists for this agent.
    const owner = c.get("user");
    if (owner) {
      await notify({
        userId: owner.id,
        kind: "agent_key",
        title: `New agent key "${agent.name}" created`,
        body: `Scopes ${scopeSummary(
          scopeRows.map((s) => ({ section: s.section, canRead: s.canRead, canWrite: s.canWrite }))
        )}`,
        link: "/agents",
      });
    }

    return c.json(
      {
        agent: {
          ...publicAgent(agent),
          scopes: fullScopeList(
            scopeRows.map((s) => ({
              section: s.section,
              canRead: s.canRead,
              canWrite: s.canWrite,
            }))
          ),
        },
        token,
        warning:
          "Store this token now — it is shown only once and cannot be recovered. The server keeps only a SHA-256 hash.",
      },
      201
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("agents_name_unique") || message.includes("duplicate key")) {
      return c.json(
        { error: "name_taken", message: `An agent named "${name}" already exists.` },
        409
      );
    }
    throw err;
  }
});

// Two modes, one route:
//   DELETE /agents/:id            -> SOFT revoke: `active = false`. The row stays
//     for audit/assignee history; the token stops authenticating immediately
//     (middleware returns 403 agent_revoked).
//   DELETE /agents/:id?purge=true -> HARD delete of the row. Scope rows cascade;
//     card assignees and activity rows fall back to SET NULL, so the audit trail
//     survives while the agent itself disappears (and stops showing up in the
//     heatmap / status widgets).
agentAdminRoutes.delete("/agents/:id", async (c) => {
  const id = c.req.param("id");
  const purge = c.req.query("purge") === "true";

  if (purge) {
    // Fetch first so the activity row can name the agent that is being purged.
    const [existing] = await db
      .select({
        id: agents.id,
        name: agents.name,
        active: agents.active,
        createdAt: agents.createdAt,
        lastSeenAt: agents.lastSeenAt,
      })
      .from(agents)
      .where(eq(agents.id, id));
    if (!existing) {
      return c.json({ error: "not_found", message: "No agent with that id." }, 404);
    }

    const deleted = await db
      .delete(agents)
      .where(eq(agents.id, id))
      .returning({ id: agents.id });
    if (deleted.length === 0) {
      return c.json({ error: "not_found", message: "No agent with that id." }, 404);
    }

    logAgentAction(c, "delete", `agent "${existing.name}" purged`);
    return c.json({ agent: publicAgent(existing), deleted: true, purged: true });
  }

  const [updated] = await db
    .update(agents)
    .set({ active: false })
    .where(eq(agents.id, id))
    .returning({
      id: agents.id,
      name: agents.name,
      active: agents.active,
      createdAt: agents.createdAt,
      lastSeenAt: agents.lastSeenAt,
    });
  if (!updated) {
    return c.json({ error: "not_found", message: "No agent with that id." }, 404);
  }
  logAgentAction(c, "revoke", `agent "${updated.name}"`);
  return c.json({ agent: publicAgent(updated), revoked: true });
});

// Inverse of the soft revoke above: `active = true`. The token hash is never
// rotated, so the agent's existing token starts authenticating again. Idempotent
// — activating an already-active agent is a no-op that writes no activity row,
// so a retried/double-clicked request cannot fabricate a transition.
agentAdminRoutes.post("/agents/:id/activate", async (c) => {
  const id = c.req.param("id");

  const [existing] = await db
    .select({
      id: agents.id,
      name: agents.name,
      active: agents.active,
      createdAt: agents.createdAt,
      lastSeenAt: agents.lastSeenAt,
    })
    .from(agents)
    .where(eq(agents.id, id));
  if (!existing) {
    return c.json({ error: "not_found", message: "No agent with that id." }, 404);
  }
  if (existing.active) {
    return c.json({ agent: publicAgent(existing), activated: false });
  }

  const [updated] = await db
    .update(agents)
    .set({ active: true })
    .where(eq(agents.id, id))
    .returning({
      id: agents.id,
      name: agents.name,
      active: agents.active,
      createdAt: agents.createdAt,
      lastSeenAt: agents.lastSeenAt,
    });
  if (!updated) {
    return c.json({ error: "not_found", message: "No agent with that id." }, 404);
  }

  logAgentAction(c, "activate", `agent "${updated.name}"`);

  // Re-activation is the other half of the key lifecycle (revoke -> activate):
  // the agent's existing token starts authenticating again, which the feed says
  // out loud. An already-active agent returns earlier and writes nothing, so a
  // double-click cannot fabricate this row.
  const owner = c.get("user");
  if (owner) {
    await notify({
      userId: owner.id,
      kind: "agent_key",
      title: `Agent key "${updated.name}" re-activated`,
      body: "The agent's existing token is accepted again.",
      link: "/agents",
    });
  }

  return c.json({ agent: publicAgent(updated), activated: true });
});

/**
 * Is this the agents_name_unique violation? Newer drizzle-orm wraps driver
 * errors in DrizzleQueryError whose own message is the failed SQL, so the
 * Postgres error — and its text — only exists on `cause`.
 */
function isNameTakenError(err: unknown): boolean {
  for (let e: unknown = err; e; e = e instanceof Error ? e.cause : undefined) {
    const message = e instanceof Error ? e.message : String(e);
    if (message.includes("agents_name_unique") || message.includes("duplicate key")) {
      return true;
    }
  }
  return false;
}

// Rename in place. The name is display + config-key derivation only: the token
// and its id-based file (<agents token dir>/<id>.token) are untouched, and the
// suggested `crescent-<slug>` key changes only in freshly generated blocks.
// Never returns or mints a token. Idempotent like the activate route above: a
// same-name PATCH writes no activity row, so a double-submit cannot fabricate
// a rename in the log.
agentAdminRoutes.patch("/agents/:id", async (c) => {
  const id = c.req.param("id");
  const parsed = renameAgentSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json(
      { error: "invalid_body", message: "Invalid agent payload.", issues: parsed.error.issues },
      400
    );
  }
  const name = parsed.data.name;

  const [existing] = await db
    .select({
      id: agents.id,
      name: agents.name,
      active: agents.active,
      createdAt: agents.createdAt,
      lastSeenAt: agents.lastSeenAt,
    })
    .from(agents)
    .where(eq(agents.id, id));
  if (!existing) {
    return c.json({ error: "not_found", message: "No agent with that id." }, 404);
  }

  const sameName = async () => {
    const scopeRows = await db.select().from(scopes).where(eq(scopes.agentId, id));
    return c.json({
      agent: {
        ...publicAgent(existing),
        scopes: fullScopeList(
          scopeRows.map((s) => ({ section: s.section, canRead: s.canRead, canWrite: s.canWrite }))
        ),
      },
      renamed: false,
    });
  };
  if (existing.name === name) return sameName();

  try {
    const [updated] = await db
      .update(agents)
      .set({ name })
      .where(eq(agents.id, id))
      .returning({
        id: agents.id,
        name: agents.name,
        active: agents.active,
        createdAt: agents.createdAt,
        lastSeenAt: agents.lastSeenAt,
      });
    if (!updated) {
      return c.json({ error: "not_found", message: "No agent with that id." }, 404);
    }

    const scopeRows = await db.select().from(scopes).where(eq(scopes.agentId, id));
    logAgentAction(c, "update", `agent renamed "${existing.name}" to "${updated.name}"`);

    return c.json({
      agent: {
        ...publicAgent(updated),
        scopes: fullScopeList(
          scopeRows.map((s) => ({ section: s.section, canRead: s.canRead, canWrite: s.canWrite }))
        ),
      },
      renamed: true,
    });
  } catch (err) {
    if (isNameTakenError(err)) {
      return c.json(
        { error: "name_taken", message: `An agent named "${name}" already exists.` },
        409
      );
    }
    throw err;
  }
});

agentAdminRoutes.get("/agents/:id/scopes", async (c) => {
  const id = c.req.param("id");
  const [agent] = await db.select({ id: agents.id }).from(agents).where(eq(agents.id, id));
  if (!agent) {
    return c.json({ error: "not_found", message: "No agent with that id." }, 404);
  }
  const scopeRows = await db.select().from(scopes).where(eq(scopes.agentId, id));
  return c.json({
    scopes: fullScopeList(
      scopeRows.map((s) => ({
        section: s.section,
        canRead: s.canRead,
        canWrite: s.canWrite,
      }))
    ),
  });
});

agentAdminRoutes.put("/agents/:id/scopes", async (c) => {
  const id = c.req.param("id");
  const parsed = putScopesSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json(
      { error: "invalid_body", message: "Invalid scopes payload.", issues: parsed.error.issues },
      400
    );
  }

  const [agent] = await db
    .select({ id: agents.id, name: agents.name })
    .from(agents)
    .where(eq(agents.id, id));
  if (!agent) {
    return c.json({ error: "not_found", message: "No agent with that id." }, 404);
  }

  // Replace the full scope set (single source of truth per agent).
  await db.delete(scopes).where(eq(scopes.agentId, id));
  const merged = new Map<Section, { canRead: boolean; canWrite: boolean }>();
  for (const s of parsed.data.scopes) {
    merged.set(s.section, { canRead: s.canRead, canWrite: s.canWrite });
  }
  if (merged.size) {
    await db.insert(scopes).values(
      [...merged.entries()].map(([section, flags]) => ({
        agentId: id,
        section,
        canRead: flags.canRead,
        canWrite: flags.canWrite,
      }))
    );
  }

  const summary = scopeSummary(parsed.data.scopes);
  logAgentAction(c, "scope_change", `agent "${agent.name}" ${summary}`);

  return c.json({
    scopes: fullScopeList(
      [...merged.entries()].map(([section, flags]) => ({
        section,
        canRead: flags.canRead,
        canWrite: flags.canWrite,
      }))
    ),
  });
});

// ---------------------------------------------------------------------------
// Vault grants: which credential tags an agent may read. Replaces the previous
// tag set wholesale; an empty set revokes all vault access for that agent.
// ---------------------------------------------------------------------------

agentAdminRoutes.get("/agents/:id/vault-grants", async (c) => {
  const id = c.req.param("id");
  const [agent] = await db
    .select({ id: agents.id, access: agents.vaultAccess })
    .from(agents)
    .where(eq(agents.id, id));
  if (!agent) {
    return c.json({ error: "not_found", message: "No agent with that id." }, 404);
  }
  const rows = await db
    .select({ tag: vaultGrants.tag })
    .from(vaultGrants)
    .where(eq(vaultGrants.agentId, id))
    .orderBy(vaultGrants.tag);
  // The empty tag sorts first, which is exactly where the picker shows it.
  return c.json({ tags: rows.map((row) => row.tag), access: agent.access });
});

agentAdminRoutes.put("/agents/:id/vault-grants", async (c) => {
  const id = c.req.param("id");
  const parsed = putVaultGrantsSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json(
      { error: "invalid_body", message: "Expected { tags: string[] }.", issues: parsed.error.issues },
      400
    );
  }

  const [agent] = await db
    .select({ id: agents.id, name: agents.name })
    .from(agents)
    .where(eq(agents.id, id));
  if (!agent) {
    return c.json({ error: "not_found", message: "No agent with that id." }, 404);
  }

  const tags = normalizeGrantTags(parsed.data.tags);
  const access = parsed.data.access ?? "tags";
  await db.delete(vaultGrants).where(eq(vaultGrants.agentId, id));
  if (tags.length) {
    await db.insert(vaultGrants).values(tags.map((tag) => ({ agentId: id, tag })));
  }
  // Mode is independent of the allowlist: switching to `all` keeps the rows
  // underneath, so switching back restores the previous selection.
  await db.update(agents).set({ vaultAccess: access }).where(eq(agents.id, id));

  logAgentAction(
    c,
    "scope_change",
    access === "all"
      ? `agent "${agent.name}" vault access: all credentials`
      : tags.length
        ? `agent "${agent.name}" vault tags: ${tags.map((tag) => tag || "(untagged)").join(", ")}`
        : `agent "${agent.name}" vault tags cleared`
  );

  return c.json({ tags, access });
});
