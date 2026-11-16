#!/usr/bin/env node
/**
 * Recurring task cadence model — live HTTP + SQL matrix.
 *
 * ORCHESTRATOR-ONLY. Builders write this file and never run it. It expects:
 *   - the dev server on http://127.0.0.1:4300 (or BASE_URL),
 *   - the schema pushed AND server/src/db/sql/2026-11-07-recurring-schedule-parts.sql
 *     applied (at_minutes / day_of_month / month_of_year exist),
 *   - the live postgres from the repo-root .env.
 *
 *   node server/test/recurring-schedule.test.mjs
 *
 * Everything it creates is prefixed rec-test-<ts> and removed in teardown:
 * templates, occurrence cards, the board (cascades statuses/views) and the
 * throwaway user + session.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");

function databaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const env = readFileSync(path.join(repoRoot, ".env"), "utf8");
  const line = env.split("\n").find((l) => l.startsWith("DATABASE_URL="));
  if (!line) throw new Error("DATABASE_URL not found in .env");
  return line.slice("DATABASE_URL=".length).trim();
}

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:4300";
const sql = postgres(databaseUrl(), { max: 4 });
const TAG = `rec-test-${Date.now()}`;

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

async function call(method, url, { cookie, body } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = `crescent_sid=${cookie}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${BASE}${url}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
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

/** HKT parts of an instant, computed with the same +08:00 constant. */
const HKT_OFFSET_MS = 480 * 60_000;
function hktParts(value) {
  const d = new Date(new Date(value).getTime() + HKT_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    weekday: d.getUTCDay(),
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
  };
}

const cleanup = { userId: null, sessionToken: null, boardId: null };

async function main() {
  const health = await call("GET", "/health");
  eq("server is up (GET /health 200)", health.status, 200);
  if (health.status !== 200) throw new Error("server not reachable");

  // --- fixture: throwaway owner + session + board (SQL / API) --------------
  const userId = randomUUID();
  const sessionToken = `${TAG}-session-${randomUUID()}`;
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

  const boardRes = await call("POST", "/api/user/boards", { cookie, body: { name: TAG } });
  eq("POST /boards -> 201", boardRes.status, 201);
  const board = boardRes.body?.board;
  if (!board?.id) throw new Error(`board fixture failed: ${JSON.stringify(boardRes.body)}`);
  cleanup.boardId = board.id;
  const column = board.statuses?.[0]?.key ?? "inbox";

  // --- 1. every rule stores and echoes its parts ---------------------------
  const untilDay = "2027-12-31";
  const cases = [
    {
      label: "daily 07:30",
      body: { rule: "daily", interval: 1, atMinutes: 450 },
      expect: { atMinutes: 450, dayOfMonth: null, monthOfYear: null, weekday: null },
    },
    {
      label: "daily every 2 days 23:59",
      body: { rule: "daily", interval: 2, atMinutes: 1439 },
      expect: { atMinutes: 1439, dayOfMonth: null, monthOfYear: null, weekday: null },
    },
    {
      label: "weekly Tuesday 09:00",
      body: { rule: "weekly", interval: 1, weekday: 2, atMinutes: 540 },
      expect: { atMinutes: 540, weekday: 2, dayOfMonth: null, monthOfYear: null },
    },
    {
      label: "monthly 15th 09:00",
      body: { rule: "monthly", interval: 3, dayOfMonth: 15, atMinutes: 540 },
      expect: { atMinutes: 540, dayOfMonth: 15, monthOfYear: null, weekday: null },
    },
    {
      label: "monthly 31st 00:00",
      body: { rule: "monthly", interval: 1, dayOfMonth: 31, atMinutes: 0 },
      expect: { atMinutes: 0, dayOfMonth: 31, monthOfYear: null, weekday: null },
    },
    {
      label: "monthly-weekday 2nd Tuesday",
      body: { rule: "monthly-weekday", interval: 1, weekday: 2, occurrence: 2, atMinutes: 540 },
      expect: { atMinutes: 540, weekday: 2, dayOfMonth: null, monthOfYear: null },
    },
    {
      label: "monthly-weekday last Friday",
      body: { rule: "monthly-weekday", interval: 2, weekday: 5, occurrence: -1, atMinutes: 540 },
      expect: { atMinutes: 540, weekday: 5, dayOfMonth: null, monthOfYear: null },
    },
    {
      label: "yearly 15 December",
      body: { rule: "yearly", interval: 1, monthOfYear: 12, dayOfMonth: 15, atMinutes: 540 },
      expect: { atMinutes: 540, monthOfYear: 12, dayOfMonth: 15, weekday: null },
    },
    {
      label: "yearly 29 February",
      body: { rule: "yearly", interval: 2, monthOfYear: 2, dayOfMonth: 29, atMinutes: 450 },
      expect: { atMinutes: 450, monthOfYear: 2, dayOfMonth: 29, weekday: null },
    },
  ];

  const created = [];
  for (const item of cases) {
    const res = await call("POST", "/api/user/recurring-tasks", {
      cookie,
      body: {
        boardId: board.id,
        title: `${TAG} ${item.label}`,
        column,
        rule: item.body.rule,
        interval: item.body.interval,
        weekday: item.body.weekday ?? null,
        occurrence: item.body.occurrence ?? null,
        dayOfMonth: item.body.dayOfMonth ?? null,
        monthOfYear: item.body.monthOfYear ?? null,
        atMinutes: item.body.atMinutes,
        until: null,
      },
    });
    eq(`POST ${item.label} -> 201`, res.status, 201);
    const task = res.body?.task;
    if (!task) {
      check(`POST ${item.label} returned a task`, false, res.body);
      continue;
    }
    created.push(task);

    eq(`  ${item.label}: atMinutes echo`, task.atMinutes, item.expect.atMinutes);
    eq(`  ${item.label}: dayOfMonth echo`, task.dayOfMonth, item.expect.dayOfMonth);
    eq(`  ${item.label}: monthOfYear echo`, task.monthOfYear, item.expect.monthOfYear);
    eq(`  ${item.label}: weekday echo`, task.weekday, item.expect.weekday);
    eq(`  ${item.label}: nextAt equals startsAt on create`, task.nextAt, task.startsAt);

    const parts = hktParts(task.nextAt);
    eq(`  ${item.label}: nextAt clock is the picked HKT clock`, parts.minutes, item.expect.atMinutes);
    if (item.expect.weekday !== null && item.body.rule === "weekly") {
      eq(`  ${item.label}: nextAt weekday`, parts.weekday, item.expect.weekday);
    }
    if (item.body.rule === "monthly") {
      // The engine clamps to the last day of a shorter month, so the expected
      // day is min(rule day, days in the month the occurrence actually lands in).
      const lastDay = new Date(Date.UTC(parts.year, parts.month, 0)).getUTCDate();
      eq(
        `  ${item.label}: nextAt day (clamped when the month is short)`,
        parts.day,
        Math.min(item.expect.dayOfMonth, lastDay)
      );
    }
    if (item.body.rule === "yearly") {
      eq(`  ${item.label}: nextAt month`, parts.month, item.expect.monthOfYear);
      const lastDay = new Date(Date.UTC(parts.year, parts.month, 0)).getUTCDate();
      eq(
        `  ${item.label}: nextAt day (clamped for 29 Feb)`,
        parts.day,
        Math.min(item.expect.dayOfMonth, lastDay)
      );
    }
  }

  // --- 2. round trip: GET then PATCH then GET ------------------------------
  const first = created[0];
  const list = await call("GET", `/api/user/recurring-tasks?boardId=${board.id}`, { cookie });
  eq("GET templates -> 200", list.status, 200);
  const found = (list.body?.tasks ?? []).find((t) => t.id === first.id);
  check("GET echoes atMinutes/dayOfMonth/monthOfYear", Boolean(found), found);
  if (found) {
    eq("  GET atMinutes", found.atMinutes, first.atMinutes);
    eq("  GET dayOfMonth", found.dayOfMonth, first.dayOfMonth);
    eq("  GET monthOfYear", found.monthOfYear, first.monthOfYear);
  }

  const patched = await call("PATCH", `/api/user/recurring-tasks/${first.id}`, {
    cookie,
    body: {
      rule: "monthly",
      interval: 2,
      dayOfMonth: 28,
      atMinutes: 1110,
      weekday: null,
      occurrence: null,
      monthOfYear: null,
    },
  });
  eq("PATCH schedule -> 200", patched.status, 200);
  eq("  PATCH atMinutes echo", patched.body?.task?.atMinutes, 1110);
  eq("  PATCH dayOfMonth echo", patched.body?.task?.dayOfMonth, 28);
  eq("  PATCH monthOfYear echo", patched.body?.task?.monthOfYear, null);
  eq("  PATCH interval echo", patched.body?.task?.interval, 2);
  eq(
    "  PATCH nextAt clock follows the new time",
    hktParts(patched.body?.task?.nextAt).minutes,
    1110
  );
  eq("  PATCH nextAt day follows the new day", hktParts(patched.body?.task?.nextAt).day, 28);

  // Ends round trip (exact end-of-HKT-day instant).
  const ended = await call("PATCH", `/api/user/recurring-tasks/${first.id}`, {
    cookie,
    body: { until: `${untilDay}T23:59:59.999+08:00` },
  });
  eq("PATCH until -> 200", ended.status, 200);
  eq(
    "  until echoes the exact instant",
    new Date(ended.body?.task?.until).toISOString(),
    new Date(`${untilDay}T23:59:59.999+08:00`).toISOString()
  );

  // --- 3. no double fire, no skip -----------------------------------------
  // created[1] is "daily every 2 days"; its period is 48h.
  const sweepTarget = created[1];
  const periodMs = 24 * 60 * 60 * 1000 * sweepTarget.interval;
  const sweptTag = `${TAG}-swept`;
  // A KNOWN stale instant (not now()) makes the expected next_at arithmetic
  // deterministic even if the background 60s sweep wins the race. The engine
  // re-applies the rule's HKT clock on every advance, so the stale instant must
  // already sit ON that clock: anchor it to yesterday at the template's own
  // atMinutes (23:59 here). One advance is then exactly one period.
  const nowHkt = hktParts(new Date());
  const staleAt = new Date(
    Date.UTC(nowHkt.year, nowHkt.month - 1, nowHkt.day - 1, 0, sweepTarget.atMinutes) -
      HKT_OFFSET_MS
  );
  await sql`
    UPDATE recurring_tasks
       SET next_at = ${staleAt},
           paused = false,
           until = NULL,
           tags = ARRAY[${sweptTag}]::text[]
     WHERE id = ${sweepTarget.id}
  `;
  const run1 = await call("POST", "/api/user/recurring-tasks/run", { cookie });
  eq("manual materialiser -> 200", run1.status, 200);
  const cards1 = await sql`
    SELECT id, occurrence_at FROM cards WHERE recurring_id = ${sweepTarget.id}
  `;
  eq("exactly one occurrence card exists", cards1.length, 1);
  if (cards1.length === 1) {
    eq(
      "the occurrence card is stamped with the due instant",
      new Date(cards1[0].occurrence_at).toISOString(),
      staleAt.toISOString()
    );
  }
  const after = await sql`SELECT next_at FROM recurring_tasks WHERE id = ${sweepTarget.id}`;
  check(
    "next_at advanced into the future",
    new Date(after[0].next_at).getTime() > Date.now(),
    after[0]
  );
  eq(
    "next_at advanced by exactly one period from the stale instant",
    new Date(after[0].next_at).getTime() - staleAt.getTime(),
    periodMs
  );
  const run2 = await call("POST", "/api/user/recurring-tasks/run", { cookie });
  eq("second manual run -> 200", run2.status, 200);
  const cards2 = await sql`
    SELECT count(*)::int AS n FROM cards WHERE recurring_id = ${sweepTarget.id}
  `;
  eq("second run creates zero extra cards", cards2[0].n, 1);

  // --- 4. tag vocabulary + caps -------------------------------------------
  const tags = await call("GET", `/api/user/boards/${board.id}/tags`, { cookie });
  eq("GET /boards/:id/tags -> 200", tags.status, 200);
  check(
    "tag vocabulary includes the tag the swept card carries",
    (tags.body?.tags ?? []).includes(sweptTag),
    tags.body
  );

  const manyTags = Array.from({ length: 31 }, (_, i) => `${TAG}-tag-${i}`);
  const capRes = await call("POST", "/api/user/recurring-tasks", {
    cookie,
    body: {
      boardId: board.id,
      title: `${TAG} tag cap`,
      column,
      rule: "daily",
      interval: 1,
      atMinutes: 540,
      tags: manyTags,
    },
  });
  eq("POST with 31 tags -> 201", capRes.status, 201);
  eq("  response carries 30 tags", capRes.body?.task?.tags?.length, 30);
  eq(
    "  the 30 tags are distinct",
    new Set((capRes.body?.task?.tags ?? []).map((t) => t.toLowerCase())).size,
    30
  );
  if (capRes.body?.task?.id) created.push(capRes.body.task);

  const longTag = "x".repeat(41);
  const longRes = await call("POST", "/api/user/recurring-tasks", {
    cookie,
    body: {
      boardId: board.id,
      title: `${TAG} long tag`,
      column,
      rule: "daily",
      interval: 1,
      atMinutes: 540,
      tags: [`${longTag}-keep`],
    },
  });
  eq("POST with a 41+ character tag -> 201", longRes.status, 201);
  eq("  server trims the tag to 40 characters", longRes.body?.task?.tags?.[0]?.length, 40);
  if (longRes.body?.task?.id) created.push(longRes.body.task);
}

async function tearDown() {
  if (cleanup.boardId) {
    try {
      await sql`DELETE FROM cards WHERE board_id = ${cleanup.boardId}`;
      await sql`DELETE FROM recurring_tasks WHERE board_id = ${cleanup.boardId}`;
      await sql`DELETE FROM boards WHERE id = ${cleanup.boardId}`;
    } catch (err) {
      console.log(`cleanup board: ${err.message}`);
    }
  }
  if (cleanup.userId) {
    await sql`DELETE FROM activity_log WHERE user_id = ${cleanup.userId}`;
    await sql`DELETE FROM sessions WHERE user_id = ${cleanup.userId}`;
    await sql`DELETE FROM users WHERE id = ${cleanup.userId}`;
  }
  const leftoverTemplates = await sql`
    SELECT count(*)::int AS n FROM recurring_tasks WHERE title LIKE ${`${TAG}%`}
  `;
  const leftoverCards = await sql`
    SELECT count(*)::int AS n FROM cards WHERE title LIKE ${`${TAG}%`}
  `;
  const leftoverUsers = await sql`
    SELECT count(*)::int AS n FROM users WHERE email LIKE ${`${TAG}%`}
  `;
  eq("cleanup removed every fixture template", leftoverTemplates[0].n, 0);
  eq("cleanup removed every fixture card", leftoverCards[0].n, 0);
  eq("cleanup removed the fixture user", leftoverUsers[0].n, 0);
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
