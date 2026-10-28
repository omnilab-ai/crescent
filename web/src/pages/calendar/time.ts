/* ---------------------------------------------------------------------------
   Calendar time helpers.

   Extracted from CalendarPage so the rebuilt month board, week grid and shared
   event editor can read the same wall-clock rules the page writes with. The
   contract is unchanged from the page's original helpers:

   * A row stores an INSTANT plus an optional IANA zone NAME. Every wall clock
     is read out of the instant in that zone, never by adding an offset.
   * The browser's own zone is the fallback when a row carries none.
   * Nothing here formats with the OS locale: the calendar renders HH:MM by
     hand so a locale that uses a 12-hour clock cannot break the hour maths
     the grid depends on.
   ------------------------------------------------------------------------- */

/** The browser's own zone: the fallback when a row carries none. */
export const BROWSER_ZONE = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
})();

/** A zone the runtime accepts, or the browser zone when it does not. */
export function safeZone(zone: string | null | undefined): string {
  const z = (zone ?? "").trim();
  if (!z) return BROWSER_ZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: z });
    return z;
  } catch {
    return BROWSER_ZONE;
  }
}

/** The wall clock of an instant as seen in `zone`. */
export function zonePartsOf(
  date: Date,
  zone: string,
): { y: number; mo: number; d: number; h: number; mi: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const num = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
  return {
    y: num("year"),
    mo: num("month"),
    d: num("day"),
    h: num("hour") % 24,
    mi: num("minute"),
  };
}

/** Offset of `zone` at the instant `utcMs`: local = utc + offset. */
export function zoneOffsetMs(utcMs: number, zone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(new Date(utcMs));
  const num = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? "0");
  const asUtc = Date.UTC(
    num("year"),
    num("month") - 1,
    num("day"),
    num("hour") % 24,
    num("minute"),
    num("second"),
  );
  return asUtc - utcMs;
}

/**
 * The instant a wall clock in `zone` denotes. One correction pass is enough
 * for every offset except a DST change, which the second pass resolves.
 */
export function instantInZone(
  y: number,
  mo: number,
  d: number,
  h: number,
  mi: number,
  zone: string,
): number {
  const asUtc = Date.UTC(y, mo, d, h, mi);
  const offset = zoneOffsetMs(asUtc, zone);
  let ms = asUtc - offset;
  const again = zoneOffsetMs(ms, zone);
  if (again !== offset) ms = asUtc - again;
  return ms;
}

/** Wall clock of an instant read in `zone`, as "HH:MM". */
export function timePartInZone(iso: string, zone: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = zonePartsOf(d, zone);
  return `${String(p.h).padStart(2, "0")}:${String(p.mi).padStart(2, "0")}`;
}

/** Wall clock day of an instant read in `zone`, as "YYYY-MM-DD". */
export function dateKeyInZone(iso: string, zone: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const p = zonePartsOf(d, zone);
  return `${p.y}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}

let zoneListCache: string[] | null = null;
/** Every zone the runtime knows, with the browser zone always present. */
export function supportedZones(): string[] {
  if (!zoneListCache) {
    const intl = Intl as typeof Intl & {
      supportedValuesOf?: (key: "timeZone") => string[];
    };
    let list: string[] = [];
    try {
      list = typeof intl.supportedValuesOf === "function" ? intl.supportedValuesOf("timeZone") : [];
    } catch {
      list = [];
    }
    zoneListCache = list.includes(BROWSER_ZONE) ? list : [BROWSER_ZONE, ...list];
  }
  return zoneListCache;
}

const offsetLabelCache = new Map<string, string>();
/** "UTC+8" / "UTC-5:30" / "UTC+0" for a zone, so zones read apart in the list. */
export function zoneOffsetLabel(zone: string): string {
  const hit = offsetLabelCache.get(zone);
  if (hit) return hit;
  let label = "UTC+0";
  try {
    const mins = Math.round(zoneOffsetMs(Date.now(), zone) / 60000);
    const abs = Math.abs(mins);
    const h = Math.floor(abs / 60);
    const m = abs % 60;
    label = `UTC${mins < 0 ? "-" : "+"}${h}${m ? `:${String(m).padStart(2, "0")}` : ""}`;
  } catch {
    /* an unrecognised zone reads as UTC rather than throwing */
  }
  offsetLabelCache.set(zone, label);
  return label;
}

/** Browser-zone wall clock of an instant, as "HH:MM". */
export function timePart(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** Locale-formatted clock, used where a row has no grid position to hold. */
export function timeLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/**
 * The clock a calendar surface should print for an instant: the wall clock of
 * the row's own zone, so a 09:00 event still reads 09:00 from another zone.
 */
export function clockOf(iso: string, zone: string | null | undefined): string {
  const z = safeZone(zone);
  return z === BROWSER_ZONE ? timePart(iso) : timePartInZone(iso, z);
}

/** "HH:MM" to minutes past midnight, or null when it is not a valid clock. */
export function hhmmToMinutes(v: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(v);
  if (!m) return null;
  const mins = Number(m[1]) * 60 + Number(m[2]);
  return mins >= 0 && mins < 1440 ? mins : null;
}

/** 165 -> "2h 45m", 45 -> "45m", 120 -> "2h 00m". */
export function durationLabel(minutes: number): string {
  const safe = Math.max(0, Math.round(minutes));
  const h = Math.floor(safe / 60);
  const m = safe % 60;
  return h > 0 ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
}
