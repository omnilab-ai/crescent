/**
 * The recurring-task rule calendar: Hong Kong time.
 *
 * Asia/Hong_Kong has observed no DST since 1979 and has none scheduled, so a
 * constant +08:00 shift is exact. The engine stays pure by shifting an instant
 * onto the rule calendar and reading UTC accessors, which means no Intl, no
 * browser locale and no process timezone can move a series.
 *
 * This file owns the client-side constant. The server mirror lives in
 * server/src/lib/recurrence.ts; a parity test asserts the two are equal.
 */
export const SCHEDULE_OFFSET_MINUTES = 480;
const SCHEDULE_OFFSET_MS = SCHEDULE_OFFSET_MINUTES * 60_000;

/** An instant as it reads on the Hong Kong calendar (via UTC accessors). */
export function toScheduleCalendar(value: Date): Date {
  return new Date(value.getTime() + SCHEDULE_OFFSET_MS);
}

/** A rule-calendar instant back to the real instant stored on the wire. */
export function fromScheduleCalendar(value: Date): Date {
  return new Date(value.getTime() - SCHEDULE_OFFSET_MS);
}

export type ScheduleParts = {
  /** Minutes after 00:00 HKT, 0..1439. */
  atMinutes: number;
  /** 0=Sunday..6=Saturday on the HKT calendar. */
  weekdayHkt: number;
  /** 1..31 on the HKT calendar. */
  dayHkt: number;
  /** 1..12 on the HKT calendar. */
  monthHkt: number;
  /** Calendar year on the HKT calendar. */
  yearHkt: number;
};

/** The HKT parts of an instant, or null when the value is unreadable. */
export function schedulePartsFromInstant(
  value: string | Date | null | undefined
): ScheduleParts | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const rule = toScheduleCalendar(date);
  return {
    atMinutes: rule.getUTCHours() * 60 + rule.getUTCMinutes(),
    weekdayHkt: rule.getUTCDay(),
    dayHkt: rule.getUTCDate(),
    monthHkt: rule.getUTCMonth() + 1,
    yearHkt: rule.getUTCFullYear(),
  };
}

/** "09:00" from minutes after midnight. */
export function formatScheduleTime(atMinutes: number): string {
  const minutes = ((Math.round(atMinutes) % 1440) + 1440) % 1440;
  const hh = String(Math.floor(minutes / 60)).padStart(2, "0");
  const mm = String(minutes % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

/** "09:00" from a "HH:MM" input value. */
export function timeToMinutes(value: string): number {
  const match = /^(\d{1,2}):(\d{2})/.exec(value.trim());
  if (!match) return 0;
  const hh = Math.min(23, Math.max(0, Number(match[1])));
  const mm = Math.min(59, Math.max(0, Number(match[2])));
  return hh * 60 + mm;
}

export const SCHEDULE_WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

export const SCHEDULE_MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

export const SCHEDULE_MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/** "1st".."31st", and "last" for -1. */
export function ordinalWords(day: number): string {
  if (day === -1) return "last";
  const mod100 = day % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${day}th`;
  switch (day % 10) {
    case 1:
      return `${day}st`;
    case 2:
      return `${day}nd`;
    case 3:
      return `${day}rd`;
    default:
      return `${day}th`;
  }
}

/** "12 Nov 2026" on the HKT calendar. */
export function formatScheduleDate(value: string | Date | null | undefined): string {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const rule = toScheduleCalendar(date);
  const day = rule.getUTCDate();
  const month = SCHEDULE_MONTH_SHORT[rule.getUTCMonth()] ?? "";
  return `${day} ${month} ${rule.getUTCFullYear()}`;
}

/** "2026-11-12" on the HKT calendar (an <input type="date"> value). */
export function scheduleDateInputValue(value: string | Date | null | undefined): string {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const rule = toScheduleCalendar(date);
  const month = String(rule.getUTCMonth() + 1).padStart(2, "0");
  const day = String(rule.getUTCDate()).padStart(2, "0");
  return `${rule.getUTCFullYear()}-${month}-${day}`;
}

/** "Tue 17 Nov 2026, 09:00 HKT" — deterministic, no Intl. */
export function formatScheduleDateTime(value: string | Date | null | undefined): string {
  if (!value) return "Not scheduled";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "Not scheduled";
  const rule = toScheduleCalendar(date);
  const weekday = (SCHEDULE_WEEKDAY_NAMES[rule.getUTCDay()] ?? "").slice(0, 3);
  const day = rule.getUTCDate();
  const month = SCHEDULE_MONTH_SHORT[rule.getUTCMonth()] ?? "";
  const time = formatScheduleTime(rule.getUTCHours() * 60 + rule.getUTCMinutes());
  return `${weekday} ${day} ${month} ${rule.getUTCFullYear()}, ${time} HKT`;
}
