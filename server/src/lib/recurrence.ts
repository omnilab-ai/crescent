/**
 * Recurrence arithmetic for recurring task templates.
 *
 * The rule lives on the HONG KONG calendar. The engine stays pure and
 * timezone-free at runtime by shifting every instant by a constant +08:00 and
 * reading UTC accessors, so no server locale, process timezone or database
 * setting can move a series. Asia/Hong_Kong has observed no DST since 1979.
 *
 * `firstOccurrence` is what fills a template's computed `starts_at`: the
 * earliest instant strictly after "now" that the rule can land on. It is never
 * entered by a person. `nextOccurrence` is what the materialiser calls to
 * advance `next_at` after creating a card.
 *
 * The client mirror is web/src/lib/recurringTasks.ts. A parity test asserts the
 * two produce identical instants; this file and that one own one copy each.
 */
import type { RepeatRule } from "../db/schema.js";

export const SCHEDULE_OFFSET_MINUTES = 480;
const SCHEDULE_OFFSET_MS = SCHEDULE_OFFSET_MINUTES * 60_000;

export function toRuleCalendar(value: Date): Date {
  return new Date(value.getTime() + SCHEDULE_OFFSET_MS);
}

export function fromRuleCalendar(value: Date): Date {
  return new Date(value.getTime() - SCHEDULE_OFFSET_MS);
}

export function addDays(base: Date, days: number): Date {
  const next = new Date(base.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

export function daysInUtcMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

/** Put the rule's clock (minutes after 00:00 HKT) on a rule-calendar date. */
export function setRuleClock(base: Date, atMinutes: number): Date {
  const next = new Date(base.getTime());
  next.setUTCHours(Math.floor(atMinutes / 60), atMinutes % 60, 0, 0);
  return next;
}

/** The Nth (occurrence 1..5, or -1 = last) rule-calendar weekday of a month, or null. */
export function nthWeekdayOfMonth(
  year: number,
  monthIndex: number,
  weekday: number,
  occurrence: number
): Date | null {
  const totalDays = daysInUtcMonth(year, monthIndex);
  let day: number;
  if (occurrence === -1) {
    const lastDow = new Date(Date.UTC(year, monthIndex, totalDays)).getUTCDay();
    day = totalDays - ((lastDow - weekday + 7) % 7);
  } else {
    const firstDow = new Date(Date.UTC(year, monthIndex, 1)).getUTCDay();
    day = 1 + ((weekday - firstDow + 7) % 7) + (occurrence - 1) * 7;
    if (day > totalDays) return null; // this month has no fifth one
  }
  return new Date(Date.UTC(year, monthIndex, day));
}

function stepOf(interval: number): number {
  return Number.isFinite(interval) && interval >= 1 ? Math.floor(interval) : 1;
}

/**
 * Candidate k on the rule calendar: k=0 is the current period, k>=1 advances
 * by the interval. Null means that period has no such occurrence.
 */
function ruleCandidate(
  base: Date,
  rule: RepeatRule,
  k: number,
  step: number,
  weekday: number | null,
  occurrence: number | null,
  dayOfMonth: number | null,
  monthOfYear: number | null,
  atMinutes: number
): Date | null {
  switch (rule) {
    case "daily":
      return setRuleClock(addDays(base, k * step), atMinutes);
    case "weekly": {
      const target = weekday ?? base.getUTCDay();
      const firstAhead = addDays(base, (target - base.getUTCDay() + 7) % 7);
      return setRuleClock(addDays(firstAhead, 7 * k * step), atMinutes);
    }
    case "monthly": {
      const absolute = base.getUTCFullYear() * 12 + base.getUTCMonth() + k * step;
      const year = Math.floor(absolute / 12);
      const month = ((absolute % 12) + 12) % 12;
      const day = Math.min(dayOfMonth ?? base.getUTCDate(), daysInUtcMonth(year, month));
      return setRuleClock(new Date(Date.UTC(year, month, day)), atMinutes);
    }
    case "monthly-weekday": {
      const wd = weekday ?? base.getUTCDay();
      const occ = occurrence && occurrence !== 0 ? occurrence : 1;
      const absolute = base.getUTCFullYear() * 12 + base.getUTCMonth() + k * step;
      const year = Math.floor(absolute / 12);
      const month = ((absolute % 12) + 12) % 12;
      const candidate = nthWeekdayOfMonth(year, month, wd, occ);
      return candidate ? setRuleClock(candidate, atMinutes) : null;
    }
    case "yearly": {
      const year = base.getUTCFullYear() + k * step;
      const month = (monthOfYear ?? base.getUTCMonth() + 1) - 1;
      const day = Math.min(dayOfMonth ?? base.getUTCDate(), daysInUtcMonth(year, month));
      return setRuleClock(new Date(Date.UTC(year, month, day)), atMinutes);
    }
    default:
      return null;
  }
}

/**
 * The next occurrence after `base`: one step of the rule on the Hong Kong
 * calendar, at `atMinutes`. Monthly and yearly clamp to the last day of a
 * shorter month instead of skipping it.
 */
export function nextOccurrence(
  base: Date,
  rule: RepeatRule,
  interval: number,
  weekday: number | null,
  occurrence: number | null,
  dayOfMonth: number | null,
  monthOfYear: number | null,
  atMinutes: number
): Date {
  const step = stepOf(interval);
  const from = toRuleCalendar(base);
  for (let k = 1; k <= 400; k += 1) {
    const candidate = ruleCandidate(
      from,
      rule,
      k,
      step,
      weekday,
      occurrence,
      dayOfMonth,
      monthOfYear,
      atMinutes
    );
    if (candidate && candidate.getTime() > from.getTime()) {
      return fromRuleCalendar(candidate);
    }
  }
  return fromRuleCalendar(setRuleClock(addDays(from, 28 * step), atMinutes));
}

/**
 * The EARLIEST candidate strictly after `now` — the computed starts_at. The
 * current period counts, so "monthly on the 15th" created on the 1st starts
 * this month rather than skipping to the next one.
 */
export function firstOccurrence(
  now: Date,
  rule: RepeatRule,
  interval: number,
  weekday: number | null,
  occurrence: number | null,
  dayOfMonth: number | null,
  monthOfYear: number | null,
  atMinutes: number
): Date {
  const step = stepOf(interval);
  const from = toRuleCalendar(now);
  for (let k = 0; k <= 400; k += 1) {
    const candidate = ruleCandidate(
      from,
      rule,
      k,
      step,
      weekday,
      occurrence,
      dayOfMonth,
      monthOfYear,
      atMinutes
    );
    if (!candidate) continue;
    if (candidate.getTime() > from.getTime()) return fromRuleCalendar(candidate);
    if (rule === "weekly" && k === 0) {
      // The first weekly occurrence must not be pushed out by the interval:
      // "every 2 weeks on Tuesday" starts on the next Tuesday, then spaces by 14.
      const nextWeek = setRuleClock(addDays(candidate, 7), atMinutes);
      if (nextWeek.getTime() > from.getTime()) return fromRuleCalendar(nextWeek);
    }
  }
  return fromRuleCalendar(setRuleClock(addDays(from, step), atMinutes));
}

/**
 * `until` is an exact instant. The editor sends the end of the picked HKT day
 * (T23:59:59.999+08:00), so there is no re-clamping here. A null end never
 * stops the series.
 */
export function isPastUntil(next: Date, until: Date | null): boolean {
  if (!until) return false;
  return next.getTime() > until.getTime();
}
