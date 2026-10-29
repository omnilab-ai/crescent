import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PageNode } from "../../types";
import { useI18n } from "../../i18n";
import {
  buildResults,
  buildTree,
  folderById,
  folderCounts,
  folderOf,
  isPinned,
  sectionOfSeedFolder,
  treeCounts,
  type StudioFolder,
  type StudioSection,
  type StudioTree,
  type TreeGroup,
  type TreeNode,
} from "./model";

/* ==========================================================================
   The tree panel: search, folders (create / rename / nest / move / delete),
   page rows with one nesting level, a per-row ⋯ menu.
   ========================================================================== */

export const TREE_CSS = `
.wk-tree-top { padding: 11px 11px 9px; border-bottom: 1px solid var(--frost-hair-soft); display: grid; gap: 7px; }
.wk-tree-find { display: flex; align-items: center; gap: 7px; height: 30px; padding: 0 9px; border: 1px solid var(--frost-hair); border-radius: 8px; background: #fff; color: var(--frost-ink-3); }
.wk-tree-find:focus-within { border-color: var(--frost-ice-deep); box-shadow: 0 0 0 3px var(--frost-glow); }
.wk-tree-find input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; font-size: 11.5px; color: var(--frost-ink); }
.wk-tree-find input::placeholder { color: var(--frost-ink-3); }
.wk-tree-btns { display: flex; gap: 7px; }
.wk-tree-btns .wk-tree-new { flex: 1; min-width: 0; height: 32px; display: flex; align-items: center; justify-content: center; gap: 5px; border: 0; border-radius: 8px; font-size: 11.5px; font-weight: 600; color: #fff; background: linear-gradient(180deg, #0ea5e9, #0284c7); box-shadow: var(--frost-glow); cursor: pointer; }
.wk-tree-btns .wk-tree-new:hover { filter: brightness(1.04); }
.wk-tree-btns .wk-btn { height: 32px; flex: none; }
.wk-tree-body { flex: 1; min-height: 0; overflow: auto; padding: 6px 8px 10px; }
.wk-tree-body::-webkit-scrollbar { width: 0; }
.wk-tree-sec { padding: 10px 9px 4px; font-family: var(--frost-mono); font-size: 8.5px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--frost-ink-3); }
.wk-tree-row { position: relative; display: flex; align-items: center; gap: 2px; height: 29px; padding: 0 4px 0 7px; border-radius: 6px; color: var(--frost-ink-2); }
.wk-tree-row:hover { background: rgba(15, 23, 42, 0.045); }
.wk-tree-row.on { background: #fff; color: var(--frost-ink); font-weight: 540; box-shadow: 0 0 0 1px var(--frost-hair); }
.wk-tree-open { flex: 1; min-width: 0; display: flex; align-items: center; gap: 7px; height: 100%; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.wk-tree-row .wk-tree-ic { width: 14px; height: 14px; flex: none; opacity: 0.66; display: grid; place-items: center; font-size: 12px; line-height: 1; }
.wk-tree-row .wk-tree-ic svg { width: 14px; height: 14px; }
.wk-tree-row .wk-tree-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.wk-tree-row.nest { margin-left: 16px; }
.wk-tree-row.nest::before { content: ""; position: absolute; left: -9px; top: 0; bottom: 0; width: 1px; background: var(--frost-hair-soft); }
.wk-tree-dots { margin-left: auto; flex: none; width: 20px; height: 20px; display: grid; place-items: center; border: 0; border-radius: 5px; background: transparent; color: var(--frost-ink-3); font-size: 13px; line-height: 1; opacity: 0; cursor: pointer; padding: 0; }
.wk-tree-row:hover .wk-tree-dots, .wk-tree-row.on .wk-tree-dots, .wk-tree-folder:hover .wk-tree-dots, .wk-tree-folder:focus-within .wk-tree-dots, .wk-tree-dots:focus-visible { opacity: 1; }
.wk-tree-dots:hover { background: rgba(15, 23, 42, 0.07); color: var(--frost-ink); }

/* folder rows — ▸/▾ · icon · name · count · ⋯ */
.wk-tree-folder { position: relative; display: flex; align-items: center; gap: 2px; height: 30px; padding: 0 4px 0 3px; border-radius: 6px; color: var(--frost-ink); }
.wk-tree-folder:hover { background: rgba(15, 23, 42, 0.045); }
.wk-tree-chev { flex: none; width: 18px; height: 18px; padding: 0; display: grid; place-items: center; border: 0; border-radius: 4px; background: transparent; color: var(--frost-ink-3); font-size: 9px; line-height: 1; cursor: pointer; }
.wk-tree-chev:hover { background: rgba(15, 23, 42, 0.07); color: var(--frost-ink); }
.wk-tree-folder-main { flex: 1; min-width: 0; height: 100%; display: flex; align-items: center; gap: 7px; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.wk-tree-folder-main .wk-tree-ic { width: 14px; height: 14px; flex: none; opacity: 0.72; display: grid; place-items: center; }
.wk-tree-folder-main .wk-tree-ic svg { width: 14px; height: 14px; }
.wk-tree-folder-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; font-family: var(--frost-mono); font-size: 9.5px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--frost-ink); }
.wk-tree-folder-n { flex: none; padding-right: 4px; font-family: var(--frost-mono); font-size: 9px; color: var(--frost-ink-3); font-variant-numeric: tabular-nums; }
.wk-tree-folder.nest { margin-left: 15px; }
.wk-tree-folder.nest::before { content: ""; position: absolute; left: -8px; top: 0; bottom: 0; width: 1px; background: var(--frost-hair-soft); }
.wk-tree-empty { padding: 5px 9px 7px 26px; font-size: 11.3px; color: var(--frost-ink-3); }

/* inline create/rename row — one field, never a modal */
.wk-tree-make { display: grid; gap: 6px; margin: 4px 2px 8px; padding: 8px; border: 1px solid var(--frost-ice-deep); border-radius: 9px; background: #fff; box-shadow: 0 0 0 3px var(--frost-glow); }
.wk-tree-make input { height: 30px; padding: 0 9px; border: 1px solid var(--frost-hair); border-radius: 7px; font-size: 12px; outline: none; color: var(--frost-ink); background: #fff; }
.wk-tree-make input:focus { border-color: var(--frost-ice-deep); }
.wk-tree-make-btns { display: flex; gap: 6px; justify-content: flex-end; }
.wk-tree-make-btns .wk-btn { height: 28px; font-size: 11.5px; }

.wk-tree-foot { padding: 9px 12px; border-top: 1px solid var(--frost-hair-soft); font-family: var(--frost-mono); font-size: 8px; letter-spacing: 0.06em; color: var(--frost-ink-3); }
.wk-tree-note { padding: 10px 9px; font-size: 11.6px; color: var(--frost-ink-3); }
.wk-tree-blank { display: grid; gap: 4px; justify-items: center; padding: 28px 14px; text-align: center; }
.wk-tree-blank b { font-size: 12.4px; font-weight: 540; color: var(--frost-ink-2); }
.wk-tree-blank span { font-size: 11.4px; color: var(--frost-ink-3); }

/* row menu — fixed in a portal so the scrolling tree cannot clip it */
.wk-tree-menu { position: fixed; z-index: 80; min-width: 186px; max-height: 60vh; overflow: auto; padding: 5px; border: 1px solid var(--frost-hair); border-radius: 10px; background: #fff; box-shadow: 0 24px 44px -28px rgba(15, 23, 42, 0.45); display: grid; gap: 1px; }
.wk-tree-menu button { display: flex; align-items: center; gap: 6px; width: 100%; padding: 7px 8px; border: 0; border-radius: 6px; background: transparent; font-size: 11.8px; color: var(--frost-ink-2); text-align: left; cursor: pointer; }
.wk-tree-menu button:hover { background: var(--frost-ice-wash); color: var(--frost-ink); }
.wk-tree-menu button:disabled { opacity: 0.4; cursor: default; }
.wk-tree-menu button.danger { color: #b91c1c; }
.wk-tree-menu .wk-tree-menu-sep { height: 1px; margin: 4px 2px; background: var(--frost-hair-soft); }
.wk-tree-menu .wk-tree-menu-lbl { padding: 6px 8px 3px; font-family: var(--frost-mono); font-size: 7.5px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--frost-ink-3); }

@media (max-width: 900px) {
  .wk-tree-dots { width: 34px; height: 34px; opacity: 1; }
}
`;

type Props = {
  pages: PageNode[];
  tree: StudioTree;
  selectedId: string | null;
  query: string;
  /** Server hits for the current query; null while a query is still resolving. */
  results: string[] | null;
  onQuery: (q: string) => void;
  onOpen: (pageId: string) => void;
  onNew: () => void;
  onPin: (pageId: string, pinned: boolean) => void;
  onParent: (pageId: string, parentId: string | null) => void;
  onDelete: (pageId: string) => void;
  onNewFolder: (parentId: string | null, name: string) => void;
  onRenameFolder: (folderId: string, name: string) => void;
  onMoveFolder: (folderId: string, parentId: string | null) => void;
  onDeleteFolder: (folderId: string) => void;
  onNewPageInFolder: (folderId: string) => void;
  onMovePageToFolder: (pageId: string, folderId: string | null) => void;
  /** External "you just filed a page here" signal — un-collapses that folder. */
  reveal: { id: string; at: number } | null;
};

function SectionIcon({ section, depth }: { section: StudioSection; depth: number }) {
  if (depth > 0) {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <path d="M9 6h9M9 12h9M9 18h6" />
      </svg>
    );
  }
  if (section === "datasets") {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="2" />
        <path d="M3 10h18M9 10v10" />
      </svg>
    );
  }
  if (section === "archive") {
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
        <path d="M4 7h16v13H4z" />
        <path d="M4 7l2-3h12l2 3" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M6 3h8l4 4v14H6z" />
      <path d="M14 3v4h4" />
    </svg>
  );
}

function FolderGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  );
}

type Creating =
  | { mode: "new" }
  | { mode: "sub"; parentId: string }
  | { mode: "rename"; folderId: string };

/** The one-field create/rename row: Enter commits, Esc cancels, no modal. */
function FolderMake({
  initial,
  commitLabel,
  onCancel,
  onSubmit,
}: {
  initial: string;
  commitLabel: string;
  onCancel: () => void;
  onSubmit: (name: string) => void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(initial);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  const submitRef = useRef(onSubmit);
  submitRef.current = onSubmit;

  const submit = () => submitRef.current(draft.trim());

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
      <div className="wk-tree-make-btns">
        <button
          type="button"
          className="wk-btn"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => cancelRef.current()}
        >
          {t("common.cancel")}
        </button>
        <button
          type="button"
          className="wk-btn primary"
          onMouseDown={(e) => e.preventDefault()}
          onClick={submit}
        >
          {commitLabel}
        </button>
      </div>
    </div>
  );
}

type MenuState = {
  kind: "page" | "folder";
  id: string;
  /** Folder menus: which body the panel shows. */
  mode: "actions" | "move";
  top: number;
  left: number;
  /** Anchor box kept so switching mode can re-place the panel. */
  anchor: { top: number; bottom: number; right: number };
};

export function StudioTree({
  pages,
  tree,
  selectedId,
  query,
  results,
  onQuery,
  onOpen,
  onNew,
  onPin,
  onParent,
  onDelete,
  onNewFolder,
  onRenameFolder,
  onMoveFolder,
  onDeleteFolder,
  onNewPageInFolder,
  onMovePageToFolder,
  reveal,
}: Props) {
  const { t } = useI18n();
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [creating, setCreating] = useState<Creating | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) return;
      setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  useEffect(() => {
    if (!reveal) return;
    setCollapsed((prev) => {
      if (!prev.has(reveal.id)) return prev;
      const next = new Set(prev);
      next.delete(reveal.id);
      return next;
    });
  }, [reveal]);

  const trimmed = query.trim();
  const groups: TreeGroup[] = trimmed
    ? results
      ? buildResults(pages, results, t)
      : []
    : buildTree(pages, tree, t);
  const counts = treeCounts(pages, tree);

  /** Anchored under the row; flips up when it would leave the viewport. */
  const placeMenu = (anchor: { top: number; bottom: number; right: number }, height: number) => {
    const width = 196;
    const left = Math.min(anchor.right - width + 8, window.innerWidth - width - 8);
    const top =
      anchor.bottom + 4 + height > window.innerHeight
        ? Math.max(8, anchor.top - height)
        : anchor.bottom + 4;
    return { top, left: Math.max(8, left) };
  };

  const openPageMenu = (pageId: string, el: HTMLElement) => {
    const box = el.getBoundingClientRect();
    const anchor = { top: box.top, bottom: box.bottom, right: box.right };
    // pin + move-to folders + nest list + delete, generously estimated.
    const height = 150 + Math.min(tree.folders.length, 8) * 30 + Math.min(pages.length, 7) * 30;
    const at = placeMenu(anchor, height);
    setMenu({ kind: "page", id: pageId, mode: "actions", ...at, anchor });
  };

  const openFolderMenu = (folderId: string, el: HTMLElement) => {
    const box = el.getBoundingClientRect();
    const anchor = { top: box.top, bottom: box.bottom, right: box.right };
    const smart = folderId === "sec:archive";
    const height = smart ? 92 : 208;
    const at = placeMenu(anchor, height);
    setMenu({ kind: "folder", id: folderId, mode: "actions", ...at, anchor });
  };

  const switchMode = (mode: "actions" | "move") => {
    setMenu((prev) => {
      if (!prev) return prev;
      const folder = prev.kind === "folder" ? folderById(tree, prev.id) : null;
      const targets = prev.kind === "folder" ? moveTargets(prev.id) : [];
      const height = mode === "move" ? 40 + (targets.length + 1) * 30 : folder?.id === "sec:archive" ? 92 : 208;
      return { ...prev, mode, ...placeMenu(prev.anchor, height) };
    });
  };

  const menuPage = menu && menu.kind === "page" ? pages.find((p) => p.id === menu.id) ?? null : null;
  const menuFolder = menu && menu.kind === "folder" ? folderById(tree, menu.id) : null;

  const toggleFolder = (folderId: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });

  const openCreating = (next: Creating) => {
    // The row only makes sense where its folder is visible.
    const revealId = next.mode === "sub" ? next.parentId : next.mode === "rename" ? next.folderId : null;
    if (revealId) setCollapsed((prev) => (prev.has(revealId) ? new Set([...prev].filter((x) => x !== revealId)) : prev));
    setCreating(next);
  };

  const descendantsOf = (id: string): Set<string> => {
    const out = new Set<string>();
    let grew = true;
    while (grew) {
      grew = false;
      for (const f of tree.folders) {
        if (f.parentId && (f.parentId === id || out.has(f.parentId)) && !out.has(f.id)) {
          out.add(f.id);
          grew = true;
        }
      }
    }
    return out;
  };

  /** Every folder except self and descendants — safe move targets, shallow first. */
  const moveTargets = (id: string): StudioFolder[] => {
    const banned = descendantsOf(id);
    banned.add(id);
    const depthOf = (f: StudioFolder): number => {
      let depth = 0;
      let cursor = f.parentId;
      const seen = new Set<string>();
      while (cursor && !banned.has(cursor) && !seen.has(cursor)) {
        seen.add(cursor);
        depth += 1;
        cursor = tree.folders.find((x) => x.id === cursor)?.parentId ?? null;
      }
      return depth;
    };
    return tree.folders
      .filter((f) => !banned.has(f.id))
      .map((f) => ({ f, depth: depthOf(f) }))
      .sort((a, b) => a.depth - b.depth)
      .map((x) => x.f);
  };

  const renderRow = (node: TreeNode) => {
    const { page, depth } = node;
    const pageFolderId = folderOf(tree, page.id);
    const section = (pageFolderId ? sectionOfSeedFolder(pageFolderId) : null) ?? "research";
    return (
      /* Row is a div so the ⋯ control stays a real button — a button inside a
         button is invalid and swallows the nested click in some browsers. */
      <div
        key={page.id}
        className={`wk-tree-row${depth > 0 ? " nest" : ""}${page.id === selectedId ? " on" : ""}`}
      >
        <button type="button" className="wk-tree-open" onClick={() => onOpen(page.id)}>
          <span className="wk-tree-ic">
            {page.icon ? page.icon : <SectionIcon section={section} depth={depth} />}
          </span>
          <span className="wk-tree-title" title={page.title || t("ws.untitled")}>
            {page.title || t("ws.untitled")}
          </span>
        </button>
        <button
          type="button"
          className="wk-tree-dots"
          aria-label={t("ws.actionsFor", { title: page.title || t("ws.untitled") })}
          aria-haspopup="menu"
          onClick={(e) => openPageMenu(page.id, e.currentTarget)}
        >
          ⋯
        </button>
      </div>
    );
  };

  const renderGroup = (group: TreeGroup, depth: number): JSX.Element => {
    if (group.kind === "folder" && group.folderId) {
      const folderId = group.folderId;
      const folder = folderById(tree, folderId);
      if (!folder) return <div key={group.key} />;
      const isCollapsed = collapsed.has(folderId);
      const smart = folderId === "sec:archive"; // Archive: no rename/move/delete
      const makeHere =
        creating &&
        ((creating.mode === "sub" && creating.parentId === folderId) ||
          (creating.mode === "rename" && creating.folderId === folderId))
          ? creating
          : null;
      return (
        <div key={group.key}>
          <div className={`wk-tree-folder${depth > 0 ? " nest" : ""}`}>
            <button
              type="button"
              className="wk-tree-chev"
              aria-expanded={!isCollapsed}
              aria-label={group.label}
              onClick={() => toggleFolder(folderId)}
            >
              {isCollapsed ? "▸" : "▾"}
            </button>
            <button type="button" className="wk-tree-folder-main" onClick={() => toggleFolder(folderId)}>
              <span className="wk-tree-ic">
                <FolderGlyph />
              </span>
              <span className="wk-tree-folder-name" title={group.label}>
                {group.label}
              </span>
            </button>
            <span className="wk-tree-folder-n">{folderCounts(pages, tree, folderId)}</span>
            {smart ? null : (
              <button
                type="button"
                className="wk-tree-dots"
                aria-label={t("ws.actionsFor", { title: group.label })}
                aria-haspopup="menu"
                onClick={(e) => openFolderMenu(folderId, e.currentTarget)}
              >
                ⋯
              </button>
            )}
          </div>
          {makeHere ? (
            <FolderMake
              initial={makeHere.mode === "rename" ? folder.name || group.label : ""}
              commitLabel={makeHere.mode === "rename" ? t("common.save") : t("ws.create")}
              onCancel={() => setCreating(null)}
              onSubmit={(name) => {
                if (makeHere.mode === "rename") onRenameFolder(folderId, name);
                else if (name) onNewFolder(folderId, name);
                setCreating(null);
              }}
            />
          ) : null}
          {isCollapsed ? null : (
            <>
              {group.rows.length === 0 && group.children.length === 0 ? (
                <div className="wk-tree-empty">{t("ws.folderEmpty")}</div>
              ) : null}
              {group.rows.map(renderRow)}
              {group.children.map((child) => renderGroup(child, depth + 1))}
            </>
          )}
        </div>
      );
    }
    /* Pinned, root "Pages" and search results stay plain section labels. */
    return (
      <div key={group.key}>
        <div className="wk-tree-sec">{group.label}</div>
        {group.rows.map(renderRow)}
      </div>
    );
  };

  const makeTop =
    creating && creating.mode === "new" ? (
      <FolderMake
        initial=""
        commitLabel={t("ws.create")}
        onCancel={() => setCreating(null)}
        onSubmit={(name) => {
          if (name) onNewFolder(null, name);
          setCreating(null);
        }}
      />
    ) : null;

  /* ---------------------------------------------------------------- menus */

  let menuBody: JSX.Element | null = null;

  if (menu && menuPage) {
    const current = folderOf(tree, menuPage.id);
    menuBody = (
      <>
        <button
          type="button"
          role="menuitem"
          onClick={() => {
            onPin(menuPage.id, !isPinned(tree, menuPage.id));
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
            onMovePageToFolder(menuPage.id, null);
            setMenu(null);
          }}
        >
          {current === null ? "✓ " : ""}
          {t("ws.topLevel")}
        </button>
        {moveTargets("__all__").map((f) => (
          <button
            key={f.id}
            type="button"
            role="menuitem"
            onClick={() => {
              onMovePageToFolder(menuPage.id, f.id);
              setMenu(null);
            }}
          >
            {current === f.id ? "✓ " : ""}
            <span>{folderNameLabel(f)}</span>
          </button>
        ))}
        <div className="wk-tree-menu-sep" />
        <div className="wk-tree-menu-lbl">{t("ws.nestUnder")}</div>
        {tree.parent[menuPage.id] ? (
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onParent(menuPage.id, null);
              setMenu(null);
            }}
          >
            {t("ws.topLevel")}
          </button>
        ) : null}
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
                onParent(menuPage.id, p.id);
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
            onDelete(menuPage.id);
          }}
        >
          {t("ws.deletePage")}
        </button>
      </>
    );
  } else if (menu && menuFolder) {
    const smart = menuFolder.id === "sec:archive";
    if (menu.mode === "actions") {
      menuBody = (
        <>
          {smart ? null : (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenu(null);
                openCreating({ mode: "rename", folderId: menuFolder.id });
              }}
            >
              {t("ws.renameFolder")}
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenu(null);
              onNewPageInFolder(menuFolder.id);
            }}
          >
            {t("ws.newPageInFolder")}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenu(null);
              openCreating({ mode: "sub", parentId: menuFolder.id });
            }}
          >
            {t("ws.newSubfolder")}
          </button>
          {smart ? null : (
            <>
              <button type="button" role="menuitem" onClick={() => switchMode("move")}>
                {t("ws.moveFolderTo")}
              </button>
              <div className="wk-tree-menu-sep" />
              <button
                type="button"
                role="menuitem"
                className="danger"
                onClick={() => {
                  setMenu(null);
                  onDeleteFolder(menuFolder.id);
                }}
              >
                {t("ws.deleteFolder")}
              </button>
            </>
          )}
        </>
      );
    } else {
      const parent = menuFolder.parentId;
      menuBody = (
        <>
          <div className="wk-tree-menu-lbl">{t("ws.moveFolderTo")}</div>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onMoveFolder(menuFolder.id, null);
              setMenu(null);
            }}
          >
            {parent === null ? "✓ " : ""}
            {t("ws.topLevel")}
          </button>
          {moveTargets(menuFolder.id).map((f) => {
            let depth = 0;
            let cursor = f.parentId;
            const seen = new Set<string>();
            while (cursor && !seen.has(cursor)) {
              seen.add(cursor);
              depth += 1;
              cursor = tree.folders.find((x) => x.id === cursor)?.parentId ?? null;
            }
            return (
              <button
                key={f.id}
                type="button"
                role="menuitem"
                onClick={() => {
                  onMoveFolder(menuFolder.id, f.id);
                  setMenu(null);
                }}
              >
                {parent === f.id ? "✓ " : ""}
                <span style={{ paddingLeft: depth * 9 }}>{folderNameLabel(f)}</span>
              </button>
            );
          })}
        </>
      );
    }
  }

  function folderNameLabel(f: StudioFolder): string {
    const named = f.name.trim();
    if (named) return named;
    if (f.id === "sec:research") return t("ws.sections.research");
    if (f.id === "sec:datasets") return t("ws.sections.datasets");
    if (f.id === "sec:archive") return t("ws.sections.archive");
    return t("ws.untitled");
  }

  const pagesSeg =
    counts.pages === 1 ? t("ws.countPagesOne") : t("ws.countPages", { count: counts.pages });
  const foldersSeg =
    counts.folders === 1 ? t("ws.countFoldersOne") : t("ws.countFolders", { count: counts.folders });
  const pinnedSeg = t("ws.countPinned", { count: counts.pinned });

  return (
    <>
      <div className="wk-tree-top">
        <div className="wk-tree-find">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="m16.5 16.5 4 4" strokeLinecap="round" />
          </svg>
          <input
            type="search"
            value={query}
            placeholder={t("ws.findPage")}
            aria-label={t("ws.findPage")}
            onChange={(e) => onQuery(e.target.value)}
          />
        </div>
        <div className="wk-tree-btns">
          <button type="button" className="wk-tree-new" onClick={onNew}>
            <span aria-hidden="true">＋</span> {t("ws.newPage")}
          </button>
          <button
            type="button"
            className="wk-btn"
            onClick={() => {
              setMenu(null);
              setCreating({ mode: "new" });
            }}
          >
            <span aria-hidden="true">＋</span> {t("ws.newFolder")}
          </button>
        </div>
      </div>

      <div className="wk-tree-body">
        {makeTop}
        {pages.length === 0 ? (
          <div className="wk-tree-blank">
            <b>{t("ws.noPages")}</b>
            <span>{t("ws.noPagesHint")}</span>
          </div>
        ) : trimmed && groups.length === 0 ? (
          <p className="wk-tree-note">{t("ws.noMatch", { q: trimmed })}</p>
        ) : (
          groups.map((group) => renderGroup(group, 0))
        )}
      </div>

      <div className="wk-tree-foot">
        {pagesSeg} · {foldersSeg} · {pinnedSeg}
      </div>

      {menu && menuBody
        ? createPortal(
            <div
              ref={menuRef}
              className="wk-tree-menu"
              style={{ top: menu.top, left: menu.left }}
              role="menu"
            >
              {menuBody}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
