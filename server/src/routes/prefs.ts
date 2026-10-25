import { Hono } from "hono";
import { eq, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { userPrefs, type UserPrefs } from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import type { AppEnv } from "../lib/types.js";

/**
 * Generic per-account UI preferences.
 *
 * `user_prefs.prefs` is a jsonb bag: every widget gets its own top-level key
 * (cockpitRules, tagColors, ...) and a PATCH only merges the keys it sends, so
 * two features can share the table without ever reading or writing each other's
 * keys. Merge is Postgres `||` (shallow): keys the caller omits — including
 * backgroundImage written by the background route — survive untouched.
 *
 * Every route is session-scoped by user id, so one account can never see or
 * touch another account's row.
 */
export const userPrefsRoutes = new Hono<AppEnv>();
userPrefsRoutes.use("*", requireUserSession);

/** Prefs are small UI state (rule trees, colour maps) — not a document store. */
const MAX_BODY_BYTES = 64 * 1024;
const MAX_KEYS = 64;

async function readPrefs(userId: string): Promise<Record<string, unknown>> {
  const rows = await db
    .select({ prefs: userPrefs.prefs })
    .from(userPrefs)
    .where(eq(userPrefs.userId, userId));
  const prefs = rows[0]?.prefs;
  return prefs && typeof prefs === "object" && !Array.isArray(prefs)
    ? (prefs as Record<string, unknown>)
    : {};
}

userPrefsRoutes.get("/prefs", async (c) => {
  const user = c.get("user");
  return c.json({ prefs: await readPrefs(user.id) });
});

userPrefsRoutes.patch("/prefs", async (c) => {
  const user = c.get("user");

  const declared = Number(c.req.header("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    return c.json(
      { error: "payload_too_large", message: `Prefs patches are capped at ${MAX_BODY_BYTES} bytes.` },
      413
    );
  }

  const raw = await c.req.text();
  if (raw.length > MAX_BODY_BYTES) {
    return c.json(
      { error: "payload_too_large", message: `Prefs patches are capped at ${MAX_BODY_BYTES} bytes.` },
      413
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return c.json(
      { error: "invalid_body", message: "Send a JSON object of prefs keys to merge." },
      400
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return c.json(
      { error: "invalid_body", message: "Prefs body must be a JSON object." },
      400
    );
  }
  const patch = parsed as Record<string, unknown>;
  const keys = Object.keys(patch);
  if (keys.length > MAX_KEYS) {
    return c.json(
      { error: "invalid_body", message: `Prefs patches carry at most ${MAX_KEYS} keys.` },
      400
    );
  }

  if (keys.length > 0) {
    // `prefs || $patch` is a shallow jsonb merge: keys not named here (other
    // widgets' keys, backgroundImage) keep their stored value.
    await db
      .insert(userPrefs)
      .values({ userId: user.id, prefs: patch as unknown as UserPrefs })
      .onConflictDoUpdate({
        target: userPrefs.userId,
        set: {
          prefs: sql`${userPrefs.prefs} || ${raw}::jsonb`,
          updatedAt: new Date(),
        },
      });
  }

  return c.json({ prefs: await readPrefs(user.id) });
});
