/**
 * Recurrence arithmetic for recurring task templates.
 *
 * Pure and UTC-only on purpose: the server's local timezone (and the caller's)
 * must never shift a series. The same rules every calendar surface already
 * speaks — daily / weekly / monthly / monthly-weekday / yearly, with an
 * interval and an optional weekday/ordinal — are advanced by one step here.
 *
 * `firstOccurrence` is what fills a template's computed `starts_at`: the first
 * instant strictly after "now" that the rule can land on. It is never entered
 * by a person. `nextOccurrence` is what the materialiser calls to advance
 * `next_at` after creating a card.
 */
import type { RepeatRule } from "../db/schema.js";

export function addDays(base: Date, days: number): Date {
  const next = new Date(base.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

export function daysInUtcMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

/** Add months in UTC, clamping the day (Jan 31 + 1 month -> Feb 28/29). */
export function shiftUtcMonths(base: Date, months: number): Date {
  const year = base.getUTCFullYear();
  const month = base.getUTCMonth();
  const day = Math.min(base.getUTCDate(), daysInUtcMonth(year, month + months));
  const next = new Date(base.getTime());
  next.setUTCMonth(month + months, day);
  return next;
}

/** Add years in UTC, clamping Feb 29 on non-leap years. */
export function shiftUtcYears(base: Date, years: number): Date {
  const year = base.getUTCFullYear() + years;
  const month = base.getUTCMonth();
  const day = Math.min(base.getUTCDate(), daysInUtcMonth(year, month));
  const next = new Date(base.getTime());
  next.setUTCFullYear(year, month, day);
  return next;
}

/** The Nth (occurrence 1..5, or -1 = last) UTC weekday of a month, or null. */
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

/**
 * The next occurrence after `base`: a single step of the rule, preserving the
 * wall-clock time of day. "none" is a no-op so a malformed template can never
 * move backwards.
 */
export function nextOccurrence(
  base: Date,
  rule: RepeatRule,
  interval: number,
  weekday: number | null,
  occurrence: number | null
): Date {
  const step = Number.isFinite(interval) && interval >= 1 ? Math.floor(interval) : 1;
  switch (rule) {
    case "daily":
      return addDays(base, step);
    case "weekly": {
      if (weekday === null) return addDays(base, 7 * step);
      let next = addDays(base, 1);
      for (let i = 0; i < 7 && next.getUTCDay() !== weekday; i += 1) next = addDays(next, 1);
      return step > 1 ? addDays(next, 7 * (step - 1)) : next;
    }
    case "monthly":
      return shiftUtcMonths(base, step);
    case "yearly":
      return shiftUtcYears(base, step);
    case "monthly-weekday": {
      const wd = weekday ?? base.getUTCDay();
      const occ = occurrence && occurrence !== 0 ? occurrence : 1;
      const startMonth = base.getUTCFullYear() * 12 + base.getUTCMonth();
      for (let i = 0; i < 24; i += 1) {
        const absolute = startMonth + i * step;
        const candidate = nthWeekdayOfMonth(
          Math.floor(absolute / 12),
          ((absolute % 12) + 12) % 12,
          wd,
          occ
        );
        if (!candidate) continue;
        const withTime = new Date(candidate.getTime());
        withTime.setUTCHours(
          base.getUTCHours(),
          base.getUTCMinutes(),
          base.getUTCSeconds(),
          base.getUTCMilliseconds()
        );
        // Strictly after the base, so an occurrence that is "now" never
        // re-materialises during the same sweep.
        if (withTime.getTime() > base.getTime()) return withTime;
      }
      return addDays(base, 28 * step);
    }
    default:
      return base;
  }
}

/** The first scheduled occurrence strictly after `now` — the computed starts_at. */
export function firstOccurrence(
  now: Date,
  rule: RepeatRule,
  interval: number,
  weekday: number | null,
  occurrence: number | null
): Date {
  return nextOccurrence(now, rule, interval, weekday, occurrence);
}

/**
 * `until` is stored as a timestamptz, but the editor sends a calendar day
 * (T00:00:00Z), so the whole UTC day it names is inclusive — the same
 * convention the calendar's repeatUntil has always used. A null end never
 * stops the series.
 */
export function isPastUntil(next: Date, until: Date | null): boolean {
  if (!until) return false;
  const end = new Date(until.getTime());
  end.setUTCHours(23, 59, 59, 999);
  return next.getTime() > end.getTime();
}
