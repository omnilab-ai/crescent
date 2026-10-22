import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { ActivityHeatmap } from "../components/ActivityHeatmap";
import { CommandBar } from "../pages/CommandBar";
import type { ActivityData, CockpitData } from "../types";

/* ---------------------------------------------------------------------------
   Crescent Cockpit page — the frost command deck.

   Layout: a top row of CommandBar + a live recent-activity strip, the memo
   board and activity heatmap instrument panels, then Task board | Upcoming
   events columns. The bottom activity feed is retired: tap either live-strip
   trigger (or the CommandBar's right stats segment) for the full-history
   pop-up, and the memo board card for the memo board pop-up.

   Page-scoped styles only — index.css is not touched.
   ------------------------------------------------------------------------- */

const REFRESH_MS = 30_000;

/* One day-bucket of activity from the aggregate endpoint (per actor, per day). */
type ActivityEntry = { label: string; dayKey: string; count: number };

type Memo = {
  id: string;
  title: string;
  content: string;
  x: number;
  y: number;
  createdAt: string;
  updatedAt: string;
};

const MOBILE_MAX = 760;

function useIsMobile(): boolean {
  const [mobile, setMobile] = useState(() => window.innerWidth <= MOBILE_MAX);
  useEffect(() => {
    const onResize = () => setMobile(window.innerWidth <= MOBILE_MAX);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return mobile;
}

const COCKPIT_CSS = `
/* ---------- deck ---------- */
.ck-page {
  --ck-line: var(--frost-hair);
  --ck-line-soft: var(--frost-hair-soft);
  --ck-ink: var(--frost-ink);
  --ck-ink-2: var(--frost-ink-2);
  --ck-ink-3: var(--frost-ink-3);
  --ck-mono: var(--frost-mono);
  --ck-ice: var(--frost-ice);
  --ck-ice-deep: var(--frost-ice-deep);
  --ck-teal: var(--frost-teal);
  width: 100%;
  max-width: 1480px;
  margin: 0 auto;
}

.ck-page .ck-head {
  align-items: center;
  justify-content: space-between;
}
.ck-head-main {
  display: flex;
  align-items: baseline;
  gap: 12px;
  flex-wrap: wrap;
}
.ck-head-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ck-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: var(--ck-mono);
  font-size: 10.5px;
  letter-spacing: 0.04em;
  color: var(--ck-ink-2);
  background: var(--frost-panel-2);
  border: 1px solid var(--ck-line);
  border-radius: 999px;
  padding: 3px 10px;
  white-space: nowrap;
}
.ck-page .ck-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.ck-mono {
  font-family: var(--ck-mono);
  font-variant-numeric: tabular-nums;
}

/* ---------- frosted instrument panels ---------- */
.ck-page .ck-panel {
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.94) 0%, rgba(240, 245, 250, 0.88) 100%);
  border: 1px solid var(--ck-line);
  border-radius: 14px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.75), var(--frost-shadow);
  backdrop-filter: blur(14px) saturate(118%);
  -webkit-backdrop-filter: blur(14px) saturate(118%);
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
}
.ck-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 14px;
  border-bottom: 1px solid var(--ck-line-soft);
  background: linear-gradient(180deg, rgba(238, 243, 249, 0.85), rgba(238, 243, 249, 0.30));
}
.ck-panel-head h2 {
  margin: 0;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--ck-ink-3);
}
.ck-panel-hint {
  font-family: var(--ck-mono);
  font-size: 10px;
  letter-spacing: 0.04em;
  color: var(--ck-ink-3);
  white-space: nowrap;
}
.ck-panel-body {
  padding: 12px 14px 14px;
  min-width: 0;
}
.ck-empty {
  margin: 0;
  font-size: 12.5px;
  color: var(--ck-ink-3);
}

/* ---------- top row: command bar + live activity strip ---------- */
.ck-topbar {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  gap: 14px;
  align-items: stretch;
}
/* Full-history trigger: the CommandBar's right stats segment is clickable. */
.ck-page .cmdbar .stats-right {
  cursor: pointer;
  transition: outline-color 0.15s ease;
  outline: 2px solid transparent;
  outline-offset: -2px;
}
.ck-page .cmdbar .stats-right:hover {
  outline-color: rgba(14, 185, 233, 0.35);
}
.ck-acti-feed {
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.94) 0%, rgba(240, 245, 250, 0.88) 100%);
  border: 1px solid var(--ck-line);
  border-radius: 14px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.75), var(--frost-shadow);
  backdrop-filter: blur(14px) saturate(118%);
  -webkit-backdrop-filter: blur(14px) saturate(118%);
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
}
.ck-live-head {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 9px 13px;
  border-bottom: 1px solid var(--ck-line-soft);
  font-family: var(--ck-mono);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--ck-ink-3);
  cursor: pointer;
}
.ck-live-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  flex: none;
  background: var(--ck-ice);
  box-shadow: 0 0 0 3px rgba(14, 185, 233, 0.18);
  animation: ck-live-pulse 2.4s ease-in-out infinite;
}
@keyframes ck-live-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.35; }
}
.ck-acti-rows {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.ck-acti-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 13px;
  font-family: var(--ck-mono);
  font-size: 11px;
  color: var(--ck-ink-2);
  border-bottom: 1px solid var(--ck-line-soft);
  cursor: pointer;
  transition: background 0.15s ease;
  min-width: 0;
}
.ck-acti-row:last-child {
  border-bottom: none;
}
.ck-acti-row:hover {
  background: var(--frost-ice-wash);
}
.ck-acti-row-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex: none;
  background: var(--ck-ice);
}
.ck-acti-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ck-acti-when {
  flex: none;
  font-family: var(--ck-mono);
  font-size: 10px;
  color: var(--ck-ink-3);
  font-variant-numeric: tabular-nums;
}
.ck-acti-empty {
  padding: 12px 13px;
  font-size: 12px;
  color: var(--ck-ink-3);
}

/* ---------- instrument row ---------- */
.ck-instruments {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr);
  gap: 14px;
  align-items: stretch;
}

/* memo board panel (centre column) */
.ck-memo {
  height: 100%;
  min-height: 380px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.ck-memo-icon {
  appearance: none;
  border: 1px solid var(--ck-line);
  background: var(--frost-panel-2);
  color: var(--ck-ice-deep);
  border-radius: 8px;
  width: 24px;
  height: 24px;
  display: grid;
  place-items: center;
  cursor: pointer;
  font-family: var(--ck-mono);
  font-size: 14px;
  line-height: 1;
  transition: background 0.15s ease;
}
.ck-memo-icon:hover {
  background: var(--frost-ice-wash);
}
.ck-memo-icon:focus-visible {
  outline: 2px solid var(--ck-ice);
  outline-offset: 2px;
}
.ck-memo-grid {
  display: flex;
  flex-direction: column;
  gap: 9px;
  overflow: hidden;
  padding: 11px 13px 13px;
  min-height: 0;
}
.ck-memo-card {
  position: relative;
  padding: 8px 11px 9px 14px;
  border-radius: 3px;
  border: 1px solid rgba(14, 165, 233, 0.16);
  background: linear-gradient(180deg, rgba(248, 252, 255, 0.98), rgba(235, 245, 252, 0.94));
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
  cursor: pointer;
  min-width: 0;
}
.ck-memo-card::before {
  /* torn-paper washi tab */
  content: "";
  position: absolute;
  left: -3px;
  top: 50%;
  width: 7px;
  height: 26px;
  transform: translateY(-50%);
  background: var(--ck-ice);
  opacity: 0.55;
  border-radius: 1px;
  clip-path: polygon(0 0, 100% 12%, 70% 100%, 0 100%);
}
.ck-memo-card:nth-child(odd) {
  transform: rotate(-0.8deg);
}
.ck-memo-card:nth-child(even) {
  transform: rotate(0.8deg);
}
.ck-memo-title {
  font-family: var(--ck-mono);
  font-size: 11px;
  font-weight: 700;
  font-variant: small-caps;
  letter-spacing: 0.06em;
  color: var(--ck-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ck-memo-date {
  margin-top: 3px;
  font-family: var(--ck-mono);
  font-size: 9.5px;
  color: var(--ck-ink-3);
}

/* heatmap panel (ActivityHeatmap component) */
.ck-heat .activity-panel {
  margin-top: 0;
}
.ck-heat .activity-head {
  margin-bottom: 10px;
  padding: 9px 14px 0;
}
.ck-heat .activity-head h2 {
  font-family: var(--ck-mono);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--ck-ink-3);
}
.ck-heat .activity-legend {
  font-family: var(--ck-mono);
  font-size: 9.5px;
  color: var(--ck-ink-3);
}
.ck-heat .activity-scroll {
  overflow-x: auto;
  max-width: 100%;
  padding: 0 14px 12px;
  scrollbar-width: thin;
  scrollbar-color: rgba(14, 165, 233, 0.35) transparent;
}
.ck-heat .activity-tick {
  font-family: var(--ck-mono);
  font-size: 9px;
  color: var(--ck-ink-3);
}
/* plain label styling: no white pill highlight behind actor names */
.ck-heat .activity-actor {
  background: none;
  font-family: var(--ck-mono);
  font-size: 11px;
  color: var(--ck-ink-2);
  text-overflow: ellipsis;
  overflow: hidden;
  white-space: nowrap;
}
.ck-heat .activity-cell {
  border-color: var(--ck-line-soft);
  background: rgba(15, 23, 42, 0.05);
}
.ck-heat .activity-cell.lvl-1 {
  background: rgba(14, 165, 233, 0.10);
  border-color: transparent;
}
.ck-heat .activity-cell.lvl-2 {
  background: rgba(14, 165, 233, 0.24);
  border-color: transparent;
}
.ck-heat .activity-cell.lvl-3 {
  background: rgba(14, 165, 233, 0.42);
  border-color: transparent;
}
.ck-heat .activity-cell.lvl-4 {
  background: rgba(14, 165, 233, 0.62);
  border-color: transparent;
}
.ck-heat .activity-cell.lvl-5 {
  background: var(--ck-ice);
  border-color: transparent;
}
.ck-heat .cockpit-empty {
  margin: 0;
  padding: 0 14px 14px;
  font-size: 12.5px;
  color: var(--ck-ink-3);
}

/* ---------- list columns ---------- */
.ck-columns {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}
.ck-column {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}
.ck-rows {
  display: flex;
  flex-direction: column;
}
.ck-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px;
  border-radius: 9px;
  text-align: left;
  cursor: pointer;
  transition: background 0.15s ease;
}
.ck-row:hover {
  background: var(--frost-ice-wash);
}
.ck-row:focus-visible {
  outline: 2px solid var(--ck-ice);
  outline-offset: 1px;
}
.ck-row-title {
  flex: 1;
  min-width: 0;
  font-size: 12.5px;
  color: var(--ck-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ck-prio {
  width: 6px;
  height: 6px;
  border-radius: 2px;
  flex: none;
}
.ck-prio.high {
  background: #e11d48;
}
.ck-prio.med {
  background: var(--ck-teal);
}
.ck-prio.low {
  background: rgba(15, 23, 42, 0.26);
}
.ck-mark {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex: none;
}
.ck-mark.event {
  background: var(--ck-ice);
}
.ck-tag {
  font-family: var(--ck-mono);
  font-size: 9.5px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--ck-ink-2);
  background: var(--frost-panel-2);
  border: 1px solid var(--ck-line);
  border-radius: 999px;
  padding: 2px 8px;
  white-space: nowrap;
}
.ck-avatar {
  width: 22px;
  height: 22px;
  border-radius: 7px;
  display: grid;
  place-items: center;
  flex: none;
  font-family: var(--ck-mono);
  font-size: 9.5px;
  font-weight: 700;
  color: #ffffff;
  background: linear-gradient(150deg, var(--ck-ice-deep), var(--ck-ice));
}
.ck-row-time {
  font-family: var(--ck-mono);
  font-size: 11px;
  color: var(--ck-ink-2);
  font-variant-numeric: tabular-nums;
}
.ck-row-due {
  font-family: var(--ck-mono);
  font-size: 10.5px;
  color: var(--ck-ink-3);
}
.ck-day-sep {
  font-family: var(--ck-mono);
  font-size: 9.5px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--ck-ink-3);
  padding: 11px 8px 5px;
}
.ck-day-sep:first-child {
  padding-top: 0;
}
.ck-link {
  appearance: none;
  border: none;
  background: transparent;
  padding: 0;
  cursor: pointer;
  font: inherit;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--ck-ice-deep);
}
.ck-link:hover {
  color: var(--ck-ice);
  text-decoration: underline;
}
.ck-link:focus-visible {
  outline: 2px solid var(--ck-ice);
  outline-offset: 2px;
}

/* ---------- modals ---------- */
.ck-overlay {
  position: fixed;
  inset: 0;
  z-index: 60;
  background: rgba(9, 16, 26, 0.42);
  backdrop-filter: blur(7px) saturate(110%);
  -webkit-backdrop-filter: blur(7px) saturate(110%);
  display: grid;
  place-items: center;
  padding: 18px;
}
.ck-modal {
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.96) 0%, rgba(240, 245, 250, 0.92) 100%);
  border: 1px solid var(--ck-line);
  border-radius: 14px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.75), 0 18px 50px rgba(15, 23, 42, 0.22);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.ck-modal.acti {
  width: min(560px, 92vw);
  max-height: 82vh;
}
.ck-modal.memos {
  width: min(760px, 92vw);
  max-height: 84vh;
}
.ck-modal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 11px 16px;
  border-bottom: 1px solid var(--ck-line-soft);
}
.ck-modal-head h2 {
  margin: 0;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--ck-ink-2);
}
.ck-modal-body {
  padding: 12px 16px 16px;
  overflow-y: auto;
  min-height: 0;
  flex: 1;
}
.ck-modal-close {
  appearance: none;
  border: 1px solid var(--ck-line);
  background: var(--frost-panel-2);
  color: var(--ck-ink-3);
  border-radius: 8px;
  width: 26px;
  height: 26px;
  display: grid;
  place-items: center;
  cursor: pointer;
  font-family: var(--ck-mono);
  font-size: 13px;
  line-height: 1;
}
.ck-modal-close:hover {
  color: var(--ck-ink);
  background: var(--frost-ice-wash);
}

/* activity pop-up: range + grouped list */
.ck-ranges {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.ck-range-btn {
  appearance: none;
  border: 1px solid var(--ck-line);
  background: var(--frost-panel-2);
  color: var(--ck-ink-2);
  font-family: var(--ck-mono);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  border-radius: 999px;
  padding: 5px 12px;
  cursor: pointer;
  transition: background 0.15s ease, color 0.15s ease;
}
.ck-range-btn:hover {
  background: var(--frost-ice-wash);
}
.ck-range-btn.on {
  background: rgba(14, 185, 233, 0.14);
  border-color: var(--ck-ice);
  color: var(--ck-ice-deep);
}
.ck-group-sep {
  font-family: var(--ck-mono);
  font-size: 9.5px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--ck-ink-3);
  padding: 12px 2px 5px;
}
.ck-group-sep:first-child {
  padding-top: 0;
}
.ck-hist-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 8px;
  border-radius: 9px;
  min-width: 0;
}
.ck-hist-row + .ck-hist-row {
  border-top: 1px solid transparent;
}
.ck-hist-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  flex: none;
  background: var(--ck-ice);
}
.ck-hist-name {
  font-family: var(--ck-mono);
  font-size: 11px;
  color: var(--ck-ink);
  flex: none;
}
.ck-hist-text {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--ck-ink-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ck-hist-when {
  font-family: var(--ck-mono);
  font-size: 10px;
  color: var(--ck-ink-3);
  flex: none;
  font-variant-numeric: tabular-nums;
}

/* memo board pop-up */
.ck-mboard-toolbar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 16px;
  border-bottom: 1px solid var(--ck-line-soft);
}
.ck-mboard-hint {
  font-family: var(--ck-mono);
  font-size: 9.5px;
  letter-spacing: 0.06em;
  color: var(--ck-ink-3);
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ck-mboard {
  position: relative;
  height: 54vh;
  min-height: 300px;
  overflow: auto;
  background:
    linear-gradient(rgba(14, 165, 233, 0.05) 1px, transparent 1px) 0 0 / 100% 28px,
    rgba(240, 246, 252, 0.6);
}
.ck-sticker {
  position: absolute;
  width: 176px;
  min-height: 96px;
  padding: 9px 11px 9px 15px;
  border-radius: 3px;
  border: 1px solid rgba(14, 165, 233, 0.18);
  background: linear-gradient(180deg, rgba(248, 252, 255, 0.98), rgba(235, 245, 252, 0.94));
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.12);
  cursor: grab;
  user-select: none;
  touch-action: none;
  overflow: hidden;
}
.ck-sticker::before {
  content: "";
  position: absolute;
  left: -4px;
  top: 14px;
  width: 8px;
  height: 28px;
  background: var(--ck-ice);
  opacity: 0.55;
  border-radius: 1px;
  clip-path: polygon(0 0, 100% 12%, 70% 100%, 0 100%);
}
.ck-sticker:nth-child(odd) {
  transform: rotate(-0.8deg);
}
.ck-sticker:nth-child(even) {
  transform: rotate(0.8deg);
}
.ck-sticker.dragging {
  cursor: grabbing;
  box-shadow: 0 8px 22px rgba(15, 23, 42, 0.22);
  transform: none;
  z-index: 5;
}
.ck-sticker.editing {
  cursor: text;
  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.2);
}
.ck-stick-title {
  font-family: var(--ck-mono);
  font-size: 11px;
  font-weight: 700;
  font-variant: small-caps;
  letter-spacing: 0.06em;
  color: var(--ck-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin: 0 0 4px;
}
.ck-stick-content {
  margin: 0;
  font-size: 11.5px;
  color: var(--ck-ink-2);
  max-height: 64px;
  overflow: hidden;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.ck-stick-date {
  font-family: var(--ck-mono);
  font-size: 9px;
  color: var(--ck-ink-3);
  margin-top: 6px;
}
.ck-stick-edit {
  width: 100%;
  height: 78px;
  resize: none;
  border: 1px solid rgba(14, 165, 233, 0.4);
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.9);
  font-family: var(--ck-mono);
  font-size: 11.5px;
  color: var(--ck-ink);
  padding: 5px 6px;
  outline: none;
}
.ck-stick-edit:focus-visible {
  outline: 2px solid var(--ck-ice);
  outline-offset: 1px;
}
.ck-stick-done {
  margin-top: 5px;
  width: 100%;
  appearance: none;
  border: 1px solid var(--ck-line);
  background: var(--frost-panel-2);
  font-family: var(--ck-mono);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--ck-ice-deep);
  border-radius: 6px;
  padding: 4px 0;
  cursor: pointer;
}
.ck-stick-done:hover {
  background: var(--frost-ice-wash);
}

/* ---------- stack ---------- */
@media (max-width: 1240px) {
  .ck-instruments {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@media (max-width: 1000px) {
  .ck-topbar {
    grid-template-columns: minmax(0, 1fr);
  }
  .ck-columns {
    grid-template-columns: minmax(0, 1fr);
  }
  .ck-column {
    gap: 14px;
  }
}
@media (max-width: 760px) {
  .ck-instruments {
    grid-template-columns: minmax(0, 1fr);
  }
  .ck-head {
    align-items: flex-start;
  }
  .ck-page {
    padding-bottom: calc(74px + env(safe-area-inset-bottom));
  }
  .ck-column:first-child {
    display: contents;
  }
  /* memo pop-up: cards re-flow to a vertical stack */
  .ck-mboard {
    height: auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px;
  }
  .ck-sticker,
  .ck-sticker:nth-child(odd),
  .ck-sticker:nth-child(even) {
    position: static;
    transform: none;
    width: 100%;
    min-width: 0;
    min-height: 0;
  }
}
`;

function priorityClass(priority: number): string {
  if (priority >= 3) return "high";
  if (priority === 2) return "med";
  return "low";
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

function formatDueDate(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function eventDayKey(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function daySeparatorLabel(d: Date, today: Date): string {
  const key = eventDayKey(d);
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  if (key === eventDayKey(today)) return "Today";
  if (key === eventDayKey(tomorrow)) return "Tomorrow";
  return d.toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

/** Group events by calendar day, keeping the server order inside each day. */
function groupByDay(
  events: CockpitData["upcoming_events"],
  today: Date
): { label: string; events: CockpitData["upcoming_events"] }[] {
  const grouped: { label: string; events: CockpitData["upcoming_events"] }[] = [];
  for (const event of events) {
    const label = daySeparatorLabel(new Date(event.starts_at), today);
    const last = grouped[grouped.length - 1];
    if (last && last.label === label) last.events.push(event);
    else grouped.push({ label, events: [event] });
  }
  return grouped;
}

/** "today" / "3d ago" for a UTC day key such as "2026-10-20". */
function relativeDay(dayKey: string, now: Date): string {
  const then = new Date(`${dayKey}T00:00:00Z`).getTime();
  if (Number.isNaN(then)) return "—";
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const days = Math.round((today - then) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "1d ago";
  return `${days}d ago`;
}

/** Which age group a UTC day key belongs to (activity history pop-up). */
function historyGroup(dayKey: string, now: Date): "Today" | "Yesterday" | "This week" | "Earlier" {
  const then = new Date(`${dayKey}T00:00:00Z`).getTime();
  if (Number.isNaN(then)) return "Earlier";
  const startOfToday = new Date(now);
  startOfToday.setUTCHours(0, 0, 0, 0);
  const yesterday = startOfToday.getTime() - 86_400_000;
  const week = startOfToday.getTime() - 7 * 86_400_000;
  if (then >= startOfToday.getTime()) return "Today";
  if (then >= yesterday) return "Yesterday";
  if (then >= week) return "This week";
  return "Earlier";
}

/**
 * Centre-seeking spiral placement for a fresh memo. Tries the exact centre
 * first; when a live memo's bounding box overlaps, walks 8 directions per ring
 * (radius steps of 6% of the board); as a last resort places at a random spot
 * that never blocks a precisely centred memo.
 */
function findFreeSpot(existing: { x: number; y: number }[]): { x: number; y: number } {
  const HALF_W = 10;
  const HALF_H = 8;
  const STEP = 6;
  const RADIUS_MAX = 44;

  const overlaps = (x: number, y: number): boolean =>
    existing.some(
      (m) => Math.abs(m.x - x) < 2 * HALF_W && Math.abs(m.y - y) < 2 * HALF_H
    );

  const dirs = [
    [1, 0], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 1],
  ];

  for (let radius = STEP; radius <= RADIUS_MAX; radius += STEP) {
    for (const [dx, dy] of dirs) {
      const x = Math.min(90, Math.max(10, 50 + dx * radius));
      const y = Math.min(90, Math.max(10, 50 + dy * radius));
      if (!overlaps(x, y)) return { x, y };
    }
  }
  return { x: 10 + Math.random() * 80, y: 10 + Math.random() * 80 };
}

const RANGES: { label: string; days: number }[] = [
  { label: "Today", days: 1 },
  { label: "7 days", days: 7 },
  { label: "30 days", days: 30 },
  { label: "90 days", days: 90 },
  { label: "All", days: 90 },
];

export function CockpitPage() {
  const navigate = useNavigate();
  const isMobile = useIsMobile();
  const [data, setData] = useState<CockpitData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [strip, setStrip] = useState<ActivityEntry[]>([]);
  const [stripError, setStripError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [actOpen, setActOpen] = useState(false);
  const [actDays, setActDays] = useState(90);
  const [histData, setHistData] = useState<ActivityData | null>(null);
  const [histError, setHistError] = useState<string | null>(null);
  const [memoOpen, setMemoOpen] = useState(false);
  const [memos, setMemos] = useState<Memo[] | null>(null);
  const [memoError, setMemoError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [dragPos, setDragPos] = useState<{ id: string; x: number; y: number } | null>(null);
  const inflight = useRef(false);
  const stripInflight = useRef(false);
  const boardRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    // "focus" and "visibilitychange" can both fire when the window regains
    // focus; without this guard that would fire two overlapping requests.
    if (inflight.current) return;
    inflight.current = true;
    try {
      const res = await api<CockpitData>("/api/user/cockpit");
      setData(res);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load cockpit data.");
    } finally {
      inflight.current = false;
      setLoading(false);
    }
  }, []);

  const loadStrip = useCallback(async () => {
    if (stripInflight.current) return;
    stripInflight.current = true;
    try {
      const res = await api<ActivityData>("/api/user/activity?days=3");
      const entries: ActivityEntry[] = [];
      for (const actor of res.actors) {
        for (const [dayKey, count] of Object.entries(actor.per_day)) {
          if ((count ?? 0) > 0) {
            entries.push({ label: actor.label, dayKey, count });
          }
        }
      }
      entries.sort((a, b) => (a.dayKey < b.dayKey ? 1 : a.dayKey > b.dayKey ? -1 : b.count - a.count));
      setStrip(entries.slice(0, 5));
      setStripError(null);
    } catch (err) {
      setStripError(err instanceof Error ? err.message : "Failed to load activity.");
    } finally {
      stripInflight.current = false;
    }
  }, []);

  const loadMemos = useCallback(async () => {
    try {
      const res = await api<{ items: Memo[] }>("/api/user/memos");
      setMemos(res.items);
      setMemoError(null);
    } catch (err) {
      setMemoError(err instanceof Error ? err.message : "Failed to load memos.");
    }
  }, []);

  useEffect(() => {
    void load();
    const interval = setInterval(() => void load(), REFRESH_MS);
    const onFocus = () => void load();
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load]);

  useEffect(() => {
    void loadStrip();
    const interval = setInterval(() => void loadStrip(), REFRESH_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void loadStrip();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [loadStrip]);

  // the deck clock ticks once a second
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  // The full-history trigger: the CommandBar's right stats segment belongs to
  // the untouched original widget, so a delegated document-level listener
  // opens the activity pop-up when it (or the strip) is clicked.
  useEffect(() => {
    const onTrigger = (event: Event) => {
      // Clicks inside an open modal belong to it; the overlay closes itself.
      const target = event.target as Element | null;
      if (target?.closest(".ck-overlay, .ck-modal")) return;
      if (target?.closest(".cmdbar .stats-right, .ck-acti-feed")) {
        setActOpen(true);
      }
    };
    document.addEventListener("click", onTrigger);
    return () => document.removeEventListener("click", onTrigger);
  }, []);

  // activity pop-up data whenever it opens or the range changes
  useEffect(() => {
    if (!actOpen) return;
    let cancelled = false;
    api<ActivityData>(`/api/user/activity?days=${actDays}`)
      .then((res) => {
        if (!cancelled) {
          setHistData(res);
          setHistError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) setHistError(err instanceof Error ? err.message : "Failed to load activity.");
      });
    return () => {
      cancelled = true;
    };
  }, [actOpen, actDays]);

  useEffect(() => {
    if (!actOpen && !memoOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setActOpen(false);
        setMemoOpen(false);
        setEditingId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [actOpen, memoOpen]);

  useEffect(() => {
    void loadMemos();
  }, [loadMemos]);

  const items = data?.kanban_items ?? [];
  const upcoming = (data?.upcoming_events ?? []).filter((event) => event.kind !== "reminder");
  const agentById = useRef<Map<string, { name: string }>>(new Map());

  // Assign gaps: the cockpit payload carries assignee ids only. Resolve the
  // names in the background so cards can show initials where known.
  useEffect(() => {
    let cancelled = false;
    api<{ agents: { id: string; name: string; active: boolean }[] }>("/api/user/agents")
      .then((res) => {
        if (!cancelled) {
          agentById.current = new Map(
            res.agents.filter((agent) => agent.active).map((agent) => [agent.id, agent])
          );
        }
      })
      .catch(() => {
        /* avatars are best-effort; the ids still render without a name */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const eventGroups = groupByDay(upcoming, now);
  const pending = data?.pending_tasks ?? 0;

  /* full-history list: day buckets grouped by relative age */
  const histEntries: ActivityEntry[] = [];
  for (const actor of histData?.actors ?? []) {
    for (const [dayKey, count] of Object.entries(actor.per_day)) {
      if ((count ?? 0) > 0) histEntries.push({ label: actor.label, dayKey, count });
    }
  }
  histEntries.sort((a, b) => (a.dayKey < b.dayKey ? 1 : a.dayKey > b.dayKey ? -1 : b.count - a.count));
  const groupedHist: { label: string; entries: ActivityEntry[] }[] = [];
  for (const entry of histEntries) {
    const group = historyGroup(entry.dayKey, now);
    const last = groupedHist[groupedHist.length - 1];
    if (last && last.label === group) last.entries.push(entry);
    else groupedHist.push({ label: group, entries: [entry] });
  }

  /* memo pop-up helpers */
  const memoList = memos ?? [];

  function positionOf(memo: Memo): { x: number; y: number } {
    if (!isMobile && dragPos && dragPos.id === memo.id) return dragPos;
    return { x: memo.x, y: memo.y };
  }

  async function patchMemo(id: string, patch: Partial<Pick<Memo, "x" | "y" | "title" | "content">>) {
    const res = await api<{ item: Memo }>(`/api/user/memos/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
    setMemos((prev) => (prev ?? []).map((m) => (m.id === id ? res.item : m)));
  }

  async function createMemo() {
    try {
      const spot = findFreeSpot(memoList);
      const text = `New memo ${new Date().toLocaleDateString(undefined, { day: "numeric", month: "short" })}`;
      const res = await api<{ item: Memo }>("/api/user/memos", {
        method: "POST",
        body: JSON.stringify({ ...spot, title: text, content: "" }),
      });
      setMemos((prev) => [res.item, ...(prev ?? [])]);
      setEditingId(res.item.id);
      setDraft(`${res.item.title}\n`);
    } catch (err) {
      setMemoError(err instanceof Error ? err.message : "Could not create memo.");
    }
  }

  function startEditing(memo: Memo) {
    setEditingId(memo.id);
    setDraft(memo.title ? `${memo.title}\n${memo.content}`.trimStart() : memo.content);
  }

  /** First line of the draft is the title; the rest is unlimited content. */
  function commitEditing(memo: Memo) {
    const lines = draft.split("\n");
    const title = (lines[0] ?? "").slice(0, 80);
    const content = lines.slice(1).join("\n").slice(0, 4000);
    setEditingId(null);
    void patchMemo(memo.id, { title, content }).catch((err) => {
      setMemoError(err instanceof Error ? err.message : "Could not save memo.");
    });
  }

  function startDrag(event: React.PointerEvent<HTMLDivElement>, memo: Memo) {
    if (isMobile || editingId === memo.id) return;
    const board = boardRef.current;
    if (!board) return;
    const rect = board.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const startX = event.clientX;
    const startY = event.clientY;
    event.preventDefault();

    const onMove = (ev: PointerEvent) => {
      setDragPos({
        id: memo.id,
        x: Math.min(94, Math.max(2, memo.x + ((ev.clientX - startX) / rect.width) * 100)),
        y: Math.min(94, Math.max(2, memo.y + ((ev.clientY - startY) / rect.height) * 100)),
      });
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      const x = Math.min(94, Math.max(2, memo.x + ((ev.clientX - startX) / rect.width) * 100));
      const y = Math.min(94, Math.max(2, memo.y + ((ev.clientY - startY) / rect.height) * 100));
      setDragPos(null);
      void patchMemo(memo.id, { x, y }).catch((err) => {
        setMemoError(err instanceof Error ? err.message : "Could not save position.");
      });
    };
    setDragPos({ id: memo.id, x: memo.x, y: memo.y });
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function onRowKey(event: React.KeyboardEvent, target: string) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      navigate(target);
    }
  }

  return (
    <div className="fc-page ck-page">
      <style>{COCKPIT_CSS}</style>

      <header className="fc-head ck-head">
        <div className="ck-head-main">
          <h1 className="fc-title">Cockpit</h1>
          <span className="fc-subtitle">Command deck</span>
        </div>
        <div className="ck-head-meta">
          <span className="ck-chip">{pending} open</span>
        </div>
      </header>

      <div className="fc-body ck-body">
        {error && (
          <div className="error-text" role="alert">
            {error}{" "}
            <button type="button" className="btn btn-sm" onClick={() => void load()}>
              Retry
            </button>
          </div>
        )}

        {loading && !data ? (
          <p className="muted">Loading cockpit…</p>
        ) : (
          <>
            <div className="ck-topbar">
              <CommandBar
                pending={pending}
                nextEvent={
                  upcoming[0] ? { title: upcoming[0].title, startsAt: upcoming[0].starts_at } : null
                }
              />
              <section className="ck-acti-feed" aria-label="Recent activity">
                <div className="ck-live-head">
                  <span className="ck-live-dot" aria-hidden="true" />
                  <span>Live activity</span>
                  <span className="ck-panel-hint">last 5</span>
                </div>
                {stripError ? (
                  <div className="ck-acti-empty error-text" role="alert">
                    {stripError}
                  </div>
                ) : strip.length === 0 ? (
                  <p className="ck-acti-empty">No activity yet</p>
                ) : (
                  <div className="ck-acti-rows">
                    {strip.map((entry) => (
                      <div key={`${entry.label}-${entry.dayKey}`} className="ck-acti-row">
                        <span className="ck-acti-row-dot" aria-hidden="true" />
                        <span className="ck-acti-text">
                          {entry.label} · {entry.count} action{entry.count === 1 ? "" : "s"}
                        </span>
                        <span className="ck-acti-when">{relativeDay(entry.dayKey, now)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>

            <section className="ck-instruments" aria-label="Instrument deck">
              <article className="fc-panel ck-panel ck-memo" aria-labelledby="memo-title">
                <div className="ck-panel-head">
                  <h2 id="memo-title">Memo board</h2>
                  <button
                    type="button"
                    className="ck-memo-icon"
                    aria-label="Open memo board"
                    onClick={() => setMemoOpen(true)}
                  >
                    +
                  </button>
                </div>
                <div
                  className="ck-memo-grid"
                  role="button"
                  tabIndex={0}
                  onClick={() => setMemoOpen(true)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setMemoOpen(true);
                    }
                  }}
                  // keyboard opens the pop-up without navigating anywhere
                  style={{ cursor: "pointer" }}
                >
                  {memoError ? (
                    <div className="error-text" role="alert" onClick={(e) => e.stopPropagation()}>
                      {memoError}{" "}
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={(e) => {
                          e.stopPropagation();
                          void loadMemos();
                        }}
                      >
                        Retry
                      </button>
                    </div>
                  ) : (memos ?? []).length === 0 ? (
                    <p className="ck-empty" onClick={(e) => e.stopPropagation()}>
                      No memos pinned yet
                    </p>
                  ) : (
                    memoList.map((memo) => (
                      <div key={memo.id} className="ck-memo-card">
                        <div className="ck-memo-title">{memo.title || "Untitled"}</div>
                        <div className="ck-memo-date">
                          {new Date(memo.createdAt).toLocaleDateString(undefined, {
                            day: "numeric",
                            month: "short",
                          })}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </article>

              <article className="fc-panel ck-panel ck-heat" aria-label="Activity heatmap">
                <ActivityHeatmap />
              </article>
            </section>

            <div className="ck-columns">
              <div className="ck-column">
                <section className="fc-panel ck-panel" aria-labelledby="taskboard-title">
                  <div className="ck-panel-head">
                    <h2 id="taskboard-title">Task board</h2>
                    <button
                      type="button"
                      className="ck-link"
                      onClick={() => navigate("/kanban")}
                    >
                      Open full board →
                    </button>
                  </div>
                  <div className="ck-panel-body ck-rows">
                    {items.length === 0 ? (
                      <p className="ck-empty">Nothing open. Done cards don’t show here.</p>
                    ) : (
                      items.map((item) => {
                        const agent = item.assignee_agent_id
                          ? agentById.current.get(item.assignee_agent_id)
                          : undefined;
                        return (
                          <div
                            key={item.id}
                            className="ck-row"
                            role="button"
                            tabIndex={0}
                            onClick={() => navigate("/kanban")}
                            onKeyDown={(e) => onRowKey(e, "/kanban")}
                          >
                            <span
                              className={`ck-prio ${priorityClass(item.priority)}`}
                              aria-label={`Priority ${item.priority}`}
                            />
                            <span className="ck-row-title">{item.title}</span>
                            <span className="ck-tag">{item.column}</span>
                            {agent && (
                              <span className="ck-avatar" title={agent.name}>
                                {initials(agent.name)}
                              </span>
                            )}
                            <span className="ck-row-due">
                              {formatDueDate(item.due_date) ?? ""}
                            </span>
                          </div>
                        );
                      })
                    )}
                  </div>
                </section>
              </div>

              <div className="ck-column">
                <section className="fc-panel ck-panel" aria-labelledby="events-title">
                  <div className="ck-panel-head">
                    <h2 id="events-title">Upcoming events</h2>
                    <span className="ck-panel-hint">{upcoming.length} scheduled</span>
                  </div>
                  <div className="ck-panel-body ck-rows">
                    {eventGroups.length === 0 ? (
                      <p className="ck-empty">No events in the pipeline.</p>
                    ) : (
                      eventGroups.map((group) => (
                        <div key={group.label}>
                          <div className="ck-day-sep">{group.label}</div>
                          {group.events.map((event) => {
                            const start = new Date(event.starts_at);
                            return (
                              <div
                                key={event.id}
                                className="ck-row"
                                role="button"
                                tabIndex={0}
                                onClick={() => navigate("/calendar")}
                                onKeyDown={(e) => onRowKey(e, "/calendar")}
                              >
                                <span className="ck-mark event" aria-hidden="true" />
                                <span className="ck-row-title">{event.title}</span>
                                <span className="ck-tag">Event</span>
                                <span className="ck-row-time">
                                  {start.toLocaleTimeString(undefined, {
                                    hour: "2-digit",
                                    minute: "2-digit",
                                  })}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      ))
                    )}
                  </div>
                </section>
              </div>
            </div>
          </>
        )}
      </div>

      {actOpen && (
        <div
          className="ck-overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setActOpen(false);
          }}
        >
          <div className="ck-modal acti" role="dialog" aria-label="Activity full history">
            <div className="ck-modal-head">
              <h2>Activity · full history</h2>
              <button
                type="button"
                className="ck-modal-close"
                aria-label="Close"
                onClick={() => setActOpen(false)}
              >
                ×
              </button>
            </div>
            <div className="ck-modal-body">
              <div className="ck-ranges">
                {RANGES.map((range) => (
                  <button
                    key={range.label}
                    type="button"
                    className={`ck-range-btn${actDays === range.days ? " on" : ""}`}
                    onClick={() => setActDays(range.days)}
                  >
                    {range.label}
                  </button>
                ))}
              </div>
              {histError ? (
                <div className="error-text" role="alert">
                  {histError}
                </div>
              ) : groupedHist.length === 0 ? (
                <p className="ck-empty">No activity in this range.</p>
              ) : (
                groupedHist.map((group) => (
                  <div key={group.label}>
                    <div className="ck-group-sep">{group.label}</div>
                    {group.entries.map((entry) => (
                      <div
                        key={`${entry.label}-${entry.dayKey}`}
                        className="ck-hist-row"
                      >
                        <span className="ck-hist-dot" aria-hidden="true" />
                        <span className="ck-hist-name">{entry.label}</span>
                        <span className="ck-hist-text">
                          {entry.count} action{entry.count === 1 ? "" : "s"}
                        </span>
                        <span className="ck-hist-when">{relativeDay(entry.dayKey, now)}</span>
                      </div>
                    ))}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {memoOpen && (
        <div
          className="ck-overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              setMemoOpen(false);
              setEditingId(null);
            }
          }}
        >
          <div className="ck-modal memos" role="dialog" aria-label="Memo board">
            <div className="ck-modal-head">
              <h2>Memo board</h2>
              <button
                type="button"
                className="ck-modal-close"
                aria-label="Close"
                onClick={() => {
                  setMemoOpen(false);
                  setEditingId(null);
                }}
              >
                ×
              </button>
            </div>
            <div className="ck-mboard-toolbar">
              <span className="ck-mboard-hint">
                Drag stickers to place them · click to edit — first line becomes the title
              </span>
              <button
                type="button"
                className="ck-memo-icon"
                aria-label="New memo"
                onClick={() => void createMemo()}
              >
                +
              </button>
            </div>
            <div className="ck-modal-body" style={{ paddingLeft: 12, paddingRight: 12 }}>
              {memoError && (
                <div className="error-text" role="alert">
                  {memoError}
                </div>
              )}
              <div className="ck-mboard" ref={boardRef}>
                {memoList.length === 0 ? (
                  <p className="ck-empty" style={{ padding: 14 }}>
                    No memos yet — press + to pin one.
                  </p>
                ) : (
                  memoList.map((memo) => {
                    const pos = positionOf(memo);
                    const editing = editingId === memo.id;
                    return (
                      <div
                        key={memo.id}
                        id={`ck-sticker-${memo.id}`}
                        className={`ck-sticker${dragPos?.id === memo.id ? " dragging" : ""}${editing ? " editing" : ""}`}
                        style={
                          isMobile
                            ? undefined
                            : {
                                left: `calc(${pos.x}% - 88px)`,
                                top: `calc(${pos.y}% - 48px)`,
                              }
                        }
                        onPointerDown={(e) => startDrag(e, memo)}
                        onDoubleClick={() => startEditing(memo)}
                      >
                        {editing ? (
                          <>
                            <textarea
                              className="ck-stick-edit"
                              value={draft}
                              autoFocus
                              onChange={(e) => setDraft(e.target.value)}
                              onPointerDown={(e) => e.stopPropagation()}
                              onBlur={() => commitEditing(memo)}
                              onKeyDown={(e) => {
                                if (e.key === "Escape") {
                                  e.preventDefault();
                                  setEditingId(null);
                                }
                              }}
                            />
                            <button
                              type="button"
                              className="ck-stick-done"
                              onPointerDown={(e) => e.stopPropagation()}
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => commitEditing(memo)}
                            >
                              Done
                            </button>
                          </>
                        ) : (
                          <>
                            <p className="ck-stick-title">{memo.title || "Untitled"}</p>
                            {memo.content && <p className="ck-stick-content">{memo.content}</p>}
                            <div className="ck-stick-date">
                              {new Date(memo.createdAt).toLocaleDateString(undefined, {
                                day: "numeric",
                                month: "short",
                              })}
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
