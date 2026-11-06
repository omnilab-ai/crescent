import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AttachmentPreview } from "../components/AttachmentPreview";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { api } from "../api/client";
import { useAuth } from "../hooks/useAuth";
import { useI18n } from "../i18n";
import { displayNameOf } from "../lib/user";
import type { PageAttachment, PageBlock, PageNode } from "../types";
import { BlockView, BLOCK_CSS, LooseFiles, isUuid, normalizeContent, pageIdOf, pillKind } from "./workstation/blocks";
import { PageInfo, INFO_CSS } from "./workstation/info";
import { BlockPalette, PALETTE_CSS } from "./workstation/palette";
import {
  CommandBar,
  DirectoryDrawer,
  DirectoryRail,
  DocGlyph,
  Explorer,
  FolderGlyph,
  FolderIcon,
  TREE_CSS,
  buildRows,
  folderIconId,
  type CommandOption,
  type ExplorerSelection,
} from "./workstation/tree";
import {
  addFolder,
  backfillPageFolders,
  childFolders,
  dissolveFolder,
  emptyBlock,
  emptyTree,
  folderById,
  folderChain,
  folderCounts,
  folderOf,
  folderNameOf,
  forgetTag,
  metaLine,
  migrateDatasets,
  moveFolder,
  relativeDay,
  renameFolder,
  sanitizeTree,
  seedFolderId,
  seedFolders,
  setFolder,
  setParent,
  setTags,
  tagCounts,
  togglePin,
  isPinned,
  uid,
  type PaletteItem,
  type StudioFolder,
  type StudioTree,
} from "./workstation/model";

/* ==========================================================================
   WORKSTATION — "Studio"

   56px icon rail | tabbed centre (command bar + explorer / editor) | 272px page
   info, 13px gutters, white panels at 88% over the frost wash. The shell owns
   the frame (.fc-page / .fc-head); the grid below is the module itself.

   Data rules (unchanged from the previous module, on purpose):
     · flat page rows from /api/user/pages — nesting is view state, never a row
     · pin / collection / nest / tags live in user_prefs.prefs.wkStudio
     · the workstation tag vocabulary is its own list in that same bag
     · blocks are the flat family in types.ts; unknown shapes are dropped
     · files join their block by block_id, and page-level files still render
     · phone: the rail folds into a drawer, the info rail is hidden
   ========================================================================== */

const CSS = `
${TREE_CSS}
${PALETTE_CSS}
${INFO_CSS}
${BLOCK_CSS}

.fc-page.wk-studio { box-sizing: border-box; height: calc(100dvh - 56px); min-height: 0; padding: 20px 22px; gap: 14px; }
.wk-btn { height: 30px; padding: 0 11px; display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--frost-hair); border-radius: 8px; background: #fff; color: var(--frost-ink-2); font-size: 11.8px; font-weight: 500; cursor: pointer; }
.wk-btn:hover { border-color: var(--frost-ice-deep); color: var(--frost-ink); background: var(--frost-ice-wash); }
.wk-btn.primary { border-color: transparent; color: #fff; background: linear-gradient(180deg, #0ea5e9, #0284c7); box-shadow: var(--frost-glow); }
.wk-btn.primary:hover { filter: brightness(1.05); color: #fff; }
.wk-btn:disabled { opacity: 0.5; cursor: default; }

.wk-grid { flex: 1; min-height: 0; display: grid; grid-template-columns: 56px minmax(0, 1fr) 272px; grid-template-rows: minmax(0, 1fr); gap: 13px; }
.wk-grid > * { min-width: 0; }
.wk-panel { min-height: 0; display: flex; flex-direction: column; background: rgba(255, 255, 255, 0.88); border: 1px solid var(--frost-hair); border-radius: 14px; overflow: hidden; box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03); }
.wk-panel.wk-rail { overflow: visible; }
.wk-panel-centre { position: relative; }
.wk-page-tab { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.wk-centre-empty { flex: 1; display: grid; gap: 6px; place-items: center; padding: 60px 20px; text-align: center; color: var(--frost-ink-3); }
.wk-centre-empty b { font-size: 13.4px; font-weight: 540; color: var(--frost-ink-2); }
.wk-centre-empty span { font-size: 12px; }

/* ---------- failed action ---------- */
.wk-notice { display: flex; align-items: flex-start; gap: 10px; padding: 9px 12px; border: 1px solid var(--frost-rose); border-radius: 10px; background: var(--frost-rose-wash); }
.wk-notice .msg { flex: 1; min-width: 0; font-size: 12.4px; line-height: 1.45; color: var(--frost-ink-2); overflow-wrap: anywhere; }
.wk-notice button { flex: none; width: 24px; height: 24px; display: grid; place-items: center; border: 0; border-radius: 6px; background: transparent; color: var(--frost-ink-3); font-size: 14px; line-height: 1; cursor: pointer; }
.wk-notice button:hover { background: var(--frost-ice-wash); color: var(--frost-ink); }

/* ---------- editor ---------- */
.wk-ed-bar { position: relative; display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-bottom: 1px solid var(--frost-hair-soft); min-height: 40px; }
.wk-ed-saved { display: inline-flex; align-items: center; gap: 5px; font-family: var(--frost-mono); font-size: 8.5px; letter-spacing: 0.1em; text-transform: uppercase; color: var(--frost-teal); }
.wk-ed-saved.saving { color: var(--frost-ink-3); }
.wk-ed-saved.error { color: #b91c1c; }
.wk-ed-tools { margin-left: auto; display: flex; align-items: center; gap: 3px; }
.wk-ed-tool { width: 26px; height: 26px; display: grid; place-items: center; border: 0; border-radius: 6px; background: transparent; color: var(--frost-ink-3); cursor: pointer; }
.wk-ed-tool:hover { background: rgba(15, 23, 42, 0.06); color: var(--frost-ink); }
.wk-ed-tool svg { width: 14px; height: 14px; }
.wk-ed-menu { position: absolute; top: calc(100% - 2px); right: 8px; z-index: 40; }
.wk-ed-scroll { flex: 1; min-height: 0; overflow: auto; padding: 16px 30px 44px; }
.wk-ed-scroll::-webkit-scrollbar { width: 6px; }
.wk-ed-scroll::-webkit-scrollbar-thumb { background: var(--frost-hair-strong); border-radius: 999px; }
.wk-ed { width: min(680px, 100%); margin: 0 auto; }
.wk-crumb { display: flex; align-items: center; gap: 6px; font-family: var(--frost-mono); font-size: 8.5px; letter-spacing: 0.13em; text-transform: uppercase; color: var(--frost-ink-3); min-height: 14px; }
.wk-crumb button { border: 0; background: transparent; padding: 0; font: inherit; letter-spacing: inherit; text-transform: inherit; color: var(--frost-ink-3); cursor: pointer; }
.wk-crumb button:hover { color: var(--frost-ice-deep); }
.wk-crumb .sep { opacity: 0.6; }
.wk-crumb .cur { color: var(--frost-ink-2); }
.wk-h1 { margin: 9px 0 5px; font-size: 26px; font-weight: 500; letter-spacing: -0.022em; line-height: 1.22; color: var(--frost-ink); overflow-wrap: anywhere; }
.wk-h1-input { display: block; width: 100%; margin: 9px 0 5px; padding: 0; border: 0; outline: none; background: transparent; font-family: inherit; font-size: 26px; font-weight: 500; letter-spacing: -0.022em; line-height: 1.22; color: var(--frost-ink); }
.wk-sub { margin: 0 0 18px; font-family: var(--frost-mono); font-size: 8.5px; letter-spacing: 0.06em; color: var(--frost-ink-3); }
.wk-blocks { position: relative; }
.wk-brow { position: relative; }
.wk-brow .wk-gutter { position: absolute; left: -28px; top: 4px; display: flex; align-items: center; gap: 1px; opacity: 0; pointer-events: none; transition: opacity 120ms ease; }
.wk-brow:hover .wk-gutter, .wk-brow:focus-within .wk-gutter { opacity: 1; pointer-events: auto; }
.wk-gbtn { width: 15px; height: 18px; display: grid; place-items: center; border: 0; border-radius: 4px; background: transparent; color: var(--frost-ink-3); font-size: 11px; line-height: 1; cursor: pointer; }
.wk-gbtn:hover { background: rgba(15, 23, 42, 0.07); color: var(--frost-ink); }
.wk-gbtn.handle { cursor: grab; letter-spacing: 0; }
.wk-brow.dragging { opacity: 0.4; }
.wk-brow.dropbefore::before { content: ""; position: absolute; left: 0; right: 0; top: -3px; height: 2px; border-radius: 2px; background: var(--frost-ice-deep); }
.wk-addrow { display: flex; align-items: center; gap: 8px; width: 100%; margin: 16px 0 0; padding: 10px 12px; border: 1px dashed var(--frost-hair); border-radius: 9px; background: transparent; color: var(--frost-ink-3); font-size: 12.2px; text-align: left; cursor: pointer; }
.wk-addrow:hover { border-color: var(--frost-ice-deep); color: var(--frost-ice-deep); background: var(--frost-ice-wash); }
.wk-addrow .hint { margin-left: auto; font-family: var(--frost-mono); font-size: 8px; letter-spacing: 0.1em; text-transform: uppercase; opacity: 0.75; }
.wk-ed-empty { display: grid; gap: 10px; justify-items: start; padding: 26px 0 8px; }
.wk-ed-empty b { font-size: 13px; font-weight: 540; color: var(--frost-ink-2); }
.wk-ed-empty span { font-size: 12px; color: var(--frost-ink-3); }
.wk-ed-none { display: grid; gap: 6px; place-items: center; text-align: center; padding: 60px 20px; color: var(--frost-ink-3); }
.wk-ed-none b { font-size: 13.4px; font-weight: 540; color: var(--frost-ink-2); }
.wk-ed-none span { font-size: 12px; }
.wk-mobile-add { display: none; }

/* ---------- link picker ---------- */
.wk-pick-scrim { position: fixed; inset: 0; z-index: 70; background: rgba(15, 23, 42, 0.24); backdrop-filter: blur(2px); }
.wk-pick { position: fixed; left: 50%; top: 20%; transform: translateX(-50%); z-index: 71; width: min(460px, calc(100vw - 32px)); max-height: 64vh; display: flex; flex-direction: column; border: 1px solid var(--frost-hair); border-radius: 13px; background: #fff; box-shadow: 0 30px 60px -40px rgba(15, 23, 42, 0.5); overflow: hidden; }
.wk-pick-head { display: flex; gap: 6px; padding: 9px 10px; border-bottom: 1px solid var(--frost-hair-soft); }
.wk-pick-tab { height: 26px; padding: 0 9px; border: 1px solid transparent; border-radius: 6px; background: transparent; font-family: var(--frost-mono); font-size: 8px; letter-spacing: 0.1em; text-transform: uppercase; color: var(--frost-ink-3); cursor: pointer; }
.wk-pick-tab.on { border-color: var(--frost-hair); background: var(--frost-ice-wash); color: var(--frost-ice-deep); }
.wk-pick-x { margin-left: auto; border: 0; background: transparent; color: var(--frost-ink-3); font-size: 15px; cursor: pointer; }
.wk-pick-search { padding: 8px 10px; border-bottom: 1px solid var(--frost-hair-soft); }
.wk-pick-search input { width: 100%; height: 30px; padding: 0 9px; border: 1px solid var(--frost-hair); border-radius: 7px; background: var(--frost-panel-flat); font-size: 12.4px; color: var(--frost-ink); outline: none; }
.wk-pick-search input:focus { border-color: var(--frost-ice-deep); box-shadow: 0 0 0 3px var(--frost-glow); }
.wk-pick-search input::placeholder { color: var(--frost-ink-3); }
.wk-pick-row .h { margin-left: auto; flex: none; font-family: var(--frost-mono); font-size: 8px; letter-spacing: 0.04em; color: var(--frost-ink-3); }
.wk-pick-body { overflow: auto; padding: 6px; display: flex; flex-direction: column; gap: 1px; }
.wk-pick-row { display: flex; align-items: center; gap: 8px; width: 100%; padding: 8px 9px; border: 0; border-radius: 7px; background: transparent; text-align: left; font-size: 12.4px; color: var(--frost-ink-2); cursor: pointer; }
.wk-pick-row:hover { background: var(--frost-ice-wash); color: var(--frost-ink); }
.wk-pick-row .k { font-family: var(--frost-mono); font-size: 7.5px; letter-spacing: 0.08em; color: var(--frost-ice-deep); flex: none; }
.wk-pick-row .t { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wk-pick-none { padding: 16px; text-align: center; font-size: 11.6px; color: var(--frost-ink-3); }

/* ---------- phone ---------- */
@media (max-width: 900px) {
  .fc-page.wk-studio { height: auto; min-height: 100%; padding: 12px 0 0; gap: 10px; }
  .wk-grid { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr); gap: 0; }
  .wk-panel-info { display: none; }
  .wk-panel-centre { border: 0; border-radius: 0; background: transparent; box-shadow: none; }
  .wk-panel-centre .wk-tabbar { padding-left: 8px; }
  .wk-ed-bar { padding: 6px 14px; border-bottom: 1px solid var(--frost-hair); background: rgba(255, 255, 255, 0.9); }
  .wk-ed-tool { width: 44px; height: 44px; }
  /* the head actions and the picker rows are finger targets on a phone */
  .wk-btn { min-height: 44px; }
  .wk-pick-tab { min-height: 44px; padding: 0 12px; font-size: 9px; }
  .wk-pick-search input { height: 44px; font-size: 13px; }
  .wk-pick-x { width: 44px; height: 44px; }
  .wk-notice button { width: 44px; height: 44px; }
  .wk-pick-row { min-height: 44px; }
  .wk-ed-scroll { padding: 12px 16px 104px; }
  .wk-ed { width: 100%; }
  .wk-h1, .wk-h1-input { font-size: 22px; }
  .wk-brow .wk-gutter { display: none; }
  /* the phone gets one add affordance only: the sticky bar above the tab bar */
  .wk-addrow { display: none; }
  .wk-ed-tool-add { display: none; }
  .wk-mobile-add {
    display: flex; align-items: center; gap: 8px;
    position: fixed; left: 10px; right: 10px; bottom: calc(68px + env(safe-area-inset-bottom)); z-index: 30;
    padding: 11px 12px; min-height: 44px; border: 1px solid var(--frost-hair); border-radius: 11px;
    background: rgba(255, 255, 255, 0.97); box-shadow: 0 12px 26px -18px rgba(15, 23, 42, 0.5);
    color: var(--frost-ink-2); font-size: 12.4px; cursor: pointer;
  }
  .wk-mobile-add .plus { width: 20px; height: 20px; border-radius: 6px; display: grid; place-items: center; background: var(--frost-ice-wash); color: var(--frost-ice-deep); font-size: 12px; }
  .wk-pick { top: auto; bottom: 0; left: 0; right: 0; width: auto; transform: none; border-radius: 14px 14px 0 0; max-height: 72vh; padding-bottom: env(safe-area-inset-bottom); }
}
@media (max-width: 760px) {
  .wk-mobile-add { bottom: calc(68px + env(safe-area-inset-bottom)); }
}
`;

/** The server's own message from a failed Response, else the caller's text. */
async function resMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { message?: unknown };
    return body && typeof body.message === "string" && body.message ? body.message : fallback;
  } catch {
    return fallback;
  }
}

type PickTab = "page" | "task" | "event";
type PickOption = { href: string; label: string; kind: PickTab | "folder"; hint?: string };

/* A folder tab keeps its own back/forward history. `titleId` is the folder the
   tab was opened for (the rail row); descending inside it only moves
   `folderId`, exactly like Explorer keeps the window title. */
type FolderTab = {
  key: string;
  kind: "folder";
  folderId: string | null;
  titleId: string | null;
  history: (string | null)[];
  index: number;
};
type PageTab = { key: string; kind: "page"; pageId: string };
type WorkspaceTab = FolderTab | PageTab;

export function WorkspacePage() {
  const navigate = useNavigate();
  const { t } = useI18n();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user } = useAuth();
  const owner = useMemo(() => (user ? displayNameOf(user) : "you"), [user]);

  const [pages, setPages] = useState<PageNode[]>([]);
  const [files, setFiles] = useState<PageAttachment[]>([]);
  const [tree, setTree] = useState<StudioTree>(() => emptyTree());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [blocks, setBlocks] = useState<PageBlock[]>([]);
  const [editing, setEditing] = useState<number | null>(null);
  const [titleEditing, setTitleEditing] = useState(false);

  const [tabs, setTabs] = useState<WorkspaceTab[]>([]);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [selection, setSelection] = useState<ExplorerSelection>(null);
  const [cmd, setCmd] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [reuse, setReuse] = useState<{ title: string; at: number } | null>(null);
  const cmdRef = useRef<HTMLInputElement>(null);
  const openedInitial = useRef(false);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [pick, setPick] = useState<{ index: number; tab: PickTab } | null>(null);
  const [preview, setPreview] = useState<PageAttachment | null>(null);
  const [previewOpener, setPreviewOpener] = useState<HTMLElement | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<PageNode | null>(null);
  const [deleteFolderTarget, setDeleteFolderTarget] = useState<StudioFolder | null>(null);
  const [pageMenuOpen, setPageMenuOpen] = useState(false);
  const pageMenuRef = useRef<HTMLDivElement | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [actionError, setActionError] = useState<string | null>(null);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);

  const saveTimer = useRef<number | null>(null);
  const pending = useRef<{ id: string; content: PageBlock[]; title: string | null } | null>(null);
  const loadedId = useRef<string | null>(null);
  const treeTimer = useRef<number | null>(null);
  const treeLoaded = useRef(false);
  const noticeTimer = useRef<number | null>(null);

  /* Every failed mutation lands here. A silent catch reads as a success, so the
     action is reported with the server's own message when it has one. */
  const fail = (message: string) => {
    setActionError(message);
    if (noticeTimer.current) window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setActionError(null), 9000);
  };
  const problem = (err: unknown, fallback: string) =>
    fail(err instanceof Error && err.message ? err.message : fallback);

  // page-actions menu: close on outside click or Escape
  useEffect(() => {
    if (!pageMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target;
      if (pageMenuRef.current && t instanceof Node && pageMenuRef.current.contains(t)) return;
      if (t instanceof Element && t.closest('[aria-haspopup="menu"]')) return;
      setPageMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPageMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [pageMenuOpen]);

  const selected = useMemo(
    () => pages.find((p) => p.id === selectedId) ?? null,
    [pages, selectedId],
  );
  const pageFiles = useMemo(
    () => (selected ? files.filter((f) => f.pageId === selected.id) : []),
    [files, selected],
  );
  const looseFiles = useMemo(() => {
    const ids = new Set(
      blocks.filter((b) => b.type === "attachment").map((b) => (b.type === "attachment" ? b.id : "")),
    );
    return pageFiles.filter((f) => !f.blockId || !ids.has(f.blockId));
  }, [pageFiles, blocks]);

  /* ------------------------------------------------------------ load */

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [pagesBody, prefsBody] = await Promise.all([
          api<{ pages?: PageNode[] }>("/api/user/pages"),
          api<{ prefs?: { wkStudio?: unknown } }>("/api/user/prefs").catch(
            () => ({ prefs: undefined }) as { prefs?: { wkStudio?: unknown } },
          ),
        ]);
        if (!alive) return;
        const list = Array.isArray(pagesBody.pages) ? pagesBody.pages : [];
        setPages(list);
        // folders: [] is unambiguous — it only happens on a bag written before
        // folders existed (Archive is undeletable, so a folder-native bag can
        // never empty out). One migration: seed the root directories and map
        // every legacy section into them. The orphaned `sec:datasets` seed is
        // then folded into a real Datasets folder (or dropped when empty) and
        // the whole result is written exactly once, through the normal save.
        const sanitized = sanitizeTree((prefsBody.prefs ?? {}).wkStudio);
        treeLoaded.current = true;
        const seeded =
          sanitized.folders.length === 0
            ? backfillPageFolders(seedFolders(sanitized), list)
            : sanitized;
        const migrated = migrateDatasets(seeded);
        saveTree(migrated, migrated !== sanitized);
        const wanted = new URLSearchParams(window.location.search).get("page");
        const first = list.find((p) => p.id === wanted) ?? list[0] ?? null;
        setSelectedId(first ? first.id : null);
        if (new URLSearchParams(window.location.search).get("add") === "1") setPaletteOpen(true);
        const all = await Promise.all(
          list.map(async (p) => {
            try {
              const body = await api<{ attachments?: PageAttachment[] }>(`/api/user/pages/${p.id}/attachments`);
              return (Array.isArray(body.attachments) ? body.attachments : []).map((a) => ({
                ...a,
                pageTitle: p.title,
              }));
            } catch {
              return [] as PageAttachment[];
            }
          }),
        );
        if (!alive) return;
        setFiles(all.flat());
      } catch (err) {
        if (alive) setLoadError(err instanceof Error ? err.message : String(err));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  /* deep link: /docs?page=<id> */
  useEffect(() => {
    const wanted = searchParams.get("page");
    if (!wanted || loading) return;
    setSelectedId((cur) => (cur === wanted ? cur : pages.some((p) => p.id === wanted) ? wanted : cur));
  }, [searchParams, loading, pages]);

  /* selection → drafts (flushes whatever the last page still owed the server) */
  useEffect(() => {
    if (!selected) {
      setTitle("");
      setBlocks([]);
      return;
    }
    if (loadedId.current === selected.id) return;
    if (saveTimer.current) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const owed = pending.current;
    if (owed) {
      pending.current = null;
      void persist(owed.id, owed.title, owed.content);
    }
    loadedId.current = selected.id;
    setTitle(selected.title || "Untitled");
    setBlocks(normalizeContent(selected.content));
    setEditing(null);
    setSaveState("idle");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  /* "/" anywhere outside a field opens the palette */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = document.activeElement;
      const tag = el?.tagName ?? "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (el as HTMLElement | null)?.isContentEditable) {
        return;
      }
      e.preventDefault();
      setPaletteOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* ------------------------------------------------------- persistence */

  const persist = async (id: string, nextTitle: string | null, content: PageBlock[] | null) => {
    setSaveState("saving");
    try {
      const payload: Record<string, unknown> = {};
      if (nextTitle !== null) payload.title = nextTitle.trim() || "Untitled";
      if (content !== null) payload.content = content;
      const body = await api<{ page?: PageNode }>(`/api/user/pages/${id}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      const saved = body.page;
      setPages((prev) =>
        prev.map((p) =>
          p.id === id
            ? {
                ...p,
                title: saved?.title ?? nextTitle ?? p.title,
                content: (saved?.content as PageBlock[] | null) ?? content ?? p.content,
                updatedAt: saved?.updatedAt ?? new Date().toISOString(),
              }
            : p,
        ),
      );
      setSaveState("saved");
      window.setTimeout(() => setSaveState((s) => (s === "saved" ? "idle" : s)), 2200);
    } catch {
      setSaveState("error");
    }
  };

  const scheduleSave = (nextBlocks: PageBlock[], nextTitle?: string) => {
    if (!selectedId) return;
    pending.current = { id: selectedId, content: nextBlocks, title: nextTitle ?? null };
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      const owed = pending.current;
      pending.current = null;
      saveTimer.current = null;
      if (owed) void persist(owed.id, owed.title, owed.content);
    }, 700);
  };

  const updateBlocks = (next: PageBlock[]) => {
    setBlocks(next);
    scheduleSave(next);
  };

  const patchBlock = (index: number, next: PageBlock) =>
    updateBlocks(blocks.map((b, i) => (i === index ? next : b)));

  const insertBlock = (index: number, block: PageBlock): number => {
    const copy = blocks.slice();
    copy.splice(index, 0, block);
    updateBlocks(copy);
    return index;
  };

  const addFromPalette = (item: PaletteItem) => {
    setPaletteOpen(false);
    const block = emptyBlock(item.type);
    if (!block) return;
    const at = editing !== null ? editing + 1 : blocks.length;
    const index = insertBlock(at, block);
    if (block.type === "shortcut") {
      setPick({ index, tab: "page" });
      return;
    }
    if (block.type === "attachment") return;
    if (block.type === "divider") return;
    setEditing(index);
  };

  const removeBlock = (index: number) => {
    updateBlocks(blocks.filter((_, i) => i !== index));
    setEditing(null);
  };

  const moveBlock = (from: number, to: number) => {
    if (from === to || to < 0 || to > blocks.length) return;
    const copy = blocks.slice();
    const [row] = copy.splice(from, 1);
    copy.splice(to > from ? to - 1 : to, 0, row);
    updateBlocks(copy);
  };

  /* ---------------------------------------------------------- tree ops */

  const saveTree = (next: StudioTree, persist = true) => {
    setTree(next);
    if (!treeLoaded.current || !persist) return;
    if (treeTimer.current) window.clearTimeout(treeTimer.current);
    treeTimer.current = window.setTimeout(() => {
      void api("/api/user/prefs", {
        method: "PATCH",
        body: JSON.stringify({ wkStudio: next }),
      }).catch((err: unknown) => {
        /* the editor keeps working, but the failure is never a silent one */
        problem(err, t("ws.notSaved"));
      });
    }, 500);
  };

  /* ------------------------------------------------------- folder ops */

  const createFolder = (parentId: string | null, name: string, icon?: string) => {
    const id = uid();
    const folder: StudioFolder = { id, name, parentId, ...(icon ? { icon } : {}) };
    saveTree(addFolder(tree, folder));
  };

  const renameFolderOp = (folderId: string, name: string) => {
    const next = renameFolder(tree, folderId, name);
    if (next !== tree) saveTree(next);
  };

  const confirmDeleteFolder = () => {
    if (!deleteFolderTarget) return;
    saveTree(dissolveFolder(tree, deleteFolderTarget.id));
    setDeleteFolderTarget(null);
  };

  /* ------------------------------------------------------------ files */

  const uploadFiles = async (pageId: string, blockId: string | null, picked: File[]) => {
    const created: PageAttachment[] = [];
    for (const file of picked) {
      const form = new FormData();
      form.append("file", file);
      if (blockId && isUuid(blockId)) form.append("blockId", blockId);
      try {
        const res = await fetch(`/api/user/pages/${pageId}/attachments`, {
          method: "POST",
          credentials: "include",
          body: form,
        });
        if (!res.ok) {
          fail(await resMessage(res, `${file.name} could not be uploaded.`));
          continue;
        }
        const body = (await res.json()) as { attachment?: PageAttachment };
        if (body.attachment) created.push({ ...body.attachment, pageTitle: selected?.title ?? "" });
      } catch (err) {
        /* skip this file, keep the rest — and say which one failed */
        problem(err, `${file.name} could not be uploaded.`);
      }
    }
    if (created.length) setFiles((prev) => [...prev, ...created]);
    return created;
  };

  const removeAttachment = async (att: PageAttachment) => {
    try {
      const res = await fetch(`/api/user/attachments/${att.id}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) {
        fail(await resMessage(res, "The file could not be removed."));
        return;
      }
      setFiles((prev) => prev.filter((f) => f.id !== att.id));
    } catch (err) {
      /* keep the row — and say why it stayed */
      problem(err, "The file could not be removed.");
    }
  };

  const openPreview = (att: PageAttachment, opener: HTMLElement | null) => {
    setPreviewOpener(opener);
    setPreview(att);
  };

  /* ----------------------------------------------------------- tabs */

  const folderTitle = (folderId: string | null): string => {
    const folder = folderId ? folderById(tree, folderId) : null;
    return folder ? folderNameOf(folder, t) : t("ws.topLevel");
  };

  const openPageTab = (pageId: string) => {
    const key = `page:${pageId}`;
    setTabs((prev) =>
      prev.some((tab) => tab.key === key)
        ? prev
        : [...prev, { key, kind: "page", pageId }],
    );
    setActiveKey(key);
    setSelection({ kind: "page", id: pageId });
    setCmd("");
  };

  /** Rail click. An existing tab is focused — never duplicated. */
  const openFolderTab = (folderId: string | null, notify = true) => {
    const key = folderId ? `folder:${folderId}` : "folder:top";
    if (tabs.some((tab) => tab.key === key)) {
      setActiveKey(key);
      setCmd("");
      if (notify) setReuse({ title: folderTitle(folderId), at: Date.now() });
      return;
    }
    setTabs((prev) =>
      prev.some((tab) => tab.key === key)
        ? prev
        : [
            ...prev,
            {
              key,
              kind: "folder",
              folderId,
              titleId: folderId,
              history: [folderId],
              index: 0,
            },
          ],
    );
    setActiveKey(key);
    setSelection(null);
    setCmd("");
  };

  const closeTab = (key: string) => {
    const at = tabs.findIndex((tab) => tab.key === key);
    const next = tabs[at + 1] ?? tabs[at - 1] ?? null;
    setTabs((prev) => prev.filter((tab) => tab.key !== key));
    if (activeKey === key) setActiveKey(next?.key ?? null);
  };

  const activeTab = tabs.find((tab) => tab.key === activeKey) ?? null;

  const navigateFolder = (next: string | null) => {
    setTabs((prev) =>
      prev.map((tab) => {
        if (tab.key !== activeKey || tab.kind !== "folder" || tab.folderId === next) return tab;
        const history = [...tab.history.slice(0, tab.index + 1), next];
        return { ...tab, folderId: next, history, index: history.length - 1 };
      }),
    );
    setSelection(null);
    setCmd("");
  };

  const stepHistory = (delta: number) => {
    setTabs((prev) =>
      prev.map((tab) => {
        if (tab.key !== activeKey || tab.kind !== "folder") return tab;
        const index = Math.max(0, Math.min(tab.history.length - 1, tab.index + delta));
        return index === tab.index ? tab : { ...tab, index, folderId: tab.history[index] };
      }),
    );
    setSelection(null);
  };

  const goUp = () => {
    if (activeTab?.kind !== "folder") return;
    const folder = activeTab.folderId ? folderById(tree, activeTab.folderId) : null;
    navigateFolder(folder?.parentId ?? null);
  };

  /* ------------------------------------------------------- page actions */

  const openPage = (id: string) => {
    setSelectedId(id);
    openPageTab(id);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("page", id);
        return next;
      },
      { replace: true },
    );
  };

  const createPage = async (folderId?: string | null) => {
    try {
      const body = await api<{ page?: PageNode }>("/api/user/pages", {
        method: "POST",
        body: JSON.stringify({ title: "Untitled" }),
      });
      const page = body.page;
      if (!page) return;
      setPages((prev) => [...prev, page]);
      // File it: an explicit folder wins (the rail's NEW row passes the open
      // folder); otherwise land in Research when it still exists, else root.
      const target =
        folderId === undefined
          ? folderById(tree, seedFolderId("research"))
            ? seedFolderId("research")
            : null
          : folderId;
      if (target && folderById(tree, target)) {
        saveTree(setFolder(tree, page.id, target));
      }
      openPage(page.id);
      loadedId.current = null;
      window.setTimeout(() => setTitleEditing(true), 40);
    } catch (err) {
      /* keep the module usable — but never as if the page had been created */
      problem(err, "The page could not be created.");
    }
  };

  const commitTitle = () => {
    if (!selected) return;
    setTitleEditing(false);
    const next = title.trim() || "Untitled";
    setTitle(next);
    if (next === selected.title) return;
    void persist(selected.id, next, null);
  };

  const deletePage = async (page: PageNode) => {
    setDeleteTarget(null);
    try {
      const res = await fetch(`/api/user/pages/${page.id}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok && res.status !== 404) {
        fail(await resMessage(res, "The page could not be deleted."));
        return;
      }
      const rest = pages.filter((p) => p.id !== page.id);
      setPages(rest);
      setFiles((prev) => prev.filter((f) => f.pageId !== page.id));
      setTabs((prev) => prev.filter((tab) => !(tab.kind === "page" && tab.pageId === page.id)));
      setSelection((cur) => (cur?.kind === "page" && cur.id === page.id ? null : cur));
      if (selectedId === page.id) {
        loadedId.current = null;
        setSelectedId(rest[0]?.id ?? null);
      }
      saveTree({
        ...tree,
        pinned: tree.pinned.filter((id) => id !== page.id),
        // Ghosts die with the page: its folder filing, its nest slot as a
        // child, and any children (they un-nest to their group root).
        pageFolder: Object.fromEntries(
          Object.entries(tree.pageFolder).filter(([id]) => id !== page.id),
        ),
        parent: Object.fromEntries(
          Object.entries(tree.parent).filter(
            ([childId, parentId]) => childId !== page.id && parentId !== page.id,
          ),
        ),
      });
    } catch (err) {
      /* leave the row in place — and say the delete did not happen */
      problem(err, "The page could not be deleted.");
    }
  };

  const navigateHref = (href: string) => {
    const pageId = pageIdOf(href);
    if (pageId) {
      openPage(pageId);
      return;
    }
    if (href.startsWith("folder:")) {
      openFolderTab(href.slice("folder:".length));
      return;
    }
    if (href.startsWith("task:")) {
      navigate(`/kanban?card=${href.slice(5)}`);
      return;
    }
    if (href.startsWith("event:")) {
      navigate(`/chronology?event=${href.slice(6)}`);
      return;
    }
    if (href.startsWith("/")) {
      navigate(href);
      return;
    }
    window.open(href, "_blank", "noopener");
  };

  /* ------------------------------------------------------------ tabs init */

  /* First folder tab after load: the deep-linked page wins, otherwise the
     first root directory (Research on a fresh bag). */
  useEffect(() => {
    if (loading || openedInitial.current) return;
    openedInitial.current = true;
    const wanted = searchParams.get("page");
    if (wanted && pages.some((p) => p.id === wanted)) {
      const key = `page:${wanted}`;
      setTabs([{ key, kind: "page", pageId: wanted }]);
      setActiveKey(key);
      return;
    }
    const roots = childFolders(tree, null).filter((f) => f.id !== seedFolderId("archive"));
    const first = roots[0]?.id ?? null;
    const key = first ? `folder:${first}` : "folder:top";
    setTabs([{ key, kind: "folder", folderId: first, titleId: first, history: [first], index: 0 }]);
    setActiveKey(key);
  }, [loading, pages, tree, searchParams]);

  /* The "already open · focusing" pill is a receipt, not a permanent state. */
  useEffect(() => {
    if (!reuse) return;
    const at = reuse.at;
    const id = window.setTimeout(() => {
      setReuse((cur) => (cur && cur.at === at ? null : cur));
    }, 2600);
    return () => window.clearTimeout(id);
  }, [reuse]);

  /* Closing or deleting the active tab must always leave a live one. */
  useEffect(() => {
    if (tabs.length === 0) {
      if (activeKey !== null) setActiveKey(null);
      return;
    }
    if (!activeKey || !tabs.some((tab) => tab.key === activeKey)) {
      setActiveKey(tabs[tabs.length - 1].key);
    }
  }, [tabs, activeKey]);

  /* ------------------------------------------------------------ render */

  const infoHistory = useMemo(() => {
    if (!selected) return [];
    const rows = [{ when: relativeDay(selected.createdAt, t), what: t("ws.historyCreated", { name: owner }) }];
    if (selected.updatedAt !== selected.createdAt) {
      rows.push({ when: relativeDay(selected.updatedAt, t), what: t("ws.historyEdited", { name: owner }) });
    }
    return rows.reverse();
  }, [selected, owner, t]);

  const parentPage = selected ? pages.find((p) => p.id === tree.parent[selected.id]) ?? null : null;
  const selectedFolderId = selected ? folderOf(tree, selected.id) : null;
  const selectedChain = folderChain(tree, selectedFolderId);
  /* While a page tab is active the rail follows the page's folder; while a
     folder tab is active it follows that tab. Either way path and selection
     come from the same chain, so they can never disagree. */
  const chipFolderId = activeTab?.kind === "folder" ? activeTab.folderId : selectedFolderId;
  const openFolderIds = tabs
    .filter((tab): tab is FolderTab => tab.kind === "folder")
    .map((tab) => tab.folderId);
  const wsTagCounts = useMemo(() => tagCounts(tree), [tree]);

  const tabLabel = (tab: WorkspaceTab): string => {
    if (tab.kind === "folder") return folderTitle(tab.titleId);
    const page = pages.find((p) => p.id === tab.pageId);
    return page?.title || t("ws.untitled");
  };

  const tabCount = (tab: WorkspaceTab): number =>
    tab.kind === "folder" && tab.folderId ? folderCounts(pages, tree, tab.folderId) : 0;

  const activateTab = (tab: WorkspaceTab) => {
    setActiveKey(tab.key);
    setCmd("");
    if (tab.kind === "page") {
      setSelectedId(tab.pageId);
      setSelection({ kind: "page", id: tab.pageId });
    }
  };

  /* The command bar's dropdown: every folder and page the query matches, plus
     the commands the bar can run. Enter runs the highlighted row only — the
     list itself never navigates. */
  const cmdOptions = useMemo<CommandOption[]>(() => {
    const q = cmd.trim();
    if (!q) return [];
    const needle = q.toLowerCase();
    const folderId = activeTab?.kind === "folder" ? activeTab.folderId : null;

    const matches: CommandOption[] = buildRows(pages, tree, folderId, q, t)
      .slice(0, 40)
      .map((row): CommandOption => {
        const ownId = row.kind === "page" ? folderOf(tree, row.id) : null;
        const own = ownId ? folderById(tree, ownId) : null;
        return {
          key: `${row.kind}:${row.id}`,
          kind: row.kind,
          label: row.name,
          hint:
            row.kind === "folder"
              ? t("ws.countPages", { count: row.count })
              : own
                ? folderNameOf(own, t)
                : t("ws.topLevel"),
          run: () => (row.kind === "folder" ? openFolderTab(row.id, false) : openPage(row.id)),
        };
      });

    const commands: CommandOption[] = [
      {
        key: "cmd:new-page",
        kind: "command",
        label: t("ws.newPage"),
        hint: folderTitle(folderId),
        run: () => void createPage(folderId),
      },
      {
        key: "cmd:new-tab",
        kind: "command",
        label: "New tab",
        hint: t("ws.topLevel"),
        run: () => openFolderTab(null, false),
      },
      {
        key: "cmd:top",
        kind: "command",
        label: t("ws.topLevel"),
        run: () => openFolderTab(null, false),
      },
      {
        key: "cmd:archive",
        kind: "command",
        label: t("ws.sections.archive"),
        run: () => openFolderTab(seedFolderId("archive"), false),
      },
    ];
    if (activeTab?.kind === "page") {
      commands.push({
        key: "cmd:add-block",
        kind: "command",
        label: t("ws.addBlock"),
        run: () => {
          setCmd("");
          setPaletteOpen(true);
        },
      });
    }

    return [...matches, ...commands.filter((command) => command.label.toLowerCase().includes(needle))];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cmd, pages, tree, tabs, activeTab, t]);

  const saveLabel = !selected
    ? ""
    : saveState === "saving"
      ? t("ws.saving")
      : saveState === "error"
        ? t("ws.notSaved")
        : saveState === "saved"
          ? t("ws.savedJustNow")
          : t("ws.saved", { when: relativeDay(selected.updatedAt, t) });

  return (
    <div className="fc-page wk-studio">
      <style>{CSS}</style>

      {loadError ? (
        <div className="wk-panel" style={{ padding: 16 }}>
          <p style={{ margin: 0, fontSize: 12.6, color: "#b91c1c" }}>
            {t("ws.loadError", { error: loadError })}
          </p>
        </div>
      ) : null}

      {actionError ? (
        <div className="wk-notice" role="alert">
          <span className="msg">{actionError}</span>
          <button type="button" aria-label={t("common.close")} onClick={() => setActionError(null)}>
            ×
          </button>
        </div>
      ) : null}

      <div className="wk-grid">
        <DirectoryRail
          pages={pages}
          tree={tree}
          activeFolderId={chipFolderId}
          openFolderIds={openFolderIds}
          onFind={() => cmdRef.current?.focus()}
          onNew={() => void createPage(activeTab?.kind === "folder" ? activeTab.folderId : selectedFolderId)}
          onOpenFolder={(folderId) => openFolderTab(folderId)}
        />

        <section className="wk-panel wk-panel-centre" aria-label={t("ws.editor")}>
          <div className="wk-tabbar" role="tablist">
            <button type="button" className="wk-drawer-chip" onClick={() => setDrawerOpen(true)}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                <path d="M4 6h16M4 12h16M4 18h16" />
              </svg>
              Folders
            </button>
            {tabs.map((tab) => {
              const tabFolderId = tab.kind === "folder" ? tab.titleId ?? tab.folderId : null;
              const tabIcon =
                tab.kind === "folder" ? folderIconId(tabFolderId ? folderById(tree, tabFolderId) : null) : null;
              return (
              <div
                key={tab.key}
                className={`wk-tab${tab.key === activeKey ? " on" : ""}`}
                role="tab"
                aria-selected={tab.key === activeKey}
                tabIndex={0}
                title={tabLabel(tab)}
                onClick={() => activateTab(tab)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    activateTab(tab);
                  }
                }}
              >
                <span className="tci">
                  {tab.kind === "folder" ? (
                    tabIcon ? <FolderIcon id={tabIcon} /> : <FolderGlyph />
                  ) : (
                    <DocGlyph />
                  )}
                </span>
                <span className="tn">{tabLabel(tab)}</span>
                {tab.kind === "folder" && tabCount(tab) > 0 ? (
                  <span className="ct">{tabCount(tab)}</span>
                ) : null}
                <button
                  type="button"
                  className="x"
                  aria-label={t("ws.close")}
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tab.key);
                  }}
                >
                  ×
                </button>
              </div>
              );
            })}
            <button
              type="button"
              className="wk-tab-new"
              title="New tab"
              aria-label="New tab"
              onClick={() => openFolderTab(null, false)}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>
            {reuse ? (
              <span className="wk-reuse">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true">
                  <path d="m5 13 4 4L19 7" />
                </svg>
                {reuse.title} already open · focusing
              </span>
            ) : null}
          </div>

          <CommandBar
            value={cmd}
            placeholder="Jump to a folder or page, or type a command…"
            inputRef={cmdRef}
            options={cmdOptions}
            onChange={setCmd}
            onRun={(option) => option.run()}
          />

          {activeTab?.kind === "folder" ? (
            <Explorer
              pages={pages}
              tree={tree}
              folderId={activeTab.folderId}
              selection={selection}
              query={cmd}
              canBack={activeTab.index > 0}
              canForward={activeTab.index < activeTab.history.length - 1}
              onSelect={setSelection}
              onNavigate={navigateFolder}
              onOpenPage={openPage}
              onOpenPageNew={openPageTab}
              onOpenFolderNew={(folderId) => openFolderTab(folderId, false)}
              onBack={() => stepHistory(-1)}
              onForward={() => stepHistory(1)}
              onUp={goUp}
              onNewPage={(folderId) => void createPage(folderId)}
              onCreateFolder={createFolder}
              onRenameFolder={renameFolderOp}
              onMoveFolder={(folderId, parentId) => {
                const next = moveFolder(tree, folderId, parentId);
                if (next !== tree) saveTree(next);
              }}
              onDeleteFolder={(folderId) => {
                const folder = folderById(tree, folderId);
                if (folder) setDeleteFolderTarget(folder);
              }}
              onPin={(pageId) => saveTree(togglePin(tree, pageId))}
              onMovePage={(pageId, folderId) => saveTree(setFolder(tree, pageId, folderId))}
              onNestPage={(pageId, parentId) => saveTree(setParent(tree, pageId, parentId))}
              onDeletePage={(pageId) => {
                const page = pages.find((p) => p.id === pageId);
                if (page) setDeleteTarget(page);
              }}
            />
          ) : activeTab?.kind === "page" ? (
            <div className="wk-page-tab">
          <div className="wk-ed-bar">
            <span className={`wk-ed-saved${saveState === "saving" ? " saving" : ""}${saveState === "error" ? " error" : ""}`}>
              {loading ? t("ws.loading") : saveLabel}
            </span>
            <div className="wk-ed-tools">
              <button
                type="button"
                className="wk-ed-tool wk-ed-tool-add"
                title={t("ws.addBlockHint")}
                aria-label={t("ws.addBlock")}
                onClick={() => setPaletteOpen(true)}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </button>
              <button type="button" className="wk-ed-tool" title={t("ws.shareOff")} aria-label={t("ws.share")} disabled>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                  <path d="M12 16V4m0 0L8 8m4-4 4 4" />
                  <path d="M4 16v3h16v-3" />
                </svg>
              </button>
              <button
                type="button"
                className="wk-ed-tool"
                title={t("ws.pageActions")}
                aria-label={t("ws.pageActions")}
                aria-haspopup="menu"
                aria-expanded={pageMenuOpen}
                onClick={() => setPageMenuOpen((v) => !v)}
              >
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <circle cx="5" cy="12" r="1.6" />
                  <circle cx="12" cy="12" r="1.6" />
                  <circle cx="19" cy="12" r="1.6" />
                </svg>
              </button>
              {pageMenuOpen && selected ? (
                <div ref={pageMenuRef} className="wk-tree-menu wk-ed-menu" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setPageMenuOpen(false);
                      setTitleEditing(true);
                    }}
                  >
                    {t("ws.renamePage")}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setPageMenuOpen(false);
                      saveTree(togglePin(tree, selected.id));
                    }}
                  >
                    {isPinned(tree, selected.id) ? t("ws.unpin") : t("ws.pin")}
                  </button>
                  <div className="wk-tree-menu-sep" />
                  <button
                    type="button"
                    role="menuitem"
                    className="danger"
                    onClick={() => {
                      setPageMenuOpen(false);
                      setDeleteTarget(selected);
                    }}
                  >
                    {t("ws.deletePage")}
                  </button>
                </div>
              ) : null}
            </div>
          </div>

          <div className="wk-ed-scroll">
            {!selected ? (
              <div className="wk-ed-none">
                <b>{pages.length ? t("ws.pickPage") : t("ws.noPages")}</b>
                <span>
                  {pages.length ? t("ws.pickPageHint") : t("ws.createFirst")}
                </span>
              </div>
            ) : (
              <article className="wk-ed">
                <div className="wk-crumb">
                  {selectedChain.length === 0 ? <span>{t("ws.topLevel").toUpperCase()}</span> : null}
                  {selectedChain.map((folder) => (
                    <span key={folder.id} style={{ display: "contents" }}>
                      <span>{folderNameOf(folder, t).toUpperCase()}</span>
                      <span className="sep">›</span>
                    </span>
                  ))}
                  {parentPage ? (
                    <>
                      <button type="button" onClick={() => openPage(parentPage.id)}>
                        {parentPage.title || t("ws.untitled")}
                      </button>
                      <span className="sep">›</span>
                    </>
                  ) : null}
                  <span className="cur">{title || t("ws.untitled")}</span>
                </div>

                {titleEditing ? (
                  <input
                    className="wk-h1-input"
                    value={title}
                    autoFocus
                    aria-label={t("ws.pageTitle")}
                    onChange={(e) => {
                      setTitle(e.target.value);
                      scheduleSave(blocks, e.target.value);
                    }}
                    onBlur={commitTitle}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        commitTitle();
                      }
                      if (e.key === "Escape") {
                        setTitle(selected.title);
                        setTitleEditing(false);
                      }
                    }}
                  />
                ) : (
                  <h1
                    className="wk-h1"
                    title={title || t("ws.untitled")}
                    onClick={() => setTitleEditing(true)}
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        setTitleEditing(true);
                      }
                    }}
                  >
                    {title || t("ws.untitled")}
                  </h1>
                )}

                <p className="wk-sub">{metaLine(selected, pageFiles.length, owner, t)}</p>

                <div className="wk-blocks">
                  {blocks.length === 0 ? (
                    <div className="wk-ed-empty">
                      <b>{t("ws.noBlocks")}</b>
                      <span>{t("ws.noBlocksHint")}</span>
                    </div>
                  ) : (
                    blocks.map((block, index) => (
                      <div
                        key={`${selected.id}-${index}`}
                        className={`wk-brow${dragFrom === index ? " dragging" : ""}${dragOver === index && dragFrom !== null && dragFrom !== index ? " dropbefore" : ""}`}
                        onDragOver={(e) => {
                          if (dragFrom === null) return;
                          e.preventDefault();
                          setDragOver(index);
                        }}
                        onDrop={(e) => {
                          if (dragFrom === null) return;
                          e.preventDefault();
                          moveBlock(dragFrom, index > dragFrom ? index + 1 : index);
                          setDragFrom(null);
                          setDragOver(null);
                        }}
                      >
                        <div className="wk-gutter">
                          <button
                            type="button"
                            className="wk-gbtn handle"
                            draggable
                            aria-label={t("ws.dragReorder")}
                            title={t("ws.dragReorder")}
                            onDragStart={() => setDragFrom(index)}
                            onDragEnd={() => {
                              setDragFrom(null);
                              setDragOver(null);
                            }}
                          >
                            ⠿
                          </button>
                          <button
                            type="button"
                            className="wk-gbtn"
                            aria-label={t("ws.insertBelow")}
                            title={t("ws.insertBelow")}
                            onClick={() => {
                              setEditing(index);
                              setPaletteOpen(true);
                            }}
                          >
                            ＋
                          </button>
                          <button
                            type="button"
                            className="wk-gbtn"
                            aria-label={t("common.delete")}
                            title={t("common.delete")}
                            onClick={() => removeBlock(index)}
                          >
                            ×
                          </button>
                        </div>
                        <BlockView
                          block={block}
                          files={pageFiles.filter(
                            (f) => block.type !== "attachment" || f.blockId === block.id,
                          )}
                          editing={editing === index}
                          onEdit={() => {
                            /* A link block's edit target is its picker, not a
                               text cursor — clicking it must reopen Link to…,
                               on the tab the existing link already points at. */
                            if (block.type === "shortcut") {
                              const kind = block.href ? pillKind(block.href) : "page";
                              setPick({ index, tab: kind === "task" || kind === "event" ? kind : "page" });
                              return;
                            }
                            setEditing(index);
                          }}
                          onRemove={() => removeBlock(index)}
                          onChange={(next) => patchBlock(index, next)}
                          onDone={() => setEditing((cur) => (cur === index ? null : cur))}
                          onToggleTodo={() => {
                            if (block.type !== "todo") return;
                            patchBlock(index, { ...block, checked: !block.checked });
                          }}
                          onPreview={openPreview}
                          onRemoveAttachment={(att) => void removeAttachment(att)}
                          onUpload={(blockId, picked) => void uploadFiles(selected.id, blockId, picked)}
                          onOpenHref={navigateHref}
                          onSplit={() => {
                            const next = emptyBlock("paragraph");
                            if (!next) return;
                            const at = insertBlock(index + 1, next);
                            setEditing(at);
                          }}
                          onBackspaceEmpty={() => {
                            if (blocks.length === 1) {
                              updateBlocks([{ type: "paragraph", text: "" }]);
                              setEditing(0);
                              return;
                            }
                            removeBlock(index);
                            setEditing(Math.max(0, index - 1));
                          }}
                        />
                      </div>
                    ))
                  )}

                  <LooseFiles
                    files={looseFiles}
                    onPreview={openPreview}
                    onRemove={(att) => void removeAttachment(att)}
                  />

                  <button
                    type="button"
                    className="wk-addrow"
                    onClick={() => setPaletteOpen(true)}
                  >
                    <span aria-hidden="true">＋</span> {t("ws.addBlockHint")}
                    <span className="hint">{t("ws.browseHint")}</span>
                  </button>
                </div>
              </article>
            )}
          </div>
            </div>
          ) : (
            <div className="wk-centre-empty">
              <b>{t("ws.noPages")}</b>
              <span>{t("ws.pickPageHint")}</span>
            </div>
          )}
        </section>

        <aside className="wk-panel wk-panel-info" aria-label={t("ws.pageInfo")}>
          {selected ? (
            <PageInfo
              page={selected}
              folderId={selectedFolderId}
              folders={tree.folders}
              tags={tree.tags[selected.id] ?? []}
              tagLibrary={tree.tagNames}
              tagCounts={wsTagCounts}
              files={pageFiles}
              history={infoHistory}
              owner={owner}
              onFolder={(folderId) => saveTree(setFolder(tree, selected.id, folderId))}
              onTags={(next) => saveTree(setTags(tree, selected.id, next))}
              onForgetTag={(tag) => saveTree(forgetTag(tree, tag))}
              onPreview={(att) => openPreview(att, null)}
              onOpenLinked={navigateHref}
            />
          ) : (
            <div className="wk-ed-none" style={{ padding: "40px 16px" }}>
              <b>{t("ws.nothingSelected")}</b>
              <span>{t("ws.nothingSelectedHint")}</span>
            </div>
          )}
        </aside>
      </div>

      <DirectoryDrawer
        open={drawerOpen}
        pages={pages}
        tree={tree}
        onClose={() => setDrawerOpen(false)}
        onOpenFolder={(folderId) => openFolderTab(folderId, false)}
      />

      {selected && activeTab?.kind === "page" ? (
        <button type="button" className="wk-mobile-add" onClick={() => setPaletteOpen(true)}>
          <span className="plus" aria-hidden="true">
            ＋
          </span>
          {t("ws.addBlock")}
        </button>
      ) : null}

      <BlockPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} onPick={addFromPalette} />

      {pick ? (
        <LinkPicker
          tab={pick.tab}
          pages={pages}
          tree={tree}
          onTab={(tab) => setPick((cur) => (cur ? { ...cur, tab } : cur))}
          onClose={() => setPick(null)}
          onPick={(option) => {
            const index = pick.index;
            const current = blocks[index];
            const next: PageBlock = {
              type: "shortcut",
              href: option.href,
              label:
                current && current.type === "shortcut" && current.label.trim()
                  ? current.label
                  : option.label,
            };
            patchBlock(index, next);
            setPick(null);
          }}
        />
      ) : null}

      {preview ? (
        <AttachmentPreview
          attachment={preview}
          opener={previewOpener}
          onClose={() => {
            setPreview(null);
            setPreviewOpener(null);
          }}
        />
      ) : null}

      {deleteTarget ? (
        <ConfirmDialog
          title={t("ws.deletePage")}
          message={t("ws.deleteConfirm", { title: deleteTarget.title || t("ws.untitled") })}
          confirmLabel={t("ws.deletePage")}
          onConfirm={() => void deletePage(deleteTarget)}
          onCancel={() => setDeleteTarget(null)}
        />
      ) : null}

      {deleteFolderTarget ? (
        <ConfirmDialog
          title={t("ws.deleteFolder")}
          message={t("ws.deleteFolderConfirm", { name: folderNameOf(deleteFolderTarget, t) })}
          confirmLabel={t("ws.deleteFolder")}
          onConfirm={confirmDeleteFolder}
          onCancel={() => setDeleteFolderTarget(null)}
        />
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */

type LinkPickerProps = {
  tab: PickTab;
  pages: PageNode[];
  tree: StudioTree;
  onTab: (tab: PickTab) => void;
  onClose: () => void;
  onPick: (option: PickOption) => void;
};

const PICK_TABS: PickTab[] = ["page", "task", "event"];

/** Link-to… — pages and folders are already in memory; cards and events load
    on first open. The search box narrows whichever tab is open, so a target
    you cannot name exactly is still findable by any fragment of its name. */
function LinkPicker({ tab, pages, tree, onTab, onClose, onPick }: LinkPickerProps) {
  const { t } = useI18n();
  const [tasks, setTasks] = useState<PickOption[]>([]);
  const [events, setEvents] = useState<PickOption[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState("");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (loaded) return;
    setLoaded(true);
    let alive = true;
    (async () => {
      try {
        const boards = await api<{ boards?: Array<{ id: string; name: string }> }>("/api/user/boards");
        const list = Array.isArray(boards.boards) ? boards.boards : [];
        const perBoard = await Promise.all(
          list.map(async (board) => {
            try {
              const body = await api<{ cards?: Array<{ id: string; title: string }> }>(
                `/api/user/boards/${board.id}`,
              );
              return (Array.isArray(body.cards) ? body.cards : []).map((card) => ({
                href: `task:${card.id}`,
                label: card.title || "Untitled card",
                kind: "task" as const,
              }));
            } catch {
              return [] as PickOption[];
            }
          }),
        );
        const ev = await api<{ events?: Array<{ id: string; title: string }> }>("/api/user/events");
        if (!alive) return;
        setTasks(perBoard.flat());
        setEvents(
          (Array.isArray(ev.events) ? ev.events : []).map((e) => ({
            href: `event:${e.id}`,
            label: e.title || t("ws.untitledEvent"),
            kind: "event" as const,
          })),
        );
      } catch {
        /* the page tab still works */
      }
    })();
    return () => {
      alive = false;
    };
  }, [loaded]);

  const pageOption = (p: PageNode): PickOption => {
    const folderId = folderOf(tree, p.id);
    const folder = folderId ? folderById(tree, folderId) : null;
    return {
      href: `page:${p.id}`,
      label: p.title || t("ws.untitled"),
      kind: "page",
      hint: folder ? folderNameOf(folder, t) : t("ws.topLevel"),
    };
  };

  const folderOption = (f: StudioFolder): PickOption => ({
    href: `folder:${f.id}`,
    label: folderNameOf(f, t),
    kind: "folder",
    hint: t("ws.countPages", { count: folderCounts(pages, tree, f.id) }),
  });

  const needle = query.trim().toLowerCase();
  /* The page tab searches through the app's own row builder — the same
     machinery the command bar and the explorer use — so one query matches
     folder names and page titles alike; without one the list opens on the
     folders first, then every page. */
  const pageOptions: PickOption[] = needle
    ? buildRows(pages, tree, null, query, t).flatMap((row) => {
        if (row.kind === "folder") {
          const folder = folderById(tree, row.id);
          return folder ? [folderOption(folder)] : [];
        }
        return row.page ? [pageOption(row.page)] : [];
      })
    : [...tree.folders.map(folderOption), ...pages.map(pageOption)];
  const all: PickOption[] = tab === "page" ? pageOptions : tab === "task" ? tasks : events;
  const options =
    tab === "page" || !needle
      ? all
      : all.filter((option) => option.label.toLowerCase().includes(needle));

  return (
    <>
      <div className="wk-pick-scrim" onMouseDown={onClose} />
      <div className="wk-pick" role="dialog" aria-modal="true" aria-label={t("ws.linkTo")}>
        <div className="wk-pick-head">
          {PICK_TABS.map((option) => (
            <button
              key={option}
              type="button"
              className={`wk-pick-tab${tab === option ? " on" : ""}`}
              aria-pressed={tab === option}
              onClick={() => {
                setQuery("");
                onTab(option);
              }}
            >
              {t(`ws.pick.${option}`)}
            </button>
          ))}
          <button type="button" className="wk-pick-x" onClick={onClose} aria-label={t("ws.close")}>
            ×
          </button>
        </div>
        <div className="wk-pick-search">
          <input
            type="search"
            value={query}
            autoFocus
            placeholder={t(
              tab === "page" ? "links.searchPage" : tab === "task" ? "links.searchTask" : "links.searchEvent",
            )}
            aria-label={t(
              tab === "page" ? "links.searchPage" : tab === "task" ? "links.searchTask" : "links.searchEvent",
            )}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              /* One exact match: Enter takes it. Otherwise let the user pick. */
              if (e.key === "Enter") {
                e.preventDefault();
                if (options.length === 1) onPick(options[0]);
              }
            }}
          />
        </div>
        <div className="wk-pick-body">
          {options.length === 0 ? (
            <p className="wk-pick-none">{needle ? t("links.searchNothing") : pickEmptyLabel(tab, t)}</p>
          ) : (
            options.map((option) => (
              <button key={option.href} type="button" className="wk-pick-row" onClick={() => onPick(option)}>
                <span className="k">{option.kind.toUpperCase()}</span>
                <span className="t">{option.label}</span>
                {option.hint ? <span className="h">{option.hint}</span> : null}
              </button>
            ))
          )}
        </div>
      </div>
    </>
  );
}

function pickEmptyLabel(tab: PickTab, t: (key: string) => string): string {
  return tab === "page" ? t("ws.pick.nonePage") : tab === "task" ? t("ws.pick.noneTask") : t("ws.pick.noneEvent");
}
