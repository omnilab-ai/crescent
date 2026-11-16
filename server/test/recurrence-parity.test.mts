#!/usr/bin/env node
/**
 * Recurrence engine parity: the server's lib/recurrence.ts and the web mirror
 * in web/src/lib/recurringTasks.ts must return the SAME instants for the same
 * rule parts. The popup's readout promises `next_at`, so this is load-bearing.
 *
 * Pure functions only. No database, no HTTP, no server process:
 *
 *   cd server && npx tsx test/recurrence-parity.test.mts
 *
 * Exit code 0 = every case matched and every named behaviour held.
 */
import {
  SCHEDULE_OFFSET_MINUTES as SERVER_OFFSET_MINUTES,
  firstOccurrence as serverFirst,
  isPastUntil as serverPastUntil,
  nextOccurrence as serverNext,
} from "../src/lib/recurrence.ts";
import {
  SCHEDULE_OFFSET_MINUTES as WEB_OFFSET_MINUTES,
  firstOccurrence as webFirst,
  nextOccurrence as webNext,
} from "../../web/src/lib/recurringTasks.ts";

type Rule = "daily" | "weekly" | "monthly" | "monthly-weekday" | "yearly";

type Case = {
  rule: Rule;
  interval: number;
  weekday: number | null;
  occurrence: number | null;
  dayOfMonth: number | null;
  monthOfYear: number | null;
  atMinutes: number;
};

let checks = 0;
const failures: string[] = [];

function fail(label: string, expected: unknown, actual: unknown): void {
  failures.push(`${label}\n  expected: ${String(expected)}\n  actual:   ${String(actual)}`);
}

function iso(value: Date): string {
  return value.toISOString();
}

function expectIso(label: string, expected: string, actual: Date): void {
  checks += 1;
  if (iso(actual) !== expected) fail(label, expected, iso(actual));
}

function expectSame(label: string, server: Date, web: Date): void {
  checks += 1;
  if (server.getTime() !== web.getTime()) fail(label, iso(server), iso(web));
}

/* ------------------------------------------------------------------ */
/* 1. One shared matrix through both copies of the engine              */
/* ------------------------------------------------------------------ */

const anchors = [
  "2026-01-31T01:00:00.000Z",
  "2026-02-28T23:30:00.000Z",
  "2026-11-12T00:00:00.000Z",
  "2027-12-31T16:30:00.000Z",
  "2028-02-29T01:00:00.000Z",
];

const ruleShapes: Omit<Case, "interval" | "atMinutes">[] = [
  { rule: "daily", weekday: null, occurrence: null, dayOfMonth: null, monthOfYear: null },
  { rule: "weekly", weekday: 0, occurrence: null, dayOfMonth: null, monthOfYear: null },
  { rule: "weekly", weekday: 2, occurrence: null, dayOfMonth: null, monthOfYear: null },
  { rule: "monthly", weekday: null, occurrence: null, dayOfMonth: 1, monthOfYear: null },
  { rule: "monthly", weekday: null, occurrence: null, dayOfMonth: 15, monthOfYear: null },
  { rule: "monthly", weekday: null, occurrence: null, dayOfMonth: 29, monthOfYear: null },
  { rule: "monthly", weekday: null, occurrence: null, dayOfMonth: 30, monthOfYear: null },
  { rule: "monthly", weekday: null, occurrence: null, dayOfMonth: 31, monthOfYear: null },
  { rule: "monthly-weekday", weekday: 2, occurrence: 1, dayOfMonth: null, monthOfYear: null },
  { rule: "monthly-weekday", weekday: 2, occurrence: 2, dayOfMonth: null, monthOfYear: null },
  { rule: "monthly-weekday", weekday: 2, occurrence: 3, dayOfMonth: null, monthOfYear: null },
  { rule: "monthly-weekday", weekday: 2, occurrence: 4, dayOfMonth: null, monthOfYear: null },
  { rule: "monthly-weekday", weekday: 2, occurrence: 5, dayOfMonth: null, monthOfYear: null },
  { rule: "monthly-weekday", weekday: 5, occurrence: -1, dayOfMonth: null, monthOfYear: null },
  { rule: "yearly", weekday: null, occurrence: null, dayOfMonth: 29, monthOfYear: 2 },
  { rule: "yearly", weekday: null, occurrence: null, dayOfMonth: 15, monthOfYear: 12 },
  { rule: "yearly", weekday: null, occurrence: null, dayOfMonth: 31, monthOfYear: 1 },
];

const intervals = [1, 2, 3, 12];
const times = [0, 479, 480, 540, 1439];

for (const anchor of anchors) {
  const base = new Date(anchor);
  for (const shape of ruleShapes) {
    for (const interval of intervals) {
      for (const atMinutes of times) {
        const label =
          `${shape.rule} interval=${interval} at=${atMinutes} ` +
          `wd=${shape.weekday} occ=${shape.occurrence} ` +
          `dom=${shape.dayOfMonth} moy=${shape.monthOfYear} base=${anchor}`;

        expectSame(
          `next :: ${label}`,
          serverNext(
            base,
            shape.rule,
            interval,
            shape.weekday,
            shape.occurrence,
            shape.dayOfMonth,
            shape.monthOfYear,
            atMinutes
          ),
          webNext(
            base,
            shape.rule,
            interval,
            shape.weekday,
            shape.occurrence,
            shape.dayOfMonth,
            shape.monthOfYear,
            atMinutes
          )
        );

        expectSame(
          `first :: ${label}`,
          serverFirst(
            base,
            shape.rule,
            interval,
            shape.weekday,
            shape.occurrence,
            shape.dayOfMonth,
            shape.monthOfYear,
            atMinutes
          ),
          webFirst(
            base,
            shape.rule,
            interval,
            shape.weekday,
            shape.occurrence,
            shape.dayOfMonth,
            shape.monthOfYear,
            atMinutes
          )
        );
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* 2. The two offset constants are equal and mean +08:00               */
/* ------------------------------------------------------------------ */

checks += 1;
if (SERVER_OFFSET_MINUTES !== WEB_OFFSET_MINUTES) {
  fail("offset constants", SERVER_OFFSET_MINUTES, WEB_OFFSET_MINUTES);
}
checks += 1;
if (WEB_OFFSET_MINUTES !== 480) fail("offset is +08:00", 480, WEB_OFFSET_MINUTES);

/* ------------------------------------------------------------------ */
/* 3. The named behaviours, on the server engine                        */
/* ------------------------------------------------------------------ */

// daily at 09:00 HKT (01:00Z), created at 08:00 HKT the same day: today.
expectIso(
  "daily 09:00 created 08:00 HKT starts same day",
  "2026-11-12T01:00:00.000Z",
  serverFirst(new Date("2026-11-12T00:00:00.000Z"), "daily", 1, null, null, null, null, 540)
);

// daily at 09:00 HKT, created at 10:00 HKT: tomorrow.
expectIso(
  "daily 09:00 created 10:00 HKT starts next day",
  "2026-11-13T01:00:00.000Z",
  serverFirst(new Date("2026-11-12T02:00:00.000Z"), "daily", 1, null, null, null, null, 540)
);

// monthly on the 15th, created on the 1st: THIS month, not next.
expectIso(
  "monthly day 15 created on the 1st starts this month",
  "2026-11-15T01:00:00.000Z",
  serverFirst(new Date("2026-11-01T02:00:00.000Z"), "monthly", 1, null, null, 15, null, 540)
);

// monthly on the 31st: February clamps to 28 (2027) and 29 (2028).
expectIso(
  "monthly day 31 clamps to 28 Feb 2027",
  "2027-02-28T01:00:00.000Z",
  serverNext(new Date("2027-01-31T01:00:00.000Z"), "monthly", 1, null, null, 31, null, 540)
);
expectIso(
  "monthly day 31 clamps to 29 Feb 2028",
  "2028-02-29T01:00:00.000Z",
  serverNext(new Date("2028-01-31T01:00:00.000Z"), "monthly", 1, null, null, 31, null, 540)
);

// yearly on 29 February: clamps to 28 February in a non-leap year.
expectIso(
  "yearly 29 Feb clamps to 28 Feb 2027",
  "2027-02-28T01:00:00.000Z",
  serverNext(new Date("2026-02-28T01:00:00.000Z"), "yearly", 1, null, null, 29, 2, 540)
);

// monthly-weekday 5th Tuesday: a month without one skips to the next month.
expectIso(
  "5th Tuesday skips a four-Tuesday month",
  "2026-12-29T01:00:00.000Z",
  serverNext(new Date("2026-11-24T01:00:00.000Z"), "monthly-weekday", 1, 2, 5, null, null, 540)
);

// weekly interval 2 from a Tuesday occurrence advances exactly 14 days.
expectIso(
  "every 2 weeks on Tuesday advances 14 days",
  "2026-12-01T01:00:00.000Z",
  serverNext(new Date("2026-11-17T01:00:00.000Z"), "weekly", 2, 2, null, null, null, 540)
);

// The first weekly occurrence is the next chosen weekday, not interval-shifted.
expectIso(
  "every 2 weeks on Tuesday starts on the next Tuesday",
  "2026-11-17T01:00:00.000Z",
  serverFirst(new Date("2026-11-12T02:00:00.000Z"), "weekly", 2, 2, null, null, null, 540)
);

// `until` is an exact instant: 09:00 HKT on the end day is inside,
// 09:00 HKT the next day is outside.
checks += 1;
if (
  serverPastUntil(
    new Date("2027-12-31T01:00:00.000Z"),
    new Date("2027-12-31T23:59:59.999+08:00")
  )
) {
  fail("until includes the end day", "inside", "outside");
}
checks += 1;
if (
  !serverPastUntil(
    new Date("2028-01-01T01:00:00.000Z"),
    new Date("2027-12-31T23:59:59.999+08:00")
  )
) {
  fail("until excludes the next day", "outside", "inside");
}

/* ------------------------------------------------------------------ */

if (failures.length) {
  console.error(`recurrence parity: ${failures.length} failure(s) across ${checks} checks`);
  for (const failure of failures.slice(0, 40)) console.error(`\n- ${failure}`);
  if (failures.length > 40) console.error(`\n...and ${failures.length - 40} more`);
  process.exitCode = 1;
} else {
  console.log(`recurrence parity: OK — ${checks} checks, server and web identical`);
}
