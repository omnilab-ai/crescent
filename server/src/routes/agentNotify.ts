/**
 * Agent-facing Comms feed.
 *
 * The human Comms pop-up (routes/notifications.ts) reads the `notifications`
 * table. This file lets an agent token write into the SAME table, for the SAME
 * recipient shape, so a message an agent sends renders in that pop-up with no
 * frontend change: unread badge, kind glyph, and a row click that navigates to
 * `link` (an in-app path).
 *
 * Scope: everything here is behind requireAgentScope("comms", …) — read for
 * GET, write for POST — so an agent that was never granted comms gets the same
 * 403 missing_scope body as every other agent route, and every call lands one
 * api_call row in activity_log.
 *
 * Ownership: a notification belongs to exactly one user's feed. An agent writes
 * into its OWNER's feed — agents.owner_id, recorded from the session user that
 * created the key — never into an arbitrary user. A legacy key with no recorded
 * owner answers 409 agent_has_no_owner instead of guessing a recipient.
 *
 * actor_id is deliberately NULL: notifications.actor_id is a FK to users(id),
 * and an agent id is not a user id, so the column cannot point at the sender.
 * The audit trail lives in activity_log (agent_id), which is the right place for
 * "which agent did this" and is not rendered as an actor name in the feed.
 *
 * Safety: `link` must be an in-app path ("/kanban"), never an absolute or
 * protocol-relative URL, so an agent can never turn a notification click into a
 * navigation to an external page. The message body is never written to
 * activity_log — the audit detail carries the notification id and kind only.
 */
import { Hono } from "hono";
import type { Context } from "hono";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.js";
import { notifications } from "../db/schema.js";
import type { NotificationKind } from "../db/schema.js";
import { requireAgentScope, setAgentActivityDetail } from "../middleware/agent.js";
import type { AppEnv } from "../lib/types.js";

const MAX_TITLE = 120;
const MAX_BODY = 2000;
const MAX_LINK = 300;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

/**
 * Kinds an agent may set. Deliberately narrower than NOTIFICATION_KINDS:
 * friend_request / friend_accept belong to the friendship flow, and forging them
 * would put a fake social action in the owner's feed.
 */
const AGENT_KINDS = ["agent_key", "system", "task_due", "event_soon"] as const;

/** Sentinel base used to parse a relative path without touching the network. */
const IN_APP_BASE = "http://crescent.invalid";

/**
 * An in-app path: starts with a single "/" and resolves to the same origin.
 *
 * Rejected on purpose: absolute URLs ("https://evil.example"), protocol-relative
 * URLs ("//evil.example"), backslash tricks ("/\\evil.example", which some
 * browsers normalize to "//"), and anything with whitespace or control
 * characters. Parsing with URL on a sentinel base is what catches the encoded
 * variants ("/%2F%2Fevil.example" stays a path, "/.." normalizes inside the
 * sentinel origin) without hand-rolling a regex.
 */
function isInAppPath(raw: string): boolean {
  if (typeof raw !== "string") return false;
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f\u007f]/.test(raw)) return false;
  if (!raw.startsWith("/") || raw.startsWith("//")) return false;
  if (raw.includes("\\")) return false;
  try {
    const url = new URL(raw, IN_APP_BASE);
    return url.origin === IN_APP_BASE && url.pathname.startsWith("/");
  } catch {
    return false;
  }
}

/**
 * One line, no runs of whitespace — the same normalization lib/notify.ts applies
 * before writing, so an agent row and a human row look identical in the pop-up.
 */
function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

const titleSchema = z.preprocess(
  (value) => (typeof value === "string" ? oneLine(value) : value),
  z
    .string({ required_error: "title is required.", invalid_type_error: "title must be a string." })
    .min(1, "title must be 1-120 characters after trimming.")
    .max(MAX_TITLE, `title must be ${MAX_TITLE} characters or fewer.`)
);

const bodySchema = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? null : value),
  z
    .string({ invalid_type_error: "body must be a string." })
    .max(MAX_BODY, `body must be ${MAX_BODY} characters or fewer.`)
    .nullable()
    .optional()
);

const linkSchema = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? null : value),
  z
    .string({ invalid_type_error: "link must be a string." })
    .max(MAX_LINK, `link must be ${MAX_LINK} characters or fewer.`)
    .refine(isInAppPath, {
      message: 'link must be an in-app path starting with "/" (for example "/kanban").',
    })
    .nullable()
    .optional()
);

const createNotificationSchema = z.object({
  title: titleSchema,
  body: bodySchema,
  link: linkSchema,
  kind: z
    .enum(AGENT_KINDS, {
      errorMap: () => ({
        message: `kind must be one of: ${AGENT_KINDS.join(", ")}.`,
      }),
    })
    .optional(),
});

/**
 * 400 with a field-specific message plus the raw zod issues, matching the shape
 * the rest of the API uses for invalid_body (see routes/kanban.ts).
 */
function invalidBody(c: Context<AppEnv>, error: z.ZodError) {
  const first = error.issues[0];
  const field = first && first.path.length > 0 ? first.path.join(".") : "body";
  return c.json(
    {
      error: "invalid_body",
      message: first ? `Invalid ${field}: ${first.message}` : "Invalid notification payload.",
      field,
      issues: error.issues,
    },
    400
  );
}

export const agentNotifyRoutes = new Hono<AppEnv>();

const writeGuard = requireAgentScope("comms", "write");
const readGuard = requireAgentScope("comms", "read");

/**
 * The feed an agent may touch: its owner's user id. NULL when the key predates
 * agent ownership (see agents.owner_id) — callers answer 409 in that case
 * rather than guessing a recipient for the write.
 */
function ownerIdOf(c: Context<AppEnv>): string | null {
  return c.get("agent").ownerId ?? null;
}

/** 409 body for a key with no recorded owner, shared by both routes. */
function noOwner(c: Context<AppEnv>) {
  return c.json(
    {
      error: "agent_has_no_owner",
      message:
        "This agent key has no recorded owner, so it has no Comms feed. Recreate the key so it belongs to your account.",
    },
    409
  );
}

/**
 * POST /notifications
 * body: { title (1..120), body? (<=2000), link? (in-app path, <=300),
 *         kind? = "system" | "agent_key" | "task_due" | "event_soon" }
 * -> 201 { notification: { id, title, kind, link, created_at } }
 *
 * Writes one stored notification row into the owner's feed. `read_at` stays NULL
 * so it shows up unread (badge + glyph) exactly like a human-generated row.
 */
agentNotifyRoutes.post("/notifications", writeGuard, async (c) => {
  const ownerId = ownerIdOf(c);
  if (!ownerId) return noOwner(c);

  const parsed = createNotificationSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return invalidBody(c, parsed.error);

  const kind: NotificationKind = parsed.data.kind ?? "system";
  const title = oneLine(parsed.data.title).slice(0, MAX_TITLE);
  const body = parsed.data.body ?? null;
  const link = parsed.data.link ?? null;

  const [row] = await db
    .insert(notifications)
    .values({
      userId: ownerId,
      kind,
      title,
      body,
      link,
      // FK -> users(id): an agent is not a user, so this stays NULL. The sender
      // is recorded on the activity_log api_call row instead.
      actorId: null,
    })
    .returning({
      id: notifications.id,
      title: notifications.title,
      kind: notifications.kind,
      link: notifications.link,
      createdAt: notifications.createdAt,
    });

  // Audit detail: the row id and kind, never the title or the body.
  setAgentActivityDetail(c, `notification ${row.id} kind=${kind}`);

  return c.json(
    {
      notification: {
        id: row.id,
        title: row.title,
        kind: row.kind,
        link: row.link,
        // Same serialization the human feed uses (routes/notifications.ts).
        created_at: row.createdAt.toISOString(),
      },
    },
    201
  );
});

/**
 * GET /notifications?limit=20
 * -> { items: [{ id, title, body, kind, link, read_at, created_at }], unread }
 *
 * The owner's stored feed, newest first. Derived rows (cards due, events soon)
 * are NOT included: they are computed for the signed-in human from their
 * spaces, and an agent has no business recomputing them.
 */
agentNotifyRoutes.get("/notifications", readGuard, async (c) => {
  const ownerId = ownerIdOf(c);
  if (!ownerId) return noOwner(c);

  const rawLimit = c.req.query("limit");
  let limit = DEFAULT_LIMIT;
  if (rawLimit !== undefined) {
    const parsedLimit = Number(rawLimit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > MAX_LIMIT) {
      return c.json(
        {
          error: "invalid_query",
          message: `limit must be an integer between 1 and ${MAX_LIMIT}.`,
          field: "limit",
        },
        400
      );
    }
    limit = parsedLimit;
  }

  const rows = await db
    .select({
      id: notifications.id,
      title: notifications.title,
      body: notifications.body,
      kind: notifications.kind,
      link: notifications.link,
      readAt: notifications.readAt,
      createdAt: notifications.createdAt,
    })
    .from(notifications)
    .where(eq(notifications.userId, ownerId))
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit);

  const [{ unread }] = await db
    .select({ unread: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(eq(notifications.userId, ownerId), isNull(notifications.readAt)));

  return c.json({
    items: rows.map((row) => ({
      id: row.id,
      title: row.title,
      body: row.body,
      kind: row.kind,
      link: row.link,
      read_at: row.readAt ? row.readAt.toISOString() : null,
      created_at: row.createdAt.toISOString(),
    })),
    unread,
  });
});
