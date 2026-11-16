import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { api, ApiError } from "../api/client";
import type {
  Agent,
  BoardStatus,
  Card,
  CardColumn,
  CardComment,
  CardLink,
  LinkRel,
} from "../types";
import { closedStatusKeys } from "../types";
import { SelectSheet } from "./SelectSheet";
import { LinkChip, LinkAttachPicker } from "./LinkChips";
import type { AttachTarget } from "./LinkChips";
import { useAuth } from "../hooks/useAuth";
import { recurringCode } from "../lib/recurringTasks";
import type { SelectSheetOption } from "./SelectSheet";
import { PriorityLevelsEditor } from "./PriorityLevelsEditor";
import type { PriorityLevel } from "./PriorityLevelsEditor";
import { useI18n } from "../i18n";

/** A file attached to this card (GET /api/user/cards/:cardId/attachments). */
type PeekAttachment = {
  id: string;
  cardId: string;
  filename: string;
  mime: string;
  size: number;
  createdAt: string;
};

/** Extension of an attachment's display name, lower-cased. */
function attachmentExt(att: PeekAttachment): string {
  const dot = att.filename.lastIndexOf(".");
  return dot >= 0 ? att.filename.slice(dot + 1).toLowerCase() : "";
}

function isImageAttachment(att: PeekAttachment): boolean {
  return ["png", "jpg", "jpeg", "gif", "webp"].includes(attachmentExt(att));
}

function isPdfAttachment(att: PeekAttachment): boolean {
  return attachmentExt(att) === "pdf";
}

/** PDF / IMG / DOC … — the row glyph, same vocabulary as the docs blocks. */
function attachmentKind(att: PeekAttachment): string {
  const ext = attachmentExt(att);
  if (isImageAttachment(att)) return "IMG";
  if (!ext) return "FILE";
  return ext.slice(0, 4).toUpperCase();
}

/** Human file size for the file rows. */
function attachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/* ---------------------------------------------------------------------------
   CardPeek — "Mission dock" centre peek for a task card, shared by the Cockpit
   mission-board widget and the mission board page. Two columns: a written brief on
   the left, an instrument dock on the right (status gauge, priority ticks,
   due / assigned / reminder dials). A document first, editors second: every
   value reads as text and lifts a cyan hairline on hover/focus. Changes
   autosave — on blur for text, on change for pickers — so Esc or a backdrop
   click never loses typed data. Comments sit in a lower compartment with
   nested replies and a composer. Self-contained styling: index.css untouched.
   ------------------------------------------------------------------------- */

/* ---------------------------------------------------------------------------
   Priority levels — the SAME account list the task board edits
   (user_prefs.prefs.priorities). A card stores a level INDEX, so index 0 is
   "no priority" and index n is `levels[n]`; only the label, the weight and the
   colour come from prefs. The brief edits the same list itself through
   PriorityLevelsEditor on the Priority dial (index 0 stays the weightless
   "None" row there too), which saves the same prefs key the board's
   Priorities popover edits. Without prefs (or with an unreadable list) the
   four built-in levels keep every existing card rendering exactly as before.
   ------------------------------------------------------------------------- */

const PRIORITY_PREFS_KEY = "priorities";

const DEFAULT_PRIORITY_LEVELS: PriorityLevel[] = [
  { id: "none", label: "None", value: 0, color: "#94a3b8" },
  { id: "low", label: "Low", value: 0.25, color: "#64748b" },
  { id: "medium", label: "Medium", value: 0.5, color: "#d97706" },
  { id: "high", label: "High", value: 1, color: "#e11d48" },
];

const HEX_COLOUR = /^#[0-9a-fA-F]{6}$/;

/** prefs.priorities -> levels; anything unreadable falls back to the defaults.
 *  Index 0 stays weightless: "no priority" never outranks a real level. */
function readPriorityLevels(raw: unknown): PriorityLevel[] {
  if (!Array.isArray(raw)) return DEFAULT_PRIORITY_LEVELS.map((l) => ({ ...l }));
  const out: PriorityLevel[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const label = typeof row.label === "string" ? row.label.trim().slice(0, 24) : "";
    if (!label) continue;
    const color = HEX_COLOUR.test(String(row.color ?? ""))
      ? String(row.color).toLowerCase()
      : "#64748b";
    const n = Number(row.value);
    const value = Number.isFinite(n) ? Math.min(1, Math.max(0, Math.round(n * 100) / 100)) : 0;
    out.push({ id: String(row.id ?? `p-${out.length}`), label, value, color });
  }
  if (!out.length) return DEFAULT_PRIORITY_LEVELS.map((l) => ({ ...l }));
  out[0] = { ...out[0], value: 0 };
  return out;
}

/** the level a stored index names, or null for 0 / a level that was deleted.
 *  A stored index past the end of the array is NEVER clamped into range: that
 *  would promote the card to whichever level now sits at the last index. It
 *  reads as None (grey chip, label None, load 0.0) and the stored index is left
 *  untouched on disk. */
function levelAt(levels: PriorityLevel[], index: number): PriorityLevel | null {
  if (!Number.isFinite(index) || index <= 0) return null;
  const at = Math.trunc(index);
  if (at >= levels.length) return null;
  return levels[at] ?? null;
}

/**
 * The four states a fresh board is seeded with (server DEFAULT_STATUSES). Only
 * a fallback for surfaces with no board to read — the peek normally takes
 * `cardStatuses` from the board it is showing.
 */
const FALLBACK_STATUSES: BoardStatus[] = [
  { key: "inbox", label: "Inbox", description: null, color: "#64748b", archiveAfterDays: null, ring: 0.12, position: 1 },
  { key: "active", label: "Active", description: null, color: "#0ea5e9", archiveAfterDays: null, ring: 0.62, position: 2 },
  { key: "backlog", label: "Backlog", description: null, color: "#8b5cf6", archiveAfterDays: null, ring: 0.3, position: 3 },
  { key: "done", label: "Done", description: null, color: "#14b8a6", archiveAfterDays: 30, ring: 1, position: 4 },
];

/** The lane a card is in, or a bare fallback when the board hasn't loaded.
 *  A canonical key keeps the owner's default for THAT key (not always the
 *  inbox default): with no status list to read, a Done card must still read
 *  full rather than a near-empty 12%. A key the defaults do not know keeps
 *  its raw name and starts at empty. */
function statusFor(cardStatuses: BoardStatus[], column: CardColumn): BoardStatus {
  return (
    cardStatuses.find((s) => s.key === column) ??
    FALLBACK_STATUSES.find((s) => s.key === column) ?? {
      ...FALLBACK_STATUSES[0],
      key: column,
      label: column,
    }
  );
}

/**
 * The lane's gauge fill, 0..1. The board's own ring when the payload carries
 * one; the owner-approved default for that key when it does not — the
 * cockpit's status list ships key/label/colour only, and an absent ring
 * computes to `NaN`, which reaches the gauge as `NaN%`, invalidates the whole
 * conic-gradient at computed-value time and paints nothing at all (not even
 * the empty track). Clamped so a stored 0 stays 0 and still draws the track.
 */
function ringFor(status: BoardStatus): number {
  if (typeof status.ring === "number" && Number.isFinite(status.ring)) {
    return Math.min(1, Math.max(0, status.ring));
  }
  return FALLBACK_STATUSES.find((s) => s.key === status.key)?.ring ?? 0;
}

/** Compact code for the lane chip, e.g. "In progress" -> "INPROG". Derived
 *  from the owner's own state name so a renamed lane renames its chip. */
function statusTag(label: string): string {
  const tag = label.replace(/[^a-z0-9]/gi, "").toUpperCase();
  return (tag || "—").slice(0, 6);
}
const MONTH_SHORT = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const MONTH_TITLE = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/* ---------------------------------------------------------------------------
   Relation + recurrence vocabulary. The card detail endpoint returns the raw
   row (legacy `assignedTo`, no derived `blocked`), while the board load and
   every PATCH answer with the enriched shape — so both are modelled here and
   read through the helpers below.
   ------------------------------------------------------------------------- */

type PeekCard = Card & {
  tags?: string[] | null;
  assignees?: string[] | null;
  assigneeNames?: Record<string, string> | null;
  blockedBy?: string[] | null;
  blocked?: boolean;
  /** minutes after each occurrence's own createdAt (null = absolute dates) */
  dueOffsetMinutes?: number | null;
  remindOffsetMinutes?: number | null;
};

/** Multi-assignees with the legacy single-value column as the fallback. */
function effectiveAssignees(card: PeekCard): string[] {
  if (card.assignees && card.assignees.length) return card.assignees;
  if (card.assignedTo) return [card.assignedTo];
  return [];
}

/* ---------------------------------------------------------------------------
   Relative deadlines kept from the old recurrence flow. The deadline is
   stored as MINUTES AFTER THE CARD IS CREATED (dueOffsetMinutes /
   remindOffsetMinutes). New occurrences are ordinary cards with absolute
   dates; only cards that carry a stored offset still render it, so nothing
   depends on a per-card repeat rule any more.
   ------------------------------------------------------------------------- */

/** Same one-year bound the server validates: 525600 minutes. */
const MAX_OFFSET_MINUTES = 525600;

/** now + offset, rounded to a whole minute so the absolute reads clean. */
function isoAfter(minutes: number): string {
  return new Date(Math.floor(Date.now() / 60000) * 60000 + minutes * 60000).toISOString();
}

/** Stored minutes -> editor unit: whole days at one day or more, else hours. */
function offsetUnitOf(minutes: number): "h" | "d" {
  return minutes >= 1440 && minutes % 1440 === 0 ? "d" : "h";
}

/** Editor value for a stored offset (short decimals only). */
function offsetDraftOf(minutes: number, unit: "h" | "d"): string {
  const value = unit === "d" ? minutes / 1440 : minutes / 60;
  return String(Math.round(value * 10000) / 10000);
}

/** Body form: "8 hours", "1 day", "45 minutes". */
function offsetWords(minutes: number): string {
  if (minutes % 1440 === 0) {
    const n = minutes / 1440;
    return `${n} ${n === 1 ? "day" : "days"}`;
  }
  if (minutes % 60 === 0) {
    const n = minutes / 60;
    return `${n} ${n === 1 ? "hour" : "hours"}`;
  }
  return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
}

/** Typed number -> whole minutes, or the inline hint. Nothing unparseable or
 *  out of range is ever sent, so the server can never answer 400. */
function parseOffset(raw: string, unit: "h" | "d"): { minutes: number } | { error: string } {
  const text = raw.trim();
  if (!text) return { error: "Enter a number, for example 8" };
  if (text.startsWith("-")) return { error: "Must be 0 or more" };
  if (!/^\d*\.?\d+$/.test(text)) return { error: "Use numbers only, for example 8" };
  const minutes = Math.round(Number(text) * (unit === "d" ? 1440 : 60));
  if (!Number.isFinite(minutes) || minutes < 0) return { error: "Must be 0 or more" };
  if (minutes > MAX_OFFSET_MINUTES) {
    return { error: unit === "d" ? "Max 365 days" : "Max 8760 hours" };
  }
  return { minutes };
}

/** Default offset when a rule first turns on: the existing due date's own
 *  distance from now, or one day when there is no usable date. */
function deriveDueOffset(iso: string | null | undefined): number {
  if (!iso) return 1440;
  const at = new Date(iso).getTime();
  if (Number.isNaN(at)) return 1440;
  const minutes = Math.round((at - Date.now()) / 60000);
  return minutes >= 1 && minutes <= MAX_OFFSET_MINUTES ? minutes : 1440;
}

/** Reminder default follows the due offset and never lands after the deadline. */
function deriveRemindOffset(dueMinutes: number, iso: string | null | undefined): number {
  const fallback = Math.max(0, Math.min(dueMinutes, Math.max(60, dueMinutes - 60)));
  if (!iso) return fallback;
  const at = new Date(iso).getTime();
  if (Number.isNaN(at)) return fallback;
  const minutes = Math.round((at - Date.now()) / 60000);
  if (minutes < 0 || minutes > MAX_OFFSET_MINUTES) return fallback;
  return Math.min(minutes, dueMinutes);
}

function formatDue(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso.slice(0, 10);
  const month = MONTH_SHORT[Number(m[2]) - 1] ?? m[2];
  return `${Number(m[3])} ${month}`;
}

/** Human date for the brief: "Oct 28". */
function formatDay(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso.slice(0, 10);
  return `${MONTH_TITLE[Number(m[2]) - 1] ?? m[2]} ${Number(m[3])}`;
}

/** Comment stamp: "Oct 26 · 09:14". */
function stamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${MONTH_TITLE[d.getMonth()]} ${d.getDate()} · ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function relTime(iso: string, seen: Date): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const diff = Math.max(0, seen.getTime() - t);
  const min = Math.round(diff / 60_000);
  if (min < 1) return "now";
  if (min < 60) return `${min}m ago`;
  const hrs = Math.round(min / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return formatDue(iso);
}

/** Time-of-day for the reminder dial: "09:00". */
function clockOf(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function initialsOf(name: string | null | undefined, fallback: string): string {
  const clean = (name ?? "").trim();
  if (!clean) return fallback;
  const parts = clean.split(/\s+/).slice(0, 2);
  const letters = parts.map((p) => p[0] ?? "").join("");
  return (letters || fallback).toUpperCase();
}

/* ---------------------------------------------------------------------------
   Hand-typed dates + the tag-colour vocabulary.
   ------------------------------------------------------------------------- */

/** Hint shown under the due field when the text won't parse. */
const DATE_HINT = "Not a date, try 2026-10-30";
const MONTH_INPUTS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** 0-based month for a typed month name ("Oct", "october"), else null. */
function monthIndexOf(name: string): number | null {
  const key = name.slice(0, 3).toLowerCase();
  const idx = MONTH_INPUTS.indexOf(key);
  return idx >= 0 ? idx : null;
}

/** UTC-midnight ISO for a (y, m, d) triple, null when the day doesn't exist. */
function dayIso(y: number, m: number, d: number): string | null {
  if (!Number.isInteger(y) || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString();
}

/**
 * Parse what the user typed into the due field. Accepts ISO (2026-10-30, with
 * or without a time), day-first numeric (30.10.2026 / 30/10/2026 — the local
 * convention, so ambiguous input reads day-first) and month-name forms
 * ("30 Oct", "Oct 30, 2026"). Returns the same UTC-midnight ISO the calendar
 * sheet commits, or null when unparseable — the caller then keeps the typed
 * text on screen, shows an inline hint, and leaves the card's date untouched.
 */
function parseDayInput(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/.exec(v);
  if (iso) return dayIso(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const numeric = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(v);
  if (numeric) return dayIso(Number(numeric[3]), Number(numeric[2]), Number(numeric[1]));
  const year = new Date().getFullYear();
  const dayFirst = /^(\d{1,2})\s+([A-Za-z]{3,})\.?(?:\s+(\d{4}))?$/.exec(v);
  if (dayFirst) {
    const month = monthIndexOf(dayFirst[2]);
    if (month !== null) return dayIso(Number(dayFirst[3] ?? year), month + 1, Number(dayFirst[1]));
  }
  const monthFirst = /^([A-Za-z]{3,})\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?$/.exec(v);
  if (monthFirst) {
    const month = monthIndexOf(monthFirst[1]);
    if (month !== null) return dayIso(Number(monthFirst[3] ?? year), month + 1, Number(monthFirst[2]));
  }
  return null;
}

/* Tag colour tones: names are what prefs.tagColors stores, the colours are
   existing tokens — no literal hex is ever written for a tag. */
const TAG_TONES = ["ice", "teal", "amber", "rose"] as const;
type TagTone = (typeof TAG_TONES)[number];
const TONE_LABELS: Record<TagTone, string> = { ice: "Ice", teal: "Teal", amber: "Amber", rose: "Rose" };

/** Unknown or unset tones fall back to "default" = today's ice look. */
function toneClassOf(tagColors: Record<string, string>, tag: string): string {
  const tone = tagColors[tag];
  return tone && (TAG_TONES as readonly string[]).includes(tone) ? tone : "default";
}

/** Same leniency as the vault's picker: the browser decides whether a stored
    string is a colour, so no format policing of user data here either. */
function cssAcceptsColour(value: string): boolean {
  if (typeof CSS === "undefined" || typeof CSS.supports !== "function") {
    return /^#[0-9a-f]{3,8}$/i.test(value);
  }
  return CSS.supports("color", value);
}

/** A stored tag colour the four tone names cannot paint: the vault writes raw
    colours into prefs.tagColors, and those have to reach this brief the same
    way. A tone name (or an unusable value) returns null so the caller keeps
    today's class-based rendering untouched, and no hex literal is written
    anywhere in this file for a tag. */
function storedTagColour(tagColors: Record<string, string>, tag: string): string | null {
  const raw = tagColors[tag];
  if (!raw || (TAG_TONES as readonly string[]).includes(raw)) return null;
  return cssAcceptsColour(raw) ? raw : null;
}

/** Multi-select toggle used by the tag and blocker rows. */
function toggleIn(list: string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

/** Placement for the portalled chip dropdown, measured from its trigger. */
type SheetPos = {
  left: number;
  width: number;
  up: boolean;
  top: number;
  bottom: number;
  maxH: number;
};

export type CardPeekProps = {
  cardId: string;
  onClose: () => void;
  /** Optional escape hatch: hand the fully-loaded card to the edit modal. */
  onEdit?: (card: Card) => void;
  /** Called after any persisted change (comment/link/counting edits included). */
  onChanged?: () => void;
  /** Opening a card is reading it: fired once per open so the board can clear
   *  that card's unread glow in place, without waiting for a reload. */
  onRead?: (cardId: string) => void;
  /** The board's own states — lane names, chips and the gauge all read from
   *  them rather than a hardcoded five-lane table. */
  cardStatuses?: BoardStatus[];
};

export const PEEK_CSS = `
.pk-overlay {
  position: fixed;
  inset: 0;
  z-index: 960;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px 18px;
  background: rgba(233, 240, 247, 0.55);
  backdrop-filter: blur(8px) saturate(115%);
  -webkit-backdrop-filter: blur(8px) saturate(115%);
  overflow-y: auto;
}
.pk-pane {
  --pk-ink: #0e1b28;
  --pk-ink-2: #33475c;
  --pk-ink-3: #5f748a;
  --pk-ink-4: #8ea2b6;
  --pk-ice: #0ea5e9;
  --pk-ice-bright: #22d3ee;
  --pk-ice-deep: #0369a1;
  --pk-hair: #d7e1ec;
  --pk-hair-2: #e6edf5;
  --pk-hair-3: #c3d2e2;
  --pk-panel: #ffffff;
  --pk-panel-2: #f7fafd;
  --pk-panel-3: #eef3f9;
  --pk-rose: #e11d48;
  --pk-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --pk-mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
  position: relative;
  width: min(900px, 100%);
  max-height: min(88vh, 880px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  color: var(--pk-ink);
  font-family: var(--pk-sans);
  font-size: 14px;
  line-height: 1.5;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.95), rgba(247, 250, 253, 0.97));
  border: 1px solid rgba(195, 210, 226, 0.9);
  border-radius: 12px;
  box-shadow: 0 2px 6px rgba(15, 32, 52, 0.08), 0 40px 90px -40px rgba(14, 42, 70, 0.6), 0 0 0 4px rgba(255, 255, 255, 0.25);
  outline: none;
}
.pk-pane * { box-sizing: border-box; }

/* ---------------- header ---------------- */
.pk-head {
  flex: none;
  display: flex;
  align-items: flex-start;
  gap: 16px;
  padding: 13px 24px 11px;
  border-bottom: 1px solid var(--pk-hair);
}
.pk-headmain { min-width: 0; flex: 1 1 auto; }
.pk-eb {
  font-family: var(--pk-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.3em;
  text-transform: uppercase;
  color: var(--pk-ice-deep);
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 5px;
}
.pk-eb::before { content: ""; width: 22px; height: 1px; background: var(--pk-ice); flex: none; }
.pk-eb .ref { color: var(--pk-ink-4); letter-spacing: 0.14em; }
.pk-h1 { margin: 0; font-size: inherit; font-weight: inherit; line-height: inherit; min-width: 0; }
.pk-title {
  appearance: none;
  display: inline;
  max-width: 100%;
  margin: 0;
  padding: 0 0 2px;
  border: none;
  border-bottom: 1px solid transparent;
  background: transparent;
  font-family: var(--pk-sans);
  font-size: 24px;
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 1.15;
  color: var(--pk-ink);
  text-align: left;
  cursor: text;
  transition: border-color 0.15s, background 0.15s;
  border-radius: 2px;
}
.pk-title:hover { border-bottom-color: var(--pk-ice); background: rgba(14, 165, 233, 0.04); }
.pk-title:focus-visible { outline: none; border-bottom-color: var(--pk-ice); background: rgba(14, 165, 233, 0.06); }
.pk-title-in {
  width: 100%;
  margin: 0;
  padding: 0 0 2px;
  border: none;
  border-bottom: 1px solid var(--pk-ice);
  background: rgba(255, 255, 255, 0.8);
  font-family: var(--pk-sans);
  font-size: 24px;
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 1.15;
  color: var(--pk-ink);
  outline: none;
  border-radius: 2px;
}
.pk-tools { margin-left: auto; display: flex; align-items: center; gap: 6px; flex: none; }
.pk-tool {
  appearance: none;
  width: 30px;
  height: 30px;
  padding: 0;
  display: grid;
  place-items: center;
  border: 1px solid transparent;
  border-radius: 7px;
  background: none;
  color: var(--pk-ink-4);
  cursor: pointer;
  transition: color 0.15s, background 0.15s, border-color 0.15s, box-shadow 0.15s;
}
.pk-tool svg { width: 15px; height: 15px; stroke: currentColor; fill: none; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
.pk-tool:hover { color: var(--pk-rose); background: #fff; border-color: var(--pk-hair); box-shadow: 0 2px 5px -3px rgba(14, 42, 70, 0.35); }
.pk-tool.x:hover { color: var(--pk-ink); }
.pk-tool.armed { color: var(--pk-rose); background: #fff5f7; border-color: rgba(225, 29, 72, 0.35); width: auto; padding: 0 9px; font-family: var(--pk-mono); font-size: 9px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; }
.pk-tool:focus-visible { outline: 2px solid var(--pk-ice); outline-offset: 2px; }
.pk-tool-txt { width: auto; padding: 0 10px; font-family: var(--pk-mono); font-size: 9.5px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--pk-ink-3); }
.pk-tool-txt:hover { color: var(--pk-ice-deep); }

.pk-err {
  margin: 10px 24px 0;
  padding: 7px 10px;
  border: 1px solid #fecaca;
  border-radius: 6px;
  background: #fef2f2;
  font-size: 12px;
  color: #b91c1c;
}
.pk-loading {
  margin: 22px 26px 26px;
  font-family: var(--pk-mono);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--pk-ink-4);
}

/* ---------------- body: brief + dock + comments ----------------
   Stage 31B: the body is two columns. The LEFT one (.pk-left) holds the grey
   dock field, then the description and the footer, scrolling as a unit; the
   RIGHT one is the comments compartment, full height. The chip bar sits above
   both, spanning the whole popup. */
.pk-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 42%);
  flex: 1 1 auto;
  /* the dock, description and footer need this much before the comments do */
  min-height: 300px;
  overflow: hidden;
}
.pk-left {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.pk-brief { padding: 16px 26px 20px; min-width: 0; }

/* the chip bar: five chips, one line, whole popup width, divider beneath.
   Chips are measured at 13px above / 14px below the hairline. */
.pk-strip {
  flex: none;
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 8px;
  padding: 13px 26px 14px;
  border-bottom: 1px solid var(--pk-hair);
  overflow: hidden;
}
.pk-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--pk-hair-3);
  border-radius: 4px;
  background: var(--pk-panel);
  padding: 3px 9px;
  font-family: var(--pk-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--pk-ink-3);
}
.pk-chip.high { color: #9a3412; background: #fff7ed; border-color: #fed7aa; }
.pk-chip.ghost { color: var(--pk-ink-4); border-style: dashed; background: transparent; }
.pk-chip i { width: 5px; height: 5px; border-radius: 50%; background: currentColor; flex: none; }

.pk-lab {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin: 0 0 7px;
  font-family: var(--pk-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.26em;
  text-transform: uppercase;
  color: var(--pk-ink-4);
}
.pk-lab .mut { letter-spacing: 0.06em; font-weight: 400; text-transform: none; color: var(--pk-ink-4); }
.pk-desc {
  width: 100%;
  min-height: 74px;
  max-height: var(--pk-desc-cap);
  padding: 2px 0 6px;
  border: none;
  border-bottom: 1px solid transparent;
  border-radius: 2px;
  background: transparent;
  font-family: var(--pk-sans);
  font-size: 13.5px;
  line-height: 1.65;
  color: var(--pk-ink-2);
  resize: none;
  overflow-y: hidden;
  outline: none;
  transition: border-color 0.15s, background 0.15s;
}
.pk-desc:hover { border-bottom-color: var(--pk-hair-3); }
.pk-desc:focus { border-bottom-color: var(--pk-ice); background: rgba(14, 165, 233, 0.03); }
.pk-desc::placeholder { color: var(--pk-ink-4); }
/* A long description clamps at the cap and the toggle underneath opens the
   whole text in place (the sheet scrolls, the field never does).
   The cap here mirrors the one measureDesc() reads: 340 desktop / 240 phone. */
.pk-desc.is-open { max-height: none; }
/* --pk-desc-cap is the single source of truth for the clamp (the phone sheet
   below overrides it to 240) and it is what the fade below hangs off. */
.pk-desc-wrap { display: block; position: relative; --pk-desc-cap: 340px; }
/* A cap should read as intentional rather than cut off: while the field is
   clamped and unopened its last strip dissolves into the panel right above the
   toggle. The node only renders in that state (a short or an expanded
   description never gets one), and pointer-events: none keeps the text under it
   clickable so the caret can still be placed there. */
.pk-desc-fade {
  position: absolute;
  left: 0;
  right: 0;
  top: calc(var(--pk-desc-cap) - 44px);
  height: 44px;
  pointer-events: none;
  background: linear-gradient(to bottom, transparent, var(--pk-panel));
}
.pk-desc-more {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin: 1px 0 0;
  padding: 0 2px 0 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  min-height: 28px;
  font-family: var(--pk-mono);
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--pk-ice-deep);
  cursor: pointer;
  transition: color 0.15s;
}
.pk-desc-more:hover { color: var(--pk-ice); }
.pk-desc-more:focus-visible { outline: 2px solid var(--pk-ice); outline-offset: 2px; }
.pk-desc-more svg {
  width: 11px;
  height: 11px;
  flex: none;
  fill: none;
  stroke: currentColor;
  stroke-width: 2.4;
  stroke-linecap: round;
  stroke-linejoin: round;
  transition: transform 0.15s;
}
.pk-desc-more[aria-expanded="true"] svg { transform: rotate(180deg); }

.pk-gap { height: 22px; }
.pk-sechead { display: flex; align-items: center; gap: 8px; margin-bottom: 7px; }
.pk-sechead .pk-lab { margin: 0; }
/* the description header anchors the Links dropdown (stage 31B); the label
   takes the first line and the Files + Links chips sit on their own line
   below it, left-aligned as a pair, with each dropdown hanging under its chip */
.pk-deschead { position: relative; flex-wrap: wrap; }
.pk-deschead .pk-lab { flex: 1 0 100%; }
.pk-linkchip { margin-left: auto; flex: none; }
.pk-deschead .pk-linkchip { margin-left: 0; }
.pk-deschead .pk-filespanel,
.pk-deschead .pk-linkspanel { left: 0; right: auto; }
.pk-linkspanel {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  width: 326px;
  z-index: 6;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 11px 12px 10px;
  border: 1px solid var(--pk-hair-3);
  border-radius: 10px;
  background: var(--pk-panel);
  box-shadow: 0 18px 40px rgba(15, 32, 52, 0.18);
}
.pk-linklist { position: relative; }
.pk-linkscroll {
  max-height: min(292px, 42vh);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
.pk-linkscroll::-webkit-scrollbar { width: 8px; }
.pk-linkscroll::-webkit-scrollbar-track { background: transparent; }
.pk-linkscroll::-webkit-scrollbar-thumb { background: rgba(14, 165, 233, 0.3); border-radius: 99px; }
.pk-linkscroll::-webkit-scrollbar-thumb:hover { background: rgba(14, 165, 233, 0.5); }
.pk-linkfade {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 26px;
  pointer-events: none;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0), var(--pk-panel));
}
.pk-linkrows { display: flex; flex-direction: column; gap: 6px; }
/* every row is the panel width, one line, ellipsised; the hover sticker shows
   the whole title (max-width 340px) */
.pk-linkrow { position: relative; display: block; width: 100%; }
.pk-linkrow .lc-chip { display: flex; width: 100%; }
.pk-linkrow::after {
  content: attr(data-full);
  position: absolute;
  left: 0;
  top: calc(100% + 6px);
  width: max-content;
  max-width: 340px;
  padding: 4px 8px;
  border: 1px solid var(--pk-hair-3);
  border-radius: 4px;
  background: var(--pk-panel-3);
  box-shadow: 0 8px 18px rgba(15, 32, 52, 0.12);
  font-family: var(--pk-mono);
  font-size: 10px;
  color: var(--pk-ink-2);
  white-space: normal;
  overflow-wrap: anywhere;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.12s ease;
  z-index: 2;
}
.pk-linkrow:hover::after,
.pk-linkrow:focus-within::after { opacity: 1; }
.pk-linkspanel-foot {
  display: flex;
  justify-content: flex-end;
  padding-top: 7px;
  border-top: 1px solid var(--pk-hair-2);
}
.pk-add {
  appearance: none;
  margin-left: auto;
  padding: 2px 8px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  font-family: var(--pk-mono);
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--pk-ink-4);
  cursor: pointer;
  transition: color 0.15s, background 0.15s, border-color 0.15s;
}
.pk-add:hover { color: var(--pk-ice-deep); background: rgba(14, 165, 233, 0.08); border-color: rgba(14, 165, 233, 0.28); }
.pk-add:focus-visible { outline: 2px solid var(--pk-ice); outline-offset: 2px; }

.pk-links { border: 1px solid var(--pk-hair-2); border-radius: 7px; background: var(--pk-panel); overflow: hidden; }
/* the due / reminder editors open inside the chip dropdown (stage 31B) */
.pk-dvedit { display: flex; flex-direction: column; gap: 7px; padding: 10px 10px 9px; }
.pk-chipsheet .pk-dv { display: flex; width: 100%; }
.pk-chipsheet > .pk-dv-err,
.pk-chipsheet > .pk-rel-next { margin: 5px 10px 0; }
.pk-link { display: flex; align-items: center; gap: 6px; padding: 6px 8px 6px 12px; border-bottom: 1px solid var(--pk-hair-2); transition: background 0.15s; }
.pk-link:last-child { border-bottom: none; }
.pk-link:hover { background: #f4fafe; }
.pk-link-open {
  appearance: none;
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 1 1 auto;
  min-width: 0;
  padding: 3px 0;
  border: none;
  background: none;
  text-align: left;
  cursor: pointer;
}
.pk-link-open:focus-visible { outline: 2px solid var(--pk-ice); outline-offset: 2px; border-radius: 3px; }
.pk-link-open svg { width: 13px; height: 13px; flex: none; stroke: var(--pk-ice); fill: none; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
.pk-pill {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  padding: 2px 8px;
  border: 1px solid var(--pk-hair-2);
  border-radius: 4px;
  background: var(--pk-panel-3);
  font-family: var(--pk-mono);
  font-size: 10.5px;
  color: var(--pk-ink-2);
}
.pk-pill b { flex: none; font-weight: 600; color: var(--pk-ice-deep); }
.pk-pill span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pk-link-x {
  appearance: none;
  flex: none;
  width: 22px;
  height: 22px;
  padding: 0;
  display: grid;
  place-items: center;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--pk-ink-4);
  cursor: pointer;
  font-family: var(--pk-mono);
  font-size: 9px;
  letter-spacing: 0.02em;
}
.pk-link-x svg { width: 11px; height: 11px; stroke: currentColor; fill: none; stroke-width: 1.8; stroke-linecap: round; }
.pk-link-x:hover { color: var(--pk-rose); background: rgba(225, 29, 72, 0.08); }
.pk-link-x.armed { width: auto; padding: 0 6px; color: var(--pk-rose); background: rgba(225, 29, 72, 0.09); font-size: 8px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; }
.pk-link-x:focus-visible { outline: 2px solid var(--pk-ice); outline-offset: 1px; }
.pk-links-empty { margin: 0; font-size: 12px; color: var(--pk-ink-4); }

/* Files panel: the Links dropdown's twin, so the two chips share one look. */
.pk-filespanel {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  width: 326px;
  z-index: 6;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 11px 12px 10px;
  border: 1px solid var(--pk-hair-3);
  border-radius: 10px;
  background: var(--pk-panel);
  box-shadow: 0 18px 40px rgba(15, 32, 52, 0.18);
}
.pk-filelist { display: flex; flex-direction: column; gap: 8px; }
.pk-filecard {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}
.pk-filethumb {
  appearance: none;
  flex: none;
  padding: 0;
  border: none;
  background: none;
  cursor: zoom-in;
  display: grid;
  place-items: center;
}
.pk-filethumb img {
  display: block;
  max-height: 120px;
  max-width: 150px;
  object-fit: contain;
  border: 1px solid var(--pk-hair-3);
  border-radius: 6px;
  background: var(--pk-panel-3);
}
.pk-filethumb:focus-visible { outline: 2px solid var(--pk-ice); outline-offset: 2px; border-radius: 6px; }
.pk-filerow {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  padding: 2px 0;
}
.pk-filekind {
  flex: none;
  min-width: 34px;
  padding: 3px 5px;
  border: 1px solid var(--pk-hair-2);
  border-radius: 4px;
  background: var(--pk-panel-3);
  font-family: var(--pk-mono);
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: var(--pk-ice-deep);
  text-align: center;
}
.pk-filemeta { display: flex; flex-direction: column; min-width: 0; flex: 1 1 auto; }
.pk-filename {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  color: var(--pk-ink-2);
}
.pk-filesize {
  font-family: var(--pk-mono);
  font-size: 10px;
  color: var(--pk-ink-4);
}
.pk-filedrop {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--pk-hair-2);
  transition: background 0.15s, border-color 0.15s;
}
.pk-filedrop.over {
  background: rgba(14, 165, 233, 0.07);
  border-color: rgba(14, 165, 233, 0.3);
  border-radius: 6px;
}
.pk-filedrop .pk-add { margin-left: 0; flex: none; }
.pk-filedrop .pk-add:disabled { opacity: 0.55; cursor: progress; }
.pk-filedrop > span { font-size: 10px; color: var(--pk-ink-4); line-height: 1.3; }

.pk-linkform {
  margin-top: 7px;
  padding: 10px 12px;
  display: grid;
  gap: 8px;
  border: 1px solid var(--pk-hair-2);
  border-radius: 7px;
  background: var(--pk-panel-2);
}
.pk-linkform-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.pk-in {
  appearance: none;
  flex: 1 1 140px;
  min-width: 0;
  padding: 4px 1px;
  border: none;
  border-bottom: 1px solid var(--pk-hair);
  border-radius: 0;
  background: transparent;
  font-family: var(--pk-sans);
  font-size: 12.5px;
  color: var(--pk-ink);
  outline: none;
}
.pk-in:focus { border-bottom-color: var(--pk-ice); }
.pk-in::placeholder { color: var(--pk-ink-4); }
.pk-kind { display: inline-flex; gap: 2px; flex: none; }
.pk-kind-btn {
  appearance: none;
  padding: 3px 9px;
  border: 1px solid var(--pk-hair-2);
  border-radius: 4px;
  background: var(--pk-panel);
  font-family: var(--pk-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--pk-ink-3);
  cursor: pointer;
}
.pk-kind-btn.on { border-color: #bae6fd; background: #e6f7ff; color: var(--pk-ice-deep); }
.pk-kind-btn:focus-visible { outline: 2px solid var(--pk-ice); outline-offset: 1px; }
.pk-mini {
  appearance: none;
  flex: none;
  padding: 4px 11px;
  border: 1px solid #bae6fd;
  border-radius: 4px;
  background: #e6f7ff;
  font-family: var(--pk-mono);
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--pk-ice-deep);
  cursor: pointer;
}
.pk-mini:hover { background: #d6f0ff; }
.pk-mini:focus-visible { outline: 2px solid var(--pk-ice); outline-offset: 1px; }

.pk-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  margin-top: 16px;
  font-family: var(--pk-mono);
  font-size: 8.5px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--pk-ink-4);
}
.pk-meta b { font-weight: 600; color: var(--pk-ink-3); letter-spacing: 0.04em; }

/* delete: a labelled 40px target at the foot of the brief, a whole pane away
   from Close instead of 6px beside it */
.pk-dangerrow {
  display: flex;
  justify-content: flex-start;
  margin-top: 18px;
  padding-top: 14px;
  border-top: 1px solid var(--pk-hair-2);
}
.pk-danger {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 40px;
  padding: 0 13px;
  border: 1px solid var(--pk-hair);
  border-radius: 8px;
  background: var(--pk-panel);
  color: var(--pk-ink-3);
  font-family: var(--pk-mono);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  cursor: pointer;
  transition: color 0.15s, background 0.15s, border-color 0.15s;
}
.pk-danger svg {
  width: 15px;
  height: 15px;
  flex: none;
  stroke: currentColor;
  fill: none;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.pk-danger:hover {
  color: var(--pk-rose);
  border-color: var(--pk-rose);
  background: var(--pk-panel-3);
}
.pk-danger:focus-visible { outline: 2px solid var(--pk-ice); outline-offset: 2px; }
/* the second click confirms — same arm-and-confirm contract as before */
.pk-danger.armed {
  color: var(--pk-rose);
  border-color: var(--pk-rose);
  background: var(--pk-panel-3);
}

/* ---------------- instrument dock (stage 31B) ----------------
   Not a widget any more: the whole area above the description is one grey
   field, edge to edge, with no enclosing border, no radius and no inner
   card. STATUS + PRIORITY share the first row, ASSIGNED spans the full width
   below, the SYNCED · AUTOSAVE line closes it — hairlines between sections,
   never box edges around them. */
.pk-dock {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 12px 26px 10px;
  border: none;
  border-radius: 0;
  background: linear-gradient(180deg, rgba(238, 243, 249, 0.72), rgba(230, 237, 245, 0.58));
  backdrop-filter: blur(6px);
}
.pk-dock-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
.pk-dock-row > .pk-dial:first-child { padding-right: 14px; }
.pk-dock-row > .pk-dial + .pk-dial {
  border-left: 1px solid var(--pk-hair-2);
  padding-left: 14px;
}
.pk-dial { min-width: 0; }
.pk-dial--assigned { border-top: 1px solid var(--pk-hair-2); padding-top: 10px; }

/* priority dial: the level SelectSheet plus the pencil that opens the inline
   levels editor (PriorityLevelsEditor) underneath it */
.pk-priorow { display: flex; align-items: stretch; gap: 6px; }
.pk-priorow .ss-root { flex: 1 1 auto; min-width: 0; }
.pk-prioedit-btn {
  -webkit-appearance: none; appearance: none;
  flex: none;
  width: 42px; min-height: 42px;
  display: inline-flex; align-items: center; justify-content: center;
  border: 1px solid var(--pk-hair-2);
  border-radius: 10px;
  background: var(--pk-panel);
  color: var(--pk-ink-4);
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s, background 0.15s;
}
.pk-prioedit-btn svg { width: 15px; height: 15px; stroke: currentColor; fill: none; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.pk-prioedit-btn:hover { color: var(--pk-ice-deep); border-color: var(--pk-ice); }
.pk-prioedit-btn:focus-visible { outline: 2px solid var(--pk-ice); outline-offset: 2px; }
.pk-prioedit-btn[aria-expanded="true"] { color: var(--pk-ice-deep); border-color: var(--pk-ice); background: var(--pk-panel-3); }

/* ------------- assigned dial: the multi summary WRAPS instead of clipping ----
   SelectSheet's multi trigger puts the selected chips on ONE line and clips
   whatever does not fit ("Carson Or He…"). In this narrow dock column that
   squeezed two assignees into a single truncated row. Scoped to this dial
   only: the summary becomes a wrapping stack (one name per row), the trigger
   is allowed to grow taller but keeps a 44px tap target, and no chip can ever
   grow past the column width, so nothing scrolls sideways at 390px. */
.pk-dial--assigned .ss-trigger {
  min-height: 42px;
  height: auto;
  align-items: center;
  padding: 8px 11px;
}
.pk-dial--assigned .ss-caret { margin-top: 0; }
/* Assigned is one full-width row now (stage 31B): the chips sit LEFT-ALIGNED
   on a shared line and wrap when they outgrow it, instead of stacking one
   name per row the way SelectSheet's own multi summary does. */
.pk-ss-assigned .ss-value.ss-chips {
  flex: 1 1 auto;
  flex-direction: row;
  flex-wrap: wrap;
  justify-content: flex-start;
  align-items: center;
  align-content: flex-start;
  gap: 4px 6px;
  white-space: nowrap;
  overflow: visible;
  text-overflow: clip;
}
/* each name keeps its pill but may wrap to its own row; a name longer than the
   column wraps its own text instead of being clipped to an ellipsis */
.pk-ss-assigned .ss-chip {
  flex: 0 0 auto;
  max-width: 100%;
  min-width: 0;
}
.pk-ss-assigned .ss-chip-t {
  white-space: normal;
  overflow: visible;
  text-overflow: clip;
  overflow-wrap: anywhere;
}
/* the clear affordance keeps its place on the wrapped rows and stays tappable */
.pk-ss-assigned.ss-has-clear .ss-value { margin-right: 34px; }
.pk-ss-assigned .ss-clear { width: 28px; height: 28px; right: 30px; }
.pk-k {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 7px;
  margin-bottom: 7px;
  font-family: var(--pk-mono);
  font-size: 8.5px;
  font-weight: 600;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--pk-ink-4);
}
.pk-k::before { content: ""; width: 12px; height: 1px; background: var(--pk-hair-3); flex: none; }
.pk-dialring { display: flex; align-items: center; gap: 11px; }
.pk-gauge {
  width: 40px;
  height: 40px;
  flex: none;
  border-radius: 50%;
  display: grid;
  place-items: center;
  /* The track is a colour of its own, not only the tail of the gradient: if
     --pk-pct is ever missing/invalid the gradient is dropped whole at
     computed-value time, and a fill declared only inside it leaves a hole
     instead of an empty dial. A genuine 0 then paints the full grey track —
     empty by choice, never a broken ring. */
  background-color: var(--pk-hair-2);
  background-image: conic-gradient(from 180deg, var(--pk-ice) 0 var(--pk-pct), var(--pk-hair-2) var(--pk-pct) 100%);
  box-shadow: 0 0 0 1px rgba(195, 210, 226, 0.7);
}
.pk-gauge b {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--pk-panel);
  font-family: var(--pk-mono);
  font-size: 8px;
  font-weight: 600;
  letter-spacing: 0.06em;
  color: var(--pk-ice-deep);
}
.pk-dialring .pk-dv { min-width: 0; }
.pk-dvwrap { flex: 1 1 auto; min-width: 0; }

.pk-hollow {
  position: relative;
  height: 5px;
  margin: 4px 0 7px;
  border: 1px solid var(--pk-hair-3);
  border-radius: 99px;
  background: var(--pk-panel);
  overflow: hidden;
}
.pk-hollow i { position: absolute; left: 0; top: 0; bottom: 0; border-radius: 99px; background: linear-gradient(90deg, var(--pk-ice), var(--pk-ice-bright)); opacity: 0.85; }
.pk-hollow.high i { background: linear-gradient(90deg, #f59e0b, #d97706); }
.pk-hollow::after {
  content: "";
  position: absolute;
  inset: 0;
  background-image: repeating-linear-gradient(90deg, transparent 0 calc(25% - 1px), rgba(195, 210, 226, 0.85) calc(25% - 1px), rgba(195, 210, 226, 0.85) 25%);
  pointer-events: none;
}

/* read-first value: looks like text, native control sits invisibly on top */
.pk-dv {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 1px 2px;
  border-bottom: 1px solid transparent;
  border-radius: 3px;
  transition: border-color 0.15s, background 0.15s;
}
.pk-dv:hover,
.pk-dv:focus-within { border-bottom-color: var(--pk-ice); background: rgba(14, 165, 233, 0.05); }
.pk-dv-txt { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12.5px; font-weight: 600; color: var(--pk-ink); }
.pk-dv-txt.muted { font-weight: 400; color: var(--pk-ink-4); }
.pk-dv-unit { flex: none; font-family: var(--pk-mono); font-size: 10px; font-weight: 400; letter-spacing: 0.06em; color: var(--pk-ink-4); }
.pk-dv-chev { width: 8px; height: 8px; flex: none; stroke: var(--pk-ink-4); fill: none; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; opacity: 0.8; }
.pk-dv-in {
  appearance: none;
  flex: 1 1 auto;
  width: 100%;
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  font-family: var(--pk-sans);
  font-size: 12.5px;
  font-weight: 600;
  color: var(--pk-ink);
  outline: none;
  color-scheme: light;
  cursor: pointer;
}
.pk-dv-in::placeholder { color: var(--pk-ink-4); font-family: var(--pk-mono); font-size: 9.5px; letter-spacing: 0.08em; text-transform: none; }
.pk-dv-hit {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 0;
  border: none;
  background: none;
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: text;
}
.pk-dv-hit:focus-visible { outline: none; }

/* ------------- relative deadline editor (repeat cards only) -------------
   A number plus an Hours / Days toggle, reading minutes after each
   occurrence's own creation. The row lives inside .pk-dv, so it inherits that
   shell's hover / focus hairline and its mobile touch floor. */
.pk-rel { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1 1 auto; }
.pk-rel-in {
  appearance: none;
  flex: 1 1 auto;
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  font-family: var(--pk-sans);
  font-size: 12.5px;
  font-weight: 600;
  color: var(--pk-ink);
  outline: none;
  color-scheme: light;
  cursor: text;
}
.pk-rel-in::placeholder { color: var(--pk-ink-4); font-family: var(--pk-mono); font-size: 9.5px; letter-spacing: 0.08em; }
.pk-rel-units { display: flex; align-items: stretch; gap: 4px; flex: none; }
.pk-rel-u {
  appearance: none;
  min-height: 40px;
  padding: 0 8px;
  border: 1px solid var(--pk-hair-2);
  border-radius: 8px;
  background: var(--pk-panel);
  font-family: var(--pk-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--pk-ink-4);
  cursor: pointer;
  transition: border-color 0.15s, color 0.15s, background 0.15s;
}
.pk-rel-u:hover { color: var(--pk-ice-deep); border-color: var(--pk-ice); }
.pk-rel-u:focus-visible { outline: 2px solid var(--pk-ice); outline-offset: 2px; }
.pk-rel-u.on {
  color: var(--pk-ice-deep);
  border-color: color-mix(in srgb, var(--pk-ice) 55%, transparent);
  background: var(--pk-panel-3);
}
/* quiet preview of the deadline the next respawn would produce */
.pk-rel-next {
  margin: 5px 0 0;
  font-family: var(--pk-mono);
  font-size: 8.5px;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--pk-ink-4);
}

/* the dock's own footer: a hairline above it, no box around it */
.pk-save {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  padding-top: 7px;
  border-top: 1px solid var(--pk-hair-2);
  font-family: var(--pk-mono);
  font-size: 8.5px;
  font-weight: 600;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--pk-ink-4);
}
.pk-save .led { width: 6px; height: 6px; border-radius: 50%; background: var(--pk-ice-bright); box-shadow: 0 0 0 3px rgba(34, 211, 238, 0.18); flex: none; }

/* ---------------- comments compartment ----------------
   The thread used to be capped at 288px (a 173px reading window), then took a
   row of its own under the detail. It is a FULL-HEIGHT right column now
   (stage 31B): header and composer pinned, the thread scrolls between them. */
.pk-compart {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border-left: 1px solid var(--pk-hair);
  background: rgba(247, 250, 253, 0.6);
}
.pk-comp-head { flex: none; display: flex; align-items: center; gap: 10px; padding: 7px 26px; border-bottom: 1px solid var(--pk-hair-2); }
.pk-comp-head .t { font-family: var(--pk-mono); font-size: 9.5px; font-weight: 600; letter-spacing: 0.26em; text-transform: uppercase; color: var(--pk-ink-2); }
.pk-comp-head .n { font-family: var(--pk-mono); font-size: 9px; font-weight: 600; color: var(--pk-ice-deep); background: #e6f7ff; border: 1px solid #bae6fd; border-radius: 99px; padding: 0 7px; }
.pk-comp-head .quiet { margin-left: auto; font-family: var(--pk-mono); font-size: 8.5px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--pk-ink-4); }
/* No scroll snapping here. With scroll-snap-type: y proximity plus a snap
   target per thread, Chrome settled every wheel notch on the next thread's top:
   a single notch jumped a whole comment (and could even run backwards), and the
   lines in between were never painted — the "scrolling skips lines" report.
   Containment stays; snapping stays gone. */
.pk-comp-scroll { flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
.pk-thread { border-bottom: 1px solid var(--pk-hair-2); }
.pk-thread:last-child { border-bottom: none; }
.pk-comment { display: flex; gap: 11px; padding: 11px 26px; min-width: 0; }
.pk-cavatar {
  width: 26px;
  height: 26px;
  flex: none;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-family: var(--pk-mono);
  font-size: 9.5px;
  font-weight: 600;
  color: #fff;
  background: linear-gradient(140deg, #0ea5e9, #0369a1);
}
.pk-cavatar.alt { background: linear-gradient(140deg, #7c3aed, #0369a1); }
.pk-cmain { min-width: 0; flex: 1 1 auto; }
.pk-cmeta { display: flex; align-items: baseline; gap: 9px; flex-wrap: wrap; }
.pk-who { font-size: 12px; font-weight: 600; color: var(--pk-ink); }
.pk-when { font-family: var(--pk-mono); font-size: 9px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--pk-ink-4); }
.pk-reply-btn {
  appearance: none;
  margin-left: auto;
  padding: 0;
  border: none;
  background: none;
  font-family: var(--pk-mono);
  font-size: 8.5px;
  font-weight: 600;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--pk-ink-4);
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.15s, color 0.15s;
}
.pk-comment:hover .pk-reply-btn,
.pk-comment:focus-within .pk-reply-btn,
.pk-reply-btn:focus-visible { opacity: 1; }
.pk-reply-btn:hover { color: var(--pk-ice-deep); }
.pk-reply-btn:focus-visible { outline: 2px solid var(--pk-ice); outline-offset: 2px; }
/* touch: the hover-only REPLY chip is ~10px tall and carries a 40px hit area;
   vertical-only inset so it cannot steal the neighbouring row's tap */
.pk-reply-btn { position: relative; }
.pk-reply-btn::after { content: ""; position: absolute; inset: -15px -6px; }
.pk-cbody { margin-top: 3px; font-size: 12.5px; line-height: 1.55; color: var(--pk-ink-2); overflow-wrap: anywhere; white-space: pre-wrap; }
.pk-replies { margin-left: 37px; padding: 0 0 2px; position: relative; }
.pk-replies::before { content: ""; position: absolute; left: 0; top: 0; bottom: 10px; width: 1px; background: var(--pk-hair-3); }
.pk-reply { position: relative; padding: 6px 26px 8px 16px; }
.pk-reply::before {
  content: "";
  position: absolute;
  left: 0;
  top: 0;
  width: 10px;
  height: 14px;
  border-left: 1px solid var(--pk-hair-3);
  border-bottom: 1px solid var(--pk-hair-3);
  border-bottom-left-radius: 8px;
}
.pk-reply .pk-cavatar { width: 22px; height: 22px; font-size: 8.5px; }
.pk-empty { margin: 0; padding: 12px 26px; font-size: 12px; color: var(--pk-ink-4); }

.pk-comp-foot { flex: none; border-top: 1px solid var(--pk-hair-2); background: rgba(255, 255, 255, 0.5); }
.pk-replyhint { display: flex; align-items: center; gap: 8px; padding: 7px 26px 0; font-family: var(--pk-mono); font-size: 9px; font-weight: 600; letter-spacing: 0.12em; text-transform: uppercase; color: var(--pk-ice-deep); }
.pk-replyhint button { appearance: none; border: none; background: none; color: var(--pk-ink-4); cursor: pointer; padding: 0 3px; }
.pk-replyhint button:hover { color: var(--pk-rose); }
.pk-replyhint button svg { width: 10px; height: 10px; display: block; stroke: currentColor; fill: none; stroke-width: 2; stroke-linecap: round; }
.pk-composer { display: flex; align-items: flex-end; gap: 10px; padding: 7px 26px 9px; }
.pk-composer .pk-cavatar { width: 22px; height: 22px; font-size: 8.5px; }
.pk-comp-in {
  flex: 1 1 auto;
  min-width: 0;
  max-height: 84px;
  padding: 5px 2px;
  border: none;
  border-bottom: 1px solid var(--pk-hair);
  background: transparent;
  font-family: var(--pk-sans);
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--pk-ink);
  resize: none;
  outline: none;
  transition: border-color 0.15s;
}
.pk-comp-in:focus { border-bottom-color: var(--pk-ice); }
.pk-comp-in::placeholder { color: var(--pk-ink-4); }
.pk-dispatch {
  appearance: none;
  flex: none;
  position: relative;
  /* touch: the mono DISPATCH chip is ~21px tall and carries a 40px hit area */
  padding: 5px 10px;
  border: none;
  border-radius: 4px;
  background: none;
  font-family: var(--pk-mono);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--pk-ice-deep);
  cursor: pointer;
  transition: background 0.15s, color 0.15s;
}
.pk-dispatch:hover { background: rgba(14, 165, 233, 0.1); }
.pk-dispatch:disabled { color: var(--pk-ink-4); background: none; cursor: default; }
.pk-dispatch:focus-visible { outline: 2px solid var(--pk-ice); outline-offset: 1px; }
.pk-dispatch::after { content: ""; position: absolute; inset: -10px -4px; }

/* autosave pips: the footer of a control panel, not a save row */
.pk-footnote {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 26px 6px;
  font-family: var(--pk-mono);
  font-size: 8px;
  line-height: 1.4;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--pk-ink-4);
}

/* The relations fields (tags / blocked by / repeat) moved out of the body and
   into the header chip row (.pk-chipbtn below) — the old .pk-rel block style
   went with them. The .pk-chips / .pk-tag pair that used to repeat the
   assignees under the Assigned SelectSheet went the same way: the trigger is
   now the only place assignees are listed (see .pk-ss-assigned). */

.pk-num {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 9px;
  border: 1px solid var(--pk-hair);
  border-radius: 8px;
  background: #fff;
  font-family: var(--pk-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--pk-ink-4);
}
.pk-num input {
  appearance: none;
  width: 46px;
  min-width: 0;
  padding: 1px 0;
  border: none;
  border-bottom: 1px solid var(--pk-hair);
  background: transparent;
  font-family: var(--pk-mono);
  font-size: 11px;
  font-weight: 600;
  color: var(--pk-ink);
  outline: none;
  color-scheme: light;
}
.pk-num input[type="date"] { width: 116px; }
.pk-num input:focus { border-bottom-color: var(--pk-ice); }
.pk-num:focus-within { border-color: rgba(14, 165, 233, 0.45); }
.pk-repeat-sum {
  margin: 0;
  font-family: var(--pk-mono);
  font-size: 8.5px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--pk-ice-deep);
}
.pk-spawn {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 0 0 10px;
  padding: 5px 10px;
  border: 1px solid rgba(20, 184, 166, 0.32);
  border-radius: 6px;
  background: rgba(20, 184, 166, 0.08);
  font-family: var(--pk-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: #0f766e;
}
.pk-spawn i { width: 5px; height: 5px; border-radius: 50%; background: currentColor; flex: none; }
.pk-chip.blocked { color: #9f1239; background: #fff1f4; border-color: rgba(225, 29, 72, 0.35); }
.pk-pane.is-blocked .pk-head {
  background: linear-gradient(90deg, rgba(225, 29, 72, 0.055), rgba(255, 255, 255, 0) 42%);
  box-shadow: inset 3px 0 0 rgba(225, 29, 72, 0.55);
}
.pk-linkform .ss-root { flex: 1 1 180px; }

/* ------------- header chip row: tags · blocked by · repeat -------------
   Editable chips that sit with .pk-chip (status / priority / due): same
   hairline, same height, same gap — they just carry a caret and a pointer. */
.pk-chipbtn {
  appearance: none;
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  min-height: 23px;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s, color 0.15s, box-shadow 0.15s;
}
.pk-chipbtn:hover {
  color: var(--frost-ice-deep);
  border-color: color-mix(in srgb, var(--frost-ice) 45%, transparent);
  background: var(--frost-ice-wash);
}
.pk-chipbtn:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 2px; }
.pk-chip-lab { color: var(--pk-ink-4); flex: none; }
.pk-chip-txt { color: var(--pk-ink-2); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pk-chip-txt.mut { color: var(--pk-ink-4); font-weight: 400; letter-spacing: 0.06em; text-transform: none; }
.pk-chip-more { color: var(--pk-ink-4); flex: none; }
.pk-chip-chev { width: 8px; height: 8px; flex: none; stroke: currentColor; fill: none; stroke-width: 2.4; stroke-linecap: round; stroke-linejoin: round; opacity: 0.7; }

/* per-tag colour: tone classes read existing tokens only */
.pk-tname { flex: none; min-width: 0; max-width: 104px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pk-tdot { display: inline-block; width: 5px; height: 5px; border-radius: 50%; flex: none; }
.pk-tdot.t-ice, .pk-tdot.t-default { background: var(--frost-ice); }
.pk-tdot.t-teal { background: var(--frost-teal); }
.pk-tdot.t-amber { background: var(--frost-amber); }
.pk-tdot.t-rose { background: var(--frost-rose); }
.pk-tdot.t-default { background: var(--frost-ice-wash); box-shadow: inset 0 0 0 1px var(--frost-ice); }
.pk-tname.t-ice, .pk-tname.t-default { color: var(--frost-ice-deep); }
.pk-tname.t-teal { color: color-mix(in srgb, var(--frost-teal) 55%, var(--frost-ink)); }
.pk-tname.t-amber { color: color-mix(in srgb, var(--frost-amber) 52%, var(--frost-ink)); }
.pk-tname.t-rose { color: color-mix(in srgb, var(--frost-rose) 55%, var(--frost-ink)); }

/* inline validation under the due / repeat-until field */
.pk-dv-err {
  margin: 5px 0 0;
  font-family: var(--pk-mono);
  font-size: 8.5px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  line-height: 1.5;
  color: var(--frost-rose);
}

/* ------------- portalled chip dropdown (tags / blockers / repeat) ------------- */
.pk-chipsheet {
  position: fixed;
  z-index: 1000;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  min-width: 240px;
  overflow: hidden;
  background: color-mix(in srgb, var(--frost-panel-flat) 94%, transparent);
  -webkit-backdrop-filter: blur(18px) saturate(150%);
  backdrop-filter: blur(18px) saturate(150%);
  border: 1px solid var(--frost-hair);
  border-radius: var(--frost-radius-sm);
  box-shadow: var(--frost-shadow-lift);
  color: var(--pk-ink);
  font-family: var(--pk-sans);
  font-size: 13px;
  line-height: 1.45;
}
.pk-chipsheet * { box-sizing: border-box; }
.pk-tsearch {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 8px 10px;
  border-bottom: 1px solid var(--frost-hair);
  background: color-mix(in srgb, var(--frost-panel-flat) 72%, transparent);
}
.pk-tsearch svg { width: 13px; height: 13px; flex: none; stroke: var(--pk-ink-4); fill: none; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
.pk-tsearch input {
  flex: 1 1 auto;
  min-width: 0;
  padding: 2px 0;
  border: none;
  background: transparent;
  outline: none;
  font-family: var(--pk-sans);
  font-size: 12.5px;
  color: var(--pk-ink);
}
.pk-tsearch input::placeholder {
  font-family: var(--pk-mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--pk-ink-4);
}
.pk-sheetlist {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 5px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
.pk-trow {
  appearance: none;
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 34px;
  padding: 5px 8px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  font-family: var(--pk-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--pk-ink-2);
  text-align: left;
  cursor: pointer;
  transition: background 0.12s, border-color 0.12s, color 0.12s;
}
.pk-trow:hover {
  background: var(--frost-ice-wash);
  border-color: color-mix(in srgb, var(--frost-ice) 32%, transparent);
  color: var(--frost-ice-deep);
}
.pk-trow.on { color: var(--pk-ink); }
.pk-trow-t { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pk-trow-meta { flex: none; font-size: 8.5px; letter-spacing: 0.14em; color: var(--pk-ink-4); }
.pk-tcheck { flex: none; width: 11px; height: 11px; stroke: var(--frost-ice-deep); fill: none; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.pk-trow.create {
  color: var(--frost-ice-deep);
  border-style: dashed;
  border-color: color-mix(in srgb, var(--frost-ice) 38%, transparent);
  background: color-mix(in srgb, var(--frost-ice) 6%, transparent);
}
.pk-tswatch {
  appearance: none;
  flex: none;
  width: 15px;
  height: 15px;
  padding: 0;
  border-radius: 4px;
  border: 1px solid color-mix(in srgb, var(--frost-ink) 16%, transparent);
  cursor: pointer;
}
.pk-tswatch.t-ice { background: var(--frost-ice); }
.pk-tswatch.t-teal { background: var(--frost-teal); }
.pk-tswatch.t-amber { background: var(--frost-amber); }
.pk-tswatch.t-rose { background: var(--frost-rose); }
.pk-tswatch.t-default { background: var(--frost-ice-wash); box-shadow: inset 0 0 0 1px var(--frost-ice); }
.pk-ttrash {
  appearance: none;
  flex: none;
  width: 26px;
  height: 26px;
  padding: 0;
  display: grid;
  place-items: center;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--pk-ink-4);
  cursor: pointer;
}
.pk-ttrash svg { width: 13px; height: 13px; stroke: currentColor; fill: none; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
.pk-ttrash:hover { color: var(--frost-rose); background: var(--frost-rose-wash); }
.pk-tswatch:focus-visible, .pk-ttrash:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 1px; }
.pk-tempty {
  margin: 0;
  padding: 12px 8px;
  font-family: var(--pk-mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--pk-ink-4);
  text-align: center;
}

/* per-tag colour palette — tones are token names, never literals */
.pk-palette { display: grid; gap: 9px; padding: 11px 10px; }
.pk-plegend {
  margin: 0;
  font-family: var(--pk-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.2em;
  text-transform: uppercase;
  color: var(--pk-ink-4);
}
.pk-prow { display: flex; flex-wrap: wrap; gap: 6px; }
.pk-pswatch {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 32px;
  padding: 4px 11px;
  border: 1px solid var(--frost-hair);
  border-radius: 6px;
  background: var(--frost-panel-flat);
  font-family: var(--pk-mono);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--pk-ink-3);
  cursor: pointer;
}
.pk-pswatch i { width: 12px; height: 12px; border-radius: 50%; flex: none; }
.pk-pswatch:hover { background: var(--frost-ice-wash); color: var(--frost-ice-deep); }
.pk-pswatch.on {
  border-color: color-mix(in srgb, var(--frost-ice) 55%, transparent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--frost-ice) 22%, transparent);
  color: var(--pk-ink);
}
.pk-pswatch:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 1px; }

/* confirm-before-delete inside the tag sheet */
.pk-tconfirm { display: grid; gap: 9px; padding: 11px 10px; }
.pk-tconfirm p { margin: 0; font-size: 12.5px; line-height: 1.5; color: var(--pk-ink-2); }
.pk-tconfirm p b {
  font-family: var(--pk-mono);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--frost-rose);
}
.pk-tconfirm-acts { display: flex; gap: 8px; flex-wrap: wrap; }
.pk-tbtn {
  appearance: none;
  min-height: 36px;
  padding: 0 13px;
  border: 1px solid var(--frost-hair);
  border-radius: 6px;
  background: var(--frost-panel-flat);
  font-family: var(--pk-mono);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--pk-ink-3);
  cursor: pointer;
}
.pk-tbtn.ghost { background: transparent; }
.pk-tbtn:hover { border-color: color-mix(in srgb, var(--frost-ice) 45%, transparent); color: var(--frost-ice-deep); }
.pk-tbtn.danger {
  border-color: color-mix(in srgb, var(--frost-rose) 45%, transparent);
  background: var(--frost-rose-wash);
  color: color-mix(in srgb, var(--frost-rose) 72%, var(--frost-ink));
}
.pk-tbtn.danger:hover { border-color: var(--frost-rose); background: color-mix(in srgb, var(--frost-rose) 16%, transparent); }
.pk-tbtn:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 1px; }

/* inline result line: how many cards a tag delete touched, or why it failed */
.pk-tnotice {
  margin: 0;
  padding: 7px 9px;
  border-radius: 5px;
  font-family: var(--pk-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  line-height: 1.55;
}
.pk-tnotice.ok {
  border: 1px solid color-mix(in srgb, var(--frost-teal) 40%, transparent);
  background: var(--frost-teal-wash);
  color: color-mix(in srgb, var(--frost-teal) 55%, var(--frost-ink));
}
.pk-tnotice.err {
  border: 1px solid color-mix(in srgb, var(--frost-rose) 40%, transparent);
  background: var(--frost-rose-wash);
  color: color-mix(in srgb, var(--frost-rose) 65%, var(--frost-ink));
}
.pk-sheetfoot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-top: 1px solid var(--frost-hair);
  background: color-mix(in srgb, var(--frost-panel-flat) 66%, transparent);
  font-family: var(--pk-mono);
  font-size: 9px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--pk-ink-4);
}

/* repeat extras (weekday · every · until) live under the rule list */
.pk-xt {
  display: grid;
  gap: 8px;
  padding: 9px 10px;
  border-top: 1px solid var(--frost-hair);
  background: var(--frost-ice-wash);
}
.pk-xrow { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.pk-xk {
  font-family: var(--pk-mono);
  font-size: 8.5px;
  font-weight: 600;
  letter-spacing: 0.2em;
  text-transform: uppercase;
  color: var(--pk-ink-4);
}
.pk-wds { display: flex; gap: 4px; flex-wrap: wrap; }
.pk-wd {
  appearance: none;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 1px solid var(--frost-hair);
  border-radius: 6px;
  background: var(--frost-panel-flat);
  font-family: var(--pk-mono);
  font-size: 10px;
  font-weight: 700;
  color: var(--pk-ink-3);
  cursor: pointer;
}
.pk-wd:hover { border-color: color-mix(in srgb, var(--frost-ice) 45%, transparent); color: var(--frost-ice-deep); }
.pk-wd.on {
  border-color: color-mix(in srgb, var(--frost-ice) 60%, transparent);
  background: var(--frost-ice-wash);
  color: var(--frost-ice-deep);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--frost-ice) 18%, transparent);
}
.pk-wd:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 1px; }
/* ordinals are words ("1st", "Last"), not single letters — same chip, wider */
.pk-wd--word {
  width: auto;
  min-width: 38px;
  padding: 0 9px;
  font-size: 9.5px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.pk-xt .pk-num { background: var(--frost-panel-flat); }
.pk-xt .pk-dv-err { margin: 0; }

@media (max-width: 760px) {
  .pk-overlay { padding: 0; align-items: stretch; }
  .pk-pane { width: 100%; max-height: 100dvh; height: 100%; border-radius: 0; border-left: none; border-right: none; overflow-y: auto; }
  .pk-head { flex: none; padding: 14px 14px 12px; gap: 10px; }
  /* Close is the only icon left in the header; it and the EDIT chip both sit
     on the 44px touch floor */
  .pk-tool { height: 44px; }
  .pk-tool.x { width: 44px; }
  .pk-tool-txt { width: auto; padding: 0 12px; }
  .pk-title, .pk-title-in { font-size: 19px; }
  /* the editable title is a real touch target: 44px tall with vertical
     padding, type stays at 19px (the desktop rule above is untouched) */
  .pk-title { display: inline-flex; align-items: center; min-height: 44px; padding-top: 10px; padding-bottom: 10px; }
  .pk-title-in { min-height: 44px; padding-top: 10px; padding-bottom: 10px; }
  .pk-body { display: block; flex: none; overflow: visible; }
  .pk-left { overflow: visible; }
  .pk-brief { padding: 14px 16px 18px; }
  /* the phone sheet clamps the description lower (240px) so the card header
     stays on screen; the toggle is a real 44px touch target */
  .pk-desc-wrap { --pk-desc-cap: 240px; }
  .pk-desc-more { min-height: 44px; padding-right: 10px; }
  .pk-dock { padding: 11px 16px 10px; }
  .pk-dock-row { grid-template-columns: minmax(0, 1fr); }
  /* Single column: the STATUS/PRIORITY divider is now a horizontal hairline,
     so both sides own 10px of space — the Status gauge row above it and the
     Priority label below it. The rule is no longer owned by one dial and the
     gauge never sits flush on the hairline. Desktop is two columns and
     untouched (14px right gutter on the first dial, vertical rule between). */
  .pk-dock-row > .pk-dial:first-child { padding-right: 0; padding-bottom: 10px; }
  .pk-dock-row > .pk-dial + .pk-dial {
    border-left: none;
    padding-left: 0;
    border-top: 1px solid var(--pk-hair-2);
    padding-top: 10px;
  }
  .pk-dialring { gap: 10px; }
  .pk-compart { border-left: none; border-top: 1px solid var(--pk-hair); }
  .pk-comp-scroll { max-height: none; overflow: visible; }
  .pk-comp-head { padding: 9px 16px; }
  .pk-comment { padding: 10px 16px; gap: 9px; }
  /* the composer textarea computed 37px on a phone: put it on the 44px floor.
     Type size is untouched (12.5px) — only the box grows. */
  .pk-comp-in { min-height: 44px; }
  /* DISPATCH is a real 44px control now, so the old 40px ::after hit area is
     gone — at full height it would overlap the textarea above it. The mono
     label stays 9.5px; only the tap box grows. */
  .pk-dispatch { min-height: 44px; min-width: 44px; }
  .pk-dispatch::after { content: none; }
  .pk-replies { margin-left: 26px; }
  .pk-reply { padding: 6px 16px 8px 12px; }
  .pk-empty { padding: 12px 16px; }
  .pk-composer, .pk-replyhint { padding-left: 16px; padding-right: 16px; }
  .pk-footnote { padding: 2px 16px 8px; }
  .pk-meta { margin-top: 14px; }
  .pk-reply-btn { opacity: 0.7; }

  /* Touch: the editable header chips (Tags / Blocked by / Repeat, i.e.
     .pk-chip.pk-chipbtn) are real 44px controls now, so the old invisible
     41px ::after hit area is gone — at full height it overlapped the row
     below. The 20px row gap stays so the wrapped chips never share a tap
     band; the label is centred by the chip's own inline-flex. */
  .pk-chipbtn { min-height: 44px; padding-left: 13px; padding-right: 13px; }
  .pk-chipbtn::after { content: none; }
  /* the chip bar wraps on a phone — five chips cannot share one 390px line
     without scrolling sideways, which the sheet must never do */
  .pk-strip { flex-wrap: wrap; gap: 20px 12px; padding: 12px 16px; }
  /* the Links panel takes the full content width of the sheet */
  .pk-linkspanel { left: 16px; right: 16px; width: auto; }
  /* both description-header dropdowns: full content width (the deschead
     scoped rule above beats this block without it) */
  .pk-deschead .pk-linkspanel,
  .pk-deschead .pk-filespanel { left: 16px; right: 16px; width: auto; }
  /* small "+ Add" chip adders */
  .pk-add { min-height: 44px; min-width: 44px; }
  /* select-like rows: .ss-trigger (Status BACKLOG / Priority HIGH / Assigned ME)
     is 42px in SelectSheet's own sheet; scoped to the pane so nothing else
     moves. .pk-dv-hit / .pk-dv-in are the Due "Not set" and Reminder rows. */
  .pk-pane .ss-trigger { min-height: 44px; }
  /* SelectSheet's clear × (22x22) is a 44x44 tap box here. The glyph stays
     12px: the button is a grid with place-items:center, so growing the box
     leaves the svg where it was. Absolute at top:50% + translateY(-50%) inside
     .ss-root, so 44px fits the now-44px trigger exactly. right:26px keeps the
     box clear of the caret's 14px band (right:11..25) instead of stealing the
     caret's left sliver — the glyph lands 5px further left, inside the 30px
     margin .ss-has-clear already reserves for it. */
  .pk-pane .ss-clear { width: 44px; height: 44px; right: 26px; padding: 0; }
  .pk-dv-hit, .pk-dv-in { min-height: 44px; }
  .pk-rel-in, .pk-rel-u { min-height: 44px; }
  /* destructive DELETE TASK keeps its width and style, just 4px taller */
  .pk-danger { min-height: 44px; }
  /* dropdown rows and actions clear the 40px touch minimum too */
  .pk-trow { min-height: 44px; }
  .pk-ttrash { width: 44px; height: 44px; }
  .pk-tswatch { width: 18px; height: 18px; }
  .pk-pswatch, .pk-tbtn { min-height: 44px; }
  .pk-wd { width: 44px; height: 44px; }
  .pk-xt .pk-num input { min-height: 44px; }

  /* ---- stage 34A: the composer is a bar at the sheet's edge -------------
     On a phone the thread renders at full height (L2033), so the foot used to
     land after the last comment: 1663px below the fold with 25 comments.

     The scrollport is .pk-pane (L1998, the only scroller here) and the stick
     constraint is .pk-compart's own box, because that is the foot's parent.
     So the bar can only be pinned inside the comments section: while the
     compartment is still below the fold no allowed position is on screen, and
     nothing can float over the dock, the description or the chip bar. Do not
     give .pk-compart an overflow or contain: paint, that would make it the
     scrollport and pin the bar to it instead of to the sheet. */
  .pk-comp-foot {
    position: sticky;
    bottom: 0;
    z-index: 3;
    /* opaque: the desktop value, rgba(255, 255, 255, 0.5), lets the thread
       read through the bar once the bar is over it */
    background: var(--pk-panel);
    /* the home indicator owns the last 34px of a notched iPhone and the field
       must never sit in the swipe zone. env() is 0 without viewport-fit=cover,
       which web/index.html already declares. keyboard-inset-height is Android
       Chrome only (iOS keeps it at 0) and costs nothing where it is unknown. */
    padding-bottom: calc(env(safe-area-inset-bottom, 0px) + env(keyboard-inset-height, 0px));
  }
  /* A hardware-keyboard hint. At 390 it wraps to three lines (52px measured)
     and, pinned, it would sit between the field and the sheet's edge as a
     permanent mono band holding the field 52px off the edge. This is the one
     line here that changes what is on screen rather than where it sits.
     Desktop keeps it. */
  .pk-footnote { display: none; }
  /* The pane is the only scroller on a phone; contain stops the sheet's own
     rubber-band from lifting the pinned bar off its edge at max scroll. */
  .pk-pane { overscroll-behavior-y: contain; }
}
@media (hover: none) {
  .pk-reply-btn { opacity: 0.7; }
  /* touch pads wider than the 760px sheet still get the 44px toggle */
  .pk-desc-more { min-height: 44px; }
}
`;

export function CardPeek({ cardId, onClose, onEdit, onChanged, onRead, cardStatuses }: CardPeekProps) {
  const navigate = useNavigate();
  const { t } = useI18n();
  /** The board's own lanes, in order. Falls back to the default four while a
   *  surface has no board to read (the preview route). */
  const laneStatuses = useMemo(() => cardStatuses ?? FALLBACK_STATUSES, [cardStatuses]);
  /* What the "user" assignee id reads as: the signed-in person's own name, or
     "Me" until the profile has one. Display only — the id stays "user". */
  const { user } = useAuth();
  const selfName = user?.displayName?.trim() || "Me";
  const [card, setCard] = useState<PeekCard | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  /** Sibling cards of the same board: blocker choices + the tag vocabulary. */
  const [boardCards, setBoardCards] = useState<PeekCard[]>([]);
  /** A recurring card completed here spawns its successor; this is the notice. */
  const [spawned, setSpawned] = useState<PeekCard | null>(null);
  const [comments, setComments] = useState<CardComment[]>([]);
  const [links, setLinks] = useState<CardLink[]>([]);
  /* Files attached to this card: images render as thumbnails, PDFs and the
     other document types as rows. The panel is the Files chip beside Links. */
  const [attachments, setAttachments] = useState<PeekAttachment[]>([]);
  const [filesOpen, setFilesOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [fileDropOver, setFileDropOver] = useState(false);
  const filesChipRef = useRef<HTMLButtonElement | null>(null);
  const filesInputRef = useRef<HTMLInputElement | null>(null);
  /* Two-way relations from the symmetric `links` table (task/page/event). The
     server already dropped any row whose target no longer resolves, so a chip
     here always points at something real. */
  const [relations, setRelations] = useState<LinkRel[]>([]);
  /* Legacy page links survived the Workstation removal: page-kind relations and
     `page:` hrefs are hidden rather than rendered as dead destinations. */
  const visibleRelations = relations.filter((rel) => rel.kind !== "page");
  const visibleLinks = links.filter((link) => !link.href.startsWith("page:"));
  const [linkFormOpen, setLinkFormOpen] = useState(false);
  /* The Links chip on the description header opens a dropdown panel instead of
     an inline block (stage 31B): `linksOpen` is the panel, `linkScrollable`
     records whether its list really overflows, so the bottom fade only shows
     when there is more list than panel. */
  const [linksOpen, setLinksOpen] = useState(false);
  const [linkScrollable, setLinkScrollable] = useState(false);
  const linkChipRef = useRef<HTMLButtonElement | null>(null);
  const linkScrollRef = useRef<HTMLDivElement | null>(null);
  const [armedLinkId, setArmedLinkId] = useState<string | null>(null);
  const [armedDelete, setArmedDelete] = useState(false);
  /* due-date text editor: draft + inline validation (typing must survive
     blur / Enter instead of being silently dropped like the old date input) */
  const [dueDraft, setDueDraft] = useState("");
  const [dueError, setDueError] = useState<string | null>(null);
  /* relative deadline editor (repeat cards): number + Hours / Days, with the
     same draft + inline hint contract as the absolute date editor above */
  const [dueRelDraft, setDueRelDraft] = useState("");
  const [dueRelUnit, setDueRelUnit] = useState<"h" | "d">("h");
  const [remRelDraft, setRemRelDraft] = useState("");
  const [remRelUnit, setRemRelUnit] = useState<"h" | "d">("h");
  const [remError, setRemError] = useState<string | null>(null);
  /* the unit buttons share one row with the number: focus moving between them
     is a single edit, so the row ref keeps one blur from firing twice, and the
     sent-key refs make a duplicate commit a no-op instead of a second PATCH */
  const dueUnitRef = useRef<HTMLDivElement | null>(null);
  const remUnitRef = useRef<HTMLDivElement | null>(null);
  const dueSentRef = useRef<string | null>(null);
  const remSentRef = useRef<string | null>(null);
  /* header chip dropdown (tags · blocked by · repeat · due · reminder),
     portalled to body; Due and Reminder carry their editors in here now that
     they are chips instead of dock dials */
  const [chipSheet, setChipSheet] = useState<
    "tags" | "blockers" | "due" | "remind" | null
  >(null);
  const [chipPos, setChipPos] = useState<SheetPos | null>(null);
  const [chipQuery, setChipQuery] = useState("");
  /* per-tag colours, persisted through PATCH /api/user/prefs {tagColors} */
  const [tagColors, setTagColors] = useState<Record<string, string>>({});
  const [prefsMissing, setPrefsMissing] = useState(false);
  /* the account's priority levels (prefs.priorities): labels and colours the
     brief's own editor and the task board's popover both edit. Defaults until
     prefs answer. */
  const [priorityLevels, setPriorityLevels] = useState<PriorityLevel[]>(
    DEFAULT_PRIORITY_LEVELS
  );
  /* the Priority dial's inline levels editor (PriorityLevelsEditor) */
  const [prioEditorOpen, setPrioEditorOpen] = useState(false);
  /* tag tone palette + confirm-before-delete, both inside the tag sheet */
  const [paletteFor, setPaletteFor] = useState<string | null>(null);
  const [confirmTag, setConfirmTag] = useState<string | null>(null);
  const [tagNotice, setTagNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const chipTriggerRef = useRef<HTMLButtonElement | null>(null);
  const chipSheetRef = useRef<HTMLDivElement | null>(null);
  const [dialEdit, setDialEdit] = useState<"due" | "remind" | null>(null);
  const [commentText, setCommentText] = useState("");
  const [replyTo, setReplyTo] = useState<{ id: string; author: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [titleEditing, setTitleEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [descDraft, setDescDraft] = useState<string | null>(null); // null = untouched, live card value
  /* long-description toggle: `descExpanded` is the user's choice, `descOverflow`
     says whether the text is taller than the collapsed cap (measured, never
     guessed from string length) */
  const [descExpanded, setDescExpanded] = useState(false);
  const [descOverflow, setDescOverflow] = useState(false);
  const paneRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  /* the thread opens at its newest message; history is read by scrolling up */
  const compScrollRef = useRef<HTMLDivElement | null>(null);
  const descRef = useRef<HTMLTextAreaElement | null>(null);
  /* Android/iOS back closes the sheet instead of leaving the board: while it
     is mounted the sheet owns exactly one history entry. */
  const sheetHistoryRef = useRef(false);
  const sheetClosedRef = useRef(false);
  const onCloseRef = useRef(onClose);
  /* the close-time draft flush, kept one render behind via this ref so
     closeSheet stays a stable callback (see flushDrafts below) */
  const draftFlushRef = useRef<() => void>(() => {});

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  /* One flush path for every close route. The title input commits on blur
     and the description on ITS blur, but Esc / the ✕ / a backdrop click
     unmount the fields before blur fires — so the close itself must commit
     whatever the drafts still hold, through the same patchCard the blur
     handlers use. Idempotent: closeSheet guards with sheetClosedRef, and a
     second flush computes the same updates only if the first never landed,
     which the drafts' unchanged state makes a no-op PATCH at worst. */
  const flushDrafts = () => {
    if (!card) return;
    const updates: Record<string, unknown> = {};
    if (titleEditing) {
      const next = titleDraft.trim();
      // an emptied title reverts, it is never saved as "" (same as saveTitle)
      if (next && next !== card.title) updates.title = next;
    }
    if (descDraft !== null) {
      const next = descDraft.trim();
      if (next !== (card.description ?? "")) updates.description = next || null;
    }
    if (Object.keys(updates).length) void patchCard(updates);
  };
  useEffect(() => {
    draftFlushRef.current = flushDrafts;
  });

  const closeSheet = useCallback(() => {
    if (sheetClosedRef.current) return;
    sheetClosedRef.current = true;
    draftFlushRef.current();
    if (sheetHistoryRef.current) {
      sheetHistoryRef.current = false;
      window.history.back();
    }
    onCloseRef.current();
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    window.history.pushState({ pkSheet: true }, "");
    sheetHistoryRef.current = true;
    sheetClosedRef.current = false;
    const onPop = () => {
      if (!sheetHistoryRef.current) return;
      sheetHistoryRef.current = false;
      sheetClosedRef.current = true;
      draftFlushRef.current();
      onCloseRef.current();
    };
    window.addEventListener("popstate", onPop);
    return () => {
      window.removeEventListener("popstate", onPop);
      sheetHistoryRef.current = false;
      sheetClosedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    setCard(null);
    setBoardCards([]);
    setSpawned(null);
    setComments([]);
    setLinks([]);
    setAttachments([]);
    setError(null);
    (async () => {
      try {
        const detail = await api<{ card: PeekCard }>(`/api/user/cards/${cardId}`);
        if (!alive) return;
        setCard(detail.card);
        setDescDraft(null);
        setTitleDraft(detail.card.title);
        const commentsRes = await api<{ comments: CardComment[] }>(
          `/api/user/cards/${cardId}/comments`
        );
        if (alive) setComments(commentsRes.comments);
        const linksRes = await api<{ links: CardLink[] }>(`/api/user/cards/${cardId}/links`);
        if (alive) setLinks(linksRes.links);
        try {
          const filesRes = await api<{ attachments: PeekAttachment[] }>(
            `/api/user/cards/${cardId}/attachments`
          );
          if (alive) setAttachments(filesRes.attachments ?? []);
        } catch {
          /* files are additive; a failed read leaves the panel empty */
        }
        try {
          const relRes = await api<{ items: LinkRel[] }>(
            `/api/user/links?type=card&id=${encodeURIComponent(cardId)}`
          );
          if (alive) setRelations(relRes.items ?? []);
        } catch {
          /* relations are additive; the board still renders the pills */
        }
        try {
          const agentsRes = await api<{ agents: Agent[] }>("/api/user/agents");
          if (alive) setAgents(agentsRes.agents);
        } catch {
          /* agent list is cosmetic here */
        }
        // Same-board cards: blocker options, tag vocabulary and the derived
        // blocked state (the detail row carries neither `blocked` nor names).
        try {
          const boardRes = await api<{ cards?: PeekCard[] }>(
            `/api/user/boards/${detail.card.boardId}`
          );
          if (alive && Array.isArray(boardRes?.cards)) setBoardCards(boardRes.cards);
        } catch {
          /* relations degrade to what the detail row already holds */
        }
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : "Failed to open the card.");
      }
    })();
    return () => {
      alive = false;
    };
  }, [cardId]);

  /* a freshly opened card starts from a clean editor */
  useEffect(() => {
    setChipSheet(null);
    setChipPos(null);
    setPaletteFor(null);
    setConfirmTag(null);
    setTagNotice(null);
    setDueDraft("");
    setDueError(null);
    setDueRelDraft("");
    setDueRelUnit("h");
    setRemRelDraft("");
    setRemRelUnit("h");
    setRemError(null);
    dueSentRef.current = null;
    remSentRef.current = null;
    setChipQuery("");
    /* a different card's description always opens collapsed */
    setDescExpanded(false);
    setDescOverflow(false);
  }, [cardId]);

  /* Opening the dock IS reading the card: stamp it read once per open (the
     endpoint is idempotent) and tell the host straight away so the board can
     drop that card's unread glow in place, no reload involved. The POST is
     fire-and-forget: a failed stamp must never break the brief, the next
     board load simply re-derives the state from the server. */
  const onReadRef = useRef(onRead);
  useEffect(() => {
    onReadRef.current = onRead;
  }, [onRead]);

  useEffect(() => {
    onReadRef.current?.(cardId);
    void api<unknown>(`/api/user/cards/${cardId}/read`, { method: "POST" }).catch(() => {
      /* read state only: the brief stays open either way */
    });
  }, [cardId]);

  /* per-tag colours live in user prefs; when the endpoint is absent the
     picker still works locally and every tag renders its default look.
     The same read carries the account's priority levels, which the brief
     itself can also edit (PriorityLevelsEditor writes the same key). */
  useEffect(() => {
    if (typeof window === "undefined") return;
    let alive = true;
    (async () => {
      try {
        const res = await api<{ prefs?: Record<string, unknown> }>("/api/user/prefs");
        const colors = res?.prefs?.tagColors;
        if (alive && colors && typeof colors === "object" && !Array.isArray(colors)) {
          setTagColors(colors as Record<string, string>);
        }
        if (alive) {
          const levels = res?.prefs?.[PRIORITY_PREFS_KEY];
          if (levels !== undefined && levels !== null) {
            setPriorityLevels(readPriorityLevels(levels));
          }
        }
      } catch {
        if (alive) setPrefsMissing(true);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  /* the levels editor writes prefs as it goes; re-read them when it closes so
     the dock and the remaining chips show exactly what the account stored (the
     same list the board will load). A missing endpoint keeps the local list:
     the editor has already reverted and said so inline. */
  const refreshPriorityLevels = useCallback(async () => {
    try {
      const res = await api<{ prefs?: Record<string, unknown> }>("/api/user/prefs");
      const levels = res?.prefs?.[PRIORITY_PREFS_KEY];
      if (levels !== undefined && levels !== null) {
        setPriorityLevels(readPriorityLevels(levels));
      }
    } catch {
      /* endpoint absent: the editor's own state is already the truth */
    }
  }, []);

  const closePrioEditor = useCallback(() => {
    setPrioEditorOpen(false);
    void refreshPriorityLevels();
  }, [refreshPriorityLevels]);

  /* Priority colours in the picker: SelectSheet paints every option dot from a
     hash of the option id (its own three-colour palette), so the level's own
     colour has to reach the open sheet from here. The priority trigger names
     its list through aria-controls and every row carries the level label, so
     rows are matched by label (the sheet's own search filters them) and
     repainted whenever they change. A level with no colour is left alone, so
     the dot keeps exactly what SelectSheet shows today. */
  useEffect(() => {
    if (typeof MutationObserver === "undefined") return;
    const paint = () => {
      const pane = paneRef.current;
      if (!pane) return;
      const trigger = pane.querySelector<HTMLButtonElement>('.ss-trigger[aria-label^="Priority"]');
      if (!trigger || trigger.getAttribute("aria-expanded") !== "true") return;
      const listId = trigger.getAttribute("aria-controls");
      const list = listId ? document.getElementById(listId) : null;
      if (!list) return;
      const colours = new Map(priorityLevels.map((level) => [level.label, level.color]));
      list.querySelectorAll<HTMLElement>(".ss-row").forEach((row) => {
        const dot = row.querySelector<HTMLElement>(".ss-dot");
        if (!dot) return;
        const label = row.querySelector(".ss-row-t")?.textContent ?? "";
        const colour = colours.get(label);
        if (colour && dot.style.background !== colour) dot.style.background = colour;
      });
    };
    paint();
    const observer = new MutationObserver(paint);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["aria-expanded"],
    });
    return () => observer.disconnect();
  }, [priorityLevels]);

  /* measure the chip dropdown against its trigger — flipped upward when the
     region below is short (same idea as SelectSheet's auto placement) */
  useLayoutEffect(() => {
    if (!chipSheet) {
      setChipPos(null);
      return;
    }
    const measure = () => {
      const el = chipTriggerRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const width = Math.min(336, window.innerWidth - 16);
      const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
      const below = window.innerHeight - r.bottom - 8;
      const above = r.top - 8;
      const up = below < 240 && above > below;
      const maxH = Math.max(220, Math.min(440, (up ? above : below) - 8));
      setChipPos({ left, width, up, top: r.bottom + 6, bottom: window.innerHeight - r.top + 6, maxH });
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [chipSheet]);

  /* outside click / Escape close the chip dropdown: Escape refocuses the
     chip it came from, an outside click just dismisses (SelectSheet parity) */
  useEffect(() => {
    if (!chipSheet) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      closeChipSheet(true);
    };
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (chipSheetRef.current?.contains(t) || chipTriggerRef.current?.contains(t)) return;
      closeChipSheet(false);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onDown, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- closeChipSheet only uses stable setters and the trigger ref
  }, [chipSheet]);

  /* the description header's Links panel: outside click or Escape closes it,
     and the peek's own Escape handler skips while .pk-linkspanel is mounted,
     so dismissing the panel never closes the whole peek underneath it */
  useEffect(() => {
    if (!linksOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setLinksOpen(false);
      linkChipRef.current?.focus();
    };
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (document.querySelector(".pk-linkspanel")?.contains(t)) return;
      if (linkChipRef.current?.contains(t)) return;
      setLinksOpen(false);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onDown, true);
    };
  }, [linksOpen]);

  /* the Files panel beside it follows the same dismiss rules: Escape or a
     click outside closes only the panel, never the peek underneath */
  useEffect(() => {
    if (!filesOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setFilesOpen(false);
      filesChipRef.current?.focus();
    };
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (document.querySelector(".pk-filespanel")?.contains(t)) return;
      if (filesChipRef.current?.contains(t)) return;
      setFilesOpen(false);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onDown, true);
    };
  }, [filesOpen]);

  /* the panel caps its own height (min(292px, 42vh)), so a long list scrolls:
     measured, not guessed — the fade only renders while it really overflows */
  useLayoutEffect(() => {
    const node = linkScrollRef.current;
    if (!node) {
      setLinkScrollable(false);
      return;
    }
    /* the dropdown hangs from the description header, so on a short peek it
       can reach past the sheet's bottom edge (.pk-pane clips with
       overflow:hidden — the foot button and rows simply vanish). Clamp the
       scroll area to the room actually left between the chip and the pane's
       bottom edge; the CSS min(292px, 42vh) stays as the generous default. */
    const chip = linkChipRef.current;
    const pane = paneRef.current;
    if (linksOpen && chip && pane) {
      const panel = node.closest(".pk-linkspanel");
      if (panel) {
        const chipBottom = chip.getBoundingClientRect().bottom;
        const paneBottom = pane.getBoundingClientRect().bottom;
        /* panel parts other than the scroll list: paddings, gap, foot, borders */
        const fixed = (panel as HTMLElement).offsetHeight - node.offsetHeight;
        const avail = paneBottom - 8 /* breathing inset */ -
          chipBottom /* the anchor adds 6px under the chip */ - 6 - fixed;
        const cap = parseFloat(getComputedStyle(node).maxHeight) || 292;
        node.style.maxHeight = `${Math.round(Math.max(96, Math.min(cap, avail)))}px`;
      }
    }
    setLinkScrollable(Boolean(node.scrollHeight > node.clientHeight + 1));
  }, [linksOpen, linkFormOpen, links.length, relations.length]);

  /* "Removed … from N cards" (or an endpoint error) fades on its own */
  useEffect(() => {
    if (!tagNotice) return;
    const timer = window.setTimeout(() => setTagNotice(null), 8000);
    return () => window.clearTimeout(timer);
  }, [tagNotice]);

  /* Esc closes; focus stays inside the dialog while it is open. An open
     SelectSheet, the chip dropdown and the priority levels editor own
     Escape themselves. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (document.querySelector(".ss-sheet, .pk-chipsheet, .pk-linkspanel, .pk-filespanel, .pk-pe"))
        return;
      closeSheet();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [closeSheet]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    paneRef.current?.focus();
    const onTab = (e: KeyboardEvent) => {
      const pane = paneRef.current;
      if (e.key !== "Tab" || !pane) return;
      const nodes = pane.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      );
      const list = Array.from(nodes).filter((el) => el.offsetWidth > 0 || el.offsetHeight > 0);
      if (list.length === 0) return;
      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || active === pane)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onTab);
    return () => {
      document.removeEventListener("keydown", onTab);
      previous?.focus?.();
    };
  }, []);

  /* A confirm arm disarms itself, so a stray second click can't delete later. */
  useEffect(() => {
    if (!armedDelete && !armedLinkId) return;
    const timer = window.setTimeout(() => {
      setArmedDelete(false);
      setArmedLinkId(null);
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [armedDelete, armedLinkId]);

  /* Description reads as body copy: the field grows to fit, never scrolls.
     Short text is untouched; past the collapsed cap (340px desktop, 240px on
     the phone sheet) the field clamps and the View more toggle appears, and
     "open" simply drops the cap so the sheet does the scrolling. */
  const measureDesc = useCallback(() => {
    const el = descRef.current;
    if (!el) return;
    const cap = window.matchMedia("(max-width: 760px)").matches ? 240 : 340;
    el.style.height = "auto"; // collapse to content so scrollHeight is truthful
    const content = el.scrollHeight;
    const clamped = Math.min(content + 1, cap);
    /* scrollHeight vs the collapsed clientHeight, without needing a second
       layout pass: the collapsed box is exactly `clamped` tall. */
    const over = content > cap + 1;
    el.style.height = `${descExpanded ? content + 1 : clamped}px`;
    setDescOverflow(over);
    /* A collapsed field must never trap the caret: editing an overflowing
       description opens it instead of hiding the tail under the clamp. */
    if (over && !descExpanded && document.activeElement === el) setDescExpanded(true);
  }, [descExpanded]);

  useEffect(() => {
    measureDesc();
  }, [measureDesc, descDraft, card?.description, card?.id]);

  /* Re-measure when the sheet changes width (window resize, phone sheet, dock). */
  useEffect(() => {
    const pane = paneRef.current;
    let raf = 0;
    const schedule = () => {
      window.cancelAnimationFrame(raf);
      raf = window.requestAnimationFrame(() => measureDesc());
    };
    window.addEventListener("resize", schedule);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    if (ro && pane) ro.observe(pane);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("resize", schedule);
      ro?.disconnect();
    };
  }, [measureDesc]);

  /* The spawn notice is a confirmation, not a state: it fades on its own. */
  useEffect(() => {
    if (!spawned) return;
    const timer = window.setTimeout(() => setSpawned(null), 6000);
    return () => window.clearTimeout(timer);
  }, [spawned]);

  async function patchCard(updates: Record<string, unknown>) {
    try {
      const res = await api<{ card: PeekCard; spawned?: PeekCard | null }>(
        `/api/user/cards/${cardId}`,
        {
          method: "PATCH",
          body: JSON.stringify(updates),
        }
      );
      setCard(res.card);
      // A recurring card completed from the dock spawns its successor.
      if (res.spawned) setSpawned(res.spawned);
      onChanged?.();
      return res;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save the card.");
      // Undo the optimistic edit by re-reading the row we actually have.
      void reloadCard();
      return null;
    }
  }

  async function reloadCard() {
    try {
      const detail = await api<{ card: PeekCard }>(`/api/user/cards/${cardId}`);
      setCard(detail.card);
    } catch {
      /* keep the last known state */
    }
  }

  /** Paint the change now, then let the PATCH response be the source of truth. */
  function optimistic(patch: Partial<PeekCard>) {
    setCard((prev) => (prev ? { ...prev, ...patch } : prev));
  }

  async function saveAssignees(next: string[]) {
    // assignedTo is the legacy mirror other surfaces still read.
    optimistic({ assignees: next, assignedTo: next[0] ?? null });
    await patchCard({ assignees: next, assignedTo: next[0] ?? null });
  }

  async function saveTags(next: string[]) {
    optimistic({ tags: next });
    await patchCard({ tags: next });
  }

  async function saveBlockedBy(next: string[]) {
    optimistic({ blockedBy: next });
    await patchCard({ blockedBy: next });
  }

  /* ---------------- chip dropdown (tags · blocked by · due · reminder) ---- */

  function closeChipSheet(refocus: boolean) {
    /* The due / reminder editors live in this dropdown now, so an outside click
       unmounts them without ever firing their blur. Commit here exactly as the
       blur would: the stored value is only replaced by a parseable one, a
       cleared field clears the field, an unparseable one keeps the card as it
       was (the hint dies with the sheet — the data never does). */
    const edit = dialEdit;
    setDialEdit(null);
    setDueError(null);
    setRemError(null);
    if (edit === "due") {
      if (isDueRelative()) void commitDueOffset();
      else void commitDue(dueDraft);
    } else if (edit === "remind" && isRemindRelative()) {
      void commitRemindOffset();
    }
    setChipSheet(null);
    setChipPos(null);
    setPaletteFor(null);
    setConfirmTag(null);
    if (refocus) chipTriggerRef.current?.focus();
  }

  function openChipSheet(
    mode: "tags" | "blockers" | "due" | "remind",
    trigger: HTMLButtonElement
  ) {
    if (chipSheet === mode) {
      closeChipSheet(true);
      return;
    }
    chipTriggerRef.current = trigger;
    setChipSheet(mode);
    setChipQuery("");
    setPaletteFor(null);
    setConfirmTag(null);
    setTagNotice(null);
    /* the due / reminder chips open straight into their editor */
    if (mode === "due") startDueEdit();
    else if (mode === "remind") startRemindEdit();
  }

  /* The due / reminder editors moved out of the dock's dials into this chip
     dropdown (stage 31B): same fields, same draft + hint contract, now
     rendered inside .pk-chipsheet where the chip measures it. */
  function dueEditorNode() {
    if (dialEdit !== "due") return null;
    return (
      isDueRelative() ? (
          <div className="pk-rel">
            <input
              type="text"
              className="pk-rel-in"
              aria-label="Deadline after creation"
              placeholder="0"
              size={6}
              inputMode="decimal"
              autoFocus
              value={dueRelDraft}
              onChange={(e) => {
                setDueRelDraft(e.target.value);
                setDueError(null);
              }}
              onBlur={(e) => {
                /* focus hopping onto the unit buttons is one edit,
                   not two: the buttons commit it themselves */
                if (dueUnitRef.current?.contains(e.relatedTarget)) return;
                void commitDueOffset();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void commitDueOffset();
                } else if (e.key === "Escape") {
                  /* cancel the edit, Escape must not reach the peek */
                  e.stopPropagation();
                  setDialEdit(null);
                  setDueRelDraft("");
                  setDueError(null);
                }
              }}
            />
            <div
              className="pk-rel-units"
              role="group"
              aria-label="Deadline unit"
              ref={dueUnitRef}
              onBlur={(e) => {
                /* the number field's own blur bubbles through here */
                if (e.target !== e.currentTarget) return;
                if (e.currentTarget.contains(e.relatedTarget)) return;
                void commitDueOffset();
              }}
            >
              {(["h", "d"] as const).map((unit) => (
                <button
                  key={unit}
                  type="button"
                  className={`pk-rel-u${dueRelUnit === unit ? " on" : ""}`}
                  aria-pressed={dueRelUnit === unit}
                  onClick={() => {
                    setDueRelUnit(unit);
                    void commitDueOffset(unit, true);
                  }}
                >
                  {unit === "h" ? "Hours" : "Days"}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <input
            type="text"
            className="pk-dv-in"
            aria-label="Due date"
            placeholder="YYYY-MM-DD"
            autoFocus
            value={dueDraft}
            onChange={(e) => {
              setDueDraft(e.target.value);
              setDueError(null);
            }}
            onBlur={() => void commitDue(dueDraft)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void commitDue(dueDraft);
              } else if (e.key === "Escape") {
                /* cancel the edit, Escape must not reach the peek */
                e.stopPropagation();
                setDialEdit(null);
                setDueDraft("");
                setDueError(null);
              }
            }}
          />
        )
    );
  }

  function remindEditorNode() {
    if (dialEdit !== "remind") return null;
    return (
      isRemindRelative() ? (
          <div className="pk-rel">
            <input
              type="text"
              className="pk-rel-in"
              aria-label="Reminder after creation"
              placeholder="0"
              size={6}
              inputMode="decimal"
              autoFocus
              value={remRelDraft}
              onChange={(e) => {
                setRemRelDraft(e.target.value);
                setRemError(null);
              }}
              onBlur={(e) => {
                /* focus hopping onto the unit buttons is one edit,
                   not two: the buttons commit it themselves */
                if (remUnitRef.current?.contains(e.relatedTarget)) return;
                void commitRemindOffset();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void commitRemindOffset();
                } else if (e.key === "Escape") {
                  /* cancel the edit, Escape must not reach the peek */
                  e.stopPropagation();
                  setDialEdit(null);
                  setRemRelDraft("");
                  setRemError(null);
                }
              }}
            />
            <div
              className="pk-rel-units"
              role="group"
              aria-label="Reminder unit"
              ref={remUnitRef}
              onBlur={(e) => {
                /* the number field's own blur bubbles through here */
                if (e.target !== e.currentTarget) return;
                if (e.currentTarget.contains(e.relatedTarget)) return;
                void commitRemindOffset();
              }}
            >
              {(["h", "d"] as const).map((unit) => (
                <button
                  key={unit}
                  type="button"
                  className={`pk-rel-u${remRelUnit === unit ? " on" : ""}`}
                  aria-pressed={remRelUnit === unit}
                  onClick={() => {
                    setRemRelUnit(unit);
                    void commitRemindOffset(unit, true);
                  }}
                >
                  {unit === "h" ? "Hours" : "Days"}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <input
            type="datetime-local"
            className="pk-dv-in"
            aria-label="Remind at"
            autoFocus
            value={card ? toLocalInput(card.remindAt) : ""}
            onChange={(e) => void patchCard({ remindAt: fromLocalInput(e.target.value) })}
            onBlur={() => setDialEdit(null)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setDialEdit(null);
              }
            }}
          />
        )
    );
  }

  /* ---------------- due date: typed text commits on blur / Enter ---------------- */

  /** A stored offset is now the only thing that selects the relative editor:
   *  recurrence no longer lives on the card, and ordinary cards keep their
   *  absolute date pickers. */
  function isDueRelative(): boolean {
    return card?.dueOffsetMinutes != null;
  }

  function isRemindRelative(): boolean {
    return card?.remindOffsetMinutes != null;
  }

  function startDueEdit() {
    if (isDueRelative()) {
      const minutes = card?.dueOffsetMinutes ?? deriveDueOffset(card?.dueDate);
      const unit = offsetUnitOf(minutes);
      setDueRelUnit(unit);
      setDueRelDraft(offsetDraftOf(minutes, unit));
      setDueError(null);
      setDialEdit("due");
      return;
    }
    setDueDraft(card?.dueDate ? card.dueDate.slice(0, 10) : "");
    setDueError(null);
    setDialEdit("due");
  }

  function startRemindEdit() {
    if (isRemindRelative()) {
      const dueMinutes = card?.dueOffsetMinutes ?? deriveDueOffset(card?.dueDate);
      const minutes = card?.remindOffsetMinutes ?? deriveRemindOffset(dueMinutes, card?.remindAt);
      const unit = offsetUnitOf(minutes);
      setRemRelUnit(unit);
      setRemRelDraft(offsetDraftOf(minutes, unit));
      setRemError(null);
      setDialEdit("remind");
      return;
    }
    setDialEdit("remind");
  }

  /** Relative due: the offset for future respawns AND this occurrence's own
   *  absolute deadline (now + offset) go out together, so the chip stays
   *  truthful until the card completes. An invalid number never sends. */
  async function commitDueOffset(unit: "h" | "d" = dueRelUnit, keepOpen = false) {
    const parsed = parseOffset(dueRelDraft, unit);
    if ("error" in parsed) {
      /* invalid: keep the typed number on screen with the inline hint and
         leave the stored offset exactly as it was */
      setDueError(parsed.error);
      return;
    }
    const iso = isoAfter(parsed.minutes);
    const key = `${parsed.minutes}|${iso}`;
    setDueError(null);
    if (!keepOpen) setDialEdit(null);
    /* the blur that follows a unit click recomputes the same payload in the
       same minute: one request, never two */
    if (dueSentRef.current === key) return;
    dueSentRef.current = key;
    if (card?.dueOffsetMinutes === parsed.minutes && card?.dueDate === iso) return;
    optimistic({ dueOffsetMinutes: parsed.minutes, dueDate: iso });
    await patchCard({ dueOffsetMinutes: parsed.minutes, dueDate: iso });
  }

  /** Same contract for the reminder: remindOffsetMinutes plus the matching
   *  absolute remindAt, both rounded to a whole minute. */
  async function commitRemindOffset(unit: "h" | "d" = remRelUnit, keepOpen = false) {
    const parsed = parseOffset(remRelDraft, unit);
    if ("error" in parsed) {
      setRemError(parsed.error);
      return;
    }
    const iso = isoAfter(parsed.minutes);
    const key = `${parsed.minutes}|${iso}`;
    setRemError(null);
    if (!keepOpen) setDialEdit(null);
    if (remSentRef.current === key) return;
    remSentRef.current = key;
    if (card?.remindOffsetMinutes === parsed.minutes && card?.remindAt === iso) return;
    optimistic({ remindOffsetMinutes: parsed.minutes, remindAt: iso });
    await patchCard({ remindOffsetMinutes: parsed.minutes, remindAt: iso });
  }

  async function commitDue(raw: string) {
    const trimmed = raw.trim();
    if (!trimmed) {
      setDialEdit(null);
      setDueError(null);
      setDueDraft("");
      if (card?.dueDate) await patchCard({ dueDate: null });
      return;
    }
    const iso = parseDayInput(trimmed);
    if (!iso) {
      /* Invalid: keep the typed text on screen with an inline hint and leave
         the card's existing due date exactly as it was. */
      setDueError(DATE_HINT);
      return;
    }
    setDialEdit(null);
    setDueError(null);
    setDueDraft("");
    if (iso !== card?.dueDate) await patchCard({ dueDate: iso });
  }

  /* ---------------- per-tag colours (prefs.tagColors) ---------------- */

  async function patchTagColors(next: Record<string, string>) {
    await api<{ prefs?: Record<string, unknown> }>("/api/user/prefs", {
      method: "PATCH",
      body: JSON.stringify({ tagColors: next }),
    });
  }

  async function setTagTone(tag: string, tone: string | null) {
    const previous = tagColors;
    const next = { ...previous };
    if (tone) next[tag] = tone;
    else delete next[tag];
    setTagColors(next);
    setTagNotice(null);
    try {
      await patchTagColors(next);
    } catch (err) {
      /* prefs endpoint absent — revert so the swatch never lies about the
         stored colour, and say so inline instead of failing silently */
      setTagColors(previous);
      const status = err instanceof ApiError ? err.status : null;
      setTagNotice({
        kind: "err",
        text: `Colour not saved${status ? ` · HTTP ${status}` : ""}: tag colours need the user-prefs endpoint.`,
      });
    }
  }

  /* ---------------- workspace-wide tag delete ---------------- */

  async function refreshBoardCards() {
    if (!card) return;
    try {
      const res = await api<{ cards?: PeekCard[] }>(`/api/user/boards/${card.boardId}`);
      if (Array.isArray(res?.cards)) setBoardCards(res.cards);
    } catch {
      /* keep the list we already have */
    }
  }

  async function deleteTagOption(tag: string) {
    if (!card) return;
    setTagNotice(null);
    try {
      const res = await api<{ removed?: number }>(
        `/api/user/boards/${card.boardId}/tags/${encodeURIComponent(tag)}`,
        { method: "DELETE" }
      );
      const removed = Number.isFinite(res?.removed) ? Number(res.removed) : 0;
      setConfirmTag(null);
      setTagNotice({ kind: "ok", text: `Removed "${tag}" from ${removed} card${removed === 1 ? "" : "s"}.` });
      /* local cleanup is optimistic; the refetch is the truth */
      optimistic({ tags: (card.tags ?? []).filter((t) => t !== tag) });
      if (tag in tagColors) {
        const nextColors = { ...tagColors };
        delete nextColors[tag];
        setTagColors(nextColors);
        patchTagColors(nextColors).catch(() => {
          /* a stale colour entry for a vanished tag is harmless */
        });
      }
      await Promise.all([reloadCard(), refreshBoardCards()]);
      onChanged?.();
    } catch (err) {
      setConfirmTag(null);
      const status = err instanceof ApiError ? err.status : null;
      setTagNotice({
        kind: "err",
        text:
          status === 404
            ? `Tag cleanup is not on the server yet (404) — "${tag}" was not removed.`
            : `Could not remove "${tag}"${status ? ` · HTTP ${status}` : ""} — nothing was changed.`,
      });
    }
  }

  async function saveTitle() {
    setTitleEditing(false);
    const next = titleDraft.trim();
    if (card && next && next !== card.title) await patchCard({ title: next });
    else if (card) setTitleDraft(card.title);
  }

  async function deleteCard() {
    if (!armedDelete) {
      setArmedDelete(true);
      return;
    }
    setArmedDelete(false);
    try {
      await api(`/api/user/cards/${cardId}`, { method: "DELETE" });
      onChanged?.();
      closeSheet();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete the card.");
    }
  }

  async function postComment() {
    const text = commentText.trim();
    if (!text) return;
    const optimistic: CardComment = {
      id: `opt-${Date.now()}`,
      cardId,
      authorType: "user",
      authorId: null,
      authorName: "Me",
      body: text,
      parentId: replyTo?.id ?? null,
      createdAt: new Date().toISOString(),
    };
    setComments((prev) => [...prev, optimistic]);
    setCommentText("");
    const parent = replyTo;
    setReplyTo(null);
    try {
      const res = await api<{ comment: CardComment }>(`/api/user/cards/${cardId}/comments`, {
        method: "POST",
        body: JSON.stringify({
          body: text,
          parentId: parent?.id ?? undefined,
        }),
      });
      setComments((prev) => prev.map((cm) => (cm.id === optimistic.id ? res.comment : cm)));
      await fetchComments();
    } catch (err) {
      setComments((prev) => prev.filter((cm) => cm.id !== optimistic.id));
      setError(err instanceof Error ? err.message : "Failed to post the comment.");
    }
  }

  async function fetchComments() {
    try {
      const res = await api<{ comments: CardComment[] }>(`/api/user/cards/${cardId}/comments`);
      setComments(res.comments);
    } catch {
      /* keep the optimistic state */
    }
  }

  async function deleteLink(link: CardLink) {
    if (armedLinkId !== link.id) {
      setArmedLinkId(link.id);
      return;
    }
    setArmedLinkId(null);
    setLinks((prev) => prev.filter((l) => l.id !== link.id));
    try {
      await api(`/api/user/card-links/${link.id}`, { method: "DELETE" });
      onChanged?.();
    } catch (err) {
      setLinks((prev) => [...prev, link]);
      setError(err instanceof Error ? err.message : "Failed to delete the link.");
    }
  }

  /* --- files -------------------------------------------------------------
     Uploads go to /api/user/cards/:cardId/attachments as multipart `file` fields,
     one request per file so one bad file does not sink the batch. Bytes come
     back through /api/user/card-attachments/:id/file, ?inline=1 for previews. */
  function attachmentHref(att: PeekAttachment): string {
    return `/api/user/card-attachments/${att.id}/file`;
  }

  function openAttachment(att: PeekAttachment) {
    const href = attachmentHref(att);
    if (isImageAttachment(att) || isPdfAttachment(att)) {
      window.open(`${href}?inline=1`, "_blank", "noopener,noreferrer");
      return;
    }
    // Documents download: Content-Disposition stays `attachment` server-side.
    const a = document.createElement("a");
    a.href = href;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function uploadFiles(picked: File[]) {
    if (!picked.length || uploading) return;
    setUploading(true);
    for (const file of picked) {
      const form = new FormData();
      form.append("file", file);
      try {
        const res = await fetch(`/api/user/cards/${cardId}/attachments`, {
          method: "POST",
          credentials: "include",
          body: form,
        });
        if (!res.ok) {
          const data = (await res.json().catch(() => null)) as { message?: string } | null;
          throw new Error(data?.message ?? `${file.name} could not be uploaded.`);
        }
        const body = (await res.json()) as { attachment?: PeekAttachment };
        if (body.attachment) setAttachments((prev) => [...prev, body.attachment!]);
      } catch (err) {
        setError(err instanceof Error ? err.message : `${file.name} could not be uploaded.`);
      }
    }
    setUploading(false);
  }

  async function deleteAttachment(att: PeekAttachment) {
    const previous = attachments;
    setAttachments((prev) => prev.filter((a) => a.id !== att.id));
    try {
      // DELETE lives on /card-attachments/:id; /file is GET-only, so the old
      // DELETE .../file URL fell through to the API's JSON 404.
      const res = await fetch(`/api/user/card-attachments/${att.id}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(data?.message ?? "The file could not be removed.");
      }
      onChanged?.();
    } catch (err) {
      setAttachments(previous);
      setError(err instanceof Error ? err.message : "The file could not be removed.");
    }
  }

  /* --- two-way relations (the symmetric `links` table) ---------------------
     Attaching from the card writes ONE row; the target side reads that same
     row, so the relationship shows back on the page/event/card without a
     second write. Detach deletes that one row for both ends (two-tap armed). */
  async function attachRelation(target: AttachTarget) {
    try {
      if (target.kind === "url") {
        // External URL pills stay in card_links; only the label+href are new.
        const label = target.label?.trim() || target.url?.trim() || "";
        const res = await api<{ link: CardLink }>(`/api/user/cards/${cardId}/links`, {
          method: "POST",
          body: JSON.stringify({ label, href: target.url?.trim(), kind: "url" }),
        });
        setLinks((prev) => [...prev, res.link]);
      } else {
        const targetType = target.kind === "task" ? "card" : target.kind;
        await api(`/api/user/links`, {
          method: "POST",
          body: JSON.stringify({
            type: "card",
            id: cardId,
            targetType,
            targetId: target.id,
            label: target.title?.trim() || undefined,
          }),
        });
        // Re-read this card's relations so the new chip carries server meta.
        const relRes = await api<{ items: LinkRel[] }>(
          `/api/user/links?type=card&id=${encodeURIComponent(cardId)}`
        );
        setRelations(relRes.items ?? []);
      }
      setLinkFormOpen(false);
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to attach the link.");
    }
  }

  async function deleteRelation(rel: LinkRel) {
    if (armedLinkId !== rel.id) {
      setArmedLinkId(rel.id);
      return;
    }
    setArmedLinkId(null);
    setRelations((prev) => prev.filter((r) => r.id !== rel.id));
    try {
      await api(`/api/user/links/${rel.id}`, { method: "DELETE" });
      onChanged?.();
    } catch (err) {
      setRelations((prev) => [...prev, rel]);
      setError(err instanceof Error ? err.message : "Failed to remove the link.");
    }
  }

  function clickLink(link: CardLink) {
    window.open(link.href, "_blank", "noopener,noreferrer");
  }

  /* threaded view: top-level comments, replies indented under their parent */
  const threads = useMemo(() => {
    const tops = comments.filter((cm) => !cm.parentId && !cm.id.startsWith("opt-"));
    const pending = comments.filter((cm) => !cm.parentId && cm.id.startsWith("opt-"));
    /* newest first: descending createdAt, ties broken by id descending so two
       same-millisecond posts (split long comments) can never swap on re-render */
    return [
      ...tops,
      ...pending,
    ].sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() ||
        (b.id > a.id ? 1 : b.id < a.id ? -1 : 0)
    );
  }, [comments]);

  /* Open on the newest comment (top of the list now), and re-pin when one is
     posted: reading a thread should start at the newest, not scroll down. */
  useEffect(() => {
    const el = compScrollRef.current;
    if (el) el.scrollTop = 0;
  }, [card?.id, threads.length]);


  const repliesFor = (id: string) =>
    comments
      .filter((cm) => cm.parentId === id)
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

  if (typeof document === "undefined") return null;

  /* ---- relations: assignees, tags, blockers, recurrence ---- */
  const assignedIds = card ? effectiveAssignees(card) : [];
  const assigneeOptions: SelectSheetOption[] = [
    { id: "user", label: selfName },
    ...agents.filter((a) => a.active).map((a) => ({ id: a.id, label: a.name })),
  ];

  const siblingCards = boardCards.filter((c) => c.id !== cardId);
  /* Tag vocabulary: every tag on any board card, plus the current card, plus
     keys that still carry a stored colour (so a colour never orphans). */
  const tagNames: string[] = (() => {
    const seen = new Set<string>();
    for (const c of boardCards) for (const t of c.tags ?? []) if (t) seen.add(t);
    for (const t of card?.tags ?? []) if (t) seen.add(t);
    for (const t of Object.keys(tagColors)) if (t) seen.add(t);
    return [...seen].sort((a, b) => a.localeCompare(b));
  })();
  /* what the open dropdown is currently filtering / offering to create */
  const queryLower = chipQuery.trim().toLowerCase();
  const sheetTagList = queryLower ? tagNames.filter((t) => t.toLowerCase().includes(queryLower)) : tagNames;
  const createTag =
    chipSheet === "tags" && chipQuery.trim() && !tagNames.some((t) => t.toLowerCase() === queryLower)
      ? chipQuery.trim()
      : null;
  const sheetSiblingList = queryLower
    ? siblingCards.filter((c) => c.title.toLowerCase().includes(queryLower))
    : siblingCards;

  const blockerIds = card?.blockedBy ?? [];
  const blockerRows = blockerIds.map((id) => {
    const target = boardCards.find((c) => c.id === id);
    return {
      id,
      label: target?.title ?? id.slice(0, 8),
      /* a blocker counts as cleared once its card sits in a closed state —
         terminal states plus the board's completion state, per the rows */
      done: target ? closedStatusKeys(laneStatuses).includes(target.column) : false,
      /* an id with no card behind it is a stale relation, not a blocker */
      exists: Boolean(target),
    };
  });
  const liveBlockers = blockerRows.filter((row) => row.exists);
  // The derived flag only arrives with the board load / a PATCH answer, so fall
  // back to "any blocker that is not done yet" while the raw row is in hand.
  // Unknown ids are ignored: a card that no longer exists cannot block.
  const isBlocked =
    card?.blocked ?? liveBlockers.some((row) => !row.done);

  /* A card is never the template. When it was materialised from one, its
     reference is the only recurrence control it carries; everything else is
     managed from the template manager. */
  const recurringRef = card?.recurringId ? recurringCode(card.recurringId) : null;

  /* Relative deadlines: only a stored offset selects this view. New
     occurrences are ordinary cards with absolute dates, so there is no repeat
     rule to consult any more. */
  const dueOffset = card?.dueOffsetMinutes ?? null;
  const remindOffset = card?.remindOffsetMinutes ?? null;
  /* what each dial shows while it is not being edited */
  const dueBody = dueOffset != null
    ? offsetWords(dueOffset)
    : card?.dueDate
      ? formatDay(card.dueDate)
      : "Not set";
  const remindBody = remindOffset != null
    ? offsetWords(remindOffset)
    : card?.remindAt
      ? clockOf(card.remindAt)
      : "No reminder";
  const dueAria = dueOffset != null
    ? `Set deadline relative to creation, currently ${dueBody}`
    : card?.dueDate
      ? `Set due date, currently ${formatDay(card.dueDate)}`
      : "Set due date, currently none";
  const remindAria = remindOffset != null
    ? `Set reminder relative to creation, currently ${remindBody}`
    : card?.remindAt
      ? `Set reminder, currently ${stamp(card.remindAt)}`
      : "Set reminder, currently none";
  /* quiet preview of what the next respawn would set: now + offset, following
     the typed number while the editor is open (nothing shown when it will not
     parse) */
  let nextDueIso: string | null = dueOffset != null ? isoAfter(dueOffset) : null;
  if (dueOffset != null && dialEdit === "due") {
    const parsed = parseOffset(dueRelDraft, dueRelUnit);
    nextDueIso = "error" in parsed ? null : isoAfter(parsed.minutes);
  }
  let nextRemindIso: string | null = remindOffset != null ? isoAfter(remindOffset) : null;
  if (remindOffset != null && dialEdit === "remind") {
    const parsed = parseOffset(remRelDraft, remRelUnit);
    nextRemindIso = "error" in parsed ? null : isoAfter(parsed.minutes);
  }
  /* priority reads through the account's levels: the weight drives both the
     "load" figure and the hollow bar, and a deleted level simply reads 0.0 */
  const priorityLevel = card ? levelAt(priorityLevels, card.priority) : null;
  const priorityWeight = priorityLevel?.value ?? 0;
  const load = String(Math.round(priorityWeight * 100) / 100);
  const gaugePct = card ? Math.round(ringFor(statusFor(laneStatuses, card.column)) * 100) : 0;
  const gaugeStyle = { ["--pk-pct" as string]: `${gaugePct}%` } as CSSProperties;

  return createPortal(
    <>
    <div
      className="pk-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={card ? `Task details — ${card.title}` : "Task details"}
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return;
        // Same promise as the text fields: a backdrop click must not lose a
        // date the user just typed (the commit runs even as we unmount).
        if (dialEdit === "due") {
          if (isDueRelative()) void commitDueOffset();
          else void commitDue(dueDraft);
        } else if (dialEdit === "remind" && isRemindRelative()) {
          void commitRemindOffset();
        }
        closeSheet();
      }}
    >
      <style>{PEEK_CSS}</style>
      <div className={`pk-pane${isBlocked ? " is-blocked" : ""}`} ref={paneRef} tabIndex={-1}>
        <div className="pk-head">
          <div className="pk-headmain">
            <div className="pk-eb">
              Mission brief
              <span className="ref">{card ? `· ${card.id.slice(0, 8)}` : "· task"}</span>
            </div>
            {!card ? (
              <p className="pk-loading" style={{ margin: 0 }}>Loading…</p>
            ) : titleEditing ? (
              <input
                className="pk-title-in"
                value={titleDraft}
                autoFocus
                maxLength={300}
                aria-label="Task title"
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={saveTitle}
                onKeyDown={(e) => {
                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                }}
              />
            ) : (
              <h1 className="pk-h1">
                <button
                  type="button"
                  className="pk-title"
                  title="Click to rename"
                  onClick={() => {
                    setTitleDraft(card.title);
                    setTitleEditing(true);
                  }}
                >
                  {card.title}
                </button>
              </h1>
            )}
          </div>
          <div className="pk-tools">
            {onEdit && card && (
              <button type="button" className="pk-tool pk-tool-txt" onClick={() => onEdit(card)}>
                Edit
              </button>
            )}
            <button
              type="button"
              className="pk-tool x"
              aria-label="Close"
              onClick={closeSheet}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>
        </div>

        {error && (
          <p className="pk-err" role="alert">
            {error}
          </p>
        )}

        {card && (
          <>
            {/* the header chip bar spans the whole popup, above the dock and
                both columns (stage 31B): tags · blocked by · repeat · due ·
                reminder on one line, a divider beneath. Due and Reminder are
                real chips now — they carry the live value and open their
                editor in this same dropdown, instead of sitting as dials in
                the dock. */}
            <div className="pk-strip">
                  <button
                    type="button"
                    className={`pk-chip pk-chipbtn${(card.tags ?? []).length ? "" : " ghost"}`}
                    aria-haspopup="dialog"
                    aria-expanded={chipSheet === "tags"}
                    aria-label="Tags"
                    onClick={(e) => openChipSheet("tags", e.currentTarget)}
                  >
                    {(card.tags ?? []).length === 0 ? (
                      <span className="pk-chip-txt mut">Add tags</span>
                    ) : (
                      <>
                        <span className="pk-chip-lab">Tags</span>
                        {(card.tags ?? []).slice(0, 2).map((t) => {
                          /* a colour the vault stored paints the name itself;
                             a tone name keeps the class it renders today */
                          const stored = storedTagColour(tagColors, t);
                          return (
                            <span
                              key={t}
                              className={stored ? "pk-tname" : `pk-tname t-${toneClassOf(tagColors, t)}`}
                              style={stored ? { color: stored } : undefined}
                            >
                              {t}
                            </span>
                          );
                        })}
                        {(card.tags ?? []).length > 2 && (
                          <span className="pk-chip-more">+{(card.tags ?? []).length - 2}</span>
                        )}
                      </>
                    )}
                    <svg className="pk-chip-chev" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M6 9l6 6 6-6" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    className={`pk-chip pk-chipbtn${liveBlockers.length ? "" : " ghost"}`}
                    aria-haspopup="dialog"
                    aria-expanded={chipSheet === "blockers"}
                    onClick={(e) => openChipSheet("blockers", e.currentTarget)}
                  >
                    <span className="pk-chip-lab">Blocked by</span>
                    <span className={`pk-chip-txt${liveBlockers.length ? "" : " mut"}`}>
                      {liveBlockers.length || "none"}
                    </span>
                    <svg className="pk-chip-chev" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M6 9l6 6 6-6" />
                    </svg>
                  </button>
                  {recurringRef && (
                    <button
                      type="button"
                      className="pk-chip pk-chipbtn"
                      aria-label={`Open recurring template ${recurringRef}`}
                      title="Open the recurring template"
                      onClick={() => {
                        window.dispatchEvent(
                          new CustomEvent("crescent:open-recurring", {
                            detail: { templateId: card.recurringId },
                          })
                        );
                        onClose();
                      }}
                    >
                      <span className="pk-chip-lab">Recurring</span>
                      <span className="pk-chip-txt">{recurringRef}</span>
                      <svg className="pk-chip-chev" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M7 17L17 7M9 7h8v8" />
                      </svg>
                    </button>
                  )}
                  <button
                    type="button"
                    className={`pk-chip pk-chipbtn${dueBody === "Not set" ? " ghost" : ""}`}
                    aria-haspopup="dialog"
                    aria-expanded={chipSheet === "due"}
                    aria-label={dueAria}
                    onClick={(e) => openChipSheet("due", e.currentTarget)}
                  >
                    <span className="pk-chip-lab">Due</span>
                    <span className={`pk-chip-txt${dueBody === "Not set" ? " mut" : ""}`}>
                      {dueBody}
                    </span>
                    <svg className="pk-chip-chev" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M6 9l6 6 6-6" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    className={`pk-chip pk-chipbtn${remindBody === "No reminder" ? " ghost" : ""}`}
                    aria-haspopup="dialog"
                    aria-expanded={chipSheet === "remind"}
                    aria-label={remindAria}
                    onClick={(e) => openChipSheet("remind", e.currentTarget)}
                  >
                    <span className="pk-chip-lab">Reminder</span>
                    <span className={`pk-chip-txt${remindBody === "No reminder" ? " mut" : ""}`}>
                      {remindBody}
                    </span>
                    <svg className="pk-chip-chev" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M6 9l6 6 6-6" />
                    </svg>
                  </button>
            </div>
            <div className="pk-body">
              <div className="pk-left">
                {/* ---------- instrument dock: one grey field, not a widget ---------- */}
                <aside className="pk-dock" aria-label="Instrument dock">
                  <div className="pk-dock-row">
                  <div className="pk-dial">
                    <div className="pk-k">Status</div>
                    <div className="pk-dialring">
                      <div className="pk-gauge" style={gaugeStyle} aria-hidden="true">
                        <b>{statusTag(statusFor(laneStatuses, card.column).label)}</b>
                      </div>
                      <div className="pk-dvwrap">
                        <SelectSheet
                          mode="single"
                          value={card.column}
                          onChange={(next) => void patchCard({ column: next })}
                          options={laneStatuses.map((s) => ({ id: s.key, label: s.label }))}
                          aria-label="Status"
                        />
                      </div>
                    </div>
                  </div>
                  <div className="pk-dial">
                    <div className="pk-k">Priority · load {load}</div>
                    <div className={`pk-hollow${priorityWeight >= 0.75 ? " high" : ""}`}>
                      {/* width stays the weight; the level's own colour paints it.
                          No colour on the level means no inline paint at all, so
                          the bar keeps the gradient (and its 0.85) it reads with
                          today, and the stored colour lands at full strength so
                          it matches the colour the settings panel shows. */}
                      <i
                        style={{
                          width: `${priorityWeight * 100}%`,
                          ...(priorityLevel?.color
                            ? { background: priorityLevel.color, opacity: 1 }
                            : null),
                        }}
                      />
                    </div>
                    <div className="pk-priorow">
                      <SelectSheet
                        mode="single"
                        /* a level that was deleted reads as "None" instead of the
                           orphaned index — the same fallback the chip and sort use */
                        value={String(priorityLevel ? card.priority : 0)}
                        onChange={(next) => void patchCard({ priority: Number(next) })}
                        options={priorityLevels.map((level, i) => ({
                          id: String(i),
                          label: level.label,
                        }))}
                        aria-label="Priority"
                      />
                      {/* the same account list, editable right here: adding a
                          level or recolouring one refreshes the dial options as
                          it saves (close re-reads prefs for the board's sake) */}
                      <button
                        type="button"
                        className="pk-prioedit-btn"
                        aria-label="Edit priority levels"
                        aria-expanded={prioEditorOpen}
                        title="Edit priority levels"
                        onClick={() => setPrioEditorOpen((open) => !open)}
                      >
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M12 20h9" />
                          <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5Z" />
                        </svg>
                      </button>
                    </div>
                    {prioEditorOpen && (
                      <PriorityLevelsEditor
                        levels={priorityLevels}
                        onLevelsChange={setPriorityLevels}
                        onClose={closePrioEditor}
                      />
                    )}
                  </div>
                  </div>
                  <div className="pk-dial pk-dial--assigned">
                    <div className="pk-k">Assigned</div>
                    {/* One control, one summary: the SelectSheet trigger already
                        lists every assignee (wrapping one name per row — see
                        .pk-ss-assigned below). The old second .pk-chips row
                        repeated the same names underneath it. */}
                    <SelectSheet
                      mode="multi"
                      clearable
                      className="pk-ss-assigned"
                      value={assignedIds}
                      onChange={(next) => void saveAssignees(next)}
                      options={assigneeOptions}
                      placeholder="Unassigned"
                      aria-label="Assigned to"
                    />
                  </div>
                  <div className="pk-save">
                    <span className="led" aria-hidden="true" />
                    Synced {relTime(card.updatedAt, new Date())} · autosave on
                  </div>
                </aside>
                <div className="pk-brief">
                    {spawned && (
                      <p className="pk-spawn" role="status">
                        <i aria-hidden="true" />
                        Next occurrence scheduled
                        {spawned.dueDate ? ` · ${formatDay(spawned.dueDate)}` : ""}
                      </p>
                    )}
                <div className="pk-sechead pk-deschead">
                  <p className="pk-lab">
                    Description <span className="mut">— click to edit in place</span>
                  </p>
                  {/* Files and Links share the header's right edge: each chip
                      opens its own frosted dropdown, so a card's documents sit
                      beside its relations without taking over the brief. */}
                  <button
                    type="button"
                    ref={filesChipRef}
                    className={`pk-chip pk-chipbtn pk-filechip${
                      attachments.length ? "" : " ghost"
                    }`}
                    aria-haspopup="dialog"
                    aria-expanded={filesOpen}
                    aria-label={`${t("peekFiles.title")}, ${attachments.length} attached`}
                    onClick={() => {
                      setLinksOpen(false);
                      setFilesOpen((open) => !open);
                    }}
                  >
                    <span className="pk-chip-lab">{t("peekFiles.title")}</span>
                    <span className="pk-chip-txt">{attachments.length}</span>
                    <svg className="pk-chip-chev" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M6 9l6 6 6-6" />
                    </svg>
                  </button>
                  {filesOpen && (
                    <div
                      className="pk-filespanel"
                      role="dialog"
                      aria-label={t("peekFiles.title")}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setFileDropOver(true);
                      }}
                      onDragLeave={() => setFileDropOver(false)}
                      onDrop={(e) => {
                        e.preventDefault();
                        setFileDropOver(false);
                        const picked = Array.from(e.dataTransfer.files ?? []);
                        if (picked.length) void uploadFiles(picked);
                      }}
                    >
                      <div className="pk-linklist">
                        <div className="pk-linkscroll">
                          {attachments.length === 0 ? (
                            <p className="pk-links-empty">{t("peekFiles.empty")}</p>
                          ) : (
                            <div className="pk-filelist">
                              {attachments.map((att) =>
                                isImageAttachment(att) ? (
                                  <div className="pk-filecard" key={att.id}>
                                    <button
                                      type="button"
                                      className="pk-filethumb"
                                      title={att.filename}
                                      aria-label={t("peekFiles.openFile", { name: att.filename })}
                                      onClick={() => openAttachment(att)}
                                    >
                                      <img
                                        src={`${attachmentHref(att)}?inline=1`}
                                        alt={att.filename}
                                        loading="lazy"
                                      />
                                    </button>
                                    <span className="pk-filemeta">
                                      <span className="pk-filename" title={att.filename}>
                                        {att.filename}
                                      </span>
                                      <span className="pk-filesize">
                                        {attachmentSize(att.size)}
                                      </span>
                                    </span>
                                    <button
                                      type="button"
                                      className="pk-link-x"
                                      aria-label={t("peekFiles.removeFile", { name: att.filename })}
                                      title={t("peekFiles.remove")}
                                      onClick={() => void deleteAttachment(att)}
                                    >
                                      <svg viewBox="0 0 24 24" aria-hidden="true">
                                        <path d="M6 6l12 12M18 6L6 18" />
                                      </svg>
                                    </button>
                                  </div>
                                ) : (
                                  <div className="pk-filerow" key={att.id}>
                                    <span className="pk-filekind" aria-hidden="true">
                                      {attachmentKind(att)}
                                    </span>
                                    <span className="pk-filemeta">
                                      <span className="pk-filename" title={att.filename}>
                                        {att.filename}
                                      </span>
                                      <span className="pk-filesize">
                                        {attachmentSize(att.size)}
                                      </span>
                                    </span>
                                    <button
                                      type="button"
                                      className="pk-add"
                                      aria-label={t("peekFiles.openFile", { name: att.filename })}
                                      onClick={() => openAttachment(att)}
                                    >
                                      {t("peekFiles.open")}
                                    </button>
                                    <button
                                      type="button"
                                      className="pk-link-x"
                                      aria-label={t("peekFiles.removeFile", { name: att.filename })}
                                      title={t("peekFiles.remove")}
                                      onClick={() => void deleteAttachment(att)}
                                    >
                                      <svg viewBox="0 0 24 24" aria-hidden="true">
                                        <path d="M6 6l12 12M18 6L6 18" />
                                      </svg>
                                    </button>
                                  </div>
                                )
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                      <div className={`pk-filedrop${fileDropOver ? " over" : ""}`}>
                        <button
                          type="button"
                          className="pk-add"
                          disabled={uploading}
                          onClick={() => filesInputRef.current?.click()}
                        >
                          {uploading ? t("peekFiles.uploading") : t("peekFiles.add")}
                        </button>
                        <span>{t("peekFiles.dropHint")}</span>
                        <input
                          ref={filesInputRef}
                          type="file"
                          multiple
                          hidden
                          accept=".pdf,.png,.jpg,.jpeg,.gif,.webp,.txt,.csv,.md,.json,.zip,.doc,.docx,.xls,.xlsx,.ppt,.pptx"
                          onChange={(e) => {
                            const picked = Array.from(e.target.files ?? []);
                            e.currentTarget.value = "";
                            if (picked.length) void uploadFiles(picked);
                          }}
                        />
                      </div>
                    </div>
                  )}
                  {/* Links lives at the top-right of this header now: the list
                      is a dropdown hanging from the chip, so the description,
                      its links and the footer own the left column's flow. */}
                  <button
                    type="button"
                    ref={linkChipRef}
                    className={`pk-chip pk-chipbtn pk-linkchip${
                      visibleRelations.length + visibleLinks.length ? "" : " ghost"
                    }`}
                    aria-haspopup="dialog"
                    aria-expanded={linksOpen}
                    aria-label={`Links, ${visibleRelations.length + visibleLinks.length} attached`}
                    onClick={() => {
                      setFilesOpen(false);
                      setLinksOpen((open) => !open);
                    }}
                  >
                    <span className="pk-chip-lab">Links</span>
                    <span className="pk-chip-txt">{visibleRelations.length + visibleLinks.length}</span>
                    <svg className="pk-chip-chev" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M6 9l6 6 6-6" />
                    </svg>
                  </button>
                  {linksOpen && (
                    <div className="pk-linkspanel" role="dialog" aria-label="Links">
                      <div className="pk-linklist">
                        <div className="pk-linkscroll" ref={linkScrollRef}>
                          {visibleRelations.length === 0 && visibleLinks.length === 0 && !linkFormOpen ? (
                            <p className="pk-links-empty">No links yet.</p>
                          ) : (
                            <div className="pk-linkrows">
                              {visibleRelations.map((rel) => (
                                <span
                                  className="pk-linkrow"
                                  data-full={rel.label}
                                  key={`rel:${rel.id}`}
                                >
                                  <LinkChip
                                    chip={{
                                      id: rel.id,
                                      kind: rel.kind,
                                      label: rel.label,
                                      meta: rel.meta,
                                    }}
                                    onOpen={() => navigate(rel.href)}
                                    onDetach={() => void deleteRelation(rel)}
                                    detachArmed={armedLinkId === rel.id}
                                  />
                                </span>
                              ))}
                              {visibleLinks.map((link) => (
                                <span
                                  className="pk-linkrow"
                                  data-full={link.label}
                                  key={`url:${link.id}`}
                                >
                                  <LinkChip
                                    chip={{
                                      id: link.id,
                                      kind: "url",
                                      label: link.label,
                                      href: link.href,
                                    }}
                                    onOpen={() => clickLink(link)}
                                    onDetach={() => void deleteLink(link)}
                                    detachArmed={armedLinkId === link.id}
                                  />
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                        {linkScrollable && <div className="pk-linkfade" aria-hidden="true" />}
                      </div>
                      <div className="pk-linkspanel-foot">
                        <button
                          type="button"
                          className="pk-add"
                          onClick={() => {
                            setLinkFormOpen((v) => !v);
                            setArmedLinkId(null);
                          }}
                        >
                          {linkFormOpen ? "Close" : "+ Attach"}
                        </button>
                      </div>
                      {linkFormOpen && (
                        <LinkAttachPicker
                          kinds={["task", "event", "url"]}
                          selfId={cardId}
                          onAttach={(target) => void attachRelation(target)}
                        />
                      )}
                    </div>
                  )}
                </div>
                    <div className="pk-desc-wrap">
                      <textarea
                        id="pk-desc-field"
                        className={`pk-desc${descExpanded ? " is-open" : ""}`}
                        aria-label="Description"
                        placeholder="Write something…"
                        rows={3}
                        ref={descRef}
                        value={descDraft ?? card.description ?? ""}
                        onChange={(e) => setDescDraft(e.target.value)}
                        /* typing into a clamped field opens it (measureDesc also
                           guards this) so the caret can never sit below the cap */
                        onFocus={() => {
                          if (descOverflow) setDescExpanded(true);
                        }}
                        onBlur={() => {
                          const next = (descDraft ?? card.description ?? "").trim();
                          if (next !== (card.description ?? "")) {
                            void patchCard({ description: next || null });
                          }
                        }}
                      />
                      {/* only while clamped: short or expanded text renders nothing here */}
                      {descOverflow && !descExpanded && (
                        <div className="pk-desc-fade" aria-hidden="true" />
                      )}
                      {descOverflow && (
                        <button
                          type="button"
                          className="pk-desc-more"
                          aria-expanded={descExpanded}
                          aria-controls="pk-desc-field"
                          onClick={() => setDescExpanded((open) => !open)}
                        >
                          {descExpanded ? "View less" : "View more"}
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M6 9l6 6 6-6" />
                          </svg>
                        </button>
                      )}
                    </div>
                    <div className="pk-meta">
                      <span>
                        Created <b>{stamp(card.createdAt)}</b>
                      </span>
                      <span>
                        Updated <b>{stamp(card.updatedAt)}</b>
                      </span>
                      <span>
                        Lane <b>{statusFor(laneStatuses, card.column).label}</b>
                      </span>
                    </div>
                    {/* Destructive action lives at the foot of the brief, not in the
                        header: beside Close on a 390px pane the two 30px buttons sat
                        6px apart, one mis-tap from losing the card. */}
                    <div className="pk-dangerrow">
                      <button
                        type="button"
                        className={`pk-danger${armedDelete ? " armed" : ""}`}
                        aria-label={armedDelete ? "Confirm delete task" : "Delete task"}
                        title={armedDelete ? "Click again to delete" : "Delete task"}
                        onClick={() => void deleteCard()}
                      >
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M4 7h16M10 7V5h4v2m-7 0 1 13h8l1-13M10 11v6m4-6v6" />
                        </svg>
                        <span>{armedDelete ? "Confirm delete" : "Delete task"}</span>
                      </button>
                    </div>
                </div>
              </div>
              {/* ---------- comments compartment ---------- */}
              <footer className="pk-compart">
                <div className="pk-comp-head">
                  <span className="t">Comments</span>
                  <span className="n">{comments.length}</span>
                  <span className="quiet">threaded</span>
                </div>
                <div className="pk-comp-scroll" ref={compScrollRef}>
                  {threads.length === 0 && <p className="pk-empty">Be the first to comment.</p>}
                  {threads.map((cm) => (
                    <div key={cm.id} className="pk-thread">
                      <CommentRow
                        comment={cm}
                        onReply={() => {
                          setReplyTo({ id: cm.id, author: cm.authorName ?? "comment" });
                          composerRef.current?.focus();
                        }}
                      />
                      {repliesFor(cm.id).length > 0 && (
                        <div className="pk-replies">
                          {repliesFor(cm.id).map((reply) => (
                            <CommentRow
                              key={reply.id}
                              comment={reply}
                              isReply
                              onReply={() => {
                                setReplyTo({ id: reply.id, author: reply.authorName ?? "comment" });
                                composerRef.current?.focus();
                              }}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
                <div className="pk-comp-foot">
                  {replyTo && (
                    <div className="pk-replyhint">
                      Replying to {replyTo.author}
                      <button
                        type="button"
                        aria-label="Cancel reply"
                        onClick={() => setReplyTo(null)}
                      >
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M6 6l12 12M18 6L6 18" />
                        </svg>
                      </button>
                    </div>
                  )}
                  <form
                    className="pk-composer"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void postComment();
                    }}
                  >
                    <div className="pk-cavatar" aria-hidden="true">
                      {initialsOf("Me", "ME")}
                    </div>
                    <textarea
                      className="pk-comp-in"
                      aria-label="Write a comment"
                      placeholder={replyTo ? `Reply to ${replyTo.author}…` : "Write a comment…"}
                      rows={1}
                      value={commentText}
                      ref={composerRef}
                      onChange={(e) => setCommentText(e.target.value)}
                      onKeyDown={(e) => {
                        /* Enter and Shift+Enter both keep their native line-break
                           behaviour; dispatch is Ctrl+Enter or Cmd+Enter (Shift is
                           not excluded, so Ctrl+Shift+Enter sends as well). */
                        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                          e.preventDefault();
                          void postComment();
                        }
                      }}
                    />
                    <button type="submit" className="pk-dispatch" disabled={!commentText.trim()}>
                      Post
                    </button>
                  </form>
                  <div className="pk-footnote">Enter adds a line · Ctrl/Cmd+Enter sends · Esc closes the brief</div>
                </div>
              </footer>
            </div>
          </>
        )}
      </div>
    </div>

      {/* header-chip dropdown: tags · blocked by · repeat. Portalled to body
          and measured against its chip, so it can never be clipped by the
          peek's scroll/overflow rules (SelectSheet has the same guarantees).
          The rows deliberately echo SelectSheet: search · options · Esc hint. */}
      {chipSheet && card && (
        <div
          className="pk-chipsheet"
          ref={chipSheetRef}
          role="dialog"
          aria-label={
            chipSheet === "tags"
              ? "Tags"
              : chipSheet === "blockers"
                ? "Blocked by"
                : chipSheet === "due"
                  ? "Due"
                  : "Reminder"
          }
          style={
            chipPos
              ? {
                  left: chipPos.left,
                  width: chipPos.width,
                  top: chipPos.up ? undefined : chipPos.top,
                  bottom: chipPos.up ? chipPos.bottom : undefined,
                  maxHeight: chipPos.maxH,
                }
              : { visibility: "hidden" }
          }
        >
          {chipSheet === "tags" &&
            (paletteFor !== null ? (
              /* -------- per-tag colour palette (token tones) -------- */
              <div className="pk-palette">
                <p className="pk-plegend">Colour · {paletteFor}</p>
                <div className="pk-prow">
                  {TAG_TONES.map((tone) => (
                    <button
                      key={tone}
                      type="button"
                      className={`pk-pswatch${(tagColors[paletteFor] ?? "ice") === tone ? " on" : ""}`}
                      aria-pressed={(tagColors[paletteFor] ?? "ice") === tone}
                      onClick={() => void setTagTone(paletteFor, tone)}
                    >
                      <i className={`pk-tdot t-${tone}`} aria-hidden="true" />
                      {TONE_LABELS[tone]}
                    </button>
                  ))}
                  <button
                    type="button"
                    className={`pk-pswatch${tagColors[paletteFor] === undefined ? " on" : ""}`}
                    aria-pressed={tagColors[paletteFor] === undefined}
                    onClick={() => void setTagTone(paletteFor, null)}
                  >
                    <i className="pk-tdot t-default" aria-hidden="true" />
                    Default
                  </button>
                </div>
                {tagNotice && <p className={`pk-tnotice ${tagNotice.kind}`}>{tagNotice.text}</p>}
                <div className="pk-tconfirm-acts">
                  <button type="button" className="pk-tbtn ghost" onClick={() => setPaletteFor(null)}>
                    Back to tags
                  </button>
                </div>
              </div>
            ) : (
              /* -------- tag list: pick · colour · create · delete -------- */
              <>
                <div className="pk-tsearch">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <circle cx="11" cy="11" r="7" />
                    <path d="M20 20l-3.5-3.5" />
                  </svg>
                  <input
                    autoFocus
                    value={chipQuery}
                    aria-label="Search or add a tag"
                    placeholder="Search or add a tag"
                    onChange={(e) => setChipQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && createTag) {
                        e.preventDefault();
                        const next = createTag;
                        setChipQuery("");
                        void saveTags([...(card.tags ?? []), next]);
                      }
                    }}
                  />
                </div>
                {tagNotice && (
                  <p className={`pk-tnotice ${tagNotice.kind}`} role="status">
                    {tagNotice.text}
                  </p>
                )}
                {confirmTag !== null ? (
                  <div className="pk-tconfirm" role="alertdialog" aria-label={`Remove tag ${confirmTag}`}>
                    <p>
                      Remove <b>{confirmTag}</b> everywhere? It comes off every card on this
                      board and out of saved-view filters, permanently.
                    </p>
                    <div className="pk-tconfirm-acts">
                      <button type="button" className="pk-tbtn ghost" onClick={() => setConfirmTag(null)}>
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="pk-tbtn danger"
                        onClick={() => void deleteTagOption(confirmTag)}
                      >
                        Remove tag
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="pk-sheetlist" role="listbox" aria-multiselectable="true" aria-label="Tag options">
                    {sheetTagList.map((tag) => {
                      const on = (card.tags ?? []).includes(tag);
                      const stored = storedTagColour(tagColors, tag);
                      return (
                        <div
                          key={tag}
                          className={`pk-trow${on ? " on" : ""}`}
                          role="option"
                          aria-selected={on}
                          onClick={() => void saveTags(toggleIn(card.tags ?? [], tag))}
                        >
                          <button
                            type="button"
                            className={stored ? "pk-tswatch" : `pk-tswatch t-${toneClassOf(tagColors, tag)}`}
                            style={stored ? { background: stored } : undefined}
                            aria-label={`Colour for ${tag}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setPaletteFor(tag);
                              setTagNotice(null);
                            }}
                          />
                          <span className="pk-trow-t">{tag}</span>
                          <button
                            type="button"
                            className="pk-ttrash"
                            aria-label={`Remove tag ${tag} from every card`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmTag(tag);
                              setTagNotice(null);
                            }}
                          >
                            <svg viewBox="0 0 24 24" aria-hidden="true">
                              <path d="M4 7h16" />
                              <path d="M9 7V4h6v3" />
                              <path d="M6 7l1 13h10l1-13" />
                            </svg>
                          </button>
                          {on && (
                            <svg className="pk-tcheck" viewBox="0 0 24 24" aria-hidden="true">
                              <path d="M4 12l5 5L20 6" />
                            </svg>
                          )}
                        </div>
                      );
                    })}
                    {createTag && (
                      <div
                        className="pk-trow create"
                        role="option"
                        aria-selected={false}
                        onClick={() => {
                          const next = createTag;
                          setChipQuery("");
                          void saveTags([...(card.tags ?? []), next]);
                        }}
                      >
                        Create “{createTag}”
                      </div>
                    )}
                    {sheetTagList.length === 0 && !createTag && (
                      <p className="pk-tempty">No tags yet — type to create one.</p>
                    )}
                  </div>
                )}
                <div className="pk-sheetfoot">
                  <span>
                    {prefsMissing ? "Colours won't persist" : `${(card.tags ?? []).length} on this card`}
                  </span>
                  <span>Esc to close</span>
                </div>
              </>
            ))}

          {chipSheet === "blockers" && (
            <>
              <div className="pk-tsearch">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="11" cy="11" r="7" />
                  <path d="M20 20l-3.5-3.5" />
                </svg>
                <input
                  autoFocus
                  value={chipQuery}
                  aria-label="Search cards"
                  placeholder="Search cards"
                  onChange={(e) => setChipQuery(e.target.value)}
                />
              </div>
              <div className="pk-sheetlist" role="listbox" aria-multiselectable="true" aria-label="Blocking cards">
                {sheetSiblingList.length === 0 && <p className="pk-tempty">No other cards on this board.</p>}
                {sheetSiblingList.map((c) => {
                  const on = blockerIds.includes(c.id);
                  return (
                    <div
                      key={c.id}
                      className={`pk-trow${on ? " on" : ""}`}
                      role="option"
                      aria-selected={on}
                      onClick={() => void saveBlockedBy(toggleIn(liveBlockers.map((r) => r.id), c.id))}
                    >
                      <span className="pk-trow-t">{c.title}</span>
                      <span className="pk-trow-meta">
                        {statusFor(laneStatuses, c.column).label}
                      </span>
                      {on && (
                        <svg className="pk-tcheck" viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M4 12l5 5L20 6" />
                        </svg>
                      )}
                    </div>
                  );
                })}
              </div>
              <div className="pk-sheetfoot">
                <span>{liveBlockers.length} blocking</span>
                <span>Esc to close</span>
              </div>
            </>
          )}

          {chipSheet === "due" && (
            <>
              <div className="pk-dvedit">{dueEditorNode()}</div>
              {dueError && (
                <p className="pk-dv-err" role="alert">
                  {dueError}
                </p>
              )}
              {/* what the next respawn would set, in the editor's own voice */}
              {nextDueIso && <p className="pk-rel-next">Next {stamp(nextDueIso)}</p>}
              <div className="pk-sheetfoot">
                <span>{dueBody === "Not set" ? "No deadline" : `Due · ${dueBody}`}</span>
                <span>Esc to close</span>
              </div>
            </>
          )}
          {chipSheet === "remind" && (
            <>
              <div className="pk-dvedit">{remindEditorNode()}</div>
              {remError && (
                <p className="pk-dv-err" role="alert">
                  {remError}
                </p>
              )}
              {nextRemindIso && <p className="pk-rel-next">Next {stamp(nextRemindIso)}</p>}
              <div className="pk-sheetfoot">
                <span>
                  {remindBody === "No reminder" ? "No reminder" : `Reminder · ${remindBody}`}
                </span>
                <span>Esc to close</span>
              </div>
            </>
          )}
        </div>
      )}
    </>,
    document.body
  );
}

function CommentRow({
  comment,
  isReply,
  onReply,
}: {
  comment: CardComment;
  isReply?: boolean;
  onReply: () => void;
}) {
  const name = comment.authorName ?? (comment.authorType === "agent" ? "Agent" : "User");
  const avatarClass = `pk-cavatar${comment.authorType === "agent" ? " alt" : ""}`;
  return (
    <div className={`pk-comment${isReply ? " pk-comment--reply" : ""}`}>
      <div className={avatarClass} aria-hidden="true">
        {initialsOf(name, comment.authorType === "agent" ? "AG" : "ME")}
      </div>
      <div className="pk-cmain">
        <div className="pk-cmeta">
          <span className="pk-who">{name}</span>
          <span className="pk-when">{stamp(comment.createdAt)}</span>
          <button type="button" className="pk-reply-btn" onClick={onReply}>
            Reply
          </button>
        </div>
        <div className="pk-cbody">{comment.body}</div>
      </div>
    </div>
  );
}
