/**
 * Recurrence arithmetic for recurring task TEMPLATES (mirrors the server's
 * lib/recurrence.ts). Pure and UTC-only so the preview the owner sees is the
 * same instant the server computes, and a series never drifts with a timezone.
 */
export type RecurringRule = "daily" | "weekly" | "monthly" | "monthly-weekday" | "yearly";

const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

const ORDINALS: Record<number, string> = {
  1: "1st",
  2: "2nd",
  3: "3rd",
  4: "4th",
  5: "5th",
  "-1": "last",
};

function daysInUtcMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

function addDays(base: Date, days: number): Date {
  const next = new Date(base.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function shiftUtcMonths(base: Date, months: number): Date {
  const year = base.getUTCFullYear();
  const month = base.getUTCMonth();
  const day = Math.min(base.getUTCDate(), daysInUtcMonth(year, month + months));
  const next = new Date(base.getTime());
  next.setUTCMonth(month + months, day);
  return next;
}

function shiftUtcYears(base: Date, years: number): Date {
  const year = base.getUTCFullYear() + years;
  const month = base.getUTCMonth();
  const day = Math.min(base.getUTCDate(), daysInUtcMonth(year, month));
  const next = new Date(base.getTime());
  next.setUTCFullYear(year, month, day);
  return next;
}

function nthWeekdayOfMonth(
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
    if (day > totalDays) return null;
  }
  return new Date(Date.UTC(year, monthIndex, day));
}

/** The next occurrence strictly after `base`, preserving the UTC clock time. */
export function nextOccurrence(
  base: Date,
  rule: RecurringRule,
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
        if (withTime.getTime() > base.getTime()) return withTime;
      }
      return addDays(base, 28 * step);
    }
    default:
      return base;
  }
}

/** The first scheduled occurrence strictly after now — the computed "Starts on". */
export function firstOccurrence(
  now: Date,
  rule: RecurringRule,
  interval: number,
  weekday: number | null,
  occurrence: number | null
): Date {
  return nextOccurrence(now, rule, interval, weekday, occurrence);
}

/** "every 2 weeks on Tuesday" / "every month on the 2nd Tuesday". */
export function ruleWords(
  rule: RecurringRule,
  interval: number,
  weekday: number | null,
  occurrence: number | null
): string {
  const n = Number.isFinite(interval) && interval >= 1 ? Math.floor(interval) : 1;
  const every = n === 1 ? "every" : `every ${n}`;
  switch (rule) {
    case "daily":
      return n === 1 ? "every day" : `every ${n} days`;
    case "weekly": {
      const unit = n === 1 ? "week" : "weeks";
      return weekday === null
        ? `${every} ${unit}`
        : `${every} ${unit} on ${WEEKDAY_NAMES[weekday] ?? "—"}`;
    }
    case "monthly":
      return n === 1 ? "every month" : `every ${n} months`;
    case "monthly-weekday": {
      const unit = n === 1 ? "month" : "months";
      const ordinal = ORDINALS[occurrence ?? 1] ?? "1st";
      return `${every} ${unit} on the ${ordinal} ${WEEKDAY_NAMES[weekday ?? 0] ?? "—"}`;
    }
    case "yearly":
      return n === 1 ? "every year" : `every ${n} years`;
    default:
      return "does not repeat";
  }
}

/** "RPT-3F9A" — the short reference shown on an occurrence card. */
export function recurringCode(id: string): string {
  return `RPT-${id.replace(/[^0-9a-f]/gi, "").slice(0, 4).toUpperCase()}`;
}

/** Local, human date+time for the manager's "next occurrence" column. */
export function formatOccurrence(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}
