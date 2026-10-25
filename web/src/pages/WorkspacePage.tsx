import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ConfirmDialog } from "../components/ConfirmDialog";
import {
  buildTree,
  countDescendants,
  flattenTree,
  useTree,
  type PageBlock,
  type PageNode,
  type TaskLink,
  type TreeEntry,
} from "../components/PageTree";
import type { LaneAtomic } from "../types";

/* ------------------------------------------------------------------ styles
   Frost Console workspace. Everything is namespaced `fc-ws-*` and resolves
   against the global --frost-* tokens in index.css — this page never
   redefines a palette, it only arranges the tokens.

   Layout contract:
     .fc-page           page frame (padding + column gap) from shell.css
     .fc-head           title, mono page-path chip, actions right
     .fc-body           two-pane flush grid: 240px rail | editor column
     .fc-ws-paper       the editor sheet — a bright glacier page
   -------------------------------------------------------------------------- */

const PAGE_CSS = `
.fc-ws {
  color: var(--frost-ink);
  /* frost veil: soften the wall behind the workspace so panels read as glacial glass */
  background: linear-gradient(180deg, rgba(248, 250, 252, 0.58), rgba(238, 242, 247, 0.46));
  backdrop-filter: blur(10px) saturate(115%);
  -webkit-backdrop-filter: blur(10px) saturate(115%);
  border-radius: 16px;
}

.fc-ws :where(button, input, textarea):focus-visible {
  outline: 2px solid var(--frost-ice);
  outline-offset: 1px;
  border-radius: 8px;
}

/* ---------- head ---------- */

.fc-ws-head { align-items: center; }

.fc-ws-head-main {
  display: flex;
  align-items: baseline;
  gap: 12px;
  min-width: 0;
  flex-wrap: wrap;
}

.fc-ws-sub {
  font-size: 12.5px;
  color: var(--frost-steel);
  white-space: nowrap;
}

/* mono page-path chip */
.fc-ws-path {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 46vw;
  padding: 4px 11px;
  border: 1px solid var(--frost-hair);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.66);
  font-family: var(--frost-mono);
  font-size: 10.5px;
  letter-spacing: 0.05em;
  color: var(--frost-ink-3);
  white-space: nowrap;
  overflow: hidden;
}
.fc-ws-path-item { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
.fc-ws-path-sep { color: var(--frost-hair-strong); }
.fc-ws-path-cur {
  color: var(--frost-ice-deep);
  font-weight: 600;
  max-width: 22ch;
  overflow: hidden;
  text-overflow: ellipsis;
}
.fc-ws-path.is-empty { color: var(--frost-ink-3); }

/* ---------- actions ---------- */

.fc-ws-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
}

.fc-ws-save {
  font-family: var(--frost-mono);
  font-size: 10px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
  min-width: 54px;
  text-align: right;
  transition: color 0.3s ease;
}
.fc-ws-save.on { color: var(--frost-teal); }

/* the shell's ".dashboard .btn" is the loudest rule in town — the workspace
   buttons answer it with the same specificity, declared later */
.fc-ws .fc-ws-new {
  width: auto;
  min-height: 34px;
  padding: 0 15px;
  border-radius: 10px;
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: 0.01em;
}

/* page menu */
.fc-ws-menu { position: relative; }
.fc-ws-menu-btn {
  width: 32px;
  height: 32px;
  border: 1px solid var(--frost-hair);
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.72);
  color: var(--frost-ink-2);
  cursor: pointer;
  font: inherit;
  font-size: 15px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: color 0.14s ease, border-color 0.14s ease, background 0.14s ease;
}
.fc-ws-menu-btn:hover {
  color: var(--frost-ice-deep);
  border-color: rgba(14, 165, 233, 0.38);
  background: var(--frost-ice-wash);
}
.fc-ws-menu-pop {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 30;
  min-width: 186px;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  border: 1px solid var(--frost-hair);
  border-radius: 12px;
  background: rgba(251, 253, 255, 0.96);
  box-shadow: var(--frost-shadow-lift);
  backdrop-filter: blur(14px) saturate(118%);
  -webkit-backdrop-filter: blur(14px) saturate(118%);
}
.fc-ws-menu-item {
  appearance: none;
  text-align: left;
  border: 0;
  background: transparent;
  border-radius: 8px;
  padding: 8px 10px;
  font: inherit;
  font-size: 12.5px;
  color: var(--frost-ink-2);
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease;
}
.fc-ws-menu-item:hover:not(:disabled) { background: var(--frost-ice-wash); color: var(--frost-ice-deep); }
.fc-ws-menu-item:disabled { opacity: 0.42; cursor: default; }
.fc-ws-menu-item.danger { color: #b91c1c; }
.fc-ws-menu-item.danger:hover:not(:disabled) { background: var(--frost-rose-wash); color: #b91c1c; }
.fc-ws-menu-sep { height: 1px; background: var(--frost-hair-soft); margin: 4px 2px; }

/* ---------- two-pane body ---------- */

.fc-ws-body {
  display: grid;
  grid-template-columns: 240px minmax(0, 1fr);
  align-items: stretch;
  min-height: 0;
}

.fc-ws-error { margin: 0; }

/* quiet inline notice for a deep link that no longer resolves — mono
   small-caps on a hairline pill, no colour of its own */
.fc-ws-note {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: 8px;
  margin: 0;
  padding: 5px 12px;
  border: 1px solid var(--frost-hair);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.72);
  font-family: var(--frost-mono);
  font-size: 9.5px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
}

/* ---------- page-tree rail ---------- */

.fc-ws-rail {
  position: sticky;
  top: 0;
  display: flex;
  flex-direction: column;
  min-height: 100%;
  /* the rail runs edge-flush: it borrows the page gutter so its hairline
     lands exactly on the pane boundary */
  width: calc(100% + 28px);
  margin-left: -28px;
  padding: 0 14px 10px 28px;
  border-right: 1px solid var(--frost-hair);
  background: linear-gradient(180deg, rgba(248, 250, 252, 0.88), rgba(241, 246, 250, 0.72));
  backdrop-filter: blur(12px) saturate(118%);
  -webkit-backdrop-filter: blur(12px) saturate(118%);
}

.fc-ws-rail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 4px 10px 8px;
  border-bottom: 1px solid var(--frost-hair-soft);
}
.fc-ws-cap {
  font-family: var(--frost-mono);
  font-size: 9.5px;
  letter-spacing: 0.22em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
}
.fc-ws-icon-btn {
  width: 22px;
  height: 22px;
  flex: none;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--frost-ink-3);
  cursor: pointer;
  font: inherit;
  font-size: 14px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: color 0.12s ease, background 0.12s ease, border-color 0.12s ease;
}
.fc-ws-icon-btn:hover {
  color: var(--frost-ice-deep);
  border-color: rgba(14, 165, 233, 0.30);
  background: var(--frost-ice-wash);
}

.fc-ws-rail-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 4px 0;
  scrollbar-width: thin;
  scrollbar-color: var(--frost-hair-strong) transparent;
}
.fc-ws-rail-scroll::-webkit-scrollbar { width: 4px; }
.fc-ws-rail-scroll::-webkit-scrollbar-thumb { background: var(--frost-hair-strong); border-radius: 999px; }

.fc-ws-rail-empty {
  margin: 18px 8px;
  font-family: var(--frost-mono);
  font-size: 11px;
  letter-spacing: 0.06em;
  color: var(--frost-ink-3);
  text-align: center;
}

.fc-ws-rail-new {
  margin-top: 10px;
  width: 100%;
  padding: 8px;
  border: 1px dashed var(--frost-hair-strong);
  border-radius: 9px;
  background: transparent;
  color: var(--frost-ink-3);
  font-family: var(--frost-mono);
  font-size: 10px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  cursor: pointer;
  transition: color 0.14s ease, border-color 0.14s ease, background 0.14s ease;
}
.fc-ws-rail-new:hover:not(:disabled) {
  color: var(--frost-ice-deep);
  border-color: var(--frost-ice);
  background: var(--frost-ice-wash);
}
.fc-ws-rail-new:disabled { opacity: 0.5; cursor: default; }

/* tree rows — hairline rows, cyan tick on the active one */
.fc-ws-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 0 4px 0 10px;
  border-bottom: 1px solid var(--frost-hair-soft);
  transition: background 0.14s ease;
}
.fc-ws-row:hover { background: rgba(255, 255, 255, 0.68); }
.fc-ws-row.is-active { background: rgba(255, 255, 255, 0.9); }
.fc-ws-row.is-active::before {
  content: "";
  position: absolute;
  left: 0;
  top: 5px;
  bottom: 5px;
  width: 2px;
  border-radius: 0 2px 2px 0;
  background: var(--frost-ice);
}

.fc-ws-caret {
  flex: none;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--frost-ink-3);
  cursor: pointer;
  font: inherit;
  font-size: 9px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.fc-ws-caret:hover { color: var(--frost-ice-deep); }
.fc-ws-caret.is-empty { opacity: 0.24; }
.fc-ws-caret.is-empty:hover { opacity: 0.6; }
.fc-ws-caret-ph { flex: none; width: 18px; }

.fc-ws-label {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 7px 0;
  border: 0;
  background: transparent;
  color: var(--frost-ink-2);
  font: inherit;
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
  transition: color 0.14s ease;
}
.fc-ws-row:hover .fc-ws-label { color: var(--frost-ink); }
.fc-ws-row.is-active .fc-ws-label { color: var(--frost-ice-deep); font-weight: 600; }
.fc-ws-row-icon { flex: none; font-size: 13px; line-height: 1; }
.fc-ws-row-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.fc-ws-row-count {
  margin-left: 8px;
  font-family: var(--frost-mono);
  font-size: 9.5px;
  color: var(--frost-steel);
  letter-spacing: 0.08em;
  opacity: 0.8;
}
/* inline subpage add affordance — only surfaces on row hover */
.fc-ws-row-addbtn {
  opacity: 0;
  color: var(--frost-ink-3);
  font-weight: 400;
  transition: opacity 0.12s ease, color 0.12s ease;
}
.fc-ws-row:hover .fc-ws-row-addbtn,
.fc-ws-row:focus-within .fc-ws-row-addbtn {
  opacity: 1;
}
.fc-ws-row-addbtn:hover { color: var(--frost-ice-deep); }
@media (max-width: 760px) {
  .fc-ws-row-addbtn { opacity: 1; }
}

.fc-ws-label-input {
  flex: 1;
  min-width: 0;
  padding: 3px 8px;
  border: 1px solid rgba(14, 165, 233, 0.42);
  border-radius: 7px;
  background: var(--frost-panel-flat);
  color: var(--frost-ink);
  font: inherit;
  font-size: 12.5px;
}
.fc-ws-label-input:focus {
  outline: none;
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.15);
}

.fc-ws-row-btn {
  flex: none;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--frost-ink-3);
  cursor: pointer;
  font: inherit;
  font-size: 12px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  opacity: 0;
  transition: opacity 0.12s ease, color 0.12s ease, background 0.12s ease;
}
.fc-ws-row:hover .fc-ws-row-btn,
.fc-ws-row.is-active .fc-ws-row-btn,
.fc-ws-row-btn:focus-visible { opacity: 1; }
.fc-ws-row-btn:hover { color: var(--frost-ice-deep); background: var(--frost-ice-wash); }
.fc-ws-row-btn.is-danger:hover { color: #b91c1c; background: var(--frost-rose-wash); }

/* ---------- editor column ---------- */

.fc-ws-editor {
  min-width: 0;
  padding: 0 0 0 24px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

/* the sheet: a bright glacier page floating on the deck */
.fc-ws-paper {
  width: 100%;
  max-width: 820px;
  padding: 44px 44px 34px;
  border: 1px solid var(--frost-hair);
  border-radius: 14px;
  background: rgba(251, 253, 255, 0.92);
  box-shadow: var(--frost-shadow);
}

.fc-ws-title {
  width: 100%;
  padding: 4px 8px;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  color: var(--frost-ink);
  font: inherit;
  font-size: 29px;
  font-weight: 600;
  letter-spacing: -0.021em;
  line-height: 1.18;
  transition: background 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease;
}
.fc-ws-title::placeholder { color: var(--frost-ink-3); }
.fc-ws-title:hover { border-color: var(--frost-hair-soft); background: rgba(14, 165, 233, 0.04); }
.fc-ws-title:focus {
  outline: none;
  border-color: rgba(14, 165, 233, 0.42);
  background: #ffffff;
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.13);
}

/* ---------- blocks ---------- */

.fc-ws-blocks { margin-top: 20px; display: flex; flex-direction: column; gap: 2px; }

.fc-ws-block {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 5px 10px;
  border: 1px solid transparent;
  border-radius: 10px;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.fc-ws-block:hover {
  border-color: var(--frost-hair-strong);
  background: rgba(255, 255, 255, 0.72);
}

/* the gutter column exists ONLY for blocks that carry one (checklist box,
   bullet dot) — text blocks render flush against the row's padding edge */
.fc-ws-gutter {
  flex: none;
  width: 16px;
  min-height: 18px;
  margin-top: 7px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  line-height: 1;
  color: var(--frost-ink-3);
}
.fc-ws-check {
  width: 15px;
  height: 15px;
  margin: 0;
  accent-color: var(--frost-ice);
  cursor: pointer;
}
.fc-ws-plus {
  width: 18px;
  height: 18px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--frost-ink-3);
  cursor: pointer;
  font: inherit;
  font-size: 14px;
  line-height: 1;
  opacity: 0;
  transition: opacity 0.14s ease, color 0.14s ease;
}
.fc-ws-block:hover .fc-ws-plus { opacity: 1; }
.fc-ws-plus:hover { color: var(--frost-ice-deep); }

.fc-ws-text {
  width: 100%;
  min-height: 30px;
  padding: 5px 8px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--frost-ink);
  font: inherit;
  font-size: 13.5px;
  line-height: 1.62;
  resize: none;
  overflow: hidden;
  display: block;
  transition: background 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease;
}
.fc-ws-text::placeholder { color: var(--frost-ink-3); }
.fc-ws-text:focus {
  outline: none;
  border-color: rgba(14, 165, 233, 0.42);
  background: #ffffff;
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.12);
}
.fc-ws-block.is-heading .fc-ws-text {
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.008em;
  color: var(--frost-ink);
  margin-top: 3px;
}
.fc-ws-block.is-done .fc-ws-text { text-decoration: line-through; color: var(--frost-ink-3); }

.fc-ws-divider-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 10px;
  border: 1px solid transparent;
  border-radius: 10px;
}
.fc-ws-divider-row:hover { border-color: var(--frost-hair-strong); background: rgba(255, 255, 255, 0.72); }
.fc-ws-divider { flex: 1; height: 1px; margin: 0; border: 0; background: var(--frost-hair); }

/* add-block row — dashed hairline */
.fc-ws-inserts {
  margin-top: 22px;
  padding-top: 16px;
  border-top: 1px dashed var(--frost-hair-strong);
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.fc-ws-insert-label {
  font-family: var(--frost-mono);
  font-size: 9.5px;
  letter-spacing: 0.2em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
  margin-right: 2px;
}
.fc-ws-mtool {
  appearance: none;
  min-height: 28px;
  padding: 0 12px;
  border: 1px solid var(--frost-hair);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.72);
  color: var(--frost-ink-2);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: color 0.12s ease, border-color 0.12s ease, background 0.12s ease;
}
.fc-ws-mtool:hover {
  color: var(--frost-ice-deep);
  border-color: rgba(14, 165, 233, 0.38);
  background: var(--frost-ice-wash);
}
/* touch: the add-block pills are 28px tall and sit in a horizontal row, so
   they grow vertically only (inset -6px top/bottom = 40px) to clear the
   floor without side extensions stealing a neighbouring pill's tap. */
.fc-ws-mtool { position: relative; }
.fc-ws-mtool::after { content: ""; position: absolute; inset: -6px 0; }

/* ---------- unified block row (W2): dots control + menu + selection ---------- */

.fc-ws-brow {
  position: relative;
  display: flex;
  align-items: flex-start;
  border-radius: 10px;
  padding: 2px 0;
  transition: background 0.14s ease, opacity 0.14s ease;
}
.fc-ws-brow:hover {
  background: rgba(255, 255, 255, 0.55);
}
.fc-ws-brow.is-sel {
  background: var(--frost-ice-wash);
  box-shadow: 0 0 0 1px rgba(14, 165, 233, 0.35);
}
.fc-ws-brow.is-drag { opacity: 0.45; }

.fc-ws-brow-side {
  flex: none;
  width: 22px;
  align-self: stretch;
  padding-top: 6px;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  gap: 1px;
}
.fc-ws-brow-body {
  position: relative;
  flex: 1;
  min-width: 0;
}

/* the multiple-dots control: drag handle + menu trigger */
.fc-ws-dots {
  width: 20px;
  height: 22px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--frost-hair-strong);
  font-family: var(--frost-mono);
  font-size: 13.5px;
  line-height: 0.95;
  letter-spacing: -1.6px;
  cursor: grab;
  opacity: 0;
  transition: opacity 0.12s ease, color 0.12s ease, background 0.12s ease;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  user-select: none;
}
.fc-ws-brow:hover .fc-ws-dots,
.fc-ws-dots:focus-visible,
.fc-ws-brow.is-open .fc-ws-dots { opacity: 1; }
/* touch: the grab handle stays a 20x22 hairline chip but carries a 40x42
   hit area so it clears the 40px floor on phones */
.fc-ws-dots { position: relative; }
.fc-ws-dots::after { content: ""; position: absolute; inset: -10px; }
.fc-ws-dots:hover {
  color: var(--frost-ice-deep);
  background: var(--frost-ice-wash);
}
.fc-ws-brow.is-open { background: rgba(255, 255, 255, 0.72); }

/* selection marker — visible inside selection mode */
.fc-ws-selbox {
  width: 14px;
  height: 14px;
  margin: 3px 0 0;
  accent-color: var(--frost-ice);
  cursor: pointer;
  opacity: 0;
  flex: none;
  transition: opacity 0.12s ease;
}
.fc-ws-brow:hover .fc-ws-selbox,
.fc-ws-brow.is-sel .fc-ws-selbox { opacity: 1; }

/* the floating menu sheet, anchored under the dots */
.fc-ws-rowmenu {
  position: absolute;
  left: 22px;
  top: 26px;
  z-index: 60;
  min-width: 178px;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  border: 1px solid var(--frost-hair);
  border-radius: 12px;
  background: rgba(251, 253, 255, 0.96);
  box-shadow: var(--frost-shadow-lift);
  backdrop-filter: blur(14px) saturate(118%);
  -webkit-backdrop-filter: blur(14px) saturate(118%);
}
.fc-ws-rowmenu-head {
  font-family: var(--frost-mono);
  font-size: 9px;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
  padding: 4px 10px 5px;
}
/* type flyout anchored to its trigger */
.fc-ws-rowmenu-trigger { position: relative; display: flex; }
.fc-ws-rowmenu-trigger > .fc-ws-menu-item { flex: 1; }
.fc-ws-rowmenu-arrow {
  flex: none;
  align-self: center;
  padding-right: 9px;
  font-family: var(--frost-mono);
  font-size: 9px;
  color: var(--frost-ink-3);
}
.fc-ws-rowmenu-sub {
  position: absolute;
  left: calc(100% + 8px);
  top: -7px;
  z-index: 61;
  min-width: 168px;
  max-height: 300px;
  overflow-y: auto;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  border: 1px solid var(--frost-hair);
  border-radius: 12px;
  background: rgba(251, 253, 255, 0.97);
  box-shadow: var(--frost-shadow-lift);
  backdrop-filter: blur(14px) saturate(118%);
  -webkit-backdrop-filter: blur(14px) saturate(118%);
  scrollbar-width: thin;
}

/* selection action bar */
.fc-ws-selbar {
  position: sticky;
  top: 8px;
  z-index: 55;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 12px;
  padding: 8px 12px;
  border: 1px solid var(--frost-hair);
  border-radius: 12px;
  background: rgba(251, 253, 255, 0.96);
  box-shadow: var(--frost-shadow-lift);
  backdrop-filter: blur(14px) saturate(118%);
  -webkit-backdrop-filter: blur(14px) saturate(118%);
}
.fc-ws-selbar-fly {
  position: absolute;
  top: calc(100% + 6px);
  left: 12px;
  z-index: 60;
  min-width: 178px;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  border: 1px solid var(--frost-hair);
  border-radius: 12px;
  background: rgba(251, 253, 255, 0.97);
  box-shadow: var(--frost-shadow-lift);
  backdrop-filter: blur(14px) saturate(118%);
  -webkit-backdrop-filter: blur(14px) saturate(118%);
}
.fc-ws-selbar-n {
  font-family: var(--frost-mono);
  font-size: 10px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--frost-ice-deep);
  margin-right: 4px;
}

/* task link chip under a block (W2) */
.fc-ws-taskchip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: 5px 0 2px 2px;
  padding: 2px 10px;
  border: 1px solid var(--frost-hair);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.72);
  font-family: var(--frost-mono);
  font-size: 9px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
  cursor: pointer;
  transition: color 0.12s ease, border-color 0.12s ease, background 0.12s ease;
}
.fc-ws-taskchip:hover {
  color: var(--frost-ice-deep);
  border-color: rgba(14, 165, 233, 0.38);
  background: var(--frost-ice-wash);
}
.fc-ws-taskchip-x {
  border: 0;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font: inherit;
  padding: 0 1px;
}
.fc-ws-taskchip-x:hover { color: #b91c1c; }

/* heading outline levels (W2 conversion) */
.fc-ws-brow.is-h1 .fc-ws-text { font-size: 21px; font-weight: 600; letter-spacing: -0.012em; margin-top: 6px; }
.fc-ws-brow.is-h2 .fc-ws-text { font-size: 17px; font-weight: 600; letter-spacing: -0.008em; margin-top: 3px; }
.fc-ws-brow.is-h3 .fc-ws-text { font-size: 14.5px; font-weight: 600; letter-spacing: -0.002em; }
.fc-ws-brow.is-heading .fc-ws-text { font-size: 19px; font-weight: 600; letter-spacing: -0.01em; margin-top: 4px; }

/* inline subpage-name row (W1) */
.fc-ws-row-inline {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 0 4px 0 10px;
  border-bottom: 1px solid var(--frost-hair-soft);
}

/* mobile: always-visible controls (no hover on touch) */
@media (max-width: 760px) {
  .fc-ws-brow .fc-ws-dots,
  .fc-ws-brow:hover .fc-ws-dots,
  .fc-ws-brow .fc-ws-selbox,
  .fc-ws-brow.is-sel .fc-ws-selbox,
  .fc-ws-shortcut.is-ticked .fc-ws-dots { opacity: 1; }
  .fc-ws-rowmenu { left: 8px; right: 8px; min-width: 0; }
  .fc-ws-rowmenu-sub { left: 8px; right: 8px; position: static; margin-top: 4px; }
}

/* ---------- empty states ---------- */

.fc-ws-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 340px;
}
.fc-ws-empty-panel {
  width: min(440px, 100%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 40px 32px 34px;
  text-align: center;
  border: 1px solid var(--frost-hair);
  border-radius: 14px;
  background: var(--frost-panel);
  box-shadow: var(--frost-shadow);
}
.fc-ws-empty-hint {
  font-family: var(--frost-mono);
  font-size: 10.5px;
  letter-spacing: 0.2em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
}
.fc-ws-empty-title { font-size: 18px; font-weight: 600; color: var(--frost-ink); }
.fc-ws-empty-sub { font-size: 13px; line-height: 1.55; color: var(--frost-ink-2); }
.fc-ws .fc-ws-ghost {
  width: auto;
  min-height: 34px;
  padding: 0 15px;
  border-radius: 10px;
  font-size: 12.5px;
  border-color: var(--frost-hair);
  background: rgba(255, 255, 255, 0.72);
}
.fc-ws .fc-ws-ghost:hover {
  background: var(--frost-ice-wash);
  border-color: rgba(14, 165, 233, 0.32);
  color: var(--frost-ice-deep);
  box-shadow: var(--frost-shadow);
}

/* ---------- slash menu ---------- */

.fc-ws-slashwrap { position: relative; }
.fc-ws-slash {
  position: absolute;
  z-index: 40;
  min-width: 224px;
  max-height: 268px;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 6px;
  border: 1px solid var(--frost-hair);
  border-radius: 12px;
  background: rgba(251, 253, 255, 0.94);
  box-shadow: var(--frost-shadow-lift);
  backdrop-filter: blur(14px) saturate(118%);
  -webkit-backdrop-filter: blur(14px) saturate(118%);
  scrollbar-width: thin;
}
.fc-ws-slash-cap {
  font-family: var(--frost-mono);
  font-size: 9px;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
  padding: 4px 10px 6px;
}
.fc-ws-slash-item {
  appearance: none;
  width: 100%;
  display: flex;
  align-items: center;
  gap: 9px;
  text-align: left;
  border: 0;
  border-radius: 8px;
  padding: 7px 10px;
  background: transparent;
  font: inherit;
  font-size: 12.5px;
  color: var(--frost-ink-2);
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease;
}
.fc-ws-slash-item:hover, .fc-ws-slash-item.is-hi { background: var(--frost-ice-wash); color: var(--frost-ice-deep); }
.fc-ws-slash-item.is-hi { outline: 1px solid rgba(14, 165, 233, 0.22); }
.fc-ws-slash-tag {
  flex: none;
  font-family: var(--frost-mono);
  font-size: 9px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
  border: 1px solid var(--frost-hair);
  border-radius: 6px;
  padding: 2px 6px;
}
.fc-ws-slash-none {
  padding: 8px 10px;
  font-family: var(--frost-mono);
  font-size: 10.5px;
  letter-spacing: 0.08em;
  color: var(--frost-ink-3);
}

/* ---------- table block ---------- */

.fc-ws-table-outer {
  overflow-x: auto;
  max-width: 100%;
  min-width: 0;
  margin-top: 4px;
  border-radius: 8px;
  scrollbar-width: thin;
}
.fc-ws-table {
  border-collapse: collapse;
  min-width: max(100%, 320px);
  width: max-content;
  background: rgba(255, 255, 255, 0.5);
}
.fc-ws-table td {
  border: 1px solid var(--frost-hair);
  padding: 0;
  min-width: 88px;
  vertical-align: top;
}
.fc-ws-cell {
  display: block;
  min-width: 72px;
  min-height: 28px;
  padding: 6px 9px;
  font: inherit;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--frost-ink);
  outline: none;
  white-space: pre-wrap;
  word-break: break-word;
}
.fc-ws-cell:focus {
  background: #ffffff;
  box-shadow: inset 0 0 0 2px rgba(14, 165, 233, 0.35);
  border-radius: 5px;
}
.fc-ws-table tr.is-head .fc-ws-cell {
  font-family: var(--frost-mono);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
  background: var(--frost-panel-2);
}
/* Notion-style table controls: no tool column, no button row — the controls
   are absolute overlays hung on the cell's right edge, so column widths never
   move when they appear. Hidden by default; row-hover / header-cell-hover /
   keyboard focus reveal them. */
.fc-ws-table td { position: relative; }
.fc-ws-t-ctl {
  position: absolute;
  z-index: 2;
  display: flex;
  gap: 3px;
  padding: 2px;
  border: 1px solid var(--frost-hair);
  border-radius: 7px;
  background: rgba(251, 253, 255, 0.94);
  box-shadow: var(--frost-shadow-lift);
}
/* data rows: hung on the right edge of the row (last cell) */
.fc-ws-t-rowctl { top: 4px; right: 4px; }
/* header cells: top-right of the hovered cell; the last cell's chip also
   carries the add-column control */
.fc-ws-t-hctl { top: 3px; right: 3px; }
.fc-ws-t-btn {
  appearance: none;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--frost-ink-3);
  cursor: pointer;
  font-family: var(--frost-mono);
  font-size: 11px;
  line-height: 1;
  opacity: 0;
  pointer-events: none; /* invisible controls must not eat cell clicks */
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: opacity 0.12s ease, color 0.12s ease, background 0.12s ease;
}
/* data-row controls appear on row hover / keyboard focus */
.fc-ws-table tbody tr:hover .fc-ws-t-rowctl .fc-ws-t-btn,
.fc-ws-t-rowctl:focus-within .fc-ws-t-btn,
/* per-column delete appears on that header cell's hover */
.fc-ws-table tr.is-head td:hover .fc-ws-t-hctl .fc-ws-t-btn.is-danger,
/* add-column appears on header-row hover */
.fc-ws-table tr.is-head:hover .fc-ws-t-hctl .fc-ws-t-btn:not(.is-danger),
/* anything focused by keyboard stays visible */
.fc-ws-t-btn:focus-visible { opacity: 1; }
/* the chip container never blocks editing — only a REVEALED button does.
   (A pointer-events:none box never collects :hover, so these mirror the
   opacity selectors above, which hang off the row/cell instead.) */
.fc-ws-t-ctl { pointer-events: none; }
.fc-ws-table tbody tr:hover .fc-ws-t-rowctl .fc-ws-t-btn,
.fc-ws-table tr.is-head td:hover .fc-ws-t-hctl .fc-ws-t-btn,
.fc-ws-table tr.is-head:hover .fc-ws-t-hctl .fc-ws-t-btn,
.fc-ws-t-ctl:focus-within .fc-ws-t-btn { pointer-events: auto; }
.fc-ws-t-btn:hover { color: var(--frost-ice-deep); background: var(--frost-ice-wash); pointer-events: auto; }
.fc-ws-t-btn.is-danger:hover { color: #b91c1c; background: var(--frost-rose-wash); }
.fc-ws-t-btn:disabled { cursor: default; }
.fc-ws-t-btn:disabled:hover { color: var(--frost-ink-3); background: transparent; }

/* ---------- database link block ---------- */

.fc-ws-db {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 4px;
  padding: 12px 40px 12px 14px;
  border: 1px solid var(--frost-hair);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.66);
  transition: border-color 0.14s ease, background 0.14s ease, box-shadow 0.14s ease;
}
.fc-ws-db:hover {
  border-color: rgba(14, 165, 233, 0.35);
  background: rgba(255, 255, 255, 0.85);
  box-shadow: var(--frost-shadow);
}
.fc-ws-db-icon { flex: none; color: var(--frost-ice-deep); display: inline-flex; }
.fc-ws-db-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 5px; }
.fc-ws-db-row { display: flex; align-items: center; gap: 10px; min-width: 0; }
.fc-ws-db-name {
  flex: 1;
  min-width: 0;
  padding: 3px 8px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--frost-ink);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
}
.fc-ws-db-name::placeholder { color: var(--frost-ink-3); font-weight: 500; }
.fc-ws-db-name:hover { border-color: var(--frost-hair-soft); }
.fc-ws-db-name:focus {
  outline: none;
  border-color: rgba(14, 165, 233, 0.42);
  background: #ffffff;
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.12);
}
.fc-ws-db-chip {
  flex: none;
  font-family: var(--frost-mono);
  font-size: 9px;
  letter-spacing: 0.2em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
  border: 1px solid var(--frost-hair);
  border-radius: 6px;
  padding: 3px 8px;
}
.fc-ws-db-note {
  font-family: var(--frost-mono);
  font-size: 10px;
  letter-spacing: 0.06em;
  color: var(--frost-ink-3);
}

/* ---------- shortcut block ---------- */

.fc-ws-shortcut {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 4px;
  padding: 9px 40px 9px 12px;
  border: 1px solid var(--frost-hair);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.72);
  transition: border-color 0.14s ease, background 0.14s ease, box-shadow 0.14s ease, transform 0.14s ease;
}
.fc-ws-shortcut:hover {
  border-color: rgba(14, 165, 233, 0.35);
  background: rgba(255, 255, 255, 0.9);
  box-shadow: var(--frost-shadow);
  transform: translateY(-1px);
}
.fc-ws-sc-pill {
  flex: none;
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--frost-ice-deep);
  text-decoration: none;
  padding: 4px 12px;
  border: 1px solid rgba(14, 165, 233, 0.35);
  border-radius: 999px;
  background: var(--frost-ice-wash);
}
.fc-ws-sc-pill:hover { text-decoration: underline; }
.fc-ws-sc-ghost {
  flex: none;
  font-family: var(--frost-mono);
  font-size: 10.5px;
  letter-spacing: 0.08em;
  color: var(--frost-ink-3);
  padding: 4px 12px;
  border: 1px dashed var(--frost-hair-strong);
  border-radius: 999px;
}
.fc-ws-sc-input {
  flex: 1;
  min-width: 0;
  padding: 3px 8px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--frost-ink);
  font: inherit;
  font-size: 12.5px;
}
.fc-ws-sc-input::placeholder { color: var(--frost-ink-3); }
.fc-ws-sc-input:hover { border-color: var(--frost-hair-soft); }
.fc-ws-sc-input:focus {
  outline: none;
  border-color: rgba(14, 165, 233, 0.42);
  background: #ffffff;
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.12);
}
.fc-ws-sc-url {
  font-family: var(--frost-mono);
  font-size: 11px;
  color: var(--frost-steel);
}
/* W6: finished shortcut — pill only */
.fc-ws-shortcut.is-ticked { padding: 5px 40px 5px 10px; }
.fc-ws-sc-tick {
  flex: none;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid var(--frost-hair-strong);
  border-radius: 999px;
  background: #ffffff;
  color: var(--frost-ink-2);
  cursor: pointer;
  font-family: var(--frost-mono);
  font-size: 12px;
  line-height: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: color 0.12s ease, border-color 0.12s ease, background 0.12s ease;
}
.fc-ws-sc-tick:hover {
  color: var(--frost-ice-deep);
  border-color: rgba(14, 165, 233, 0.38);
  background: var(--frost-ice-wash);
}
.fc-ws-block-x {
  position: absolute;
  right: 8px;
  top: 8px;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--frost-ink-3);
  cursor: pointer;
  font-family: var(--frost-mono);
  font-size: 11px;
  line-height: 1;
  opacity: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: opacity 0.12s ease, color 0.12s ease, background 0.12s ease;
}
.fc-ws-block:hover .fc-ws-block-x,
.fc-ws-db:hover .fc-ws-block-x,
.fc-ws-shortcut:hover .fc-ws-block-x,
.fc-ws-twrap:hover .fc-ws-block-x,
.fc-ws-columns:hover .fc-ws-block-x,
.fc-ws-attblock:hover .fc-ws-block-x,
.fc-ws-block-x:focus-visible { opacity: 1; }
.fc-ws-block-x:hover { color: #b91c1c; background: var(--frost-rose-wash); }
/* touch: the block delete ✕ stays a 20x20 chip but carries a 40x40 hit area.
   Vertical clearance from the row dots (22px tall at y284) is 14px, so the
   two invisible boxes never meet. */
.fc-ws-block-x::after { content: ""; position: absolute; inset: -10px; }
.fc-ws-divider-x { font-family: var(--frost-mono); }
.fc-ws-divider-row:hover .fc-ws-row-btn { opacity: 1; }

/* ---------- columns block: 2-5 Notion-style columns of normal blocks ---------- */

.fc-ws-columns {
  position: relative;
  display: flex;
  align-items: stretch;
  margin-top: 4px;
  border: 1px solid var(--frost-hair);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.4);
  padding: 2px 40px 2px 2px;
}
.fc-ws-lane {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 4px 6px;
}
/* a single hairline divider between columns — no heavy border */
.fc-ws-lane + .fc-ws-lane { border-left: 1px solid var(--frost-hair); }
.fc-ws-lane-cap {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  font-family: var(--frost-mono);
  font-size: 9px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
}
.fc-ws-lane-cap-label { user-select: none; }
.fc-ws-lane-x {
  opacity: 0;
  padding: 0 3px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--frost-ink-3);
  cursor: pointer;
  font-family: var(--frost-mono);
  font-size: 10px;
  line-height: 1.4;
}
.fc-ws-lane:hover .fc-ws-lane-x,
.fc-ws-lane-x:focus-visible { opacity: 1; }
.fc-ws-lane-x:hover { color: #b91c1c; background: var(--frost-rose-wash); }
.fc-ws-lane-x:disabled { opacity: 0; cursor: default; }
.fc-ws-lane:hover .fc-ws-lane-x:disabled { opacity: 0.35; }
.fc-ws-col-add {
  position: absolute;
  right: 8px;
  top: 50%;
  transform: translateY(-50%);
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid var(--frost-hair-strong);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.9);
  color: var(--frost-ink-2);
  cursor: pointer;
  font-family: var(--frost-mono);
  font-size: 12px;
  line-height: 1;
}
.fc-ws-col-add:hover { color: var(--frost-ice-deep); border-color: rgba(14, 165, 233, 0.38); background: var(--frost-ice-wash); }
.fc-ws-col-add:disabled { opacity: 0.35; cursor: default; }

/* lane rows accept any block type; the +block affordance sits at the lane
   foot and the same slash /type menu converts in place */
.fc-ws-lane-addbtn {
  appearance: none;
  margin-top: 4px;
  align-self: flex-start;
  padding: 3px 10px;
  border: 1px dashed var(--frost-hair-strong);
  border-radius: 999px;
  background: transparent;
  color: var(--frost-ink-3);
  cursor: pointer;
  font-family: var(--frost-mono);
  font-size: 9.5px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  transition: color 0.12s ease, border-color 0.12s ease, background 0.12s ease;
}
.fc-ws-lane-addbtn:hover {
  color: var(--frost-ice-deep);
  border-color: var(--frost-ice);
  background: var(--frost-ice-wash);
}
.fc-ws-lane .fc-ws-table-outer { margin-top: 0; }
.fc-ws-lane-x.is-strong { color: var(--frost-steel); }

/* ---------- configure modal (database binding) ---------- */

.fc-ws-modal {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}
.fc-ws-modal-back {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: rgba(14, 20, 30, 0.28);
  backdrop-filter: blur(10px) saturate(110%);
  -webkit-backdrop-filter: blur(10px) saturate(110%);
}
.fc-ws-modal-card {
  position: relative;
  width: min(420px, 100%);
  max-height: 78vh;
  display: flex;
  flex-direction: column;
  padding: 18px 18px 14px;
  border: 1px solid var(--frost-hair);
  border-radius: 14px;
  background: rgba(251, 253, 255, 0.93);
  box-shadow: var(--frost-shadow-lift);
  backdrop-filter: blur(18px) saturate(118%);
  -webkit-backdrop-filter: blur(18px) saturate(118%);
}
.fc-ws-modal-title {
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--frost-ink);
}
.fc-ws-modal-close {
  position: absolute;
  right: 10px;
  top: 10px;
  width: 24px;
  height: 24px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--frost-ink-3);
  cursor: pointer;
  font-family: var(--frost-mono);
}
.fc-ws-modal-close:hover { color: #b91c1c; background: var(--frost-rose-wash); }
.fc-ws-modal-search {
  margin-top: 12px;
  padding: 5px 9px;
  border: 1px solid var(--frost-hair);
  border-radius: 8px;
  background: #ffffff;
  color: var(--frost-ink);
  font: inherit;
  font-size: 12.5px;
  font-family: var(--frost-mono);
}
.fc-ws-modal-search:focus {
  outline: none;
  border-color: rgba(14, 165, 233, 0.42);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.12);
}
.fc-ws-modal-list {
  flex: 1;
  min-height: 80px;
  margin-top: 10px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-right: 2px;
}
.fc-ws-db-opt {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  border: 1px solid var(--frost-hair);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.72);
  cursor: pointer;
  font: inherit;
  font-size: 12.5px;
  color: var(--frost-ink-2);
  text-align: left;
}
.fc-ws-db-opt:hover { border-color: rgba(14, 165, 233, 0.34); background: var(--frost-ice-wash); }
.fc-ws-db-opt.is-on {
  border-color: rgba(14, 165, 233, 0.5);
  color: var(--frost-ice-deep);
  background: var(--frost-ice-wash);
}
.fc-ws-db-opt-dot {
  flex: none;
  width: 8px;
  height: 8px;
  border: 1px solid var(--frost-steel);
  border-radius: 999px;
}
.fc-ws-db-opt.is-on .fc-ws-db-opt-dot { background: var(--frost-ice-deep); border-color: var(--frost-ice-deep); }
.fc-ws-db-opt-id {
  margin-left: auto;
  font-family: var(--frost-mono);
  font-size: 9px;
  letter-spacing: 0.12em;
  color: var(--frost-ink-3);
}
.fc-ws-modal-min {
  padding: 14px 2px;
  font-family: var(--frost-mono);
  font-size: 10.5px;
  letter-spacing: 0.08em;
  color: var(--frost-ink-3);
}
.fc-ws-modal-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px dashed var(--frost-hair-strong);
}
.fc-ws-modal-none { font-family: var(--frost-mono); font-size: 10.5px; letter-spacing: 0.1em; color: var(--frost-ink-3); }

/* configure affordance on the db card */
.fc-ws-db-config {
  flex: none;
  height: 24px;
  padding: 0 10px;
  border: 1px solid var(--frost-hair-strong);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.72);
  color: var(--frost-ink-2);
  cursor: pointer;
  font-family: var(--frost-mono);
  font-size: 9.5px;
  letter-spacing: 0.18em;
  text-transform: uppercase;
}
.fc-ws-db-config:hover { color: var(--frost-ice-deep); border-color: rgba(14, 165, 233, 0.38); background: var(--frost-ice-wash); }

/* shortcut target-type pick */
.fc-ws-sc-kind {
  flex: none;
  display: flex;
  gap: 0;
  border: 1px solid var(--frost-hair);
  border-radius: 999px;
  overflow: hidden;
}
.fc-ws-sc-kind button {
  height: 26px;
  padding: 0 10px;
  border: 0;
  background: transparent;
  color: var(--frost-ink-3);
  cursor: pointer;
  font-family: var(--frost-mono);
  font-size: 9.5px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
}
.fc-ws-sc-kind button.is-on { color: var(--frost-ice-deep); background: var(--frost-ice-wash); }
.fc-ws-sc-picker {
  margin-top: 6px;
  max-height: 220px;
  overflow-y: auto;
  padding: 6px;
  border: 1px solid var(--frost-hair);
  border-radius: 10px;
  background: rgba(251, 253, 255, 0.94);
  box-shadow: var(--frost-shadow-lift);
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.fc-ws-sc-page {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 9px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--frost-ink-2);
  font: inherit;
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}
.fc-ws-sc-page:hover { border-color: rgba(14, 165, 233, 0.3); background: var(--frost-ice-wash); color: var(--frost-ice-deep); }
.fc-ws-sc-page-tag {
  flex: none;
  font-family: var(--frost-mono);
  font-size: 8.5px;
  letter-spacing: 0.16em;
  color: var(--frost-ink-3);
}
.fc-ws-sc-btn {
  flex: none;
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  font-weight: 600;
  font-family: inherit;
  color: var(--frost-ink);
  text-decoration: none;
  padding: 4px 12px;
  border: 1px solid var(--frost-hair-strong);
  border-radius: 999px;
  background: #ffffff;
  cursor: pointer;
}
.fc-ws-sc-btn:hover { border-color: rgba(14, 165, 233, 0.42); background: var(--frost-ice-wash); color: var(--frost-ice-deep); }
.fc-ws-db-note { font-family: var(--frost-mono); }
.fc-ws-db-name { min-width: 0; flex: 1; }

/* ---------- phones: the rail folds above the sheet ---------- */

.fc-ws-drawer-btn { display: none; }

@media (max-width: 760px) {
  .fc-ws-body { grid-template-columns: minmax(0, 1fr); }
  .fc-ws-drawer-btn { display: inline-flex; }
  /* no hover on touch: delete buttons must ALWAYS be visible */
  .fc-ws-divider-row .fc-ws-row-btn,
  .fc-ws-db .fc-ws-block-x,
  .fc-ws-shortcut .fc-ws-block-x,
  .fc-ws-twrap .fc-ws-block-x,
  .fc-ws-columns .fc-ws-block-x,
  .fc-ws-attblock .fc-ws-block-x,
  .fc-ws-columns .fc-ws-lane-x,
  .fc-ws-attblock .fc-ws-atts-remove { opacity: 1; }
  /* touch targets: the hover-only controls get a 40px hit area on phones */
  .fc-ws-lane-x,
  .fc-ws-col-add { min-width: 40px; min-height: 40px; }
  /* no hover on touch: table row/column controls are always visible, and cells
     grow to 44px so the controls meet the 40px touch-target floor while
     staying inside the table box (no overflow from the scroll container) */
  .fc-ws-table .fc-ws-cell,
  .fc-ws-table tr.is-head .fc-ws-cell { min-height: 44px; }
  .fc-ws-t-rowctl .fc-ws-t-btn,
  .fc-ws-t-hctl .fc-ws-t-btn { opacity: 1; min-width: 40px; min-height: 40px; pointer-events: auto; }
  .fc-ws-t-rowctl,
  .fc-ws-t-hctl { top: 1px; right: 2px; padding: 1px; gap: 1px; }
  /* The 320px floor widens even a 3-column table past the 270px row body, so
     the add-column chip lands outside the scroller and is untappable until the
     user first scrolls. Drop the floor on phones: a 3-col table (3 x 88px =
     264px) then fits whole, and wider tables still scroll normally. */
  .fc-ws-table { min-width: 0; }
  /* The table is wider than a phone row and its always-visible header chips
     park at the table's right edge, which is the same corner the block's own
     delete ✕ sits in (absolute right:8px). Measured: block-x at (313,336),
     "Delete column 3" chip at x291-331 with elementsFromPoint returning the
     chip as topmost, so tapping delete-block deleted a column instead.
     Park the table block's ✕ on the left edge instead: the row dots sit at
     y284 (22px tall) and this lands at y336, so the two never collide. */
  .fc-ws-twrap .fc-ws-block-x { top: 2px; right: auto; left: 2px; }
  /* columns stack vertically on phones — no horizontal overflow */
  .fc-ws-columns { flex-direction: column; padding: 2px 46px 2px 2px; align-items: stretch; }
  .fc-ws-lane + .fc-ws-lane { border-left: 0; border-top: 1px solid var(--frost-hair); }
  /* shortcut config wraps instead of overflowing on narrow lanes */
  .fc-ws-shortcut { flex-wrap: wrap; border-radius: 22px; }
  .fc-ws-sc-kind { order: 3; }
  .fc-ws-db-row { flex-wrap: wrap; }
  .fc-ws-rail {
    position: static;
    min-height: 0;
    max-height: 46vh;
    margin-left: 0;
    padding: 0 0 10px;
    border-right: 0;
    border-bottom: 1px solid var(--frost-hair);
    display: none;
  }
  .fc-ws-body.is-open .fc-ws-rail { display: flex; }
  .fc-ws-editor { padding-left: 0; }
  .fc-ws-paper { padding: 26px 20px 22px; }
  .fc-ws-title { font-size: 24px; }
  .fc-ws-path { max-width: 100%; }
}

/* ---------- attachment block: files inline on the page ----------
   Renders like any other block row (same padding, flush left). Same grammar
   as the add-block row: mono small-caps label, hairline separators, pill
   actions. Everything below resolves --frost-* tokens. */

.fc-ws-attblock {
  flex: 1;
  min-width: 0;
  /* same box as every other row — flush left, no leading space */
  padding: 5px 10px;
  border: 1px solid var(--frost-hair);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.6);
  transition: border-color 0.14s ease, background 0.14s ease;
}
.fc-ws-attblock.is-over {
  border-color: var(--frost-ice);
  background: var(--frost-ice-wash);
}

.fc-ws-atts-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.fc-ws-atts-add {
  appearance: none;
  min-height: 40px;
  padding: 0 15px;
  border: 1px solid var(--frost-hair);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.72);
  color: var(--frost-ink-2);
  font-family: var(--frost-mono);
  font-size: 10px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  cursor: pointer;
  transition: color 0.12s ease, border-color 0.12s ease, background 0.12s ease;
}
.fc-ws-atts-add:hover:not(:disabled) {
  color: var(--frost-ice-deep);
  border-color: rgba(14, 165, 233, 0.38);
  background: var(--frost-ice-wash);
}
.fc-ws-atts-add:disabled { opacity: 0.45; cursor: default; }

/* hidden picker: clicked programmatically, never laid out */
.fc-ws-atts-file { display: none; }

.fc-ws-atts-error {
  margin: 12px 0 0;
  font-size: 12.5px;
  color: var(--frost-rose);
  overflow-wrap: anywhere;
}

.fc-ws-atts-empty {
  margin: 14px 0 0;
  font-family: var(--frost-mono);
  font-size: 9.5px;
  letter-spacing: 0.2em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
}

.fc-ws-atts-list { list-style: none; margin: 12px 0 0; padding: 0; }

.fc-ws-att {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  min-height: 40px;
  padding: 4px 0;
  border-bottom: 1px solid var(--frost-hair-soft);
}
.fc-ws-att:last-child { border-bottom: 0; }

/* one line, always: a 40-char filename must never widen the sheet */
.fc-ws-att-name {
  flex: 1 1 150px;
  min-width: 0;
  font-size: 12.5px;
  color: var(--frost-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.fc-ws-att-size {
  flex: none;
  font-family: var(--frost-mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  color: var(--frost-ink-3);
}

/* actions travel together: on a 390px sheet they wrap as one group instead
   of leaving OPEN behind on the filename line */
.fc-ws-att-actions {
  flex: none;
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}

.fc-ws-att-btn {
  flex: none;
  min-height: 40px;
  min-width: 40px;
  padding: 0 13px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--frost-hair);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.72);
  color: var(--frost-ink-2);
  font-family: var(--frost-mono);
  font-size: 10px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  text-decoration: none;
  cursor: pointer;
  transition: color 0.12s ease, border-color 0.12s ease, background 0.12s ease;
}
.fc-ws-att-btn:hover {
  color: var(--frost-ice-deep);
  border-color: rgba(14, 165, 233, 0.38);
  background: var(--frost-ice-wash);
}
.fc-ws-att-btn.is-danger { color: var(--frost-rose); }
.fc-ws-att-btn.is-danger:hover { background: var(--frost-rose-wash); }
/* armed = the next click confirms; the state itself carries the warning */
.fc-ws-att-btn.is-danger.armed {
  background: var(--frost-rose-wash);
  border-color: var(--frost-rose);
}
`

/* ------------------------------------------------------------- block model */

const BLOCK_LABELS: Record<PageBlock["type"], string> = {
  paragraph: "Text",
  heading: "Heading",
  todo: "Checklist",
  bullet: "Bullet",
  divider: "Divider",
  columns: "Columns",
  table: "Table",
  database: "Database link",
  shortcut: "Shortcut",
  attachment: "Attachment",
};

const isListType = (t: PageBlock["type"]) => t === "bullet" || t === "todo";

const isTextType = (t: PageBlock["type"]): t is "paragraph" | "heading" | "todo" | "bullet" =>
  t === "paragraph" || t === "heading" || t === "todo" || t === "bullet";

/* W2 type flyout — the full family the row menu can convert into */
const TYPE_FLYOUT: Array<{ label: string; type: PageBlock["type"]; level?: 1 | 2 | 3; tag: string }> = [
  { label: "Text", type: "paragraph", tag: "TXT" },
  { label: "Heading 1", type: "heading", level: 1, tag: "H1" },
  { label: "Heading 2", type: "heading", level: 2, tag: "H2" },
  { label: "Heading 3", type: "heading", level: 3, tag: "H3" },
  { label: "Checklist", type: "todo", tag: "TODO" },
  { label: "Bullet", type: "bullet", tag: "BUL" },
  { label: "Divider", type: "divider", tag: "HR" },
  { label: "Table", type: "table", tag: "TBL" },
  { label: "Database link", type: "database", tag: "DB" },
  { label: "Shortcut", type: "shortcut", tag: "LINK" },
  { label: "Attachment", type: "attachment", tag: "FILE" },
  { label: "Columns", type: "columns", tag: "COL" },
];

/* fresh empty block factory — shape depends on the type (no flat {text} for
   structured blocks) */
function buildBlock(type: PageBlock["type"], level?: 1 | 2 | 3): PageBlock {
  if (type === "divider") return { type: "divider" };
  if (type === "columns")
    return { type: "columns", lanes: [[{ type: "paragraph", text: "" }], [{ type: "paragraph", text: "" }]] };
  if (type === "todo") return { type: "todo", text: "", checked: false };
  if (type === "table")
    return { type: "table", rows: [["", "", ""], ["", "", ""], ["", "", ""]] };
  if (type === "database") return { type: "database", databaseId: null, label: "" };
  if (type === "shortcut") return { type: "shortcut", label: "", href: "" };
  /* the block id is the join key for page_attachments.block_id (server-side
     uuid column) — mint it once here so uploads can reference it */
  if (type === "attachment") return { type: "attachment", id: crypto.randomUUID() };
  if (type === "heading") return { type: "heading", text: "", level: level ?? 1 };
  return { type, text: "" };
}

/* slash-menu entries — data + one-line description */
type SlashItem = { label: string; type: PageBlock["type"]; tag: string; hint: string; level?: 1 | 2 | 3 };

const SLASH_ITEMS: SlashItem[] = [
  { label: "Text", type: "paragraph", tag: "TXT", hint: "Plain paragraph" },
  { label: "Heading 1", type: "heading", level: 1, tag: "H1", hint: "Section heading" },
  { label: "Heading 2", type: "heading", level: 2, tag: "H2", hint: "Sub-heading" },
  { label: "Heading 3", type: "heading", level: 3, tag: "H3", hint: "Minor heading" },
  { label: "Checklist", type: "todo", tag: "TODO", hint: "Track tasks with checkboxes" },
  { label: "Bullet list", type: "bullet", tag: "BUL", hint: "Simple bullets" },
  { label: "Divider", type: "divider", tag: "HR", hint: "Full-width rule" },
  { label: "Columns", type: "columns", tag: "COL", hint: "Side-by-side columns of blocks" },
  { label: "Table", type: "table", tag: "TBL", hint: "3x3 grid, first row header" },
  { label: "Database link", type: "database", tag: "DB", hint: "Linked database card" },
  { label: "Shortcut", type: "shortcut", tag: "LINK", hint: "Button opening a URL" },
  { label: "Attachment", type: "attachment", tag: "FILE", hint: "Files, images, documents" },
];

/* caret (x, y) relative to el.offsetParent's coordinate space, approximated
   with a mirror span — good enough to anchor the slash menu */
function caretBottomLeft(el: HTMLElement): { x: number; y: number } | null {
  const ta = el as unknown as HTMLTextAreaElement;
  if (!("selectionEnd" in ta) || typeof ta.selectionEnd !== "number") return null;
  const mirror = document.createElement("div");
  const cs = window.getComputedStyle(ta);
  mirror.style.position = "absolute";
  mirror.style.visibility = "hidden";
  mirror.style.whiteSpace = "pre-wrap";
  mirror.style.wordWrap = "break-word";
  mirror.style.top = "-9999px";
  mirror.style.font = cs.font;
  mirror.style.letterSpacing = cs.letterSpacing;
  mirror.style.paddingLeft = cs.paddingLeft;
  mirror.style.paddingRight = cs.paddingRight;
  mirror.style.boxSizing = "border-box";
  mirror.style.width = `${ta.clientWidth}px`;
  const pre = document.createElement("span");
  pre.textContent = ta.value.slice(0, ta.selectionEnd);
  const post = document.createElement("span");
  post.textContent = ta.value.slice(ta.selectionEnd) || ".";
  mirror.append(pre, post);
  document.body.appendChild(mirror);
  const x = post.offsetLeft;
  const y = post.offsetTop + post.offsetHeight;
  mirror.remove();
  return { x, y };
}

/* W4 lane guard: ANY block type is allowed in a slice lane, except another
   "columns" block (which would nest infinitely). Anything we can't interpret
   is tossed. Legacy text-subset entries drop through unchanged. */
function laneGuard(b: Record<string, unknown>): LaneAtomic | null {
  if (!b || typeof b.type !== "string") return null;
  if (b.type === "columns") return null; // never nested
  if (b.type === "todo") {
    return typeof b.text === "string"
      ? { type: "todo", text: b.text, checked: b.checked === true }
      : null;
  }
  if (b.type === "paragraph" || b.type === "heading" || b.type === "bullet") {
    // heading outline level rides along when it is well-formed
    const level = b.level === 1 || b.level === 2 || b.level === 3 ? (b.level as 1 | 2 | 3) : undefined;
    return typeof b.text === "string"
      ? { type: b.type, text: b.text, ...(level ? { level } : {}) }
      : null;
  }
  if (b.type === "divider") return { type: "divider" };
  if (b.type === "table" && Array.isArray(b.rows)) {
    const rows = (b.rows as unknown[])
      .filter((r) => Array.isArray(r))
      .map((r) => (r as unknown[]).map((c) => (typeof c === "string" ? c : "")));
    if (rows.length) return { type: "table", rows };
    return null;
  }
  if (b.type === "database") {
    return {
      type: "database",
      databaseId: typeof b.databaseId === "string" ? b.databaseId : null,
      label: typeof b.label === "string" ? b.label : "",
    };
  }
  if (b.type === "shortcut") {
    return {
      type: "shortcut",
      label: typeof b.label === "string" ? b.label : "",
      href: typeof b.href === "string" ? b.href : "",
      ...(b.ticked === true ? { ticked: true as const } : {}),
    };
  }
  /* attachment blocks join page_attachments.block_id on their id — an id we
     can't parse would orphan every upload, so the block is dropped (files
     remain listable via the page-level API for re-attachment). */
  if (b.type === "attachment") {
    return typeof b.id === "string" && b.id.trim() ? { type: "attachment", id: b.id.trim() } : null;
  }
  return null;
}

function emptyLane(): LaneAtomic[] {
  return [{ type: "paragraph", text: "" }];
}

function normalizeContent(raw: unknown): PageBlock[] {
  if (!Array.isArray(raw)) return [{ type: "paragraph", text: "" }];
  const blocks: PageBlock[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const b = item as Record<string, unknown>;
    // W2: task links ride along on any block shape
    const taskLink =
      b.taskLink && typeof b.taskLink === "object"
        ? ((b.taskLink as Record<string, unknown>).boardId &&
          (b.taskLink as Record<string, unknown>).cardId
          ? {
              boardId: String((b.taskLink as Record<string, unknown>).boardId),
              cardId: String((b.taskLink as Record<string, unknown>).cardId),
              cardTitle:
                typeof (b.taskLink as Record<string, unknown>).cardTitle === "string"
                  ? (b.taskLink as { cardTitle: string }).cardTitle
                  : "",
            }
          : undefined)
        : undefined;
    const withLink = (blk: PageBlock): PageBlock => (taskLink ? { ...blk, taskLink } : blk);
    if (b.type === "divider") {
      blocks.push(withLink({ type: "divider" }));
    } else if (
      b.type === "paragraph" || b.type === "heading" || b.type === "todo" || b.type === "bullet"
    ) {
      const text = typeof b.text === "string" ? b.text : "";
      blocks.push(
        withLink(
          b.type === "todo"
            ? { type: "todo", text, checked: b.checked === true }
            : b.type === "heading" && (b.level === 2 || b.level === 3)
              ? { type: "heading", text, level: b.level }
              : { type: b.type, text },
        ),
      );
    } else if (b.type === "table" && Array.isArray(b.rows)) {
      // any rows x cols of strings; guard malformed cells
      const rows = (b.rows as unknown[])
        .filter((r) => Array.isArray(r))
        .map((r) => (r as unknown[]).map((c) => (typeof c === "string" ? c : "")));
      if (rows.length) blocks.push(withLink({ type: "table", rows }));
    } else if (b.type === "columns" && Array.isArray(b.lanes)) {
      // guard: 1..5 lanes, each lane = any block family except nested columns
      const lanes = (b.lanes as unknown[])
        .filter((lane) => Array.isArray(lane))
        .map((lane) =>
          (lane as Array<Record<string, unknown>>)
            .map(laneGuard)
            .filter((blk): blk is LaneAtomic => blk !== null),
        )
        .filter((lane) => lane.length > 0)
        .slice(0, 5);
      blocks.push({ type: "columns", lanes: lanes.length ? lanes : [emptyLane()] });
    } else if (b.type === "database") {
      blocks.push(withLink({
        type: "database",
        databaseId: typeof b.databaseId === "string" ? b.databaseId : null,
        label: typeof b.label === "string" ? b.label : "",
      }));
    } else if (b.type === "shortcut") {
      blocks.push(withLink({
        type: "shortcut",
        label: typeof b.label === "string" ? b.label : "",
        href: typeof b.href === "string" ? b.href : "",
        ticked: b.ticked === true,
      }));
    } else if (b.type === "attachment") {
      // the id is the join key for page_attachments.block_id — no id, no block
      if (typeof b.id === "string" && b.id.trim())
        blocks.push(withLink({ type: "attachment", id: b.id.trim() }));
    }
  }
  return blocks.length ? blocks : [{ type: "paragraph", text: "" }];
}

/* W2 conversion: build the replacement blocks for a type change. Text rides
   along between text-family members; non-text sources degrade gracefully
   (text -> divider keeps the text in a trailing paragraph, etc.). */
function textOfBlock(b: PageBlock): string {
  if ("text" in b) return typeof b.text === "string" ? b.text : "";
  if (b.type === "shortcut" || b.type === "database") return b.label;
  if (b.type === "table") return b.rows.flat().filter(Boolean).join(" ");
  return "";
}

function convertOne(
  src: PageBlock,
  target: PageBlock["type"],
  level?: 1 | 2 | 3,
): PageBlock[] {
  if (target === "divider") {
    const out: PageBlock[] = [{ type: "divider" }];
    if ("text" in src && src.text.trim()) out.push({ type: "paragraph", text: src.text });
    return out;
  }
  /* graceful degradation: flat-pack a slice's lanes when converting it into a
     non-slice block so its content survives */
  if (src.type === "columns") {
    const first = buildBlock(target, level);
    const rest: PageBlock[] = [];
    for (const lane of src.lanes) {
      for (const atom of lane) {
        const conv = convertOne(atom as PageBlock, target, level);
        // keep structured atoms as themselves instead of a hollow shell
        if (atom.type === "table" || atom.type === "database" || atom.type === "shortcut" || atom.type === "attachment") {
          rest.push(atom as PageBlock);
        } else {
          rest.push(...conv);
        }
      }
    }
    return [{ ...first, ...("text" in first ? { text: "" } : {}) }, ...rest];
  }
  if (target === "columns") {
    // unreachable for a columns source (handled above); wrap any other block
    const keep: LaneAtomic = src as PageBlock as LaneAtomic;
    return [{ type: "columns", lanes: [[keep], [{ type: "paragraph", text: "" }]] }];
  }
  if (target === "paragraph") {
    return [{ type: "paragraph", text: textOfBlock(src) }];
  }
  if (target === "heading") {
    return [{ type: "heading", text: textOfBlock(src), level: level ?? 1 }];
  }
  if (target === "todo") {
    return [{ type: "todo", text: textOfBlock(src), checked: src.type === "todo" ? src.checked : false }];
  }
  if (target === "bullet") {
    return [{ type: "bullet", text: textOfBlock(src) }];
  }
  if (target === "table") {
    const seed = textOfBlock(src).trim();
    return [{ type: "table", rows: [[seed, "", ""], ["", "", ""], ["", "", ""]] }];
  }
  if (target === "database") {
    return [{ type: "database", databaseId: src.type === "database" ? src.databaseId : null, label: src.type === "database" ? src.label : textOfBlock(src) }];
  }
  if (target === "shortcut") {
    return [
      {
        type: "shortcut",
        label: src.type === "shortcut" ? src.label : textOfBlock(src),
        href: src.type === "shortcut" ? src.href : "",
      },
    ];
  }
  if (target === "attachment") {
    // a fresh block id — files uploaded under the old block stay put
    return [{ type: "attachment", id: crypto.randomUUID() }];
  }
  return [src];
}

function setText(block: PageBlock, text: string): PageBlock {
  if (!("text" in block)) return { type: "paragraph", text };
  if (block.type === "todo") return { type: "todo", text, checked: block.checked };
  return { type: block.type, text };
}

/* find a tree entry (and its children) by page id */
function findEntry(entries: TreeEntry[], id: string): TreeEntry | null {
  for (const entry of entries) {
    if (entry.page.id === id) return entry;
    const hit = findEntry(entry.children, id);
    if (hit) return hit;
  }
  return null;
}

/* ----------------------------------------------------------------- the page */

export function WorkspacePage() {
  const [pages, setPages] = useState<PageNode[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [titleDraft, setTitleDraft] = useState("");
  const [contentDraft, setContentDraft] = useState<PageBlock[] | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<TreeEntry | null>(null);
  const [busy, setBusy] = useState(false);
  const [focusAt, setFocusAt] = useState({ seq: 0, index: -1 });
  // W1 inline subpage add
  const [addDraft, setAddDraft] = useState<string | null>(null);
  const [addName, setAddName] = useState("");
  // W5 multi-select (state only, nothing persisted)
  const [selMode, setSelMode] = useState(false);
  const [selIds, setSelIds] = useState<Set<number>>(new Set());
  // W2 pickers: move-to-page + link-to-task
  const [moveSel, setMoveSel] = useState<number[] | null>(null);
  const [taskSel, setTaskSel] = useState<number[] | null>(null);
  const [barFly, setBarFly] = useState(false);

  // pending autosave, held in refs so switching pages / unmount can flush it
  const saveTimerRef = useRef<number | null>(null);
  const savePageRef = useRef<string | null>(null);
  const saveBlocksRef = useRef<PageBlock[] | null>(null);

  // the title field and the page menu own their own refs
  const titleRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  /* ---------- deep links: /docs?page=<uuid> ----------
     The links API composes this href (server/src/routes/links.ts) so a related
     page can be opened from a card or an event. The id is honoured on first
     load, on every later param change, and on back/forward; an id that no
     longer resolves is dropped with a quiet notice instead of blanking the
     sheet. `appliedPageRef` holds the last id this page acted on, so a param
     we have already honoured can never be re-applied over the user's own
     selection. */
  const [searchParams, setSearchParams] = useSearchParams();
  const [linkNotice, setLinkNotice] = useState<string | null>(null);
  const [scrollToPage, setScrollToPage] = useState<string | null>(null);
  const railScrollRef = useRef<HTMLDivElement | null>(null);
  const appliedPageRef = useRef<string | null>(null);
  /* The list loader runs once, so it reads the live param through this ref
     rather than closing over searchParams (which would refetch the list on
     every navigation). */
  const pageParamRef = useRef<string | null>(searchParams.get("page"));

  const tree = useTree(pages);
  const selected = useMemo(
    () => pages.find((p) => p.id === selectedId) ?? null,
    [pages, selectedId],
  );

  /* the ancestry chain of the open page, root first — drives the path chip */
  const pathTitles = useMemo(() => {
    if (!selected) return [];
    const byId = new Map(pages.map((p) => [p.id, p]));
    const chain: string[] = [];
    const seen = new Set<string>();
    let cur: PageNode | undefined = selected;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      chain.unshift(cur.title || "Untitled");
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return chain;
  }, [pages, selected]);

  /* ---------- deep-link plumbing ---------- */

  /**
   * Select `id` from a link: expand its ancestor chain so the row is actually
   * rendered, then queue the rail scroll (the row cannot be scrolled to in the
   * same commit that expands its parents). Returns false when the id does not
   * resolve against the rows we hold.
   */
  const applyPageLink = (id: string, list: PageNode[]): boolean => {
    const hit = list.find((p) => p.id === id);
    if (!hit) return false;
    const byId = new Map(list.map((p) => [p.id, p] as const));
    const ancestors: string[] = [];
    let cur: PageNode | undefined = hit;
    for (let depth = 0; depth < 64 && cur?.parentId; depth += 1) {
      ancestors.push(cur.parentId);
      cur = byId.get(cur.parentId);
    }
    if (ancestors.length) setOpen((prev) => new Set([...prev, ...ancestors]));
    setSelectedId(hit.id);
    setDrawerOpen(false);
    setScrollToPage(hit.id);
    setLinkNotice(null);
    appliedPageRef.current = hit.id;
    return true;
  };

  /** A UI selection: state first, then the same URL the links API emits. */
  const syncPageParam = (pageId: string | null) => {
    appliedPageRef.current = pageId;
    setLinkNotice(null);
    setSearchParams(
      (prev) => {
        const current = prev.get("page");
        if (current === pageId) return prev;
        const next = new URLSearchParams(prev);
        if (pageId) next.set("page", pageId);
        else next.delete("page");
        return next;
      },
      { replace: true },
    );
  };

  const selectPage = (pageId: string) => {
    setSelectedId(pageId);
    setDrawerOpen(false);
    syncPageParam(pageId);
  };

  /* The loader stays a mount-only fetch, so it reads the live param from here
     instead of closing over searchParams. */
  useEffect(() => {
    pageParamRef.current = searchParams.get("page");
  }, [searchParams]);

  /* ---------- load: GET /api/user/pages ---------- */
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/user/pages", { credentials: "include" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as { pages?: PageNode[] };
        if (!alive) return;
        const list = Array.isArray(body.pages) ? body.pages : [];
        setPages(list);
        // expand roots that have kids
        const rootTree = buildTree(list);
        const expandable = rootTree.filter((e) => e.page.id || e.children.length > 0).map((e) => e.page.id);
        setOpen(new Set(expandable));
        const flat = flattenTree(buildTree(list));
        // A deep link outranks the default selection, and it is resolved in
        // the same commit as the list itself, so the first paint is already
        // the linked page instead of flashing the tree's first row.
        const wanted = pageParamRef.current;
        if (!wanted || !applyPageLink(wanted, list)) {
          setSelectedId(flat.length ? flat[0].id : null);
        }
      } catch (err) {
        if (alive) setLoadError(err instanceof Error ? err.message : String(err));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only fetch; the param is read via pageParamRef
  }, []);

  /* ---------- ?page=<id>: later param changes, back/forward ---------- */
  useEffect(() => {
    const wanted = searchParams.get("page");
    if (!wanted) {
      appliedPageRef.current = null;
      return;
    }
    // Already honoured — or written by this page itself — so the user's own
    // selection never gets overwritten by a stale param.
    if (appliedPageRef.current === wanted) return;
    // Nothing is known about an id until the list, or its failure, is in.
    if (loading || loadError) return;
    if (applyPageLink(wanted, pages)) return;
    // Unknown or deleted: keep the current (default) page selected, drop the
    // bad param and say so once. Marking it applied stops this effect from
    // re-firing on the removal it is about to make.
    appliedPageRef.current = wanted;
    setSearchParams(
      (prev) => {
        if (!prev.has("page")) return prev;
        const next = new URLSearchParams(prev);
        next.delete("page");
        return next;
      },
      { replace: true },
    );
    setLinkNotice("That page could not be found");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- applyPageLink only calls setters
  }, [searchParams, loading, loadError, pages, setSearchParams]);

  /* The rail scroll lands one commit after the ancestry expands: the target
     row does not exist while its parents are still collapsed. */
  useEffect(() => {
    if (!scrollToPage) return;
    const rail = railScrollRef.current;
    if (!rail) return;
    const row = rail.querySelector<HTMLElement>(`[data-page-id="${CSS.escape(scrollToPage)}"]`);
    if (!row) return;
    row.scrollIntoView({ block: "nearest" });
    setScrollToPage(null);
  }, [scrollToPage, open, selectedId]);


  /* ---------- selection -> drafts (cancels pending autosave for old page) ---------- */
  useEffect(() => {
    // flush anything still pending before switching ownership of the ref
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (savePageRef.current && saveBlocksRef.current) {
      const id = savePageRef.current;
      const blocks = saveBlocksRef.current;
      savePageRef.current = null;
      saveBlocksRef.current = null;
      void patchContent(id, blocks);
    }
    setSaveState("idle");
    setTitleDraft(selected ? selected.title : "");
    setContentDraft(selected ? normalizeContent(selected.content) : null);
  }, [selectedId, selected]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---------- the page menu closes on outside click / escape ---------- */
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  /* ---------- W5 selection clears on Escape / page switch ---------- */
  useEffect(() => {
    if (!selMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") endSel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selMode]);

  useEffect(() => {
    setSelMode(false);
    setSelIds(new Set());
  }, [selectedId]);

  /* ---------- helpers ---------- */
  const patchContent = async (id: string, blocks: PageBlock[]) => {
    setSaveState("saving");
    try {
      const res = await fetch(`/api/user/pages/${id}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: blocks }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json().catch(() => null)) as { page?: Partial<PageNode> } | null;
      const saved = body?.page ?? null;
      if (saved && typeof saved.updatedAt === "string") {
        setPages((prev) =>
          prev.map((p) =>
            p.id === id ? { ...p, content: (saved.content as PageBlock[] | null) ?? blocks, updatedAt: saved.updatedAt as string } : p,
          ),
        );
      }
      setSaveState("saved");
      window.setTimeout(() => setSaveState((s) => (s === "saved" ? "idle" : s)), 1500);
    } catch {
      setSaveState("idle");
    }
  };

  const scheduleSave = (blocks: PageBlock[]) => {
    if (!selected) return;
    savePageRef.current = selected.id;
    saveBlocksRef.current = blocks;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      const id = savePageRef.current;
      const pending = saveBlocksRef.current;
      savePageRef.current = null;
      saveBlocksRef.current = null;
      if (id && pending) void patchContent(id, pending);
    }, 800);
  };

  const patchMeta = async (id: string, body: Record<string, unknown>, apply?: (p: PageNode) => PageNode) => {
    try {
      const res = await fetch(`/api/user/pages/${id}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (res.ok) {
        const saved = (await res.json().catch(() => null)) as Partial<PageNode> | null;
        setPages((prev) =>
          prev.map((p) => (p.id === id ? apply ? apply(p) : p : p)),
        );
        if (saved && typeof saved.updatedAt === "string") {
          setPages((prev) => prev.map((p) => (p.id === id ? { ...p, updatedAt: saved.updatedAt as string } : p)));
        }
        return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  /* ---------- title: editable, saved on blur ---------- */
  const commitTitle = async () => {
    if (!selected) return;
    const next = titleDraft.trim() || "Untitled";
    if (next === selected.title) return;
    if (titleDraft !== next) setTitleDraft(next);
    setPages((prev) => prev.map((p) => (p.id === selected.id ? { ...p, title: next } : p)));
    await patchMeta(selected.id, { title: next });
  };

  /* ---------- create: POST /api/user/pages ---------- */
  const addPage = async (parentId?: string, name?: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const siblings = pages.filter((p) => (p.parentId ?? null) === (parentId ?? null));
      const position = siblings.reduce((max, p) => Math.max(max, p.position), -1) + 1;
      const res = await fetch("/api/user/pages", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parentId, title: name ?? "Untitled", position }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { page?: PageNode };
      if (!body.page) throw new Error("no page in response");
      const page = body.page;
      setPages((prev) => [
        ...prev,
        { ...page, parentId: page.parentId ?? null, icon: page.icon ?? null, content: page.content ?? null },
      ]);
      if (parentId) setOpen((prev) => new Set(prev).add(parentId));
      setSelectedId(page.id);
      syncPageParam(page.id);
      setDrawerOpen(false);
      setAddDraft(null);
      setAddName("");
    } catch {
      setLoadError("Could not create the page. Try again.");
      window.setTimeout(() => setLoadError(null), 4000);
    } finally {
      setBusy(false);
    }
  };

  /* ---------- rename in place ---------- */
  const commitRename = async (page: PageNode, draft: string) => {
    setRenaming(null);
    const next = draft.trim() || "Untitled";
    if (next === page.title) return;
    setPages((prev) => prev.map((p) => (p.id === page.id ? { ...p, title: next } : p)));
    await patchMeta(page.id, { title: next });
  };

  /* ---------- delete: DELETE /api/user/pages/:id (server cascades) ---------- */
  const confirmDelete = async () => {
    const target = deleteTarget;
    setDeleteTarget(null);
    if (!target) return;
    try {
      const res = await fetch(`/api/user/pages/${target.page.id}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (res.ok || res.status === 404) {
        const removed = new Set(flattenTree(buildTree([target.page])).map((p) => p.id));
        setPages((prev) => prev.filter((p) => !removed.has(p.id)));
        if (selectedId && removed.has(selectedId)) {
          const remaining = flattenTree(buildTree(pages.filter((p) => !removed.has(p.id))));
          const next = remaining.length ? remaining[0].id : null;
          setSelectedId(next);
          // Keep the URL honest: the param must not point at a deleted page.
          syncPageParam(next);
        }
      }
    } catch {
      setLoadError("Could not delete the page. Try again.");
      window.setTimeout(() => setLoadError(null), 4000);
    }
  };

  /* ---------- open page from an internal shortcut: select it in the tree,
     expand its ancestry, fold the mobile drawer ---------- */
  const openPage = (pageId: string) => {
    if (!pages.some((p) => p.id === pageId)) return;
    // expand the ancestry so the tree shows where we landed
    const byId = new Map(pages.map((p) => [p.id, p]));
    const expand = new Set(open);
    let cur: PageNode | undefined = byId.get(pageId);
    while (cur?.parentId) {
      expand.add(cur.parentId);
      cur = byId.get(cur.parentId);
    }
    setOpen(expand);
    setSelectedId(pageId);
    // Opening a page from an internal shortcut is a UI selection: mirror it
    // in the URL so refresh / share lands on the same page.
    syncPageParam(pageId);
    setDrawerOpen(false);
  };

  const addParagraphAfter = (index: number) => {
    setContentDraft((prev) => {
      const base = prev ?? normalizeContent(null);
      const blocks = base.slice();
      blocks.splice(index + 1, 0, { type: "paragraph", text: "" });
      setFocusAt((prevF) => ({ seq: prevF.seq + 1, index: index + 1 }));
      scheduleSave(blocks);
      return blocks;
    });
  };

  /* ---------- block handlers ---------- */
  const changeBlock = (index: number, next: PageBlock) => {
    setContentDraft((prev) => {
      if (!prev) return prev;
      const blocks = prev.slice();
      blocks[index] = next;
      scheduleSave(blocks);
      return blocks;
    });
  };

  const enterBlock = (index: number, el: HTMLTextAreaElement) => {
    const at = el.selectionStart;
    setContentDraft((prev) => {
      if (!prev) return prev;
      const cur = prev[index];
      const blocks = prev.slice();
      const spawn: PageBlock = isListType(cur.type)
        ? cur.type === "todo"
          ? { type: "todo", text: "", checked: false }
          : { type: "bullet", text: "" }
        : { type: "paragraph", text: "" };
      blocks.splice(index + 1, 0, spawn);
      setFocusAt((prevF) => ({ seq: prevF.seq + 1, index: index + 1 }));
      scheduleSave(blocks);
      return blocks;
    });
    void at;
  };

  const backOnEmpty = (index: number, el: HTMLTextAreaElement) => {
    setContentDraft((prev) => {
      if (!prev) return prev;
      const cur = prev[index];
      if (prev.length === 1 || index === 0) return prev;
      // mid-text backspace is default browser behaviour — we only act when the
      // caret sits at position 0 of an empty block
      if (!el) return prev;
      const curText = "text" in cur ? cur.text : "";
      if (el.selectionStart !== 0 || el.selectionEnd !== 0 || curText !== "") return prev;
      const pb = prev[index - 1];
      // empty bodyless blocks (bullet / checklist / heading) splice OUT entirely
      if (cur.type === "bullet" || cur.type === "heading" || isListType(cur.type)) {
        const blocks = prev.slice();
        blocks.splice(index, 1);
        setFocusAt((prevF) => ({ seq: prevF.seq + 1, index: index - 1 }));
        scheduleSave(blocks);
        return blocks;
      }
      if (cur.type !== "paragraph") return prev;
      if (pb.type === "divider" || !isTextType(pb.type)) return prev;
      const pbText = "text" in pb ? pb.text : "";
      const merged: PageBlock =
        pb.type === "todo"
          ? { type: "todo", text: pbText, checked: pb.checked }
          : pb.type === "bullet"
            ? { type: "bullet", text: pbText }
            : { type: pb.type as "paragraph" | "heading", text: pbText };
      const blocks = prev.slice();
      blocks.splice(index - 1, 2, merged);
      setFocusAt((prevF) => ({ seq: prevF.seq + 1, index: index - 1 }));
      scheduleSave(blocks);
      return blocks;
    });
  };

  const setBlockType = (index: number, type: PageBlock["type"], level?: 1 | 2 | 3) => {
    setContentDraft((prev) => {
      if (!prev) return prev;
      const blocks = prev.slice();
      const next = convertOne(blocks[index], type, level);
      // a text -> divider conversion demotes the text into a trailing paragraph
      blocks.splice(index, 1, ...next);
      if (isTextType(next[0].type)) {
        setFocusAt((prevF) => ({ seq: prevF.seq + 1, index }));
      }
      scheduleSave(blocks);
      return blocks;
    });
  };

  const removeBlock = (index: number) => {
    setContentDraft((prev) => {
      if (!prev) return prev;
      const blocks = prev.slice();
      blocks.splice(index, 1);
      const next = blocks.length
        ? blocks
        : [{ type: "paragraph", text: "" } as PageBlock];
      setFocusAt((prevF) => ({ seq: prevF.seq + 1, index: Math.min(index, next.length - 1) }));
      scheduleSave(next);
      return next;
    });
  };

  /* ---------- W2/W5 bulk operations ---------- */

  const applyBlocks = (fn: (blocks: PageBlock[]) => PageBlock[]) => {
    setContentDraft((prev) => {
      if (!prev) return prev;
      const blocks = fn(prev.slice());
      scheduleSave(blocks);
      return blocks;
    });
  };

  const reorderBlocks = (from: number, to: number) => {
    applyBlocks((blocks) => {
      if (from === to || from < 0 || from >= blocks.length) return blocks;
      const next = blocks.slice();
      const toIdx = Math.max(0, Math.min(next.length, to));
      const [moved] = next.splice(from, 1);
      next.splice(from < to ? toIdx - 1 : toIdx, 0, moved);
      return next;
    });
  };

  const convertIndices = (indices: number[], type: PageBlock["type"], level?: 1 | 2 | 3) => {
    const sorted = [...indices].sort((a, b) => b - a);
    applyBlocks((blocks) => {
      let next = blocks.slice();
      for (const index of sorted) {
        if (!next[index]) continue;
        const replacement = convertOne(next[index], type, level);
        next.splice(index, 1, ...replacement);
      }
      return next;
    });
    setSelIds(new Set());
    setSelMode(false);
  };

  const removeIndices = (indices: number[]) => {
    const sorted = [...indices].sort((a, b) => b - a);
    if (!sorted.length) return;
    setContentDraft((prev) => {
      if (!prev) return prev;
      let blocks = prev.slice();
      for (const index of sorted) blocks.splice(index, 1);
      if (!blocks.length) blocks = [{ type: "paragraph", text: "" } as PageBlock];
      setSelIds(new Set());
      setSelMode(false);
      scheduleSave(blocks);
      return blocks;
    });
  };

  /** W2: move block(s) to another existing page (whole-array write on both). */
  const moveBlocksTo = async (indices: number[], targetId: string) => {
    if (!selected) return;
    const own = contentDraft;
    if (!own) return;
    const sorted = [...indices].sort((a, b) => b - a);
    const moving = indices.map((i) => own[i]).filter(Boolean);
    if (!moving.length || targetId === selected.id) return;
    let blocks = own.slice();
    for (const index of sorted) blocks.splice(index, 1);
    if (!blocks.length) blocks = [{ type: "paragraph", text: "" } as PageBlock];
    setContentDraft(blocks);
    setMoveSel(null);
    setSelIds(new Set());
    setSelMode(false);
    try {
      await patchContent(selected.id, blocks);
      const target = pages.find((p) => p.id === targetId);
      if (!target) throw new Error("target missing");
      const merged = [...normalizeContent(target.content), ...moving];
      const res = await fetch(`/api/user/pages/${targetId}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: merged }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setPages((prev) =>
        prev.map((p) => (p.id === targetId ? { ...p, content: merged } : p)),
      );
      setLoadError(null);
    } catch {
      setLoadError("Could not move the block to the other page. Try again.");
      window.setTimeout(() => setLoadError(null), 4000);
    }
  };

  const toggleSel = (index: number) => {
    setSelMode(true);
    setSelIds((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      if (!next.size) setSelMode(false);
      return next;
    });
  };

  const endSel = () => {
    setSelMode(false);
    setSelIds(new Set());
  };


  const addBlockOfType = (type: PageBlock["type"]) => {
    setContentDraft((prev) => {
      const base = prev ?? normalizeContent(null);
      const blocks = base.slice();
      const spawn: PageBlock = buildBlock(type);
      blocks.push(spawn);
      setFocusAt((prevF) => ({ seq: prevF.seq + 1, index: blocks.length - 1 }));
      scheduleSave(blocks);
      return blocks;
    });
  }

  /* ---------- table block mutations (rows x cols, 1x1 minimum) ---------- */
  const tableMutate = (
    index: number,
    fn: (rows: string[][]) => string[][] | null,
  ) => {
    setContentDraft((prev) => {
      if (!prev) return prev;
      const cur = prev[index];
      if (!cur || cur.type !== "table") return prev;
      const rows = fn(cur.rows.map((r) => r.slice()));
      if (!rows) return prev;
      const blocks = prev.slice();
      blocks[index] = { type: "table", rows };
      scheduleSave(blocks);
      return blocks;
    });
  };

  const setCell = (index: number, r: number, c: number, v: string) =>
    tableMutate(index, (rows) => {
      if (!rows[r]) return null;
      rows[r][c] = v;
      return rows;
    });

  const addRow = (index: number, after: number) =>
    tableMutate(index, (rows) => {
      const width = rows[0]?.length ?? 1;
      rows.splice(after + 1, 0, Array.from({ length: width }, () => ""));
      return rows;
    });

  const addCol = (index: number) =>
    tableMutate(index, (rows) => rows.map((r) => [...r, ""]));

  const delRow = (index: number, at: number) =>
    tableMutate(index, (rows) => (rows.length <= 1 ? null : rows.filter((_, i) => i !== at)));

  const delCol = (index: number, at: number) =>
    tableMutate(index, (rows) =>
      rows.length && rows.every((r) => r.length > 1)
        ? rows.map((r) => r.filter((_, j) => j !== at))
        : null,
    );

  /* ---------- head actions ---------- */
  const focusTitle = () => {
    const field = titleRef.current;
    if (!field) return;
    field.focus();
    field.select();
  };

  if (loading) {
    return (
      <div className="fc-page fc-ws">
        <style>{PAGE_CSS}</style>
        <header className="fc-head fc-ws-head">
          <div className="fc-ws-head-main">
            <h1 className="fc-title">Workspace</h1>
          </div>
        </header>
        <div className="fc-body fc-ws-body">
          <div className="fc-ws-empty">
            <div className="fc-ws-empty-panel">
              <span className="fc-ws-empty-hint">Loading workspace pages</span>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const childCount = deleteTarget ? countDescendants(deleteTarget) : 0;
  const selectedEntry = selected ? findEntry(tree, selected.id) : null;

  return (
    <div className="fc-page fc-ws">
      <style>{PAGE_CSS}</style>

      <header className="fc-head fc-ws-head">
        <div className="fc-ws-head-main">
          <h1 className="fc-title">Workspace</h1>
          <span className="fc-subtitle fc-ws-sub">Nested pages, autosaved blocks.</span>
        </div>

        <span
          className={`fc-ws-path${pathTitles.length ? "" : " is-empty"}`}
          title={pathTitles.length ? pathTitles.join(" / ") : "Pages"}
        >
          <span className="fc-ws-path-root">Pages</span>
          {pathTitles.map((title, i) => (
            <span key={`${i}-${title}`} className="fc-ws-path-item">
              <span className="fc-ws-path-sep" aria-hidden="true">
                /
              </span>
              <span className={i === pathTitles.length - 1 ? "fc-ws-path-cur" : undefined}>
                {title}
              </span>
            </span>
          ))}
        </span>

        <div className="fc-ws-actions">
          <span className={`fc-ws-save${saveState === "saved" ? " on" : ""}`} aria-live="polite">
            {saveState === "saving" ? "Saving" : saveState === "saved" ? "Saved" : ""}
          </span>

          <button
            type="button"
            className="fc-ws-icon-btn fc-ws-drawer-btn"
            aria-expanded={drawerOpen}
            aria-label={drawerOpen ? "Hide pages" : "Show pages"}
            title={drawerOpen ? "Hide pages" : "Show pages"}
            onClick={() => setDrawerOpen((d) => !d)}
          >
            {drawerOpen ? "\u00D7" : "\u2630"}
          </button>

          <button
            type="button"
            className="btn btn-primary fc-ws-new"
            onClick={() => void addPage()}
            disabled={busy}
          >
            New page
          </button>

          <div className="fc-ws-menu" ref={menuRef}>
            <button
              type="button"
              className="fc-ws-menu-btn"
              aria-label="Page actions"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              title="Page actions"
              onClick={() => setMenuOpen((v) => !v)}
            >
              {"\u22EF"}
            </button>
            {menuOpen && (
              <div className="fc-ws-menu-pop" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  className="fc-ws-menu-item"
                  disabled={!selected}
                  onClick={() => {
                    setMenuOpen(false);
                    if (selected) {
                      setAddDraft(selected.id);
                      setAddName("");
                      setOpen((prev) => new Set(prev).add(selected.id));
                    }
                  }}
                >
                  Add sub-page
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="fc-ws-menu-item"
                  disabled={!selected}
                  onClick={() => {
                    setMenuOpen(false);
                    focusTitle();
                  }}
                >
                  Rename page
                </button>
                <div className="fc-ws-menu-sep" role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  className="fc-ws-menu-item danger"
                  disabled={!selectedEntry}
                  onClick={() => {
                    setMenuOpen(false);
                    if (selectedEntry) setDeleteTarget(selectedEntry);
                  }}
                >
                  Delete page
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {loadError && <p className="error-text fc-ws-error">{loadError}</p>}
      {linkNotice && (
        <p className="fc-ws-note" role="status">
          {linkNotice}
        </p>
      )}

      <div className={`fc-body fc-ws-body${drawerOpen ? " is-open" : ""}`}>
        <aside className="fc-ws-rail" aria-label="Page tree">
          <div className="fc-ws-rail-head">
            <span className="fc-ws-cap">Pages</span>
            <button
              type="button"
              className="fc-ws-icon-btn"
              title="New top-level page"
              aria-label="New top-level page"
              onClick={() => void addPage()}
            >
              +
            </button>
          </div>

          <div className="fc-ws-rail-scroll" role="tree" ref={railScrollRef}>
            {tree.length === 0 ? (
              <p className="fc-ws-rail-empty">No pages yet</p>
            ) : (
              tree.map((entry) => (
                <TreeNode
                  key={entry.page.id}
                  entry={entry}
                  depth={0}
                  selectedId={selectedId}
                  open={open}
                  renaming={renaming}
                  addDraft={addDraft}
                  addName={addName}
                  onAddName={setAddName}
                  onToggle={(id) => toggleNode(id, setOpen)}
                  onSelect={selectPage}
                  onInlineAdd={(pid) => {
                    setAddDraft(pid);
                    setAddName("");
                    setOpen((prev) => new Set(prev).add(pid));
                  }}
                  onInlineCommit={(pid, name) => void addPage(pid, name)}
                  onInlineCancel={() => {
                    setAddDraft(null);
                    setAddName("");
                  }}
                  onStartRename={setRenaming}
                  onRenameCommit={(page, draft) => void commitRename(page, draft)}
                  onAskDelete={setDeleteTarget}
                />
              ))
            )}
          </div>

          <button
            type="button"
            className="fc-ws-rail-new"
            onClick={() => void addPage()}
            disabled={busy}
          >
            + New page
          </button>
        </aside>

        <main className="fc-ws-editor">
          {!selected ? (
            <div className="fc-ws-empty">
              <div className="fc-ws-empty-panel">
                <span className="fc-ws-empty-hint">No page selected</span>
                <h2 className="fc-ws-empty-title">The sheet is blank</h2>
                <p className="fc-ws-empty-sub">
                  Pick a page in the rail (Pages), or start a fresh one.
                </p>
                <button
                  type="button"
                  className="btn fc-ws-ghost"
                  onClick={() => void addPage()}
                  disabled={busy}
                >
                  New page
                </button>
              </div>
            </div>
          ) : (
            <article className="fc-ws-paper">
              <input
                ref={titleRef}
                className="fc-ws-title"
                value={titleDraft}
                placeholder="Untitled"
                aria-label="Page title"
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() => void commitTitle()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                  if (e.key === "Escape") setTitleDraft(selected.title);
                }}
              />
              {contentDraft && (
                <div className="fc-ws-blocks">
                  {selMode && (
                    <div className="fc-ws-selbar" role="toolbar" aria-label="Selection actions">
                      <span className="fc-ws-selbar-n">{selIds.size} selected</span>
                      <button type="button" className="fc-ws-mtool" onClick={() => setBarFly((v) => !v)}>
                        Change type
                      </button>
                      <button type="button" className="fc-ws-mtool" onClick={() => setMoveSel(Array.from(selIds))}>
                        Move to page
                      </button>
                      <button type="button" className="fc-ws-mtool is-danger" onClick={() => { removeIndices(Array.from(selIds)); }}>
                        Delete
                      </button>
                      <button type="button" className="fc-ws-mtool" onClick={endSel}>
                        Cancel
                      </button>
                      {barFly && (
                        <div className="fc-ws-selbar-fly" role="menu">
                          {TYPE_FLYOUT.map((item) => (
                            <button
                              key={`${item.type}-${item.label}`}
                              type="button"
                              role="menuitem"
                              className="fc-ws-menu-item"
                              onClick={() => {
                                convertIndices(Array.from(selIds), item.type, item.level);
                                setBarFly(false);
                              }}
                            >
                              <span className="fc-ws-slash-tag">{item.tag}</span> {item.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                  {contentDraft.map((block, index) => (
                    <BlockRow
                      key={index}
                      block={block}
                      index={index}
                      count={contentDraft.length}
                      pageId={selected.id}
                      focusAt={focusAt}
                      onChange={changeBlock}
                      onEnter={enterBlock}
                      onBackEmpty={backOnEmpty}
                      onConvert={setBlockType}
                      onRemove={removeBlock}
                      onAddAfter={addParagraphAfter}
                      onSetCell={setCell}
                      onAddRow={addRow}
                      onAddCol={addCol}
                      onDelRow={delRow}
                      onDelCol={delCol}
                      pages={pages}
                      onOpenPage={openPage}
                      selMode={selMode}
                      isSel={selIds.has(index)}
                      onToggleSel={toggleSel}
                      onMove={(i) => setMoveSel([i])}
                      onDragReorder={reorderBlocks}
                      onLinkTask={(i) => setTaskSel([i])}
                    />
                  ))}
                  <div className="fc-ws-inserts">
                    <span className="fc-ws-insert-label">Add block</span>
                    {(Object.keys(BLOCK_LABELS) as Array<PageBlock["type"]>).map((type) => (
                      <button
                        key={type}
                        type="button"
                        className="fc-ws-mtool"
                        onClick={() => addBlockOfType(type)}
                      >
                        {BLOCK_LABELS[type]}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </article>
          )}
        </main>
      </div>

      {moveSel && (
        <PagePickerModal
          title="Move blocks to page"
          pages={pages.map((p) => ({ id: p.id, title: p.title, icon: p.icon }))}
          excludeId={selected?.id ?? null}
          onClose={() => setMoveSel(null)}
          onPick={(pageId) => void moveBlocksTo(moveSel, pageId)}
        />
      )}
      {taskSel && contentDraft && (
        <LinkTaskModal
          onPick={(link) => {
            for (const i of taskSel) {
              const blk = contentDraft[i];
              if (blk) changeBlock(i, { ...blk, taskLink: link });
            }
            setTaskSel(null);
          }}
          onUnlink={() => {
            for (const i of taskSel) {
              const blk = contentDraft[i];
              if (blk?.taskLink) changeBlock(i, stripLink(blk));
            }
            setTaskSel(null);
          }}
          linked={taskSel.some((i) => contentDraft[i]?.taskLink)}
        />
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Delete page"
          message={
            childCount > 0
              ? `Delete "${deleteTarget.page.title}"? This also deletes all child pages (${childCount} sub-page${childCount === 1 ? "" : "s"} behind it). This cannot be undone.`
              : `Delete "${deleteTarget.page.title}"? This cannot be undone.`
          }
          confirmLabel="Delete"
          onConfirm={() => void confirmDelete()}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}

type OnToggle = (id: string) => void;

/* -------------------------------------------------------- attachments block
   Documents attached to the open workspace page (/docs only — cards stay
   links-only). Rows follow the fc-ws chrome: mono small-caps labels, hairline
   separators, and arm-then-confirm removal (same contract as the card pane's
   danger button: the first click arms, the second deletes, and the arm
   expires on its own so a stray later click can't remove anything).
   Server: routes/pageAttachments.ts. */

type PageAttachment = {
  id: string;
  filename: string;
  mime: string;
  size: number;
  /** Owning attachment block (uuid); null = legacy page-level file. */
  blockId: string | null;
  createdAt: string;
};

const ATTACH_MAX_BYTES = 25 * 1024 * 1024;

/** Mirrors the server allowlist — checked here for instant feedback, and
    always again server-side (svg/html/js are not here for a reason). */
const ATTACH_EXT = [
  "pdf", "png", "jpg", "jpeg", "gif", "webp", "txt", "csv", "md", "json",
  "zip", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
];
const ATTACH_EXT_SET = new Set(ATTACH_EXT);
const ATTACH_ACCEPT = ATTACH_EXT.map((e) => `.${e}`).join(",");

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

/* The inline attachment block (Notion-style): lists the page's files that
   carry THIS block's id, uploads new ones tagged with it, and lets a file be
   removed (armed, then confirmed). Files are never deleted with the block —
   removing the block only unlists them; they stay on the page's file list. */
function AttachmentBlockView({
  pageId,
  blockId,
  onRemove,
}: {
  pageId: string;
  blockId: string;
  /** remove the whole attachment block (files stay on the page list) */
  onRemove?: () => void;
}) {
  const [items, setItems] = useState<PageAttachment[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [armedId, setArmedId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dragDepth = useRef(0);

  /* Reload on every page change; a failed list is an inline error, not a
     dead block — the ATTACH action still works and re-fetches on success. */
  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    setArmedId(null);
    setDragOver(false);
    dragDepth.current = 0;
    (async () => {
      try {
        const res = await fetch(`/api/user/pages/${pageId}/attachments`, {
          credentials: "include",
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as { attachments?: PageAttachment[] };
        if (alive)
          setItems(
            (Array.isArray(body.attachments) ? body.attachments : []).filter(
              (a) => a.blockId === blockId,
            ),
          );
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : "Could not load files.");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [pageId, blockId]);

  /* An armed delete disarms itself, so a stray later click can't delete. */
  useEffect(() => {
    if (!armedId) return;
    const timer = window.setTimeout(() => setArmedId(null), 4000);
    return () => window.clearTimeout(timer);
  }, [armedId]);

  const refresh = async () => {
    const res = await fetch(`/api/user/pages/${pageId}/attachments`, { credentials: "include" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { attachments?: PageAttachment[] };
    setItems(
      (Array.isArray(body.attachments) ? body.attachments : []).filter((a) => a.blockId === blockId),
    );
  };

  async function uploadFiles(files: File[]) {
    if (!files.length || uploading) return;
    setError(null);

    const accepted: File[] = [];
    for (const file of files) {
      const parts = file.name.split(".");
      const ext = parts.length > 1 ? (parts[parts.length - 1] ?? "").toLowerCase() : "";
      if (file.size > ATTACH_MAX_BYTES) {
        setError(`"${file.name}" is larger than 25 MB.`);
      } else if (!ATTACH_EXT_SET.has(ext)) {
        setError(`.${ext || "?"} files are not supported.`);
      } else {
        accepted.push(file);
      }
    }
    if (!accepted.length) return;

    setUploading(true);
    try {
      for (const file of accepted) {
        const form = new FormData();
        form.append("file", file, file.name);
        /* tag the upload with this block so it renders here, not loose */
        form.append("blockId", blockId);
        const res = await fetch(`/api/user/pages/${pageId}/attachments`, {
          method: "POST",
          body: form,
          credentials: "include",
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { message?: string } | null;
          throw new Error(body?.message ?? `Upload failed (HTTP ${res.status}).`);
        }
      }
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed. Try again.");
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function removeAttachment(id: string) {
    if (armedId !== id) {
      setArmedId(id);
      return;
    }
    setArmedId(null);
    try {
      const res = await fetch(`/api/user/attachments/${id}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove that file.");
    }
  }

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    dragDepth.current = 0;
    setDragOver(false);
    const dropped = Array.from(e.dataTransfer?.files ?? []);
    void uploadFiles(dropped);
  };

  return (
    <div
      className={`fc-ws-attblock${dragOver ? " is-over" : ""}`}
      aria-label="Attachment block"
      onDragEnter={(e) => {
        e.preventDefault();
        dragDepth.current += 1;
        setDragOver(true);
      }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={(e) => {
        e.preventDefault();
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) setDragOver(false);
      }}
      onDrop={onDrop}
    >
      {onRemove ? (
        <button
          type="button"
          className="fc-ws-block-x"
          title="Remove attachment block"
          aria-label="Remove attachment block"
          onClick={onRemove}
        >
          {"\u00D7"}
        </button>
      ) : null}
      <div className="fc-ws-atts-head">
        <button
          type="button"
          className="fc-ws-atts-add"
          disabled={uploading}
          onClick={() => inputRef.current?.click()}
        >
          {uploading ? "Uploading" : "+ Attach"}
        </button>
        <input
          ref={inputRef}
          className="fc-ws-atts-file"
          type="file"
          multiple
          accept={ATTACH_ACCEPT}
          aria-label="Choose files to attach"
          onChange={(e) => {
            const picked = Array.from(e.target.files ?? []);
            e.target.value = "";
            void uploadFiles(picked);
          }}
        />
      </div>

      {error && (
        <p className="fc-ws-atts-error" role="alert">
          {error}
        </p>
      )}

      {loading ? (
        <p className="fc-ws-atts-empty">Loading</p>
      ) : items.length === 0 ? (
        <p className="fc-ws-atts-empty">No files yet</p>
      ) : (
        <ul className="fc-ws-atts-list">
          {items.map((att) => {
            const armed = armedId === att.id;
            return (
              <li className="fc-ws-att" key={att.id}>
                <span className="fc-ws-att-name" title={att.filename}>
                  {att.filename}
                </span>
                <span className="fc-ws-att-size">{formatBytes(att.size)}</span>
                <span className="fc-ws-att-actions">
                  <a
                    className="fc-ws-att-btn"
                    href={`/api/user/attachments/${att.id}/file`}
                    target="_blank"
                    rel="noreferrer"
                    title={`Open ${att.filename}`}
                  >
                    Open
                  </a>
                  <button
                    type="button"
                    className={`fc-ws-att-btn is-danger${armed ? " armed" : ""}`}
                    aria-label={armed ? `Confirm remove ${att.filename}` : `Remove ${att.filename}`}
                    title={armed ? "Click again to remove" : "Remove"}
                    onClick={() => void removeAttachment(att.id)}
                  >
                    {armed ? "Confirm" : "Remove"}
                  </button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}


function toggleNode(id: string, set: React.Dispatch<React.SetStateAction<Set<string>>>) {
  set((prev) => {
    const next = new Set(prev);
    if (!next.delete(id)) next.add(id);
    return next;
  });
}

/* ---------------------------------------------------------------- tree node */

function TreeNode(props: {
  entry: TreeEntry;
  depth: number;
  selectedId: string | null;
  open: Set<string>;
  renaming: string | null;
  addDraft: string | null;
  addName: string;
  onAddName: (name: string) => void;
  onToggle: (id: string) => void;
  onSelect: (id: string) => void;
  onInlineAdd: (parentId: string) => void;
  onInlineCommit: (parentId: string, name: string) => void;
  onInlineCancel: () => void;
  onStartRename: (id: string) => void;
  onRenameCommit: (page: PageNode, draft: string) => void;
  onAskDelete: (entry: TreeEntry) => void;
  setOpen?: React.Dispatch<React.SetStateAction<Set<string>>>;
}) {
  const { entry, depth, selectedId, open, renaming, addDraft, addName } = props;
  const { page, children } = entry;
  const hasKids = children.length > 0;
  const expanded = open.has(page.id);
  const editing = renaming === page.id;
  const adding = addDraft === page.id;
  const [draft, setDraft] = useState(page.title);

  useEffect(() => {
    if (editing) setDraft(page.title);
  }, [editing, page.title]);

  const commitInline = () => {
    const name = addName.trim();
    if (name) props.onInlineCommit(page.id, name);
    else props.onInlineCancel();
  };

  return (
    <>
      <div
        className={`fc-ws-row${selectedId === page.id ? " is-active" : ""}`}
        style={{ paddingLeft: 10 + depth * 15 }}
        role="treeitem"
        data-page-id={page.id}
        aria-selected={selectedId === page.id || undefined}
        aria-expanded={hasKids ? expanded : undefined}
      >
        {/* W1: Notion-style triangle — always present, subtle when there are no
            children to reveal, toggles the children list */}
        <button
          type="button"
          className={`fc-ws-caret${hasKids ? "" : " is-empty"}`}
          aria-label={hasKids ? (expanded ? `Collapse ${page.title}` : `Expand ${page.title}`) : `${page.title} has no sub-pages`}
          aria-disabled={!hasKids}
          onClick={() => {
            if (hasKids) props.onToggle(page.id);
          }}
        >
          <span style={{ display: "inline-block", transform: expanded ? "rotate(90deg)" : "none" }}>
            {"\u25B8"}
          </span>
        </button>
        {editing ? (
          <input
            className="fc-ws-label-input"
            value={draft}
            autoFocus
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => props.onRenameCommit(page, draft)}
            onKeyDown={(e) => {
              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
              if (e.key === "Escape") {
                setDraft(page.title);
                props.onStartRename("");
              }
              e.stopPropagation();
            }}
          />
        ) : (
          <button
            type="button"
            className="fc-ws-label"
            title={`${page.title} (double-click to rename)`}
            onClick={() => props.onSelect(page.id)}
            onDoubleClick={() => props.onStartRename(page.id)}
          >
            {page.icon ? <span className="fc-ws-row-icon">{page.icon}</span> : null}
            <span className="fc-ws-row-name">{page.title || "Untitled"}</span>
            {hasKids && !expanded ? (
              <span className="fc-ws-row-count">{String(children.length).padStart(2, "0")}</span>
            ) : null}
          </button>
        )}
        {!editing && (
          <button
            type="button"
            className="fc-ws-row-btn fc-ws-row-addbtn"
            title={`Add a sub-page inside ${page.title || "Untitled"}`}
            aria-label={`Add a sub-page inside ${page.title || "Untitled"}`}
            onClick={() => props.onInlineAdd(page.id)}
          >
            +
          </button>
        )}
        {!editing && (
          <button
            type="button"
            className="fc-ws-row-btn"
            title={`Rename ${page.title || "Untitled"}`}
            onClick={() => props.onStartRename(page.id)}
          >
            {"\u270E"}
          </button>
        )}
        {!editing && (
          <button
            type="button"
            className="fc-ws-row-btn is-danger"
            title={`Delete ${page.title || "Untitled"}`}
            onClick={() => props.onAskDelete(entry)}
          >
            {"\u00D7"}
          </button>
        )}
      </div>
      {/* W1: the inline new-subpage row — name is typed in flow, Notion-style */}
      {adding && (
        <div className="fc-ws-row-inline" style={{ paddingLeft: 10 + (depth + 1) * 15 }}>
          <span className="fc-ws-caret-ph" />
          <input
            className="fc-ws-label-input"
            value={addName}
            autoFocus
            placeholder="Name the page, press Enter"
            aria-label="New sub-page name"
            onChange={(e) => props.onAddName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                commitInline();
              }
              if (e.key === "Escape") props.onInlineCancel();
              e.stopPropagation();
            }}
            onBlur={() => commitInline()}
          />
        </div>
      )}
      {expanded &&
        hasKids &&
        children.map((child) => (
          <TreeNode
            key={child.page.id}
            {...props}
            entry={child}
            depth={depth + 1}
          />
        ))}
    </>
  );
}

/* ---------------------------------------------------------------- block row */

type OnEnter = (index: number, el: HTMLTextAreaElement) => void;
type OnBack = (index: number, el: HTMLTextAreaElement) => void;
type OnChange = (index: number, next: PageBlock) => void;

/* table cell — contentEditable with props synced only on mismatch so the
   caret survives every re-render driven by autosave state. `overlay` hosts the
   hover/focus row controls: absolutely positioned, so column widths never move
   when they appear. */
function TableCell(props: {
  text: string;
  header: boolean;
  onInput: (v: string) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  overlay?: React.ReactNode;
}) {
  const { header } = props;
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (el && el.textContent !== props.text) el.textContent = props.text;
  }, [props.text]);
  return (
    <td className={header ? "is-head" : undefined}>
      <div
        ref={ref}
        className="fc-ws-cell"
        contentEditable
        suppressContentEditableWarning
        spellCheck={false}
        role="textbox"
        onInput={(e) => props.onInput((e.currentTarget as HTMLDivElement).textContent ?? "")}
        onKeyDown={props.onKeyDown}
      />
      {props.overlay}
    </td>
  );
}

const MAX_LANES = 5;

/* W4 → Notion-style columns: a `columns` block renders 2-5 side-by-side
   columns, each a vertical stack of NORMAL blocks through the shared
   BlockRow path — typing, Enter/Backspace, conversion, the dots menu,
   drag-reorder and attachments all behave exactly like the main editor,
   scoped to the column. Column controls (add / remove) live in a
   hover/focus-revealed strip; at <=760px the columns stack into one. */
const IDLE_FOCUS = { seq: 0, index: -1 };

function ColumnsBlockView(props: {
  block: Extract<PageBlock, { type: "columns" }>;
  index: number;
  /** the page being edited — nested attachment blocks list/upload against it */
  pageId: string;
  onChange: OnChange;
  onRemove: (index: number) => void;
  pages: PageNode[];
  onOpenPage: (pageId: string) => void;
}) {
  const { block, index, pageId, pages, onOpenPage } = props;
  const lanes = block.lanes.length ? block.lanes : [emptyLane()];
  const [confirmCol, setConfirmCol] = useState<number | null>(null);
  const [focus, setFocus] = useState<{ seq: number; li: number; bi: number }>({ seq: 0, li: -1, bi: -1 });
  const seqRef = useRef(0);

  const setLanes = (next: LaneAtomic[][]) => props.onChange(index, { type: "columns", lanes: next });

  /* one identity-stable focus token per focus event — BlockRow's focus effect
     re-runs only when this object changes, so the caret is never stolen
     mid-keystroke by a re-render */
  const activeFocus = useMemo(() => ({ seq: focus.seq, index: focus.bi }), [focus]);
  const bump = (li: number, bi: number) => {
    seqRef.current += 1;
    setFocus({ seq: seqRef.current, li, bi });
  };

  const setLaneBlock = (li: number, bi: number, next: PageBlock) => {
    const safe = laneGuard(next as unknown as Record<string, unknown>);
    if (!safe) return; // e.g. nested columns attempt — ignore
    const draft = lanes.map((l) => l.slice());
    if (!draft[li]) return;
    draft[li][bi] = safe;
    setLanes(draft);
  };

  const enterLaneBlock = (li: number, bi: number, el: HTMLTextAreaElement) => {
    const lane = lanes[li];
    if (!lane) return;
    const cur = lane[bi];
    const spawn: LaneAtomic = isListType(cur.type)
      ? cur.type === "todo"
        ? { type: "todo", text: "", checked: false }
        : { type: "bullet", text: "" }
      : { type: "paragraph", text: "" };
    const draft = lanes.map((l) => l.slice());
    draft[li].splice(bi + 1, 0, spawn);
    bump(li, bi + 1);
    setLanes(draft);
    void el;
  };

  /* Backspace on an empty block merges into the block above (same rules as
     the main editor) but scoped to the column */
  const backLaneBlock = (li: number, bi: number, el: HTMLTextAreaElement) => {
    const lane = lanes[li];
    if (!lane || lane.length <= 1 || bi === 0) return;
    const cur = lane[bi];
    if (!el) return;
    const curText = "text" in cur ? cur.text : "";
    if (el.selectionStart !== 0 || el.selectionEnd !== 0 || curText !== "") return;
    const pb = lane[bi - 1];
    const draft = lanes.map((l) => l.slice());
    if (cur.type === "bullet" || cur.type === "heading" || isListType(cur.type)) {
      draft[li].splice(bi, 1);
      bump(li, bi - 1);
      setLanes(draft);
      return;
    }
    if (cur.type !== "paragraph") return;
    if (pb.type === "divider" || !isTextType(pb.type)) return;
    const pbText = "text" in pb ? pb.text : "";
    const merged: LaneAtomic =
      pb.type === "todo"
        ? { type: "todo", text: pbText, checked: pb.checked }
        : pb.type === "bullet"
          ? { type: "bullet", text: pbText }
          : { type: pb.type as "paragraph" | "heading", text: pbText };
    draft[li].splice(bi - 1, 2, merged);
    bump(li, bi - 1);
    setLanes(draft);
  };

  const convertLaneBlock = (li: number, bi: number, type: PageBlock["type"], level?: 1 | 2 | 3) => {
    const lane = lanes[li];
    if (!lane) return;
    const next = convertOne(lane[bi] as PageBlock, type, level)
      .map((b) => laneGuard(b as unknown as Record<string, unknown>))
      .filter((b): b is LaneAtomic => b !== null);
    if (!next.length) return;
    const draft = lanes.map((l) => l.slice());
    draft[li].splice(bi, 1, ...next);
    setLanes(draft);
  };

  const removeLaneBlock = (li: number, bi: number) => {
    const draft = lanes.map((l) => l.slice());
    if (!draft[li]) return;
    draft[li].splice(bi, 1);
    if (!draft[li].length) draft[li] = emptyLane();
    bump(li, Math.max(0, bi - 1));
    setLanes(draft);
  };

  const addLaneBlock = (li: number, after?: number) => {
    const draft = lanes.map((l) => l.slice());
    if (!draft[li]) return;
    const at = (after ?? draft[li].length - 1) + 1;
    draft[li].splice(at, 0, { type: "paragraph", text: "" });
    bump(li, at);
    setLanes(draft);
  };

  /* table ops scoped to the table block at (li, bi) */
  const laneTable = (li: number, bi: number, mutate: (rows: string[][]) => string[][] | null) => {
    const blk = lanes[li]?.[bi];
    if (!blk || blk.type !== "table") return;
    const rows = mutate(blk.rows.map((r) => r.slice()));
    if (!rows) return;
    setLaneBlock(li, bi, { type: "table", rows });
  };

  const reorderLane = (li: number, from: number, to: number) => {
    const lane = lanes[li];
    if (!lane || from === to || from < 0 || from >= lane.length) return;
    const draft = lanes.map((l) => l.slice());
    const dl = draft[li];
    const toIdx = Math.max(0, Math.min(dl.length, to));
    const [moved] = dl.splice(from, 1);
    dl.splice(from < to ? toIdx - 1 : toIdx, 0, moved);
    setLanes(draft);
  };

  const addCol = () => {
    if (lanes.length >= MAX_LANES) return;
    const draft = lanes.map((l) => l.slice());
    draft.push(emptyLane());
    bump(draft.length - 1, 0);
    setLanes(draft);
  };

  const laneHoldsBlocks = (li: number) => {
    const lane = lanes[li] ?? [];
    if (lane.length > 1) return true;
    const only = lane[0];
    if (!only) return false;
    return !("text" in only) || only.text.trim() !== "";
  };

  const removeCol = (li: number) => {
    if (lanes.length <= 1) return;
    if (laneHoldsBlocks(li) && confirmCol !== li) {
      setConfirmCol(li);
      return;
    }
    setConfirmCol(null);
    setLanes(lanes.filter((_, i) => i !== li));
  };

  return (
    <div className="fc-ws-columns">
      {lanes.map((lane, li) => (
        <div className="fc-ws-lane" key={li}>
          <div className="fc-ws-lane-cap">
            <span className="fc-ws-lane-cap-label">{`COL ${li + 1}`}</span>
            <button
              type="button"
              className="fc-ws-lane-x"
              title={
                lanes.length <= 1
                  ? "Cant remove the only column"
                  : confirmCol === li
                    ? "Click again to remove this column"
                    : "Remove this column"
              }
              aria-label={`Remove column ${li + 1}`}
              disabled={lanes.length <= 1}
              onClick={() => removeCol(li)}
            >
              {"\u00D7"}
            </button>
          </div>
          {lane.map((blk, bi) => (
            <BlockRow
              key={bi}
              block={blk}
              index={bi}
              count={lane.length}
              pageId={pageId}
              embedded
              scope={`lane-${li}`}
              focusAt={focus.li === li && focus.bi === bi ? activeFocus : IDLE_FOCUS}
              onChange={(i, next) => setLaneBlock(li, i, next)}
              onEnter={(i, el) => enterLaneBlock(li, i, el)}
              onBackEmpty={(i, el) => backLaneBlock(li, i, el)}
              onConvert={(i, type, level) => convertLaneBlock(li, i, type, level)}
              onRemove={(i) => removeLaneBlock(li, i)}
              onAddAfter={(i) => addLaneBlock(li, i)}
              onSetCell={(i, r, c, v) =>
                laneTable(li, i, (rows) => {
                  if (rows[r]) rows[r][c] = v;
                  return rows;
                })
              }
              onAddRow={(i, after) =>
                laneTable(li, i, (rows) => {
                  rows.splice(after + 1, 0, Array(rows[0]?.length ?? 1).fill(""));
                  return rows;
                })
              }
              onAddCol={(i) => laneTable(li, i, (rows) => rows.map((r) => [...r, ""]))}
              onDelRow={(i, at) =>
                laneTable(li, i, (rows) => (rows.length <= 1 ? null : rows.filter((_, rr) => rr !== at)))
              }
              onDelCol={(i, at) =>
                laneTable(li, i, (rows) =>
                  (rows[0]?.length ?? 1) <= 1 ? null : rows.map((r) => r.filter((_, cc) => cc !== at)),
                )
              }
              pages={pages}
              onOpenPage={onOpenPage}
              selMode={false}
              isSel={false}
              onToggleSel={() => {}}
              onMove={() => {}}
              onDragReorder={(from, to) => reorderLane(li, from, to)}
              onLinkTask={() => {}}
            />
          ))}
          <button
            type="button"
            className="fc-ws-lane-addbtn"
            title="Add a block to this column"
            aria-label={`Add block to column ${li + 1}`}
            onClick={() => addLaneBlock(li)}
          >
            + block
          </button>
        </div>
      ))}
      <button
        type="button"
        className="fc-ws-col-add"
        title="Add a column"
        aria-label="Add column"
        disabled={lanes.length >= MAX_LANES}
        onClick={addCol}
      >
        +
      </button>
      <button type="button" className="fc-ws-block-x" title="Remove columns" onClick={() => props.onRemove(index)}>
        {"\u00D7"}
      </button>
      {confirmCol !== null && (
        <ConfirmDialog
          title="Remove this column?"
          message="This column still holds blocks. Removing it deletes them with it."
          confirmLabel="Remove column"
          onConfirm={() => {
            const li = confirmCol;
            setConfirmCol(null);
            if (lanes.length > 1) setLanes(lanes.filter((_, i) => i !== li));
          }}
          onCancel={() => setConfirmCol(null)}
        />
      )}
    </div>
  );
}

function TableBlockView(props: {
  block: Extract<PageBlock, { type: "table" }>;
  index: number;
  onSetCell: (index: number, r: number, c: number, v: string) => void;
  onAddRow: (index: number, after: number) => void;
  onAddCol: (index: number) => void;
  onDelRow: (index: number, at: number) => void;
  onDelCol: (index: number, at: number) => void;
  onRemove: (index: number) => void;
}) {
  const { block, index } = props;
  const tableRef = useRef<HTMLTableElement | null>(null);
  const cols = block.rows[0]?.length ?? 0;
  const rows = block.rows;

  const cellKey = (e: React.KeyboardEvent<HTMLDivElement>, r: number, c: number) => {
    if (e.key === "Enter") {
      e.preventDefault();
      return;
    }
    if (e.key !== "Tab") return;
    e.preventDefault();
    const cells = Array.from(tableRef.current?.querySelectorAll(".fc-ws-cell") ?? []);
    let j = r * cols + c + (e.shiftKey ? -1 : 1);
    if (j >= cells.length) j = cells.length - 1;
    if (j < 0) j = 0;
    const next = cells[j];
    if (next instanceof HTMLElement) {
      next.focus();
      // caret to the end of the target cell
      const sel = window.getSelection();
      if (sel) {
        const rg = document.createRange();
        rg.selectNodeContents(next);
        rg.collapse(false);
        sel.removeAllRanges();
        sel.addRange(rg);
      }
    }
  };
  return (
    <div className="fc-ws-twrap">
      <div className="fc-ws-table-outer">
        <table className="fc-ws-table" ref={tableRef}>
          <tbody>
            {rows.map((row, r) => (
              <tr key={r} className={r === 0 ? "is-head" : undefined}>
                {row.map((cell, c) => (
                  <TableCell
                    key={c}
                    text={cell}
                    header={r === 0}
                    onInput={(v) => props.onSetCell(index, r, c, v)}
                    onKeyDown={(e) => cellKey(e, r, c)}
                    overlay={
                      r === 0 ? (
                        /* header cell hover reveals its column delete; the last
                           header cell also carries the add-column control — an
                           overlay chip, so column widths never move */
                        <span className="fc-ws-t-ctl fc-ws-t-hctl">
                          <button
                            type="button"
                            className="fc-ws-t-btn is-danger"
                            title={cols <= 1 ? "Cant delete the last column" : `Delete column ${c + 1}`}
                            aria-label={`Delete column ${c + 1}`}
                            disabled={cols <= 1}
                            onClick={() => props.onDelCol(index, c)}
                          >
                            {"\u00D7"}
                          </button>
                          {c === row.length - 1 ? (
                            <button
                              type="button"
                              className="fc-ws-t-btn"
                              title="Add column right"
                              aria-label="Add column"
                              onClick={() => props.onAddCol(index)}
                            >
                              +
                            </button>
                          ) : null}
                        </span>
                      ) : c === row.length - 1 ? (
                        /* data-row hover reveals insert-below + delete, hung on
                           the row's right edge (the last cell) as an overlay */
                        <span className="fc-ws-t-ctl fc-ws-t-rowctl">
                          <button
                            type="button"
                            className="fc-ws-t-btn"
                            title="Add row below"
                            aria-label={`Add row below row ${r}`}
                            onClick={() => props.onAddRow(index, r)}
                          >
                            +
                          </button>
                          <button
                            type="button"
                            className="fc-ws-t-btn is-danger"
                            title={rows.length <= 1 ? "Cant delete the last row" : "Delete this row"}
                            aria-label={`Delete row ${r}`}
                            disabled={rows.length <= 1}
                            onClick={() => props.onDelRow(index, r)}
                          >
                            {"\u00D7"}
                          </button>
                        </span>
                      ) : undefined
                    }
                  />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button type="button" className="fc-ws-block-x" title="Remove table" onClick={() => props.onRemove(index)}>
        {"\u00D7"}
      </button>
    </div>
  );
}

function DatabaseBlockView(props: {
  block: Extract<PageBlock, { type: "database" }>;
  index: number;
  onChange: OnChange;
  onRemove: (index: number) => void;
}) {
  const { block, index } = props;
  const [conf, setConf] = useState(false);
  const [dbs, setDbs] = useState<DbRow[] | null>(null);

  useEffect(() => {
    if (!conf) return;
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/user/databases", { credentials: "include" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as { databases?: DbRow[] };
        if (alive) setDbs(Array.isArray(body.databases) ? body.databases : []);
      } catch {
        if (alive) setDbs([]);
      }
    })();
    return () => {
      alive = false;
    };
  }, [conf]);

  useEffect(() => {
    if (conf || !block.databaseId) return;
    let alive = true;
    // already-bound card: resolve the bound name for the "Bound · name" note
    (async () => {
      try {
        const res = await fetch("/api/user/databases", { credentials: "include" });
        if (!res.ok) return;
        const body = (await res.json()) as { databases?: DbRow[] };
        if (alive) setDbs(Array.isArray(body.databases) ? body.databases : []);
      } catch {
        /* note stays generic */
      }
    })();
    return () => {
      alive = false;
    };
  }, [conf, block.databaseId]);

  const bound = block.databaseId ? dbs?.find((d) => d.id === block.databaseId) : undefined;
  const note =
    bound?.name || block.databaseId ? `Bound${bound?.name ? ` · ${bound.name}` : " to a database"}` : null;

  return (
    <div className="fc-ws-db">
      <span className="fc-ws-db-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
          <polygon points="12 2 20.66 7 20.66 17 12 22 3.34 17 3.34 7" />
          <polygon points="12 8.2 15.4 10.1 15.4 13.9 12 15.8 8.6 13.9 8.6 10.1" opacity="0.55" />
        </svg>
      </span>
      <div className="fc-ws-db-body">
        <div className="fc-ws-db-row">
          <input
            className="fc-ws-db-name"
            value={block.label}
            placeholder="Database name"
            onChange={(e) => props.onChange(index, { ...block, label: e.target.value })}
          />
          <span className="fc-ws-db-chip">LINK</span>
          <button type="button" className="fc-ws-db-config" onClick={() => setConf(true)}>
            Configure
          </button>
        </div>
        {note ? <span className="fc-ws-db-note">{note}</span> : <span className="fc-ws-db-note">Connect a database to bind rows</span>}
      </div>
      <button type="button" className="fc-ws-block-x" title="Remove database link" onClick={() => props.onRemove(index)}>
        ×
      </button>
      {conf && (
        <DatabaseConfigureModal
          block={block}
          dbs={dbs}
          onClose={() => setConf(false)}
          onSave={(databaseId, label) => {
            props.onChange(index, { type: "database", label, databaseId });
            setConf(false);
          }}
        />
      )}
    </div>
  );
}

type DbRow = { id: string; name: string; description?: string };

/** Esc/overlay close; radio list of real databases; Save PATCHes via onChange. */
function DatabaseConfigureModal(props: {
  block: Extract<PageBlock, { type: "database" }>;
  dbs: DbRow[] | null;
  onClose: () => void;
  onSave: (databaseId: string | null, label: string) => void;
}) {
  const { block, dbs } = props;
  const [q, setQ] = useState("");
  const [pick, setPick] = useState<string | null>(block.databaseId);
  const [label, setLabel] = useState(block.label);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") props.onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props]);

  const filtered = (dbs ?? []).filter(
    (d) => !q.trim() || d.name.toLowerCase().includes(q.trim().toLowerCase()),
  );

  return (
    <div
      className="fc-ws-modal"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <div className="fc-ws-modal-back" aria-hidden="true" />
      <div className="fc-ws-modal-card" role="dialog" aria-modal="true">
        <h3 className="fc-ws-modal-title">Configure database binding</h3>
        <button type="button" className="fc-ws-modal-close" aria-label="Close" onClick={props.onClose}>
          ×
        </button>
        <input
          className="fc-ws-modal-search"
          value={label}
          placeholder="Label"
          aria-label="Database label"
          onChange={(e) => setLabel(e.target.value)}
        />
        <input
          className="fc-ws-modal-search"
          value={q}
          placeholder="Search databases"
          aria-label="Search databases"
          onChange={(e) => setQ(e.target.value)}
        />
        <div className="fc-ws-modal-list">
          {dbs === null ? (
            <span className="fc-ws-modal-min">LOADING DATABASES</span>
          ) : filtered.length ? (
            filtered.map((d) => (
              <button
                type="button"
                key={d.id}
                className={`fc-ws-db-opt${pick === d.id ? " is-on" : ""}`}
                onClick={() => setPick(d.id)}
              >
                <span className="fc-ws-db-opt-dot" aria-hidden="true" />
                <span>{d.name}</span>
                <span className="fc-ws-db-opt-id">DB</span>
              </button>
            ))
          ) : (
            <span className="fc-ws-modal-none">No database found.</span>
          )}
        </div>
        <div className="fc-ws-modal-foot">
          <button type="button" className="fc-ws-mtool" onClick={() => props.onSave(pick, label.trim())}>
            Save
          </button>
          <button
            type="button"
            className="fc-ws-mtool"
            onClick={() => {
              setPick(null);
              props.onSave(null, label.trim());
            }}
          >
            Clear binding
          </button>
        </div>
      </div>
    </div>
  );
}

/* strip a task link without carrying the key across conversions */
function stripLink(b: PageBlock): PageBlock {
  const copy = { ...b } as Record<string, unknown>;
  delete copy.taskLink;
  return copy as PageBlock;
}

/** W2: pick the target page for moving block(s). */
function PagePickerModal(props: {
  title: string;
  pages: Array<{ id: string; title: string; icon?: string | null }>;
  excludeId: string | null;
  onClose: () => void;
  onPick: (pageId: string) => void;
}) {
  const [q, setQ] = useState("");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") props.onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props]);
  const filtered = props.pages.filter(
    (p) => p.id !== props.excludeId && (!q.trim() || p.title.toLowerCase().includes(q.trim().toLowerCase())),
  );
  return (
    <div
      className="fc-ws-modal"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <div className="fc-ws-modal-back" aria-hidden="true" />
      <div className="fc-ws-modal-card" role="dialog" aria-modal="true">
        <h3 className="fc-ws-modal-title">{props.title}</h3>
        <button type="button" className="fc-ws-modal-close" aria-label="Close" onClick={props.onClose}>
          ×
        </button>
        <input
          className="fc-ws-modal-search"
          value={q}
          placeholder="Search pages"
          aria-label="Search pages"
          onChange={(e) => setQ(e.target.value)}
        />
        <div className="fc-ws-modal-list">
          {filtered.length ? (
            filtered.map((p) => (
              <button
                type="button"
                key={p.id}
                className="fc-ws-db-opt"
                onClick={() => props.onPick(p.id)}
              >
                <span className="fc-ws-db-opt-dot" aria-hidden="true" />
                <span>{p.title || "Untitled"}</span>
                <span className="fc-ws-db-opt-id">MOVE</span>
              </button>
            ))
          ) : (
            <span className="fc-ws-modal-none">No other page found.</span>
          )}
        </div>
      </div>
    </div>
  );
}

type BoardRow = { id: string; name: string; cardCount?: number };

/** W2: pick a Kanban task (board, then card) to attach to the block(s). */
function LinkTaskModal(props: {
  onPick: (link: TaskLink) => void;
  onUnlink: () => void;
  linked: boolean;
}) {
  const [stage, setStage] = useState<"board" | "card">("board");
  const [boards, setBoards] = useState<BoardRow[] | null>(null);
  const [boardId, setBoardId] = useState<string | null>(null);
  const [cards, setCards] = useState<Array<{ id: string; title: string }> | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (stage === "card") setStage("board");
        else props.onUnlink();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props, stage]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await fetch("/api/user/boards", { credentials: "include" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as { boards?: BoardRow[] };
        if (alive) setBoards(Array.isArray(body.boards) ? body.boards : []);
      } catch {
        if (alive) setError("Could not load boards.");
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const openCards = async (id: string) => {
    setBoardId(id);
    setStage("card");
    setCards(null);
    try {
      const res = await fetch(`/api/user/boards/${id}`, { credentials: "include" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { cards?: Array<{ id: string; title: string }> };
      setCards(Array.isArray(body.cards) ? body.cards : []);
    } catch {
      setError("Could not load cards.");
    }
  };

  const list: Array<BoardRow | { id: string; title: string }> =
    stage === "board" ? (boards ?? []) : (cards ?? []);
  return (
    <div
      className="fc-ws-modal"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) props.onUnlink(); // outside click closes
      }}
    >
      <div className="fc-ws-modal-back" aria-hidden="true" />
      <div className="fc-ws-modal-card" role="dialog" aria-modal="true">
        <h3 className="fc-ws-modal-title">{stage === "board" ? "Link to a task — board" : "Link to a task — card"}</h3>
        <button
          type="button"
          className="fc-ws-modal-close"
          aria-label="Close"
          onClick={props.onUnlink}
        >
          ×
        </button>
        {stage === "card" ? (
          <span className="fc-ws-db-note">Cards in this board · pick one to attach</span>
        ) : (
          <span className="fc-ws-db-note">Boards loaded from the Kanban section.</span>
        )}
        <div className="fc-ws-modal-list">
          {error ? (
            <span className="fc-ws-modal-none">{error}</span>
          ) : list === null ? (
            <span className="fc-ws-modal-min">LOADING…</span>
          ) : list.length ? (
            stage === "board"
              ? list.map((row) => (
                  <button
                    type="button"
                    key={row.id}
                    className="fc-ws-db-opt"
                    onClick={() => void openCards(row.id)}
                  >
                    <span className="fc-ws-db-opt-dot" aria-hidden="true" />
                    <span>{"name" in row ? row.name : ""}</span>
                    <span className="fc-ws-db-opt-id">BOARD</span>
                  </button>
                ))
              : list.map((row) => (
                  <button
                    type="button"
                    key={row.id}
                    className="fc-ws-db-opt"
                    onClick={() =>
                      props.onPick({
                        boardId: boardId ?? "",
                        cardId: row.id,
                        cardTitle: "title" in row ? row.title : "",
                      })
                    }
                  >
                    <span className="fc-ws-db-opt-dot" aria-hidden="true" />
                    <span>{"title" in row ? row.title || "Untitled card" : ""}</span>
                    <span className="fc-ws-db-opt-id">TASK</span>
                  </button>
                ))
          ) : (
            <span className="fc-ws-modal-none">Nothing found.</span>
          )}
        </div>
        {props.linked && (
          <div className="fc-ws-modal-foot">
            <button type="button" className="fc-ws-mtool" onClick={props.onUnlink}>
              Remove task link
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function ShortcutBlockView(props: {
  block: Extract<PageBlock, { type: "shortcut" }>;
  index: number;
  onChange: OnChange;
  onRemove: (index: number) => void;
  pages: PageNode[];
  onOpenPage: (pageId: string) => void;
}) {
  const { block, index } = props;
  const isInternal = block.href.startsWith("page:");
  const internalId = isInternal ? block.href.slice(5) : "";
  const internalPage = props.pages.find((p) => p.id === internalId) ?? null;
  const linked = isInternal ? Boolean(internalPage) : block.href.trim().length > 0;
  const [mode, setMode] = useState<"external" | "internal">(
    block.href.startsWith("page:") ? "internal" : "external",
  );
  const [pick, setPick] = useState(false);
  const [q, setQ] = useState("");

  useEffect(() => {
    if (!pick) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPick(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pick]);

  const setKind = (next: "external" | "internal") => {
    setMode(next);
    if (next === "internal") setPick(true);
  };

  const filtered = props.pages.filter(
    (p) => !q.trim() || p.title.toLowerCase().includes(q.trim().toLowerCase()),
  );

  const ticked = block.ticked === true;

  /* W6 re-entry: the row menu's "Edit block" fires this scoped event here too
     (lane shortcuts nest under a rows' columns block, so the row-level ref
     doesn't see them) */
  const editRef = useRef<{ block: typeof block; index: number; onChange: OnChange }>({ block, index, onChange: props.onChange });
  editRef.current = { block, index, onChange: props.onChange };
  const rootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const onEdit = () => {
      const cur = editRef.current;
      if (cur.block.ticked) cur.onChange(cur.index, { ...cur.block, ticked: undefined });
    };
    root.addEventListener("fc-ws-sc-edit", onEdit);
    return () => root.removeEventListener("fc-ws-sc-edit", onEdit);
  }, [rootRef]);

  /* W6: the tick collapses everything but the rendered pill; the row menu's
     "Edit block" clears `ticked` and reopens the configuration fields. */
  return (
    <div ref={rootRef} className={`fc-ws-shortcut${ticked ? " is-ticked" : ""}`}>
      {linked ? (
        isInternal ? (
          <button
            type="button"
            className="fc-ws-sc-btn"
            title="Open workspace page"
            onClick={() => internalPage && props.onOpenPage(internalPage.id)}
          >
            <span className="fc-ws-sc-page-tag">PAGE</span> {internalPage?.title || "Open page"}
          </button>
        ) : (
          <a className="fc-ws-sc-pill" href={block.href} target="_blank" rel="noopener noreferrer" title="Open link">
            {block.label.trim() || "Open link"}
          </a>
        )
      ) : (
        <span className="fc-ws-sc-ghost">Add destination</span>
      )}
      {ticked ? (
        <span className="fc-ws-sc-url fc-ws-sc-input" aria-hidden="true">
          {isInternal
            ? internalPage
              ? `page:${internalPage.title}`
              : "missing page"
            : block.href}
        </span>
      ) : (
        <>
          <input
            className="fc-ws-sc-input"
            value={block.label}
            placeholder="Button label"
            onChange={(e) => props.onChange(index, { ...block, ticked: undefined, label: e.target.value })}
          />
          <span className="fc-ws-sc-kind" role="tablist" aria-label="Shortcut target">
            <button
              type="button"
              className={mode === "external" ? "is-on" : ""}
              onClick={() => setKind("external")}
            >
              URL
            </button>
            <button
              type="button"
              className={mode === "internal" ? "is-on" : ""}
              onClick={() => setKind("internal")}
            >
              Page
            </button>
          </span>
          {mode === "external" ? (
            <input
              className="fc-ws-sc-input fc-ws-sc-url"
              value={isInternal ? "" : block.href}
              placeholder="https://..."
              onChange={(e) => props.onChange(index, { ...block, ticked: undefined, href: e.target.value })}
            />
          ) : (
            <span className="fc-ws-sc-url fc-ws-sc-input" aria-hidden="true">
              {pick ? "choose a page" : internalPage ? `page:${internalPage.title}` : "missing page"}
            </span>
          )}
          {/* W6 finish tick: monospace ✓, collapses to the pill only */}
          <button
            type="button"
            className="fc-ws-sc-tick"
            aria-label="Finish"
            title="Finish — collapse to the button"
            onClick={() => props.onChange(index, { ...block, ticked: true })}
          >
            {"\u2713"}
          </button>
        </>
      )}
      <button type="button" className="fc-ws-block-x" title="Remove shortcut" onClick={() => props.onRemove(index)}>
        ×
      </button>
      {pick && (
        <div
          className="fc-ws-modal"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setPick(false);
          }}
        >
          <div className="fc-ws-modal-back" aria-hidden="true" />
          <div className="fc-ws-modal-card" role="dialog" aria-modal="true">
            <h3 className="fc-ws-modal-title">Open a workspace page</h3>
            <button type="button" className="fc-ws-modal-close" aria-label="Close" onClick={() => setPick(false)}>
              ×
            </button>
            <input
              className="fc-ws-modal-search"
              value={q}
              placeholder="Search pages"
              aria-label="Search pages"
              onChange={(e) => setQ(e.target.value)}
            />
            <div className="fc-ws-modal-list">
              {filtered.length ? (
                filtered.map((p) => (
                  <button
                    type="button"
                    key={p.id}
                    className={`fc-ws-db-opt${internalId === p.id ? " is-on" : ""}`}
                    onClick={() => {
                      props.onChange(index, { ...block, href: `page:${p.id}` });
                      setPick(false);
                    }}
                  >
                    <span className="fc-ws-db-opt-dot" aria-hidden="true" />
                    <span>{p.title || "Untitled"}</span>
                    <span className="fc-ws-db-opt-id">PAGE</span>
                  </button>
                ))
              ) : (
                <span className="fc-ws-modal-none">No page found.</span>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function BlockRow(props: {
  block: PageBlock;
  index: number;
  count: number;
  /** the page being edited — attachment blocks list/upload against it */
  pageId: string;
  focusAt: { seq: number; index: number };
  onChange: OnChange;
  onEnter: OnEnter;
  onBackEmpty: OnBack;
  onConvert: (index: number, type: PageBlock["type"], level?: 1 | 2 | 3) => void;
  onRemove: (index: number) => void;
  onAddAfter: (index: number) => void;
  onSetCell: (index: number, r: number, c: number, v: string) => void;
  onAddRow: (index: number, after: number) => void;
  onAddCol: (index: number) => void;
  onDelRow: (index: number, at: number) => void;
  onDelCol: (index: number, at: number) => void;
  pages: PageNode[];
  onOpenPage: (pageId: string) => void;
  selMode: boolean;
  isSel: boolean;
  onToggleSel: (index: number) => void;
  onMove: (index: number) => void;
  onDragReorder: (from: number, to: number) => void;
  onLinkTask: (index: number) => void;
  /* rendered inside a column: page-level menu items (select / move / link) are
     hidden, nested Columns are not offered, and drags only reorder within the
     same `scope`, so a column row can never drag-reorder the page around it */
  embedded?: boolean;
  scope?: string;
}) {
  const { block, index, count, focusAt } = props;
  const areaRef = useRef<HTMLTextAreaElement | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const dotsRef = useRef<HTMLButtonElement | null>(null);
  const dragArmed = useRef(false);
  const [slash, setSlash] = useState<null | { q: string; hi: number; left: string; top: string }>(null);
  const [menu, setMenu] = useState<null | { left: number; top: number }>(null);
  const [flyout, setFlyout] = useState(false);
  const navigate = useNavigate();

  const slashFiltered = useMemo(() => {
    const q = (slash?.q ?? "").trim().toLowerCase();
    /* no nested Columns inside a column */
    const pool = props.embedded ? SLASH_ITEMS.filter((it) => it.type !== "columns") : SLASH_ITEMS;
    return pool.filter((it) => !q || it.label.toLowerCase().includes(q) || it.type.includes(q));
  }, [slash?.q, props.embedded]);

  // auto-grow to content on every render
  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    area.style.height = "auto";
    area.style.height = `${area.scrollHeight}px`;
  });

  // focus then newly created block (Enter / insert button)
  useEffect(() => {
    if (focusAt.index === index && focusAt.seq > 0) {
      const area = areaRef.current;
      if (area) {
        area.focus();
        const len = area.value.length;
        area.setSelectionRange(len, len);
      }
    }
  }, [focusAt]); // eslint-disable-line react-hooks/exhaustive-deps

  // menu sheet: Escape closes, outside pointer press closes
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenu(null);
        setFlyout(false);
      }
    };
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (dotsRef.current && dotsRef.current.contains(t)) return;
      if (t && t.closest(".fc-ws-rowmenu, .fc-ws-rowmenu-sub, .fc-ws-modal")) return;
      setMenu(null);
      setFlyout(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [menu]);

  const openMenu = () => {
    const btn = dotsRef.current;
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    const left = Math.max(8, Math.min(r.left, window.innerWidth - 236));
    const top = Math.min(r.bottom + 6, window.innerHeight - 300);
    setFlyout(false);
    setMenu({ left, top });
  };

  /* Edit block: focus + select ALL content so typing replaces it; structured
     blocks reopen their configuration surface (tick clears for shortcuts). */
  const editBlock = () => {
    setMenu(null);
    setFlyout(false);
    const row = rowRef.current;
    if (!row) return;
    // ticked shortcuts (also nested in lanes) reopen via their scoped listener
    row.querySelectorAll<HTMLElement>(".fc-ws-shortcut.is-ticked").forEach((sc) => {
      sc.dispatchEvent(new CustomEvent("fc-ws-sc-edit", { bubbles: false }));
    });
    if (block.type === "shortcut" && block.ticked) {
      props.onChange(index, { ...block, ticked: undefined });
      return;
    }
    if (block.type !== "shortcut") {
      const target = row.querySelector<HTMLTextAreaElement | HTMLInputElement>("textarea, input[type='text']") ??
        row.querySelector<HTMLInputElement>("input");
      if (target) {
        target.focus();
        if (typeof target.select === "function") target.select();
        else target.setSelectionRange(0, target.value.length);
      }
    }
  };

  const armDrag = () => {
    dragArmed.current = true;
  };
  const disarmDrag = () => {
    dragArmed.current = false;
  };
  const onDragStart = (e: React.DragEvent) => {
    if (!dragArmed.current) {
      e.preventDefault();
      return;
    }
    e.dataTransfer.effectAllowed = "move";
    /* drag payload carries its scope (top-level vs a column lane) so a drop
       can never reorder blocks across containers */
    e.dataTransfer.setData("text/plain", props.scope ? `${props.scope}:${index}` : String(index));
  };
  const onDragOver = (e: React.DragEvent) => {
    if (!dragArmed.current) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  };
  const onDrop = (e: React.DragEvent) => {
    if (!dragArmed.current) return;
    e.preventDefault();
    e.stopPropagation();
    const flat = e.dataTransfer.getData("text/plain");
    const [scope, idx] = flat.includes(":") ? flat.split(":") : ["", flat];
    if (scope !== (props.scope ?? "")) return; // foreign scope: ignore the drop
    const from = Number(idx);
    if (!Number.isFinite(from)) return;
    const rect = rowRef.current?.getBoundingClientRect();
    const after = rect ? e.clientY > rect.top + rect.height / 2 : false;
    props.onDragReorder(from, index + (after ? 1 : 0));
    disarmDrag();
  };

  const taskChip = block.taskLink ? (
    <button
      type="button"
      className="fc-ws-taskchip"
      title={`Open task: ${block.taskLink.cardTitle}`}
      onClick={() => {
        navigate("/kanban");
      }}
    >
      <span className="fc-ws-taskchip-tag">TASK</span>
      {block.taskLink.cardTitle}
    </button>
  ) : null;

  const menuSheet = menu ? (
    <div className="fc-ws-rowmenu" role="menu" style={{ position: "fixed", left: menu.left, top: menu.top }}>
      {flyout ? (
        <>
          <button
            type="button"
            className="fc-ws-menu-item"
            onClick={() => {
              setFlyout(false);
            }}
          >
            ‹ Back
          </button>
          {(props.embedded ? TYPE_FLYOUT.filter((it) => it.type !== "columns") : TYPE_FLYOUT).map((item) => (
            <button
              key={`${item.type}-${item.label}`}
              type="button"
              role="menuitem"
              className={`fc-ws-menu-item${block.type === item.type && (item.level ?? 0) === (("level" in block ? block.level : undefined) ?? 0) ? " is-on" : ""}`}
              onClick={() => {
                props.onConvert(index, item.type, item.level);
                setMenu(null);
                setFlyout(false);
              }}
            >
              <span className="fc-ws-slash-tag">{item.tag}</span> {item.label}
            </button>
          ))}
        </>
      ) : (
        <>
          <button type="button" role="menuitem" className="fc-ws-menu-item" onClick={editBlock}>
            Edit block
          </button>
          <button
            type="button"
            role="menuitem"
            className="fc-ws-menu-item"
            onClick={() => {
              setFlyout((v) => !v);
            }}
          >
            Change block type <span className="fc-ws-menu-caret">›</span>
          </button>
          {props.embedded ? null : (
            <button
              type="button"
              role="menuitem"
              className="fc-ws-menu-item"
              onClick={() => {
                props.onToggleSel(index);
                setMenu(null);
              }}
            >
              {props.isSel ? "Deselect" : "Select"}
            </button>
          )}
          {props.embedded ? null : (
            <>
              <button
                type="button"
                role="menuitem"
                className="fc-ws-menu-item"
                onClick={() => {
                  props.onMove(index);
                  setMenu(null);
                }}
              >
                Move to page
              </button>
              <button
                type="button"
                role="menuitem"
                className="fc-ws-menu-item"
                onClick={() => {
                  props.onLinkTask(index);
                  setMenu(null);
                }}
              >
                Link to a task
              </button>
            </>
          )}
          <button
            type="button"
            role="menuitem"
            className="fc-ws-menu-item is-danger"
            onClick={() => {
              props.onRemove(index);
              setMenu(null);
            }}
          >
            Delete block
          </button>
        </>
      )}
    </div>
  ) : null;

  /* ------- structured renderers (their own delete stays; row shell wraps) ------- */
  let core: React.ReactNode = null;
  if (block.type === "table") {
    core = (
      <TableBlockView
        block={block}
        index={index}
        onSetCell={props.onSetCell}
        onAddRow={props.onAddRow}
        onAddCol={props.onAddCol}
        onDelRow={props.onDelRow}
        onDelCol={props.onDelCol}
        onRemove={props.onRemove}
      />
    );
  } else if (block.type === "database") {
    core = <DatabaseBlockView block={block} index={index} onChange={props.onChange} onRemove={props.onRemove} />;
  } else if (block.type === "shortcut") {
    core = (
      <ShortcutBlockView
        block={block}
        index={index}
        onChange={props.onChange}
        onRemove={props.onRemove}
        pages={props.pages}
        onOpenPage={props.onOpenPage}
      />
    );
  } else if (block.type === "divider") {
    core = (
      <div className="fc-ws-divider-row">
        <hr className="fc-ws-divider" />
        <button
          type="button"
          className="fc-ws-row-btn is-danger fc-ws-divider-x"
          title="Remove divider"
          onClick={() => props.onRemove(index)}
        >
          ×
        </button>
      </div>
    );
  } else if (block.type === "columns") {
    core = (
      <ColumnsBlockView
        block={block}
        index={index}
        onChange={props.onChange}
        onRemove={props.onRemove}
        pages={props.pages}
        onOpenPage={props.onOpenPage}
        pageId={props.pageId}
      />
    );
  } else if (block.type === "attachment") {
    core = (
      <AttachmentBlockView
        pageId={props.pageId}
        blockId={block.id}
        onRemove={() => props.onRemove(index)}
      />
    );
  } else {
    /* text family: paragraph / heading / todo / bullet */
    core = (
      <>
        <div
          className={`fc-ws-block${block.type === "heading" ? " is-heading" : ""}${
            block.type === "todo" && block.checked ? " is-done" : ""
          }`}
        >
          {block.type === "todo" ? (
            <span className="fc-ws-gutter">
              <input
                type="checkbox"
                className="fc-ws-check"
                checked={block.checked}
                aria-label={`Mark Checklist item done`}
                onChange={(e) => props.onChange(index, { ...block, checked: e.target.checked })}
              />
            </span>
          ) : block.type === "bullet" ? (
            <span className="fc-ws-gutter" aria-hidden="true">
              {"\u2022"}
            </span>
          ) : null}
          <textarea
            ref={areaRef}
            className="fc-ws-text"
            rows={1}
            spellCheck={false}
            value={block.text}
            placeholder={
              count === 1 && index === 0 && block.text === ""
                ? "Type anything. Enter adds a new block. Shift+Enter makes a line break."
                : undefined
            }
            onChange={(e) => {
              const val = e.target.value;
              props.onChange(index, setText(block, val));
              if (val.startsWith("/") && val.length <= 44 && isTextType(block.type)) {
                const q = val.slice(1);
                setSlash((prev) => {
                  if (prev) return { ...prev, q };
                  let left = "0px";
                  let top = "calc(100% + 4px)";
                  const pos = caretBottomLeft(e.currentTarget);
                  const wrap = e.currentTarget.closest(".fc-ws-slashwrap");
                  if (pos && wrap) {
                    const wr = wrap.getBoundingClientRect();
                    const er = e.currentTarget.getBoundingClientRect();
                    left = `${Math.max(0, pos.x - (er.left - wr.left))}px`;
                    top = `${Math.max(0, pos.y - (er.top - wr.top))}px`;
                  }
                  return { q, hi: 0, left, top };
                });
              } else if (slash) {
                setSlash(null);
              }
            }}
            onKeyDown={(e) => {
              if (slash) {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  insertSlashRow(slashFiltered[slash.hi]);
                  return;
                }
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  setSlash((prev) =>
                    prev
                      ? {
                          ...prev,
                          hi: Math.max(
                            0,
                            Math.min(slashFiltered.length - 1, prev.hi + (e.key === "ArrowDown" ? 1 : -1)),
                          ),
                        }
                      : prev,
                  );
                  return;
                }
                if (e.key === "Escape") {
                  setSlash(null);
                  return;
                }
                if (e.key === "Backspace" && slash.q === "") {
                  // cancel the menu; the character removal is native
                  setSlash(null);
                }
              }
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                props.onEnter(index, e.currentTarget);
              } else if (e.key === "Backspace") {
                props.onBackEmpty(index, e.currentTarget);
              }
            }}
            onBlur={() => {
              window.setTimeout(() => setSlash(null), 120);
            }}
            aria-label={`${BLOCK_LABELS[block.type]} block`}
          />
        </div>
        {slash && (
          <div
            className="fc-ws-slash"
            role="menu"
            style={{ left: slash.left, top: slash.top, display: slashFiltered.length ? undefined : "none" }}
          >
            <span className="fc-ws-slash-cap">Blocks</span>
            {slashFiltered.map((item, i) => (
              <button
                key={`${item.type}-${item.label}`}
                type="button"
                role="menuitem"
                className={`fc-ws-slash-item${i === slash.hi ? " is-hi" : ""}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  insertSlashRow(item);
                }}
              >
                <span className="fc-ws-slash-tag">{item.tag}</span>
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        )}
      </>
    );
  }

  function insertSlashRow(item: SlashItem | undefined) {
    if (!item) return;
    setSlash(null);
    props.onConvert(index, item.type, item.level);
  }

  return (
    <div
      ref={rowRef}
      className={`fc-ws-brow${props.isSel ? " is-sel" : ""}`}
      draggable={true}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={disarmDrag}
      onMouseUp={disarmDrag}
    >
      <div className="fc-ws-brow-side">
        {props.selMode ? (
          <input
            type="checkbox"
            className="fc-ws-selbox"
            checked={props.isSel}
            aria-label={`Select block ${index + 1}`}
            onChange={() => props.onToggleSel(index)}
          />
        ) : (
          <button
            ref={dotsRef}
            type="button"
            className="fc-ws-dots"
            title="Block menu — edit, convert, select, move, drag"
            aria-label={`Block menu for block ${index + 1}`}
            aria-haspopup="menu"
            aria-expanded={menu ? true : undefined}
            onMouseDown={armDrag}
            onClick={openMenu}
          >
            {"\u22F1"}
          </button>
        )}
      </div>
      <div className="fc-ws-brow-body">
        {core}
        {taskChip}
      </div>
      {menuSheet}
    </div>
  );
}

/* keep OnChange / OnEnter / OnBack exports referenced for future tree features */
export type { OnChange, OnEnter, OnBack, OnToggle };
