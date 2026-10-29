import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { AttachmentPreview } from "../components/AttachmentPreview";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { api } from "../api/client";
import { useAuth } from "../hooks/useAuth";
import { useI18n } from "../i18n";
import { displayNameOf } from "../lib/user";
import type { PageAttachment, PageBlock, PageNode } from "../types";
import { BlockView, BLOCK_CSS, LooseFiles, isUuid, normalizeContent, pageIdOf } from "./workstation/blocks";
import { PageInfo, INFO_CSS } from "./workstation/info";
import { BlockPalette, PALETTE_CSS } from "./workstation/palette";
import { StudioTree as StudioTreePanel, TREE_CSS } from "./workstation/tree";
import {
  addFolder,
  backfillPageFolders,
  dissolveFolder,
  emptyBlock,
  emptyTree,
  folderById,
  folderOf,
  folderNameOf,
  metaLine,
  moveFolder,
  relativeDay,
  renameFolder,
  sanitizeTree,
  seedFolderId,
  seedFolders,
  setFolder,
  setParent,
  setTags,
  togglePin,
  isPinned,
  uid,
  type PaletteItem,
  type StudioFolder,
  type StudioTree,
} from "./workstation/model";

/* ==========================================================================
   WORKSTATION — "Studio"

   238px page tree | the editor | 272px page info, 13px gutters, white panels at
   88% over the frost wash. The shell owns the frame (.fc-page / .fc-head); the
   grid below is the module itself.

   Data rules (unchanged from the previous module, on purpose):
     · flat page rows from /api/user/pages — nesting is view state, never a row
     · pin / collection / nest / tags live in user_prefs.prefs.wkStudio
     · blocks are the flat family in types.ts; unknown shapes are dropped
     · files join their block by block_id, and page-level files still render
     · phone: tree and info rail are hidden, the add row sticks above the tabs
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

.wk-grid { flex: 1; min-height: 0; display: grid; grid-template-columns: 238px minmax(0, 1fr) 272px; grid-template-rows: minmax(0, 1fr); gap: 13px; }
.wk-grid > * { min-width: 0; }
.wk-panel { min-height: 0; display: flex; flex-direction: column; background: rgba(255, 255, 255, 0.88); border: 1px solid var(--frost-hair); border-radius: 14px; overflow: hidden; box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03); }

/* ---------- editor ---------- */
.wk-ed-bar { position: relative; display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-bottom: 1px solid var(--frost-hair-soft); min-height: 40px; }
.wk-ed-saved { display: inline-flex; align-items: center; gap: 5px; font-family: var(--frost-mono); font-size: 8.5px; letter-spacing: 0.1em; text-transform: uppercase; color: #0b6d60; }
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
.wk-brow .wk-gutter { position: absolute; left: -28px; top: 4px; display: flex; align-items: center; gap: 1px; opacity: 0; transition: opacity 120ms ease; }
.wk-brow:hover .wk-gutter, .wk-brow:focus-within .wk-gutter { opacity: 1; }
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
  .wk-panel-tree, .wk-panel-info { display: none; }
  .wk-panel-editor { border: 0; border-radius: 0; background: transparent; box-shadow: none; }
  .wk-ed-bar { padding: 6px 14px; border-bottom: 1px solid var(--frost-hair); background: rgba(255, 255, 255, 0.9); }
  .wk-ed-tool { width: 44px; height: 44px; }
  /* the head actions and the picker rows are finger targets on a phone */
  .wk-btn { min-height: 44px; }
  .wk-pick-tab { min-height: 44px; padding: 0 12px; font-size: 9px; }
  .wk-pick-x { width: 44px; height: 44px; }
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

const SEARCH_DELAY = 220;

type PickTab = "page" | "task" | "event";
type PickOption = { href: string; label: string; kind: PickTab };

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

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<string[] | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [pick, setPick] = useState<{ index: number; tab: PickTab } | null>(null);
  const [preview, setPreview] = useState<PageAttachment | null>(null);
  const [previewOpener, setPreviewOpener] = useState<HTMLElement | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<PageNode | null>(null);
  const [deleteFolderTarget, setDeleteFolderTarget] = useState<StudioFolder | null>(null);
  const [reveal, setReveal] = useState<{ id: string; at: number } | null>(null);
  const [pageMenuOpen, setPageMenuOpen] = useState(false);
  const pageMenuRef = useRef<HTMLDivElement | null>(null);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);

  const saveTimer = useRef<number | null>(null);
  const pending = useRef<{ id: string; content: PageBlock[]; title: string | null } | null>(null);
  const loadedId = useRef<string | null>(null);
  const treeTimer = useRef<number | null>(null);
  const treeLoaded = useRef(false);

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
        // never empty out). One migration: seed the three collections and map
        // every legacy section into them. Root-filed pages stay at root: the
        // backfill never runs again once folders exist.
        const sanitized = sanitizeTree((prefsBody.prefs ?? {}).wkStudio);
        treeLoaded.current = true;
        saveTree(
          sanitized.folders.length === 0
            ? backfillPageFolders(seedFolders(sanitized), list)
            : sanitized,
        );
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

  /* tree search — the same server endpoint the old shelf used */
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setResults(null);
      return;
    }
    let alive = true;
    setResults([]);
    const timer = window.setTimeout(() => {
      (async () => {
        try {
          const body = await api<{ results?: Array<{ id?: string; pageId?: string }> }>(
            `/api/user/pages/search?q=${encodeURIComponent(q)}&limit=20`,
          );
          if (!alive) return;
          setResults(
            (Array.isArray(body.results) ? body.results : [])
              .map((r) => r.pageId ?? r.id)
              .filter((id): id is string => typeof id === "string"),
          );
        } catch {
          if (alive) setResults([]);
        }
      })();
    }, SEARCH_DELAY);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [query]);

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

  const saveTree = (next: StudioTree) => {
    setTree(next);
    if (!treeLoaded.current) return;
    if (treeTimer.current) window.clearTimeout(treeTimer.current);
    treeTimer.current = window.setTimeout(() => {
      void api("/api/user/prefs", {
        method: "PATCH",
        body: JSON.stringify({ wkStudio: next }),
      }).catch(() => {
        /* view state only — a failed write must never block the editor */
      });
    }, 500);
  };

  /* ------------------------------------------------------- folder ops */

  const createFolder = (parentId: string | null, name: string) => {
    const id = uid();
    saveTree(addFolder(tree, { id, name, parentId }));
    setReveal({ id: parentId ?? id, at: Date.now() });
  };

  const renameFolderOp = (folderId: string, name: string) => {
    const next = renameFolder(tree, folderId, name);
    if (next !== tree) saveTree(next);
  };

  const moveFolderOp = (folderId: string, parentId: string | null) => {
    const next = moveFolder(tree, folderId, parentId);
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
        if (!res.ok) continue;
        const body = (await res.json()) as { attachment?: PageAttachment };
        if (body.attachment) created.push({ ...body.attachment, pageTitle: selected?.title ?? "" });
      } catch {
        /* skip this file, keep the rest */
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
      if (!res.ok) return;
      setFiles((prev) => prev.filter((f) => f.id !== att.id));
    } catch {
      /* keep the row */
    }
  };

  const openPreview = (att: PageAttachment, opener: HTMLElement | null) => {
    setPreviewOpener(opener);
    setPreview(att);
  };

  /* ------------------------------------------------------- page actions */

  const openPage = (id: string) => {
    setSelectedId(id);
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
      // File it: an explicit folder wins; otherwise land in the Research seed
      // (today's default section) when it still exists, else at root.
      const target =
        typeof folderId === "string"
          ? folderId
          : folderById(tree, seedFolderId("research"))
            ? seedFolderId("research")
            : null;
      if (target && folderById(tree, target)) {
        saveTree(setFolder(tree, page.id, target));
        setReveal({ id: target, at: Date.now() });
      }
      openPage(page.id);
      loadedId.current = null;
      window.setTimeout(() => setTitleEditing(true), 40);
    } catch {
      /* keep the module usable */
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
      if (!res.ok && res.status !== 404) return;
      const rest = pages.filter((p) => p.id !== page.id);
      setPages(rest);
      setFiles((prev) => prev.filter((f) => f.pageId !== page.id));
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
    } catch {
      /* leave the row in place */
    }
  };

  const navigateHref = (href: string) => {
    const pageId = pageIdOf(href);
    if (pageId) {
      openPage(pageId);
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
  const selectedFolder = selectedFolderId ? folderById(tree, selectedFolderId) : null;
  /* The crumb mirrors the tree: a folder name when the page sits in one,
     otherwise the root group's own label — never the legacy section. */
  const crumbLabel = selectedFolder ? folderNameOf(selectedFolder, t) : t("ws.pages");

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

      <div className="wk-grid">
        <aside className="wk-panel wk-panel-tree" aria-label={t("ws.pages")}>
          <StudioTreePanel
            pages={pages}
            tree={tree}
            selectedId={selectedId}
            query={query}
            results={results}
            onQuery={setQuery}
            onOpen={openPage}
            onNew={() => void createPage()}
            onPin={(id: string) => saveTree(togglePin(tree, id))}
            onParent={(id, parentId) => saveTree(setParent(tree, id, parentId))}
            onDelete={(id) => {
              const page = pages.find((p) => p.id === id);
              if (page) setDeleteTarget(page);
            }}
            onNewFolder={createFolder}
            onRenameFolder={renameFolderOp}
            onMoveFolder={moveFolderOp}
            onDeleteFolder={(id) => {
              const folder = folderById(tree, id);
              if (folder) setDeleteFolderTarget(folder);
            }}
            onNewPageInFolder={(folderId) => void createPage(folderId)}
            onMovePageToFolder={(pageId, folderId) => saveTree(setFolder(tree, pageId, folderId))}
            reveal={reveal}
          />
        </aside>

        <section className="wk-panel wk-panel-editor" aria-label={t("ws.editor")}>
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
                  <span>{crumbLabel.toUpperCase()}</span>
                  {parentPage ? (
                    <>
                      <span className="sep">›</span>
                      <button type="button" onClick={() => openPage(parentPage.id)}>
                        {parentPage.title || t("ws.untitled")}
                      </button>
                    </>
                  ) : null}
                  <span className="sep">›</span>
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
                        </div>
                        <BlockView
                          block={block}
                          files={pageFiles.filter(
                            (f) => block.type !== "attachment" || f.blockId === block.id,
                          )}
                          editing={editing === index}
                          onEdit={() => setEditing(index)}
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
        </section>

        <aside className="wk-panel wk-panel-info" aria-label={t("ws.pageInfo")}>
          {selected ? (
            <PageInfo
              page={selected}
              folderId={selectedFolderId}
              folders={tree.folders}
              tags={tree.tags[selected.id] ?? []}
              files={pageFiles}
              history={infoHistory}
              owner={owner}
              onFolder={(folderId) => saveTree(setFolder(tree, selected.id, folderId))}
              onTags={(tags) => saveTree(setTags(tree, selected.id, tags))}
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

      {selected ? (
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
  onTab: (tab: PickTab) => void;
  onClose: () => void;
  onPick: (option: PickOption) => void;
};

const PICK_TABS: PickTab[] = ["page", "task", "event"];

/** Link-to… — pages are already in memory; cards and events load on first open. */
function LinkPicker({ tab, pages, onTab, onClose, onPick }: LinkPickerProps) {
  const { t } = useI18n();
  const [tasks, setTasks] = useState<PickOption[]>([]);
  const [events, setEvents] = useState<PickOption[]>([]);
  const [loaded, setLoaded] = useState(false);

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

  const options: PickOption[] =
    tab === "page"
      ? pages.map((p) => ({ href: `page:${p.id}`, label: p.title || t("ws.untitled"), kind: "page" as const }))
      : tab === "task"
        ? tasks
        : events;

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
              onClick={() => onTab(option)}
            >
              {t(`ws.pick.${option}`)}
            </button>
          ))}
          <button type="button" className="wk-pick-x" onClick={onClose} aria-label={t("ws.close")}>
            ×
          </button>
        </div>
        <div className="wk-pick-body">
          {options.length === 0 ? (
            <p className="wk-pick-none">
              {tab === "page"
                ? t("ws.pick.nonePage")
                : tab === "task"
                  ? t("ws.pick.noneTask")
                  : t("ws.pick.noneEvent")}
            </p>
          ) : (
            options.map((option) => (
              <button key={option.href} type="button" className="wk-pick-row" onClick={() => onPick(option)}>
                <span className="k">{option.kind.toUpperCase()}</span>
                <span className="t">{option.label}</span>
              </button>
            ))
          )}
        </div>
      </div>
    </>
  );
}
