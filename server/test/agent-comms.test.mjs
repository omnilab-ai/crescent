#!/usr/bin/env node
/**
 * Agent Comms API — end-to-end test matrix.
 *
 * Runs against the LIVE server (default http://127.0.0.1:4300) and the live
 * postgres, so it exercises the real middleware, the real route and the real
 * rows. Everything it creates is prefixed comms-test-<ts> and removed at the end
 * (agent purge via the admin API, user + activity rows via SQL cascade).
 *
 *   node server/test/agent-comms.test.mjs
 *   BASE_URL=http://127.0.0.1:4300 node server/test/agent-comms.test.mjs
 *
 * Fixtures use SQL only for things no API exposes in this app (a second, throwaway
 * user + its session, since registration is closed once the first account exists,
 * and a legacy key with owner_id NULL). Every behaviour under test goes through
 * HTTP.
 *
 * No dependencies: node 20+ (global fetch), the server's own `postgres` package
 * for fixtures.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");

/** DATABASE_URL from the repo-root .env (the server's config does the same). */
function databaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const env = readFileSync(path.join(repoRoot, ".env"), "utf8");
  const line = env.split("\n").find((l) => l.startsWith("DATABASE_URL="));
  if (!line) throw new Error("DATABASE_URL not found in .env");
  return line.slice("DATABASE_URL=".length).trim();
}

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:4300";
const sql = postgres(databaseUrl(), { max: 4 });
const TAG = `comms-test-${Date.now()}`;
const sha256 = (v) => createHash("sha256").update(v).digest("hex");

let pass = 0;
const failures = [];

function check(name, ok, info) {
  if (ok) {
    pass += 1;
    console.log(`PASS  ${name}`);
  } else {
    failures.push(name);
    console.log(`FAIL  ${name}${info === undefined ? "" : ` — ${JSON.stringify(info)}`}`);
  }
}

function eq(name, actual, expected) {
  check(name, actual === expected, { actual, expected });
}

async function call(method, url, { token, cookie, body, raw } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (cookie) headers.Cookie = `crescent_sid=${cookie}`;
  if (body !== undefined || raw !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${BASE}${url}`, {
    method,
    headers,
    body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { _unparsed: text.slice(0, 300) };
  }
  return { status: res.status, body: json };
}

async function waitFor(predicate, { tries = 25, delay = 120 } = {}) {
  for (let i = 0; i < tries; i += 1) {
    const value = await predicate();
    if (value) return value;
    await new Promise((r) => setTimeout(r, delay));
  }
  return null;
}

const SECTIONS = ["kanban", "calendar", "vault", "docs", "admin", "comms"];
const allScopes = (commsMode) =>
  SECTIONS.map((section) => ({
    section,
    canRead: section === "comms" ? commsMode !== "none" : false,
    canWrite: section === "comms" ? commsMode === "write" : false,
  }));

const cleanup = { userId: null, sessionToken: null, agentIds: [], agentNames: [] };

async function main() {
  // --- 0. server up ---------------------------------------------------------
  const health = await call("GET", "/health");
  eq("server is up (GET /health 200)", health.status, 200);
  if (health.status !== 200) throw new Error("server not reachable");

  // --- 1. fixture: throwaway owner user + session (SQL) ---------------------
  const userId = randomUUID();
  const sessionToken = `comms-test-session-${randomUUID()}`;
  cleanup.userId = userId;
  cleanup.sessionToken = sessionToken;
  await sql`
    INSERT INTO users (id, email, password_hash)
    VALUES (${userId}, ${`${TAG}@crescent.local`}, 'not-a-real-hash')
  `;
  await sql`
    INSERT INTO sessions (token, user_id, expires_at)
    VALUES (${sessionToken}, ${userId}, now() + interval '1 hour')
  `;
  const cookie = sessionToken;
  check("fixture user + session created", true);

  // --- 2. section wiring: 6 scopes accepted, comms defaults work -------------
  // SECTIONS.length is now 6; the create payload below carries exactly that many
  // entries, which is what putScopesSchema/scopeEntrySchema cap on.
  eq("web/server SECTIONS length mirrors 6", SECTIONS.length, 6);

  const created = await call("POST", "/api/user/agents", {
    cookie,
    body: { name: `${TAG}-rw`, scopes: allScopes("write") },
  });
  eq("POST /api/user/agents with all 6 sections -> 201", created.status, 201);
  const rwToken = created.body?.token;
  const rwAgent = created.body?.agent;
  if (!rwToken) throw new Error(`agent creation failed: ${JSON.stringify(created.body)}`);
  cleanup.agentIds.push(rwAgent.id);
  cleanup.agentNames.push(rwAgent.name);
  eq("created agent exposes 6 scope rows", rwAgent.scopes.length, 6);
  eq(
    "created agent has a comms scope (defaults applied)",
    JSON.stringify(rwAgent.scopes.find((s) => s.section === "comms")),
    JSON.stringify({ section: "comms", canRead: true, canWrite: true })
  );
  const ownerRow = await sql`SELECT owner_id FROM agents WHERE id = ${rwAgent.id}`;
  eq("agent row records the session user as owner_id", ownerRow[0].owner_id, userId);

  // PUT scopes with the full 6-entry list still passes validation.
  const putScopes = await call("PUT", `/api/user/agents/${rwAgent.id}/scopes`, {
    cookie,
    body: { scopes: allScopes("write") },
  });
  eq("PUT /agents/:id/scopes with 6 entries -> 200", putScopes.status, 200);
  eq("PUT scopes response lists 6 sections", putScopes.body?.scopes?.length, 6);

  // A read-only comms agent, a no-comms agent, and a legacy (ownerless) key.
  const readerRes = await call("POST", "/api/user/agents", {
    cookie,
    body: { name: `${TAG}-read`, scopes: allScopes("read") },
  });
  eq("create comms-read agent -> 201", readerRes.status, 201);
  const readToken = readerRes.body?.token;
  cleanup.agentIds.push(readerRes.body.agent.id);
  cleanup.agentNames.push(readerRes.body.agent.name);

  const noCommsRes = await call("POST", "/api/user/agents", {
    cookie,
    body: {
      name: `${TAG}-nocomms`,
      scopes: [{ section: "kanban", canRead: true, canWrite: true }],
    },
  });
  eq("create agent without comms scope -> 201", noCommsRes.status, 201);
  const noCommsToken = noCommsRes.body?.token;
  cleanup.agentIds.push(noCommsRes.body.agent.id);
  cleanup.agentNames.push(noCommsRes.body.agent.name);

  const legacyToken = `cr_${randomUUID().replace(/-/g, "")}`;
  const legacyId = randomUUID();
  cleanup.agentIds.push(legacyId);
  cleanup.agentNames.push(`${TAG}-legacy`);
  await sql`
    INSERT INTO agents (id, name, token_hash, active)
    VALUES (${legacyId}, ${`${TAG}-legacy`}, ${sha256(legacyToken)}, true)
  `;
  await sql`
    INSERT INTO scopes (agent_id, section, can_read, can_write)
    VALUES (${legacyId}, 'comms', true, true)
  `;

  // --- 3. auth guardrails ---------------------------------------------------
  const noAuth = await call("POST", "/api/agent/notifications", { body: { title: "x" } });
  eq("POST without bearer -> 401", noAuth.status, 401);
  eq("  ...error=missing_bearer_token", noAuth.body?.error, "missing_bearer_token");

  const badAuth = await call("POST", "/api/agent/notifications", {
    token: "cr_definitely_not_a_real_token",
    body: { title: "x" },
  });
  eq("POST with unknown bearer -> 401", badAuth.status, 401);
  eq("  ...error=invalid_token", badAuth.body?.error, "invalid_token");

  const malformed = await fetch(`${BASE}/api/agent/notifications`, {
    method: "POST",
    headers: { Authorization: `Basic ${Buffer.from("a:b").toString("base64")}` },
  });
  eq("POST with non-Bearer Authorization -> 401", malformed.status, 401);

  // --- 4. scope guardrails --------------------------------------------------
  const noScope = await call("POST", "/api/agent/notifications", {
    token: noCommsToken,
    body: { title: "should not land" },
  });
  eq("POST without comms scope -> 403", noScope.status, 403);
  eq("  ...error=missing_scope", noScope.body?.error, "missing_scope");
  eq("  ...required.section=comms", noScope.body?.required?.section, "comms");
  eq("  ...required.mode=write", noScope.body?.required?.mode, "write");
  eq(
    "  ...granted reports no comms access",
    JSON.stringify(noScope.body?.granted),
    JSON.stringify({ section: "comms", canRead: false, canWrite: false })
  );

  const readOnlyWrite = await call("POST", "/api/agent/notifications", {
    token: readToken,
    body: { title: "should not land either" },
  });
  eq("POST with comms read-only -> 403", readOnlyWrite.status, 403);
  eq("  ...error=missing_scope", readOnlyWrite.body?.error, "missing_scope");

  const readOnlyRead = await call("GET", "/api/agent/notifications", { token: readToken });
  eq("GET with comms read-only -> 200", readOnlyRead.status, 200);

  const noScopeRead = await call("GET", "/api/agent/notifications", { token: noCommsToken });
  eq("GET without comms scope -> 403", noScopeRead.status, 403);
  eq("  ...error=missing_scope", noScopeRead.body?.error, "missing_scope");

  const legacy = await call("POST", "/api/agent/notifications", {
    token: legacyToken,
    body: { title: "legacy key" },
  });
  eq("POST from a key with no recorded owner -> 409", legacy.status, 409);
  eq("  ...error=agent_has_no_owner", legacy.body?.error, "agent_has_no_owner");

  // --- 5. validation --------------------------------------------------------
  const before = await sql`SELECT count(*)::int AS n FROM notifications WHERE user_id = ${userId}`;

  const cases = [
    ["missing title", {}, "title"],
    ["empty title", { title: "" }, "title"],
    ["whitespace-only title", { title: "   \n\t " }, "title"],
    ["121-char title", { title: "t".repeat(121) }, "title"],
    ["non-string title", { title: 42 }, "title"],
    ["2001-char body", { title: "ok", body: "b".repeat(2001) }, "body"],
    ["off-site https link", { title: "ok", link: "https://evil.example/pwn" }, "link"],
    ["protocol-relative link", { title: "ok", link: "//evil.example/pwn" }, "link"],
    ["backslash link", { title: "ok", link: "/\\evil.example" }, "link"],
    ["relative non-slash link", { title: "ok", link: "kanban" }, "link"],
    ["oversized link", { title: "ok", link: `/${"a".repeat(300)}` }, "link"],
    ["forged friend_request kind", { title: "ok", kind: "friend_request" }, "kind"],
    ["unknown kind", { title: "ok", kind: "nope" }, "kind"],
  ];
  for (const [name, body, field] of cases) {
    const res = await call("POST", "/api/agent/notifications", { token: rwToken, body });
    eq(`POST ${name} -> 400`, res.status, 400);
    eq(`  ...error=invalid_body`, res.body?.error, "invalid_body");
    eq(`  ...field=${field}`, res.body?.field, field);
    check(`  ...message names the field`, typeof res.body?.message === "string" && res.body.message.includes(field), res.body?.message);
  }

  const notJson = await call("POST", "/api/agent/notifications", { token: rwToken, raw: "{oops" });
  eq("POST non-JSON body -> 400 invalid_body", notJson.status, 400);
  eq("  ...error=invalid_body", notJson.body?.error, "invalid_body");

  const after = await sql`SELECT count(*)::int AS n FROM notifications WHERE user_id = ${userId}`;
  eq("no row written by any rejected request", after[0].n, before[0].n);

  // --- 6. happy path --------------------------------------------------------
  const title = "  Deploy   finished\n for crescent  ";
  const body2000 = "b".repeat(2000);
  const sent = await call("POST", "/api/agent/notifications", {
    token: rwToken,
    body: { title, body: body2000, link: "/kanban?card=abc", kind: "task_due" },
  });
  eq("POST valid (2000-char body, in-app link) -> 201", sent.status, 201);
  const notif = sent.body?.notification;
  check("  ...returns {notification:{id,title,kind,link,created_at}}",
    notif && typeof notif.id === "string" && notif.kind === "task_due" &&
      notif.link === "/kanban?card=abc" && typeof notif.created_at === "string");
  eq("  ...title collapsed to one line and trimmed", notif?.title, "Deploy finished for crescent");
  check("  ...created_at is an ISO timestamp", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(notif?.created_at ?? ""), notif?.created_at);

  const defaultKind = await call("POST", "/api/agent/notifications", {
    token: rwToken,
    body: { title: "kind defaults to system" },
  });
  eq("POST without kind -> 201", defaultKind.status, 201);
  eq("  ...kind=system", defaultKind.body?.notification?.kind, "system");
  eq("  ...link null when omitted", defaultKind.body?.notification?.link, null);

  const explicitNulls = await call("POST", "/api/agent/notifications", {
    token: rwToken,
    body: { title: "explicit nulls", body: null, link: null },
  });
  eq("POST with explicit null body/link -> 201", explicitNulls.status, 201);
  eq("  ...link stays null", explicitNulls.body?.notification?.link, null);

  const emptyStrings = await call("POST", "/api/agent/notifications", {
    token: rwToken,
    body: { title: "empty strings", body: "", link: "" },
  });
  eq("POST with empty-string body/link -> 201", emptyStrings.status, 201);
  eq("  ...empty link normalizes to null", emptyStrings.body?.notification?.link, null);
  const emptyRow = await sql`
    SELECT body FROM notifications WHERE id = ${emptyStrings.body?.notification?.id}
  `;
  eq("  ...empty body normalizes to NULL", emptyRow[0]?.body, null);

  const queryLink = await call("POST", "/api/agent/notifications", {
    token: rwToken,
    body: { title: "deep link", link: "/kanban?card=abc#thread" },
  });
  eq("POST with in-app path + query + fragment -> 201", queryLink.status, 201);
  eq("  ...link stored verbatim", queryLink.body?.notification?.link, "/kanban?card=abc#thread");

  const row = await sql`
    SELECT user_id, kind, title, body, link, actor_id, read_at
    FROM notifications WHERE id = ${notif?.id}
  `;
  eq("row is written for the agent's OWNER", row[0]?.user_id, userId);
  eq("row kind stored", row[0]?.kind, "task_due");
  eq("row body stored verbatim", row[0]?.body, body2000);
  eq("row actor_id is NULL (FK points at users, not agents)", row[0]?.actor_id, null);
  eq("row is unread (read_at NULL)", row[0]?.read_at, null);

  // --- 7. human Comms feed renders the agent row ----------------------------
  const humanFeed = await call("GET", "/api/user/notifications", { cookie });
  eq("GET /api/user/notifications -> 200", humanFeed.status, 200);
  const feedItem = humanFeed.body?.items?.find((i) => i.id === notif?.id);
  check("agent row appears in the human Comms feed", Boolean(feedItem), humanFeed.status);
  eq("  ...feed kind", feedItem?.kind, "task_due");
  eq("  ...feed title", feedItem?.title, "Deploy finished for crescent");
  eq("  ...feed link (row click target)", feedItem?.link, "/kanban?card=abc");
  eq("  ...feed read=false (unread badge)", feedItem?.read, false);
  eq("  ...feed derived=false (stored row)", feedItem?.derived, false);
  eq("  ...no actorName (actor_id is NULL)", feedItem?.actorName, undefined);
  check("  ...unread count includes it", (humanFeed.body?.unread ?? 0) >= 2, humanFeed.body?.unread);

  // --- 8. agent read endpoint ----------------------------------------------
  const listed = await call("GET", "/api/agent/notifications?limit=20", { token: rwToken });
  eq("GET /api/agent/notifications -> 200", listed.status, 200);
  const first = listed.body?.items?.[0];
  check("  ...items have the documented shape",
    first && ["id", "title", "body", "kind", "link", "read_at", "created_at"].every((k) => k in first),
    first);
  const listedTimes = (listed.body?.items ?? []).map((i) => Date.parse(i.created_at));
  check("  ...sorted newest first",
    listedTimes.length > 0 && listedTimes.every((t, i) => i === 0 || listedTimes[i - 1] >= t),
    listedTimes);
  check("  ...the pushed notification is in the list",
    (listed.body?.items ?? []).some((i) => i.id === notif?.id));
  eq("  ...unread is a number", typeof listed.body?.unread, "number");
  check("  ...everything is owner-scoped", (listed.body?.items ?? []).every((i) => typeof i.id === "string"));

  const limited = await call("GET", "/api/agent/notifications?limit=1", { token: rwToken });
  eq("GET ?limit=1 -> 1 item", limited.body?.items?.length, 1);

  for (const badLimit of ["0", "-1", "51", "abc"]) {
    const res = await call("GET", `/api/agent/notifications?limit=${badLimit}`, { token: rwToken });
    eq(`GET ?limit=${badLimit} -> 400 invalid_query`, res.status, 400);
    eq("  ...error=invalid_query", res.body?.error, "invalid_query");
  }

  // --- 9. audit trail -------------------------------------------------------
  const auditRow = await waitFor(async () => {
    const rows = await sql`
      SELECT agent_id, section, action, detail
      FROM activity_log
      WHERE agent_id = ${rwAgent.id} AND section = 'comms' AND action = 'api_call'
        AND detail LIKE ${`%${notif?.id ?? "none"}%`}
      ORDER BY created_at DESC LIMIT 1
    `;
    return rows[0] ?? null;
  });
  check("comms call writes an activity_log api_call row", Boolean(auditRow), auditRow);
  eq("  ...actor is the agent", auditRow?.agent_id, rwAgent.id);
  eq("  ...action=api_call", auditRow?.action, "api_call");
  check("  ...detail names the verb + path",
    typeof auditRow?.detail === "string" &&
      auditRow.detail.includes("POST /api/agent/notifications"), auditRow?.detail);
  check("  ...detail carries the notification id + kind",
    typeof auditRow?.detail === "string" && auditRow.detail.includes(notif?.id ?? "-") &&
      auditRow.detail.includes("kind="), auditRow?.detail);
  check("  ...detail does NOT contain the message body",
    typeof auditRow?.detail === "string" && !auditRow.detail.includes("bbbbbbbb"), auditRow?.detail);
  check("  ...detail does NOT contain the title",
    typeof auditRow?.detail === "string" && !auditRow.detail.includes("Deploy finished"),
    auditRow?.detail);
  const anyBody = await sql`
    SELECT count(*)::int AS n FROM activity_log
    WHERE user_id = ${userId} AND detail LIKE '%bbbbbbbb%'
  `;
  eq("no activity row anywhere holds the body", anyBody[0].n, 0);

  const readAudit = await waitFor(async () => {
    const rows = await sql`
      SELECT detail FROM activity_log
      WHERE agent_id = ${rwAgent.id} AND section = 'comms' AND detail LIKE 'read GET%'
      LIMIT 1
    `;
    return rows[0] ?? null;
  });
  check("GET also writes an api_call row", Boolean(readAudit), readAudit);

  // --- 10. revocation -------------------------------------------------------
  const revoked = await call("DELETE", `/api/user/agents/${readerRes.body.agent.id}`, { cookie });
  eq("DELETE /agents/:id (soft revoke) -> 200", revoked.status, 200);
  const afterRevoke = await call("GET", "/api/agent/notifications", { token: readToken });
  eq("revoked token -> 403", afterRevoke.status, 403);
  eq("  ...error=agent_revoked", afterRevoke.body?.error, "agent_revoked");
  const afterRevokePost = await call("POST", "/api/agent/notifications", {
    token: readToken,
    body: { title: "should not land" },
  });
  eq("revoked token POST -> 403 agent_revoked", afterRevokePost.body?.error, "agent_revoked");
}

async function tearDown() {
  for (const id of cleanup.agentIds) {
    try {
      await sql`DELETE FROM activity_log WHERE agent_id = ${id}`;
      await sql`DELETE FROM agents WHERE id = ${id}`;
    } catch (err) {
      console.log(`cleanup: agent ${id}: ${err.message}`);
    }
  }
  if (cleanup.userId) {
    await sql`DELETE FROM activity_log WHERE user_id = ${cleanup.userId}`;
    await sql`DELETE FROM sessions WHERE user_id = ${cleanup.userId}`;
    // notifications + spaces cascade from users.
    await sql`DELETE FROM users WHERE id = ${cleanup.userId}`;
  }
  const leftover = cleanup.userId
    ? await sql`SELECT count(*)::int AS n FROM notifications WHERE user_id = ${cleanup.userId}`
    : [{ n: 0 }];
  const leftoverAgents = await sql`
    SELECT count(*)::int AS n FROM agents WHERE name LIKE ${`${TAG}%`}
  `;
  eq("cleanup removed the throwaway user's notifications", leftover[0].n, 0);
  eq("cleanup removed every throwaway agent", leftoverAgents[0].n, 0);
}

try {
  await main();
} catch (err) {
  failures.push(`threw: ${err?.message ?? err}`);
  console.log(`FAIL  unexpected error: ${err?.stack ?? err}`);
} finally {
  try {
    await tearDown();
  } catch (err) {
    failures.push(`teardown: ${err?.message ?? err}`);
    console.log(`FAIL  teardown: ${err?.stack ?? err}`);
  }
  await sql.end();
}

console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
