import type { MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { sessions, users } from "../db/schema.js";
import { config } from "../config.js";
import type { AppEnv } from "../lib/types.js";

export const SESSION_COOKIE = "crescent_sid";

export function setSessionCookie(
  c: { header: (k: string, v: string, opts?: { append?: boolean }) => void },
  token: string,
  expiresAt: Date
): void {
  setCookie(c as never, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    expires: expiresAt,
  });
}

export function clearSessionCookie(
  c: { header: (k: string, v: string, opts?: { append?: boolean }) => void }
): void {
  deleteCookie(c as never, SESSION_COOKIE, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    maxAge: 0,
  });
}

export const requireUserSession: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) {
    return c.json(
      { error: "authentication_required", message: "Log in to access this endpoint." },
      401
    );
  }

  const sessionRows = await db.select().from(sessions).where(eq(sessions.token, token));
  const session = sessionRows[0];
  if (!session) {
    return c.json({ error: "invalid_session", message: "Session not found. Log in again." }, 401);
  }
  if (session.expiresAt.getTime() < Date.now()) {
    await db.delete(sessions).where(eq(sessions.token, token));
    return c.json({ error: "session_expired", message: "Session expired. Log in again." }, 401);
  }

  const userRows = await db.select().from(users).where(eq(users.id, session.userId));
  const user = userRows[0];
  if (!user) {
    await db.delete(sessions).where(eq(sessions.token, token));
    return c.json({ error: "invalid_session", message: "Session owner no longer exists." }, 401);
  }

  c.set("user", user);
  c.set("sessionToken", token);
  await next();
};

export function sessionExpiryDate(): Date {
  return new Date(Date.now() + config.sessionTtlDays * 24 * 60 * 60 * 1000);
}
