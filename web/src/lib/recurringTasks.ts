/**
 * Recurrence arithmetic for recurring task TEMPLATES (mirrors the server's
 * lib/recurrence.ts). The rule lives on the Hong Kong calendar: the instant is
 * shifted by a constant +08:00 and read with UTC accessors, so the preview the
 * owner sees is exactly the instant the server computes and no browser
 * timezone or locale can move a series.
 */
import {
  SCHEDULE_MONTH_NAMES,
  SCHEDULE_MONTH_SHORT,
  SCHEDULE_WEEKDAY_NAMES,
  SCHEDULE_OFFSET_MINUTES,
  formatScheduleDate,
  formatScheduleTime,
  fromScheduleCalendar,
  ordinalWords,
  toScheduleCalendar,
} from "./scheduleTz";

export { SCHEDULE_OFFSET_MINUTES };

export type RecurringRule = "daily" | "weekly" | "monthly" | "monthly-weekday" | "yearly";

const WEEKDAY_NAMES = SCHEDULE_WEEKDAY_NAMES;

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

/** Put the rule's clock on a rule-calendar date. */
function setClock(base: Date, atMinutes: number): Date {
  const next = new Date(base.getTime());
  next.setUTCHours(Math.floor(atMinutes / 60), atMinutes % 60, 0, 0);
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

function stepOf(interval: number): number {
  return Number.isFinite(interval) && interval >= 1 ? Math.floor(interval) : 1;
}

/**
 * Candidate k on the rule calendar: k=0 is the current period, k>=1 advances
 * by the interval. `null` means that period has no such occurrence (a fifth
 * weekday in a four-weekday month).
 */
function ruleCandidate(
  base: Date,
  rule: RecurringRule,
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
      return setClock(addDays(base, k * step), atMinutes);
    case "weekly": {
      const target = weekday ?? base.getUTCDay();
      const firstAhead = addDays(base, (target - base.getUTCDay() + 7) % 7);
      return setClock(addDays(firstAhead, 7 * k * step), atMinutes);
    }
    case "monthly": {
      const absolute = base.getUTCFullYear() * 12 + base.getUTCMonth() + k * step;
      const year = Math.floor(absolute / 12);
      const month = ((absolute % 12) + 12) % 12;
      const day = Math.min(dayOfMonth ?? base.getUTCDate(), daysInUtcMonth(year, month));
      return setClock(new Date(Date.UTC(year, month, day)), atMinutes);
    }
    case "monthly-weekday": {
      const wd = weekday ?? base.getUTCDay();
      const occ = occurrence && occurrence !== 0 ? occurrence : 1;
      const absolute = base.getUTCFullYear() * 12 + base.getUTCMonth() + k * step;
      const year = Math.floor(absolute / 12);
      const month = ((absolute % 12) + 12) % 12;
      const candidate = nthWeekdayOfMonth(year, month, wd, occ);
      return candidate ? setClock(candidate, atMinutes) : null;
    }
    case "yearly": {
      const year = base.getUTCFullYear() + k * step;
      const month = (monthOfYear ?? base.getUTCMonth() + 1) - 1;
      const day = Math.min(dayOfMonth ?? base.getUTCDate(), daysInUtcMonth(year, month));
      return setClock(new Date(Date.UTC(year, month, day)), atMinutes);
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
  rule: RecurringRule,
  interval: number,
  weekday: number | null,
  occurrence: number | null,
  dayOfMonth: number | null,
  monthOfYear: number | null,
  atMinutes: number
): Date {
  const step = stepOf(interval);
  const from = toScheduleCalendar(base);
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
      return fromScheduleCalendar(candidate);
    }
  }
  // Unreachable for a valid rule; keeps the return total without moving back.
  return fromScheduleCalendar(setClock(addDays(from, 28 * step), atMinutes));
}

/**
 * The EARLIEST candidate strictly after `now` — the computed starts_at. The
 * current period counts, so "monthly on the 15th" created on the 1st starts
 * this month rather than skipping to the next one. A weekly rule's first
 * occurrence is the next chosen weekday; the interval spaces the ones after it.
 */
export function firstOccurrence(
  now: Date,
  rule: RecurringRule,
  interval: number,
  weekday: number | null,
  occurrence: number | null,
  dayOfMonth: number | null,
  monthOfYear: number | null,
  atMinutes: number
): Date {
  const step = stepOf(interval);
  const from = toScheduleCalendar(now);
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
    if (candidate.getTime() > from.getTime()) return fromScheduleCalendar(candidate);
    if (rule === "weekly" && k === 0) {
      // The first weekly occurrence must not be pushed out by the interval:
      // "every 2 weeks on Tuesday" starts on the next Tuesday, then spaces by 14.
      const nextWeek = setClock(addDays(candidate, 7), atMinutes);
      if (nextWeek.getTime() > from.getTime()) return fromScheduleCalendar(nextWeek);
    }
  }
  return fromScheduleCalendar(setClock(addDays(from, step), atMinutes));
}

/** `until` is an exact instant; a null end never stops the series. */
export function isPastUntil(next: Date, until: Date | null): boolean {
  if (!until) return false;
  return next.getTime() > until.getTime();
}

/**
 * "every month on the 2nd Tuesday at 09:00" — the manager's one-line rule.
 * The readout uses scheduleSentence() with a capital and a real start date.
 */
export function ruleWords(
  rule: RecurringRule,
  interval: number,
  weekday: number | null,
  occurrence: number | null,
  dayOfMonth: number | null = null,
  monthOfYear: number | null = null,
  atMinutes: number | null = null
): string {
  const n = Number.isFinite(interval) && interval >= 1 ? Math.floor(interval) : 1;
  let words: string;
  switch (rule) {
    case "daily":
      words = n === 1 ? "every day" : `every ${n} days`;
      break;
    case "weekly": {
      const unit = n === 1 ? "week" : `${n} weeks`;
      words =
        weekday === null
          ? `every ${unit}`
          : `every ${unit} on ${WEEKDAY_NAMES[weekday] ?? "the chosen weekday"}`;
      break;
    }
    case "monthly":
      words =
        n === 1
          ? `every month on the ${ordinalWords(dayOfMonth ?? 1)}`
          : `every ${n} months on the ${ordinalWords(dayOfMonth ?? 1)}`;
      break;
    case "monthly-weekday": {
      const unit = n === 1 ? "month" : `${n} months`;
      const ordinal = ORDINALS[occurrence ?? 1] ?? "1st";
      words = `every ${unit} on the ${ordinal} ${WEEKDAY_NAMES[weekday ?? 0] ?? "weekday"}`;
      break;
    }
    case "yearly":
      words =
        n === 1
          ? `every year on ${dayOfMonth ?? 1} ${SCHEDULE_MONTH_NAMES[(monthOfYear ?? 1) - 1] ?? ""}`
          : `every ${n} years on ${dayOfMonth ?? 1} ${SCHEDULE_MONTH_NAMES[(monthOfYear ?? 1) - 1] ?? ""}`;
      break;
    default:
      return "does not repeat";
  }
  if (atMinutes !== null) words += ` at ${formatScheduleTime(atMinutes)}`;
  return words.trim();
}

/**
 * The readout sentence: the exact next occurrence, formatted on the HKT
 * calendar, from the same parts the server stores.
 */
export function scheduleSentence(
  rule: RecurringRule,
  interval: number,
  weekday: number | null,
  occurrence: number | null,
  dayOfMonth: number | null,
  monthOfYear: number | null,
  atMinutes: number,
  startsAt: Date,
  until: Date | null
): string {
  const n = Number.isFinite(interval) && interval >= 1 ? Math.floor(interval) : 1;
  let head: string;
  switch (rule) {
    case "daily":
      head = n === 1 ? "Every day" : `Every ${n} days`;
      break;
    case "weekly": {
      const unit = n === 1 ? "week" : `${n} weeks`;
      head = `Every ${unit} on ${WEEKDAY_NAMES[weekday ?? 0] ?? "the chosen weekday"}`;
      break;
    }
    case "monthly": {
      const unit = n === 1 ? "month" : `${n} months`;
      head = `Every ${unit} on the ${ordinalWords(dayOfMonth ?? 1)}`;
      break;
    }
    case "monthly-weekday": {
      const unit = n === 1 ? "month" : `${n} months`;
      const ordinal = ORDINALS[occurrence ?? 1] ?? "1st";
      head = `Every ${unit} on the ${ordinal} ${WEEKDAY_NAMES[weekday ?? 0] ?? "weekday"}`;
      break;
    }
    case "yearly": {
      const unit = n === 1 ? "year" : `${n} years`;
      const month = SCHEDULE_MONTH_NAMES[(monthOfYear ?? 1) - 1] ?? "";
      head = `Every ${unit} on ${dayOfMonth ?? 1} ${month}`;
      break;
    }
    default:
      head = "Does not repeat";
  }
  const time = formatScheduleTime(atMinutes);
  const start = formatScheduleDate(startsAt);
  const ending = until ? `, ending ${formatScheduleDate(until)}` : "";
  return `${head}, at ${time}, starting ${start}${ending}`;
}

/** "RPT-3F9A" — the short reference shown on an occurrence card. */
export function recurringCode(id: string): string {
  return `RPT-${id.replace(/[^0-9a-f]/gi, "").slice(0, 4).toUpperCase()}`;
}

/** HKT date+time for the manager's "next occurrence" column. */
export function formatOccurrence(value: string | Date | null | undefined): string {
  if (!value) return "Not scheduled";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "Not scheduled";
  const rule = toScheduleCalendar(date);
  const weekday = (WEEKDAY_NAMES[rule.getUTCDay()] ?? "").slice(0, 3);
  const day = rule.getUTCDate();
  const month = SCHEDULE_MONTH_SHORT[rule.getUTCMonth()] ?? "";
  const time = formatScheduleTime(rule.getUTCHours() * 60 + rule.getUTCMinutes());
  return `${weekday} ${day} ${month} ${rule.getUTCFullYear()}, ${time} HKT`;
}
