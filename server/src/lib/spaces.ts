/**
 * Personal spaces.
 *
 * Every user owns exactly one private personal space, and boards / events /
 * pages are filed under one (`space_id`). Nothing here is visible to the
 * client: the personal space is plumbing so a later team/shared space is a new
 * `spaces` row plus `space_members` rows, not a schema change.
 *
 * Idempotency comes from the database, not from a read-then-write in JS: the
 * partial unique index `spaces_personal_owner_uidx` (owner_id WHERE kind =
 * 'personal') is the ON CONFLICT target, so two concurrent creates converge on
 * one row instead of racing a duplicate.
 *
 * Every helper is best-effort: a space that cannot be resolved returns null
 * (the column is nullable) rather than failing the user's real write.
 */
import { and, eq, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { spaceMembers, spaces, users, type Space } from "../db/schema.js";

/** Postgres unique-violation, the expected loser of a create race. */
function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "23505";
}

async function findPersonalSpace(userId: string): Promise<Space | undefined> {
  const rows = await db
    .select()
    .from(spaces)
    .where(and(eq(spaces.ownerId, userId), eq(spaces.kind, "personal")))
    .limit(1);
  return rows[0];
}

/**
 * Resolve the user's personal space, creating it (and the owner's
 * space_members row) on first use. Returns null if the space cannot be
 * resolved — callers treat that as "no container yet", never as an error.
 */
export async function ensurePersonalSpace(userId: string): Promise<Space | null> {
  try {
    const existing = await findPersonalSpace(userId);
    if (existing) return existing;

    const [created] = await db
      .insert(spaces)
      .values({ ownerId: userId, name: "Personal", kind: "personal" })
      .onConflictDoNothing({ target: spaces.ownerId, where: sql`kind = 'personal'` })
      .returning();

    if (!created) {
      // Lost the race (or a parallel request created it): read the winner.
      return (await findPersonalSpace(userId)) ?? null;
    }

    await db
      .insert(spaceMembers)
      .values({ spaceId: created.id, userId, role: "owner" })
      .onConflictDoNothing();
    return created;
  } catch (err) {
    if (isUniqueViolation(err)) {
      return (await findPersonalSpace(userId)) ?? null;
    }
    console.error(
      "[crescent] personal space resolve failed:",
      err instanceof Error ? err.message : err
    );
    return null;
  }
}

/** Convenience wrapper for create handlers that only need the id. */
export async function personalSpaceId(userId: string | null | undefined): Promise<string | null> {
  if (!userId) return null;
  const space = await ensurePersonalSpace(userId);
  return space?.id ?? null;
}

/**
 * Give the personal space to every user that lacks one. Idempotent; called at
 * boot so the invariant holds for accounts created before spaces existed (and
 * for the odd account created outside the register route).
 */
export async function ensurePersonalSpacesForAllUsers(): Promise<number> {
  try {
    const allUsers = await db.select({ id: users.id }).from(users);
    let created = 0;
    for (const user of allUsers) {
      const before = await findPersonalSpace(user.id);
      if (before) continue;
      const space = await ensurePersonalSpace(user.id);
      if (space) created += 1;
    }
    return created;
  } catch (err) {
    console.error(
      "[crescent] personal space sweep failed:",
      err instanceof Error ? err.message : err
    );
    return 0;
  }
}
