import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { PageNode } from "../../types";
import { useI18n } from "../../i18n";
import {
  childFolders,
  folderById,
  folderChain,
  folderCounts,
  folderNameOf,
  folderOf,
  isPinned,
  pagesInFolder,
  resolveFolderIcon,
  rootFolderOf,
  sectionOfSeedFolder,
  seedFolderId,
  DEFAULT_FOLDER_ICON,
  FOLDER_ICONS,
  type FolderIconId,
  type StudioFolder,
  type StudioSection,
  type StudioTree,
} from "./model";

/* ==========================================================================
   WORKSTATION CHROME — the icon rail, the explorer and the phone drawer.

   The rail is the approved 56px column: one 46x48 tile per root directory,
   a 16px glyph over a 7px mono label and a 15px count badge, FIND / NEW at
   the top and ARCHIVE pinned to the foot. The centre is a Windows-Explorer
   folder view (path · back/forward/up · folders then pages). The wide text
   tree this file used to own is gone; folder operations live in the explorer
   toolbar and a per-page ⋯ menu instead.
   ========================================================================== */

export const TREE_CSS = `
/* ---------------------------------------------------------------- tabs */
.wk-tabbar { flex: none; display: flex; align-items: flex-end; gap: 4px; height: 38px; padding: 0 8px; border-bottom: 1px solid var(--frost-hair); background: linear-gradient(180deg, rgba(15, 23, 42, 0.026), rgba(15, 23, 42, 0)); overflow-x: auto; overflow-y: hidden; scrollbar-width: none; }
.wk-tabbar::-webkit-scrollbar { display: none; }
.wk-tab { position: relative; top: 1px; flex: 0 1 auto; min-width: 0; max-width: 184px; height: 30px; display: flex; align-items: center; gap: 7px; padding: 0 5px 0 9px; border: 1px solid transparent; border-bottom: 0; border-radius: 8px 8px 0 0; background: transparent; color: var(--frost-ink-2); font-size: 11.6px; cursor: pointer; }
.wk-tab:hover { background: rgba(15, 23, 42, 0.04); }
.wk-tab.on { background: var(--frost-panel-flat); border-color: var(--frost-hair); color: var(--frost-ink); font-weight: 550; }
.wk-tab.on::before { content: ""; position: absolute; left: 9px; right: 9px; top: -1px; height: 2px; border-radius: 2px; background: var(--frost-ice); }
.wk-tab.on::after { content: ""; position: absolute; left: 0; right: 0; bottom: -1px; height: 1px; background: var(--frost-panel-flat); }
.wk-tab .tci { flex: none; width: 14px; height: 14px; display: grid; place-items: center; opacity: 0.7; }
.wk-tab .tci svg { width: 13px; height: 13px; }
.wk-tab .tn { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wk-tab .ct { flex: none; font-family: var(--frost-mono); font-size: 8px; color: var(--frost-ink-3); }
.wk-tab .x { flex: none; width: 16px; height: 16px; display: grid; place-items: center; border: 0; border-radius: 4px; background: transparent; color: var(--frost-ink-3); font-size: 11px; line-height: 1; opacity: 0; cursor: pointer; }
.wk-tab:hover .x, .wk-tab.on .x { opacity: 1; }
.wk-tab .x:hover { background: rgba(15, 23, 42, 0.08); color: var(--frost-rose); }
.wk-tab-new { flex: none; width: 26px; height: 26px; margin-bottom: 5px; display: grid; place-items: center; border: 0; border-radius: 6px; background: transparent; color: var(--frost-ink-3); cursor: pointer; }
.wk-tab-new:hover { background: rgba(15, 23, 42, 0.06); color: var(--frost-ink); }
.wk-tab-new svg { width: 13px; height: 13px; }
.wk-reuse { margin-left: auto; align-self: center; display: inline-flex; align-items: center; gap: 5px; height: 20px; padding: 0 7px; border: 1px solid rgba(14, 165, 233, 0.28); border-radius: 999px; background: var(--frost-ice-wash); font-family: var(--frost-mono); font-size: 7.2px; letter-spacing: 0.07em; text-transform: uppercase; color: var(--frost-ice-deep); white-space: nowrap; flex: 0 1 auto; min-width: 0; overflow: hidden; }
.wk-reuse svg { width: 9px; height: 9px; flex: none; }
.wk-drawer-chip { display: none; }

/* --------------------------------------------------------- command bar */
.wk-cmdwrap { position: relative; flex: none; padding: 9px 12px; border-bottom: 1px solid var(--frost-hair-soft); }
.wk-omni { display: flex; align-items: center; gap: 9px; height: 38px; padding: 0 9px 0 11px; border: 1px solid var(--frost-hair); border-radius: 9px; background: var(--frost-panel-flat); color: var(--frost-ink-3); }
.wk-omni:focus-within { border-color: var(--frost-ice-deep); box-shadow: 0 0 0 3px var(--frost-glow); }
.wk-omni svg { width: 14px; height: 14px; flex: none; color: var(--frost-ink-2); }
.wk-omni input { flex: 1; min-width: 0; height: 100%; border: 0; outline: 0; background: transparent; font: inherit; font-size: 12.8px; color: var(--frost-ink); }
.wk-omni input::placeholder { color: var(--frost-ink-3); }
.wk-omni .kbd { flex: none; font-family: var(--frost-mono); font-size: 8px; letter-spacing: 0.06em; color: var(--frost-ink-3); border: 1px solid var(--frost-hair); border-radius: 4px; padding: 1px 5px; }
/* the dropdown: same card language as .wk-tree-menu, anchored under the field */
.wk-cmdbar { position: absolute; left: 12px; right: 12px; top: calc(100% - 4px); z-index: 55; max-height: min(320px, 54vh); overflow: auto; display: flex; flex-direction: column; gap: 1px; padding: 5px; border: 1px solid var(--frost-hair); border-radius: 10px; background: var(--frost-panel-flat); box-shadow: 0 24px 44px -28px rgba(15, 23, 42, 0.45); }
.wk-cmdbar::-webkit-scrollbar { width: 6px; }
.wk-cmdbar::-webkit-scrollbar-thumb { background: var(--frost-hair-strong); border-radius: 999px; }
.wk-cmdbar-row { display: flex; align-items: center; gap: 8px; width: 100%; padding: 7px 8px; border: 0; border-radius: 6px; background: transparent; text-align: left; font-size: 12.2px; color: var(--frost-ink-2); cursor: pointer; }
.wk-cmdbar-row:hover { color: var(--frost-ink); }
.wk-cmdbar-row.on { background: var(--frost-ice-wash); color: var(--frost-ink); box-shadow: inset 0 0 0 1px var(--frost-ice); }
.wk-cmdbar-row .k { flex: none; font-family: var(--frost-mono); font-size: 7.5px; letter-spacing: 0.08em; color: var(--frost-ice-deep); }
.wk-cmdbar-row .k.command { color: var(--frost-violet); }
.wk-cmdbar-row .k.folder { color: var(--frost-ice-deep); }
.wk-cmdbar-row .k.page { color: var(--frost-steel); }
.wk-cmdbar-row .t { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wk-cmdbar-row .h { flex: none; font-family: var(--frost-mono); font-size: 8px; letter-spacing: 0.04em; color: var(--frost-ink-3); }
.wk-cmdbar-none { margin: 0; padding: 13px 8px; text-align: center; font-family: var(--frost-mono); font-size: 9px; letter-spacing: 0.06em; color: var(--frost-ink-3); }

/* ------------------------------------------------------------- icon rail */
.wk-rail { position: relative; z-index: 6; padding: 8px 0; display: flex; flex-direction: column; align-items: center; gap: 4px; overflow: visible; }
.wk-rail-tile { position: relative; width: 46px; height: 48px; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; padding: 0; border: 0; border-radius: 10px; background: transparent; color: var(--frost-ink-2); cursor: pointer; }
.wk-rail-tile svg { width: 16px; height: 16px; flex: none; opacity: 0.9; }
.wk-rail-tile:hover { background: rgba(15, 23, 42, 0.05); }
.wk-rail-tile.on { background: var(--frost-ice-wash-2); color: var(--frost-ice-deep); }
.wk-rail-tile.on::before { content: ""; position: absolute; left: -5px; top: 9px; bottom: 9px; width: 2px; border-radius: 0 2px 2px 0; background: var(--frost-ice); }
.wk-rail-tile.aim { background: var(--frost-ice-wash); box-shadow: inset 0 0 0 1px rgba(14, 165, 233, 0.3); color: var(--frost-ice-deep); }
.wk-rail-tile .lab { width: 44px; height: 15px; display: flex; align-items: flex-start; justify-content: center; text-align: center; font-family: var(--frost-mono); font-size: 7px; line-height: 1.1; letter-spacing: 0.02em; text-transform: uppercase; color: var(--frost-ink-2); overflow: hidden; }
.wk-rail-tile.on .lab, .wk-rail-tile.aim .lab { color: var(--frost-ice-deep); }
.wk-rail-tile .badge { position: absolute; right: 2px; top: 3px; min-width: 15px; height: 15px; padding: 0 3px; border-radius: 999px; background: var(--frost-ink); color: var(--frost-panel-flat); font-family: var(--frost-mono); font-size: 8px; font-weight: 600; display: grid; place-items: center; box-shadow: 0 0 0 2px var(--frost-panel-flat); }
.wk-rail-tile.on .badge { box-shadow: 0 0 0 2px var(--frost-ice-wash-2); }
.wk-rail-sep { width: 22px; height: 1px; background: var(--frost-hair-soft); margin: 5px 0; flex: none; }
.wk-rail-foot { margin-top: auto; display: flex; flex-direction: column; align-items: center; gap: 4px; }
.wk-rail-tip { display: none; position: absolute; left: calc(100% + 10px); top: 50%; transform: translateY(-50%); z-index: 60; width: 196px; padding: 8px 9px 9px; border: 1px solid var(--frost-hair); border-radius: 9px; background: var(--frost-panel-flat); box-shadow: 0 20px 40px -28px rgba(15, 23, 42, 0.55); text-align: left; pointer-events: none; }
.wk-rail-tip::before { content: ""; position: absolute; left: -5px; top: 50%; margin-top: -4px; width: 8px; height: 8px; background: var(--frost-panel-flat); border-left: 1px solid var(--frost-hair); border-bottom: 1px solid var(--frost-hair); transform: rotate(45deg); }
.wk-rail-tip .tk { display: block; font-family: var(--frost-mono); font-size: 7px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--frost-ink-3); }
.wk-rail-tip b { display: block; margin: 2px 0 3px; font-size: 12.2px; font-weight: 600; letter-spacing: -0.008em; color: var(--frost-ink); }
.wk-rail-tip p { margin: 0; font-size: 10.2px; line-height: 1.45; color: var(--frost-ink-2); }
.wk-rail-tile:hover .wk-rail-tip, .wk-rail-tile:focus-visible .wk-rail-tip { display: block; }

/* ------------------------------------------------------- explorer toolbar */
.wk-exbar { position: relative; flex: none; display: flex; align-items: center; gap: 5px; height: 42px; padding: 0 10px; border-bottom: 1px solid var(--frost-hair-soft); }
.wk-navbtn { flex: none; width: 26px; height: 26px; display: grid; place-items: center; border: 0; border-radius: 6px; background: transparent; color: var(--frost-ink-2); cursor: pointer; }
.wk-navbtn svg { width: 13px; height: 13px; }
.wk-navbtn:hover:not(:disabled) { background: rgba(15, 23, 42, 0.06); }
.wk-navbtn:disabled { opacity: 0.3; cursor: default; }
.wk-vsep { flex: none; width: 1px; height: 16px; margin: 0 3px; background: var(--frost-hair-soft); }
.wk-path { flex: 1; min-width: 0; display: flex; align-items: center; gap: 1px; height: 28px; padding: 0 4px; border: 1px solid var(--frost-hair); border-radius: 7px; background: var(--frost-panel-flat); overflow-x: auto; overflow-y: hidden; scrollbar-width: none; }
.wk-path::-webkit-scrollbar { display: none; }
.wk-path .lead { flex: none; display: grid; place-items: center; opacity: 0.55; margin: 0 2px 0 4px; }
.wk-path .lead svg { width: 12px; height: 12px; }
.wk-path .seg { flex: none; display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 6px; border: 0; border-radius: 5px; background: transparent; font-family: var(--frost-mono); font-size: 8.5px; letter-spacing: 0.1em; text-transform: uppercase; color: var(--frost-ink-3); white-space: nowrap; cursor: pointer; }
.wk-path .seg:hover { background: var(--frost-ice-wash); color: var(--frost-ice-deep); }
.wk-path .seg.cur { color: var(--frost-ink-2); cursor: default; }
.wk-path .ps { flex: none; padding: 0 1px; font-family: var(--frost-mono); font-size: 8px; color: var(--frost-ink-3); opacity: 0.55; }
.wk-path .cv { font-size: 7px; opacity: 0.85; }

/* ----------------------------------------------------------- explorer list */
.wk-explorer { flex: 1; min-height: 0; display: flex; flex-direction: column; outline: none; }
.wk-collist { position: relative; flex: 1; min-height: 0; overflow: auto; }
.wk-collist::-webkit-scrollbar { width: 6px; }
.wk-collist::-webkit-scrollbar-thumb { background: var(--frost-hair-strong); border-radius: 999px; }
.wk-colhead, .wk-xrow { display: grid; grid-template-columns: minmax(0, 1fr) 128px; gap: 8px; align-items: center; }
.wk-colhead { position: sticky; top: 0; z-index: 1; height: 26px; padding: 0 14px 0 16px; border-bottom: 1px solid var(--frost-hair-soft); background: rgba(255, 255, 255, 0.92); backdrop-filter: blur(4px); font-family: var(--frost-mono); font-size: 8px; letter-spacing: 0.11em; text-transform: uppercase; color: var(--frost-ink-3); }
.wk-colhead .r { text-align: right; }
.wk-xrow { height: 34px; margin: 0 6px; padding: 0 8px 0 10px; border-radius: 6px; position: relative; cursor: default; }
.wk-xrow:hover { background: rgba(15, 23, 42, 0.045); }
.wk-xrow.sel { background: var(--frost-panel-flat); box-shadow: 0 0 0 1px var(--frost-hair); }
.wk-xrow .c1 { display: flex; align-items: center; gap: 8px; min-width: 0; }
.wk-xrow .ic { flex: none; width: 14px; height: 14px; display: grid; place-items: center; opacity: 0.68; color: var(--frost-ink-2); }
.wk-xrow .ic svg { width: 14px; height: 14px; }
.wk-xrow .fname { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--frost-mono); font-size: 9.5px; letter-spacing: 0.07em; text-transform: uppercase; color: var(--frost-ink); }
.wk-xrow .pname { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12.4px; color: var(--frost-ink-2); }
.wk-xrow.sel .pname { color: var(--frost-ink); font-weight: 520; }
.wk-xrow .kind { font-size: 10.4px; color: var(--frost-ink-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wk-xrow.nest .c1 { padding-left: 18px; }
.wk-xrow.nest .c1::before { content: ""; flex: none; width: 8px; height: 1px; background: var(--frost-hair-strong); }
.wk-xrow .go { position: absolute; right: 8px; top: 50%; transform: translateY(-50%); width: 18px; height: 18px; display: none; place-items: center; border: 0; border-radius: 4px; background: var(--frost-panel-flat); box-shadow: 0 0 0 1px var(--frost-hair); color: var(--frost-ink-3); cursor: pointer; padding: 0; }
.wk-xrow:hover .go { display: grid; }
.wk-xrow .go:hover { color: var(--frost-ice-deep); }
.wk-xrow .go svg { width: 12px; height: 12px; }
.wk-xrow .dots { margin-left: 2px; flex: none; width: 18px; height: 18px; display: grid; place-items: center; border: 0; border-radius: 4px; background: transparent; color: var(--frost-ink-3); font-size: 12px; line-height: 1; opacity: 0; cursor: pointer; padding: 0; }
.wk-xrow:hover .dots, .wk-xrow.sel .dots { opacity: 1; }
.wk-xrow .dots:hover { background: rgba(15, 23, 42, 0.07); color: var(--frost-ink); }
.wk-xrow .rowend { position: absolute; right: 6px; top: 50%; transform: translateY(-50%); display: none; align-items: center; gap: 1px; background: var(--frost-panel-flat); border-radius: 5px; box-shadow: 0 0 0 1px var(--frost-hair); padding: 0 1px; }
.wk-xrow:hover .rowend { display: flex; }
.wk-xrow:hover .kind { opacity: 0; }
.wk-xempty { padding: 30px 18px; text-align: center; font-size: 11.8px; color: var(--frost-ink-3); }
.wk-xfoot { flex: none; display: flex; align-items: center; gap: 10px; height: 26px; padding: 0 12px; border-top: 1px solid var(--frost-hair-soft); background: rgba(255, 255, 255, 0.55); font-family: var(--frost-mono); font-size: 8px; letter-spacing: 0.06em; color: var(--frost-ink-3); }
.wk-xfoot .hints { margin-left: auto; display: flex; align-items: center; gap: 4px; white-space: nowrap; }
.wk-xfoot .k { font-family: var(--frost-mono); font-size: 7.6px; border: 1px solid var(--frost-hair); border-radius: 3px; padding: 0 3px; background: var(--frost-panel-flat); }

/* --------------------------------------------- menus + inline folder field */
.wk-tree-make { display: grid; gap: 6px; margin: 8px 8px 6px; padding: 8px; border: 1px solid var(--frost-ice-deep); border-radius: 9px; background: var(--frost-panel-flat); box-shadow: 0 0 0 3px var(--frost-glow); }
.wk-tree-make input { height: 30px; padding: 0 9px; border: 1px solid var(--frost-hair); border-radius: 7px; font-size: 12px; outline: none; color: var(--frost-ink); background: var(--frost-panel-flat); }
.wk-tree-make input:focus { border-color: var(--frost-ice-deep); }
.wk-tree-make-btns { display: flex; gap: 6px; justify-content: flex-end; }
/* the optional icon row: beneath the name field, 16 cells on the rail's grid */
.wk-make-iconset { display: grid; gap: 5px; }
.wk-make-lab { display: flex; align-items: center; gap: 6px; font-family: var(--frost-mono); font-size: 7.5px; letter-spacing: 0.13em; text-transform: uppercase; color: var(--frost-ink-3); }
.wk-make-lab .r { margin-left: auto; letter-spacing: 0.06em; text-transform: none; color: var(--frost-ice-deep); }
.wk-make-icons { display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 4px; }
.wk-make-ic { position: relative; height: 27px; display: grid; place-items: center; padding: 0; border: 1px solid var(--frost-hair-soft); border-radius: 6px; background: var(--frost-panel-flat); color: var(--frost-ink-2); cursor: pointer; }
.wk-make-ic svg { width: 15px; height: 15px; }
.wk-make-ic:hover { border-color: var(--frost-ice); background: var(--frost-ice-wash); color: var(--frost-ice-deep); }
.wk-make-ic.on { border-color: var(--frost-ice); background: var(--frost-ice-wash-2); color: var(--frost-ice-deep); box-shadow: inset 0 0 0 1px var(--frost-ice); }
.wk-make-ic:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 1px; }
.wk-tree-menu { position: fixed; z-index: 80; min-width: 186px; max-height: 60vh; overflow: auto; padding: 5px; border: 1px solid var(--frost-hair); border-radius: 10px; background: var(--frost-panel-flat); box-shadow: 0 24px 44px -28px rgba(15, 23, 42, 0.45); display: grid; gap: 1px; }
.wk-tree-menu button { display: flex; align-items: center; gap: 6px; width: 100%; padding: 7px 8px; border: 0; border-radius: 6px; background: transparent; font-size: 11.8px; color: var(--frost-ink-2); text-align: left; cursor: pointer; }
.wk-tree-menu button:hover { background: var(--frost-ice-wash); color: var(--frost-ink); }
.wk-tree-menu button:disabled { opacity: 0.4; cursor: default; }
.wk-tree-menu button.danger { color: var(--frost-rose); }
.wk-tree-menu .wk-tree-menu-sep { height: 1px; margin: 4px 2px; background: var(--frost-hair-soft); }
.wk-tree-menu .wk-tree-menu-lbl { padding: 6px 8px 3px; font-family: var(--frost-mono); font-size: 7.5px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--frost-ink-3); }

/* ------------------------------------------------------- mobile drawer */
.wk-drawer-scrim { position: fixed; inset: 0; z-index: 70; background: rgba(15, 23, 42, 0.32); backdrop-filter: blur(2px); -webkit-backdrop-filter: blur(2px); }
.wk-drawer { position: fixed; left: 0; top: 0; bottom: 0; z-index: 71; width: min(300px, 86vw); display: flex; flex-direction: column; background: var(--frost-panel-flat); border-right: 1px solid var(--frost-hair); box-shadow: 0 30px 60px -30px rgba(15, 23, 42, 0.55); }
.wk-drawer-head { flex: none; display: flex; align-items: center; gap: 8px; height: 44px; padding: 0 6px 0 12px; border-bottom: 1px solid var(--frost-hair-soft); }
.wk-drawer-head .t { flex: 1; font-family: var(--frost-mono); font-size: 9px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--frost-ink-3); }
.wk-drawer-head .x { width: 44px; height: 44px; display: grid; place-items: center; border: 0; background: transparent; color: var(--frost-ink-2); font-size: 18px; line-height: 1; cursor: pointer; }
.wk-drawer-find { flex: none; display: flex; align-items: center; gap: 8px; height: 44px; margin: 8px 10px 6px; padding: 0 10px; border: 1px solid var(--frost-hair); border-radius: 9px; background: var(--frost-panel-flat); color: var(--frost-ink-3); }
.wk-drawer-find svg { width: 15px; height: 15px; flex: none; }
.wk-drawer-find input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; font: inherit; font-size: 13.5px; color: var(--frost-ink); }
.wk-drawer-list { flex: 1; min-height: 0; overflow: auto; display: flex; flex-direction: column; }
.wk-drow { flex: none; display: flex; align-items: center; gap: 9px; width: 100%; height: 44px; padding: 0 14px; border: 0; background: transparent; color: var(--frost-ink-2); text-align: left; cursor: pointer; }
.wk-drow:hover { background: rgba(15, 23, 42, 0.045); }
.wk-drow .ic { width: 14px; height: 14px; flex: none; opacity: 0.7; display: grid; place-items: center; }
.wk-drow .ic svg { width: 14px; height: 14px; }
.wk-drow .nm { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--frost-mono); font-size: 10.5px; letter-spacing: 0.08em; text-transform: uppercase; }
.wk-drow .ct { font-family: var(--frost-mono); font-size: 9.5px; color: var(--frost-ink-3); }
.wk-drow .badge { flex: none; min-width: 19px; height: 17px; padding: 0 4px; border-radius: 999px; background: var(--frost-ink); color: var(--frost-panel-flat); font-family: var(--frost-mono); font-size: 8.5px; font-weight: 600; display: grid; place-items: center; }
.wk-drow.nest { padding-left: 30px; }
.wk-drawer-arch { flex: none; border-top: 1px solid var(--frost-hair-soft); padding-bottom: env(safe-area-inset-bottom); }
.wk-drawer-empty { padding: 18px 14px; font-size: 12px; color: var(--frost-ink-3); }

@media (max-width: 900px) {
  .wk-drawer-chip { display: inline-flex; align-items: center; gap: 5px; flex: none; height: 26px; margin-bottom: 5px; padding: 0 9px; border: 1px solid var(--frost-hair); border-radius: 7px; background: var(--frost-panel-flat); font-family: var(--frost-mono); font-size: 8px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--frost-ink-2); cursor: pointer; }
  .wk-drawer-chip svg { width: 12px; height: 12px; }
  .wk-rail { display: none; }
  .wk-tabbar { height: 42px; }
  .wk-tab { height: 34px; }
  .wk-tab-new { width: 34px; height: 34px; margin-bottom: 3px; }
  .wk-cmdwrap { padding: 8px 10px; }
  .wk-omni { height: 44px; }
  .wk-exbar { height: 48px; padding: 0 8px; }
  .wk-navbtn { width: 36px; height: 36px; }
  .wk-navbtn svg { width: 16px; height: 16px; }
  .wk-xrow { height: 44px; }
  .wk-xrow:hover .kind, .wk-xrow .kind { opacity: 1; }
  .wk-xrow .go { display: grid; }
  .wk-xrow .rowend { display: none; }
  .wk-xrow .dots { width: 30px; height: 30px; opacity: 1; }
  .wk-xfoot { height: auto; min-height: 30px; flex-wrap: wrap; padding: 5px 10px; }
  .wk-xfoot .hints { display: none; }
}
@media (max-width: 560px) {
  .wk-colhead, .wk-xrow { grid-template-columns: minmax(0, 1fr) 74px; }
  .wk-colhead { padding: 0 12px 0 14px; }
  .wk-xrow { padding: 0 6px 0 8px; }
}
`;

/* ------------------------------------------------------------------ icons */

const glyph = { fill: "none", stroke: "currentColor", strokeWidth: 1.8 } as const;

function FindGlyph() {
  return (
    <svg viewBox="0 0 24 24" {...glyph} aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}

function PlusGlyph() {
  return (
    <svg viewBox="0 0 24 24" {...glyph} strokeWidth={1.9} aria-hidden="true">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

export function FolderGlyph() {
  return (
    <svg viewBox="0 0 24 24" {...glyph} aria-hidden="true">
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  );
}

export function DocGlyph() {
  return (
    <svg viewBox="0 0 24 24" {...glyph} aria-hidden="true">
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v4h4" />
    </svg>
  );
}

function ArchiveGlyph() {
  return (
    <svg viewBox="0 0 24 24" {...glyph} aria-hidden="true">
      <path d="M4 7h16" />
      <path d="M9 7V4h6v3" />
      <path d="M6 7l1 13h10l1-13" />
    </svg>
  );
}

function LayersGlyph() {
  return (
    <svg viewBox="0 0 24 24" {...glyph} aria-hidden="true">
      <path d="M4 6h4M4 12h4M4 18h4M12 6h8M12 12h8M12 18h8" />
    </svg>
  );
}

/** One glyph per seeded root; a user-made directory gets the plain folder. */
function RootGlyph({ section }: { section: StudioSection | null }) {
  switch (section) {
    case "research":
      return (
        <svg viewBox="0 0 24 24" {...glyph} aria-hidden="true">
          <path d="M9.5 3h5" />
          <path d="M10.5 3v6L6 17.4A2 2 0 0 0 7.8 20h8.4a2 2 0 0 0 1.8-2.6L13.5 9V3" />
          <path d="M8 14h8" />
        </svg>
      );
    case "projects":
      return (
        <svg viewBox="0 0 24 24" {...glyph} aria-hidden="true">
          <rect x="3.5" y="4" width="6.5" height="16" rx="1.6" />
          <rect x="14" y="4" width="6.5" height="9" rx="1.6" />
        </svg>
      );
    case "clientWork":
      return (
        <svg viewBox="0 0 24 24" {...glyph} aria-hidden="true">
          <rect x="3" y="7.5" width="18" height="12" rx="2" />
          <path d="M9 7.5V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v1.5" />
          <path d="M3 13h18" />
        </svg>
      );
    case "fieldNotes":
      return (
        <svg viewBox="0 0 24 24" {...glyph} aria-hidden="true">
          <path d="M4 20h4L20 8l-4-4L4 16z" />
          <path d="M14.5 5.5l4 4" />
        </svg>
      );
    case "handbooks":
      return (
        <svg viewBox="0 0 24 24" {...glyph} aria-hidden="true">
          <path d="M4 5.5c3-1 5.2-1 8 1 2.8-2 5-2 8-1V18c-3-1-5.2-1-8 1-2.8-2-5-2-8-1z" />
          <path d="M12 6.5V19" />
        </svg>
      );
    case "operations":
      return (
        <svg viewBox="0 0 24 24" {...glyph} aria-hidden="true">
          <path d="M4 6h16M4 12h16M4 18h16" />
          <circle cx="9" cy="6" r="2" />
          <circle cx="15" cy="12" r="2" />
          <circle cx="8" cy="18" r="2" />
        </svg>
      );
    case "archive":
      return <ArchiveGlyph />;
    case "datasets":
      return (
        <svg viewBox="0 0 24 24" {...glyph} aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M3 10h18M9 10v10" />
        </svg>
      );
    default:
      return <FolderGlyph />;
  }
}

/* ----------------------------------------------------- folder icon set */

/**
 * The 16 pickable folder icons, literal path data from the approved
 * folder-icon-picker design: 24x24, fill none, stroke currentColor, width 1.8,
 * round caps and joins — the rail's own grid, so a tile and its row read as
 * the same directory at any size.
 */
const FOLDER_ICON_PATHS: Record<FolderIconId, JSX.Element> = {
  folder: <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />,
  orbit: (
    <>
      <circle cx="12" cy="12" r="4" />
      <ellipse cx="12" cy="12" rx="9.4" ry="3.8" transform="rotate(-28 12 12)" />
    </>
  ),
  lab: (
    <>
      <path d="M9.5 3h5" />
      <path d="M10.5 3v6L6 17.4A2 2 0 0 0 7.8 20h8.4a2 2 0 0 0 1.8-2.6L13.5 9V3" />
      <path d="M8.2 14h7.6" />
    </>
  ),
  layers: (
    <>
      <path d="M12 3.4 20.8 8.2 12 13 3.2 8.2z" />
      <path d="m3.2 13.2 8.8 4.8 8.8-4.8" />
    </>
  ),
  terminal: (
    <>
      <rect x="3" y="4.6" width="18" height="14.8" rx="2.4" />
      <path d="m7.6 9.6 3 2.4-3 2.4" />
      <path d="M12.8 14.8h3.6" />
    </>
  ),
  database: (
    <>
      <ellipse cx="12" cy="6.2" rx="7.6" ry="3.2" />
      <path d="M4.4 6.2v11.6c0 1.77 3.4 3.2 7.6 3.2s7.6-1.43 7.6-3.2V6.2" />
      <path d="M4.4 12c0 1.77 3.4 3.2 7.6 3.2s7.6-1.43 7.6-3.2" />
    </>
  ),
  chip: (
    <>
      <rect x="7" y="7" width="10" height="10" rx="2.2" />
      <rect x="10.4" y="10.4" width="3.2" height="3.2" rx="0.8" />
      <path d="M10 3.4v3.6M14 3.4v3.6M10 17v3.6M14 17v3.6M3.4 10h3.6M3.4 14h3.6M17 10h3.6M17 14h3.6" />
    </>
  ),
  signals: (
    <>
      <circle cx="12" cy="12" r="1.8" />
      <path d="M8.6 8.6a4.8 4.8 0 0 0 0 6.8M15.4 15.4a4.8 4.8 0 0 0 0-6.8" />
      <path d="M5.6 5.6a9 9 0 0 0 0 12.8M18.4 18.4a9 9 0 0 0 0-12.8" />
    </>
  ),
  launch: (
    <>
      <path d="M12 2.8c2.9 2.3 4.4 5.6 4.4 9.3v3.3H7.6v-3.3c0-3.7 1.5-7 4.4-9.3z" />
      <circle cx="12" cy="9.8" r="1.7" />
      <path d="M7.6 13.2 4.8 16.4l2.8 1M16.4 13.2l2.8 3.2-2.8 1" />
    </>
  ),
  compass: (
    <>
      <circle cx="12" cy="12" r="8.6" />
      <path d="m15.8 8.2-2.3 5.3-5.3 2.3 2.3-5.3z" />
    </>
  ),
  handbook: (
    <>
      <path d="M4 5.6c3-1 5.2-1 8 1 2.8-2 5-2 8-1V18c-3-1-5.2-1-8 1-2.8-2-5-2-8-1z" />
      <path d="M12 6.6V19" />
    </>
  ),
  telemetry: <path d="M3 13h3.5l2.5-7 3.5 12 2.5-8 1.5 3H21" />,
  grid: (
    <>
      <rect x="3.4" y="3.4" width="7.2" height="7.2" rx="1.8" />
      <rect x="13.4" y="3.4" width="7.2" height="7.2" rx="1.8" />
      <rect x="3.4" y="13.4" width="7.2" height="7.2" rx="1.8" />
      <rect x="13.4" y="13.4" width="7.2" height="7.2" rx="1.8" />
    </>
  ),
  archive: (
    <>
      <path d="M3.6 8.4h16.8v9.2a2 2 0 0 1-2 2H5.6a2 2 0 0 1-2-2z" />
      <path d="M3.6 8.4 5.2 4.6h13.6l1.6 3.8" />
      <path d="M9.8 12.4h4.4" />
    </>
  ),
  flare: <path d="M12 2.6 14 10l7.4 2-7.4 2-2 7.4-2-7.4L2.6 12 10 10z" />,
  tree: (
    <>
      <circle cx="5.6" cy="5.6" r="2.4" />
      <circle cx="5.6" cy="18.4" r="2.4" />
      <circle cx="18.4" cy="12" r="2.4" />
      <path d="M8 5.6h2.8a2.4 2.4 0 0 1 2.4 2.4v.6M8 18.4h2.8a2.4 2.4 0 0 0 2.4-2.4v-.6" />
    </>
  ),
};

/** Fills whatever icon slot the surface gives it: 16px tile, 14px row, 13px tab. */
export function FolderIcon({ id }: { id: FolderIconId }) {
  return (
    <svg
      viewBox="0 0 24 24"
      {...glyph}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {FOLDER_ICON_PATHS[id] ?? FOLDER_ICON_PATHS.folder}
    </svg>
  );
}

/**
 * The folder's own icon id when it carries one — a retired id resolves to the
 * default here, at render time, so the stored value is never rewritten. Null
 * means "no choice made": the caller keeps its own fallback (the seeded root
 * glyph on the rail, the plain folder in a list).
 */
export function folderIconId(folder: StudioFolder | null | undefined): FolderIconId | null {
  return folder?.icon ? resolveFolderIcon(folder.icon) : null;
}

/* ------------------------------------------------------------- icon rail */

type RailProps = {
  pages: PageNode[];
  tree: StudioTree;
  /** Folder the active tab is showing — null is the loose-pages root. */
  activeFolderId: string | null;
  /** Folder ids (null = loose root) that already have a tab. */
  openFolderIds: (string | null)[];
  onFind: () => void;
  onNew: () => void;
  onOpenFolder: (folderId: string | null) => void;
};

const ARCHIVE_ID = seedFolderId("archive");

function railCount(pages: PageNode[], tree: StudioTree, folderId: string): number {
  return folderCounts(pages, tree, folderId);
}

export function DirectoryRail({
  pages,
  tree,
  activeFolderId,
  openFolderIds,
  onFind,
  onNew,
  onOpenFolder,
}: RailProps) {
  const { t } = useI18n();
  const roots = childFolders(tree, null).filter((f) => f.id !== ARCHIVE_ID);
  const archive = folderById(tree, ARCHIVE_ID);
  const looseCount = pages.filter((p) => folderOf(tree, p.id) === null).length;
  const activeRoot = rootFolderOf(tree, activeFolderId);
  const looseActive = activeFolderId === null;
  const archiveActive = activeRoot?.id === ARCHIVE_ID;

  const tile = (
    key: string,
    label: string,
    icon: JSX.Element,
    count: number,
    active: boolean,
    aim: boolean,
    onClick: () => void,
    tooltip?: JSX.Element,
  ) => (
    <button
      key={key}
      type="button"
      className={`wk-rail-tile${active ? " on" : ""}${aim ? " aim" : ""}`}
      aria-current={active ? "page" : undefined}
      title={label}
      onClick={onClick}
    >
      {icon}
      <span className="lab">{label}</span>
      {count > 0 ? <span className="badge">{count > 99 ? "99+" : count}</span> : null}
      {tooltip}
    </button>
  );

  return (
    <aside className="wk-panel wk-rail" aria-label={t("ws.pages")}>
      {tile("find", "Find", <FindGlyph />, 0, false, false, onFind)}
      {tile("new", "New", <PlusGlyph />, 0, false, false, onNew)}

      <span className="wk-rail-sep" aria-hidden="true" />

      {roots.map((folder) => {
        const name = folderNameOf(folder, t);
        const open = openFolderIds.includes(folder.id);
        const own = folderIconId(folder);
        return tile(
          folder.id,
          name,
          own ? <FolderIcon id={own} /> : <RootGlyph section={sectionOfSeedFolder(folder.id)} />,
          railCount(pages, tree, folder.id),
          activeRoot?.id === folder.id,
          open,
          () => onOpenFolder(folder.id),
          open ? (
            <span className="wk-rail-tip">
              <span className="tk">
                {t("ws.collection")} · {t("ws.countPages", { count: railCount(pages, tree, folder.id) })}
              </span>
              <b>{name}</b>
              <p>
                Already open — the click focuses that tab instead of opening a second one.
              </p>
            </span>
          ) : undefined,
        );
      })}

      <span className="wk-rail-sep" aria-hidden="true" />

      {tile(
        "loose",
        t("ws.topLevel"),
        <LayersGlyph />,
        looseCount,
        looseActive,
        openFolderIds.includes(null),
        () => onOpenFolder(null),
      )}

      <div className="wk-rail-foot">
        {archive
          ? tile(
              "archive",
              t("ws.sections.archive"),
              <ArchiveGlyph />,
              railCount(pages, tree, archive.id),
              archiveActive,
              openFolderIds.includes(archive.id),
              () => onOpenFolder(archive.id),
            )
          : null}
      </div>
    </aside>
  );
}

/* ------------------------------------------------------ explorer rows */

export type ExplorerSelection = { kind: "folder" | "page"; id: string } | null;

type XRow = {
  key: string;
  kind: "folder" | "page";
  id: string;
  name: string;
  count: number;
  depth: number;
  page?: PageNode;
};

export function buildRows(
  pages: PageNode[],
  tree: StudioTree,
  folderId: string | null,
  query: string,
  t: (key: string, params?: Record<string, string | number>) => string,
): XRow[] {
  const q = query.trim().toLowerCase();
  if (q) {
    const folderRows: XRow[] = tree.folders
      .filter((f) => folderNameOf(f, t).toLowerCase().includes(q))
      .map((f) => ({
        key: `folder:${f.id}`,
        kind: "folder" as const,
        id: f.id,
        name: folderNameOf(f, t),
        count: folderCounts(pages, tree, f.id),
        depth: Math.max(0, folderChain(tree, f.id).length - 1),
      }))
      .sort((a, b) => a.depth - b.depth || a.name.localeCompare(b.name));
    const pageRows: XRow[] = pages
      .filter((p) => (p.title || t("ws.untitled")).toLowerCase().includes(q))
      .map((p) => ({
        key: `page:${p.id}`,
        kind: "page" as const,
        id: p.id,
        name: p.title || t("ws.untitled"),
        count: 0,
        depth: 0,
        page: p,
      }));
    return [...folderRows, ...pageRows];
  }

  const folderRows: XRow[] = childFolders(tree, folderId).map((f) => ({
    key: `folder:${f.id}`,
    kind: "folder" as const,
    id: f.id,
    name: folderNameOf(f, t),
    count: folderCounts(pages, tree, f.id),
    depth: 0,
  }));

  const members = pagesInFolder(pages, tree, folderId);
  const memberIds = new Set(members.map((p) => p.id));
  const pageRows: XRow[] = [];
  for (const page of members) {
    const parent = tree.parent[page.id];
    if (parent && memberIds.has(parent)) continue;
    pageRows.push({
      key: `page:${page.id}`,
      kind: "page",
      id: page.id,
      name: page.title || t("ws.untitled"),
      count: 0,
      depth: 0,
      page,
    });
    for (const child of members) {
      if (tree.parent[child.id] === page.id) {
        pageRows.push({
          key: `page:${child.id}`,
          kind: "page",
          id: child.id,
          name: child.title || t("ws.untitled"),
          count: 0,
          depth: 1,
          page: child,
        });
      }
    }
  }
  return [...folderRows, ...pageRows];
}

/** What Enter on the command bar opens: the first visible match, or null. */
export function firstExplorerMatch(
  pages: PageNode[],
  tree: StudioTree,
  folderId: string | null,
  query: string,
  t: (key: string, params?: Record<string, string | number>) => string,
): ExplorerSelection {
  const row = buildRows(pages, tree, folderId, query, t)[0];
  return row ? { kind: row.kind, id: row.id } : null;
}

/* --------------------------------------------------------- command bar */

/** One row of the command bar's dropdown: a command, a folder or a page. */
export type CommandOption = {
  key: string;
  kind: "command" | "folder" | "page";
  label: string;
  /** Right-hand context: the folder path, the page count, or nothing. */
  hint?: string;
  run: () => void;
};

type CommandBarProps = {
  value: string;
  placeholder: string;
  inputRef?: RefObject<HTMLInputElement>;
  /** Everything the query matches, best first. Built by the host. */
  options: CommandOption[];
  onChange: (value: string) => void;
  onRun: (option: CommandOption) => void;
};

/**
 * The workstation's in-view omnibox; the shell's ⌘K field stays untouched.
 *
 * Typing opens a dropdown of what the query matches. The list never acts on
 * its own: Enter runs the row the user highlighted with the mouse or the arrow
 * keys, and with no highlight it simply waits. Escape closes without acting.
 */
export function CommandBar({
  value,
  placeholder,
  inputRef,
  options,
  onChange,
  onRun,
}: CommandBarProps) {
  const [active, setActive] = useState<number | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);

  /* A new query is a new list: the highlight starts over. */
  useEffect(() => {
    setActive(null);
    setDismissed(false);
  }, [value]);

  useEffect(() => {
    if (active === null) return;
    rowRefs.current[active]?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const open = !dismissed && value.trim().length > 0;
  const shown = open ? options : [];

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      setDismissed(true);
      onChange("");
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (shown.length === 0) return;
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((cur) => {
        if (cur === null) return step > 0 ? 0 : shown.length - 1;
        return Math.min(shown.length - 1, Math.max(0, cur + step));
      });
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const hit = active === null ? null : shown[active];
      /* No highlight: show the list and wait — never jump to the top hit. */
      if (hit) onRun(hit);
    }
  };

  return (
    <div className="wk-cmdwrap">
      <div className="wk-omni">
        <FindGlyph />
        <input
          ref={inputRef}
          type="search"
          value={value}
          placeholder={placeholder}
          aria-label={placeholder}
          role="combobox"
          aria-expanded={shown.length > 0}
          aria-controls="wk-cmdbar-list"
          aria-autocomplete="list"
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => setDismissed(false)}
          onBlur={() => setDismissed(true)}
          onKeyDown={onKeyDown}
        />
        <span className="kbd">⌘K</span>
      </div>
      {open ? (
        <div className="wk-cmdbar" id="wk-cmdbar-list" role="listbox" aria-label={placeholder}>
          {shown.length === 0 ? (
            <p className="wk-cmdbar-none">No matches.</p>
          ) : (
            shown.map((option, index) => (
              <button
                key={option.key}
                type="button"
                role="option"
                aria-selected={index === active}
                ref={(el) => {
                  rowRefs.current[index] = el;
                }}
                className={`wk-cmdbar-row${index === active ? " on" : ""}`}
                onMouseEnter={() => setActive(index)}
                /* Keep focus in the field so Enter still runs the row. */
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onRun(option)}
              >
                <span className={`k ${option.kind}`}>
                  {option.kind === "command" ? "CMD" : option.kind === "folder" ? "FOLDER" : "PAGE"}
                </span>
                <span className="t">{option.label}</span>
                {option.hint ? <span className="h">{option.hint}</span> : null}
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}

/* --------------------------------------------------------- create / rename */

/** The one-field create/rename row: Enter commits, Esc cancels, no modal.
    The create variant adds the optional icon row beneath the name field — it
    can never gate the commit: Enter in the name field submits with whatever is
    picked (the default when nothing is), and clicking a cell never moves focus
    out of the field. */
function FolderMake({
  initial,
  commitLabel,
  showIcon,
  onCancel,
  onSubmit,
}: {
  initial: string;
  commitLabel: string;
  showIcon?: boolean;
  onCancel: () => void;
  onSubmit: (name: string, icon?: FolderIconId) => void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(initial);
  const [icon, setIcon] = useState<FolderIconId>(DEFAULT_FOLDER_ICON);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  const submitRef = useRef(onSubmit);
  submitRef.current = onSubmit;

  const submit = () => submitRef.current(draft.trim(), showIcon ? icon : undefined);

  useEffect(() => {
    const input = wrapRef.current?.querySelector("input");
    if (input) {
      input.focus();
      if (initial) input.select();
    }
    const down = (e: PointerEvent) => {
      if (wrapRef.current && e.target instanceof Node && wrapRef.current.contains(e.target)) return;
      cancelRef.current();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        cancelRef.current();
      }
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key, true);
    };
    // Mount-once: focus/select must not re-run on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div ref={wrapRef} className="wk-tree-make">
      <input
        type="text"
        value={draft}
        maxLength={48}
        placeholder={t("ws.folderName")}
        aria-label={t("ws.folderName")}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            submit();
          } else if (e.key === "Escape") {
            e.preventDefault();
            cancelRef.current();
          }
        }}
      />
      {showIcon ? (
        <div className="wk-make-iconset">
          <div className="wk-make-lab">
            <span>ICON</span>
            <span className="r">{icon}</span>
          </div>
          <div className="wk-make-icons" role="radiogroup" aria-label="ICON">
            {FOLDER_ICONS.map((id) => (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={id === icon}
                aria-label={id}
                title={id}
                className={`wk-make-ic${id === icon ? " on" : ""}`}
                /* Keep focus in the name field: Enter must keep creating. */
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setIcon(id)}
              >
                <FolderIcon id={id} />
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <div className="wk-tree-make-btns">
        <button type="button" className="wk-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => cancelRef.current()}>
          {t("common.cancel")}
        </button>
        <button type="button" className="wk-btn primary" onMouseDown={(e) => e.preventDefault()} onClick={submit}>
          {commitLabel}
        </button>
      </div>
    </div>
  );
}

type ExplorerProps = {
  pages: PageNode[];
  tree: StudioTree;
  folderId: string | null;
  selection: ExplorerSelection;
  query: string;
  canBack: boolean;
  canForward: boolean;
  onSelect: (selection: ExplorerSelection) => void;
  onNavigate: (folderId: string | null) => void;
  onOpenPage: (pageId: string) => void;
  onOpenPageNew: (pageId: string) => void;
  onOpenFolderNew: (folderId: string) => void;
  onBack: () => void;
  onForward: () => void;
  onUp: () => void;
  onNewPage: (folderId: string | null) => void;
  onCreateFolder: (parentId: string | null, name: string, icon?: string) => void;
  onRenameFolder: (folderId: string, name: string) => void;
  onMoveFolder: (folderId: string, parentId: string | null) => void;
  onDeleteFolder: (folderId: string) => void;
  onPin: (pageId: string) => void;
  onMovePage: (pageId: string, folderId: string | null) => void;
  onNestPage: (pageId: string, parentId: string | null) => void;
  onDeletePage: (pageId: string) => void;
};

type ExplorerMenu =
  | { kind: "page"; id: string; top: number; left: number }
  /* `id` null = the folder currently being viewed (the toolbar's ⋯); a row id
     = that row's folder, so a folder can be edited without opening it. */
  | { kind: "folder"; id: string | null; top: number; left: number }
  | null;

export function Explorer({
  pages,
  tree,
  folderId,
  selection,
  query,
  canBack,
  canForward,
  onSelect,
  onNavigate,
  onOpenPage,
  onOpenPageNew,
  onOpenFolderNew,
  onBack,
  onForward,
  onUp,
  onNewPage,
  onCreateFolder,
  onRenameFolder,
  onMoveFolder,
  onDeleteFolder,
  onPin,
  onMovePage,
  onNestPage,
  onDeletePage,
}: ExplorerProps) {
  const { t } = useI18n();
  const [menu, setMenu] = useState<ExplorerMenu>(null);
  /* Which folder the inline card is for: `new` files into `folderId`, `rename`
     targets its own id — so a row menu can rename a folder that is not open. */
  const [creating, setCreating] = useState<{ mode: "new" | "rename"; folderId: string | null } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const shellRef = useRef<HTMLDivElement | null>(null);

  const chain = folderChain(tree, folderId);
  const rows = useMemo(() => buildRows(pages, tree, folderId, query, t), [pages, tree, folderId, query, t]);
  const folders = rows.filter((r) => r.kind === "folder").length;
  const pageRows = rows.length - folders;
  const selectedOnPage =
    selection !== null && rows.some((r) => r.kind === selection.kind && r.id === selection.id);

  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) return;
      setMenu(null);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", key);
    };
  }, [menu]);

  const place = (el: HTMLElement, height: number) => {
    const box = el.getBoundingClientRect();
    const width = 200;
    return {
      top: Math.min(Math.max(8, box.bottom + 4), Math.max(8, window.innerHeight - height - 8)),
      left: Math.max(8, Math.min(box.right - width + 8, window.innerWidth - width - 8)),
    };
  };

  const openPageMenu = (pageId: string, el: HTMLElement) => {
    const height = 150 + Math.min(tree.folders.length, 8) * 30 + Math.min(pages.length, 7) * 30;
    const at = place(el, height);
    setMenu({ kind: "page", id: pageId, ...at });
  };

  const openFolderMenu = (el: HTMLElement, id: string | null = null) => {
    /* The body carries the whole move-destination list, so estimate like the
       page menu does: a menu planned for 210px would run off the screen. */
    const at = place(el, 250 + Math.min(tree.folders.length, 8) * 30);
    setMenu({ kind: "folder", id, ...at });
  };

  const openRow = (row: XRow, newTab: boolean) => {
    if (row.kind === "folder") {
      if (newTab) onOpenFolderNew(row.id);
      else onNavigate(row.id);
      return;
    }
    if (newTab) onOpenPageNew(row.id);
    else onOpenPage(row.id);
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
    if (e.key === "Enter" && selection) {
      e.preventDefault();
      if (selection.kind === "folder") {
        if (e.metaKey || e.ctrlKey) onOpenFolderNew(selection.id);
        else onNavigate(selection.id);
      } else if (e.metaKey || e.ctrlKey) {
        onOpenPageNew(selection.id);
      } else {
        onOpenPage(selection.id);
      }
      return;
    }
    if (e.key === "Backspace") {
      e.preventDefault();
      onUp();
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (rows.length === 0) return;
      e.preventDefault();
      const at = selection
        ? rows.findIndex((row) => row.kind === selection.kind && row.id === selection.id)
        : -1;
      const next =
        e.key === "ArrowDown"
          ? Math.min(rows.length - 1, at + 1)
          : Math.max(0, at <= 0 ? 0 : at - 1);
      onSelect({ kind: rows[next].kind, id: rows[next].id });
    }
  };

  const menuPage = menu?.kind === "page" ? pages.find((p) => p.id === menu.id) ?? null : null;
  const menuFolderId = menuPage ? folderOf(tree, menuPage.id) : null;
  /* The folder an inline rename targets; null while creating or if it is gone. */
  const renameTarget =
    creating?.mode === "rename" && creating.folderId ? folderById(tree, creating.folderId) : null;

  let menuBody: JSX.Element | null = null;
  if (menu?.kind === "folder") {
    const targetId = menu.id ?? folderId;
    const target = targetId ? folderById(tree, targetId) : null;
    /* The folder's own subtree: a move into it would make it its own ancestor. */
    const subtree = new Set<string>();
    if (target) {
      subtree.add(target.id);
      let grew = true;
      while (grew) {
        grew = false;
        for (const f of tree.folders) {
          if (f.parentId && subtree.has(f.parentId) && !subtree.has(f.id)) {
            subtree.add(f.id);
            grew = true;
          }
        }
      }
    }
    /* Archive is the one folder that can never be renamed, moved or deleted. */
    const locked = !target || target.id === ARCHIVE_ID;
    menuBody = (
      <>
        {/* Creating belongs to the folder being viewed; a row menu edits its row. */}
        {menu.id === null ? (
          <>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenu(null);
                setCreating({ mode: "new", folderId });
              }}
            >
              {t("ws.newSubfolder")}
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenu(null);
                onNewPage(folderId);
              }}
            >
              {t("ws.newPageInFolder")}
            </button>
            <div className="wk-tree-menu-sep" />
          </>
        ) : null}
        <button
          type="button"
          role="menuitem"
          disabled={locked}
          onClick={() => {
            if (!target) return;
            setMenu(null);
            setCreating({ mode: "rename", folderId: target.id });
          }}
        >
          {t("ws.renameFolder")}
        </button>
        <div className="wk-tree-menu-sep" />
        <div className="wk-tree-menu-lbl">{t("ws.moveFolderTo")}</div>
        <button
          type="button"
          role="menuitem"
          disabled={locked || !target?.parentId}
          onClick={() => {
            if (!target) return;
            setMenu(null);
            onMoveFolder(target.id, null);
          }}
        >
          {target && !target.parentId ? "✓ " : ""}
          {t("ws.topLevel")}
        </button>
        {tree.folders
          .filter((f) => !subtree.has(f.id))
          .map((f) => (
            <button
              key={f.id}
              type="button"
              role="menuitem"
              disabled={locked}
              onClick={() => {
                if (!target) return;
                setMenu(null);
                onMoveFolder(target.id, f.id);
              }}
            >
              {target?.parentId === f.id ? "✓ " : ""}
              {folderNameOf(f, t)}
            </button>
          ))}
        <div className="wk-tree-menu-sep" />
        <button
          type="button"
          role="menuitem"
          className="danger"
          disabled={locked}
          onClick={() => {
            if (!target) return;
            setMenu(null);
            onDeleteFolder(target.id);
          }}
        >
          {t("ws.deleteFolder")}
        </button>
      </>
    );
  } else if (menuPage) {
    menuBody = (
      <>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onPin(menuPage.id);
            setMenu(null);
          }}
        >
          {isPinned(tree, menuPage.id) ? t("ws.unpin") : t("ws.pin")}
        </button>
        <div className="wk-tree-menu-sep" />
        <div className="wk-tree-menu-lbl">{t("ws.moveTo")}</div>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onMovePage(menuPage.id, null);
            setMenu(null);
          }}
        >
          {menuFolderId === null ? "✓ " : ""}
          {t("ws.topLevel")}
        </button>
        {tree.folders.map((folder) => (
          <button
            key={folder.id}
            type="button"
            role="menuitem"
            onClick={() => {
              onMovePage(menuPage.id, folder.id);
              setMenu(null);
            }}
          >
            {menuFolderId === folder.id ? "✓ " : ""}
            {folderNameOf(folder, t)}
          </button>
        ))}
        <div className="wk-tree-menu-sep" />
        <div className="wk-tree-menu-lbl">{t("ws.nestUnder")}</div>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onNestPage(menuPage.id, null);
            setMenu(null);
          }}
        >
          {t("ws.topLevel")}
        </button>
        {pages
          .filter((p) => p.id !== menuPage.id)
          .slice(0, 6)
          .map((p) => (
            <button
              key={p.id}
              type="button"
              role="menuitem"
              disabled={p.id === tree.parent[menuPage.id]}
              onClick={() => {
                onNestPage(menuPage.id, p.id);
                setMenu(null);
              }}
            >
              {p.id === tree.parent[menuPage.id] ? "✓ " : ""}
              {p.title || t("ws.untitled")}
            </button>
          ))}
        <div className="wk-tree-menu-sep" />
        <button
          type="button"
          role="menuitem"
          className="danger"
          onClick={() => {
            setMenu(null);
            onDeletePage(menuPage.id);
          }}
        >
          {t("ws.deletePage")}
        </button>
      </>
    );
  }

  return (
    <div className="wk-explorer" ref={shellRef} tabIndex={0} onKeyDown={onKeyDown}>
      <div className="wk-exbar">
        <button type="button" className="wk-navbtn" aria-label="Back" title="Back" disabled={!canBack} onClick={onBack}>
          <svg viewBox="0 0 24 24" {...glyph} strokeWidth={2} aria-hidden="true">
            <path d="m14 6-6 6 6 6" />
          </svg>
        </button>
        <button type="button" className="wk-navbtn" aria-label="Forward" title="Forward" disabled={!canForward} onClick={onForward}>
          <svg viewBox="0 0 24 24" {...glyph} strokeWidth={2} aria-hidden="true">
            <path d="m10 6 6 6-6 6" />
          </svg>
        </button>
        <button type="button" className="wk-navbtn" aria-label="Up one level" title="Up one level" onClick={onUp}>
          <svg viewBox="0 0 24 24" {...glyph} strokeWidth={2} aria-hidden="true">
            <path d="m6 14 6-6 6 6" />
          </svg>
        </button>
        <span className="wk-vsep" aria-hidden="true" />
        <div className="wk-path" aria-label={t("ws.collection")}>
          <span className="lead">
            <FolderGlyph />
          </span>
          <button
            type="button"
            className={`seg${chain.length === 0 ? " cur" : ""}`}
            onClick={() => chain.length > 0 && onNavigate(null)}
          >
            {t("ws.topLevel")}
            {chain.length > 0 ? <span className="cv">▾</span> : null}
          </button>
          {chain.map((folder, index) => (
            <span key={folder.id} style={{ display: "contents" }}>
              <span className="ps" aria-hidden="true">›</span>
              <button
                type="button"
                className={`seg${index === chain.length - 1 ? " cur" : ""}`}
                onClick={() => index < chain.length - 1 && onNavigate(folder.id)}
              >
                {folderNameOf(folder, t)}
                {index < chain.length - 1 ? <span className="cv">▾</span> : null}
              </button>
            </span>
          ))}
        </div>
        <span className="wk-vsep" aria-hidden="true" />
        <button
          type="button"
          className="wk-navbtn"
          title={t("ws.newPageInFolder")}
          aria-label={t("ws.newPageInFolder")}
          onClick={() => onNewPage(folderId)}
        >
          <svg viewBox="0 0 24 24" {...glyph} aria-hidden="true">
            <path d="M6 3h8l4 4v14H6z" />
            <path d="M14 3v4h4" />
            <path d="M9 13h6M12 10v6" />
          </svg>
        </button>
        <button
          type="button"
          className="wk-navbtn"
          title={t("ws.newFolder")}
          aria-label={t("ws.newFolder")}
          onClick={() => setCreating({ mode: "new", folderId })}
        >
          <svg viewBox="0 0 24 24" {...glyph} aria-hidden="true">
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
            <path d="M12 11v5M9.5 13.5h5" />
          </svg>
        </button>
        <button
          type="button"
          className="wk-navbtn"
          title={t("ws.pageActions")}
          aria-label={t("ws.pageActions")}
          aria-haspopup="menu"
          onClick={(e) => openFolderMenu(e.currentTarget)}
        >
          ⋯
        </button>
      </div>

      <div className="wk-collist">
        <div className="wk-colhead">
          <span>Name</span>
          <span className="r">Kind</span>
        </div>

        {creating ? (
          <FolderMake
            initial={renameTarget ? folderNameOf(renameTarget, t) : ""}
            commitLabel={creating.mode === "rename" ? t("common.save") : t("ws.create")}
            showIcon={creating.mode === "new"}
            onCancel={() => setCreating(null)}
            onSubmit={(name, icon) => {
              if (!name) {
                setCreating(null);
                return;
              }
              /* Rename never touches the icon: it is only offered when creating. */
              if (creating.mode === "rename" && creating.folderId) onRenameFolder(creating.folderId, name);
              else onCreateFolder(creating.folderId, name, icon);
              setCreating(null);
            }}
          />
        ) : null}

        {rows.length === 0 ? (
          <p className="wk-xempty">
            {query.trim() ? t("ws.noMatch", { q: query.trim() }) : t("ws.folderEmpty")}
          </p>
        ) : (
          rows.map((row) => {
            const sel = selection?.kind === row.kind && selection.id === row.id;
            const rowIcon = row.kind === "folder" ? folderIconId(folderById(tree, row.id)) : null;
            return (
              <div
                key={row.key}
                className={`wk-xrow${row.depth > 0 ? " nest" : ""}${sel ? " sel" : ""}`}
                role="option"
                aria-selected={sel}
                onClick={() => {
                  shellRef.current?.focus();
                  onSelect({ kind: row.kind, id: row.id });
                }}
                onDoubleClick={() => openRow(row, false)}
              >
                <span className="c1">
                  <span className="ic">
                    {row.kind === "folder" ? (
                      rowIcon ? (
                        <FolderIcon id={rowIcon} />
                      ) : (
                        <FolderGlyph />
                      )
                    ) : row.page?.icon ? (
                      row.page.icon
                    ) : (
                      <DocGlyph />
                    )}
                  </span>
                  <span className={row.kind === "folder" ? "fname" : "pname"} title={row.name}>
                    {row.name}
                  </span>
                </span>
                <span className="kind">
                  {row.kind === "folder"
                    ? `Folder · ${t("ws.countPages", { count: row.count })}`
                    : "Page"}
                </span>
                <span className="rowend">
                  <button
                    type="button"
                    className="go"
                    aria-label="Open"
                    onClick={(e) => {
                      e.stopPropagation();
                      openRow(row, false);
                    }}
                  >
                    <svg viewBox="0 0 24 24" {...glyph} strokeWidth={2} aria-hidden="true">
                      <path d="m9 6 6 6-6 6" />
                    </svg>
                  </button>
                  {row.kind === "page" ? (
                    <button
                      type="button"
                      className="dots"
                      aria-label={t("ws.actionsFor", { title: row.name })}
                      aria-haspopup="menu"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelect({ kind: "page", id: row.id });
                        openPageMenu(row.id, e.currentTarget);
                      }}
                    >
                      ⋯
                    </button>
                  ) : row.kind === "folder" ? (
                    <button
                      type="button"
                      className="dots"
                      aria-label={t("ws.actionsFor", { title: row.name })}
                      aria-haspopup="menu"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelect({ kind: "folder", id: row.id });
                        openFolderMenu(e.currentTarget, row.id);
                      }}
                    >
                      ⋯
                    </button>
                  ) : null}
                </span>
              </div>
            );
          })
        )}
      </div>

      <div className="wk-xfoot">
        <span>
          {rows.length} items · {t("ws.countFolders", { count: folders })} ·{" "}
          {t("ws.countPages", { count: pageRows })}
          {selectedOnPage ? " · 1 selected" : ""}
        </span>
        <span className="hints">
          <span className="k">↵</span> opens · <span className="k">⌘↵</span>{" "}
          opens in a new tab · <span className="k">⌫</span> back
        </span>
      </div>

      {menu && menuBody
        ? createPortal(
            <div ref={menuRef} className="wk-tree-menu" style={{ top: menu.top, left: menu.left }} role="menu">
              {menuBody}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

/* --------------------------------------------------------- mobile drawer */

type DrawerProps = {
  open: boolean;
  pages: PageNode[];
  tree: StudioTree;
  onClose: () => void;
  onOpenFolder: (folderId: string | null) => void;
};

/** At 390px the rail folds into this sheet, reached from the bar's chip. */
export function DirectoryDrawer({ open, pages, tree, onClose, onOpenFolder }: DrawerProps) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const id = window.setTimeout(() => inputRef.current?.focus(), 30);
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", key);
    return () => {
      window.clearTimeout(id);
      document.removeEventListener("keydown", key);
    };
  }, [open, onClose]);

  if (!open) return null;

  const q = query.trim().toLowerCase();
  const roots = childFolders(tree, null).filter((f) => f.id !== ARCHIVE_ID);
  const archive = folderById(tree, ARCHIVE_ID);
  const looseCount = pages.filter((p) => folderOf(tree, p.id) === null).length;
  const matches = q
    ? tree.folders
        .filter((f) => folderNameOf(f, t).toLowerCase().includes(q))
        .map((f) => ({ folder: f, depth: Math.max(0, folderChain(tree, f.id).length - 1) }))
    : roots.map((f) => ({ folder: f, depth: 0 }));

  const row = (
    key: string,
    label: string,
    icon: JSX.Element,
    count: number,
    badge: boolean,
    depth: number,
    onClick: () => void,
  ) => (
    <button
      key={key}
      type="button"
      className={`wk-drow${depth > 0 ? " nest" : ""}`}
      style={depth > 0 ? { paddingLeft: 14 + depth * 16 } : undefined}
      onClick={() => {
        onClick();
        onClose();
      }}
    >
      <span className="ic">{icon}</span>
      <span className="nm">{label}</span>
      {badge ? <span className="badge">{count > 99 ? "99+" : count}</span> : <span className="ct">{count}</span>}
    </button>
  );

  return (
    <>
      <div className="wk-drawer-scrim" onMouseDown={onClose} />
      <aside className="wk-drawer" role="dialog" aria-modal="true" aria-label={t("ws.pages")}>
        <div className="wk-drawer-head">
          <span className="t">{t("ws.pages")}</span>
          <button type="button" className="x" aria-label={t("ws.close")} onClick={onClose}>
            ×
          </button>
        </div>
        <div className="wk-drawer-find">
          <FindGlyph />
          <input
            ref={inputRef}
            type="search"
            value={query}
            placeholder={t("ws.findPage")}
            aria-label={t("ws.findPage")}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="wk-drawer-list">
          {q ? null : row("loose", t("ws.topLevel"), <LayersGlyph />, looseCount, false, 0, () => onOpenFolder(null))}
          {matches.length === 0 ? (
            <p className="wk-drawer-empty">{t("ws.noMatch", { q: query.trim() })}</p>
          ) : (
            matches.map(({ folder, depth }) =>
              row(
                folder.id,
                folderNameOf(folder, t),
                folderIconId(folder) ? (
                  <FolderIcon id={folderIconId(folder)!} />
                ) : (
                  <RootGlyph section={sectionOfSeedFolder(folder.id)} />
                ),
                folderCounts(pages, tree, folder.id),
                false,
                depth,
                () => onOpenFolder(folder.id),
              ),
            )
          )}
        </div>
        {archive ? (
          <div className="wk-drawer-arch">
            {row(
              archive.id,
              t("ws.sections.archive"),
              <ArchiveGlyph />,
              folderCounts(pages, tree, archive.id),
              true,
              0,
              () => onOpenFolder(archive.id),
            )}
          </div>
        ) : null}
      </aside>
    </>
  );
}
