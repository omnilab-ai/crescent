/**
 * Friends.
 *
 * A friendship is one directed row (requester -> addressee) whose `status`
 * carries the relationship: pending until the addressee accepts or declines.
 * Reads probe BOTH columns, so each side sees the same single row — there is
 * never a mirrored duplicate. A partial unique index on the normalised pair
 * (least, greatest) WHERE status = 'accepted' makes a reciprocal accepted pair
 * impossible even under a race.
 *
 * Sharing is a later layer (space_members / resource ACLs); this file only
 * establishes who is a friend of whom.
 */
import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { friendships, users, type Friendship } from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import { displayName } from "../lib/displayName.js";
import { notify } from "../lib/notify.js";
import type { AppEnv } from "../lib/types.js";

const requestSchema = z.object({
  // Not z.string().email(): the install has internal addresses such as
  // `name@crescent.local`, and the identifier only has to be an address the
  // users table actually holds. Lookup is case-insensitive.
  email: z.string().trim().min(3).max(320),
});

const friendshipIdSchema = z.string().uuid();
const userIdSchema = z.string().uuid();

type FriendProfile = {
  userId: string;
  displayName: string;
  email: string;
  initials: string;
};

/** The people-facing shape of a user in a friend list. */
function profile(u: {
  id: string;
  email: string;
  firstName: string | null;
  middleName: string | null;
  lastName: string | null;
}): FriendProfile {
  return {
    userId: u.id,
    displayName: displayName(u),
    email: u.email,
    initials: displayName(u, { initials: true }),
  };
}

/** One pending/accepted row as seen by `viewer`. */
function counterpart(row: Friendship, viewerId: string): string {
  return row.requesterId === viewerId ? row.addresseeId : row.requesterId;
}

/** 23505 = unique_violation: a concurrent request won the same insert. */
function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "23505";
}

async function profileMap(ids: string[]) {
  const map = new Map<string, FriendProfile>();
  if (!ids.length) return map;
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      firstName: users.firstName,
      middleName: users.middleName,
      lastName: users.lastName,
    })
    .from(users)
    .where(inArray(users.id, ids));
  for (const row of rows) map.set(row.id, profile(row));
  return map;
}

export const friendRoutes = new Hono<AppEnv>();

friendRoutes.use("*", requireUserSession);

/**
 * Comms feed row for an outgoing friendship action. `notify` never rejects, so
 * awaiting it only guarantees the row is committed before the response — a
 * failed notification can never turn a friend request into a 500.
 */
async function notifyFriendAction(entry: {
  recipientId: string;
  kind: "friend_request" | "friend_accept";
  title: string;
  body?: string | null;
  actorId: string;
}): Promise<void> {
  await notify({
    userId: entry.recipientId,
    kind: entry.kind,
    title: entry.title,
    body: entry.body ?? null,
    // Friend actions are acted on in the People view of the feed.
    link: "/friends",
    actorId: entry.actorId,
  });
}

/**
 * GET /friends
 * Accepted friends plus both directions of the pending queue. `since` is when
 * the friendship was accepted, so the UI can order the list.
 */
friendRoutes.get("/friends", async (c) => {
  const me = c.get("user").id;

  const rows = await db
    .select()
    .from(friendships)
    .where(or(eq(friendships.requesterId, me), eq(friendships.addresseeId, me)))
    .orderBy(desc(friendships.createdAt));

  const otherIds = Array.from(new Set(rows.map((row) => counterpart(row, me))));
  const profiles = await profileMap(otherIds);

  const friends: {
    friendshipId: string;
    userId: string;
    displayName: string;
    email: string;
    initials: string;
    since: Date | null;
  }[] = [];
  const incoming: {
    id: string;
    userId: string;
    displayName: string;
    email: string;
    initials: string;
    requestedAt: Date;
  }[] = [];
  const outgoing: typeof incoming = [];

  for (const row of rows) {
    const other = profiles.get(counterpart(row, me));
    // A user row can only be missing mid-delete; skip rather than emit a hole.
    if (!other) continue;

    if (row.status === "accepted") {
      friends.push({
        friendshipId: row.id,
        ...other,
        since: row.respondedAt ?? row.createdAt,
      });
      continue;
    }
    if (row.status !== "pending") continue;

    const item = {
      id: row.id,
      ...other,
      requestedAt: row.createdAt,
    };
    if (row.addresseeId === me) incoming.push(item);
    else outgoing.push(item);
  }

  return c.json({ friends, incoming, outgoing });
});

/**
 * POST /friends/requests { email }
 * 404 unknown email, 400 self, 409 already friends / already pending / blocked.
 * A previously declined request is re-opened instead of duplicated (the pair is
 * unique in one direction, so reuse that row).
 */
friendRoutes.post("/friends/requests", async (c) => {
  const currentUser = c.get("user");
  const me = currentUser.id;
  const parsed = requestSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json(
      { error: "invalid_body", message: "A valid email is required.", issues: parsed.error.issues },
      400
    );
  }
  const email = parsed.data.email.toLowerCase();

  const [target] = await db
    .select({
      id: users.id,
      email: users.email,
      firstName: users.firstName,
      middleName: users.middleName,
      lastName: users.lastName,
    })
    .from(users)
    .where(sql`lower(${users.email}) = ${email}`);

  if (!target) {
    return c.json({ error: "user_not_found", message: "No user with that email." }, 404);
  }
  if (target.id === me) {
    return c.json({ error: "self_request", message: "You cannot add yourself." }, 400);
  }

  const [existing] = await db
    .select()
    .from(friendships)
    .where(
      or(
        and(eq(friendships.requesterId, me), eq(friendships.addresseeId, target.id)),
        and(eq(friendships.requesterId, target.id), eq(friendships.addresseeId, me))
      )
    );

  const publicTarget = profile(target);

  // Both "request sent" exits (fresh insert and re-opened declined pair) notify
  // the addressee below, so the Comms feed sees the ask exactly once per send.
  const myName = displayName(currentUser);

  if (existing) {
    if (existing.status === "accepted") {
      return c.json(
        { error: "already_friends", message: "You are already friends.", friendshipId: existing.id },
        409
      );
    }
    if (existing.status === "blocked") {
      return c.json(
        { error: "blocked", message: "This request cannot be sent.", friendshipId: existing.id },
        409
      );
    }
    if (existing.status === "pending") {
      const incomingToMe = existing.addresseeId === me;
      return c.json(
        {
          error: "request_pending",
          message: incomingToMe
            ? "They have already sent you a request."
            : "A request is already pending.",
          friendshipId: existing.id,
          direction: incomingToMe ? "incoming" : "outgoing",
        },
        409
      );
    }

    // Declined: re-open the same pair rather than fighting the unique index.
    const [reopened] = await db
      .update(friendships)
      .set({
        requesterId: me,
        addresseeId: target.id,
        status: "pending",
        createdAt: new Date(),
        respondedAt: null,
      })
      .where(eq(friendships.id, existing.id))
      .returning();
    await notifyFriendAction({
      recipientId: target.id,
      kind: "friend_request",
      title: `${myName} sent you a friend request`,
      body: currentUser.email,
      actorId: me,
    });
    return c.json(
      {
        request: {
          id: reopened.id,
          status: reopened.status,
          createdAt: reopened.createdAt,
          respondedAt: reopened.respondedAt,
          user: publicTarget,
        },
      },
      201
    );
  }

  try {
    const [created] = await db
      .insert(friendships)
      .values({ requesterId: me, addresseeId: target.id, status: "pending" })
      .returning();
    await notifyFriendAction({
      recipientId: target.id,
      kind: "friend_request",
      title: `${myName} sent you a friend request`,
      body: currentUser.email,
      actorId: me,
    });
    return c.json(
      {
        request: {
          id: created.id,
          status: created.status,
          createdAt: created.createdAt,
          respondedAt: created.respondedAt,
          user: publicTarget,
        },
      },
      201
    );
  } catch (err) {
    if (isUniqueViolation(err)) {
      return c.json(
        { error: "request_pending", message: "A request is already pending." },
        409
      );
    }
    throw err;
  }
});

/**
 * Pending request -> accepted / declined. Only the addressee may respond (403),
 * and only while it is still pending (409). Both ends return the same row
 * shape; accept also returns the resolved friend.
 */
function respondRoute(action: "accept" | "decline") {
  return async (c: Context<AppEnv>) => {
    const actor = c.get("user");
    const me = actor.id;
    const id = c.req.param("id");
    if (!id || !friendshipIdSchema.safeParse(id).success) {
      return c.json({ error: "invalid_id", message: "Request id must be a UUID." }, 400);
    }

    const [row] = await db.select().from(friendships).where(eq(friendships.id, id));
    if (!row) {
      return c.json({ error: "not_found", message: "No such request." }, 404);
    }
    if (row.addresseeId !== me) {
      return c.json(
        { error: "forbidden", message: "Only the recipient can respond to this request." },
        403
      );
    }
    if (row.status !== "pending") {
      return c.json(
        { error: "not_pending", message: `Request is already ${row.status}.`, status: row.status },
        409
      );
    }

    const status = action === "accept" ? "accepted" : "declined";
    try {
      const [updated] = await db
        .update(friendships)
        .set({ status, respondedAt: new Date() })
        .where(eq(friendships.id, id))
        .returning();

      // The original requester hears about the accept (not the decline) in
      // their Comms feed; `actor` names them as the sender of the good news.
      if (action === "accept") {
        await notifyFriendAction({
          recipientId: row.requesterId,
          kind: "friend_accept",
          title: `${displayName(actor)} accepted your friend request`,
          actorId: me,
        });
      }

      const other = (await profileMap([row.requesterId])).get(row.requesterId);
      if (action === "accept" && other) {
        return c.json({
          friend: {
            friendshipId: updated.id,
            ...other,
            since: updated.respondedAt ?? updated.createdAt,
          },
        });
      }
      return c.json({
        request: {
          id: updated.id,
          status: updated.status,
          createdAt: updated.createdAt,
          respondedAt: updated.respondedAt,
          user: other ?? null,
        },
      });
    } catch (err) {
      // The reciprocal accepted row already exists (unique index): treat as
      // already friends rather than a 500.
      if (isUniqueViolation(err)) {
        return c.json(
          { error: "already_friends", message: "You are already friends." },
          409
        );
      }
      throw err;
    }
  };
}

friendRoutes.post("/friends/requests/:id/accept", respondRoute("accept"));
friendRoutes.post("/friends/requests/:id/decline", respondRoute("decline"));

/**
 * DELETE /friends/:userId
 * Removes the relationship in either direction. Idempotent: 200 with
 * removed: 0 when there was nothing to remove.
 */
friendRoutes.delete("/friends/:userId", async (c) => {
  const me = c.get("user").id;
  const otherId = c.req.param("userId");
  if (!otherId || !userIdSchema.safeParse(otherId).success) {
    return c.json({ error: "invalid_id", message: "User id must be a UUID." }, 400);
  }
  if (otherId === me) {
    return c.json({ error: "self_removal", message: "You cannot unfriend yourself." }, 400);
  }

  const removed = await db
    .delete(friendships)
    .where(
      or(
        and(eq(friendships.requesterId, me), eq(friendships.addresseeId, otherId)),
        and(eq(friendships.requesterId, otherId), eq(friendships.addresseeId, me))
      )
    )
    .returning({ id: friendships.id });

  return c.json({ ok: true, removed: removed.length });
});

/** Exported for other routes that need the pair check without an HTTP hop. */
export async function areFriends(a: string, b: string): Promise<boolean> {
  if (a === b) return false;
  const [row] = await db
    .select({ id: friendships.id })
    .from(friendships)
    .where(
      and(
        eq(friendships.status, "accepted"),
        or(
          and(eq(friendships.requesterId, a), eq(friendships.addresseeId, b)),
          and(eq(friendships.requesterId, b), eq(friendships.addresseeId, a))
        )
      )
    );
  return Boolean(row);
}
