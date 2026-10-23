import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import type {
  Agent,
  Card,
  CardColumn,
  CardComment,
  CardLink,
  WorkspacePageRef,
} from "../types";

/* ---------------------------------------------------------------------------
   CardPeek — "Mission dock" centre peek for a task card, shared by the Cockpit
   task-board widget and the task board page. Two columns: a written brief on
   the left, an instrument dock on the right (status gauge, priority ticks,
   due / assigned / reminder dials). A document first, editors second: every
   value reads as text and lifts a cyan hairline on hover/focus. Changes
   autosave — on blur for text, on change for pickers — so Esc or a backdrop
   click never loses typed data. Comments sit in a lower compartment with
   nested replies and a composer. Self-contained styling: index.css untouched.
   ------------------------------------------------------------------------- */

const PRIORITY_LABELS = ["None", "Low", "Medium", "High"];
const COLUMN_LABELS: Record<CardColumn, string> = {
  inbox: "Inbox",
  backlog: "Backlog",
  doing: "Doing",
  review: "Review",
  done: "Done",
};
const COLUMN_TAG: Record<CardColumn, string> = {
  inbox: "INBX",
  backlog: "BKLOG",
  doing: "DOING",
  review: "REVIEW",
  done: "DONE",
};
/** Gauge fill per lane — the dial reads as progress through the board. */
const COLUMN_STAGE: Record<CardColumn, number> = {
  inbox: 12,
  backlog: 30,
  doing: 62,
  review: 84,
  done: 100,
};
const MONTH_SHORT = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const MONTH_TITLE = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function formatDue(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso.slice(0, 10);
  const month = MONTH_SHORT[Number(m[2]) - 1] ?? m[2];
  return `${Number(m[3])} ${month}`;
}

/** Human date for the dials: "Oct 28" (or "Oct 28 · Wed" via dueWeekday). */
function formatDay(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso.slice(0, 10);
  return `${MONTH_TITLE[Number(m[2]) - 1] ?? m[2]} ${Number(m[3])}`;
}

function dueWeekday(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return "";
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(d.getTime())) return "";
  return WEEKDAY[d.getUTCDay()] ?? "";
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

export type CardPeekProps = {
  cardId: string;
  onClose: () => void;
  /** Optional escape hatch: hand the fully-loaded card to the edit modal. */
  onEdit?: (card: Card) => void;
  /** Called after any persisted change (comment/link/counting edits included). */
  onChanged?: () => void;
};

const PEEK_CSS = `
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
  padding: 18px 24px 14px;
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
  margin-bottom: 7px;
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

/* ---------------- body: brief + dock ---------------- */
.pk-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 248px;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}
.pk-brief { overflow-y: auto; padding: 16px 26px 20px; min-width: 0; overscroll-behavior: contain; }

.pk-strip { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; }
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
.pk-chip.doing { color: var(--pk-ice-deep); background: #e6f7ff; border-color: #bae6fd; }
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
  max-height: 340px;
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

.pk-gap { height: 22px; }
.pk-sechead { display: flex; align-items: center; gap: 8px; margin-bottom: 7px; }
.pk-sechead .pk-lab { margin: 0; }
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

/* ---------------- right instrument dock ---------------- */
.pk-dock {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow-y: auto;
  border-left: 1px solid var(--pk-hair);
  background: linear-gradient(180deg, rgba(238, 243, 249, 0.7), rgba(230, 237, 245, 0.55));
  backdrop-filter: blur(6px);
  overscroll-behavior: contain;
}
.pk-dock-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 16px 9px;
  border-bottom: 1px solid var(--pk-hair-2);
  font-family: var(--pk-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.28em;
  text-transform: uppercase;
  color: var(--pk-ink-4);
}
.pk-dock-head .dot { width: 5px; height: 5px; border-radius: 50%; background: var(--pk-ice-bright); box-shadow: 0 0 0 3px rgba(34, 211, 238, 0.15); flex: none; }
.pk-dial { flex: none; padding: 10px 16px; border-bottom: 1px solid var(--pk-hair-2); }
.pk-dial:last-of-type { border-bottom: none; }
.pk-k {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 7px;
  margin-bottom: 6px;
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
  background: conic-gradient(from 180deg, var(--pk-ice) 0 var(--pk-pct), var(--pk-hair-2) var(--pk-pct) 100%);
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
.pk-dv-sel { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; padding: 0; border: none; opacity: 0; appearance: none; cursor: pointer; }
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
.pk-dv-in::-webkit-calendar-picker-indicator { opacity: 0.35; width: 11px; height: 11px; filter: grayscale(1); cursor: pointer; }
.pk-dv:hover .pk-dv-in::-webkit-calendar-picker-indicator { opacity: 0.8; }
.pk-dv:focus-within .pk-dv-in::-webkit-calendar-picker-indicator { opacity: 0.9; }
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

.pk-save {
  margin-top: auto;
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 16px;
  border-top: 1px solid var(--pk-hair-2);
  font-family: var(--pk-mono);
  font-size: 8.5px;
  font-weight: 600;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--pk-ink-4);
}
.pk-save .led { width: 6px; height: 6px; border-radius: 50%; background: var(--pk-ice-bright); box-shadow: 0 0 0 3px rgba(34, 211, 238, 0.18); flex: none; }

/* ---------------- comments compartment ---------------- */
.pk-compart {
  flex: none;
  display: flex;
  flex-direction: column;
  max-height: 288px;
  border-top: 1px solid var(--pk-hair);
  background: rgba(247, 250, 253, 0.6);
}
.pk-comp-head { flex: none; display: flex; align-items: center; gap: 10px; padding: 9px 26px; border-bottom: 1px solid var(--pk-hair-2); }
.pk-comp-head .t { font-family: var(--pk-mono); font-size: 9.5px; font-weight: 600; letter-spacing: 0.26em; text-transform: uppercase; color: var(--pk-ink-2); }
.pk-comp-head .n { font-family: var(--pk-mono); font-size: 9px; font-weight: 600; color: var(--pk-ice-deep); background: #e6f7ff; border: 1px solid #bae6fd; border-radius: 99px; padding: 0 7px; }
.pk-comp-head .quiet { margin-left: auto; font-family: var(--pk-mono); font-size: 8.5px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--pk-ink-4); }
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
.pk-cbody { margin-top: 3px; font-size: 12.5px; line-height: 1.55; color: var(--pk-ink-2); max-width: 64ch; overflow-wrap: anywhere; white-space: pre-wrap; }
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
.pk-composer { display: flex; align-items: flex-end; gap: 10px; padding: 9px 26px 11px; }
.pk-composer .pk-cavatar { width: 22px; height: 22px; font-size: 8.5px; }
.pk-comp-in {
  flex: 1 1 auto;
  min-width: 0;
  max-height: 84px;
  padding: 6px 2px;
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

/* autosave pips: the footer of a control panel, not a save row */
.pk-footnote {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 26px 9px;
  font-family: var(--pk-mono);
  font-size: 8px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--pk-ink-4);
}

@media (max-width: 760px) {
  .pk-overlay { padding: 0; align-items: stretch; }
  .pk-pane { width: 100%; max-height: 100dvh; height: 100%; border-radius: 0; border-left: none; border-right: none; overflow-y: auto; }
  .pk-head { flex: none; padding: 14px 14px 12px; gap: 10px; }
  .pk-title, .pk-title-in { font-size: 19px; }
  .pk-body { display: block; flex: none; overflow: visible; }
  .pk-brief { overflow: visible; padding: 14px 16px 18px; }
  .pk-dock { border-left: none; border-top: 1px solid var(--pk-hair); overflow: visible; background: var(--pk-panel-2); }
  .pk-dock-head { padding: 10px 16px 8px; }
  .pk-dial { padding: 11px 16px; }
  .pk-dialring { gap: 10px; }
  .pk-compart { flex: none; max-height: none; }
  .pk-comp-scroll { max-height: none; overflow: visible; }
  .pk-comp-head { padding: 9px 16px; }
  .pk-comment { padding: 10px 16px; gap: 9px; }
  .pk-replies { margin-left: 26px; }
  .pk-reply { padding: 6px 16px 8px 12px; }
  .pk-empty { padding: 12px 16px; }
  .pk-composer, .pk-replyhint { padding-left: 16px; padding-right: 16px; }
  .pk-footnote { padding: 2px 16px 8px; }
  .pk-meta { margin-top: 14px; }
  .pk-reply-btn { opacity: 0.7; }
}
@media (hover: none) {
  .pk-reply-btn { opacity: 0.7; }
}
`;

export function CardPeek({ cardId, onClose, onEdit, onChanged }: CardPeekProps) {
  const navigate = useNavigate();
  const [card, setCard] = useState<Card | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [comments, setComments] = useState<CardComment[]>([]);
  const [links, setLinks] = useState<CardLink[]>([]);
  const [pages, setPages] = useState<WorkspacePageRef[] | null>(null);
  const [linkFormOpen, setLinkFormOpen] = useState(false);
  const [linkLabel, setLinkLabel] = useState("");
  const [linkKind, setLinkKind] = useState<"url" | "page">("url");
  const [linkUrl, setLinkUrl] = useState("");
  const [linkPageId, setLinkPageId] = useState("");
  const [armedLinkId, setArmedLinkId] = useState<string | null>(null);
  const [armedDelete, setArmedDelete] = useState(false);
  const [dialEdit, setDialEdit] = useState<"due" | "remind" | null>(null);
  const [commentText, setCommentText] = useState("");
  const [replyTo, setReplyTo] = useState<{ id: string; author: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [titleEditing, setTitleEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [descDraft, setDescDraft] = useState<string | null>(null); // null = untouched, live card value
  const paneRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const descRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    let alive = true;
    setCard(null);
    setComments([]);
    setLinks([]);
    setError(null);
    (async () => {
      try {
        const detail = await api<{ card: Card }>(`/api/user/cards/${cardId}`);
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
          const agentsRes = await api<{ agents: Agent[] }>("/api/user/agents");
          if (alive) setAgents(agentsRes.agents);
        } catch {
          /* agent list is cosmetic here */
        }
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : "Failed to open the card.");
      }
    })();
    return () => {
      alive = false;
    };
  }, [cardId]);

  /* Esc closes; focus stays inside the dialog while it is open. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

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

  /* Description reads as body copy: the field grows to fit, never scrolls. */
  useEffect(() => {
    const el = descRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 1, 340)}px`;
  }, [descDraft, card?.description, card?.id]);

  async function patchCard(updates: Record<string, unknown>) {
    try {
      const res = await api<{ card: Card }>(`/api/user/cards/${cardId}`, {
        method: "PATCH",
        body: JSON.stringify(updates),
      });
      setCard(res.card);
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save the card.");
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
      onClose();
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

  async function openLinkForm() {
    setLinkFormOpen(true);
    setArmedLinkId(null);
    if (pages === null) {
      try {
        const res = await fetch("/api/user/pages", { credentials: "include" });
        const body = (await res.json()) as { pages?: WorkspacePageRef[] };
        setPages(Array.isArray(body.pages) ? body.pages : []);
      } catch {
        setPages([]);
      }
    }
  }

  async function submitLink() {
    const label = linkLabel.trim();
    let href = "";
    const kind = linkKind;
    if (linkKind === "url") href = linkUrl.trim();
    else href = `page:${linkPageId}`;
    if (!label || !href || (kind === "page" && !linkPageId)) return;
    try {
      const res = await api<{ link: CardLink }>(`/api/user/cards/${cardId}/links`, {
        method: "POST",
        body: JSON.stringify({ label, href, kind }),
      });
      setLinks((prev) => [...prev, res.link]);
      setLinkFormOpen(false);
      setLinkLabel("");
      setLinkUrl("");
      setLinkPageId("");
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add the link.");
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

  function clickLink(link: CardLink) {
    if (link.href.startsWith("page:")) {
      navigate(`/docs?page=${link.href.slice(5)}`);
    } else {
      window.open(link.href, "_blank", "noopener,noreferrer");
    }
  }

  /* threaded view: top-level comments, replies indented under their parent */
  const threads = useMemo(() => {
    const tops = comments.filter((cm) => !cm.parentId && !cm.id.startsWith("opt-"));
    const pending = comments.filter((cm) => !cm.parentId && cm.id.startsWith("opt-"));
    return [
      ...tops,
      ...pending,
    ].sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
    );
  }, [comments]);

  const repliesFor = (id: string) =>
    comments
      .filter((cm) => cm.parentId === id)
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

  if (typeof document === "undefined") return null;

  const unassigned = !card?.assignedTo;
  const assigneeName = !card
    ? ""
    : card.assignedTo === "user"
      ? "Me"
      : card.assignedTo
        ? agents.find((a) => a.id === card.assignedTo)?.name ?? card.assigneeName ?? "Agent"
        : "Unassigned";
  const dueUnit = card?.dueDate ? `· ${dueWeekday(card.dueDate)}` : "";
  const reminderUnit = card?.remindAt ? `· ${formatDay(card.remindAt)}` : "";
  const load = card ? (card.priority / 3).toFixed(1) : "0.0";
  const gaugePct = card ? COLUMN_STAGE[card.column] : 0;
  const gaugeStyle = { ["--pk-pct" as string]: `${gaugePct}%` } as CSSProperties;

  return createPortal(
    <div
      className="pk-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={card ? `Task details — ${card.title}` : "Task details"}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <style>{PEEK_CSS}</style>
      <div className="pk-pane" ref={paneRef} tabIndex={-1}>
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
            {card && (
              <button
                type="button"
                className={`pk-tool${armedDelete ? " armed" : ""}`}
                aria-label={armedDelete ? "Confirm delete task" : "Delete task"}
                title={armedDelete ? "Click again to delete" : "Delete task"}
                onClick={() => void deleteCard()}
              >
                {armedDelete ? (
                  "Confirm"
                ) : (
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M4 7h16M10 7V5h4v2m-7 0 1 13h8l1-13M10 11v6m4-6v6" />
                  </svg>
                )}
              </button>
            )}
            <button
              type="button"
              className="pk-tool x"
              aria-label="Close"
              onClick={onClose}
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
            <div className="pk-body">
              <div className="pk-brief">
                <div className="pk-strip">
                  <span className={`pk-chip${card.column === "doing" ? " doing" : ""}`}>
                    <i aria-hidden="true" />
                    {COLUMN_LABELS[card.column]}
                  </span>
                  {card.priority > 0 && (
                    <span className={`pk-chip${card.priority >= 3 ? " high" : ""}`}>
                      {PRIORITY_LABELS[card.priority]}
                    </span>
                  )}
                  {card.dueDate && (
                    <span className="pk-chip">Due {formatDay(card.dueDate)}</span>
                  )}
                  {card.remindAt && (
                    <span className="pk-chip ghost">Remind {clockOf(card.remindAt)}</span>
                  )}
                </div>

                <p className="pk-lab">
                  Description <span className="mut">— click to edit in place</span>
                </p>
                <textarea
                  className="pk-desc"
                  aria-label="Description"
                  placeholder="Write something…"
                  rows={3}
                  ref={descRef}
                  value={descDraft ?? card.description ?? ""}
                  onChange={(e) => setDescDraft(e.target.value)}
                  onBlur={() => {
                    const next = (descDraft ?? card.description ?? "").trim();
                    if (next !== (card.description ?? "")) {
                      void patchCard({ description: next || null });
                    }
                  }}
                />

                <div className="pk-gap" />
                <div className="pk-sechead">
                  <p className="pk-lab">
                    Links <span className="mut">· attachments</span>
                  </p>
                  <button type="button" className="pk-add" onClick={() => void openLinkForm()}>
                    + Add
                  </button>
                </div>
                {links.length === 0 && !linkFormOpen ? (
                  <p className="pk-links-empty">No links attached.</p>
                ) : (
                  <div className="pk-links">
                    {links.map((link) => (
                      <div key={link.id} className="pk-link">
                        <button
                          type="button"
                          className="pk-link-open"
                          onClick={() => clickLink(link)}
                          title={
                            link.kind === "page"
                              ? "Open this workspace page"
                              : "Open in a new tab"
                          }
                        >
                          {link.kind === "page" ? (
                            <svg viewBox="0 0 24 24" aria-hidden="true">
                              <rect x="4" y="4" width="16" height="16" rx="3" />
                              <path d="M9 9h11M9 14h11" />
                            </svg>
                          ) : (
                            <svg viewBox="0 0 24 24" aria-hidden="true">
                              <path d="M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1" />
                              <path d="M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1" />
                            </svg>
                          )}
                          <span className="pk-pill">
                            <b>{link.kind === "page" ? "PAGE" : "URL"}</b>
                            <span>{link.label}</span>
                          </span>
                        </button>
                        <button
                          type="button"
                          className={`pk-link-x${armedLinkId === link.id ? " armed" : ""}`}
                          aria-label={
                            armedLinkId === link.id ? "Confirm delete link" : "Delete link"
                          }
                          onClick={() => void deleteLink(link)}
                        >
                          {armedLinkId === link.id ? (
                            "Confirm"
                          ) : (
                            <svg viewBox="0 0 24 24" aria-hidden="true">
                              <path d="M6 6l12 12M18 6L6 18" />
                            </svg>
                          )}
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {linkFormOpen && (
                  <form
                    className="pk-linkform"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void submitLink();
                    }}
                  >
                    <div className="pk-linkform-row">
                      <input
                        className="pk-in"
                        placeholder="Label"
                        value={linkLabel}
                        onChange={(e) => setLinkLabel(e.target.value)}
                        aria-label="Link label"
                        autoFocus
                      />
                      <span className="pk-kind">
                        <button
                          type="button"
                          className={`pk-kind-btn${linkKind === "url" ? " on" : ""}`}
                          aria-pressed={linkKind === "url"}
                          onClick={() => setLinkKind("url")}
                        >
                          URL
                        </button>
                        <button
                          type="button"
                          className={`pk-kind-btn${linkKind === "page" ? " on" : ""}`}
                          aria-pressed={linkKind === "page"}
                          onClick={() => setLinkKind("page")}
                        >
                          Page
                        </button>
                      </span>
                    </div>
                    <div className="pk-linkform-row">
                      {linkKind === "url" ? (
                        <input
                          className="pk-in"
                          placeholder="https://…"
                          value={linkUrl}
                          onChange={(e) => setLinkUrl(e.target.value)}
                          aria-label="Destination URL"
                        />
                      ) : (
                        <select
                          className="pk-in"
                          value={linkPageId}
                          onChange={(e) => setLinkPageId(e.target.value)}
                          aria-label="Destination page"
                        >
                          <option value="">Choose a page…</option>
                          {(pages ?? []).map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.title || "Untitled"}
                            </option>
                          ))}
                        </select>
                      )}
                      <button type="submit" className="pk-mini">
                        Attach
                      </button>
                    </div>
                  </form>
                )}

                <div className="pk-meta">
                  <span>
                    Created <b>{stamp(card.createdAt)}</b>
                  </span>
                  <span>
                    Updated <b>{stamp(card.updatedAt)}</b>
                  </span>
                  <span>
                    Lane <b>{COLUMN_LABELS[card.column]}</b>
                  </span>
                </div>
              </div>

              {/* ---------- instrument dock ---------- */}
              <aside className="pk-dock" aria-label="Instrument dock">
                <div className="pk-dock-head">
                  <span className="dot" aria-hidden="true" />
                  Instrument dock
                </div>

                <div className="pk-dial">
                  <div className="pk-k">Status</div>
                  <div className="pk-dialring">
                    <div className="pk-gauge" style={gaugeStyle} aria-hidden="true">
                      <b>{COLUMN_TAG[card.column]}</b>
                    </div>
                    <div className="pk-dv">
                      <span className="pk-dv-txt">{COLUMN_LABELS[card.column]}</span>
                      <svg className="pk-dv-chev" viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M6 9l6 6 6-6" />
                      </svg>
                      <select
                        className="pk-dv-sel"
                        aria-label="Status"
                        value={card.column}
                        onChange={(e) => void patchCard({ column: e.target.value })}
                      >
                        {Object.entries(COLUMN_LABELS).map(([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                <div className="pk-dial">
                  <div className="pk-k">Priority · load {load}</div>
                  <div className={`pk-hollow${card.priority >= 3 ? " high" : ""}`}>
                    <i style={{ width: `${(card.priority / 3) * 100}%` }} />
                  </div>
                  <div className="pk-dv">
                    <span className={`pk-dv-txt${card.priority === 0 ? " muted" : ""}`}>
                      {PRIORITY_LABELS[card.priority] ?? PRIORITY_LABELS[0]}
                    </span>
                    <svg className="pk-dv-chev" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M6 9l6 6 6-6" />
                    </svg>
                    <select
                      className="pk-dv-sel"
                      aria-label="Priority"
                      value={card.priority}
                      onChange={(e) => void patchCard({ priority: Number(e.target.value) })}
                    >
                      {PRIORITY_LABELS.map((label, i) => (
                        <option key={label} value={i}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div className="pk-dial">
                  <div className="pk-k">Due {dueUnit && <span>{dueUnit}</span>}</div>
                  <div className="pk-dv">
                    {dialEdit === "due" ? (
                      <input
                        type="date"
                        className="pk-dv-in"
                        aria-label="Due date"
                        autoFocus
                        value={card.dueDate ? card.dueDate.slice(0, 10) : ""}
                        onChange={(e) =>
                          void patchCard({
                            dueDate: e.target.value
                              ? new Date(`${e.target.value}T00:00:00Z`).toISOString()
                              : null,
                          })
                        }
                        onBlur={() => setDialEdit(null)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            e.stopPropagation();
                            setDialEdit(null);
                          }
                        }}
                      />
                    ) : (
                      <button
                        type="button"
                        className="pk-dv-hit"
                        aria-label={
                          card.dueDate
                            ? `Set due date, currently ${formatDay(card.dueDate)}`
                            : "Set due date, currently none"
                        }
                        onClick={() => setDialEdit("due")}
                      >
                        <span className={`pk-dv-txt${card.dueDate ? "" : " muted"}`}>
                          {card.dueDate ? formatDay(card.dueDate) : "Not set"}
                        </span>
                        <svg className="pk-dv-chev" viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M6 9l6 6 6-6" />
                        </svg>
                      </button>
                    )}
                  </div>
                </div>

                <div className="pk-dial">
                  <div className="pk-k">Assigned</div>
                  <div className="pk-dv">
                    <span className={`pk-dv-txt${unassigned ? " muted" : ""}`}>{assigneeName}</span>
                    <svg className="pk-dv-chev" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M6 9l6 6 6-6" />
                    </svg>
                    <select
                      className="pk-dv-sel"
                      aria-label="Assigned to"
                      value={card.assignedTo ?? ""}
                      onChange={(e) => void patchCard({ assignedTo: e.target.value || null })}
                    >
                      <option value="">Unassigned</option>
                      <option value="user">Me</option>
                      {agents
                        .filter((a) => a.active)
                        .map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                    </select>
                  </div>
                </div>

                <div className="pk-dial">
                  <div className="pk-k">Reminder {reminderUnit && <span>{reminderUnit}</span>}</div>
                  <div className="pk-dv">
                    {dialEdit === "remind" ? (
                      <input
                        type="datetime-local"
                        className="pk-dv-in"
                        aria-label="Remind at"
                        autoFocus
                        value={toLocalInput(card.remindAt)}
                        onChange={(e) => void patchCard({ remindAt: fromLocalInput(e.target.value) })}
                        onBlur={() => setDialEdit(null)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") {
                            e.stopPropagation();
                            setDialEdit(null);
                          }
                        }}
                      />
                    ) : (
                      <button
                        type="button"
                        className="pk-dv-hit"
                        aria-label={
                          card.remindAt
                            ? `Set reminder, currently ${stamp(card.remindAt)}`
                            : "Set reminder, currently none"
                        }
                        onClick={() => setDialEdit("remind")}
                      >
                        <span className={`pk-dv-txt${card.remindAt ? "" : " muted"}`}>
                          {card.remindAt ? clockOf(card.remindAt) : "No reminder"}
                        </span>
                        <svg className="pk-dv-chev" viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M6 9l6 6 6-6" />
                        </svg>
                      </button>
                    )}
                  </div>
                </div>

                <div className="pk-save">
                  <span className="led" aria-hidden="true" />
                  Synced {relTime(card.updatedAt, new Date())} · autosave on
                </div>
              </aside>
            </div>

            {/* ---------- comments compartment ---------- */}
            <footer className="pk-compart">
              <div className="pk-comp-head">
                <span className="t">Comments</span>
                <span className="n">{comments.length}</span>
                <span className="quiet">threaded</span>
              </div>
              <div className="pk-comp-scroll">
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
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void postComment();
                      }
                    }}
                  />
                  <button type="submit" className="pk-dispatch" disabled={!commentText.trim()}>
                    Dispatch
                  </button>
                </form>
                <div className="pk-footnote">Enter sends · Shift+Enter adds a line · Esc closes the brief</div>
              </div>
            </footer>
          </>
        )}
      </div>
    </div>,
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
