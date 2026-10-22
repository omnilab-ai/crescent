import type { MiddlewareHandler } from "hono";
import { and, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { agents, scopes } from "../db/schema.js";
import { sha256Hex } from "../lib/crypto.js";
import { detectedVerb, logActivity } from "../lib/activity.js";
import type { AppEnv } from "../lib/types.js";
import type { Section } from "../db/schema.js";

/**
 * Bearer-token auth + per-section scope check for /api/agent/* routes.
 *
 * Flow: Authorization: Bearer cr_... -> sha256 lookup -> agent must be active ->
 * scope row for `section` must grant the requested mode -> last_seen_at touched.
 *
 * canWrite implies canRead. Missing/insufficient scope returns 403 with a clear
 * JSON body; unknown or revoked tokens return 401/403 respectively.
 * A successful auth+scope pass writes one activity_log api_call row.
 */
export function requireAgentScope(
  section: Section,
  mode: "read" | "write"
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const header = c.req.header("Authorization") ?? "";
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    if (!match) {
      return c.json(
        {
          error: "missing_bearer_token",
          message: "Provide the agent token as an Authorization: Bearer header.",
        },
        401
      );
    }

    const tokenHash = sha256Hex(match[1]);
    const agentRows = await db.select().from(agents).where(eq(agents.tokenHash, tokenHash));
    const agent = agentRows[0];
    if (!agent) {
      return c.json(
        { error: "invalid_token", message: "Agent token is not recognized." },
        401
      );
    }
    if (!agent.active) {
      return c.json(
        { error: "agent_revoked", message: "This agent token has been revoked." },
        403
      );
    }

    const scopeRows = await db
      .select()
      .from(scopes)
      .where(and(eq(scopes.agentId, agent.id), eq(scopes.section, section)));
    const scope = scopeRows[0];
    const allowed = scope
      ? mode === "write"
        ? scope.canWrite
        : scope.canRead || scope.canWrite
      : false;

    if (!allowed) {
      return c.json(
        {
          error: "missing_scope",
          message: `This agent is not allowed to ${mode} the "${section}" section.`,
          required: { section, mode },
          granted: scope
            ? { section, canRead: scope.canRead, canWrite: scope.canWrite }
            : { section, canRead: false, canWrite: false },
        },
        403
      );
    }

    await db
      .update(agents)
      .set({ lastSeenAt: new Date() })
      .where(eq(agents.id, agent.id));

    // Audit the call (section + verb from method/path). Fire-and-forget: never
    // blocks or fails the response.
    logActivity({
      actorType: "agent",
      agentId: agent.id,
      section,
      action: "api_call",
      detail: `${detectedVerb(c.req.method, c.req.path)} ${c.req.method.toUpperCase()} ${c.req.path}`,
    });

    c.set("agent", agent);
    c.set("agentSection", section);
    await next();
  };
}
