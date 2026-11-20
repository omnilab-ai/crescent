import { Fragment, useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../api/client";
import { AgentMcpPanel } from "../components/AgentMcpPanel";
import { Modal } from "../components/Modal";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { SelectSheet, type SelectSheetOption } from "../components/SelectSheet";
import {
  SECTIONS,
  SECTION_LABEL,
  type Agent,
  type Section,
  type ScopeFlags,
  type ScopeMode,
} from "../types";

/* ---------------------------------------------------------------------------
   Crescent Agents page — ORBITAL.

   Centre-out composition: the fleet is read as one body. A dial holds active
   agents as satellites on an orbit ring, and the roster below is a table of
   connections rather than a stack of cards. Every scope grant is a
   single-colour glyph in a box, the status column reads as last activity, and
   the controls are the mission board's (mono, uppercase, hairline, no fills).

   Page-scoped styles only. index.css is not touched.
   ------------------------------------------------------------------------- */

const AGENTS_CSS = `
.ag-page {
  --ag-line: var(--frost-hair);
  --ag-line-soft: var(--frost-hair-soft);
  --ag-ink: var(--frost-ink);
  --ag-ink-2: var(--frost-ink-2);
  --ag-ink-3: var(--frost-ink-3);
  --ag-mono: var(--frost-mono);
  --ag-ice: var(--frost-ice);
  --ag-ice-deep: var(--frost-ice-deep);
  --ag-teal: var(--frost-teal);
  --ag-rose: var(--frost-rose);
  --ag-panel: var(--frost-panel-flat);
  width: 100%;
  max-width: 1480px;
  margin: 0 auto;
}

/* ---------- head ---------- */
.ag-page .ag-head {
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.ag-head-main {
  display: flex;
  align-items: baseline;
  gap: 12px;
  flex-wrap: wrap;
  min-width: 0;
}
.ag-head-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.ag-page .ag-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* ---------- panels ---------- */
.ag-page .fc-panel {
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.94) 0%, rgba(240, 245, 250, 0.88) 100%);
  border: 1px solid var(--ag-line);
  border-radius: 14px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.75), var(--frost-shadow);
  backdrop-filter: blur(14px) saturate(118%);
  -webkit-backdrop-filter: blur(14px) saturate(118%);
  overflow: hidden;
}

/* ---------- controls: the mission board's shapes ----------
   Mono 10/600, .1em tracking, uppercase, transparent ground, hairline that
   only firms up on hover. No gradient, no filled block. */
.ag-btn {
  -webkit-appearance: none;
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 30px;
  padding: 0 11px;
  border: 1px solid var(--frost-hair-strong);
  border-radius: 6px;
  background: transparent;
  color: var(--ag-ice-deep);
  font-family: var(--ag-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color .14s ease, background .14s ease, color .14s ease;
}
.ag-btn:hover:not(:disabled) {
  border-color: rgba(14, 165, 233, 0.45);
  background: var(--frost-ice-wash);
}
.ag-btn:focus-visible {
  outline: none;
  border-color: rgba(14, 165, 233, 0.7);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.16);
}
.ag-btn:disabled {
  opacity: 0.55;
  cursor: default;
}
.ag-btn-primary {
  border-color: rgba(14, 165, 233, 0.42);
}
.ag-btn-primary:hover:not(:disabled) {
  border-color: rgba(14, 165, 233, 0.62);
}
.ag-btn-ghost {
  color: var(--ag-ink-3);
}
.ag-btn-ghost:hover:not(:disabled) {
  color: var(--ag-ink);
  border-color: var(--frost-hair-strong);
  background: rgba(15, 23, 42, 0.04);
}
.ag-btn-danger {
  color: #b91c1c;
  border-color: rgba(185, 28, 28, 0.28);
}
.ag-btn-danger:hover:not(:disabled) {
  border-color: rgba(185, 28, 28, 0.55);
  background: rgba(185, 28, 28, 0.07);
}

/* ---------- fleet dial ---------- */
.ag-fleet {
  display: flex;
  align-items: center;
  gap: 18px;
  flex-wrap: wrap;
  padding: 14px 18px;
  border: 1px solid var(--ag-line);
  border-radius: var(--frost-radius);
  background:
    radial-gradient(circle at 22% 50%, var(--frost-ice-wash) 0%, transparent 62%),
    linear-gradient(180deg, rgba(255, 255, 255, 0.9), rgba(240, 245, 250, 0.82));
  backdrop-filter: blur(12px) saturate(116%);
  -webkit-backdrop-filter: blur(12px) saturate(116%);
  box-shadow: var(--frost-shadow);
}
.ag-dial {
  position: relative;
  width: 96px;
  height: 96px;
  flex: 0 0 auto;
}
.ag-dial-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.ag-ring {
  fill: none;
  stroke: rgba(14, 165, 233, 0.30);
  stroke-width: 0.9;
}
.ag-ring.dim {
  stroke: var(--frost-hair);
  stroke-dasharray: 2 3;
}
.ag-sat {
  fill: var(--ag-ice);
}
.ag-sat.off {
  fill: var(--ag-ink-3);
  opacity: 0.45;
}
.ag-dial-core {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
  /* the numeric block sits optically centred only when lifted off the base
     line the ring implies; without this the 8px label crowds the stroke */
  padding-bottom: 4px;
  pointer-events: none;
}
.ag-dial-num {
  font-family: var(--ag-mono);
  font-size: 22px;
  font-weight: 700;
  line-height: 1;
  color: var(--ag-ink);
  font-variant-numeric: tabular-nums;
}
.ag-dial-k {
  font-family: var(--ag-mono);
  font-size: 8px;
  font-weight: 600;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--ag-ink-3);
}
.ag-fleet-readouts {
  display: flex;
  align-items: stretch;
  flex-wrap: wrap;
}
.ag-readout {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 0 18px;
  border-left: 1px solid var(--ag-line-soft);
}
.ag-readout:first-child {
  /* keep the left padding so the first column sits as far from the dial as the
     columns sit from each other */
  border-left: 0;
}
.ag-readout-k {
  font-family: var(--ag-mono);
  font-size: 9px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--ag-ink-3);
}
.ag-readout-v {
  font-family: var(--ag-mono);
  font-size: 16px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  color: var(--ag-ink);
}

/* ---------- connection table ---------- */
.ag-table {
  border: 1px solid var(--ag-line);
  border-radius: var(--frost-radius);
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.94) 0%, rgba(240, 245, 250, 0.88) 100%);
  backdrop-filter: blur(14px) saturate(118%);
  -webkit-backdrop-filter: blur(14px) saturate(118%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.75), var(--frost-shadow);
  overflow: hidden;
}
.ag-thead,
.ag-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 186px 132px auto;
  align-items: center;
  gap: 16px;
  padding: 12px 16px;
}
.ag-thead {
  background: linear-gradient(180deg, rgba(238, 243, 249, 0.86), rgba(238, 243, 249, 0.32));
  border-bottom: 1px solid var(--ag-line-soft);
}
.ag-thead span {
  font-family: var(--ag-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--ag-ink-3);
}
.ag-thead .ag-th-right {
  text-align: right;
}
.ag-row {
  border-top: 1px solid var(--ag-line-soft);
  transition: background .14s ease;
}
.ag-row:hover {
  background: rgba(14, 165, 233, 0.035);
}

/* agent cell */
.ag-agent {
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
}
.ag-glyph {
  flex: 0 0 auto;
  color: var(--ag-ice);
}
.ag-glyph.off {
  color: var(--ag-ink-3);
  opacity: 0.7;
}
.ag-glyph-orbit {
  fill: none;
  stroke: currentColor;
  stroke-width: 1.1;
  opacity: 0.55;
}
.ag-glyph-core,
.ag-glyph-dot {
  fill: currentColor;
}
.ag-idwrap {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.ag-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--ag-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ag-id {
  font-family: var(--ag-mono);
  font-size: 9.5px;
  letter-spacing: 0.06em;
  color: var(--ag-ink-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* inline rename: a hover pencil beside the name; input + Save/Esc in its place */
.ag-idline {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.ag-rename-btn {
  -webkit-appearance: none;
  appearance: none;
  flex: none;
  width: 24px;
  height: 24px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 1px solid var(--ag-line);
  border-radius: 7px;
  background: #fff;
  color: var(--ag-ink-3);
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.14s ease, border-color 0.14s ease, color 0.14s ease,
    background 0.14s ease;
}
.ag-rename-btn svg {
  width: 12px;
  height: 12px;
  stroke: currentColor;
  fill: none;
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
}
/* hover or keyboard focus reveals it; touch layouts below show it always */
.ag-idline:hover .ag-rename-btn,
.ag-idline:focus-within .ag-rename-btn,
.ag-rename-btn:focus-visible {
  opacity: 1;
}
.ag-rename-btn:hover {
  color: var(--ag-ice-deep);
  border-color: rgba(14, 165, 233, 0.5);
  background: var(--frost-ice-wash);
}
.ag-rename {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}
.ag-rename input {
  flex: 0 1 212px;
  min-width: 120px;
  height: 30px;
  padding: 0 9px;
  border: 1px solid var(--ag-ice);
  border-radius: 8px;
  background: #fff;
  font-family: var(--font-sans);
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1;
  color: var(--ag-ink);
  outline: none;
  box-shadow: 0 0 0 3px var(--frost-ice-wash);
}
/* the page's control language, scoped to the rename form */
.ag-rename .mini {
  -webkit-appearance: none;
  appearance: none;
  flex: none;
  height: 30px;
  padding: 0 11px;
  border: 1px solid var(--frost-hair-strong);
  border-radius: 8px;
  background: transparent;
  color: var(--ag-ice-deep);
  font-family: var(--ag-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  line-height: 1;
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.ag-rename .mini:hover:not(:disabled) {
  border-color: rgba(14, 165, 233, 0.45);
}
.ag-rename .mini:disabled {
  opacity: 0.55;
  cursor: default;
}
.ag-rename .mini.primary {
  border-color: rgba(14, 165, 233, 0.42);
}
.ag-rename .mini.primary:hover:not(:disabled) {
  background: var(--frost-ice-wash);
}
/* name_taken keeps the draft in the input; the reason lands on its own line */
.ag-rename-error {
  flex-basis: 100%;
  margin: 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: #9f1239;
}

/* access cells: one glyph per section, no letters */
.ag-access {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: nowrap;
}
.ag-scope-box {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 5px;
  border: 1px solid var(--ag-line);
  background: transparent;
  color: var(--ag-ink-3);
}
.ag-scope-box.is-write {
  border-color: rgba(14, 165, 233, 0.55);
  background: var(--frost-ice-wash-2);
  color: var(--ag-ice-deep);
}
.ag-scope-box.is-read {
  border-color: rgba(14, 165, 233, 0.34);
  color: rgba(3, 105, 161, 0.62);
}
.ag-scope-box.is-none {
  border-style: dashed;
  border-color: var(--frost-hair-soft);
  color: var(--ag-ink-3);
  opacity: 0.5;
}

/* activity cell */
.ag-activity {
  display: flex;
  align-items: center;
  gap: 7px;
}
.ag-stamp {
  font-family: var(--ag-mono);
  font-size: 11px;
  letter-spacing: 0.05em;
  color: var(--ag-ink-2);
  font-variant-numeric: tabular-nums;
}
.ag-led {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--ag-teal);
  box-shadow: 0 0 0 3px rgba(20, 184, 166, 0.14);
  flex: 0 0 auto;
}
.ag-revoked {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: var(--ag-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: #b91c1c;
  border: 1px solid rgba(185, 28, 28, 0.30);
  background: rgba(185, 28, 28, 0.06);
  border-radius: 999px;
  padding: 3px 8px;
}
.ag-revoked-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #ef4444;
}

/* action cell */
.ag-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 7px;
  flex-wrap: wrap;
}

/* ---------- scope editor, as a detail row under the agent ---------- */
.ag-editor {
  padding: 14px 16px 16px;
  border-top: 1px solid var(--ag-line-soft);
  background: rgba(238, 243, 249, 0.5);
  display: grid;
  gap: 12px;
}
.ag-editor-hint {
  margin: 0;
  font-family: var(--ag-mono);
  font-size: 9.5px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--ag-ink-3);
}
.ag-toggles {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(148px, 1fr));
  gap: 8px;
}
.ag-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  text-align: left;
  font: inherit;
  min-height: 38px;
  padding: 0 11px;
  border: 1px solid var(--ag-line);
  border-radius: 7px;
  background: var(--ag-panel);
  color: var(--ag-ink);
  cursor: pointer;
  transition: border-color .14s ease, background .14s ease;
}
.ag-toggle:hover {
  border-color: rgba(14, 165, 233, 0.4);
}
.ag-toggle:focus-visible {
  outline: 2px solid var(--ag-ice);
  outline-offset: 1px;
}
.ag-toggle.read {
  border-color: rgba(14, 165, 233, 0.34);
  background: rgba(14, 165, 233, 0.06);
}
.ag-toggle.write {
  border-color: rgba(14, 165, 233, 0.55);
  background: var(--frost-ice-wash-2);
}
.ag-toggle-section {
  font-size: 12px;
  font-weight: 600;
  color: var(--ag-ink);
}
.ag-toggle-value {
  font-family: var(--ag-mono);
  font-size: 9px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--ag-ink-3);
  white-space: nowrap;
}
.ag-toggle.write .ag-toggle-value,
.ag-toggle.read .ag-toggle-value {
  color: var(--ag-ice-deep);
}

/* ---------- vault access (tag grants) ---------- */
.ag-vault {
  display: grid;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--ag-line-soft);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.72);
}
.ag-vault-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}
.ag-vault-k {
  font-family: var(--ag-mono);
  font-size: 9px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--ag-ink-3);
}
.ag-vault-count {
  font-family: var(--ag-mono);
  font-size: 9px;
  letter-spacing: 0.1em;
  color: var(--ag-ice-deep);
}
.ag-vault-all {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 9px 10px;
  border: 1px solid var(--ag-line-soft);
  border-radius: 7px;
  background: rgba(255, 255, 255, 0.6);
  transition: border-color 0.16s ease, background 0.16s ease;
}
.ag-vault-all.is-on {
  border-color: rgba(14, 165, 233, 0.42);
  background: var(--frost-ice-wash);
}
.ag-vault-all-text {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.ag-vault-all-t {
  font-size: 12px;
  font-weight: 600;
  color: var(--ag-ink);
}
.ag-vault-all-s {
  font-size: 11px;
  line-height: 1.45;
  color: var(--ag-ink-3);
}
.ag-sw {
  appearance: none;
  position: relative;
  flex: none;
  margin-top: 1px;
  width: 28px;
  height: 15px;
  padding: 0;
  border: 1px solid var(--ag-line);
  border-radius: 999px;
  background: rgba(15, 32, 52, 0.08);
  cursor: pointer;
  transition: background 0.16s ease, border-color 0.16s ease;
}
.ag-sw > i {
  position: absolute;
  top: 1px;
  left: 1px;
  width: 11px;
  height: 11px;
  border-radius: 999px;
  background: rgba(15, 32, 52, 0.28);
  transition: transform 0.16s ease, background 0.16s ease;
}
.ag-sw.is-on {
  background: var(--ag-ice);
  border-color: var(--ag-ice);
}
.ag-sw.is-on > i {
  transform: translateX(13px);
  background: #fff;
}
.ag-sw:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}
.ag-sw:focus-visible {
  outline: 2px solid var(--ag-ice);
  outline-offset: 2px;
}
.ag-vault-note {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--ag-ink-3);
}
.ag-vault-none {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: #b45309;
}
.ag-vault-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.ag-vault-chip {
  font-family: var(--ag-mono);
  font-size: 9.5px;
  letter-spacing: 0.06em;
  color: var(--ag-ice-deep);
  background: var(--frost-ice-wash);
  border: 1px solid rgba(14, 165, 233, 0.28);
  border-radius: 999px;
  padding: 3px 8px;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ag-vault-actions,
.ag-editor-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}
.ag-vault-err {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: #9f1239;
}

/* ---------- empty state ---------- */
.ag-empty-body {
  display: grid;
  gap: 12px;
  justify-items: center;
  text-align: center;
  padding: 44px 24px;
}
.ag-empty-glyph {
  color: var(--ag-ice);
  opacity: 0.6;
  line-height: 0;
}
.ag-empty-body h2 {
  font-size: 15px;
  font-weight: 600;
  color: var(--ag-ink);
  margin: 0;
}
.ag-empty-body p {
  margin: 0;
  max-width: 46ch;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--ag-ink-2);
}
.ag-empty-actions {
  display: flex;
  gap: 8px;
  justify-content: center;
  flex-wrap: wrap;
}

/* ---------- 3-step create flow ---------- */
.ag-steps {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 2px 0 16px;
  padding: 0;
  list-style: none;
}
.ag-step {
  display: flex;
  align-items: center;
  gap: 7px;
  font-family: var(--ag-mono);
  font-size: 9px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--ag-ink-3);
  white-space: nowrap;
}
.ag-step-num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 19px;
  height: 19px;
  border-radius: 50%;
  border: 1px solid var(--ag-line);
  font-size: 9px;
  font-weight: 700;
  color: var(--ag-ink-3);
}
.ag-step.is-current {
  color: var(--ag-ice-deep);
}
.ag-step.is-current .ag-step-num {
  border-color: rgba(14, 165, 233, 0.6);
  background: var(--frost-ice-wash-2);
  color: var(--ag-ice-deep);
}
.ag-step.is-done .ag-step-num {
  border-color: rgba(14, 165, 233, 0.4);
  color: var(--ag-ice-deep);
}
.ag-step-rule {
  flex: 1 1 auto;
  height: 1px;
  min-width: 12px;
  background: var(--ag-line);
}

/* ---------- dialogs ---------- */
.ag-page .modal-backdrop {
  background: rgba(15, 23, 42, 0.34);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
}
.ag-page .modal {
  border-radius: 14px;
}

/* ---------- mobile: the table becomes stacked rows ---------- */
@media (max-width: 760px) {
  .ag-page .ag-head {
    align-items: flex-start;
  }
  .ag-fleet {
    gap: 14px;
    padding: 12px 14px;
  }
  .ag-dial {
    width: 72px;
    height: 72px;
  }
  .ag-dial-num {
    font-size: 17px;
  }
  .ag-readout {
    padding: 0 12px;
  }
  .ag-readout-v {
    font-size: 14px;
  }
  .ag-thead {
    display: none;
  }
  .ag-row {
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      "agent activity"
      "access access"
      "actions actions";
    gap: 10px 12px;
    padding: 14px;
  }
  .ag-agent {
    grid-area: agent;
  }
  .ag-activity {
    grid-area: activity;
    justify-self: end;
  }
  .ag-access {
    grid-area: access;
    flex-wrap: wrap;
    gap: 6px;
  }
  .ag-scope-box {
    width: 30px;
    height: 30px;
  }
  .ag-actions {
    grid-area: actions;
    justify-content: flex-start;
  }
  /* thumb-sized controls once the pointer is a thumb */
  .ag-btn {
    min-height: 44px;
    padding: 0 14px;
  }
  .ag-toggle {
    min-height: 44px;
  }
  /* the rename pencil is always visible here: there is no hover on touch */
  .ag-rename-btn {
    width: 44px;
    height: 44px;
    opacity: 1;
  }
  .ag-rename-btn svg {
    width: 15px;
    height: 15px;
  }
  .ag-rename .mini {
    height: 44px;
    padding: 0 14px;
  }
  .ag-rename input {
    flex: 1 1 150px;
    min-width: 120px;
  }
  .ag-editor {
    padding: 14px;
  }
}
`;

function modeOf(scope: ScopeFlags | undefined): ScopeMode {
  if (!scope) return "none";
  if (scope.canWrite) return "write";
  if (scope.canRead) return "read";
  return "none";
}

function cycleMode(mode: ScopeMode): ScopeMode {
  return mode === "none" ? "read" : mode === "read" ? "write" : "none";
}

function flagsFromMode(section: Section, mode: ScopeMode): ScopeFlags {
  return { section, canRead: mode === "read" || mode === "write", canWrite: mode === "write" };
}

/** Draft scope map with every section off, derived from SECTIONS. */
function emptyDraftScopes(): Record<Section, ScopeMode> {
  const out = {} as Record<Section, ScopeMode>;
  for (const section of SECTIONS) out[section] = "none";
  return out;
}

const MONTHS_SHORT = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/**
 * Compact activity stamp. Suspicious input (null, unparseable, clock skew into
 * the future) collapses to "never"/"just now" rather than a negative age.
 */
export function relativeTime(iso: string | null): string {
  if (!iso) return "never";
  const at = new Date(iso).getTime();
  if (!Number.isFinite(at)) return "never";
  const ms = Date.now() - at;
  if (ms < 60_000) return "just now";
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day === 1) return "yesterday";
  if (day < 7) return `${day}d ago`;
  const d = new Date(at);
  return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}`;
}

/**
 * Boundary guard for every agent that enters state. The list endpoint always
 * sends `scopes`, but the create/activate responses are built from
 * `publicAgent()` and can arrive without one — and the roster renders
 * `agent.scopes`, so a missing array is a hard crash. Normalise here instead
 * of trusting each call site.
 */
function withScopes(agent: Agent): Agent {
  return Array.isArray(agent.scopes) ? agent : { ...agent, scopes: [] };
}

/* ---------------------------------------------------------------------------
   Glyphs. One stroke icon per section, so a grant reads by shape as well as by
   tint. No letters, no emoji, no per-section colour.
   ------------------------------------------------------------------------- */
const SECTION_ICONS: Record<Section, { d: string[]; dot?: [number, number, number] }> = {
  // columns of a board
  kanban: { d: ["M4 4v16", "M9.5 4v11", "M15 4v16", "M20 4v8"] },
  // page with a folded corner
  docs: { d: ["M6 3h7l5 5v13H6z", "M13 3v5h5", "M9 13h6", "M9 16.5h4"] },
  // lock
  vault: { d: ["M5 11h14v9H5z", "M8.5 11V8a3.5 3.5 0 0 1 7 0v3"], dot: [12, 15.5, 1.4] },
  // shield
  admin: { d: ["M12 3l7 3v6c0 4.2-2.9 7.4-7 9-4.1-1.6-7-4.8-7-9V6z", "M9 12l2 2 4-4"] },
  // calendar
  calendar: { d: ["M4 7h16v13H4z", "M4 11h16", "M8.5 4v3", "M15.5 4v3"] },
};

/**
 * Narrow a grant's section to the ones this registry offers. The retired
 * `comms` grant still arrives on `agent.scopes`; it is never editable here and
 * never drawn, only carried through unchanged when the other scopes are saved.
 */
const isOfferedSection = (section: Section | "comms"): section is Section =>
  (SECTIONS as readonly string[]).includes(section);

function ScopeIcon({ section, mode }: { section: Section; mode: ScopeMode }) {
  const icon = SECTION_ICONS[section];
  const wording =
    mode === "write" ? "read and write" : mode === "read" ? "read only" : "no access";
  return (
    <span
      className={`ag-scope-box is-${mode}`}
      title={`${SECTION_LABEL[section]}: ${wording}`}
      aria-label={`${SECTION_LABEL[section]}: ${wording}`}
      role="img"
    >
      <svg
        viewBox="0 0 24 24"
        width="14"
        height="14"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {icon.dot ? (
          <circle
            cx={icon.dot[0]}
            cy={icon.dot[1]}
            r={icon.dot[2]}
            fill="currentColor"
            stroke="none"
          />
        ) : null}
        {icon.d.map((d) => (
          <path key={d} d={d} />
        ))}
      </svg>
    </span>
  );
}

/** Agent as a body: a core with one orbit arcing past a satellite. */
function AgentGlyph({ active }: { active: boolean }) {
  return (
    <svg
      className={`ag-glyph${active ? "" : " off"}`}
      viewBox="0 0 24 24"
      width="22"
      height="22"
      aria-hidden="true"
    >
      <circle className="ag-glyph-core" cx="12" cy="12" r="3.1" />
      <ellipse
        className="ag-glyph-orbit"
        cx="12"
        cy="12"
        rx="9.4"
        ry="4.1"
        transform="rotate(-26 12 12)"
      />
      <circle className="ag-glyph-dot" cx="19.2" cy="8.3" r="1.5" />
    </svg>
  );
}

/** Centre-out fleet read: active agents ride the outer ring, revoked sit inside. */
function FleetDial({ agents }: { agents: Agent[] }) {
  const active = agents.filter((a) => a.active);
  const revoked = agents.filter((a) => !a.active);
  const shown = active.slice(0, 12);
  const shownOff = revoked.slice(0, 12);
  const pos = (radius: number, index: number, total: number) => {
    const deg = -90 + (360 / Math.max(total, 1)) * index;
    const rad = (deg * Math.PI) / 180;
    return { cx: 50 + radius * Math.cos(rad), cy: 50 + radius * Math.sin(rad) };
  };
  return (
    <section className="ag-dial" aria-label={`${active.length} of ${agents.length} agents active`}>
      <svg viewBox="0 0 100 100" className="ag-dial-svg" aria-hidden="true">
        <circle className="ag-ring" cx="50" cy="50" r="44" />
        <circle className="ag-ring dim" cx="50" cy="50" r="32" />
        {shown.map((agent, i) => {
          const p = pos(44, i, shown.length);
          return <circle key={agent.id} className="ag-sat" cx={p.cx} cy={p.cy} r="2.7" />;
        })}
        {shownOff.map((agent, i) => {
          const p = pos(32, i, shownOff.length);
          return <circle key={agent.id} className="ag-sat off" cx={p.cx} cy={p.cy} r="2" />;
        })}
      </svg>
      <div className="ag-dial-core">
        <span className="ag-dial-num">{active.length}</span>
        <span className="ag-dial-k">active</span>
      </div>
    </section>
  );
}

export function AgentsPage() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  /** create flow: step 1 name, step 2 access, step 3 connect (the MCP panel) */
  const [createOpen, setCreateOpen] = useState(false);
  const [createStep, setCreateStep] = useState<1 | 2>(1);
  const [newName, setNewName] = useState("");
  const [createScopes, setCreateScopes] = useState<Record<Section, ScopeMode>>(
    () => emptyDraftScopes()
  );
  /** connection kit surface: an existing agent (token null) or a fresh one */
  const [mcpTarget, setMcpTarget] = useState<{
    agent: Agent | null;
    token: string | null;
  } | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<Agent | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Agent | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftScopes, setDraftScopes] = useState<Record<Section, ScopeMode>>(
    // Derived from SECTIONS so a new section needs no edit here.
    () => emptyDraftScopes()
  );
  const [busy, setBusy] = useState(false);
  /** revoked agent whose re-activate request is in flight */
  const [activatingId, setActivatingId] = useState<string | null>(null);
  /**
   * Vault access for the agent whose scope editor is open: the tags granted to
   * it (draft + last saved), every tag currently used in the vault as the
   * picker vocabulary, and its own inline error line.
   */
  const [grantTags, setGrantTags] = useState<string[]>([]);
  const [savedGrants, setSavedGrants] = useState<string[]>([]);
  /**
   * `tags` — access is the allowlist below. `all` — the allowlist is ignored and
   * every credential is readable, including ones saved tomorrow. Switching back
   * restores the previous selection because the server keeps the rows underneath.
   */
  const [grantAccess, setGrantAccess] = useState<"tags" | "all">("tags");
  const [savedAccess, setSavedAccess] = useState<"tags" | "all">("tags");
  const [vaultTags, setVaultTags] = useState<string[]>([]);
  const [grantsLoading, setGrantsLoading] = useState(false);
  const [grantsSaving, setGrantsSaving] = useState(false);
  const [grantsError, setGrantsError] = useState<string | null>(null);
  /**
   * Inline registry rename: one row at a time. The draft and any name_taken
   * reason live here so a failed save never loses what was typed.
   */
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api<{ agents: Agent[] }>("/api/user/agents");
      setAgents(res.agents.map(withScopes));
      // The shell rail polls every 60s; announce the fresh list so the rail's
      // ACTIVE/REVOKED words and its count chip flip the moment the page does,
      // instead of a minute later (or after a reload) on create/revoke/delete.
      window.dispatchEvent(new Event("crescent:agents-changed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load agents.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function openCreate() {
    setCreateStep(1);
    setNewName("");
    setCreateScopes(emptyDraftScopes());
    setCreateOpen(true);
  }

  function closeCreate() {
    setCreateOpen(false);
    setCreateStep(1);
  }

  /**
   * Step 2 submit: create the agent, apply the step-2 grants, then hand the
   * one-time token to the connection kit (step 3). The create response comes
   * from `publicAgent()`, so it is normalised and never dropped into the list
   * directly; the refetch is what guarantees a row with a real `scopes` array.
   */
  async function createAgent() {
    if (!newName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ agent: Agent; token: string }>("/api/user/agents", {
        method: "POST",
        body: JSON.stringify({ name: newName.trim() }),
      });
      const created = withScopes(res.agent);
      if (SECTIONS.some((section) => createScopes[section] !== "none")) {
        try {
          await api(`/api/user/agents/${created.id}/scopes`, {
            method: "PUT",
            body: JSON.stringify({
              scopes: SECTIONS.map((section) => flagsFromMode(section, createScopes[section])),
            }),
          });
        } catch (err) {
          // The agent exists regardless. Say what actually happened rather than
          // reporting a clean create, or losing the token behind an error.
          setError(
            err instanceof Error
              ? `Agent created, but its access grants failed: ${err.message}`
              : "Agent created, but its access grants failed."
          );
        }
      }
      closeCreate();
      setMcpTarget({ agent: created, token: res.token });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create agent.");
    } finally {
      setBusy(false);
    }
  }

  function startRename(agent: Agent) {
    setRenamingId(agent.id);
    setRenameDraft(agent.name);
    setRenameError(null);
  }

  function cancelRename() {
    setRenamingId(null);
    setRenameError(null);
  }

  /**
   * PATCH the name, then patch local state in place: the row and an open
   * connect header both read from state here, so no refetch (and no reload) is
   * needed to keep them in step. A `name_taken` 409 throws with the server's
   * message; the callers keep the draft and show it inline. The token and its
   * id-based file are untouched server-side, so nothing else changes here.
   */
  async function renameAgent(id: string, name: string): Promise<void> {
    const res = await api<{ agent: Agent }>(`/api/user/agents/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    });
    const updated = withScopes(res.agent);
    setAgents((list) => list.map((a) => (a.id === id ? { ...a, name: updated.name } : a)));
    setMcpTarget((prev) =>
      prev?.agent && prev.agent.id === id
        ? { ...prev, agent: { ...prev.agent, name: updated.name } }
        : prev
    );
    // Same announcement load() and the activate path make, so the shell rail's
    // cached view of the fleet flips with the row instead of a poll later.
    window.dispatchEvent(new Event("crescent:agents-changed"));
  }

  async function commitRename(id: string) {
    const name = renameDraft.trim();
    if (!name || renameBusy) return;
    setRenameBusy(true);
    setRenameError(null);
    try {
      await renameAgent(id, name);
      cancelRename();
    } catch (err) {
      // Keep the draft and the editor open: a name collision is fixed by
      // editing, not by closing.
      setRenameError(err instanceof Error ? err.message : "Failed to rename agent.");
    } finally {
      setRenameBusy(false);
    }
  }

  /** Connect-header rename path: same route, same state patch as the row. */
  async function renameMcpAgent(name: string): Promise<void> {
    if (!mcpTarget?.agent) return;
    await renameAgent(mcpTarget.agent.id, name);
  }

  async function revokeAgent() {
    if (!revokeTarget) return;
    setBusy(true);
    try {
      await api(`/api/user/agents/${revokeTarget.id}`, { method: "DELETE" });
      setRevokeTarget(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revoke agent.");
    } finally {
      setBusy(false);
    }
  }

  /**
   * Re-activate a revoked agent. The server keeps the row (and its token hash)
   * and simply flips the status back on, so the returned agent is authoritative
   * — but only about the fields `publicAgent()` exposes: it carries no
   * `scopes`. Merge it over the row the list gave us instead of replacing it,
   * otherwise the scope glyphs go blank and the row dies on `agent.scopes`.
   */
  async function activateAgent(agent: Agent) {
    setActivatingId(agent.id);
    setError(null);
    try {
      const res = await api<{ agent?: Partial<Agent>; activated: boolean }>(
        `/api/user/agents/${agent.id}/activate`,
        { method: "POST" },
      );
      const fresh: Partial<Agent> = res && res.agent ? res.agent : {};
      const updated: Agent = withScopes({
        ...agent,
        ...fresh,
        active: fresh.active ?? true,
      });
      setAgents((list) => list.map((a) => (a.id === agent.id ? updated : a)));
      window.dispatchEvent(new Event("crescent:agents-changed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to re-activate agent.");
    } finally {
      setActivatingId(null);
    }
  }

  /** Hard delete of a revoked agent. Activity rows survive with the actor cleared. */
  async function deleteAgent() {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await api<{ deleted: boolean }>(`/api/user/agents/${deleteTarget.id}?purge=true`, {
        method: "DELETE",
      });
      setDeleteTarget(null);
      await load();
    } catch (err) {
      // 404 means the agent is already gone — refresh so the list matches the server.
      if (err instanceof ApiError && err.status === 404) {
        setDeleteTarget(null);
        await load();
        return;
      }
      setError(err instanceof Error ? err.message : "Failed to delete agent.");
    } finally {
      setBusy(false);
    }
  }

  function openScopeEditor(agent: Agent) {
    const next = { ...draftScopes };
    for (const section of SECTIONS) next[section] = "none";
    // A retired `comms` grant is deliberately not loaded into the draft: the
    // picker no longer offers it, and saveScopes carries it through unchanged.
    for (const s of agent.scopes) if (isOfferedSection(s.section)) next[s.section] = modeOf(s);
    setDraftScopes(next);
    setEditingId(agent.id);
    // clear the previous agent's grants before the new ones land
    setGrantTags([]);
    setSavedGrants([]);
    setGrantAccess("tags");
    setSavedAccess("tags");
    setGrantsError(null);
    void loadVaultAccess(agent.id);
  }

  function closeScopeEditor() {
    setEditingId(null);
    setGrantTags([]);
    setSavedGrants([]);
    setGrantAccess("tags");
    setSavedAccess("tags");
    setGrantsError(null);
  }

  /** Current grants for an agent plus the tag vocabulary in use across the vault. */
  async function loadVaultAccess(agentId: string) {
    setGrantsLoading(true);
    setGrantsError(null);
    try {
      const [grants, vault] = await Promise.all([
        api<{ tags: string[]; access?: "tags" | "all" }>(
          `/api/user/agents/${agentId}/vault-grants`
        ),
        api<{ items: Array<{ tags?: string[] }> }>("/api/user/vault"),
      ]);
      const granted = Array.isArray(grants.tags) ? grants.tags : [];
      const access = grants.access === "all" ? "all" : "tags";
      setGrantTags(granted);
      setSavedGrants(granted);
      setGrantAccess(access);
      setSavedAccess(access);
      const seen = new Set<string>();
      for (const item of vault.items ?? []) {
        for (const tag of item.tags ?? []) if (tag) seen.add(tag);
      }
      setVaultTags([...seen].sort((a, b) => a.localeCompare(b)));
    } catch (err) {
      setGrantsError(err instanceof Error ? err.message : "Failed to load vault access.");
    } finally {
      setGrantsLoading(false);
    }
  }

  /** PUT replaces the whole grant set, so an empty list means full revocation. */
  async function saveGrants() {
    if (!editingId) return;
    setGrantsSaving(true);
    setGrantsError(null);
    try {
      const res = await api<{ tags: string[]; access?: "tags" | "all" }>(
        `/api/user/agents/${editingId}/vault-grants`,
        {
          method: "PUT",
          body: JSON.stringify({ tags: grantTags, access: grantAccess }),
        }
      );
      const next = Array.isArray(res.tags) ? res.tags : grantTags;
      const nextAccess = res.access === "all" ? "all" : "tags";
      setGrantTags(next);
      setSavedGrants(next);
      setGrantAccess(nextAccess);
      setSavedAccess(nextAccess);
    } catch (err) {
      setGrantsError(err instanceof Error ? err.message : "Failed to save vault access.");
    } finally {
      setGrantsSaving(false);
    }
  }

  /**
   * PUT replaces the whole grant set (the server deletes, then re-inserts), so
   * the payload must name every section the row already holds — including the
   * retired `comms` this picker no longer offers — or editing five scopes would
   * silently revoke a sixth the token still uses for agent → owner
   * notifications. Carried entries pass through verbatim.
   */
  async function saveScopes() {
    if (!editingId) return;
    setBusy(true);
    setError(null);
    try {
      const current = agents.find((a) => a.id === editingId)?.scopes ?? [];
      const payload = {
        scopes: [
          ...SECTIONS.map((section) => flagsFromMode(section, draftScopes[section])),
          ...current.filter((s) => !isOfferedSection(s.section)),
        ],
      };
      await api(`/api/user/agents/${editingId}/scopes`, {
        method: "PUT",
        body: JSON.stringify(payload),
      });
      closeScopeEditor();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save scopes.");
    } finally {
      setBusy(false);
    }
  }

  const activeCount = agents.filter((a) => a.active).length;

  /**
   * Picker choices: the untagged grant first — it is the only way to reach a
   * credential saved without tags — then vault tags in use, then anything
   * already granted. The empty id IS the untagged marker the server stores.
   */
  const grantOptions: SelectSheetOption[] = (() => {
    const seen = new Set<string>();
    for (const tag of vaultTags) if (tag) seen.add(tag);
    for (const tag of grantTags) if (tag) seen.add(tag);
    const named: SelectSheetOption[] = [...seen]
      .sort((a, b) => a.localeCompare(b))
      .map((tag) => ({ id: tag, label: tag }));
    return [{ id: "", label: "Untagged" }, ...named];
  })();
  const accessIsAll = grantAccess === "all";
  const grantsDirty =
    grantAccess !== savedAccess ||
    grantTags.length !== savedGrants.length ||
    grantTags.some((tag) => !savedGrants.includes(tag));

  /** The scope toggle grid, shared by the create flow (step 2) and the editor. */
  function renderScopeToggles(
    values: Record<Section, ScopeMode>,
    setValues: (next: Record<Section, ScopeMode>) => void
  ) {
    return (
      <div className="ag-toggles">
        {SECTIONS.map((section) => (
          <button
            key={section}
            type="button"
            className={`ag-toggle ${values[section]}`}
            onClick={() => setValues({ ...values, [section]: cycleMode(values[section]) })}
            aria-label={`${SECTION_LABEL[section]}: ${
              values[section] === "write"
                ? "read and write"
                : values[section] === "read"
                  ? "read only"
                  : "no access"
            }. Activate to change.`}
          >
            <span className="ag-toggle-section">{SECTION_LABEL[section]}</span>
            <span className="ag-toggle-value">
              {values[section] === "write" ? "read+write" : values[section]}
            </span>
          </button>
        ))}
      </div>
    );
  }

  return (
    <div className="fc-page ag-page">
      <style>{AGENTS_CSS}</style>

      <header className="fc-head ag-head">
        <div className="ag-head-main">
          <h1 className="fc-title">Agents</h1>
          <span className="fc-subtitle">Bearer tokens, scoped per section</span>
        </div>
        <div className="ag-head-actions">
          <button className="ag-btn ag-btn-primary" onClick={openCreate}>
            New agent
          </button>
        </div>
      </header>

      <div className="fc-body ag-body">
        {error && <p className="error-text">{error}</p>}
        {loading ? (
          <p className="muted">Loading agents…</p>
        ) : agents.length === 0 ? (
          <section className="fc-panel ag-empty">
            <div className="ag-empty-body">
              <span className="ag-empty-glyph" aria-hidden="true">
                <svg
                  viewBox="0 0 24 24"
                  width="38"
                  height="38"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="3" />
                  <ellipse cx="12" cy="12" rx="10" ry="4.4" transform="rotate(-26 12 12)" />
                  <circle cx="20.2" cy="8" r="1.4" fill="currentColor" stroke="none" />
                </svg>
              </span>
              <h2>No agents yet</h2>
              <p>
                Agents authenticate with a bearer token and only see the sections you grant them.
              </p>
              <div className="ag-empty-actions">
                <button className="ag-btn ag-btn-primary" onClick={openCreate}>
                  New agent
                </button>
                <button
                  className="ag-btn ag-btn-ghost"
                  onClick={() => setMcpTarget({ agent: null, token: null })}
                >
                  Connection kit
                </button>
              </div>
            </div>
          </section>
        ) : (
          <>
            <section className="ag-fleet">
              <FleetDial agents={agents} />
              <div className="ag-fleet-readouts">
                <div className="ag-readout">
                  <span className="ag-readout-k">Agents</span>
                  <span className="ag-readout-v">{agents.length}</span>
                </div>
                <div className="ag-readout">
                  <span className="ag-readout-k">Active</span>
                  <span className="ag-readout-v">{activeCount}</span>
                </div>
                <div className="ag-readout">
                  <span className="ag-readout-k">Revoked</span>
                  <span className="ag-readout-v">{agents.length - activeCount}</span>
                </div>
              </div>
            </section>

            <div className="ag-table" role="table" aria-label="Agent connections">
              <div className="ag-thead" role="row">
                <span role="columnheader">Agent</span>
                <span role="columnheader">Access</span>
                <span role="columnheader">Last activity</span>
                <span role="columnheader" className="ag-th-right">
                  Actions
                </span>
              </div>

              {agents.map((agent) => (
                <Fragment key={agent.id}>
                  <div className="ag-row" role="row">
                    <div className="ag-agent" role="cell">
                      <AgentGlyph active={agent.active} />
                      <div className="ag-idwrap">
                        {renamingId === agent.id ? (
                          <div className="ag-rename">
                            <input
                              value={renameDraft}
                              aria-label="Agent name"
                              maxLength={100}
                              autoFocus
                              onChange={(e) => {
                                setRenameDraft(e.target.value);
                                setRenameError(null);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  void commitRename(agent.id);
                                } else if (e.key === "Escape") {
                                  e.preventDefault();
                                  cancelRename();
                                }
                              }}
                            />
                            <button
                              className="mini primary"
                              onClick={() => void commitRename(agent.id)}
                              disabled={renameBusy || !renameDraft.trim()}
                            >
                              {renameBusy ? "Saving" : "Save"}
                            </button>
                            <button
                              className="mini"
                              onClick={cancelRename}
                              disabled={renameBusy}
                            >
                              Esc
                            </button>
                            {renameError && (
                              <span className="ag-rename-error" role="alert">
                                {renameError}
                              </span>
                            )}
                          </div>
                        ) : (
                          <div className="ag-idline">
                            <span className="ag-name">{agent.name}</span>
                            <button
                              className="ag-rename-btn"
                              aria-label={`Rename ${agent.name}`}
                              onClick={() => startRename(agent)}
                            >
                              <svg viewBox="0 0 16 16" aria-hidden="true">
                                <path d="M11.2 2.8l2 2L6 12H4v-2z" />
                                <path d="M2.5 14h11" />
                              </svg>
                            </button>
                          </div>
                        )}
                        <span className="ag-id">{agent.id.slice(0, 8)}</span>
                      </div>
                    </div>

                    <div className="ag-access" role="cell">
                      {SECTIONS.map((section) => (
                        <ScopeIcon
                          key={section}
                          section={section}
                          mode={modeOf(agent.scopes.find((s) => s.section === section))}
                        />
                      ))}
                    </div>

                    <div className="ag-activity" role="cell">
                      {agent.active ? (
                        <>
                          <span className="ag-led" aria-hidden="true" />
                          <span className="ag-stamp">{relativeTime(agent.lastSeenAt)}</span>
                        </>
                      ) : (
                        <span className="ag-revoked">
                          <span className="ag-revoked-dot" aria-hidden="true" />
                          revoked
                        </span>
                      )}
                    </div>

                    <div className="ag-actions" role="cell">
                      <button
                        className="ag-btn"
                        onClick={() => openScopeEditor(agent)}
                        aria-expanded={editingId === agent.id}
                      >
                        Scopes
                      </button>
                      {agent.active && (
                        <button
                          className="ag-btn ag-btn-ghost"
                          onClick={() => setMcpTarget({ agent, token: null })}
                        >
                          Connect
                        </button>
                      )}
                      {agent.active && (
                        <button
                          className="ag-btn ag-btn-danger"
                          onClick={() => setRevokeTarget(agent)}
                        >
                          Revoke
                        </button>
                      )}
                      {!agent.active && (
                        <button
                          className="ag-btn ag-btn-ghost"
                          onClick={() => void activateAgent(agent)}
                          disabled={activatingId === agent.id}
                        >
                          {activatingId === agent.id ? "Working" : "Re-activate"}
                        </button>
                      )}
                      {!agent.active && (
                        <button
                          className="ag-btn ag-btn-danger"
                          onClick={() => setDeleteTarget(agent)}
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </div>

                  {editingId === agent.id && (
                    <div className="ag-editor">
                      <p className="ag-editor-hint">
                        Click a section to cycle: none, read, read+write
                      </p>
                      {renderScopeToggles(draftScopes, setDraftScopes)}

                      <div className="ag-vault">
                        <div className="ag-vault-head">
                          <span className="ag-vault-k">Vault access</span>
                          {draftScopes.vault !== "none" && !grantsLoading && (
                            <span className="ag-vault-count">
                              {accessIsAll
                                ? "all credentials"
                                : grantTags.length === 0
                                  ? "no tags granted"
                                  : `${grantTags.length} tag${grantTags.length === 1 ? "" : "s"} granted`}
                            </span>
                          )}
                        </div>

                        {draftScopes.vault === "none" ? (
                          <p className="ag-vault-note">Enable Vault read scope first.</p>
                        ) : grantsLoading ? (
                          <p className="ag-vault-note">Loading vault access…</p>
                        ) : (
                          <>
                            <div className={`ag-vault-all${accessIsAll ? " is-on" : ""}`}>
                              <button
                                type="button"
                                role="switch"
                                aria-checked={accessIsAll}
                                aria-label={`All passwords: ${accessIsAll ? "on" : "off"}. Ignore tags and read every credential.`}
                                className={`ag-sw${accessIsAll ? " is-on" : ""}`}
                                onClick={() => setGrantAccess(accessIsAll ? "tags" : "all")}
                                disabled={grantsSaving}
                              >
                                <i />
                              </button>
                              <span className="ag-vault-all-text">
                                <span className="ag-vault-all-t">All passwords</span>
                                <span className="ag-vault-all-s">
                                  {accessIsAll
                                    ? "On. Reads every credential, including any added later — no tag needed."
                                    : "Off. Reads only the tags granted below."}
                                </span>
                              </span>
                            </div>

                            <SelectSheet
                              mode="multi"
                              creatable
                              clearable
                              value={grantTags}
                              onChange={setGrantTags}
                              options={grantOptions}
                              placeholder={
                                accessIsAll ? "Ignored — all passwords" : "No tags granted"
                              }
                              aria-label="Vault credential tags"
                              disabled={grantsSaving || accessIsAll}
                            />
                            <p className="ag-vault-note">
                              {accessIsAll
                                ? "Tags are kept but not applied while All passwords is on."
                                : "Agents can only read credentials whose tags they are granted."}
                            </p>
                            {grantTags.length > 0 ? (
                              <div className="ag-vault-chips">
                                {grantTags.map((tag) => (
                                  <span
                                    key={tag || "untagged"}
                                    className="ag-vault-chip"
                                    title={tag || "Untagged"}
                                  >
                                    {tag || "Untagged"}
                                  </span>
                                ))}
                              </div>
                            ) : accessIsAll ? null : (
                              <p className="ag-vault-none">
                                No tags granted, so this agent cannot read any credential yet.
                              </p>
                            )}
                            <div className="ag-vault-actions">
                              <button
                                className="ag-btn"
                                onClick={() => void saveGrants()}
                                disabled={grantsSaving || !grantsDirty}
                              >
                                {grantsSaving ? "Saving…" : "Save access"}
                              </button>
                            </div>
                          </>
                        )}

                        {grantsError && <p className="ag-vault-err">{grantsError}</p>}
                      </div>

                      <div className="ag-editor-actions">
                        <button
                          className="ag-btn ag-btn-ghost"
                          onClick={closeScopeEditor}
                          disabled={busy}
                        >
                          Cancel
                        </button>
                        <button
                          className="ag-btn ag-btn-primary"
                          onClick={() => void saveScopes()}
                          disabled={busy}
                        >
                          Save scopes
                        </button>
                      </div>
                    </div>
                  )}
                </Fragment>
              ))}
            </div>
          </>
        )}
      </div>

      {createOpen && (
        <Modal title="New agent" onClose={closeCreate} wide>
          <ol className="ag-steps" aria-label="Setup steps">
            <li className={`ag-step${createStep === 1 ? " is-current" : " is-done"}`}>
              <span className="ag-step-num">1</span> Name
            </li>
            <span className="ag-step-rule" aria-hidden="true" />
            <li className={`ag-step${createStep === 2 ? " is-current" : ""}`}>
              <span className="ag-step-num">2</span> Access
            </li>
            <span className="ag-step-rule" aria-hidden="true" />
            <li className="ag-step">
              <span className="ag-step-num">3</span> Connect
            </li>
          </ol>

          {createStep === 1 ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (newName.trim()) setCreateStep(2);
              }}
            >
              <label className="field">
                <span>Name</span>
                <input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="worker-1"
                  autoFocus
                  required
                  maxLength={100}
                />
              </label>
              <p className="hint">
                Name the agent after the job it does, for example inbox-triage or board-sync. Its
                bearer token is issued at the end, once.
              </p>
              <div className="modal-actions">
                <button type="button" className="ag-btn ag-btn-ghost" onClick={closeCreate}>
                  Cancel
                </button>
                <button type="submit" className="ag-btn ag-btn-primary" disabled={!newName.trim()}>
                  Continue
                </button>
              </div>
            </form>
          ) : (
            <div>
              <p className="hint">
                Grant only what this agent needs. Every section starts at no access, and you can
                change this later from the agent&apos;s Scopes panel.
              </p>
              {renderScopeToggles(createScopes, setCreateScopes)}
              <div className="modal-actions">
                <button
                  type="button"
                  className="ag-btn ag-btn-ghost"
                  onClick={() => setCreateStep(1)}
                  disabled={busy}
                >
                  Back
                </button>
                <button
                  type="button"
                  className="ag-btn ag-btn-primary"
                  onClick={() => void createAgent()}
                  disabled={busy || !newName.trim()}
                >
                  {busy ? "Creating…" : "Create agent"}
                </button>
              </div>
            </div>
          )}
        </Modal>
      )}

      {mcpTarget && (
        <AgentMcpPanel
          agent={mcpTarget.agent}
          token={mcpTarget.token}
          onClose={() => setMcpTarget(null)}
          onCreateAgent={() => {
            setMcpTarget(null);
            openCreate();
          }}
          onRename={mcpTarget.agent ? renameMcpAgent : undefined}
        />
      )}

      {revokeTarget && (
        <ConfirmDialog
          title="Revoke agent"
          message={`Revoke "${revokeTarget.name}"? Its token stops working immediately. Cards already assigned stay assigned.`}
          confirmLabel="Revoke"
          onConfirm={() => void revokeAgent()}
          onCancel={() => setRevokeTarget(null)}
        />
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Delete agent"
          message={`Permanently delete "${deleteTarget.name}"? This removes the agent, its scopes and its assignment for good. Activity history stays, but the agent is cleared from those rows.`}
          confirmLabel="Delete"
          onConfirm={() => void deleteAgent()}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
