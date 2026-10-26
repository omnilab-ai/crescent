import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { ActivityLogPeek } from "../components/ActivityLogPeek";
import { ActivityHeatmap } from "../components/ActivityHeatmap";
import { CardPeek } from "../components/CardPeek";
import { MessagesInbox } from "../components/MessagesInbox";
import { CommandBar } from "../pages/CommandBar";
import { useAuth } from "../hooks/useAuth";
import { useI18n } from "../i18n";
import type { CockpitData, CockpitEvent } from "../types";
import { CARD_COLUMNS } from "../types";

/* ---------------------------------------------------------------------------
   Crescent Cockpit page — the frost command deck.

   Layout: a full-width CommandBar whose right segment carries a live compact
   activity feed (with the 'Activity · full history' pop-up on click), the Memo
   Board and Telemetry heatmap instrument panels, then Mission Board |
   Chronology columns. The bottom activity feed is retired: tap the CommandBar's
   right stats segment for the full-history pop-up, and the Memo Board list
   for the Memo Board pop-up.

   Page-scoped styles only — index.css is not touched.
   ------------------------------------------------------------------------- */

const REFRESH_MS = 30_000;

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
/** Chronology shows exactly this many upcoming events; the rest wait on
 *  /chronology behind the "+N more" hint. */
const CHRONO_ROWS = 3;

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

/* ---------- top row: command bar (full-width solo widget) ---------- */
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
/* Compact activity feed rendered inside the CommandBar's right slice. */
.ck-cmdb-feed {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  min-width: 0;
  max-height: 118px;
  overflow-y: auto;
  scrollbar-width: none;
  text-align: left;
}
.ck-cmdb-feed::-webkit-scrollbar {
  display: none;
}
.ck-cmdb-row {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 4px 0;
  font-family: var(--ck-mono);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: rgba(226, 234, 255, 0.82);
  border-bottom: 1px solid rgba(255, 255, 255, 0.14);
  min-width: 0;
}
.ck-cmdb-row:last-of-type {
  border-bottom: none;
}
.ck-cmdb-actor {
  overflow: hidden;
  white-space: nowrap;
  min-width: 0;
  text-align: center;
  color: rgba(255, 255, 255, 0.94);
  font-size: 10.5px;
}
.ck-cmdb-what {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  text-align: center;
}
.ck-cmdb-when {
  flex: none;
  font-size: 9.5px;
  color: rgba(224, 232, 255, 0.6);
  font-variant-numeric: tabular-nums;
  margin-left: 2px;
}
.ck-cmdb-sep {
  flex: none;
  color: rgba(255, 255, 255, 0.4);
  font-weight: 400;
}
.ck-cmdb-live {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-top: 4px;
}
.ck-cmdb-live-dot {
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
.ck-cmdb-live-label {
  font-family: var(--ck-mono);
  font-size: 8.5px;
  font-weight: 700;
  letter-spacing: 0.2em;
  color: rgba(224, 232, 255, 0.66);
}

/* ---------- deck: ONE DOM, two compositions ----------
   Mobile (<=760px) is the reworked stack — Chronology, Mission Board,
   Telemetry, with the memo board behind the floating FAB. Desktop (>=761px) is
   the pre-batch composition: hero CommandBar, a two-up instrument deck
   (Memo Board | Telemetry, 1fr / 1.4fr), then Mission Board | Chronology side
   by side. Every widget is a single node in the DOM; the two wrappers below plus
   the mobile "order" rules re-flow them, they are never re-rendered per
   breakpoint. */
.ck-instruments {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.4fr);
  gap: 14px;
  align-items: stretch;
}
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

/* memo board panel — plain compact list, height matches its grid sibling;
   paddings are sized so the widget's own natural height with two memo lines
   ≈ the telemetry card's natural height (zero dead space either way) */
.ck-memo {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.ck-memo .ck-panel-head {
  padding: 7px 14px 6px;
}
.ck-memo-list {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 2px 13px 2px;
  min-height: 0;
  flex: 1;
}
/* empty state: centre the message in the list body (only when there are no
   notes; the list renders from the top once notes exist) */
.ck-memo-list.is-empty {
  justify-content: center;
}
.ck-memo-line {
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 4px 2px;
  border-bottom: 1px solid var(--ck-line-soft);
  font-family: var(--ck-mono);
  font-size: 11px;
  color: var(--ck-ink);
  min-width: 0;
}
/* keyboard-only affordance: the rows are role=button, the mouse look is HEAD's */
.ck-memo-line:focus-visible {
  outline: 2px solid var(--ck-ice);
  outline-offset: 1px;
}
.ck-memo-line-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  flex: 1;
}
.ck-memo-line-date {
  flex: none;
  font-size: 9.5px;
  color: var(--ck-ink-3);
  font-variant-numeric: tabular-nums;
}
.ck-memo-more {
  padding: 5px 2px 0;
  font-family: var(--ck-mono);
  font-size: 9.5px;
  letter-spacing: 0.06em;
  color: var(--ck-ink-3);
}
/* the whole Chronology panel is the /chronology target, the way Mission Board
   is the /kanban target: cursor, role, tabIndex and Enter/Space all on the
   panel, with every inner control stopping propagation */
.ck-chrono {
  cursor: pointer;
  transition: border-color 0.15s ease;
}
.ck-chrono:hover {
  border-color: rgba(14, 165, 233, 0.35);
}
.ck-chrono:focus-visible,
.ck-tb-panel:focus-visible {
  outline: 2px solid var(--ck-ice);
  outline-offset: 2px;
}
.ck-panel-more {
  margin: 0;
  padding: 7px 8px 0;
  font-family: var(--ck-mono);
  font-size: 9.5px;
  letter-spacing: 0.06em;
  color: var(--ck-ink-3);
}
.ck-telemetry {
  /* second cell of .ck-instruments on desktop, a plain stack row on mobile:
     no spanning, so the deck's 1fr / 1.4fr split stays exact */
  min-width: 0;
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
  position: relative;
  transition: background 0.15s ease;
}
/* keep the 24px icon box but carry a 40px tap target, the mobile floor */
.ck-memo-icon::after {
  content: "";
  position: absolute;
  inset: -8px;
}
.ck-memo-icon:hover {
  background: var(--frost-ice-wash);
}
.ck-memo-icon:focus-visible {
  outline: 2px solid var(--ck-ice);
  outline-offset: 2px;
}
/* ---------- memo board: floating action button ----------
   The memo panel left the deck; the board now opens from a 52px round FAB.
   16px in from the right edge and 16px above the phone tab bar (57px cell +
   env(safe-area-inset-bottom)); above 760px there is no tab bar, so it drops
   into the 24px corner. z-index 45 floats it over panels but under the 60
   overlay, and the page's own bottom padding clears it at max scroll. */
.ck-memo-fab {
  position: fixed;
  right: 16px;
  bottom: calc(57px + env(safe-area-inset-bottom) + 16px);
  z-index: 45;
  width: 52px;
  height: 52px;
  padding: 0;
  appearance: none;
  display: grid;
  place-items: center;
  border-radius: 999px;
  border: 1px solid var(--ck-line);
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.98) 0%, rgba(240, 245, 250, 0.94) 100%);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.85),
    0 10px 24px rgba(15, 23, 42, 0.16),
    0 2px 6px rgba(15, 23, 42, 0.10);
  backdrop-filter: blur(12px) saturate(118%);
  -webkit-backdrop-filter: blur(12px) saturate(118%);
  color: var(--ck-ice-deep);
  cursor: pointer;
  transition: transform 0.15s ease, box-shadow 0.15s ease, border-color 0.15s ease;
}
.ck-memo-fab:hover {
  transform: translateY(-1px);
  border-color: rgba(14, 165, 233, 0.40);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.90),
    0 14px 30px rgba(15, 23, 42, 0.20),
    0 2px 6px rgba(15, 23, 42, 0.10);
}
.ck-memo-fab:active {
  transform: translateY(0);
}
.ck-memo-fab:focus-visible {
  outline: 2px solid var(--ck-ice);
  outline-offset: 3px;
}
.ck-memo-fab-glyph {
  display: block;
}
.ck-memo-fab-count {
  position: absolute;
  top: -3px;
  right: -3px;
  box-sizing: border-box;
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  border-radius: 999px;
  border: 1px solid var(--ck-line);
  background: rgba(14, 165, 233, 0.14);
  color: var(--ck-ice-deep);
  font-family: var(--ck-mono);
  font-size: 9.5px;
  font-weight: 700;
  line-height: 16px;
  text-align: center;
  font-variant-numeric: tabular-nums;
  pointer-events: none;
}
@media (min-width: 761px) {
  /* desktop has the in-grid Memo Board panel, so the FAB is retired there */
  .ck-memo-fab {
    display: none;
  }
}

/* heatmap panel (ActivityHeatmap component) — panel renders its own height;
   nothing below the grid is added or reserved */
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
.ck-heat .activity-scroll {
  overflow-x: auto;
  max-width: 100%;
  padding: 0 14px 4px;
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

/* ---------- Mission Board widget: filter popover ---------- */
.ck-tb-panel {
  position: relative;
  cursor: pointer;
}
.ck-filter-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  cursor: pointer;
  color: var(--ck-ice-deep);
  position: relative;
  transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
}
/* keep the 24px icon box but carry a 40px tap target, the mobile floor */
.ck-filter-btn::after {
  content: "";
  position: absolute;
  inset: -8px;
}
.ck-filter-btn:hover {
  color: var(--ck-ice);
  background: var(--frost-ice-wash);
  border-color: var(--ck-line);
}
.ck-filter-btn:focus-visible,
.ck-tb-pop:focus-visible {
  outline: 2px solid var(--ck-ice);
  outline-offset: 2px;
}
.ck-filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: var(--ck-mono);
  font-size: 10px;
  letter-spacing: 0.04em;
  color: var(--ck-ink-2);
  background: var(--frost-panel-2);
  border: 1px solid var(--ck-line);
  border-radius: 999px;
  padding: 2px 10px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 240px;
}
.ck-filter-chip-head {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}
.ck-tb-pop {
  position: absolute;
  top: 40px;
  right: 10px;
  z-index: 30;
  width: min(300px, calc(100% - 20px));
  max-height: min(420px, 70vh);
  overflow-y: auto;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.94) 0%, rgba(240, 245, 250, 0.88) 100%);
  border: 1px solid var(--ck-line);
  border-radius: 12px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.75), 0 14px 38px rgba(15, 23, 42, 0.18);
  backdrop-filter: blur(14px) saturate(118%);
  -webkit-backdrop-filter: blur(14px) saturate(118%);
  padding: 12px 12px 12px;
  text-align: left;
}
.ck-tb-pop-title {
  margin: 0 0 8px;
  font-family: var(--ck-mono);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--ck-ink-3);
}
.ck-tb-rule {
  display: grid;
  grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr);
  gap: 6px;
  margin-bottom: 6px;
}
.ck-tb-rule-value {
  grid-column: 1 / -1;
}
.ck-tb-rule-remove {
  grid-column: 1 / -1;
  appearance: none;
  border: 1px solid var(--ck-line);
  background: var(--frost-panel-2);
  color: var(--ck-ink-3);
  font-family: var(--ck-mono);
  font-size: 9px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  border-radius: 6px;
  padding: 3px 8px;
  cursor: pointer;
  justify-self: start;
}
.ck-tb-rule-remove:hover {
  color: var(--ck-ink);
  background: var(--frost-ice-wash);
}
.ck-tb-select,
.ck-tb-input {
  appearance: none;
  width: 100%;
  min-width: 0;
  border: 1px solid var(--ck-line);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.9);
  color: var(--ck-ink);
  font-family: var(--ck-mono);
  font-size: 10.5px;
  padding: 4px 6px;
  outline: none;
}
.ck-tb-select:focus-visible,
.ck-tb-input:focus-visible {
  outline: 2px solid var(--ck-ice);
  outline-offset: 0;
  border-color: var(--ck-ice);
}
.ck-tb-add {
  margin-top: 2px;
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
.ck-tb-add:hover {
  text-decoration: underline;
  color: var(--ck-ice);
}
.ck-tb-pop-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--ck-line-soft);
}
.ck-tb-pop-foot .ck-tb-select {
  flex: 1;
}
.ck-tb-clear {
  appearance: none;
  border: 1px solid var(--ck-line);
  background: var(--frost-panel-2);
  color: var(--ck-ink-2);
  font-family: var(--ck-mono);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  border-radius: 6px;
  padding: 4px 10px;
  cursor: pointer;
}
.ck-tb-clear:hover {
  background: var(--frost-ice-wash);
}
.ck-tb-apply {
  appearance: none;
  border: 1px solid var(--ck-ice);
  background: rgba(14, 185, 233, 0.14);
  color: var(--ck-ice-deep);
  font-family: var(--ck-mono);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  border-radius: 6px;
  padding: 4px 10px;
  cursor: pointer;
}
.ck-tb-apply:hover {
  background: rgba(14, 185, 233, 0.24);
}

/* ---------- nested rule groups + multi-key sorts ---------- */
.ck-tb-group {
  min-width: 0;
  margin-bottom: 8px;
  padding: 8px;
  border: 1px solid var(--ck-line);
  border-radius: 8px;
  background: var(--frost-panel-2);
}
.ck-tb-group.nested {
  margin-bottom: 6px;
  background: var(--frost-panel-flat);
  border-left: 2px solid var(--ck-ice);
}
.ck-tb-group-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 6px;
}
.ck-tb-group-label {
  margin-right: auto;
  font-family: var(--ck-mono);
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--ck-ink-3);
}
.ck-tb-op {
  display: inline-flex;
  flex: none;
  overflow: hidden;
  border: 1px solid var(--ck-line);
  border-radius: 6px;
}
.ck-tb-opbtn {
  appearance: none;
  border: none;
  background: var(--frost-panel-2);
  color: var(--ck-ink-3);
  font-family: var(--ck-mono);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  padding: 4px 9px;
  min-height: 24px;
  cursor: pointer;
}
.ck-tb-opbtn + .ck-tb-opbtn {
  border-left: 1px solid var(--ck-line);
}
.ck-tb-opbtn[aria-pressed="true"] {
  background: var(--frost-ice-wash);
  color: var(--ck-ice-deep);
}
.ck-tb-group-remove {
  appearance: none;
  flex: none;
  border: 1px solid var(--ck-line);
  background: transparent;
  color: var(--ck-ink-3);
  font-family: var(--ck-mono);
  font-size: 9px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  border-radius: 6px;
  padding: 3px 8px;
  min-height: 24px;
  cursor: pointer;
}
.ck-tb-group-remove:hover {
  color: var(--ck-ink);
  background: var(--frost-ice-wash);
}
.ck-tb-group-actions {
  display: flex;
  gap: 14px;
  margin-top: 4px;
}
.ck-tb-sorts {
  margin-top: 2px;
}
.ck-tb-sort {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 6px;
  min-width: 0;
}
.ck-tb-sort .ck-tb-select {
  flex: 1;
}
.ck-tb-sort .ck-tb-dir {
  width: auto;
  min-width: 62px;
  flex: 0 0 auto;
}
.ck-tb-sort-tools {
  display: inline-flex;
  gap: 3px;
  flex: none;
}
.ck-tb-icon {
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid var(--ck-line);
  border-radius: 6px;
  background: var(--frost-panel-2);
  color: var(--ck-ink-2);
  cursor: pointer;
}
.ck-tb-icon:hover:not(:disabled) {
  background: var(--frost-ice-wash);
  color: var(--ck-ice-deep);
}
.ck-tb-icon:disabled {
  opacity: 0.4;
  cursor: default;
}
.ck-tb-hint {
  margin: 0 0 6px;
  font-family: var(--ck-mono);
  font-size: 10px;
  letter-spacing: 0.04em;
  color: var(--ck-ink-3);
}

/* ---------- list rows ---------- */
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

/* ---------- event details pop-up (Chronology row) ----------
   Same Frost sheet as the Memo Board pop-up: dimmed, blurred scrim; centred
   panel above 760px, clamped to the phone viewport below it. */
.ck-modal.ev {
  width: min(520px, 92vw);
  max-height: 82vh;
}
.ck-ev-body {
  padding: 12px 16px 16px;
  overflow-y: auto;
  min-height: 0;
  flex: 1;
}
.ck-ev-kicker {
  display: flex;
  align-items: center;
  gap: 8px;
  font-family: var(--ck-mono);
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--ck-ink-3);
}
.ck-ev-title {
  margin: 7px 0 0;
  font-size: 19px;
  font-weight: 700;
  line-height: 1.25;
  letter-spacing: -0.01em;
  color: var(--ck-ink);
  overflow-wrap: anywhere;
}
.ck-ev-when {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 10px;
  margin-top: 8px;
  font-family: var(--ck-mono);
  font-size: 11.5px;
  color: var(--ck-ink-2);
  font-variant-numeric: tabular-nums;
}
.ck-ev-time {
  font-weight: 700;
  color: var(--ck-ice-deep);
}
.ck-ev-facts {
  display: grid;
  grid-template-columns: 84px minmax(0, 1fr);
  gap: 6px 10px;
  margin: 12px 0 0;
  padding-top: 12px;
  border-top: 1px solid var(--ck-line-soft);
  font-size: 12.5px;
}
.ck-ev-fact-k {
  font-family: var(--ck-mono);
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--ck-ink-3);
  padding-top: 2px;
}
.ck-ev-fact-v {
  margin: 0;
  color: var(--ck-ink);
  min-width: 0;
  overflow-wrap: anywhere;
}
/* Long descriptions collapse to five lines inside the sheet; "View more"
   grows the dialog body (which is the only scroller) and the soft mask fades
   the clamped last line instead of cutting it. 7.75em = 5 x the 1.55 line
   height, the same cap EventDetails measures against. */
.ck-ev-desc {
  margin: 10px 0 0;
  max-height: 7.75em;
  overflow: hidden;
  white-space: pre-wrap;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--ck-ink-2);
  overflow-wrap: anywhere;
}
.ck-ev-desc.is-clipped {
  -webkit-mask-image: linear-gradient(180deg, #000 0, #000 calc(100% - 22px), transparent 100%);
  mask-image: linear-gradient(180deg, #000 0, #000 calc(100% - 22px), transparent 100%);
}
.ck-ev-desc.is-open {
  max-height: none;
  -webkit-mask-image: none;
  mask-image: none;
}
.ck-ev-more {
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
  font-family: var(--ck-mono);
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--ck-ice-deep);
  cursor: pointer;
}
.ck-ev-more:hover {
  color: var(--ck-ice);
}
.ck-ev-more:focus-visible {
  outline: 2px solid var(--ck-ice);
  outline-offset: 2px;
}
.ck-ev-more svg {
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
.ck-ev-more[aria-expanded="true"] svg {
  transform: rotate(180deg);
}
.ck-ev-note {
  margin: 10px 0 0;
  font-family: var(--ck-mono);
  font-size: 10px;
  letter-spacing: 0.04em;
  color: var(--ck-ink-3);
}
.ck-ev-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 11px 16px;
  border-top: 1px solid var(--ck-line-soft);
  background: rgba(238, 243, 249, 0.55);
}
.ck-ev-btn {
  appearance: none;
  border: 1px solid var(--ck-line);
  background: var(--frost-panel-2);
  color: var(--ck-ink-2);
  font-family: var(--ck-mono);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  border-radius: 8px;
  padding: 7px 12px;
  min-height: 32px;
  cursor: pointer;
}
.ck-ev-btn:hover {
  background: var(--frost-ice-wash);
  color: var(--ck-ink);
}
.ck-ev-btn.primary {
  border-color: var(--ck-ice);
  background: rgba(14, 185, 233, 0.14);
  color: var(--ck-ice-deep);
}
.ck-ev-btn.primary:hover {
  background: rgba(14, 185, 233, 0.24);
  color: var(--ck-ice-deep);
}
.ck-ev-btn:focus-visible {
  outline: 2px solid var(--ck-ice);
  outline-offset: 2px;
}
@media (max-width: 760px) {
  /* phone: the sheet never slides under the 57px shell tab bar */
  .ck-modal.ev {
    max-height: min(84vh, calc(100dvh - 57px - env(safe-area-inset-bottom) - 24px));
  }
  /* the five-line clamp is what the toggle measures against — it stays the
     same on a phone; only the touch target changes */
  .ck-ev-more {
    min-height: 44px;
    padding-right: 10px;
  }
  .ck-ev-btn {
    min-height: 44px;
  }
}
@media (hover: none) {
  /* touch pads wider than 760px still get the 44px toggle */
  .ck-ev-more {
    min-height: 44px;
  }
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
/* mono TEXT toolbar buttons (SELECT toggle + selection bar actions) */
.ck-mboard-btn {
  appearance: none;
  border: none;
  background: transparent;
  padding: 2px 6px;
  cursor: pointer;
  font-family: var(--ck-mono);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--ck-ice-deep);
  white-space: nowrap;
}
.ck-mboard-btn:hover {
  color: var(--ck-ice);
  text-decoration: underline;
}
.ck-mboard-btn[aria-pressed="true"] {
  color: var(--ck-ink);
  text-decoration: underline;
}
.ck-mboard-btn.danger:hover {
  color: #b4232a;
}
.ck-mboard-btn:disabled {
  color: var(--ck-ink-3);
  text-decoration: none;
  cursor: default;
}
/* compact selection bar shown while select mode is on */
.ck-selbar {
  display: inline-flex;
  align-items: center;
  gap: 12px;
  flex: 1;
  min-width: 0;
  font-family: var(--ck-mono);
  font-size: 9.5px;
  letter-spacing: 0.06em;
  color: var(--ck-ink-2);
}
.ck-selbar-count {
  font-variant-numeric: tabular-nums;
  color: var(--ck-ink);
}
/* select mode: checkbox corner mark on stickers */
.ck-sticker.selecting {
  cursor: pointer;
}
.ck-stick-check {
  position: absolute;
  top: 4px;
  /* left, not right: the top-right corner now belongs to .ck-memo-x */
  left: 4px;
  width: 18px;
  height: 18px;
  display: grid;
  place-items: center;
  font-size: 12px;
  color: var(--ck-ice-deep);
  border: 1px solid var(--ck-line);
  border-radius: 5px;
  background: rgba(255, 255, 255, 0.85);
  z-index: 2;
}
.ck-stick-check.on {
  background: var(--ck-ice);
  color: #fff;
  border-color: var(--ck-ice);
}
.ck-sticker.selected {
  outline: 2px solid var(--ck-ice);
  outline-offset: 1px;
  box-shadow: 0 0 0 4px rgba(14, 185, 233, 0.16), 0 2px 6px rgba(15, 23, 42, 0.12);
}
/* 3s frost-cyan halo on a memo entered from the widget row */
@keyframes ckStickerFlash {
  0%, 70% {
    box-shadow: 0 0 0 5px rgba(14, 185, 233, 0.45), 0 0 22px 8px rgba(14, 185, 233, 0.35);
  }
  100% {
    box-shadow: 0 2px 6px rgba(15, 23, 42, 0.12);
  }
}
.ck-sticker-flash {
  outline: 2px solid var(--ck-ice);
  outline-offset: 1px;
  animation: ckStickerFlash 3s ease forwards;
  z-index: 6;
}
@media (max-width: 760px) {
  .ck-stick-check {
    width: 44px;
    height: 44px;
    top: 0;
    left: 0;
    right: auto;
    border-radius: 0 4px 4px 0;
    font-size: 18px;
  }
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
  /* keep the first line clear of the corner delete button */
  padding-right: 26px;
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
/* Per-card instant delete. 28px visual box in the card's top-right corner with
   an extra 8px of pointer slop on every side; the button never starts a drag
   and never bubbles a click back to the board (see the JSX handlers). */
.ck-memo-x {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 28px;
  height: 28px;
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  color: var(--ck-ink-3);
  border-radius: 7px;
  padding: 0;
  display: grid;
  place-items: center;
  cursor: pointer;
  font-family: var(--ck-mono);
  font-size: 13px;
  line-height: 1;
  z-index: 3;
  transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}
.ck-memo-x::after {
  content: "";
  position: absolute;
  inset: -8px;
}
.ck-memo-x:hover {
  background: rgba(180, 35, 42, 0.12);
  border-color: rgba(180, 35, 42, 0.32);
  color: #b4232a;
}
.ck-memo-x:focus-visible {
  outline: 2px solid var(--ck-ice);
  outline-offset: 1px;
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
/* Mobile only: the two grid wrappers dissolve, so the four panels become flex
   items of .ck-body (already display:flex; flex-direction:column; gap:16px)
   and "order" puts them in the reworked mobile sequence — Chronology, Mission
   Board, Telemetry — with the Memo Board panel hidden (the FAB opens it).
   Above 760px none of this applies: the deck is a real grid again. */
@media (max-width: 760px) {
  .ck-instruments,
  .ck-columns,
  .ck-column {
    display: contents;
  }
  .ck-chrono {
    order: 2;
  }
  .ck-tb-panel {
    order: 3;
  }
  .ck-heat {
    order: 4;
  }
  /* .ck-page .ck-panel below sets display:flex at (0,2,0), so the hide rule
     needs the same specificity to actually win on a phone. */
  .ck-page .ck-memo {
    display: none;
  }
}
@media (max-width: 760px) {
  .ck-page {
    /* clear the fixed bottom bar AND the memo FAB above it: 57px tab bar +
       home-indicator inset + the 52px FAB + 20px of breathing room, so no row
       is parked under either control at max scroll */
    padding-bottom: calc(57px + env(safe-area-inset-bottom) + 52px + 20px);
  }
  /* memo pop-up: cards re-flow to a vertical stack. The board itself never
     scrolls on mobile — the modal body above it is the single scroller. */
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
    /* relative, not static: each row anchors its own .ck-memo-x button */
    position: relative;
    transform: none;
    width: 100%;
    min-width: 0;
    min-height: 48px;
    /* right edge reserved for the row's delete button */
    padding-right: 52px;
  }
  /* row delete: 44px touch target in the reserved right edge */
  .ck-memo-x {
    top: 2px;
    right: 2px;
    width: 44px;
    height: 44px;
    font-size: 17px;
  }
  /* select mode puts its own 44px checkbox in the reserved left edge */
  .ck-sticker.selecting {
    padding-left: 56px;
  }
  /* keep the whole pop-up above the shell bottom nav; the body is the only
     scroll container and its bottom padding clears the 57px nav */
  .ck-modal.memos {
    max-height: min(84vh, calc(100dvh - 57px - env(safe-area-inset-bottom) - 24px));
  }
  .ck-modal.memos .ck-modal-body {
    padding-bottom: max(80px, calc(57px + env(safe-area-inset-bottom) + 24px));
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
  }
  /* rule/sort editor: every control is a comfortable touch target */
  .ck-tb-select,
  .ck-tb-input,
  .ck-tb-add,
  .ck-tb-rule-remove,
  .ck-tb-group-remove,
  .ck-tb-opbtn,
  .ck-tb-clear,
  .ck-tb-apply {
    min-height: 40px;
  }
  .ck-tb-icon {
    width: 40px;
    height: 40px;
  }
  .ck-tb-opbtn {
    min-width: 52px;
  }
  /* touch targets: the 24px glyph boxes keep their size, the tap box grows to
     44x44 without moving the panel head layout. The glyph box has a 1px
     border, so its padding box is 22x22 and the inset has to be 11px
     (22 + 2x11 = 44); -10px left it at 42x42. */
  .ck-memo-icon::after,
  .ck-filter-btn::after {
    inset: -11px;
  }
  /* task rows: 36px -> 48px so a row is a finger-sized target */
  .ck-row {
    min-height: 48px;
  }
  /* heatmap. The grid's day track is pinned at 12px in the component's inline
     style, and 30 columns at the 8px floor would still need ~350px before the
     110px actor track - more than the ~304px this card has at 390px, so a fit
     would mean 3-4 glyph actor labels or an inline-style edit. The swipe stays,
     but it now advertises itself: a right-edge fade and a gentle day snap. */
  .ck-heat .activity-scroll {
    scroll-snap-type: x proximity;
    overscroll-behavior-x: contain;
    -webkit-mask-image: linear-gradient(to right, #000 0, #000 calc(100% - 26px), transparent 100%);
    mask-image: linear-gradient(to right, #000 0, #000 calc(100% - 26px), transparent 100%);
  }
  .ck-heat .activity-grid > .activity-tick {
    scroll-snap-align: start;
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

function daySeparatorLabel(
  d: Date,
  today: Date,
  t: (key: string) => string
): string {
  const key = eventDayKey(d);
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);
  if (key === eventDayKey(today)) return t("cockpit.today");
  if (key === eventDayKey(tomorrow)) return t("cockpit.tomorrow");
  return d.toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

/** Group events by calendar day, keeping the server order inside each day. */
function groupByDay(
  events: CockpitData["upcoming_events"],
  today: Date,
  t: (key: string) => string
): { label: string; events: CockpitData["upcoming_events"] }[] {
  const grouped: { label: string; events: CockpitData["upcoming_events"] }[] = [];
  for (const event of events) {
    const label = daySeparatorLabel(new Date(event.starts_at), today, t);
    const last = grouped[grouped.length - 1];
    if (last && last.label === label) last.events.push(event);
    else grouped.push({ label, events: [event] });
  }
  return grouped;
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

/* --- Mission Board widget: client-side rule engine + multi-key sort ----------
   Rules form a tree instead of a flat AND list: every group carries its own
   operator and mixes rules with nested sub-groups, up to MAX_GROUP_DEPTH deep,
   so '(A and B) or (C and D)' is expressible. Sorting is an ordered list of
   {field, dir} keys over the same vocabulary. Both are evaluated client-side
   over the already-fetched cockpit cards — no query work, no new endpoint for
   the rules themselves. The whole state is stored per account under prefs key
   `cockpitRules` (GET/PATCH /api/user/prefs), so it follows the login to any
   device; localStorage survives only as the one-time migration seed for rules
   saved before prefs existed. */
type FilterField = "column" | "priority" | "due" | "assignee";
type FilterOp = "is" | "is not" | "is empty" | "before" | "after";
type FilterRule = { field: FilterField; op: FilterOp; value: string };
type GroupOp = "and" | "or";
type FilterGroup = {
  kind: "group";
  op: GroupOp;
  rules: FilterRule[];
  groups: FilterGroup[];
};
type SortField = "due" | "priority" | "title" | "created" | "status" | "assignee";
type SortDir = "asc" | "desc";
type SortKey = { field: SortField; dir: SortDir };
type TaskFilterState = { root: FilterGroup; sorts: SortKey[] };

/** Cockpit payload + created_at (the endpoint sends it for the created sort). */
type BoardItem = CockpitData["kanban_items"][number] & {
  created_at?: string | null;
};

const TASK_FILTER_KEY = "crescent-ck-task-filter"; // legacy localStorage seed only
const PREFS_PATH = "/api/user/prefs";
const COCKPIT_PREFS_KEY = "cockpitRules";
const PREFS_SAVE_MS = 700;
const MAX_GROUP_DEPTH = 3;
const MAX_SORT_KEYS = 4;

const FIELD_LABELS: Record<FilterField, string> = {
  column: "status",
  priority: "priority",
  due: "due date",
  assignee: "assigned",
};
const OP_LABELS: Record<FilterOp, string> = {
  is: "is",
  "is not": "is not",
  "is empty": "is empty",
  before: "before",
  after: "after",
};
const FIELD_OPS: Record<FilterField, FilterOp[]> = {
  column: ["is", "is not", "is empty"],
  priority: ["is", "is not", "is empty"],
  due: ["is", "is not", "before", "after", "is empty"],
  assignee: ["is", "is not", "is empty"],
};
/** Sort vocabulary — only attributes the cockpit payload actually carries. */
const SORT_FIELD_LABELS: Record<SortField, string> = {
  due: "due date",
  priority: "priority",
  title: "title",
  created: "created",
  status: "status",
  assignee: "assigned",
};

function emptyGroup(op: GroupOp = "and"): FilterGroup {
  return { kind: "group", op, rules: [], groups: [] };
}

function isEmptyGroup(group: FilterGroup): boolean {
  return group.rules.length === 0 && group.groups.every(isEmptyGroup);
}

/** Every rule in a group tree — used to clamp nesting past MAX_GROUP_DEPTH. */
function collectRules(group: FilterGroup): FilterRule[] {
  return group.groups.reduce<FilterRule[]>(
    (all, child) => all.concat(collectRules(child)),
    [...group.rules]
  );
}

function sanitizeRule(raw: unknown): FilterRule | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rule = raw as Partial<FilterRule>;
  const field = rule.field;
  if (!field || !Object.prototype.hasOwnProperty.call(FIELD_OPS, field)) return null;
  const allowed = FIELD_OPS[field];
  const op = rule.op;
  if (!op || !allowed.includes(op)) return null;
  return { field, op, value: typeof rule.value === "string" ? rule.value : "" };
}

/** Recursively validate a group. Deeper than MAX_GROUP_DEPTH is flattened:
 *  the over-deep sub-groups contribute their rules and nothing else, so a
 *  hand-edited prefs payload can never build a UI the editor can't render. */
function sanitizeGroup(raw: unknown, depth: number): FilterGroup | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const node = raw as Partial<FilterGroup>;
  const op: GroupOp = node.op === "or" ? "or" : "and";
  const rules = Array.isArray(node.rules)
    ? node.rules.map(sanitizeRule).filter((rule): rule is FilterRule => rule !== null)
    : [];
  const groups: FilterGroup[] = [];
  if (Array.isArray(node.groups)) {
    for (const child of node.groups) {
      const sanitized = sanitizeGroup(child, depth + 1);
      if (!sanitized) continue;
      if (depth + 1 > MAX_GROUP_DEPTH) rules.push(...collectRules(sanitized));
      else groups.push(sanitized);
    }
  }
  return { kind: "group", op, rules, groups };
}

function sanitizeSorts(raw: unknown): SortKey[] {
  if (!Array.isArray(raw)) return [];
  const out: SortKey[] = [];
  for (const entry of raw) {
    if (out.length >= MAX_SORT_KEYS) break;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const candidate = entry as Partial<SortKey>;
    const field = candidate.field;
    if (!field || !Object.prototype.hasOwnProperty.call(SORT_FIELD_LABELS, field)) continue;
    out.push({ field, dir: candidate.dir === "desc" ? "desc" : "asc" });
  }
  return out;
}

/** Legacy flat shape { rules: [...], sort: "due-asc" | ... } -> tree + keys.
 *  "updated-desc" relied on the endpoint's pre-ordered payload, so it maps to
 *  no sort key at all: board order is exactly what it showed. */
function legacySorts(raw: unknown): SortKey[] {
  if (raw === "due-asc") return [{ field: "due", dir: "asc" }];
  if (raw === "priority-desc") return [{ field: "priority", dir: "desc" }];
  return [];
}

function normalizeTaskFilter(raw: unknown): TaskFilterState | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.root !== undefined && obj.root !== null) {
    const root = sanitizeGroup(obj.root, 1);
    if (!root) return null;
    return { root, sorts: sanitizeSorts(obj.sorts) };
  }
  if (Array.isArray(obj.rules)) {
    const rules = obj.rules
      .map(sanitizeRule)
      .filter((rule): rule is FilterRule => rule !== null);
    return { root: { ...emptyGroup("and"), rules }, sorts: legacySorts(obj.sort) };
  }
  return null;
}

/** Bootstrap state only: the server copy of cockpitRules wins as soon as it
 *  arrives (see the prefs effect in CockpitPage). */
function loadTaskFilter(): TaskFilterState {
  try {
    const raw = localStorage.getItem(TASK_FILTER_KEY);
    if (raw) {
      const normalized = normalizeTaskFilter(JSON.parse(raw));
      if (normalized) return normalized;
    }
  } catch {
    /* corrupt or blocked storage: fall through to defaults */
  }
  return { root: emptyGroup("and"), sorts: [] };
}

function ruleLabel(rule: FilterRule): string {
  const field = FIELD_LABELS[rule.field];
  const op = OP_LABELS[rule.op];
  if (rule.op === "is empty") return `${field} ${op}`;
  // An unfilled value constrains nothing — say so rather than trail off.
  if (!rule.value) return `${field} ${op} any`;
  return `${field} ${op} ${rule.value}`;
}

/** "status is todo AND (priority is high OR due date is empty)" — parentheses
 *  only where a nested group actually joins more than one thing. */
function groupLabel(group: FilterGroup, isRoot: boolean): string {
  const parts = [
    ...group.rules.map(ruleLabel),
    ...group.groups
      .filter((child) => !isEmptyGroup(child))
      .map((child) => groupLabel(child, false)),
  ];
  if (parts.length === 0) return "";
  const joined = parts.join(group.op === "or" ? " OR " : " AND ");
  return !isRoot && parts.length > 1 ? `(${joined})` : joined;
}

function filterStateLabel(state: TaskFilterState): string {
  const parts: string[] = [];
  const rules = groupLabel(state.root, true);
  if (rules) parts.push(rules);
  if (state.sorts.length > 0) {
    parts.push(
      `sort ${state.sorts
        .map((key) => `${SORT_FIELD_LABELS[key.field]} ${key.dir}`)
        .join(" then ")}`
    );
  }
  return parts.join(" · ");
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Evaluate one AND-combined rule against a cockpit card. */
function ruleMatches(
  rule: FilterRule,
  item: CockpitData["kanban_items"][number],
  assignedName: string | null
): boolean {
  switch (rule.field) {
    case "column":
      if (rule.op === "is empty") return false;
      return rule.op === "is" ? item.column === rule.value : item.column !== rule.value;
    case "priority": {
      if (rule.op === "is empty") return false;
      const target = Number(rule.value);
      if (Number.isNaN(target)) return rule.op !== "is";
      return rule.op === "is" ? item.priority === target : item.priority !== target;
    }
    case "due": {
      const due = item.due_date ? new Date(item.due_date) : null;
      if (rule.op === "is empty") return !due || Number.isNaN(due.getTime());
      if (!due || Number.isNaN(due.getTime()) || !rule.value) return false;
      const target = new Date(rule.value);
      if (Number.isNaN(target.getTime())) return false;
      if (rule.op === "is") return startOfDay(due) === startOfDay(target);
      if (rule.op === "is not") return startOfDay(due) !== startOfDay(target);
      if (rule.op === "before") return startOfDay(due) < startOfDay(target);
      return startOfDay(due) > startOfDay(target);
    }
    case "assignee": {
      // Assignment is resolved 'assignedTo' ("user" or an agent id → display
      // name via the /api/user/agents map), mirroring KanbanPage's assignedName.
      const has = Boolean(assignedName);
      if (rule.op === "is empty") return !has;
      if (!has) return rule.op !== "is";
      return rule.op === "is" ? assignedName === rule.value : assignedName !== rule.value;
    }
  }
}

/** Evaluate one node of the rule tree against a cockpit card. An empty group
 *  is inert: it constrains nothing, and never turns an OR into "match all". */
function groupMatches(
  group: FilterGroup,
  item: BoardItem,
  assignedName: string | null
): boolean {
  const results: boolean[] = [];
  for (const rule of group.rules) {
    // A half-written rule (no value picked yet) constrains nothing instead of
    // matching nothing, so applying an unfinished rule never empties the board.
    if (rule.op !== "is empty" && !rule.value) continue;
    results.push(ruleMatches(rule, item, assignedName));
  }
  for (const child of group.groups) {
    if (isEmptyGroup(child)) continue;
    results.push(groupMatches(child, item, assignedName));
  }
  if (results.length === 0) return true;
  return group.op === "or" ? results.some(Boolean) : results.every(Boolean);
}

function ordered(a: number, b: number): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function comparedText(a: string, b: string): number {
  return a.localeCompare(b, undefined, { sensitivity: "base" });
}

function dueTime(item: BoardItem): number {
  if (!item.due_date) return Number.POSITIVE_INFINITY;
  const time = new Date(item.due_date).getTime();
  return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time;
}

function createdTime(item: BoardItem): number {
  if (!item.created_at) return 0;
  const time = new Date(item.created_at).getTime();
  return Number.isNaN(time) ? 0 : time;
}

/** Multi-key sort: keys are tried in order, the first non-zero comparison
 *  wins; a stable Array.sort keeps the endpoint's ordering for full ties.
 *  With no keys the payload's own order (board order) shows untouched. */
function sortBoardItems(
  items: BoardItem[],
  sorts: SortKey[],
  nameOf: (item: BoardItem) => string | null
): BoardItem[] {
  if (sorts.length === 0) return items;
  const copy = [...items];
  copy.sort((a, b) => {
    for (const key of sorts) {
      let cmp = 0;
      switch (key.field) {
        case "due":
          cmp = ordered(dueTime(a), dueTime(b));
          break;
        case "priority":
          cmp = ordered(a.priority, b.priority);
          break;
        case "title":
          cmp = comparedText(a.title, b.title);
          break;
        case "created":
          cmp = ordered(createdTime(a), createdTime(b));
          break;
        case "status":
          cmp = comparedText(a.column, b.column);
          break;
        case "assignee": {
          const aName = nameOf(a);
          const bName = nameOf(b);
          cmp =
            aName && bName
              ? comparedText(aName, bName)
              : ordered(aName ? 0 : 1, bName ? 0 : 1);
          break;
        }
      }
      if (cmp !== 0) return key.dir === "desc" ? -cmp : cmp;
    }
    return 0;
  });
  return copy;
}

/* --- rule / sort editors ---------------------------------------------------
   The popover edits a draft copy of TaskFilterState; Apply commits it. Every
   group renders itself, so any group can hold rules, a nested group, or both —
   the depth clamp is enforced when the tree is loaded, not by disabling rows. */
type RuleGroupEditorProps = {
  group: FilterGroup;
  depth: number;
  label: string;
  patch: (fn: (group: FilterGroup) => FilterGroup) => void;
  /** Only nested groups carry one: the root group cannot be deleted. */
  remove?: () => void;
};

function RuleGroupEditor({ group, depth, label, patch, remove }: RuleGroupEditorProps) {
  const editRule = (index: number, fn: (rule: FilterRule) => FilterRule) =>
    patch((current) => {
      const rules = [...current.rules];
      rules[index] = fn(rules[index]);
      return { ...current, rules };
    });
  const editChild = (index: number, fn: (child: FilterGroup) => FilterGroup) =>
    patch((current) => {
      const groups = [...current.groups];
      groups[index] = fn(groups[index]);
      return { ...current, groups };
    });

  return (
    <div className={`ck-tb-group${depth > 1 ? " nested" : ""}`}>
      <div className="ck-tb-group-head">
        <span className="ck-tb-group-label">{label}</span>
        <span className="ck-tb-op" role="group" aria-label={`${label}: combine items with`}>
          <button
            type="button"
            className="ck-tb-opbtn"
            aria-pressed={group.op === "and"}
            title="Every item in this group must match"
            onClick={() => patch((current) => ({ ...current, op: "and" }))}
          >
            and
          </button>
          <button
            type="button"
            className="ck-tb-opbtn"
            aria-pressed={group.op === "or"}
            title="Any item in this group may match"
            onClick={() => patch((current) => ({ ...current, op: "or" }))}
          >
            or
          </button>
        </span>
        {remove && (
          <button
            type="button"
            className="ck-tb-group-remove"
            aria-label={`Remove ${label}`}
            onClick={remove}
          >
            Remove
          </button>
        )}
      </div>

      {group.rules.map((rule, i) => (
        <div key={`rule-${i}`} className="ck-tb-rule">
          <select
            className="ck-tb-select"
            value={rule.field}
            aria-label={`${label} rule ${i + 1}: attribute`}
            onChange={(e) => {
              const field = e.target.value as FilterField;
              editRule(i, (current) => ({
                field,
                op: FIELD_OPS[field].includes(current.op)
                  ? current.op
                  : FIELD_OPS[field][0],
                value: "",
              }));
            }}
          >
            {(Object.keys(FIELD_LABELS) as FilterField[]).map((field) => (
              <option key={field} value={field}>
                {FIELD_LABELS[field]}
              </option>
            ))}
          </select>
          <select
            className="ck-tb-select"
            value={rule.op}
            aria-label={`${label} rule ${i + 1}: operator`}
            onChange={(e) =>
              editRule(i, (current) => ({ ...current, op: e.target.value as FilterOp }))
            }
          >
            {FIELD_OPS[rule.field].map((op) => (
              <option key={op} value={op}>
                {OP_LABELS[op]}
              </option>
            ))}
          </select>
          {rule.op !== "is empty" && (
            <div className="ck-tb-rule-value">
              {rule.field === "column" && (
                <select
                  className="ck-tb-select"
                  value={rule.value}
                  aria-label={`${label} rule ${i + 1}: value`}
                  onChange={(e) => editRule(i, (current) => ({ ...current, value: e.target.value }))}
                >
                  <option value="">—</option>
                  {CARD_COLUMNS.map((column) => (
                    <option key={column} value={column}>
                      {column}
                    </option>
                  ))}
                </select>
              )}
              {rule.field === "priority" && (
                <select
                  className="ck-tb-select"
                  value={rule.value}
                  aria-label={`${label} rule ${i + 1}: value`}
                  onChange={(e) => editRule(i, (current) => ({ ...current, value: e.target.value }))}
                >
                  <option value="">—</option>
                  <option value="1">P1 low</option>
                  <option value="2">P2 medium</option>
                  <option value="3">P3 high</option>
                </select>
              )}
              {(rule.field === "due" || rule.field === "assignee") && (
                <input
                  className="ck-tb-input"
                  type={rule.field === "due" ? "date" : "text"}
                  placeholder={rule.field === "assignee" ? "Agent name" : undefined}
                  value={rule.value}
                  aria-label={`${label} rule ${i + 1}: value`}
                  onChange={(e) => editRule(i, (current) => ({ ...current, value: e.target.value }))}
                />
              )}
            </div>
          )}
          <button
            type="button"
            className="ck-tb-rule-remove"
            aria-label={`Remove ${label} rule ${i + 1}`}
            onClick={() =>
              patch((current) => ({
                ...current,
                rules: current.rules.filter((_, j) => j !== i),
              }))
            }
          >
            Remove
          </button>
        </div>
      ))}

      {group.groups.map((child, i) => (
        <RuleGroupEditor
          key={`group-${i}`}
          group={child}
          depth={depth + 1}
          label={`Group ${i + 1}`}
          patch={(fn) => editChild(i, fn)}
          remove={() =>
            patch((current) => ({
              ...current,
              groups: current.groups.filter((_, j) => j !== i),
            }))
          }
        />
      ))}

      <div className="ck-tb-group-actions">
        <button
          type="button"
          className="ck-tb-add"
          onClick={() =>
            patch((current) => ({
              ...current,
              rules: [...current.rules, { field: "column", op: "is", value: "" }],
            }))
          }
        >
          + Rule
        </button>
        {depth < MAX_GROUP_DEPTH && (
          <button
            type="button"
            className="ck-tb-add"
            title={`Nesting stops at ${MAX_GROUP_DEPTH} levels`}
            onClick={() =>
              patch((current) => ({
                ...current,
                groups: [...current.groups, emptyGroup("and")],
              }))
            }
          >
            + Group
          </button>
        )}
      </div>
    </div>
  );
}

/** Ordered sort keys: applied top to bottom, each asc/desc on its own field. */
function SortEditor({
  sorts,
  onChange,
}: {
  sorts: SortKey[];
  onChange: (sorts: SortKey[]) => void;
}) {
  const fields = Object.keys(SORT_FIELD_LABELS) as SortField[];
  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= sorts.length) return;
    const next = [...sorts];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    onChange(next);
  };
  const replace = (index: number, key: SortKey) => {
    const next = [...sorts];
    next[index] = key;
    onChange(next);
  };

  return (
    <div className="ck-tb-sorts">
      {sorts.length === 0 && <p className="ck-tb-hint">No keys, board order.</p>}
      {sorts.map((key, i) => (
        <div key={`sort-${i}`} className="ck-tb-sort">
          <select
            className="ck-tb-select"
            value={key.field}
            aria-label={`Sort key ${i + 1}: attribute`}
            onChange={(e) => replace(i, { ...key, field: e.target.value as SortField })}
          >
            {fields.map((field) => (
              <option key={field} value={field}>
                {SORT_FIELD_LABELS[field]}
              </option>
            ))}
          </select>
          <select
            className="ck-tb-select ck-tb-dir"
            value={key.dir}
            aria-label={`Sort key ${i + 1}: direction`}
            onChange={(e) => replace(i, { ...key, dir: e.target.value as SortDir })}
          >
            <option value="asc">Asc</option>
            <option value="desc">Desc</option>
          </select>
          <span className="ck-tb-sort-tools">
            <button
              type="button"
              className="ck-tb-icon"
              aria-label={`Move sort key ${i + 1} up`}
              title="Move up"
              disabled={i === 0}
              onClick={() => move(i, -1)}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M6 15l6-6 6 6"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            <button
              type="button"
              className="ck-tb-icon"
              aria-label={`Move sort key ${i + 1} down`}
              title="Move down"
              disabled={i === sorts.length - 1}
              onClick={() => move(i, 1)}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M6 9l6 6 6-6"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            <button
              type="button"
              className="ck-tb-icon"
              aria-label={`Remove sort key ${i + 1}`}
              title="Remove"
              onClick={() => onChange(sorts.filter((_, j) => j !== i))}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="M6 6l12 12M18 6L6 18"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </span>
        </div>
      ))}
      {sorts.length < MAX_SORT_KEYS && (
        <button
          type="button"
          className="ck-tb-add"
          onClick={() =>
            onChange([
              ...sorts,
              { field: fields.find((field) => !sorts.some((s) => s.field === field)) ?? "due", dir: "asc" },
            ])
          }
        >
          + Sort key
        </button>
      )}
    </div>
  );
}

function saveCockpitRules(state: TaskFilterState): void {
  void api(PREFS_PATH, {
    method: "PATCH",
    body: JSON.stringify({ [COCKPIT_PREFS_KEY]: state }),
  }).catch(() => {
    /* Best-effort: the next Apply retries, and the rules still filter locally. */
  });
}

/* ---------------------------------------------------------------------------
   Event details sheet — the Chronology row's pop-up.

   The cockpit payload only carries id / title / starts_at / kind, so the sheet
   resolves the full record from GET /api/user/events (there is no
   GET /events/:id) and selects the row with the same id out of a one-day
   window around that row's own start. The lookup is best-effort: if it fails,
   the sheet still opens on the fields the row already had.

   Modal plumbing lives here so the page stays declarative: role=dialog +
   aria-modal + aria-labelledby, scroll lock, Escape, scrim click, focus in on
   open (focus back to the row is the page's close handler), Tab kept inside.
   ------------------------------------------------------------------------- */

type EventRecord = {
  id: string;
  title: string;
  startsAt: string;
  endsAt?: string | null;
  kind?: string | null;
  notes?: string | null;
  allDay?: boolean;
  /** Not served by /api/user/events today; rendered when a payload has it. */
  location?: string | null;
  calendar?: string | null;
};

function eventDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function eventTime(d: Date): string {
  return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

function EventDetails({ seed, onClose }: { seed: CockpitEvent; onClose: () => void }) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const dialogRef = useRef<HTMLDivElement>(null);
  const [record, setRecord] = useState<EventRecord | null>(null);
  const [detailFailed, setDetailFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  /* Long description: `notesOpen` is the user's choice, `notesOverflow` is
     measured (scrollHeight against the five-line clamp), never guessed. */
  const descRef = useRef<HTMLDivElement | null>(null);
  const [notesOpen, setNotesOpen] = useState(false);
  const [notesOverflow, setNotesOverflow] = useState(false);

  const measureNotes = useCallback(() => {
    const el = descRef.current;
    if (!el) return;
    /* Five lines at the element's own 12.5px/1.55 type — the same cap as
       .ck-ev-desc's max-height: 7.75em. Measured against the content height,
       so it reads the same whether the block is clamped or open. */
    const lineHeight = parseFloat(window.getComputedStyle(el).lineHeight) || 19.375;
    setNotesOverflow(el.scrollHeight > lineHeight * 5 + 1);
  }, []);

  /* A different event always opens collapsed (declared before the measure
     effect so a fresh mount/event can never reset a measured state). */
  useEffect(() => {
    setNotesOpen(false);
    setNotesOverflow(false);
  }, [seed.id]);

  useEffect(() => {
    measureNotes();
  }, [measureNotes, seed.id, record?.notes, notesOpen]);

  /* Re-measure when the sheet's width (and so the wrap) changes. */
  useEffect(() => {
    const el = descRef.current;
    if (typeof ResizeObserver === "undefined" || !el) return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      window.cancelAnimationFrame(raf);
      raf = window.requestAnimationFrame(() => measureNotes());
    });
    ro.observe(el);
    return () => {
      window.cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [measureNotes, record?.notes]);

  useEffect(() => {
    let cancelled = false;
    const start = eventDate(seed.starts_at);
    const at = start ? start.getTime() : Date.now();
    const from = new Date(at - 12 * 3600_000).toISOString();
    const to = new Date(at + 36 * 3600_000).toISOString();
    api<{ events?: EventRecord[] }>(
      `/api/user/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`
    )
      .then((res) => {
        if (cancelled) return;
        const match = (res.events ?? []).find((row) => row.id === seed.id);
        if (match) setRecord(match);
        else setDetailFailed(true);
      })
      .catch(() => {
        if (!cancelled) setDetailFailed(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [seed.id, seed.starts_at]);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialogRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const node = dialogRef.current;
      if (!node) return;
      const focusable = Array.from(
        node.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === node)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose]);

  const start = eventDate(record?.startsAt ?? seed.starts_at);
  const end = eventDate(record?.endsAt ?? null);
  const kind = record?.kind ?? seed.kind;
  const title = record?.title ?? seed.title;
  const allDay = record?.allDay === true;
  const notes = record?.notes?.trim() || null;
  const location = record?.location?.trim() || null;
  const calendar = record?.calendar?.trim() || null;
  const dayLabel = start
    ? start.toLocaleDateString(undefined, {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
      })
    : null;
  const timeSpan = allDay
    ? "All day"
    : start
      ? `${eventTime(start)}${end ? ` – ${eventTime(end)}` : ""}`
      : null;

  return (
    <div
      className="ck-overlay"
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return;
        // keep the browser from moving focus to <body> under the closing sheet
        e.preventDefault();
        onClose();
      }}
    >
      <div
        className="ck-modal ev"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ck-ev-title"
        ref={dialogRef}
        tabIndex={-1}
      >
        <div className="ck-modal-head">
          <span className="ck-ev-kicker">
            <span>{kind === "reminder" ? "Reminder" : t("cockpit.event")}</span>
            <span aria-hidden="true">·</span>
            <span>{t("cockpit.chronology")}</span>
          </span>
          <button
            type="button"
            className="ck-modal-close"
            aria-label={t("common.close")}
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <div className="ck-ev-body">
          <h2 className="ck-ev-title" id="ck-ev-title">
            {title}
          </h2>
          {(dayLabel || timeSpan) && (
            <div className="ck-ev-when">
              {dayLabel && <span>{dayLabel}</span>}
              {timeSpan && <span className="ck-ev-time">{timeSpan}</span>}
            </div>
          )}

          {(calendar || location) && (
            <dl className="ck-ev-facts">
              {calendar && (
                <>
                  <dt className="ck-ev-fact-k">Calendar</dt>
                  <dd className="ck-ev-fact-v">{calendar}</dd>
                </>
              )}
              {location && (
                <>
                  <dt className="ck-ev-fact-k">Location</dt>
                  <dd className="ck-ev-fact-v">{location}</dd>
                </>
              )}
            </dl>
          )}

          {notes && (
            <>
              <p className="ck-ev-fact-k" style={{ margin: "12px 0 0" }}>
                Description
              </p>
              <div
                id="ck-ev-notes"
                ref={descRef}
                className={`ck-ev-desc${notesOpen ? " is-open" : ""}${
                  notesOverflow ? " is-clipped" : ""
                }`}
              >
                {notes}
              </div>
              {notesOverflow && (
                <button
                  type="button"
                  className="ck-ev-more"
                  aria-expanded={notesOpen}
                  aria-controls="ck-ev-notes"
                  onClick={() => setNotesOpen((open) => !open)}
                >
                  {notesOpen ? "View less" : "View more"}
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M6 9l6 6 6-6" />
                  </svg>
                </button>
              )}
            </>
          )}

          {loading && <p className="ck-ev-note">{t("common.loading")}</p>}
          {!loading && detailFailed && (
            <p className="ck-ev-note">Full details could not be loaded.</p>
          )}
        </div>

        <div className="ck-ev-foot">
          <button type="button" className="ck-ev-btn" onClick={onClose}>
            {t("common.close")}
          </button>
          <button
            type="button"
            className="ck-ev-btn primary"
            onClick={() => {
              onClose();
              navigate("/chronology");
            }}
          >
            Open in calendar
          </button>
        </div>
      </div>
    </div>
  );
}

export function CockpitPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { t } = useI18n();
  /* The loaders below are stable callbacks (effects depend on their identity),
     so they read the translator through a ref: picking a language must not
     refetch the cockpit. Everything rendered re-renders through t directly. */
  const tRef = useRef(t);
  tRef.current = t;
  /* What the "user" assignee id reads as — the signed-in person's own name, or
     "Me" until the profile has one. Display only: the rule tree still matches
     the raw id "user" through itemName's own resolution. */
  const selfName = user?.displayName?.trim() || "Me";
  const isMobile = useIsMobile();
  const [data, setData] = useState<CockpitData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  // POP-UPS: comms pop-up (CommandBar right slice) and the raw-log peek
  // (heat widget). `comms` feeds the trigger's unread badge + newest title and
  // is refetched with the cockpit data and again when the pop-up closes.
  const [inboxOpen, setInboxOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const [comms, setComms] = useState<{ unread: number; newestTitle: string | null }>({
    unread: 0,
    newestTitle: null,
  });
  const [memoOpen, setMemoOpen] = useState(false);
  const [memos, setMemos] = useState<Memo[] | null>(null);
  const [focusMemoId, setFocusMemoId] = useState<string | null>(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selIds, setSelIds] = useState<string[]>([]);
  const didDrag = useRef(false);
  const [memoError, setMemoError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [dragPos, setDragPos] = useState<{ id: string; x: number; y: number } | null>(null);
  const [tbOpen, setTbOpen] = useState(false);
  // fixed-portal anchor for the Mission Board filter popover (top/left of
  // document)
  const [tbPopPos, setTbPopPos] = useState<{ top: number; left: number } | null>(null);
  const tbFilterRef = useRef<HTMLButtonElement | null>(null);
  // Notion-style centre peek for a task row (shared CardPeek component)
  const [peekTaskId, setPeekTaskId] = useState<string | null>(null);
  // Chronology row → event details sheet. The seed is what the cockpit payload
  // already knows (id / title / starts_at / kind); the sheet upgrades it from
  // GET /api/user/events and still renders if that request fails. The opener
  // node is kept so focus can go back to the row on close.
  const [peekEvent, setPeekEvent] = useState<CockpitEvent | null>(null);
  const eventOpenerRef = useRef<HTMLElement | null>(null);
  // account-scoped filter/sort for the Mission Board widget (server prefs
  // first, legacy localStorage as the migration seed — see the prefs effect)
  const [tbFilter, setTbFilter] = useState<TaskFilterState>(() => loadTaskFilter());
  const [tbDraft, setTbDraft] = useState<TaskFilterState>(() => loadTaskFilter());
  const [prioColors, setPrioColors] = useState<string[]>([]);
  /** True once the user applies a change: their state then wins over whatever
   *  prefs GET returns, because its own PATCH is already queued. */
  const editedRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const pendingPrefsRef = useRef<TaskFilterState | null>(null);
  const inflight = useRef(false);
  const boardRef = useRef<HTMLDivElement | null>(null);

  /** Comms trigger: unread count + newest notification title (no polling). */
  const loadComms = useCallback(async () => {
    try {
      const res = await api<{ items: { title: string; read: boolean; derived: boolean }[]; unread: number }>(
        "/api/user/notifications"
      );
      const newest = res.items.find((item) => !item.read && !item.derived) ?? res.items[0] ?? null;
      setComms({ unread: res.unread, newestTitle: newest?.title ?? null });
    } catch {
      /* the trigger stays quiet; the next cockpit load retries */
    }
  }, []);

  const load = useCallback(async () => {
    // "focus" and "visibilitychange" can both fire when the window regains
    // focus; without this guard that would fire two overlapping requests.
    if (inflight.current) return;
    inflight.current = true;
    void loadComms();
    try {
      const res = await api<CockpitData>("/api/user/cockpit");
      setData(res);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : tRef.current("cockpit.loadError"));
    } finally {
      inflight.current = false;
      setLoading(false);
    }
  }, [loadComms]);

  const loadMemos = useCallback(async () => {
    try {
      const res = await api<{ items: Memo[] }>("/api/user/memos");
      setMemos(res.items);
      setMemoError(null);
    } catch (err) {
      setMemoError(err instanceof Error ? err.message : tRef.current("cockpit.memoLoadError"));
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

  // the deck clock ticks once a second
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  // The messages-inbox trigger: the CommandBar wires its own slice onClick; a
  // delegated document-level listener keeps working for clicks that land on
  // the stats segment outside the slice (same pattern as before).
  useEffect(() => {
    const onTrigger = (event: Event) => {
      // Clicks inside an open modal belong to it; the overlay closes itself.
      const target = event.target as Element | null;
      if (target?.closest(".ck-overlay, .ck-modal")) return;
      if (target?.closest(".cmdbar .stats-right")) {
        setInboxOpen(true);
      }
    };
    document.addEventListener("click", onTrigger);
    return () => document.removeEventListener("click", onTrigger);
  }, []);

  useEffect(() => {
    if (!memoOpen && !tbOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (selectMode) {
        setSelectMode(false);
        setSelIds([]);
        return;
      }
      setMemoOpen(false);
      setEditingId(null);
      setTbOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [memoOpen, tbOpen, selectMode]);

  useEffect(() => {
    void loadMemos();
  }, [loadMemos]);

  /* Account-scoped rules: read the prefs bag once on mount. cockpitRules from
     the server is the source of truth from then on; localStorage is only read
     here, and only to seed prefs once for rules saved before prefs existed. */
  useEffect(() => {
    let cancelled = false;
    api<{ prefs: Record<string, unknown> }>(PREFS_PATH)
      .then((res) => {
        if (cancelled) return;
        // Priority dots follow the user's configured levels (Kanban > Priorities).
        const levels = res.prefs?.["priorities"];
        if (Array.isArray(levels)) {
          setPrioColors(
            levels.map((lv) =>
              lv && typeof lv === "object" && typeof (lv as { color?: unknown }).color === "string"
                ? (lv as { color: string }).color
                : "",
            ),
          );
        }
        const fromServer = normalizeTaskFilter(res.prefs?.[COCKPIT_PREFS_KEY]);
        if (fromServer) {
          try {
            // Server copy is live now: retire the device-local one for good.
            localStorage.removeItem(TASK_FILTER_KEY);
          } catch {
            /* storage may be blocked; the key is simply never read again */
          }
          if (editedRef.current) return; // this session's own edit is queued
          setTbFilter(fromServer);
          setTbDraft(fromServer);
          return;
        }
        if (editedRef.current) return;
        const seeded = loadTaskFilter();
        if (seeded.root.rules.length > 0 || seeded.sorts.length > 0) {
          setTbFilter(seeded);
          setTbDraft(seeded);
          api(PREFS_PATH, {
            method: "PATCH",
            body: JSON.stringify({ [COCKPIT_PREFS_KEY]: seeded }),
          })
            .then(() => {
              try {
                localStorage.removeItem(TASK_FILTER_KEY);
              } catch {
                /* seeded server-side: the key is dead either way */
              }
            })
            .catch(() => {
              /* keep localStorage until a save succeeds — the rules live on */
            });
        }
      })
      .catch(() => {
        /* prefs unreachable: the local rules still filter for this session */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  /* Never drop an Apply that is still inside its debounce window. */
  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        const next = pendingPrefsRef.current;
        saveTimerRef.current = null;
        pendingPrefsRef.current = null;
        if (next) saveCockpitRules(next);
      }
    };
  }, []);

  /* Highlight-on-entry: the widget row click hands the memo id over here; the
   * card rests under a frost-cyan halo for 3s, then it fades. */
  useEffect(() => {
    if (!focusMemoId) return;
    const id = setTimeout(() => setFocusMemoId(null), 3000);
    return () => clearTimeout(id);
  }, [focusMemoId]);

  /** Open the Memo Board; focusId (a widget-row click) triggers the halo and a
   *  soft scroll-to so the tapped memo is visible in a crowded board. */
  function openMemoBoard(memoId?: string | null) {
    setSelectMode(false);
    setEditingId(null);
    setMemoOpen(true);
    if (memoId) setFocusMemoId(memoId);
  }

  /** Open the event details sheet for a Chronology row (click or Enter/Space);
   *  the row node is remembered so focus can return to it. */
  const openEventPeek = useCallback((event: CockpitEvent, opener: HTMLElement) => {
    eventOpenerRef.current = opener;
    setPeekEvent(event);
  }, []);

  const closeEventPeek = useCallback(() => {
    const opener = eventOpenerRef.current;
    eventOpenerRef.current = null;
    setPeekEvent(null);
    // the row that opened the sheet is still mounted, so focus goes back to it.
    // Two passes: a scrim click's default focus handling can land on <body>
    // after the first frame, so re-assert once the browser has finished.
    const restore = () => {
      if (opener && opener.isConnected) opener.focus();
    };
    requestAnimationFrame(restore);
    window.setTimeout(restore, 0);
  }, []);

  /** Mass delete: only runs from the explicit DELETE button in select mode. */
  async function deleteSelectedMemos() {
    if (selIds.length === 0) return;
    const ids = [...selIds];
    try {
      await Promise.all(
        ids.map((id) => api(`/api/user/memos/${id}`, { method: "DELETE" }))
      );
      setMemos((prev) => (prev ?? []).filter((m) => !ids.includes(m.id)));
      setMemoError(null);
    } catch (err) {
      setMemoError(err instanceof Error ? err.message : t("cockpit.memoDeleteError"));
      void loadMemos();
    }
    setSelIds([]);
    setSelectMode(false);
  }

  /** Single-memo delete from a card's own × button: no confirm dialog, the
   *  card leaves state immediately and is restored if DELETE fails. Reuses the
   *  same DELETE /api/user/memos/:id path as the select-mode mass delete. */
  async function deleteMemo(id: string) {
    const snapshot = memoList; // closure copy, used as the rollback target
    setMemos((prev) => (prev ?? []).filter((m) => m.id !== id));
    setSelIds((prev) => prev.filter((selId) => selId !== id));
    setEditingId((prev) => (prev === id ? null : prev));
    setFocusMemoId((prev) => (prev === id ? null : prev));
    try {
      await api(`/api/user/memos/${id}`, { method: "DELETE" });
      setMemoError(null);
    } catch (err) {
      setMemos(snapshot);
      setMemoError(err instanceof Error ? err.message : t("cockpit.memoDeleteError"));
    }
  }

  const items: BoardItem[] = data?.kanban_items ?? [];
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

  /* Chronology is a 3-row teaser of the soonest events ON A PHONE; the desktop
     cockpit keeps its original full list (the user reverted the desktop
     restructure, so the cap is a mobile affordance only). */
  const sortedUpcoming = [...upcoming].sort(
    (a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime()
  );
  const chronoEvents = isMobile ? sortedUpcoming.slice(0, CHRONO_ROWS) : sortedUpcoming;
  const eventGroups = groupByDay(chronoEvents, now, t);
  const moreEvents = Math.max(0, upcoming.length - chronoEvents.length);
  /* Telemetry head: the catalogue owns the wording (ActivityHeatmap has no hook
     of its own, so the same string is handed to it). A build without the key
     falls back to "Telemetry" instead of painting the raw dot-path. */
  const telemetryRaw = t("cockpit.telemetryPanel");
  const telemetryLabel = telemetryRaw === "cockpit.telemetryPanel" ? "Telemetry" : telemetryRaw;
  const pending = data?.pending_tasks ?? 0;

  /* Mission Board widget: rule-tree client filtering over already-fetched cards.
     Assignment resolves the 'assignedTo' value ("user" → the signed-in person's
     name, agent id → name via /api/user/agents), falling back to the legacy
     assignee id the cockpit endpoint still ships. Same resolvedName() pattern as
     KanbanPage. `selfName` is passed in so the helper stays pure. */
  const itemName = (item: BoardItem, selfName: string): string | null => {
    const value = item.assigned_to ?? (item.assignee_agent_id || null);
    if (!value) return null;
    if (value === "user") return selfName;
    return agentById.current.get(value)?.name ?? value;
  };
  const boardItems = sortBoardItems(
    items.filter((item) => groupMatches(tbFilter.root, item, itemName(item, selfName))),
    tbFilter.sorts,
    (item) => itemName(item, selfName)
  );
  const filterSummary = filterStateLabel(tbFilter);

  /** Commit draft -> live rules, then debounce one PATCH of the whole state. */
  function applyTaskFilter(state: TaskFilterState) {
    editedRef.current = true;
    setTbFilter(state);
    pendingPrefsRef.current = state;
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      const next = pendingPrefsRef.current;
      pendingPrefsRef.current = null;
      if (next) saveCockpitRules(next);
    }, PREFS_SAVE_MS);
  }

  function openFilterPopover() {
    setTbDraft(tbFilter);
    const rect = tbFilterRef.current?.getBoundingClientRect();
    if (rect) {
      // Viewport coordinates for the fixed portal. Keep the panel on screen;
      // if there is not enough room below the icon, lift it above the fold.
      const width = Math.min(300, Math.max(0, window.innerWidth - 20));
      const left = Math.max(
        10,
        Math.min(rect.right - width, window.innerWidth - width - 10)
      );
      const top = Math.max(
        10,
        Math.min(rect.bottom + 8, window.innerHeight - 420)
      );
      setTbPopPos({ top, left });
    }
    setTbOpen(true);
  }

  function applyFilterDraft() {
    applyTaskFilter(tbDraft);
    setTbOpen(false);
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

  /** POST /api/user/memos at an exact spot (defaults to a free spot); the
   *  caller decides UI: openEditor===false adds the note silently (widget +). */
  async function createMemo(opts?: { spot?: { x: number; y: number }; silent?: boolean }) {
    try {
      const spot = opts?.spot ?? findFreeSpot(memoList);
      const text = opts?.silent ? "" : `New memo ${new Date().toLocaleDateString(undefined, { day: "numeric", month: "short" })}`;
      const res = await api<{ item: Memo }>("/api/user/memos", {
        method: "POST",
        body: JSON.stringify({ ...spot, title: text, content: "" }),
      });
      setMemos((prev) => [res.item, ...(prev ?? [])]);
      if (!opts?.silent) {
        setEditingId(res.item.id);
        setDraft("");
      }
      return res.item;
    } catch (err) {
      setMemoError(err instanceof Error ? err.message : t("cockpit.memoCreateError"));
      return null;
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
      setMemoError(err instanceof Error ? err.message : t("cockpit.memoSaveError"));
    });
  }

  function startDrag(event: React.PointerEvent<HTMLDivElement>, memo: Memo) {
    if (selectMode || isMobile || editingId === memo.id) return;
    const board = boardRef.current;
    if (!board) return;
    const rect = board.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const startX = event.clientX;
    const startY = event.clientY;
    event.preventDefault();
    // any movement voids the trailing click so board click-to-pin never fires
    let moved = false;
    didDrag.current = false;

    const onMove = (ev: PointerEvent) => {
      moved = true;
      setDragPos({
        id: memo.id,
        x: Math.min(94, Math.max(2, memo.x + ((ev.clientX - startX) / rect.width) * 100)),
        y: Math.min(94, Math.max(2, memo.y + ((ev.clientY - startY) / rect.height) * 100)),
      });
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      didDrag.current = moved;
      if (moved) setTimeout(() => { didDrag.current = false; }, 50);
      const x = Math.min(94, Math.max(2, memo.x + ((ev.clientX - startX) / rect.width) * 100));
      const y = Math.min(94, Math.max(2, memo.y + ((ev.clientY - startY) / rect.height) * 100));
      setDragPos(null);
      void patchMemo(memo.id, { x, y }).catch((err) => {
        setMemoError(err instanceof Error ? err.message : t("cockpit.memoSaveError"));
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

      <div className="fc-body ck-body">
        {error && (
          <div className="error-text" role="alert">
            {error}{" "}
            <button type="button" className="btn btn-sm" onClick={() => void load()}>
              {t("common.retry")}
            </button>
          </div>
        )}

        {loading && !data ? (
          <p className="muted">{t("cockpit.loading")}</p>
        ) : (
          <>
            <CommandBar
              pending={pending}
              nextEvent={
                upcoming[0] ? { title: upcoming[0].title, startsAt: upcoming[0].starts_at } : null
              }
              // the right slice is the COMMS strip: label + unread badge +
              // newest notification title, fed by the cockpit data load below
              // (no polling); non-row clicks bubble to the delegated listener
              onOpenInbox={() => setInboxOpen(true)}
              comms={comms}
            />

            <section className="ck-instruments" aria-label="Instrument deck">
              <article
                className="fc-panel ck-panel ck-memo"
                aria-labelledby="memo-title"
                role="button"
                tabIndex={0}
                title={t("cockpit.memoBoard")}
                style={{ cursor: "pointer" }}
                onClick={() => openMemoBoard()}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    openMemoBoard();
                  }
                }}
              >
                <div className="ck-panel-head">
                  <h2 id="memo-title">{t("cockpit.memoBoard")}</h2>
                  <button
                    type="button"
                    className="ck-memo-icon"
                    aria-label="New memo"
                    title="New memo"
                    onClick={(e) => {
                      e.stopPropagation();
                      void createMemo({ silent: true });
                    }}
                  >
                    +
                  </button>
                </div>
                <div
                  className={`ck-memo-list${!memoError && memoList.length === 0 ? " is-empty" : ""}`}
                  style={{ cursor: "inherit" }}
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
                        {t("common.retry")}
                      </button>
                    </div>
                  ) : memoList.length === 0 ? (
                    // the empty state is clickable too: the whole panel opens the board
                    <p className="ck-empty">{t("cockpit.noMemos")}</p>
                  ) : (
                    <>
                      {memoList.slice(0, 4).map((memo) => (
                        <div
                          key={memo.id}
                          className="ck-memo-line"
                          role="button"
                          tabIndex={0}
                          title={memo.title || t("cockpit.untitled")}
                          onClick={(e) => {
                            e.stopPropagation();
                            openMemoBoard(memo.id);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              e.stopPropagation();
                              openMemoBoard(memo.id);
                            }
                          }}
                        >
                          <span className="ck-memo-line-title">
                            {memo.title || t("cockpit.untitled")}
                          </span>
                          <span className="ck-memo-line-date">
                            ·{" "}
                            {new Date(memo.createdAt).toLocaleDateString(undefined, {
                              day: "numeric",
                              month: "short",
                            })}
                          </span>
                        </div>
                      ))}
                      {memoList.length > 4 && (
                        <div className="ck-memo-more">
                          +{t("cockpit.moreMemos", { count: memoList.length - 4 })}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </article>

              <article
                className="fc-panel ck-panel ck-heat ck-telemetry"
                aria-label={telemetryLabel}
                role="button"
                tabIndex={0}
                title="Open the raw activity logs"
                style={{ cursor: "pointer" }}
                onClick={() => setLogsOpen(true)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setLogsOpen(true);
                  }
                }}
              >
                <ActivityHeatmap label={telemetryLabel} />
              </article>
            </section>

            <div className="ck-columns">
              <div className="ck-column">
                <section
                  className="fc-panel ck-panel ck-tb-panel"
                  aria-labelledby="mission-board-title"
                  role="button"
                  tabIndex={0}
                  title={t("cockpit.missionBoard")}
                  onClick={() => navigate("/kanban")}
                  onKeyDown={(e) => onRowKey(e, "/kanban")}
                >
                  <div className="ck-panel-head">
                    <span className="ck-filter-chip-head">
                      <h2 id="mission-board-title">{t("cockpit.missionBoard")}</h2>
                      {filterSummary && (
                        <span className="ck-filter-chip" title={filterSummary}>
                          {filterSummary}
                        </span>
                      )}
                    </span>
                    <span style={{ display: "inline-flex", gap: 12, flex: "none" }}>
                      <button
                        type="button"
                        ref={tbFilterRef}
                        className="ck-filter-btn"
                        aria-label="Filter"
                        title="Filter and sort task cards"
                        style={{ color: "var(--frost-ice-deep)" }}
                        onClick={(e) => {
                          e.stopPropagation();
                          openFilterPopover();
                        }}
                        onKeyDown={(e) => e.stopPropagation()}
                      >
                        <svg
                          width="15"
                          height="15"
                          viewBox="0 0 24 24"
                          fill="none"
                          aria-hidden="true"
                        >
                          <path
                            d="M3 5h18l-7 8v6l-4 2v-8L3 5Z"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          />
                        </svg>
                      </button>
                    </span>
                  </div>
                  {tbOpen && tbPopPos && createPortal(
                    <div
                      className="ck-tb-pop"
                      role="dialog"
                      aria-label="Filter and sort task cards"
                      style={{
                        position: "fixed",
                        top: tbPopPos.top,
                        left: tbPopPos.left,
                        right: "auto",
                        width: "min(340px, calc(100vw - 20px))",
                      }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <p className="ck-tb-pop-title">Filter rules · nested groups</p>
                      <RuleGroupEditor
                        group={tbDraft.root}
                        depth={1}
                        label="Rules"
                        patch={(fn) => setTbDraft((prev) => ({ ...prev, root: fn(prev.root) }))}
                      />
                      <p className="ck-tb-pop-title">Sort keys · applied in order</p>
                      <SortEditor
                        sorts={tbDraft.sorts}
                        onChange={(sorts) => setTbDraft((prev) => ({ ...prev, sorts }))}
                      />
                      <div className="ck-tb-pop-foot">
                        <button
                          type="button"
                          className="ck-tb-clear"
                          onClick={() => setTbDraft({ root: emptyGroup("and"), sorts: [] })}
                        >
                          Clear
                        </button>
                        <button
                          type="button"
                          className="ck-tb-apply"
                          onClick={applyFilterDraft}
                        >
                          Apply
                        </button>
                      </div>
                    </div>,
                    document.body
                  )}
                  <div className="ck-panel-body ck-rows">
                    {boardItems.length === 0 && items.length === 0 ? (
                      <p className="ck-empty">{t("cockpit.boardNothing")}</p>
                    ) : boardItems.length === 0 ? (
                      <p className="ck-empty">{t("cockpit.boardNoMatch")}</p>
                    ) : (
                      boardItems.map((item) => {
                        const agent = item.assignee_agent_id
                          ? agentById.current.get(item.assignee_agent_id)
                          : undefined;
                        return (
                          <div
                            key={item.id}
                            className="ck-row"
                            role="button"
                            tabIndex={0}
                            onClick={(e) => {
                              e.stopPropagation();
                              setPeekTaskId(item.id);
                            }}
                            onKeyDown={(e) => {
                              e.stopPropagation();
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                setPeekTaskId(item.id);
                              }
                            }}
                          >
                            <span
                              className={`ck-prio ${priorityClass(item.priority)}`}
                              style={
                                item.priority > 0 && prioColors[item.priority]
                                  ? { background: prioColors[item.priority] }
                                  : undefined
                              }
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
                <section
                  className="fc-panel ck-panel ck-chrono"
                  aria-labelledby="chronology-title"
                  role="button"
                  tabIndex={0}
                  title={t("cockpit.chronology")}
                  style={{ cursor: "pointer" }}
                  onClick={() => navigate("/chronology")}
                  onKeyDown={(e) => onRowKey(e, "/chronology")}
                >
                  <div className="ck-panel-head">
                    <h2 id="chronology-title">{t("cockpit.chronology")}</h2>
                    <span className="ck-panel-hint">{t("cockpit.scheduled", { count: upcoming.length })}</span>
                  </div>
                  <div className="ck-panel-body ck-rows">
                    {eventGroups.length === 0 ? (
                      <p className="ck-empty">{t("cockpit.chronologyEmpty")}</p>
                    ) : (
                      <>
                        {eventGroups.map((group) => (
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
                                  title={event.title}
                                  onClick={(e) => {
                                    // an event row opens its own details sheet;
                                    // stopPropagation keeps the panel's
                                    // /chronology navigation from firing too
                                    e.stopPropagation();
                                    openEventPeek(event, e.currentTarget);
                                  }}
                                  onKeyDown={(e) => {
                                    e.stopPropagation();
                                    if (e.key === "Enter" || e.key === " ") {
                                      e.preventDefault();
                                      openEventPeek(event, e.currentTarget);
                                    }
                                  }}
                                >
                                  <span className="ck-mark event" aria-hidden="true" />
                                  <span className="ck-row-title">{event.title}</span>
                                  <span className="ck-tag">{t("cockpit.event")}</span>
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
                        ))}
                        {moreEvents > 0 && (
                          <p className="ck-panel-more">+{moreEvents} more</p>
                        )}
                      </>
                    )}
                  </div>
                </section>
              </div>
            </div>

            {/* Memo Board trigger: the panel left the deck, so memos now live
                behind this FAB. It opens the same modal, which keeps add /
                edit / delete and the board's own scrolling. */}
            <button
              type="button"
              className="ck-memo-fab"
              aria-label={`${t("cockpit.memoBoard")} (${memoList.length})`}
              title={t("cockpit.memoBoard")}
              onClick={() => openMemoBoard()}
            >
              <svg
                className="ck-memo-fab-glyph"
                width="22"
                height="22"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M14.5 3.75H7.75A2.25 2.25 0 0 0 5.5 6v12a2.25 2.25 0 0 0 2.25 2.25h8.5A2.25 2.25 0 0 0 18.5 18V7.75l-4-4Z" />
                <path d="M14.5 3.75v4h4" />
                <path d="M8.75 12.25h6.5M8.75 15.75h4.25" />
              </svg>
              <span className="ck-memo-fab-count" aria-hidden="true">{memoList.length}</span>
            </button>
          </>
        )}
      </div>

      {peekTaskId && (
        <CardPeek
          cardId={peekTaskId}
          onClose={() => setPeekTaskId(null)}
          onChanged={() => void load()}
        />
      )}

      {inboxOpen && (
        <MessagesInbox
          onClose={() => {
            setInboxOpen(false);
            void loadComms();
          }}
          onMutated={() => void loadComms()}
        />
      )}

      {logsOpen && <ActivityLogPeek onClose={() => setLogsOpen(false)} />}

      {/* Chronology row → event details sheet. Same Frost sheet vocabulary as
          the Memo Board pop-up, one instance, driven by the clicked row.
          Portalled to <body>: the cockpit sits inside a z-index:1 stacking
          context, so an in-tree overlay painted *under* the fixed sidebar —
          the scrim would neither dim it nor swallow clicks there. */}
      {peekEvent &&
        createPortal(<EventDetails seed={peekEvent} onClose={closeEventPeek} />, document.body)}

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
          <div className="ck-modal memos" role="dialog" aria-label={t("cockpit.memoBoard")}>
            <div className="ck-modal-head">
              <h2>{t("cockpit.memoBoard")}</h2>
              <button
                type="button"
                className="ck-modal-close"
                aria-label="Close"
                onClick={() => {
                  setMemoOpen(false);
                  setEditingId(null);
                  setSelectMode(false);
                  setSelIds([]);
                }}
              >
                ×
              </button>
            </div>
            <div className="ck-mboard-toolbar">
              {selectMode ? (
                <span className="ck-selbar" role="status">
                  <span className="ck-selbar-count">{t("cockpit.selected", { count: selIds.length })}</span>
                  <button
                    type="button"
                    className="ck-mboard-btn danger"
                    disabled={selIds.length === 0}
                    onClick={() => void deleteSelectedMemos()}
                  >
                    {t("common.delete")}
                  </button>
                  <button
                    type="button"
                    className="ck-mboard-btn"
                    onClick={() => {
                      setSelectMode(false);
                      setSelIds([]);
                    }}
                  >
                    {t("common.cancel")}
                  </button>
                </span>
              ) : (
                <span className="ck-mboard-hint">
                  {isMobile ? t("cockpit.memoHintMobile") : t("cockpit.memoHintDesktop")}
                </span>
              )}
              <button
                type="button"
                className="ck-mboard-btn"
                aria-pressed={selectMode}
                onClick={() => {
                  setSelectMode((prev) => !prev);
                  setSelIds([]);
                }}
              >
                {selectMode ? t("cockpit.exitSelect") : t("cockpit.select")}
              </button>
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
              <div
                className="ck-mboard"
                ref={boardRef}
                // Clicking bare board surface pins a note at that position
                // (click % coords) — works on an empty board too. Sticker
                // pointer-downs stop propagation; a just-ended drag is ignored.
                // Desktop only: at <=760px (isMobile mirrors MOBILE_MAX 760 and
                // the mobile CSS query) the surface never adds — the toolbar +
                // is the sole create affordance there.
                onClick={(e) => {
                  if (isMobile || selectMode || editingId) return;
                  const target = e.target as Element;
                  if (target.closest(".ck-sticker, .ck-mboard-btn, .ck-memo-icon")) return;
                  if (didDrag.current) {
                    didDrag.current = false;
                    return;
                  }
                  const board = boardRef.current;
                  if (!board) return;
                  const rect = board.getBoundingClientRect();
                  if (rect.width === 0 || rect.height === 0) return;
                  const clampPct = (v: number) => Math.min(94, Math.max(2, Math.round(v)));
                  void createMemo({
                    spot: {
                      x: clampPct(((e.clientX - rect.left) / rect.width) * 100),
                      y: clampPct(((e.clientY - rect.top) / rect.height) * 100),
                    },
                  });
                }}
              >
                {memoList.length === 0 ? (
                  <p className="ck-empty" style={{ padding: 14 }}>
                    {isMobile ? t("cockpit.boardEmptyMobile") : t("cockpit.boardEmpty")}
                  </p>
                ) : (
                  memoList.map((memo) => {
                    const pos = positionOf(memo);
                    const editing = editingId === memo.id;
                    const selected = selectMode && selIds.includes(memo.id);
                    const flashing = focusMemoId === memo.id;
                    return (
                      <div
                        key={memo.id}
                        id={`ck-sticker-${memo.id}`}
                        className={`ck-sticker${dragPos?.id === memo.id ? " dragging" : ""}${editing ? " editing" : ""}${selectMode ? " selecting" : ""}${selected ? " selected" : ""}${flashing ? " ck-sticker-flash" : ""}`}
                        style={
                          isMobile
                            ? undefined
                            : {
                                left: `calc(${pos.x}% - 88px)`,
                                top: `calc(${pos.y}% - 48px)`,
                              }
                        }
                        onPointerDown={(e) => {
                          // bare-board click-to-pin must not fire for stickers
                          e.stopPropagation();
                          startDrag(e, memo);
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (selectMode && !editing) {
                            e.preventDefault();
                            setSelIds((prev) =>
                              prev.includes(memo.id)
                                ? prev.filter((id) => id !== memo.id)
                                : [...prev, memo.id]
                            );
                          }
                        }}
                        onDoubleClick={() => {
                          if (!selectMode) startEditing(memo);
                        }}
                      >
                        {/* Instant delete: never lets the pointer/click reach the
                            sticker (no drag, no edit, no board click-to-pin). */}
                        <button
                          type="button"
                          className="ck-memo-x"
                          aria-label="Delete memo"
                          title="Delete memo"
                          onPointerDown={(e) => e.stopPropagation()}
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            void deleteMemo(memo.id);
                          }}
                          onDoubleClick={(e) => e.stopPropagation()}
                        >
                          ×
                        </button>
                        {selectMode && !editing && (
                          <span
                            className={`ck-stick-check${selected ? " on" : ""}`}
                            aria-hidden="true"
                          >
                            {selected ? "✓" : ""}
                          </span>
                        )}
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
                              {t("cockpit.done")}
                            </button>
                          </>
                        ) : (
                          <>
                            <p className="ck-stick-title">{memo.title || t("cockpit.untitled")}</p>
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
