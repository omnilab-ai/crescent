/* ===========================================================================
   Crescent — recurring series expansion
   -----------------------------------------------------------------------
   Pure, defensive helpers that expand a recurring event series into concrete
   occurrences for one calendar month, following the Aura recurrence semantics
   (modeled after aura-calendar-web/src/hooks/useRecurrence.ts):
     daily / weekly / monthly / monthly-weekday / yearly,
     with repeatUntil as an inclusive end date and excludedDates as skips.
   These functions run during render — they must never throw.
   =========================================================================== */

export type EventKind = "event" | "reminder" | "deadline";

export type RepeatRule =
  | "none"
  | "daily"
  | "weekly"
  | "monthly"
  | "monthly-weekday"
  | "yearly";

/** Shape of a calendar event the API returns; structural so callers can pass
 *  their own event model without a shared types dependency. */
export interface RecurringEventLike {
  id: string | number;
  title: string;
  startsAt: string;
  endsAt?: string | null;
  allDay?: boolean;
  kind?: EventKind;
  notes?: string | null;
  repeat?: RepeatRule | null;
  repeatWeekday?: number | null; // 0..6 (0 = Sunday)
  repeatOccurrence?: number | null; // 1..5, or -1 for last-of-month
  repeatUntil?: string | null; // inclusive YYYY-MM-DD
  excludedDates?: string[] | null; // YYYY-MM-DD
  color?: string | null;
  /** Set on events hard-linked to a card's remind_at/due_date. */
  cardId?: string | null;
}

/** Local (not UTC) YYYY-MM-DD key for a Date. */
export function dateKey(date: Date): string {
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${m}-${d}`;
}

/** Parse "YYYY-MM-DD" into a local Date at midnight; null when invalid. */
export function parseDateKey(key: string): Date | null {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key.trim());
  if (!parts) return null;
  const d = new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]));
  if (Number.isNaN(d.getTime()) || dateKey(d) !== key.trim()) return null;
  return d;
}

/** Local date key of an ISO timestamp (the calendar day the user sees). */
export function isoToDateKey(iso: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return dateKey(d);
}

function daysInMonth(year: number, month: number): number {
  return new Date(year, month + 1, 0).getDate();
}

function nthWeekdayOfMonth(
  year: number,
  month: number,
  weekday: number,
  occurrence: number,
): string | null {
  const first = new Date(year, month, 1);
  const offset = (weekday - first.getDay() + 7) % 7;
  const firstMatch = 1 + offset;
  if (occurrence > 0) {
    const day = firstMatch + (occurrence - 1) * 7;
    if (day > daysInMonth(year, month)) return null;
    return dateKey(new Date(year, month, day));
  }
  // Negative occurrence: counted from the end of the month (-1 = last).
  const last = daysInMonth(year, month);
  const remaining = (last - firstMatch) % 7;
  const lastMatch = last - remaining;
  const occurrenceFromEnd = -occurrence;
  const day = lastMatch - (occurrenceFromEnd - 1) * 7;
  if (day < 1) return null;
  return dateKey(new Date(year, month, day));
}

function onOrBefore(key: string, endDate: string | undefined | null): boolean {
  if (!endDate) return true;
  return key <= endDate;
}

/**
 * Return the "YYYY-MM-DD" keys on which `event` occurs within the month
 * identified by `year`/`month` on the view's boundary convention (first day
 * of the month through `dayCount` days). A non-recurring event yields its own
 * date when inside the month, otherwise nothing. Never throws; malformed
 * input degrades to the single base date.
 */
export function occurrencesInMonth(
  event: RecurringEventLike,
  year: number,
  month: number,
  dayCount?: number,
): string[] {
  const baseKey = isoToDateKey(event.startsAt);
  if (!baseKey) return [];

  const last = dayCount && dayCount > 0 ? dayCount : daysInMonth(year, month);
  const firstKey = dateKey(new Date(year, month, 1));
  const lastKey = dateKey(new Date(year, month, last));
  const inMonth = (key: string): boolean => key >= firstKey && key <= lastKey;

  const excluded = new Set(event.excludedDates ?? []);
  // An end date earlier than the base date is nonsensical — treat as unbounded.
  const rawUntil = event.repeatUntil ?? undefined;
  const until = rawUntil && rawUntil >= baseKey ? rawUntil : undefined;

  const rule = event.repeat ?? "none";
  if (rule === "none") {
    return inMonth(baseKey) && onOrBefore(baseKey, until) && !excluded.has(baseKey)
      ? [baseKey]
      : [];
  }

  const base = parseDateKey(baseKey) ?? parseDateKey(firstKey)!;
  const result: string[] = [];
  const pushIfValid = (key: string): void => {
    if (key >= baseKey && onOrBefore(key, until) && !excluded.has(key)) result.push(key);
  };

  for (let day = 1; day <= last; day++) {
    const date = new Date(year, month, day);
    const key = dateKey(date);
    if (key < baseKey) continue;
    switch (rule) {
      case "daily":
      case "weekly":
      case "monthly":
      case "monthly-weekday":
      case "yearly": {
        if (rule === "daily") {
          pushIfValid(key);
        } else if (rule === "weekly") {
          if (date.getDay() === base.getDay()) pushIfValid(key);
        } else if (rule === "monthly") {
          if (date.getDate() === Math.min(base.getDate(), last)) pushIfValid(key);
        } else if (rule === "monthly-weekday") {
          const weekday = event.repeatWeekday ?? base.getDay();
          const occurrence = event.repeatOccurrence ?? 1;
          if (date.getDay() !== weekday) break;
          const target = nthWeekdayOfMonth(year, month, weekday, occurrence);
          if (target && key === target) pushIfValid(key);
        } else {
          // yearly
          if (
            month === base.getMonth() &&
            date.getDate() === Math.min(base.getDate(), last)
          ) {
            pushIfValid(key);
          }
        }
        break;
      }
      default: {
        // Unknown rule: fall back to the base date so the event never vanishes.
        pushIfValid(baseKey);
      }
    }
  }
  return result.sort();
}

export interface ExpandedOccurrence {
  event: RecurringEventLike;
  /** Concrete occurrence date, "YYYY-MM-DD" (local). */
  dateKey: string;
}

/**
 * Expand a page of events into their occurrences for the month `year`/`month`,
 * grouped per day key ("YYYY-MM-DD"). Each day's list is sorted ascending by
 * start time.
 */
export function expandEventsByDay(
  events: RecurringEventLike[],
  year: number,
  month: number,
): Map<string, ExpandedOccurrence[]> {
  const last = daysInMonth(year, month);
  const byDay = new Map<string, ExpandedOccurrence[]>();
  for (const event of events) {
    for (const key of occurrencesInMonth(event, year, month, last)) {
      const list = byDay.get(key) ?? [];
      list.push({ event, dateKey: key });
      byDay.set(key, list);
    }
  }
  for (const list of byDay.values()) {
    list.sort(
      (a, b) =>
        new Date(a.event.startsAt).getTime() - new Date(b.event.startsAt).getTime(),
    );
  }
  return byDay;
}
