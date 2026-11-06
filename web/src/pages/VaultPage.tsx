import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { api } from "../api/client";
import { SelectSheet, type SelectSheetOption } from "../components/SelectSheet";
import { Modal } from "../components/Modal";
import type { VaultItem } from "../types";

/* ---------------------------------------------------------------------------
   Crescent Vault — sealed credentials.

   Frost rebuild: the toolbar and form sheet reuse the .fc-page contract; each
   credential is an "Ice shelf telemetry" widget — a faceted glacier card with
   HUD chips, a hairline crease set, and a sealed password strip at the foot.
   ------------------------------------------------------------------------- */

const VAULT_CSS = `
/* ------------------------------------------------------------------ page */
.vt-page { width: 100%; max-width: 1080px; margin: 0 auto; font-size: 13px; }
.vt-page .fc-head { align-items: center; }
.vt-page .fc-body { display: flex; flex-direction: column; gap: 16px; }
.vt-count {
  margin-left: auto;
  font-family: var(--frost-mono);
  font-size: 10.5px;
  letter-spacing: 0.08em;
  color: var(--frost-ink-2);
  background: var(--frost-glass);
  border: 1px solid var(--frost-hair);
  border-radius: 999px;
  padding: 4px 10px;
  box-shadow: inset 0 1px 0 rgba(255,255,255,0.72), var(--frost-shadow);
}

/* ------------------------------------------------------------- toolbar */
.vt-toolbar { display: flex; align-items: center; gap: 10px; }
.vt-toolbar .vt-add {
  background: linear-gradient(180deg, #0ea5e9 0%, #0284c7 100%);
  border: 1px solid rgba(2, 132, 199, 0.55);
  color: #ffffff;
  font-weight: 600;
  border-radius: 10px;
  min-height: 44px;
  padding: 8px 15px;
  font-size: 13px;
  cursor: pointer;
  box-shadow: var(--frost-glow);
  transition: box-shadow .2s ease, background .2s ease, border-color .2s ease;
}
.vt-toolbar .vt-add:hover {
  background: linear-gradient(180deg, #38bdf8 0%, #0ea5e9 100%);
  border-color: rgba(2, 132, 199, 0.72);
  box-shadow: rgba(14, 165, 233, 0.42) 0 8px 20px -8px;
}
.vt-toolbar .vt-add:focus-visible,
.vt-page .btn:focus-visible,
.vt-btn:focus-visible { outline: 2px solid #0ea5e9; outline-offset: 2px; }

/* ------------------------------------------------------------ form sheet */
.vt-sheet { padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.vt-sheet-title { font-size: 13px; font-weight: 600; color: var(--frost-ink); }
/* crescent-ui-fix: vault-gutters — 1fr has a min-content floor, so the two fields
   overflowed the grid by 5.4px (right inset 9.6 instead of 15). */
.vt-grid2 { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 12px; }
.vt-field { display: flex; flex-direction: column; gap: 5px; }
.vt-field.vt-span2 { grid-column: 1 / -1; }
.vt-field label, .vt-field .vt-label {
  font-family: var(--frost-mono);
  font-size: 9px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
}
.vt-field input, .vt-field textarea {
  font: inherit;
  color: var(--frost-ink);
  background: rgba(255,255,255,0.8);
  border: 1px solid var(--frost-hair);
  border-radius: var(--frost-radius-sm);
  padding: 8px 10px;
  font-size: 13px;
}
.vt-field input { min-height: 40px; }
.vt-field textarea { min-height: 64px; resize: vertical; font-family: var(--frost-mono); font-size: 12px; }
.vt-pwrow { display: flex; align-items: center; gap: 8px; }
.vt-pwrow input { flex: 1; min-width: 0; }
.vt-gen {
  font-family: var(--frost-mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--frost-ice-deep);
  background: var(--frost-ice-wash);
  border: 1px solid var(--frost-hair);
  border-radius: var(--frost-radius-sm);
  min-height: 40px;
  padding: 6px 10px;
  cursor: pointer;
}
.vt-gen:hover { background: var(--frost-ice-wash-2); }
.vt-actions { display: flex; justify-content: flex-end; gap: 8px; }
.vt-help {
  margin: 0;
  font-size: 11px;
  line-height: 1.45;
  color: var(--frost-ink-3);
}

/* ------------------------------------------------------------- cards grid */
.vt-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: 14px; }

/* ------------------------------------------------- ice shelf telemetry card */
.vt-card {
  position: relative;
  overflow: hidden;
  min-height: 148px;
  border-radius: var(--frost-radius);
  border: 1px solid var(--frost-hair);
  background: linear-gradient(170deg, #f4fbff 0%, #e4f4fd 38%, #cfeaf9 66%, #b6dcf1 100%);
  box-shadow: var(--frost-shadow);
  transition: transform .18s ease, box-shadow .18s ease;
  display: flex;
  flex-direction: column;
}
.vt-card:hover {
  transform: translateY(-1px);
  box-shadow: var(--frost-shadow-lift), var(--frost-glow);
}
.vt-facet { position: absolute; inset: 0; pointer-events: none; }
.vt-facet::before {
  content: "";
  position: absolute; inset: 0;
  background: linear-gradient(115deg, rgba(255,255,255,.75) 0 18%, transparent 18% 42%, rgba(255,255,255,.42) 42% 58%, transparent 58%);
}
.vt-facet::after {
  content: "";
  position: absolute; inset: 0;
  background: linear-gradient(25deg, rgba(255,255,255,.6) 0 14%, transparent 14% 52%, rgba(255,255,255,.35) 52% 70%, transparent 70%);
}
.vt-crease {
  position: absolute; top: 0; bottom: 0; width: 1px;
  background: linear-gradient(180deg, transparent, rgba(255,255,255,.9), transparent);
}
.vt-shade {
  position: absolute; inset: 0; pointer-events: none;
  background: linear-gradient(120deg, rgba(255,255,255,.45), transparent 40%, rgba(3,105,161,.08));
}

/* Card header — HUD chips left, title right.
   ROOT CAUSE OF THE OLD OVERLAP: .vt-hud and .vt-title were position:absolute
   at top:10px while the card's only in-flow children (.vt-tags, .vt-passrow)
   were bottom-anchored with auto margins inside a min-height:148px box — the
   78px-tall chip stack reached down into the tags row and the password strip
   (and into the title at 390px, where 210px of chips + a 55% title cannot fit
   side by side). Both are now normal flex children of .vt-top, so the three
   regions share the column flow and cannot intersect at any width. */
.vt-top {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  /* crescent-ui-fix: vault-gutters — top inset was 11 (1+10) while the sides were 13 */
  padding: 12px 12px 0;
}
.vt-hud {
  display: flex; flex-direction: column; gap: 4px; align-items: flex-start;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 60%;
}
.vt-chip {
  display: inline-flex; align-items: baseline; gap: 5px;
  background: rgba(255,255,255,.86);
  /* crescent-ui-fix: vault-boundary — was rgba(255,255,255,.95) on a near-white frost
     card: rendered border and fill were the same pixel (contrast 1.000:1), so stacked
     label/value chips read as one run of loose text. Real hairline from the token set. */
  border: 1px solid var(--frost-hair-strong);
  border-radius: 3px;
  padding: 3px 8px;
  box-shadow: 0 2px 6px -3px rgba(15,23,42,0.28);
  max-width: min(210px, 100%);
}
.vt-chip .k {
  font-family: var(--frost-mono);
  font-size: 8.5px; letter-spacing: 0.12em; color: #5b7e96;
}
.vt-chip .v {
  font-family: var(--frost-mono);
  font-size: 10.5px; color: #123449;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}

/* Title block (right half of the header row). It is the only growing item in
   .vt-top, so it takes every leftover pixel up to the card's right padding
   (no width cap: the old 55% max left a dead strip beside the URL). The URL
   span keeps its ellipsis, so a long address truncates instead of wrapping. */
.vt-title {
  flex: 1 1 auto;
  min-width: 0;
  text-align: right;
  display: flex; flex-direction: column; gap: 3px; align-items: flex-end;
}
.vt-title b { font-size: 15px; font-weight: 700; color: #123449; line-height: 1.2; }
.vt-title span {
  font-family: var(--frost-mono);
  font-size: 8.5px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: #4d7791;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  display: block; max-width: 100%;
}

/* Tag chips (above the password strip). The old margin-top:auto collapsed to
   0 whenever the card's content outgrew min-height, wedging the pills flush
   against the UPD chip; an explicit top margin always leaves a gap, and the
   passrow's own margin-top:auto still pins the password strip to the foot. */
.vt-tags {
  position: relative; z-index: 2;
  margin: 10px 12px 7px;
  display: flex; flex-wrap: wrap; gap: 5px;
}
.vt-tag {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 168px;
  padding: 2px 6px 2px 8px;
  /* crescent-ui-fix: vault-boundary — pill edge was 1.032:1 against the card and the wash
     1.06:1, so the tag welded to its neighbours. Same cyan, enough weight to read as a pill. */
  border: 1px solid rgba(14, 165, 233, 0.45);
  border-radius: 999px;
  background: rgba(14, 165, 233, 0.12);
  color: var(--frost-ice-deep);
  font-family: var(--frost-mono);
  font-size: 9px;
  letter-spacing: 0.11em;
  text-transform: uppercase;
}
.vt-tag-t {
  min-width: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}

/* Per-tag colour from prefs.tagColors, the same map the kanban board reads and
   writes, so a tag coloured here keeps that colour on the board and back. The
   stored value is user data: the pill tints toward it and keeps the plain cyan
   look whenever the tag has no usable colour. */
.vt-tag.has-colour {
  background: color-mix(in srgb, var(--vt-tagc) 16%, transparent);
  border-color: color-mix(in srgb, var(--vt-tagc) 45%, transparent);
  color: color-mix(in srgb, var(--vt-tagc) 55%, var(--frost-ink));
}

/* Swatch = a native colour input sized as a small dot on desktop. Clicking it
   opens the colour dialog; the click never reaches the pill around it. */
.vt-tagpick {
  flex: none;
  width: 14px;
  height: 14px;
  padding: 0;
  border: 1px solid var(--frost-hair);
  border-radius: 50%;
  background: none;
  cursor: pointer;
  overflow: hidden;
  appearance: none;
  -webkit-appearance: none;
}
.vt-tagpick::-webkit-color-swatch-wrapper { padding: 0; }
.vt-tagpick::-webkit-color-swatch { border: none; border-radius: 50%; }
.vt-tagpick::-moz-color-swatch { border: none; border-radius: 50%; }
.vt-tagpick:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 2px; }

/* Bottom password strip */
.vt-passrow {
  margin-top: auto;
  margin-left: 12px; margin-right: 12px; margin-bottom: 12px;
  padding: 8px 10px;
  display: flex; align-items: center; gap: 8px;
  background: rgba(255,255,255,.72);
  border: 1px solid var(--frost-hair-soft);
  border-radius: var(--frost-radius-sm);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  box-shadow: inset 0 1px 0 rgba(255,255,255,0.6);
  position: relative; z-index: 2;
}
.vt-pass {
  flex: 1; min-width: 0;
  font-family: var(--frost-mono);
  font-size: 11.5px; color: var(--frost-ink);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.vt-btn {
  font-family: var(--frost-mono);
  font-size: 10px;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  color: var(--frost-ink-2);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 5px;
  padding: 4px 6px;
  cursor: pointer;
  white-space: nowrap;
}
.vt-btn:hover { color: var(--frost-ice-deep); background: var(--frost-ice-wash); }
.vt-btn.vt-revealed { color: var(--frost-teal); }
.vt-btn.vt-copied { color: var(--frost-teal); }
.vt-btn.vt-confirm {
  color: #b91c1c;
  background: rgba(239, 68, 68, 0.12);
  border-color: rgba(239, 68, 68, 0.32);
}
.vt-passrow .vt-right { margin-left: auto; display: flex; align-items: center; gap: 2px; }

/* Edit sheet inside a card */
.vt-edit { position: relative; z-index: 2; padding: 12px; display: flex; flex-direction: column; gap: 10px; }

/* ------------------------------------------------------------ empty state */
.vt-empty {
  padding: 42px 24px;
  text-align: center;
  display: flex; flex-direction: column; align-items: center; gap: 10px;
}
.vt-empty h2 { font-size: 14.5px; font-weight: 600; color: var(--frost-ink); }
.vt-empty p { font-size: 12.5px; color: var(--frost-ink-2); max-width: 420px; margin: 0; }

/* ------------------------------------------------- search + tag filtering */
.vt-filters { display: flex; flex-direction: column; gap: 10px; }
.vt-searchrow { display: flex; align-items: center; gap: 8px; }
.vt-search {
  flex: 1 1 auto;
  min-width: 0;
  width: 100%;
  min-height: 40px;
  appearance: none;
  -webkit-appearance: none;
  font: inherit;
  font-size: 13px;
  color: var(--frost-ink);
  background: rgba(255,255,255,0.8);
  border: 1px solid var(--frost-hair);
  border-radius: var(--frost-radius-sm);
  padding: 8px 12px;
  box-shadow: inset 0 1px 0 rgba(255,255,255,0.6);
}
.vt-search::placeholder { color: var(--frost-ink-3); }
.vt-search:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 1px; }
.vt-search::-webkit-search-cancel-button { -webkit-appearance: none; appearance: none; }
.vt-clear {
  flex: 0 0 auto;
  min-height: 40px;
  padding: 8px 14px;
  font-family: var(--frost-mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--frost-ice-deep);
  background: var(--frost-ice-wash);
  border: 1px solid var(--frost-hair);
  border-radius: var(--frost-radius-sm);
  cursor: pointer;
  white-space: nowrap;
}
.vt-clear:hover { background: var(--frost-ice-wash-2); }
.vt-clear:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 2px; }
.vt-frow { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.vt-flabel,
.vt-fhint {
  font-family: var(--frost-mono);
  font-size: 9px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
}
.vt-fhint { color: var(--frost-ice-deep); }
.vt-fchip {
  display: inline-flex;
  align-items: center;
  min-height: 40px;
  max-width: min(220px, 100%);
  padding: 8px 13px;
  font-family: var(--frost-mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--frost-ink-2);
  background: var(--frost-glass);
  /* crescent-ui-fix: vault-boundary — 0.10 hairline gave 1.13:1 on the page wash; the tag
     filter pills read as one continuous string. Next step up in the same token set. */
  border: 1px solid var(--frost-hair-strong);
  border-radius: 999px;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: background .15s ease, border-color .15s ease, color .15s ease;
}
.vt-fchip:hover { background: var(--frost-ice-wash); color: var(--frost-ice-deep); }
.vt-fchip:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 2px; }
.vt-fchip.is-on {
  background: var(--frost-ice-wash-2);
  border-color: var(--frost-ice-deep);
  color: var(--frost-ice-deep);
  box-shadow: inset 0 1px 0 rgba(255,255,255,0.6);
}
.vt-nomatch {
  font-family: var(--frost-mono);
  font-size: 11px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
}

/* --------------------------------------------------------------- mobile */
@media (max-width: 720px) {
  .vt-cards { grid-template-columns: 1fr; }
  .vt-grid2 { grid-template-columns: 1fr; }
}
@media (max-width: 760px) {
  .vt-page { padding-bottom: calc(74px + env(safe-area-inset-bottom)); }
  /* Credentials become stacked cards on phones (the desktop card/row layout
     above 760px is untouched). */
  .vt-cards { grid-template-columns: 1fr; }
  .vt-card { min-height: 0; }
  .vt-type {
    display: inline-flex;
    align-items: center;
    max-width: 100%;
    padding: 2px 8px;
    border: 1px solid rgba(14, 165, 233, 0.30);
    border-radius: 999px;
    background: var(--frost-ice-wash);
    color: var(--frost-ice-deep);
    font-family: var(--frost-mono);
    font-size: 9px;
    letter-spacing: 0.11em;
    text-transform: uppercase;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  /* Phone-ready credential actions: every thumb target is at least 44x44 and
     the sealed value gets its own line so names and actions never collide at
     390px. */
  .vt-passrow {
    flex-wrap: wrap;
    gap: 8px;
    padding: 10px;
  }
  .vt-pass { flex: 1 1 100%; min-height: 22px; font-size: 12.5px; }
  .vt-passrow .vt-btn {
    min-height: 44px;
    min-width: 44px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 10px 8px;
  }
  .vt-passrow .vt-right { gap: 6px; }
  /* The tag colour swatch is a 14px dot on desktop; on a phone it has to be a
     44px thumb target, so the input box grows to 44px and the padding shrinks
     the visible swatch back to a dot. The pill grows with it. */
  .vt-tagpick {
    width: 44px;
    height: 44px;
    padding: 15px;
  }
  .vt-tag { min-height: 44px; }
}

/* -------------------------------------------------------------- board buttons
   Add / Save / Cancel speak the mission board's button language: mono, small
   caps, hairline pill, ice on hover. Only the one primary action in view is
   filled. */
.vt-bbtn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border: 1px solid rgba(15, 23, 42, 0.14);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.62);
  color: var(--frost-ink-2);
  font-family: var(--frost-mono, ui-monospace, "SF Mono", Menlo, monospace);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  cursor: pointer;
  transition: border-color 0.16s ease, color 0.16s ease, background 0.16s ease;
}
.vt-bbtn:hover:not(:disabled) {
  border-color: rgba(14, 165, 233, 0.4);
  color: var(--frost-ice-deep);
  background: #eaf6fd;
}
.vt-bbtn:disabled { opacity: 0.45; cursor: default; }
.vt-bbtn:focus-visible { outline: 2px solid #0ea5e9; outline-offset: 2px; }
.vt-bbtn.is-primary {
  border-color: rgba(2, 132, 199, 0.55);
  background: linear-gradient(180deg, #38bdf8 0%, #0ea5e9 100%);
  color: #ffffff;
  box-shadow: 0 1px 2px rgba(2, 132, 199, 0.28);
}
.vt-bbtn.is-primary:hover:not(:disabled) {
  background: linear-gradient(180deg, #22d3ee 0%, #0284c7 100%);
  color: #ffffff;
}
.vt-addbtn { margin-left: auto; flex: none; }

.vt-alert {
  margin: 0 0 12px;
  padding: 9px 12px;
  border: 1px solid rgba(244, 63, 94, 0.28);
  border-radius: 10px;
  background: rgba(255, 241, 242, 0.82);
  color: #9f1239;
  font-size: 12px;
}

/* ----------------------------------------------------------------- tag filter
   The filter is a dial, not a chip strip: a hairline trigger opening a frost
   panel with one row per tag — tap the row to filter, tap the swatch to colour
   that tag. Trigger metrics mirror the board's SelectSheet. */
.vt-tagrow { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.vt-tfd { position: relative; }
.vt-tfd-trigger {
  appearance: none;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 42px;
  padding: 8px 11px;
  background: linear-gradient(180deg, #ffffff 0%, #f7fafd 100%);
  border: 1px solid #d7e1ec;
  border-radius: 10px;
  color: #0e1b28;
  font-family: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  box-shadow: inset 0 1px 2px rgba(15, 23, 42, 0.04), 0 1px 2px rgba(15, 23, 42, 0.05);
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}
.vt-tfd-trigger:hover { border-color: rgba(14, 165, 233, 0.45); }
.vt-tfd-trigger.is-open,
.vt-tfd-trigger:focus-visible {
  outline: none;
  border-color: rgba(14, 165, 233, 0.75);
  box-shadow: inset 0 1px 2px rgba(15, 23, 42, 0.04), 0 0 0 3px rgba(14, 165, 233, 0.18);
}
.vt-tfd-value {
  max-width: 190px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--frost-mono, ui-monospace, "SF Mono", Menlo, monospace);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.09em;
  text-transform: uppercase;
}
.vt-tfd-trigger svg { color: rgba(15, 23, 42, 0.45); }

.vt-tfd-panel {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 40;
  width: 268px;
  max-height: 320px;
  overflow-y: auto;
  padding: 8px;
  background: rgba(255, 255, 255, 0.96);
  backdrop-filter: blur(10px) saturate(118%);
  border: 1px solid #d7e1ec;
  border-radius: 12px;
  box-shadow: 0 12px 28px rgba(15, 23, 42, 0.14), 0 2px 6px rgba(15, 23, 42, 0.06);
}
.vt-tfd-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 4px 6px;
}
.vt-tfd-k {
  font-family: var(--frost-mono, ui-monospace, "SF Mono", Menlo, monospace);
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
}
.vt-tfd-clear {
  appearance: none;
  border: none;
  background: none;
  padding: 2px 4px;
  color: var(--frost-ice-deep);
  font-family: var(--frost-mono, ui-monospace, "SF Mono", Menlo, monospace);
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  cursor: pointer;
}
.vt-tfd-list { display: flex; flex-direction: column; gap: 2px; }
.vt-tfd-row {
  display: flex;
  align-items: center;
  gap: 4px;
  border-radius: 8px;
  transition: background 0.14s ease;
}
.vt-tfd-row:hover { background: rgba(14, 165, 233, 0.07); }
.vt-tfd-row.is-on { background: rgba(14, 165, 233, 0.11); }
.vt-tfd-pick {
  appearance: none;
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 6px;
  border: none;
  background: none;
  text-align: left;
  cursor: pointer;
  font-size: 12.5px;
  color: var(--frost-ink);
}
.vt-tfd-pick:focus-visible { outline: 2px solid #0ea5e9; outline-offset: -2px; border-radius: 8px; }
.vt-tfd-box {
  flex: none;
  width: 14px;
  height: 14px;
  border: 1px solid rgba(15, 23, 42, 0.28);
  border-radius: 4px;
  background: #ffffff;
  position: relative;
}
.vt-tfd-row.is-on .vt-tfd-box {
  border-color: #0ea5e9;
  background: #0ea5e9;
}
.vt-tfd-row.is-on .vt-tfd-box::after {
  content: "";
  position: absolute;
  inset: 3px 2px 5px 2px;
  border-left: 1.6px solid #ffffff;
  border-bottom: 1.6px solid #ffffff;
  transform: rotate(-45deg);
}
.vt-tfd-dot {
  flex: none;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: rgba(14, 165, 233, 0.22);
}
.vt-tfd-dot.has-colour { background: var(--vt-tagc); }
.vt-tfd-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vt-tfd-swatch {
  position: relative;
  flex: none;
  width: 26px;
  height: 26px;
  border-radius: 7px;
  border: 1px solid rgba(15, 23, 42, 0.14);
  overflow: hidden;
  cursor: pointer;
}
.vt-tfd-swatch input[type="color"] {
  position: absolute;
  inset: -6px;
  width: calc(100% + 12px);
  height: calc(100% + 12px);
  padding: 0;
  border: none;
  background: none;
  cursor: pointer;
}
.vt-tfd-swatch input[type="color"]::-webkit-color-swatch-wrapper { padding: 0; }
.vt-tfd-swatch input[type="color"]::-webkit-color-swatch { border: none; }
.vt-tfd-swatch input[type="color"]::-moz-color-swatch { border: none; }
.vt-tfd-swatch:focus-within {
  outline: 2px solid var(--frost-ice);
  outline-offset: 2px;
}

/* --------------------------------------------------------------------- kinds */
.vt-kindrow { display: flex; flex-direction: column; gap: 6px; }
.vt-kindgrid { display: flex; flex-wrap: wrap; gap: 6px; }
.vt-kindchip {
  appearance: none;
  padding: 5px 10px;
  border: 1px solid rgba(15, 23, 42, 0.14);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.7);
  color: var(--frost-ink-2);
  font-family: var(--frost-mono, ui-monospace, "SF Mono", Menlo, monospace);
  font-size: 9.5px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  cursor: pointer;
  transition: border-color 0.14s ease, color 0.14s ease, background 0.14s ease;
}
.vt-kindchip:hover { border-color: rgba(14, 165, 233, 0.4); color: var(--frost-ice-deep); }
.vt-kindchip.is-on {
  border-color: rgba(2, 132, 199, 0.55);
  background: rgba(14, 165, 233, 0.12);
  color: var(--frost-ice-deep);
}
.vt-kindchip:focus-visible { outline: 2px solid #0ea5e9; outline-offset: 2px; }
.vt-chip-kind .v { color: var(--frost-ice-deep); }

/* a note has no secret: say so rather than leaving the strip blank */
.vt-nosecret {
  font-family: var(--frost-mono, ui-monospace, "SF Mono", Menlo, monospace);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
}

/* Mobile last, so these floors beat the base rules above (source order, not
   specificity, decides ties). */
@media (max-width: 760px) {
  .vt-bbtn { min-height: 44px; padding: 10px 14px; font-size: 10px; }
  .vt-addbtn { width: 100%; justify-content: center; }
  .vt-tfd-trigger { min-height: 44px; width: 100%; }
  .vt-tfd-value { max-width: none; flex: 1 1 auto; font-size: 12px; }
  .vt-tfd-panel { width: min(300px, calc(100vw - 32px)); max-height: 60vh; }
  .vt-tfd-pick { min-height: 44px; }
  .vt-tfd-swatch { width: 44px; height: 44px; }
  .vt-tfd-swatch input[type="color"] { inset: -8px; }
  .vt-kindchip { min-height: 44px; padding: 10px 14px; font-size: 10px; }
  .vt-tagrow { align-items: stretch; }
  .vt-tagrow .vt-fhint { align-self: center; }
  .vt-gen { min-height: 44px; }
  /* The sheet is taller than a phone. Let it scroll and pin Save/Cancel to the
     foot, so the primary action is never parked below the visible dialog. */
  .modal .vt-sheet {
    max-height: calc(100dvh - 200px);
    overflow-y: auto;
    padding-right: 2px;
  }
  .modal .vt-sheet .vt-actions {
    position: sticky;
    bottom: 0;
    z-index: 2;
    margin-top: 2px;
    padding: 10px 0 2px;
    background: linear-gradient(180deg, rgba(248, 250, 252, 0) 0%, rgba(248, 250, 252, 0.97) 26%);
  }
}

/* ------------------------------------------------------ grant count row
   One component feeds the card and the pop-up, so both surfaces always show
   the same number. The count is visible without interaction; the button only
   discloses the agent list. */
.vt-grant {
  position: relative; z-index: 2;
  margin: 0 12px 8px;
  display: flex; align-items: center; flex-wrap: wrap; gap: 6px;
  min-height: 26px;
}
.vt-grant-k {
  flex: none;
  font-family: var(--frost-mono);
  font-size: 8px; letter-spacing: 0.12em; text-transform: uppercase;
  color: var(--frost-ink-3); white-space: nowrap;
}
.vt-grant-ctl {
  appearance: none;
  display: inline-flex; align-items: center; gap: 6px;
  min-height: 26px; padding: 2px 8px 2px 4px; margin: 0;
  border: 1px solid rgba(14, 165, 233, 0.34); border-radius: 999px;
  background: rgba(255, 255, 255, 0.86); color: var(--frost-ice-deep);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.75);
  font: inherit; cursor: pointer; white-space: nowrap; flex: none;
}
.vt-grant-ctl.is-open {
  border-color: rgba(14, 165, 233, 0.78); background: var(--frost-panel-2);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.75), 0 0 0 3px rgba(14, 165, 233, 0.18);
}
.vt-grant-ctl:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 2px; }
.vt-grant-ctl.is-zero { border-color: var(--frost-hair); background: rgba(255, 255, 255, 0.62); color: var(--frost-ink-3); }
.vt-grant-ctl.is-zero .vt-grant-n { background: rgba(15, 23, 42, 0.07); color: var(--frost-ink-3); }
.vt-grant-ctl.is-zero .vt-grant-u { color: var(--frost-ink-3); }
.vt-grant-ctl.is-pending { opacity: 0.55; }
.vt-grant-n {
  flex: none; display: inline-flex; align-items: center; justify-content: center;
  min-width: 16px; padding: 1px 4px; border-radius: 999px;
  background: var(--frost-ice-wash-2); color: var(--frost-ice-deep);
  font-family: var(--frost-mono); font-size: 10px; font-weight: 700;
  font-variant-numeric: tabular-nums; line-height: 1.25;
}
.vt-grant-u {
  flex: none;
  font-family: var(--frost-mono); font-size: 8px; letter-spacing: 0.1em;
  text-transform: uppercase; color: var(--frost-ink-2);
}
.vt-grant-caret { flex: none; width: 8px; height: 5px; color: var(--frost-ink-3); transition: transform 0.15s ease; }
.vt-grant-ctl.is-open .vt-grant-caret { transform: rotate(180deg); color: var(--frost-ice-deep); }
.vt-grant-note {
  margin-left: auto; flex: none;
  font-family: var(--frost-mono); font-size: 7px; letter-spacing: 0.1em;
  text-transform: uppercase; color: var(--frost-ink-3); white-space: nowrap;
}
.vt-glist {
  flex: 1 1 100%;
  border: 1px solid rgba(255, 255, 255, 0.95); border-radius: var(--frost-radius-sm);
  overflow: hidden;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.86) 0%, rgba(243, 250, 255, 0.72) 100%);
  box-shadow: inset 0 1px 0 #ffffff, 0 1px 2px rgba(15, 23, 42, 0.04), 0 12px 24px -20px rgba(3, 105, 161, 0.55);
}
.vt-glist-h {
  display: flex; align-items: center; gap: 6px;
  min-height: 26px; padding: 5px 10px;
  border-bottom: 1px solid rgba(15, 23, 42, 0.06);
  background: rgba(255, 255, 255, 0.55);
}
.vt-glist-k { font-family: var(--frost-mono); font-size: 7.5px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--frost-ink-3); }
.vt-glist-n { margin-left: auto; font-family: var(--frost-mono); font-size: 7.5px; letter-spacing: 0.1em; text-transform: uppercase; color: var(--frost-ice-deep); }
.vt-grow {
  display: flex; align-items: center; gap: 8px;
  min-height: 32px; padding: 5px 10px; min-width: 0;
  border-top: 1px solid rgba(15, 23, 42, 0.05);
}
.vt-grow:first-of-type { border-top: 0; }
.vt-gdot { flex: none; width: 6px; height: 6px; border-radius: 999px; background: var(--frost-teal); box-shadow: 0 0 0 3px rgba(20, 184, 166, 0.14); }
.vt-gdot.is-idle { background: rgba(15, 23, 42, 0.24); box-shadow: none; }
.vt-gname { min-width: 0; display: flex; align-items: center; gap: 5px; font-size: 11px; font-weight: 500; color: var(--frost-ink); }
.vt-gname .t { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.vt-gname .inactive { flex: none; font-family: var(--frost-mono); font-size: 7px; letter-spacing: 0.1em; text-transform: uppercase; color: var(--frost-ink-3); }
.vt-gscope { margin-left: auto; flex: none; font-family: var(--frost-mono); font-size: 7px; letter-spacing: 0.09em; text-transform: uppercase; padding: 1px 5px; border-radius: 999px; background: var(--frost-ice-wash-2); color: var(--frost-ice-deep); }
.vt-glist-empty { display: flex; align-items: center; gap: 8px; min-height: 34px; padding: 5px 8px; font-family: var(--frost-mono); font-size: 8.5px; letter-spacing: 0.04em; color: var(--frost-ink-2); }
.vt-glist-retry { margin-left: auto; flex: none; appearance: none; border: 1px solid var(--frost-hair-strong); border-radius: 999px; background: rgba(255, 255, 255, 0.8); color: var(--frost-ice-deep); font-family: var(--frost-mono); font-size: 8px; letter-spacing: 0.1em; text-transform: uppercase; padding: 3px 8px; cursor: pointer; }
.vt-glist-retry:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 2px; }

/* ------------------------------------------------------- the card hit area */
.vt-card { cursor: pointer; }
.vt-card:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: -3px; }
.vt-card:focus-visible .vt-facet { opacity: 1; }

/* --------------------------------------------------------- the detail pop-up
   Approved "02 Frosted Pane": the overlay goes SOFT, not dark — a white veil
   over a heavy blur, a bloom behind the pane, and one sheet of frosted glass
   (white hairline rim, lit ice catch across the top, faint specular sweep).
   Fixed overlay: it never participates in the grid, so opening it cannot grow
   or reflow the cards behind it. Every row is a flex/grid container with a
   minimum row height, so a wrapping value can never pull its label off
   centre. */
.vt-pop-backdrop {
  position: fixed; inset: 0; z-index: 70;
  display: flex; align-items: center; justify-content: center;
  padding: 16px;
  background: radial-gradient(ellipse 66% 58% at 50% 42%,
    rgba(255, 255, 255, 0.62) 0%, rgba(244, 249, 253, 0.66) 54%, rgba(230, 240, 249, 0.78) 100%);
  backdrop-filter: blur(9px) saturate(120%);
  -webkit-backdrop-filter: blur(9px) saturate(120%);
}
/* a soft bloom of light behind the pane — the glass is lit from above */
.vt-pop-backdrop::before {
  content: "";
  position: absolute; left: 50%; top: 50%;
  transform: translate(-50%, -56%);
  width: min(760px, 96vw); height: min(640px, 86vh);
  pointer-events: none; border-radius: 50%; filter: blur(2px);
  background: radial-gradient(closest-side, rgba(255, 255, 255, 0.92) 0%, rgba(224, 244, 255, 0.55) 46%, rgba(224, 244, 255, 0) 78%);
}
.vt-pop {
  position: relative; z-index: 1;
  display: flex; flex-direction: column;
  width: min(470px, 100%); max-height: min(92dvh, 760px);
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, 0.9); border-radius: var(--frost-radius-sm);
  background:
    radial-gradient(120% 70% at 12% 0%, rgba(56, 189, 248, 0.10) 0%, rgba(56, 189, 248, 0) 58%),
    radial-gradient(90% 60% at 96% 100%, rgba(139, 92, 246, 0.07) 0%, rgba(139, 92, 246, 0) 60%),
    linear-gradient(180deg, rgba(255, 255, 255, 0.95) 0%, rgba(246, 251, 254, 0.90) 46%, rgba(237, 246, 252, 0.92) 100%);
  backdrop-filter: blur(26px) saturate(150%);
  -webkit-backdrop-filter: blur(26px) saturate(150%);
  box-shadow:
    0 0 0 1px rgba(14, 165, 233, 0.14),
    inset 0 1px 0 rgba(255, 255, 255, 1),
    inset 0 -1px 0 rgba(255, 255, 255, 0.7),
    0 3px 6px rgba(15, 23, 42, 0.05),
    0 40px 76px -34px rgba(15, 23, 42, 0.38),
    0 0 84px -30px rgba(14, 165, 233, 0.30);
}
/* the top rim: one hair of ice across the pane */
.vt-pop::before {
  content: "";
  position: absolute; left: 22px; right: 22px; top: 0; height: 1px; pointer-events: none;
  background: linear-gradient(90deg, rgba(14, 165, 233, 0), rgba(14, 165, 233, 0.85) 22%, rgba(34, 211, 238, 0.9) 50%, rgba(14, 165, 233, 0.85) 78%, rgba(14, 165, 233, 0));
}
/* faint specular sweep — the "frost" in the pane */
.vt-pop::after {
  content: "";
  position: absolute; inset: 0; pointer-events: none; border-radius: inherit;
  background: linear-gradient(112deg, rgba(255, 255, 255, 0.55) 0 14%, rgba(255, 255, 255, 0) 14% 54%, rgba(255, 255, 255, 0.34) 54% 62%, rgba(255, 255, 255, 0) 62%);
}
.vt-pop:focus { outline: none; }
.vt-pop-hd {
  position: relative; z-index: 2;
  flex: none; display: flex; align-items: center; gap: 10px;
  min-height: 56px; padding: 12px 14px 10px;
}
.vt-pop-kind {
  flex: none; align-self: center;
  font-family: var(--frost-mono); font-size: 7.5px; letter-spacing: 0.14em; text-transform: uppercase;
  color: #ffffff; background: linear-gradient(180deg, #38bdf8 0%, #0ea5e9 100%);
  border: 1px solid rgba(2, 132, 199, 0.45); border-radius: 999px; padding: 3px 9px; white-space: nowrap;
  box-shadow: 0 4px 10px -6px rgba(2, 132, 199, 0.9);
}
.vt-pop-t { position: relative; z-index: 2; min-width: 0; display: flex; flex-direction: column; justify-content: center; gap: 3px; }
.vt-pop-t b { font-size: 21px; font-weight: 600; letter-spacing: -0.02em; color: var(--frost-ink); line-height: 1.15; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.vt-pop-t span { font-family: var(--frost-mono); font-size: 9px; letter-spacing: 0.06em; color: var(--frost-ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.vt-pop-x {
  position: relative; z-index: 2;
  margin-left: auto; flex: none;
  width: 34px; height: 34px; padding: 0 0 2px;
  display: grid; place-items: center;
  appearance: none; border: 1px solid rgba(255, 255, 255, 0.9); border-radius: 8px;
  background: rgba(255, 255, 255, 0.6); color: var(--frost-ink-2);
  font-size: 15px; line-height: 1; cursor: pointer;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06), inset 0 1px 0 #ffffff;
}
.vt-pop-x:hover { border-color: rgba(14, 165, 233, 0.35); background: #ffffff; color: var(--frost-ice-deep); }
.vt-pop-x:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 2px; }
.vt-pop-bd {
  position: relative; z-index: 2;
  flex: 1 1 auto; min-height: 0; overflow-y: auto;
  padding: 0 14px 14px;
  display: flex; flex-direction: column; gap: 12px;
}

/* detail pairs — label above value, one white-tinted hairline per row */
.vt-meta { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 0 18px; margin: 0; }
.vt-meta-cell { display: grid; gap: 3px; align-content: center; min-width: 0; min-height: 46px; padding: 7px 0; border-top: 1px solid rgba(15, 23, 42, 0.06); }
.vt-meta-cell.vt-span2 { grid-column: 1 / -1; }
.vt-meta .mk {
  font-family: var(--frost-mono); font-size: 7.5px; letter-spacing: 0.15em; text-transform: uppercase;
  color: var(--frost-ink-3);
}
.vt-meta .mv {
  min-width: 0;
  font-family: var(--frost-mono); font-size: 11px; line-height: 1.4;
  color: var(--frost-ink); letter-spacing: 0.02em;
  overflow-wrap: anywhere;
}
.vt-meta .mv.link { color: var(--frost-ice-deep); }
/* -------------------------------------------------- the tags chip input
    Approved amendment: the Tags cell is editable inside the pop-up — every
    pill renames in place and carries an × to remove, and a trailing field
    appends. One chip input, the same .vt-tag pills the cards wear; no new
    component library. */
.vt-pop-tags { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; min-width: 0; }
/* the pop-up wears the design's whiter pill; a tagged colour still tints it */
.vt-pop-tags .vt-tag:not(.has-colour) {
  background: rgba(255, 255, 255, 0.62);
  border-color: rgba(14, 165, 233, 0.34);
  color: var(--frost-ice-deep);
}
.vt-pop-tags .vt-tag { max-width: 210px; }
.vt-tag-btn {
  min-width: 0; padding: 0; border: none; background: none; font: inherit; color: inherit;
  cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.vt-tag-btn:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 2px; border-radius: 3px; }
.vt-tag-x {
  flex: none; display: grid; place-items: center;
  width: 15px; height: 15px; padding: 0;
  appearance: none; border: none; border-radius: 999px;
  background: rgba(255, 255, 255, 0.7); color: var(--frost-ice-deep);
  font-size: 10px; line-height: 1; cursor: pointer;
}
.vt-tag-x:hover { background: #ffffff; color: var(--frost-rose); }
.vt-tag-x:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 2px; }
.vt-tag-edit {
  width: 128px; min-width: 0; padding: 1px 4px;
  font: inherit; font-size: 9px; letter-spacing: 0.11em; text-transform: uppercase;
  color: var(--frost-ink);
  background: rgba(255, 255, 255, 0.95);
  border: 1px solid rgba(14, 165, 233, 0.75); border-radius: 4px;
  outline: none;
}
.vt-tag-add {
  flex: 1 1 120px; min-width: 110px; max-width: 190px;
  padding: 3px 8px;
  font-family: var(--frost-mono); font-size: 9px; letter-spacing: 0.11em; text-transform: uppercase;
  color: var(--frost-ink);
  background: rgba(255, 255, 255, 0.72);
  border: 1px dashed var(--frost-hair-strong); border-radius: 999px;
}
.vt-tag-add::placeholder { color: var(--frost-ink-3); text-transform: none; letter-spacing: 0.06em; }
.vt-tag-add:focus-visible { outline: none; border-style: solid; border-color: rgba(14, 165, 233, 0.75); background: #ffffff; box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.18); }
.vt-tag-err {
  flex: 1 1 100%;
  font-family: var(--frost-mono); font-size: 8px; letter-spacing: 0.08em; text-transform: uppercase;
  color: var(--frost-rose);
}

/* secret row — the inner tray: same glass one tier lighter, white catch on top */
.vt-sec {
  display: flex; align-items: center; gap: 9px;
  min-height: 46px; padding: 8px 10px;
  border: 1px solid rgba(255, 255, 255, 0.95); border-radius: var(--frost-radius-sm);
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.92) 0%, rgba(240, 249, 255, 0.80) 100%);
  box-shadow: inset 0 1px 0 #ffffff, 0 1px 2px rgba(15, 23, 42, 0.05), 0 10px 22px -18px rgba(3, 105, 161, 0.6);
}
.vt-sec-mask {
  flex: 1 1 auto; min-width: 0;
  font-family: var(--frost-mono); font-size: 14px; letter-spacing: 0.26em;
  color: var(--frost-ink); overflow-wrap: anywhere;
}
.vt-sec .vt-btn {
  flex: none; min-height: 28px; padding: 5px 12px;
  font-family: var(--frost-mono); font-size: 8px; letter-spacing: 0.12em;
  color: var(--frost-ice-deep); background: rgba(255, 255, 255, 0.85);
  border: 1px solid rgba(14, 165, 233, 0.30); border-radius: 999px;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05), inset 0 1px 0 #ffffff;
}
.vt-sec .vt-btn:hover { background: #ffffff; border-color: rgba(14, 165, 233, 0.62); color: var(--frost-ice-deep); }
.vt-sec .vt-btn.vt-revealed,
.vt-sec .vt-btn.vt-copied { color: var(--frost-teal); background: var(--frost-ice-wash); border-color: rgba(14, 165, 233, 0.62); }
.vt-sec-hint { flex: none; font-family: var(--frost-mono); font-size: 7px; letter-spacing: 0.09em; text-transform: uppercase; color: var(--frost-ink-3); white-space: nowrap; }

/* section heads + trays — blocks are separated by air and by the glass tiers,
   never by a rule above them */
.vt-pop-block { display: flex; flex-direction: column; gap: 6px; padding-top: 2px; }
.vt-pop-grantrow { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-height: 36px; }
.vt-pop-grantrow .vt-grant { margin: 0; min-height: 0; }
.vt-pop-grantrow .vt-grant-note { margin-left: auto; }
.vt-pop-k { display: flex; align-items: center; gap: 6px; min-height: 24px; font-family: var(--frost-mono); font-size: 7.5px; letter-spacing: 0.16em; text-transform: uppercase; color: var(--frost-ink-3); }
.vt-pop-k .grow { flex: 1; }

/* history — read only, one white-tinted hairline between events */
.vt-hist { display: flex; flex-direction: column; gap: 0; }
.vt-hist-row {
  display: grid; grid-template-columns: 64px minmax(0, 1fr) auto;
  align-items: center; gap: 8px;
  min-height: 30px; padding: 4px 0;
  border-top: 1px solid rgba(15, 23, 42, 0.05);
  font-family: var(--frost-mono); font-size: 9px; color: var(--frost-ink-2);
}
.vt-hist-row:first-child { border-top: 0; }
.vt-hist-row .hd { font-size: 7px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--frost-ink-3); white-space: nowrap; }
.vt-hist-row .ht { min-width: 0; line-height: 1.35; color: var(--frost-ink); overflow-wrap: anywhere; }
.vt-hist-row .hw { font-size: 7px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--frost-ink-3); white-space: nowrap; }

/* footer — delete left of a rule, primary hard right; the pane's foot is the
   same glass, lit from above by a white catch */
.vt-pop-ft {
  position: relative; z-index: 2;
  flex: none; display: flex; align-items: center; gap: 8px;
  min-height: 56px; padding: 10px 14px calc(10px + env(safe-area-inset-bottom));
  border-top: 1px solid rgba(255, 255, 255, 0.95);
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.34) 0%, rgba(236, 246, 252, 0.62) 100%);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.9);
}
.vt-pop-rule { flex: none; width: 1px; align-self: stretch; margin: 4px 2px; background: var(--frost-hair-strong); }
.vt-pop-right { margin-left: auto; display: flex; align-items: center; gap: 8px; }
.vt-pop-delhint { min-width: 0; font-family: var(--frost-mono); font-size: 7px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--frost-ink-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.vt-pop-ft .vt-bbtn {
  background: rgba(255, 255, 255, 0.72);
  border-color: rgba(15, 23, 42, 0.13);
  color: var(--frost-ink-2);
  box-shadow: inset 0 1px 0 #ffffff;
}
.vt-pop-ft .vt-bbtn:hover { background: #ffffff; color: var(--frost-ink); border-color: rgba(15, 23, 42, 0.22); }
.vt-pop-ft .vt-bbtn.is-primary {
  background: linear-gradient(180deg, #38bdf8 0%, #0ea5e9 100%);
  border-color: rgba(2, 132, 199, 0.55);
  color: #ffffff;
  box-shadow: 0 1px 2px rgba(2, 132, 199, 0.28), 0 10px 20px -12px rgba(14, 165, 233, 0.85), inset 0 1px 0 rgba(255, 255, 255, 0.45);
}
.vt-pop-ft .vt-bbtn.is-primary:hover {
  background: linear-gradient(180deg, #7dd3fc 0%, #0284c7 100%);
  color: #ffffff;
}
.vt-bbtn.is-danger { color: var(--frost-rose); border-color: rgba(239, 68, 68, 0.28); background: rgba(255, 255, 255, 0.7); }
.vt-bbtn.is-danger:hover:not(:disabled) { color: var(--frost-rose); border-color: rgba(239, 68, 68, 0.55); background: #ffffff; }
.vt-bbtn.is-danger.is-armed { color: #ffffff; background: var(--frost-rose); border-color: var(--frost-rose); }

@media (max-width: 760px) {
  .vt-grant { margin: 0 12px 10px; gap: 4px 8px; }
  .vt-grant-note { display: none; }
  .vt-grant-ctl { min-height: 36px; }
  .vt-grow { min-height: 40px; }
  .vt-glist-empty { min-height: 44px; }
  .vt-glist-retry { min-height: 32px; }

  /* the pop-up becomes a bottom sheet, not a centred modal */
  .vt-pop-backdrop { align-items: flex-end; padding: 0; }
  .vt-pop {
    width: 100%; max-width: none; max-height: 92dvh;
    border-radius: var(--frost-radius-sm) var(--frost-radius-sm) 0 0; border-bottom: 0;
  }
  .vt-pop-hd { min-height: 62px; }
  .vt-pop-x { width: 44px; height: 44px; }
  .vt-pop-bd { padding: 0 14px 16px; }
  .vt-meta { grid-template-columns: 1fr; }
  .vt-meta-cell.vt-span2 { grid-column: auto; }
  .vt-meta-cell { min-height: 44px; }
  /* the chip input is thumb-sized on a phone: every × and the add field
     clear 44px without changing how the pills read */
  .vt-tag-x { width: 30px; height: 30px; font-size: 13px; }
  .vt-tag-add { min-height: 44px; max-width: none; }
  .vt-tag-edit { width: min(180px, 60vw); font-size: 10px; }
  .vt-sec { min-height: 52px; }
  .vt-sec .vt-btn { min-height: 44px; padding: 8px 10px; }
  .vt-sec-hint { display: none; }
  .vt-pop-grantrow { min-height: 44px; }
  .vt-hist-row { grid-template-columns: 58px minmax(0, 1fr) auto; min-height: 36px; }
  .vt-pop-ft { min-height: 64px; padding: 10px 14px calc(10px + env(safe-area-inset-bottom)); }
  .vt-pop-ft .vt-bbtn { min-height: 44px; padding: 10px 12px; }
  .vt-pop-delhint { display: none; }
}
`;

const PASS_MASK = "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022";

const GEN_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!#$%&*+?=";

function generatePassword(): string {
  const length = 16 + Math.floor(Math.random() * 5); // 16..20
  const bytes = new Uint32Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < length; i++) out += GEN_ALPHABET[bytes[i] % GEN_ALPHABET.length];
  return out;
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Full-precision card stamp: the pop-up always carries the year. */
function stampDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "\u2014";
  return d
    .toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })
    .toUpperCase();
}

/** The service name the pop-up shows: the URL host when there is one, else the
 *  credential title. Never derived from the sealed value. */
function serviceName(item: VaultItem): string {
  if (item.url) {
    try {
      return new URL(item.url).host || item.url;
    } catch {
      return item.url;
    }
  }
  return item.title;
}

/** Credential flavours. Mirrors VAULT_KINDS in server/src/routes/vault.ts. */
type VaultKind =
  | "password"
  | "api_key"
  | "ssh_key"
  | "database"
  | "wifi"
  | "note"
  | "identity"
  | "software_license"
  | "credit_card";

/**
 * One row per kind. `idLabel` / `credLabel` rename the two generic fields so an
 * API key does not ask for a "username" and a Wi-Fi entry asks for an SSID.
 * `creds: false` drops the secret strip entirely (a secure note has no secret).
 */
const KINDS: {
  id: VaultKind;
  label: string;
  idLabel: string;
  credLabel: string;
  creds: boolean;
}[] = [
  { id: "password", label: "Password", idLabel: "Username", credLabel: "Password", creds: true },
  { id: "api_key", label: "API key", idLabel: "Key label", credLabel: "Secret key", creds: true },
  { id: "ssh_key", label: "SSH key", idLabel: "User @ host", credLabel: "Private key", creds: true },
  { id: "database", label: "Database", idLabel: "DB user", credLabel: "DB password", creds: true },
  { id: "wifi", label: "Wi-Fi", idLabel: "SSID", credLabel: "Passphrase", creds: true },
  { id: "identity", label: "Identity", idLabel: "Full name", credLabel: "Document no.", creds: true },
  {
    id: "software_license",
    label: "Licence",
    idLabel: "Registered to",
    credLabel: "Licence key",
    creds: true,
  },
  { id: "credit_card", label: "Card", idLabel: "Cardholder", credLabel: "Card number", creds: true },
  { id: "note", label: "Secure note", idLabel: "Label", credLabel: "", creds: false },
];

const KIND_BY_ID = new Map(KINDS.map((k) => [k.id, k]));

/** Unknown or missing kinds (every row written before kinds existed) read as a
 *  password, which is exactly what they are. */
function kindOf(item: { kind?: string }): (typeof KINDS)[number] {
  return (item.kind && KIND_BY_ID.get(item.kind as VaultKind)) || KINDS[0];
}

type Draft = {
  title: string;
  url: string;
  username: string;
  password: string;
  notes: string;
  tags: string[];
  kind: VaultKind;
};

const EMPTY_DRAFT: Draft = {
  title: "",
  url: "",
  username: "",
  password: "",
  notes: "",
  tags: [],
  kind: "password",
};

/* ---------------------------------------------------------------- tag colours
   Vault tags share prefs.tagColors with the kanban board (tag name -> colour),
   so a colour set here is the same entry the board reads and writes. Values are
   user data: today the board's palette stores tone names, and any hex colour is
   also accepted here. Nothing is written to a server other than the shared map.
   ------------------------------------------------------------------------- */
const PREFS_PATH = "/api/user/prefs";
/** How long a colour pick waits before it is written, so dragging through the
    colour dialog coalesces into one PATCH instead of one per pixel. */
const TAG_COLOUR_SAVE_MS = 500;

/** Tone names the kanban palette stores, mapped to the frost token each paints. */
const TONE_TOKENS: Record<string, string> = {
  ice: "--frost-ice",
  teal: "--frost-teal",
  amber: "--frost-amber",
  rose: "--frost-rose",
};

/** Resolve a frost custom property (e.g. --frost-ice) to its value in the page,
    so tone names seed the colour dialog without duplicating any hex here. The
    result is cached: tokens never change while the page is open, and card
    re-renders (search typing) would otherwise re-read computed style per tag. */
const tokenCache: Record<string, string> = {};
function frostToken(name: string): string {
  const cached = tokenCache[name];
  if (cached !== undefined && cached !== "") return cached;
  const value =
    typeof document === "undefined"
      ? ""
      : getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (value) tokenCache[name] = value;
  return value;
}

/** Is this string something CSS will accept as a colour? (Same leniency as the
    board: no format policing of user data, the browser does the accepting.) */
function cssAcceptsColour(value: string): boolean {
  if (typeof CSS === "undefined" || typeof CSS.supports !== "function") {
    return /^#[0-9a-f]{3,8}$/i.test(value);
  }
  return CSS.supports("color", value);
}

/** Expand a three-digit hex (and trim the alpha octet off an eight-digit one)
    so the value is legal for a native colour input, whose value must be
    six digits. Anything else is returned untouched. */
function toInputHex(value: string): string {
  if (/^#[0-9a-f]{6}$/i.test(value)) return value;
  if (/^#[0-9a-f]{3}$/i.test(value)) {
    const [r, g, b] = value.slice(1);
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  if (/^#[0-9a-f]{8}$/i.test(value)) return value.slice(0, 7);
  return value;
}

/* ------------------------------------------------------------- tag filter dial
   The tag filter is a dropdown, not a strip of chips: one trigger, one panel.
   Each row toggles that tag in the filter, and the swatch beside it opens the
   OS colour picker for that tag, so a colour is set here rather than on the
   card face.
   ------------------------------------------------------------------------- */
function TagFilterMenu({
  tags,
  active,
  onToggle,
  onClear,
  colourOf,
  inputValueOf,
  onColour,
}: {
  tags: string[];
  active: string[];
  onToggle: (tag: string) => void;
  onClear: () => void;
  colourOf: (tag: string) => string | null;
  inputValueOf: (tag: string) => string;
  onColour: (tag: string, colour: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const summary =
    active.length === 0 ? "Any tag" : active.length === 1 ? active[0] : `${active.length} tags`;

  return (
    <div className="vt-tfd" ref={boxRef}>
      <button
        type="button"
        className={`vt-tfd-trigger${open ? " is-open" : ""}`}
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen((v) => !v)}
      >
        <span className="vt-tfd-value">{summary}</span>
        <svg width="9" height="6" viewBox="0 0 10 6" aria-hidden="true">
          <path
            d="M1 1l4 4 4-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </svg>
      </button>

      {open && (
        <div className="vt-tfd-panel" role="group" aria-label="Filter and colour tags">
          <div className="vt-tfd-head">
            <span className="vt-tfd-k">Tags</span>
            {active.length > 0 && (
              <button type="button" className="vt-tfd-clear" onClick={onClear}>
                Clear
              </button>
            )}
          </div>
          <div className="vt-tfd-list">
            {tags.map((tag) => {
              const on = active.includes(tag);
              const colour = colourOf(tag);
              return (
                <div key={tag} className={`vt-tfd-row${on ? " is-on" : ""}`}>
                  <button
                    type="button"
                    className="vt-tfd-pick"
                    aria-pressed={on}
                    onClick={() => onToggle(tag)}
                  >
                    <span className="vt-tfd-box" aria-hidden="true" />
                    <span
                      className={`vt-tfd-dot${colour ? " has-colour" : ""}`}
                      style={
                        colour
                          ? ({ ["--vt-tagc" as string]: colour } as CSSProperties)
                          : undefined
                      }
                    />
                    <span className="vt-tfd-label">{tag}</span>
                  </button>
                  <label className="vt-tfd-swatch" title={`Colour for ${tag}`}>
                    <input
                      type="color"
                      aria-label={`Colour for ${tag}`}
                      value={inputValueOf(tag)}
                      onChange={(e) => onColour(tag, e.target.value)}
                    />
                  </label>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------ grant counts
   The same count component is rendered on the card face and inside the detail
   pop-up; both read one loaded grant map, so the two surfaces cannot disagree.
   A failed fetch renders "unknown", never a false zero. */
type Grantee = { id: string; name: string; active: boolean; tags: string[] };
type GrantsState = "loading" | "ready" | "unknown";

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Agents whose granted tags intersect this item's tags. Grants are per tag. */
function granteesFor(item: VaultItem, grantees: Grantee[]): Grantee[] {
  if (item.tags.length === 0) return [];
  return grantees.filter((agent) => agent.tags.some((tag) => item.tags.includes(tag)));
}

function GrantControl({
  count,
  state,
  open,
  onToggle,
  onRetry,
  tags,
  grantees,
}: {
  count: number;
  state: GrantsState;
  open: boolean;
  onToggle: () => void;
  onRetry: () => void;
  tags: string[];
  grantees: Grantee[];
}) {
  const listId = useId();
  const ready = state === "ready";
  const number = ready ? String(count) : state === "loading" ? "\u2026" : "\u2014";
  const unit = ready ? (count === 1 ? "agent" : "agents") : state;
  const label = ready
    ? `Readable by, ${count} ${count === 1 ? "agent" : "agents"}`
    : state === "loading"
      ? "Readable by, loading"
      : "Readable by, access unknown";

  const empty =
    state === "loading"
      ? "Loading agent access\u2026"
      : state === "unknown"
        ? "Agent access could not be loaded."
        : tags.length === 0
          ? "No tags \u2014 no agent can read this."
          : "No agent \u2014 tags are not granted.";

  return (
    <>
      <button
        type="button"
        className={`vt-grant-ctl${open ? " is-open" : ""}${
          ready && count === 0 ? " is-zero" : ""
        }${state === "loading" ? " is-pending" : ""}`}
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={label}
        onClick={(event) => {
          event.stopPropagation();
          onToggle();
        }}
      >
        <span className="vt-grant-n">{number}</span>
        <span className="vt-grant-u">{unit}</span>
        <svg className="vt-grant-caret" viewBox="0 0 10 6" aria-hidden="true">
          <path
            d="M1 1l4 4 4-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </svg>
      </button>

      {open && (
        <div
          className="vt-glist"
          id={listId}
          role="group"
          aria-label="Agents with a grant on this credential"
          onClick={(event) => event.stopPropagation()}
        >
          <div className="vt-glist-h">
            <span className="vt-glist-k">Agents that can read this</span>
            <span className="vt-glist-n">
              {ready ? `${count} total` : state === "loading" ? "loading" : "unknown"}
            </span>
          </div>
          {ready && count > 0 ? (
            grantees.map((agent) => (
              <div className="vt-grow" key={agent.id}>
                <span
                  className={`vt-gdot${agent.active ? "" : " is-idle"}`}
                  aria-hidden="true"
                />
                <span className="vt-gname">
                  <span className="t">{agent.name}</span>
                  {!agent.active && <span className="inactive">&middot; inactive</span>}
                </span>
                <span className="vt-gscope">read</span>
              </div>
            ))
          ) : (
            <div className="vt-glist-empty">
              <span>{empty}</span>
              {state === "unknown" && (
                <button
                  type="button"
                  className="vt-glist-retry"
                  onClick={(event) => {
                    event.stopPropagation();
                    onRetry();
                  }}
                >
                  Retry
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}

/* ------------------------------------------------------- editable tag row
   Approved amendment 1: the Tags cell inside the pop-up is a chip input —
   click a pill to rename it in place, × on a pill removes it, and the
   trailing field appends. It reuses the card's own .vt-tag pills and writes
   only through the caller's commit, which PATCHes the item's own
   /api/user/vault/:id (the exact path the edit sheet already uses). */
function PopupTags({
  tags,
  colourOf,
  busy,
  onCommit,
}: {
  tags: string[];
  colourOf: (tag: string) => string | null;
  busy: boolean;
  /** resolve true when the item accepted the new tag list */
  onCommit: (next: string[]) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState<number | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [addDraft, setAddDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  /* Escape must cancel the rename without also committing it on blur. */
  const cancelRef = useRef(false);

  const startRename = (index: number) => {
    setEditing(index);
    setRenameDraft(tags[index]);
    setError(null);
  };

  const commitRename = async () => {
    if (editing === null) return;
    const index = editing;
    const previous = tags[index];
    setEditing(null);
    if (cancelRef.current) {
      cancelRef.current = false;
      return;
    }
    const next = renameDraft.trim();
    if (!next || next.toLowerCase() === previous.toLowerCase()) return;
    if (tags.some((tag, i) => i !== index && tag.toLowerCase() === next.toLowerCase())) {
      setError("That tag is already on this credential.");
      return;
    }
    const ok = await onCommit(tags.map((tag, i) => (i === index ? next : tag)));
    if (!ok) setError("Could not save that tag.");
  };

  const commitAdd = async () => {
    const next = addDraft.trim();
    if (!next) {
      setAddDraft("");
      return;
    }
    if (tags.some((tag) => tag.toLowerCase() === next.toLowerCase())) {
      setError("That tag is already on this credential.");
      setAddDraft("");
      return;
    }
    const ok = await onCommit([...tags, next]);
    if (ok) setAddDraft("");
    else setError("Could not save that tag.");
  };

  const removeTag = async (tag: string) => {
    setError(null);
    const ok = await onCommit(tags.filter((t) => t !== tag));
    if (!ok) setError("Could not save that tag.");
  };

  return (
    <span className="vt-pop-tags">
      {tags.map((tag, index) => {
        const colour = colourOf(tag);
        const style = colour
          ? ({ ["--vt-tagc" as string]: colour } as CSSProperties)
          : undefined;
        const cls = `vt-tag${colour ? " has-colour" : ""}`;
        if (editing === index) {
          return (
            <span key={tag} className={cls} style={style}>
              <input
                className="vt-tag-edit"
                value={renameDraft}
                autoFocus
                aria-label={`Rename tag ${tag}`}
                onChange={(event) => {
                  setRenameDraft(event.target.value);
                  setError(null);
                }}
                onBlur={() => void commitRename()}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void commitRename();
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    cancelRef.current = true;
                    setEditing(null);
                  }
                }}
              />
            </span>
          );
        }
        return (
          <span key={tag} className={cls} style={style} title={tag}>
            <button
              type="button"
              className="vt-tag-t vt-tag-btn"
              aria-label={`Rename tag ${tag}`}
              disabled={busy}
              onClick={() => startRename(index)}
            >
              {tag}
            </button>
            <button
              type="button"
              className="vt-tag-x"
              aria-label={`Remove tag ${tag}`}
              disabled={busy}
              onClick={() => void removeTag(tag)}
            >
              &times;
            </button>
          </span>
        );
      })}
      <input
        className="vt-tag-add"
        value={addDraft}
        placeholder="Add a tag"
        aria-label="Add a tag"
        autoComplete="off"
        spellCheck={false}
        disabled={busy}
        onChange={(event) => {
          setAddDraft(event.target.value);
          setError(null);
        }}
        onBlur={() => {
          if (addDraft.trim()) void commitAdd();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === ",") {
            event.preventDefault();
            void commitAdd();
          }
        }}
      />
      {error && (
        <span className="vt-tag-err" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}

export function VaultPage() {
  const [items, setItems] = useState<VaultItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<Draft>(EMPTY_DRAFT);
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const [query, setQuery] = useState("");
  const [activeTags, setActiveTags] = useState<string[]>([]);
  const [tagColors, setTagColors] = useState<Record<string, string>>({});
  const [grantees, setGrantees] = useState<Grantee[]>([]);
  const [grantsState, setGrantsState] = useState<GrantsState>("loading");
  const [openItemId, setOpenItemId] = useState<string | null>(null);
  const [popupSecret, setPopupSecret] = useState<string | null>(null);
  const [popupCopied, setPopupCopied] = useState(false);
  const [grantOpen, setGrantOpen] = useState<string | null>(null);
  const [tagSaving, setTagSaving] = useState(false);
  const grantOpenRef = useRef<string | null>(null);
  grantOpenRef.current = grantOpen;
  const popupOpener = useRef<HTMLElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const revealTimer = useRef<number | null>(null);
  const popupTimer = useRef<number | null>(null);
  const popupCopyTimer = useRef<number | null>(null);
  const tagColorsRef = useRef<Record<string, string>>({});
  const tagColourTimer = useRef<number | null>(null);
  const confirmTimer = useRef<number | null>(null);
  const copyTimer = useRef<number | null>(null);
  const cardsRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await api<{ items: VaultItem[] }>("/api/user/vault");
      setItems(data.items);
      setError(null);
    } catch {
      setError("Could not load the vault. Try again.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
      if (revealTimer.current) window.clearTimeout(revealTimer.current);
      if (popupTimer.current) window.clearTimeout(popupTimer.current);
      if (popupCopyTimer.current) window.clearTimeout(popupCopyTimer.current);
    };
  }, [load]);

  /* Grant truth comes from the existing owner endpoints: the agent list plus
     each agent's granted tags. Any failure leaves the state "unknown" — the
     cards must never print a false 0. */
  const loadGrants = useCallback(async () => {
    setGrantsState("loading");
    try {
      const data = await api<{ agents?: Array<{ id: string; name: string; active: boolean }> }>(
        "/api/user/agents",
      );
      const agents = Array.isArray(data.agents) ? data.agents : [];
      const rows = await Promise.all(
        agents.map(async (agent) => {
          const grants = await api<{ tags?: string[] }>(
            `/api/user/agents/${agent.id}/vault-grants`,
          );
          return {
            id: agent.id,
            name: agent.name,
            active: agent.active,
            tags: Array.isArray(grants.tags) ? grants.tags : [],
          };
        }),
      );
      setGrantees(rows);
      setGrantsState("ready");
    } catch {
      setGrantsState("unknown");
    }
  }, []);

  useEffect(() => {
    void loadGrants();
  }, [loadGrants]);

  /* A revealed secret is masked when the window loses focus and after 30s. */
  useEffect(() => {
    const mask = () => {
      setRevealed({});
      setPopupSecret(null);
      if (revealTimer.current) window.clearTimeout(revealTimer.current);
      if (popupTimer.current) window.clearTimeout(popupTimer.current);
    };
    const onVisibility = () => {
      if (document.hidden) mask();
    };
    window.addEventListener("blur", mask);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", mask);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  /* Tag colours live in prefs.tagColors, the same map the kanban board reads
     and writes, so a colour set here is the colour on the board and back. The
     endpoint is optional: an older server simply leaves every tag on its
     default look. */
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const res = await api<{ prefs?: Record<string, unknown> }>(PREFS_PATH);
        const colors = res?.prefs?.tagColors;
        if (!alive || !colors || typeof colors !== "object" || Array.isArray(colors)) return;
        const map: Record<string, string> = {};
        for (const [tag, value] of Object.entries(colors as Record<string, unknown>)) {
          if (typeof value === "string" && value) map[tag] = value;
        }
        tagColorsRef.current = map;
        setTagColors(map);
      } catch {
        /* no prefs endpoint yet: tags keep their plain cyan look */
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  /* Read the whole map, change only the one key, write the whole map back
     (same shape the kanban uses), so no other tag's colour is ever clobbered. */
  const saveTagColor = useCallback((tag: string, colour: string | null) => {
    const previous = tagColorsRef.current;
    const next: Record<string, string> = { ...previous };
    if (colour) next[tag] = colour;
    else delete next[tag];
    tagColorsRef.current = next;
    setTagColors(next);
    if (tagColourTimer.current) window.clearTimeout(tagColourTimer.current);
    tagColourTimer.current = window.setTimeout(() => {
      tagColourTimer.current = null;
      void (async () => {
        try {
          await api(PREFS_PATH, { method: "PATCH", body: JSON.stringify({ tagColors: next }) });
        } catch {
          /* keep the swatch honest: reload what the server actually holds */
          try {
            const res = await api<{ prefs?: Record<string, unknown> }>(PREFS_PATH);
            const colors = res?.prefs?.tagColors;
            const map: Record<string, string> = {};
            if (colors && typeof colors === "object" && !Array.isArray(colors)) {
              for (const [t, v] of Object.entries(colors as Record<string, unknown>)) {
                if (typeof v === "string" && v) map[t] = v;
              }
            }
            tagColorsRef.current = map;
            setTagColors(map);
          } catch {
            /* leave the local map alone */
          }
        }
      })();
    }, TAG_COLOUR_SAVE_MS);
  }, []);

  /* Colour for a tag as CSS: a stored hex is used as-is, a kanban tone name is
     resolved to its frost token, and anything unusable falls back to null so
     the pill keeps its default cyan. */
  const tagColour = useCallback(
    (tag: string): string | null => {
      const raw = tagColors[tag];
      if (!raw) return null;
      if (TONE_TOKENS[raw]) return `var(${TONE_TOKENS[raw]})`;
      return cssAcceptsColour(raw) ? raw : null;
    },
    [tagColors],
  );

  /* Native colour inputs only take #rrggbb, so a tone name resolves to the hex
     its frost token paints; an unset tag seeds from the default ice tone. */
  const tagColourInputValue = useCallback(
    (tag: string): string => {
      const raw = tagColors[tag];
      if (raw && TONE_TOKENS[raw]) return toInputHex(frostToken(TONE_TOKENS[raw]));
      if (raw && raw.startsWith("#") && cssAcceptsColour(raw)) return toInputHex(raw);
      return toInputHex(frostToken("--frost-ice"));
    },
    [tagColors],
  );

  const draftValid = useMemo(() => draft.title.trim().length > 0, [draft.title]);

  /* Debounce the query: the input stays controlled and live, but the filter
     itself only re-runs 160ms after the last keystroke (and matching is purely
     client-side over already-loaded items — the list never re-fetches). */
  useEffect(() => {
    const t = window.setTimeout(() => setQuery(searchInput.trim().toLowerCase()), 160);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  /** Tags present on the loaded items — the filter vocabulary, no server calls. */
  const filterTags = useMemo(() => {
    const seen = new Set<string>();
    for (const item of items) for (const tag of item.tags) if (tag) seen.add(tag);
    return [...seen].sort((a, b) => a.localeCompare(b));
  }, [items]);

  /* Drop filter tags that no longer exist (item deleted / retagged). Depends on
     filterTags only, so it cannot loop. */
  useEffect(() => {
    setActiveTags((prev) => (prev.length ? prev.filter((t) => filterTags.includes(t)) : prev));
  }, [filterTags]);

  const filtersActive = query.length > 0 || activeTags.length > 0;

  const clearFilters = useCallback(() => {
    setSearchInput("");
    setQuery("");
    setActiveTags([]);
  }, []);

  /** Search (title / url / username / tags, case-insensitive) AND tag filter
   *  (an item must carry every selected tag). */
  const filteredItems = useMemo(() => {
    if (!filtersActive) return items;
    return items.filter((item) => {
      if (!activeTags.every((tag) => item.tags.includes(tag))) return false;
      if (!query) return true;
      const haystack = [
        item.title,
        item.url ?? "",
        item.username ?? "",
        item.tags.join("\n"),
      ]
        .join("\n")
        .toLowerCase();
      return haystack.includes(query);
    });
  }, [items, query, activeTags, filtersActive]);

  /* The card being edited stays rendered even if a filter would hide it, so an
     in-progress edit is never yanked away mid-typing. */
  const visibleItems = useMemo(() => {
    if (!editingId || filteredItems.some((it) => it.id === editingId)) return filteredItems;
    const editing = items.find((it) => it.id === editingId);
    return editing ? [editing, ...filteredItems] : filteredItems;
  }, [filteredItems, editingId, items]);

  /* Re-mask any revealed secret as soon as its card scrolls out of view, so a
     phone left on a scrolled list never keeps plaintext on screen. */
  useEffect(() => {
    const root = cardsRef.current;
    if (!root || typeof IntersectionObserver === "undefined") return;
    const cards = root.querySelectorAll<HTMLElement>("[data-vault-card]");
    if (cards.length === 0) return;
    const observer = new IntersectionObserver((entries) => {
      const left = entries
        .filter((entry) => !entry.isIntersecting)
        .map((entry) => (entry.target as HTMLElement).dataset.vaultCard)
        .filter((id): id is string => Boolean(id));
      if (left.length === 0) return;
      setRevealed((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const id of left) {
          if (id in next) {
            delete next[id];
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }, { threshold: 0 });
    cards.forEach((card) => observer.observe(card));
    return () => observer.disconnect();
  }, [visibleItems]);

  /** Every tag already in use — so re-using one is a single click. */
  const tagVocabulary: SelectSheetOption[] = useMemo(() => {
    const seen = new Set<string>();
    for (const item of items) for (const tag of item.tags) if (tag) seen.add(tag);
    for (const tag of draft.tags) if (tag) seen.add(tag);
    for (const tag of editDraft.tags) if (tag) seen.add(tag);
    return [...seen].sort((a, b) => a.localeCompare(b)).map((tag) => ({ id: tag, label: tag }));
  }, [items, draft.tags, editDraft.tags]);

  async function createItem() {
    if (!draftValid || saving) return;
    setSaving(true);
    try {
      const body: Record<string, unknown> = {
        title: draft.title.trim(),
        tags: draft.tags,
        kind: draft.kind,
      };
      if (draft.username) body.username = draft.username;
      if (draft.url) body.url = draft.url;
      if (draft.notes) body.notes = draft.notes;
      if (draft.password) body.password = draft.password;
      await api<{ item: VaultItem }>("/api/user/vault", {
        method: "POST",
        body: JSON.stringify(body),
      });
      setDraft(EMPTY_DRAFT);
      setSheetOpen(false);
      await load();
    } catch {
      setError("Could not seal that credential. Try again.");
    } finally {
      setSaving(false);
    }
  }

  function startEdit(item: VaultItem) {
    setEditingId(item.id);
    setEditDraft({
      title: item.title,
      url: item.url ?? "",
      username: item.username ?? "",
      password: "",
      notes: item.notes ?? "",
      tags: item.tags,
      kind: kindOf(item).id,
    });
    // leave any revealed password visible while editing metadata
  }

  async function saveEdit() {
    if (!editingId || saving) return;
    setSaving(true);
    try {
      const body: Record<string, unknown> = {
        title: editDraft.title.trim(),
        tags: editDraft.tags,
        kind: editDraft.kind,
      };
      // Always send these three, even when empty: omitting an empty field made
      // a cleared value silently keep its old text. The password stays opt-in,
      // because blank there means "leave it alone", not "erase it".
      body.username = editDraft.username.trim();
      body.url = editDraft.url.trim();
      body.notes = editDraft.notes;
      if (editDraft.password) body.password = editDraft.password; // blank = unchanged
      await api<{ item: VaultItem }>(`/api/user/vault/${editingId}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      setEditingId(null);
      setEditDraft(EMPTY_DRAFT);
      await load();
    } catch {
      setError("Could not update that credential. Try again.");
    } finally {
      setSaving(false);
    }
  }

  /* The pop-up's tag edits ride the item's own update path: the same
     PATCH /api/user/vault/:id the edit sheet writes with, tags only — the
     server applies whatever fields it is given. Nothing else is invented. */
  async function commitPopupTags(item: VaultItem, next: string[]): Promise<boolean> {
    if (tagSaving) return false;
    setTagSaving(true);
    try {
      await api<{ item: VaultItem }>(`/api/user/vault/${item.id}`, {
        method: "PATCH",
        body: JSON.stringify({ tags: next }),
      });
      await load();
      return true;
    } catch {
      return false;
    } finally {
      setTagSaving(false);
    }
  }

  async function reveal(item: VaultItem) {
    if (revealed[item.id]) {
      setRevealed((prev) => {
        const next = { ...prev };
        delete next[item.id];
        return next;
      });
      if (revealTimer.current) window.clearTimeout(revealTimer.current);
      return;
    }
    try {
      const data = await api<{ password: string }>(`/api/user/vault/${item.id}/reveal`, {
        method: "POST",
      });
      setRevealed((prev) => ({ ...prev, [item.id]: data.password }));
      if (revealTimer.current) window.clearTimeout(revealTimer.current);
      revealTimer.current = window.setTimeout(() => setRevealed({}), 30_000);
    } catch {
      setError("Could not unseal that password.");
    }
  }

  /** Copy never writes the plaintext into rendered state. */
  async function copy(item: VaultItem) {
    try {
      let value = revealed[item.id];
      if (!value) {
        const data = await api<{ password: string }>(`/api/user/vault/${item.id}/reveal`, {
          method: "POST",
        });
        value = data.password;
      }
      await navigator.clipboard.writeText(value);
      setCopiedId(item.id);
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopiedId(null), 1200);
    } catch {
      setError("Could not copy the password.");
    }
  }

  /** Pop-up reveal is always a fresh fetch and masks itself after 30s. */
  async function revealInPopup(item: VaultItem) {
    if (popupSecret) {
      setPopupSecret(null);
      if (popupTimer.current) window.clearTimeout(popupTimer.current);
      return;
    }
    try {
      const data = await api<{ password: string }>(`/api/user/vault/${item.id}/reveal`, {
        method: "POST",
      });
      setPopupSecret(data.password);
      if (popupTimer.current) window.clearTimeout(popupTimer.current);
      popupTimer.current = window.setTimeout(() => setPopupSecret(null), 30_000);
    } catch {
      setError("Could not unseal that password.");
    }
  }

  async function copyFromPopup(item: VaultItem) {
    try {
      let value = popupSecret;
      if (!value) {
        const data = await api<{ password: string }>(`/api/user/vault/${item.id}/reveal`, {
          method: "POST",
        });
        value = data.password;
      }
      await navigator.clipboard.writeText(value);
      setPopupCopied(true);
      if (popupCopyTimer.current) window.clearTimeout(popupCopyTimer.current);
      popupCopyTimer.current = window.setTimeout(() => setPopupCopied(false), 1200);
    } catch {
      setError("Could not copy the password.");
    }
  }

  const openDetails = useCallback((id: string, opener: HTMLElement) => {
    popupOpener.current = opener;
    setOpenItemId(id);
    setPopupSecret(null);
    setPopupCopied(false);
    setConfirmId(null);
    setGrantOpen(null);
    /* Nothing on the card behind the scrim may keep plaintext on screen. */
    setRevealed({});
    if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
    if (popupTimer.current) window.clearTimeout(popupTimer.current);
    if (revealTimer.current) window.clearTimeout(revealTimer.current);
  }, []);

  const closePopup = useCallback(() => {
    setOpenItemId(null);
    setPopupSecret(null);
    setPopupCopied(false);
    setConfirmId(null);
    setGrantOpen(null);
    if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
    if (popupTimer.current) window.clearTimeout(popupTimer.current);
  }, []);

  const openItem = openItemId ? items.find((item) => item.id === openItemId) ?? null : null;
  const popupGrantees = openItem ? granteesFor(openItem, grantees) : [];

  /* Scroll lock, focus trap, Esc and focus return for the detail pop-up. */
  useEffect(() => {
    if (!openItemId) return;
    const opener = popupOpener.current;
    const previousOverflow = document.body.style.overflow;
    const previousPadding = document.body.style.paddingRight;
    const gap = window.innerWidth - document.documentElement.clientWidth;
    document.body.style.overflow = "hidden";
    if (gap > 0) document.body.style.paddingRight = `${gap}px`;

    const dialog = popupRef.current;
    if (dialog && !dialog.contains(document.activeElement)) dialog.focus();

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (grantOpenRef.current) {
          setGrantOpen(null);
          return;
        }
        closePopup();
        return;
      }
      if (event.key !== "Tab") return;
      const current = popupRef.current;
      if (!current) return;
      const focusable = Array.from(
        current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((node) => node.offsetParent !== null || node === document.activeElement);
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (active === current) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      const inside = current.contains(active);
      if (!event.shiftKey && (document.activeElement === last || !inside)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && (document.activeElement === first || !inside)) {
        event.preventDefault();
        last.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = previousOverflow;
      document.body.style.paddingRight = previousPadding;
      if (opener && opener.isConnected) opener.focus();
    };
  }, [openItemId, closePopup]);

  function requestDelete(item: VaultItem) {
    if (confirmId !== item.id) {
      setConfirmId(item.id);
      if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
      confirmTimer.current = window.setTimeout(() => setConfirmId(null), 4000);
      return;
    }
    // second click inside the 4s window — fire the actual delete
    if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
    setConfirmId(null);
    void (async () => {
      try {
        await api(`/api/user/vault/${item.id}`, { method: "DELETE" });
        setItems((prev) => prev.filter((it) => it.id !== item.id));
        if (openItemId === item.id) closePopup();
      } catch {
        setError("Could not delete that credential.");
      }
    })();
  }

  return (
    <div className="fc-page vt-page">
      <style>{VAULT_CSS}</style>

      <div className="fc-head">
        <h1 className="fc-title">
          Vault{" "}
          <span className="fc-subtitle">
            Sealed credentials
          </span>
        </h1>
        <button
          type="button"
          className="vt-bbtn is-primary vt-addbtn"
          onClick={() => {
            setDraft(EMPTY_DRAFT);
            setSheetOpen(true);
          }}
        >
          <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
            <path d="M6 1.5v9M1.5 6h9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          Add credential
        </button>
      </div>

      <div className="fc-body">
        {error && (
          <div className="vt-alert" role="alert">
            {error}
          </div>
        )}

        {!loading && items.length > 0 && (
          <div className="vt-filters">
            <div className="vt-searchrow">
              <input
                type="search"
                className="vt-search"
                placeholder="Search title, URL or tag"
                aria-label="Search credentials"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
              {filtersActive && (
                <button type="button" className="vt-clear" onClick={clearFilters}>
                  Clear
                </button>
              )}
            </div>
            {filterTags.length > 0 && (
              <div className="vt-tagrow">
                <span className="vt-flabel">Filter</span>
                <TagFilterMenu
                  tags={filterTags}
                  active={activeTags}
                  onToggle={(tag) =>
                    setActiveTags((prev) =>
                      prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag],
                    )
                  }
                  onClear={() => setActiveTags([])}
                  colourOf={tagColour}
                  inputValueOf={tagColourInputValue}
                  onColour={saveTagColor}
                />
                {activeTags.length > 1 && <span className="vt-fhint">matches all</span>}
              </div>
            )}
          </div>
        )}

        {sheetOpen && (
          <Modal title="Seal a new credential" onClose={() => setSheetOpen(false)} wide>
            <div className="vt-sheet">
              <div className="vt-kindrow">
                <span className="vt-label">Kind</span>
                <div className="vt-kindgrid" role="group" aria-label="Credential kind">
                  {KINDS.map((k) => (
                    <button
                      key={k.id}
                      type="button"
                      className={`vt-kindchip${draft.kind === k.id ? " is-on" : ""}`}
                      aria-pressed={draft.kind === k.id}
                      onClick={() => setDraft({ ...draft, kind: k.id })}
                    >
                      {k.label}
                    </button>
                  ))}
                </div>
              </div>
            <div className="vt-grid2">
              <div className="vt-field">
                <label htmlFor="vt-new-title">Title</label>
                <input
                  id="vt-new-title"
                  autoFocus
                  value={draft.title}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                  placeholder="Mail server, side project..."
                />
              </div>
              <div className="vt-field">
                <label htmlFor="vt-new-url">URL</label>
                <input
                  id="vt-new-url"
                  value={draft.url}
                  onChange={(e) => setDraft({ ...draft, url: e.target.value })}
                  placeholder="https://..."
                />
              </div>
              <div className="vt-field">
                <label htmlFor="vt-new-user">{kindOf(draft).idLabel}</label>
                <input
                  id="vt-new-user"
                  value={draft.username}
                  onChange={(e) => setDraft({ ...draft, username: e.target.value })}
                  autoComplete="off"
                />
              </div>
              {kindOf(draft).creds && (
              <div className="vt-field">
                <label htmlFor="vt-new-pw">{kindOf(draft).credLabel}</label>
                <div className="vt-pwrow">
                  <input
                    id="vt-new-pw"
                    type="text"
                    value={draft.password}
                    onChange={(e) => setDraft({ ...draft, password: e.target.value })}
                    autoComplete="new-password"
                  />
                  <button
                    type="button"
                    className="vt-gen"
                    onClick={() => setDraft({ ...draft, password: generatePassword() })}
                  >
                    Generate
                  </button>
                </div>
              </div>
              )}
              <div className="vt-field vt-span2">
                <label htmlFor="vt-new-notes">Notes</label>
                <textarea
                  id="vt-new-notes"
                  value={draft.notes}
                  onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                />
              </div>
              <div className="vt-field vt-span2">
                <span className="vt-label">Tags</span>
                <SelectSheet
                  mode="multi"
                  creatable
                  clearable
                  value={draft.tags}
                  onChange={(next) => setDraft({ ...draft, tags: next })}
                  options={tagVocabulary}
                  placeholder="No tags"
                  aria-label="Tags"
                />
                <p className="vt-help">
                  Agents can only read credentials whose tags they are granted.
                </p>
              </div>
            </div>
            <div className="vt-actions">
              <button type="button" className="vt-bbtn" onClick={() => setSheetOpen(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="vt-bbtn is-primary"
                disabled={!draftValid || saving}
                onClick={createItem}
              >
                Save
              </button>
            </div>
            </div>
          </Modal>
        )}

        {loading ? (
          <div className="fc-panel vt-empty">
            <h2>Loading...</h2>
          </div>
        ) : items.length === 0 ? (
          <div className="fc-panel vt-empty">
            <h2>No credentials sealed yet</h2>
            <p>Everything you save here is AES-256-GCM encrypted on the server.</p>
            <p>Use the Add credential button in the toolbar above to seal your first password.</p>
          </div>
        ) : visibleItems.length === 0 ? (
          <div className="fc-panel vt-empty">
            <span className="vt-nomatch">NO MATCHES</span>
            <p>
              {activeTags.length > 0
                ? "No credential matches this search and tag filter."
                : "No credential matches your search."}
            </p>
            <button type="button" className="vt-clear" onClick={clearFilters}>
              Clear filters
            </button>
          </div>
        ) : (
          <div className="vt-cards" ref={cardsRef}>
            {visibleItems.map((item) => {
              if (editingId === item.id) {
                return (
                  <div key={item.id} className="vt-card" data-vault-card={item.id}>
                    <div className="vt-facet">
                      <span className="vt-crease" style={{ left: "24%", transform: "rotate(9deg)" }} />
                      <span className="vt-crease" style={{ left: "52%", transform: "rotate(-7deg)" }} />
                      <span className="vt-crease" style={{ left: "78%", transform: "rotate(14deg)" }} />
                      <div className="vt-shade" />
                    </div>
                    <div className="vt-edit">
                      <div className="vt-kindrow">
                        <span className="vt-label">Kind</span>
                        <div className="vt-kindgrid" role="group" aria-label="Credential kind">
                          {KINDS.map((k) => (
                            <button
                              key={k.id}
                              type="button"
                              className={`vt-kindchip${editDraft.kind === k.id ? " is-on" : ""}`}
                              aria-pressed={editDraft.kind === k.id}
                              onClick={() => setEditDraft({ ...editDraft, kind: k.id })}
                            >
                              {k.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="vt-grid2">
                        <div className="vt-field">
                          <label htmlFor={`vt-e-title-${item.id}`}>Title</label>
                          <input
                            id={`vt-e-title-${item.id}`}
                            value={editDraft.title}
                            onChange={(e) => setEditDraft({ ...editDraft, title: e.target.value })}
                          />
                        </div>
                        <div className="vt-field">
                          <label htmlFor={`vt-e-url-${item.id}`}>URL</label>
                          <input
                            id={`vt-e-url-${item.id}`}
                            value={editDraft.url}
                            onChange={(e) => setEditDraft({ ...editDraft, url: e.target.value })}
                          />
                        </div>
                        <div className="vt-field">
                          <label htmlFor={`vt-e-user-${item.id}`}>{kindOf(editDraft).idLabel}</label>
                          <input
                            id={`vt-e-user-${item.id}`}
                            value={editDraft.username}
                            onChange={(e) => setEditDraft({ ...editDraft, username: e.target.value })}
                            autoComplete="off"
                          />
                        </div>
                        {kindOf(editDraft).creds && (
                        <div className="vt-field">
                          <label htmlFor={`vt-e-pw-${item.id}`}>{kindOf(editDraft).credLabel}</label>
                          <div className="vt-pwrow">
                            <input
                              id={`vt-e-pw-${item.id}`}
                              type="text"
                              value={editDraft.password}
                              placeholder="unchanged"
                              onChange={(e) =>
                                setEditDraft({ ...editDraft, password: e.target.value })
                              }
                              autoComplete="new-password"
                            />
                            <button
                              type="button"
                              className="vt-gen"
                              onClick={() =>
                                setEditDraft({ ...editDraft, password: generatePassword() })
                              }
                            >
                              Generate
                            </button>
                          </div>
                        </div>
                        )}
                        <div className="vt-field vt-span2">
                          <label htmlFor={`vt-e-notes-${item.id}`}>Notes</label>
                          <textarea
                            id={`vt-e-notes-${item.id}`}
                            value={editDraft.notes}
                            onChange={(e) => setEditDraft({ ...editDraft, notes: e.target.value })}
                          />
                        </div>
                        <div className="vt-field vt-span2">
                          <span className="vt-label">Tags</span>
                          <SelectSheet
                            mode="multi"
                            creatable
                            clearable
                            value={editDraft.tags}
                            onChange={(next) => setEditDraft({ ...editDraft, tags: next })}
                            options={tagVocabulary}
                            placeholder="No tags"
                            aria-label="Tags"
                          />
                          <p className="vt-help">
                            Agents can only read credentials whose tags they are granted.
                          </p>
                        </div>
                      </div>
                      <div className="vt-actions">
                        <button
                          type="button"
                          className="vt-bbtn"
                          onClick={() => {
                            setEditingId(null);
                            setEditDraft(EMPTY_DRAFT);
                          }}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="vt-bbtn is-primary"
                          disabled={saving}
                          onClick={saveEdit}
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  </div>
                );
              }

              const isRevealed = revealed[item.id] !== undefined;
              const desc = item.url || item.notes || "";
              const itemGrantees = granteesFor(item, grantees);
              const cardGrantKey = `card:${item.id}`;
              return (
                <div
                  key={item.id}
                  className="vt-card"
                  data-vault-card={item.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`Open details for ${item.title}`}
                  onClick={(event) => openDetails(item.id, event.currentTarget)}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    openDetails(item.id, event.currentTarget);
                  }}
                >
                  <div className="vt-facet">
                    <span className="vt-crease" style={{ left: "24%", transform: "rotate(9deg)" }} />
                    <span className="vt-crease" style={{ left: "52%", transform: "rotate(-7deg)" }} />
                    <span className="vt-crease" style={{ left: "78%", transform: "rotate(14deg)" }} />
                    <div className="vt-shade" />
                  </div>

                  <div className="vt-top">
                    <div className="vt-hud">
                      <span className="vt-chip">
                        <span className="k">USER</span>
                        <span className="v">{item.username || "\u2014"}</span>
                      </span>
                      <span className="vt-chip vt-chip-kind">
                        <span className="k">KIND</span>
                        <span className="v">{kindOf(item).label}</span>
                      </span>
                      <span className="vt-chip">
                        <span className="k">UPD</span>
                        <span className="v">{shortDate(item.updatedAt)}</span>
                      </span>
                    </div>

                    <div className="vt-title">
                      <span className="vt-type" hidden>
                        {item.hasPassword ? "Password" : "Secret"}
                      </span>
                      <b>{item.title}</b>
                      {desc && <span title={desc}>{desc}</span>}
                    </div>
                  </div>

                  {item.tags.length > 0 && (
                    <div className="vt-tags">
                      {item.tags.map((tag) => {
                        const colour = tagColour(tag);
                        return (
                          <span
                            key={tag}
                            className={`vt-tag${colour ? " has-colour" : ""}`}
                            title={tag}
                            style={
                              colour
                                ? ({ ["--vt-tagc" as string]: colour } as CSSProperties)
                                : undefined
                            }
                          >
                            <span className="vt-tag-t">{tag}</span>
                          </span>
                        );
                      })}
                    </div>
                  )}

                  <div className="vt-grant">
                    <span className="vt-grant-k">Readable by</span>
                    <GrantControl
                      count={itemGrantees.length}
                      state={grantsState}
                      open={grantOpen === cardGrantKey}
                      onToggle={() =>
                        setGrantOpen((current) => (current === cardGrantKey ? null : cardGrantKey))
                      }
                      onRetry={() => void loadGrants()}
                      tags={item.tags}
                      grantees={itemGrantees}
                    />
                    <span className="vt-grant-note" aria-hidden="true">
                      grants are per tag
                    </span>
                  </div>

                  <div className="vt-passrow">
                    {kindOf(item).creds ? (
                    <>
                    <span className="vt-pass">
                      {isRevealed ? revealed[item.id] : PASS_MASK}
                    </span>
                    <button
                      type="button"
                      className={`vt-btn${isRevealed ? " vt-revealed" : ""}`}
                      title={isRevealed ? "Hide" : "Reveal"}
                      onClick={(event) => {
                        event.stopPropagation();
                        void reveal(item);
                      }}
                    >
                      {isRevealed ? "Hide" : "Reveal"}
                    </button>
                    <button
                      type="button"
                      className={`vt-btn${copiedId === item.id ? " vt-copied" : ""}`}
                      onClick={(event) => {
                        event.stopPropagation();
                        void copy(item);
                      }}
                    >
                      {copiedId === item.id ? "Copied" : "Copy"}
                    </button>
                    </>
                    ) : (
                      <span className="vt-nosecret">No secret stored</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {openItem &&
        createPortal(
          <div
            className="vt-pop-backdrop"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) closePopup();
            }}
          >
            <div
              ref={popupRef}
              className="vt-pop"
              role="dialog"
              aria-modal="true"
              aria-labelledby="vt-pop-title"
              aria-describedby="vt-pop-summary"
              tabIndex={-1}
            >
              <div className="vt-pop-hd">
                <span className="vt-pop-kind">{kindOf(openItem).label}</span>
                <div className="vt-pop-t">
                  <b id="vt-pop-title">{openItem.title}</b>
                  <span>{serviceName(openItem)}</span>
                </div>
                <button
                  type="button"
                  className="vt-pop-x"
                  aria-label="Close details"
                  onClick={closePopup}
                >
                  &times;
                </button>
              </div>

              <div className="vt-pop-bd">
                <dl className="vt-meta" id="vt-pop-summary">
                  <div className="vt-meta-cell">
                    <span className="mk">Service</span>
                    <span className="mv">{serviceName(openItem)}</span>
                  </div>
                  <div className="vt-meta-cell">
                    <span className="mk">Username</span>
                    <span className="mv">{openItem.username || "\u2014"}</span>
                  </div>
                  <div className="vt-meta-cell vt-span2">
                    <span className="mk">URL</span>
                    {openItem.url ? (
                      <a
                        className="mv link"
                        href={openItem.url}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {openItem.url}
                      </a>
                    ) : (
                      <span className="mv">{"\u2014"}</span>
                    )}
                  </div>
                  <div className="vt-meta-cell">
                    <span className="mk">Created</span>
                    <span className="mv">{stampDate(openItem.createdAt)}</span>
                  </div>
                  <div className="vt-meta-cell">
                    <span className="mk">Updated</span>
                    <span className="mv">{stampDate(openItem.updatedAt)}</span>
                  </div>
                  <div className="vt-meta-cell vt-span2">
                    <span className="mk">Tags</span>
                    <PopupTags
                      tags={openItem.tags}
                      colourOf={tagColour}
                      busy={tagSaving}
                      onCommit={(next) => commitPopupTags(openItem, next)}
                    />
                  </div>
                </dl>

                <div className="vt-sec">
                  {kindOf(openItem).creds ? (
                    <>
                      <span className="vt-sec-mask">
                        {popupSecret ?? PASS_MASK}
                      </span>
                      <button
                        type="button"
                        className={`vt-btn${popupSecret ? " vt-revealed" : ""}`}
                        onClick={() => void revealInPopup(openItem)}
                      >
                        {popupSecret ? "Hide" : "Reveal"}
                      </button>
                      <button
                        type="button"
                        className={`vt-btn${popupCopied ? " vt-copied" : ""}`}
                        onClick={() => void copyFromPopup(openItem)}
                      >
                        {popupCopied ? "Copied" : "Copy"}
                      </button>
                      <span className="vt-sec-hint">
                        {popupSecret ? "hidden after 30s" : "sealed"}
                      </span>
                    </>
                  ) : (
                    <span className="vt-sec-mask vt-nosecret">No secret stored</span>
                  )}
                </div>

                <div className="vt-pop-block">
                  <div className="vt-pop-k">
                    <span>Access</span>
                    <span className="grow" />
                    <span>grants are per tag</span>
                  </div>
                  <div className="vt-pop-grantrow">
                    <span className="vt-grant-k">Readable by</span>
                    <GrantControl
                      count={popupGrantees.length}
                      state={grantsState}
                      open={grantOpen === `pop:${openItem.id}`}
                      onToggle={() =>
                        setGrantOpen((current) =>
                          current === `pop:${openItem.id}` ? null : `pop:${openItem.id}`,
                        )
                      }
                      onRetry={() => void loadGrants()}
                      tags={openItem.tags}
                      grantees={popupGrantees}
                    />
                  </div>
                </div>

                <div className="vt-pop-block">
                  <div className="vt-pop-k">
                    <span>History</span>
                    <span className="grow" />
                    <span>read only</span>
                  </div>
                  <div className="vt-hist">
                    <div className="vt-hist-row">
                      <span className="hd">{stampDate(openItem.createdAt)}</span>
                      <span className="ht">Credential sealed</span>
                      <span className="hw">Owner</span>
                    </div>
                    {openItem.updatedAt !== openItem.createdAt && (
                      <div className="vt-hist-row">
                        <span className="hd">{stampDate(openItem.updatedAt)}</span>
                        <span className="ht">Details updated</span>
                        <span className="hw">Owner</span>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              <div className="vt-pop-ft">
                <button
                  type="button"
                  className={`vt-bbtn is-danger${
                    confirmId === openItem.id ? " is-armed" : ""
                  }`}
                  onClick={() => requestDelete(openItem)}
                >
                  {confirmId === openItem.id ? "Confirm delete" : "Delete"}
                </button>
                <span className="vt-pop-delhint" aria-live="polite">
                  {confirmId === openItem.id ? "Click again to confirm \u00b7 4s" : "2-step"}
                </span>
                <span className="vt-pop-rule" aria-hidden="true" />
                <div className="vt-pop-right">
                  <button type="button" className="vt-bbtn" onClick={closePopup}>
                    Close
                  </button>
                  <button
                    type="button"
                    className="vt-bbtn is-primary"
                    onClick={() => {
                      const item = openItem;
                      closePopup();
                      startEdit(item);
                    }}
                  >
                    Edit details
                  </button>
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
