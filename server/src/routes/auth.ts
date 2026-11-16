import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import { count, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { sessions, users } from "../db/schema.js";
import { hashPassword, verifyPassword, generateSessionToken } from "../lib/crypto.js";
import { displayName } from "../lib/displayName.js";
import { logActivity } from "../lib/activity.js";
import {
  requireUserSession,
  sessionExpiryDate,
  setSessionCookie,
  clearSessionCookie,
  SESSION_COOKIE,
} from "../middleware/session.js";
import type { AppEnv } from "../lib/types.js";

const credentialsSchema = z.object({
  email: z.string().email().max(320),
  password: z.string().min(8).max(200),
});

/** Columns every JSON user payload exposes. Never includes password_hash. */
const userFields = {
  id: users.id,
  email: users.email,
  firstName: users.firstName,
  middleName: users.middleName,
  lastName: users.lastName,
  locale: users.locale,
  timezone: users.timezone,
  weekStart: users.weekStart,
  createdAt: users.createdAt,
};

type UserFieldsRow = {
  id: string;
  email: string;
  firstName: string | null;
  middleName: string | null;
  lastName: string | null;
  locale: string | null;
  timezone: string | null;
  /** 0 = Sunday, 1 = Monday; never null (the column defaults to 1). */
  weekStart: number;
  createdAt: Date | string;
};

/**
 * The one public user shape: register, login, /me and PATCH /auth/profile all
 * return exactly this. `createdAt` stays an ISO string exactly as before —
 * it is still the Date the column holds, which JSON serialisation renders as
 * an ISO-8601 string; the added name fields are plain nullable strings and
 * `displayName` is derived, never stored.
 */
function publicUser(user: UserFieldsRow) {
  return {
    id: user.id,
    email: user.email,
    firstName: user.firstName,
    middleName: user.middleName,
    lastName: user.lastName,
    locale: user.locale,
    timezone: user.timezone,
    weekStart: user.weekStart,
    displayName: displayName(user),
    createdAt: user.createdAt,
  };
}

export const authRoutes = new Hono<AppEnv>();

// Single-user app: registration is only open until the first account exists.
authRoutes.post("/register", async (c) => {
  const parsed = credentialsSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json(
      {
        error: "invalid_body",
        message: "Provide a valid email and a password of at least 8 characters.",
        issues: parsed.error.issues,
      },
      400
    );
  }
  const { email, password } = parsed.data;

  const [{ value: userCount }] = await db.select({ value: count() }).from(users);
  if (userCount > 0) {
    return c.json(
      {
        error: "already_registered",
        message: "This Crescent instance already has a user. Registration is closed.",
      },
      409
    );
  }

  const [user] = await db
    .insert(users)
    .values({ email: email.toLowerCase(), passwordHash: await hashPassword(password) })
    .returning(userFields);

  const token = generateSessionToken();
  const expiresAt = sessionExpiryDate();
  await db.insert(sessions).values({ token, userId: user.id, expiresAt });
  setSessionCookie(c, token, expiresAt);

  return c.json({ user: publicUser(user) }, 201);
});

authRoutes.post("/login", async (c) => {
  const parsed = credentialsSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json(
      { error: "invalid_body", message: "Provide a valid email and password." },
      400
    );
  }
  const { email, password } = parsed.data;

  const userRows = await db
    .select()
    .from(users)
    .where(eq(users.email, email.toLowerCase()));
  const user = userRows[0];
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    return c.json({ error: "invalid_credentials", message: "Incorrect email or password." }, 401);
  }

  // Multi-tab safety: if the cookie this tab already carries still maps to a
  // live session for this same user, do NOT rotate it. Rotating would delete
  // every other session row and re-issue the shared crescent_sid cookie, which
  // logs out (or races) the other open tabs. Re-login is therefore idempotent
  // for an already-valid session; a genuinely fresh/expired session still gets
  // the single-active-session rotation below.
  const presented = getCookie(c, SESSION_COOKIE);
  if (presented) {
    const existingRows = await db.select().from(sessions).where(eq(sessions.token, presented));
    const existing = existingRows[0];
    if (existing && existing.userId === user.id && existing.expiresAt.getTime() > Date.now()) {
      logActivity({
        actorType: "user",
        userId: user.id,
        section: "admin",
        action: "login",
        detail: "reused existing session (no rotation)",
      });
      return c.json({
        user: publicUser(user),
      });
    }
  }

  await db.delete(sessions).where(eq(sessions.userId, user.id)); // single active session
  const token = generateSessionToken();
  const expiresAt = sessionExpiryDate();
  await db.insert(sessions).values({ token, userId: user.id, expiresAt });
  setSessionCookie(c, token, expiresAt);

  logActivity({ actorType: "user", userId: user.id, section: "admin", action: "login" });

  return c.json({
    user: publicUser(user),
  });
});

authRoutes.post("/logout", async (c) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) {
    // Only the presented token is deleted; every tab shares this cookie, so all
    // of them lose the session together (consistent, no half-logged-out tabs).
    const rows = await db
      .delete(sessions)
      .where(eq(sessions.token, token))
      .returning({ userId: sessions.userId });
    const userId = rows[0]?.userId;
    if (userId) {
      logActivity({ actorType: "user", userId, section: "admin", action: "logout" });
    }
  }
  clearSessionCookie(c);
  return c.json({ ok: true });
});

// Boot/refresh endpoint. Deliberately read-only: it never issues or rotates the
// session cookie, so N tabs can call it concurrently without racing each other.
authRoutes.get("/me", requireUserSession, async (c) => {
  const user = c.get("user");
  return c.json({
    user: publicUser(user),
  });
});

/**
 * Language tag: a two-letter language, optionally with a region/script subtag
 * ("en", "en-GB", "pt-BR", "zh-Hant"). Stored account-level; NULL means "follow
 * the browser". An empty string clears it, matching the name fields below.
 */
const LOCALE_PATTERN = /^[a-z]{2}(-[A-Za-z]{2,4})?$/;

const localeSchema = z
  .string()
  .max(12)
  .refine((value) => value === "" || LOCALE_PATTERN.test(value), {
    message: 'Use a language tag such as "en" or "pt-BR" (empty clears it).',
  });

/** Body for PATCH /auth/profile: each part is optional and max 60 chars. */
const profileSchema = z.object({
  firstName: z.string().trim().max(60).optional(),
  middleName: z.string().trim().max(60).optional(),
  lastName: z.string().trim().max(60).optional(),
  /** Not trimmed: the pattern above is exact, and "" is the reset signal. */
  locale: localeSchema.optional(),
  /** Account-default IANA timezone; "" clears (follow browser). */
  timezone: z.string().max(64).optional(),
  /**
   * First day of the calendar week: 0 = Sunday, 1 = Monday. Anything else is
   * an invalid body — the value is a two-way switch, not a weekday index.
   */
  weekStart: z.union([z.literal(0), z.literal(1)]).optional(),
});

// Partial profile update. A field that is omitted is left untouched; an empty
// string clears that part (stored as NULL) so the user can drop a middle name.
authRoutes.patch("/profile", requireUserSession, async (c) => {
  const parsed = profileSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: "invalid_body" }, 400);
  }

  const current = c.get("user");
  const patch: {
    firstName?: string | null;
    middleName?: string | null;
    lastName?: string | null;
    locale?: string | null;
    timezone?: string | null;
    weekStart?: number;
  } = {};
  for (const key of ["firstName", "middleName", "lastName"] as const) {
    const value = parsed.data[key];
    if (value === undefined) continue;
    patch[key] = value === "" ? null : value;
  }
  // Empty string is the reset signal here too: it puts the account back on
  // "follow the browser", which is NULL.
  if (parsed.data.locale !== undefined) {
    patch.locale = parsed.data.locale === "" ? null : parsed.data.locale;
  }
  // Same "" = clear convention: NULL puts the account back on the browser tz.
  if (parsed.data.timezone !== undefined) {
    patch.timezone = parsed.data.timezone === "" ? null : parsed.data.timezone;
  }
  // 0 (Sunday) and 1 (Monday) are both real values, so this is a plain copy:
  // there is no "unset" state — the column is NOT NULL and defaults to Monday.
  if (parsed.data.weekStart !== undefined) {
    patch.weekStart = parsed.data.weekStart;
  }

  const row =
    Object.keys(patch).length > 0
      ? (
          await db
            .update(users)
            .set(patch)
            .where(eq(users.id, current.id))
            .returning(userFields)
        )[0]
      : current;
  if (!row) {
    return c.json({ error: "not_found", message: "No user with that id." }, 404);
  }

  const changed = Object.keys(patch);
  logActivity({
    actorType: "user",
    userId: current.id,
    section: "admin",
    action: "update",
    // Name the fields that actually changed: a locale-only save is not a
    // "profile name" update and should not read like one in the Cockpit.
    detail: changed.length > 0 ? `updated profile ${changed.join(", ")}` : "profile unchanged",
  });

  return c.json({ user: publicUser(row) });
});
