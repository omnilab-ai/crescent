import { Hono } from "hono";
import { and, eq, gte, inArray, or } from "drizzle-orm";
import { db } from "../db/index.js";
import { activityLog, agents } from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import type { AppEnv } from "../lib/types.js";

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const DEFAULT_DAYS = 30;
const MAX_DAYS = 90;

/** UTC calendar day key, e.g. "2026-10-20". */
function dayKey(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export type ActivityEvent = {
  id: string;
  actor: string;
  action: string;
  detail: string | null;
  at: string;
};

export type ActivityActor = {
  type: "user" | "agent";
  id: string;
  label: string;
  total: number;
  per_day: Record<string, number>;
};

export const activityRoutes = new Hono<AppEnv>();
activityRoutes.use("*", requireUserSession);

/**
 * GET /api/user/activity?days=30
 *
 * Heatmap aggregate: one row per actor (current user + every ACTIVE agent),
 * with a per-day count for the last `days` UTC calendar days.
 *
 * Choices (documented in the README):
 * - `days` defaults to 30 and is clamped to 1..90.
 * - Day buckets are UTC calendar days; `since` is the start of the oldest day.
 * - Missing days are zero-filled SERVER-SIDE, so every actor's `per_day` always
 *   has exactly `days` keys and the client never has to synthesize a grid.
 * - Only active agents are returned; a revoked agent's history is hidden.
 * - The current user is always returned (label "You"), even with zero actions.
 */
activityRoutes.get("/activity", async (c) => {
  const requested = Number(c.req.query("days"));
  const days = Number.isFinite(requested)
    ? Math.min(Math.max(Math.trunc(requested), 1), MAX_DAYS)
    : DEFAULT_DAYS;

  const sinceDate = new Date(Date.now() - (days - 1) * MS_PER_DAY);
  sinceDate.setUTCHours(0, 0, 0, 0);

  const dayKeys: string[] = [];
  for (let i = 0; i < days; i += 1) {
    dayKeys.push(dayKey(new Date(sinceDate.getTime() + i * MS_PER_DAY)));
  }

  const user = c.get("user");
  const activeAgents = await db
    .select({ id: agents.id, name: agents.name })
    .from(agents)
    .where(eq(agents.active, true))
    .orderBy(agents.name);

  const actorFilters = [and(eq(activityLog.actorType, "user"), eq(activityLog.userId, user.id))];
  if (activeAgents.length > 0) {
    actorFilters.push(
      and(
        eq(activityLog.actorType, "agent"),
        inArray(
          activityLog.agentId,
          activeAgents.map((a) => a.id)
        )
      )
    );
  }

  const rows = await db
    .select({
      id: activityLog.id,
      actorType: activityLog.actorType,
      userId: activityLog.userId,
      agentId: activityLog.agentId,
      section: activityLog.section,
      action: activityLog.action,
      detail: activityLog.detail,
      createdAt: activityLog.createdAt,
    })
    .from(activityLog)
    .where(and(gte(activityLog.createdAt, sinceDate), or(...actorFilters)));

  const blank = (): Record<string, number> =>
    Object.fromEntries(dayKeys.map((key) => [key, 0]));

  const userPerDay = blank();
  const agentPerDay = new Map<string, Record<string, number>>();
  for (const agent of activeAgents) agentPerDay.set(agent.id, blank());

  for (const row of rows) {
    const key = dayKey(row.createdAt);
    if (row.actorType === "user" && row.userId === user.id) {
      userPerDay[key] = (userPerDay[key] ?? 0) + 1;
    } else if (row.actorType === "agent" && row.agentId) {
      const bucket = agentPerDay.get(row.agentId);
      if (bucket) bucket[key] = (bucket[key] ?? 0) + 1;
    }
  }

  const totalOf = (perDay: Record<string, number>): number =>
    Object.values(perDay).reduce((sum, n) => sum + n, 0);

  const actors: ActivityActor[] = [
    {
      type: "user",
      id: user.id,
      label: "You",
      total: totalOf(userPerDay),
      per_day: userPerDay,
    },
    ...activeAgents.map((agent) => {
      const perDay = agentPerDay.get(agent.id) ?? blank();
      return {
        type: "agent" as const,
        id: agent.id,
        label: agent.name,
        total: totalOf(perDay),
        per_day: perDay,
      };
    }),
  ];

  /* Raw who-did-what rows: newest first, capped at 24, drawn from the same
   * windowed row set the aggregates above use (one query, no extra round-trip).
   * Actor: user rows are "You"; agent rows resolve the agent's display name via
   * the activeAgents map, falling back to "Agent" when the id cannot be
   * resolved (e.g. the agent was renamed or removed). */
  const agentNames = new Map(activeAgents.map((agent) => [agent.id, agent.name]));
  const events: ActivityEvent[] = rows
    .slice()
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, 24)
    .map((row) => ({
      id: row.id,
      actor: row.actorType === "user" ? "You" : agentNames.get(row.agentId ?? "") ?? "Agent",
      action: row.action,
      detail: row.detail,
      at: row.createdAt.toISOString(),
    }));

  return c.json({ days, since: sinceDate.toISOString(), actors, events });
});
