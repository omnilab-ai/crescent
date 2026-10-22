import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { z } from "zod";
import { count, eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { sessions, users } from "../db/schema.js";
import { hashPassword, verifyPassword, generateSessionToken } from "../lib/crypto.js";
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
    .returning({ id: users.id, email: users.email, createdAt: users.createdAt });

  const token = generateSessionToken();
  const expiresAt = sessionExpiryDate();
  await db.insert(sessions).values({ token, userId: user.id, expiresAt });
  setSessionCookie(c, token, expiresAt);

  return c.json({ user }, 201);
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
        user: { id: user.id, email: user.email, createdAt: user.createdAt },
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
    user: { id: user.id, email: user.email, createdAt: user.createdAt },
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
    user: { id: user.id, email: user.email, createdAt: user.createdAt },
  });
});
