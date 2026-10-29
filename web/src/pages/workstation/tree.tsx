import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PageNode } from "../../types";
import { useI18n } from "../../i18n";
import {
  SECTION_ORDER,
  buildResults,
  buildTree,
  isPinned,
  sectionLabel,
  sectionOf,
  treeCounts,
  type StudioSection,
  type StudioTree,
  type TreeNode,
} from "./model";

/* ==========================================================================
   The tree panel: search, groups, one nesting level, a per-row ⋯ menu.
   ========================================================================== */

export const TREE_CSS = `
.wk-tree-top { padding: 11px 11px 9px; border-bottom: 1px solid var(--frost-hair-soft); display: grid; gap: 7px; }
.wk-tree-find { display: flex; align-items: center; gap: 7px; height: 30px; padding: 0 9px; border: 1px solid var(--frost-hair); border-radius: 8px; background: #fff; color: var(--frost-ink-3); }
.wk-tree-find:focus-within { border-color: var(--frost-ice-deep); box-shadow: 0 0 0 3px var(--frost-glow); }
.wk-tree-find input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; font-size: 11.5px; color: var(--frost-ink); }
.wk-tree-find input::placeholder { color: var(--frost-ink-3); }
.wk-tree-new { width: 100%; height: 32px; display: flex; align-items: center; justify-content: center; gap: 5px; border: 0; border-radius: 8px; font-size: 11.5px; font-weight: 600; color: #fff; background: linear-gradient(180deg, #0ea5e9, #0284c7); box-shadow: var(--frost-glow); cursor: pointer; }
.wk-tree-new:hover { filter: brightness(1.04); }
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
.wk-tree-dots { margin-left: auto; flex: none; width: 20px; height: 20px; display: grid; place-items: center; border: 0; border-radius: 5px; background: transparent; color: var(--frost-ink-3); font-size: 13px; line-height: 1; opacity: 0; cursor: pointer; }
.wk-tree-row:hover .wk-tree-dots, .wk-tree-row.on .wk-tree-dots, .wk-tree-dots:focus-visible { opacity: 1; }
.wk-tree-dots:hover { background: rgba(15, 23, 42, 0.07); color: var(--frost-ink); }
.wk-tree-foot { padding: 9px 12px; border-top: 1px solid var(--frost-hair-soft); font-family: var(--frost-mono); font-size: 8px; letter-spacing: 0.06em; color: var(--frost-ink-3); }
.wk-tree-note { padding: 10px 9px; font-size: 11.6px; color: var(--frost-ink-3); }
.wk-tree-blank { display: grid; gap: 4px; justify-items: center; padding: 28px 14px; text-align: center; }
.wk-tree-blank b { font-size: 12.4px; font-weight: 540; color: var(--frost-ink-2); }
.wk-tree-blank span { font-size: 11.4px; color: var(--frost-ink-3); }

/* row menu — fixed in a portal so the scrolling tree cannot clip it */
.wk-tree-menu { position: fixed; z-index: 80; min-width: 178px; padding: 5px; border: 1px solid var(--frost-hair); border-radius: 10px; background: #fff; box-shadow: 0 24px 44px -28px rgba(15, 23, 42, 0.45); display: grid; gap: 1px; }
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
  onSection: (pageId: string, section: StudioSection) => void;
  onParent: (pageId: string, parentId: string | null) => void;
  onDelete: (pageId: string) => void;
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
  onSection,
  onParent,
  onDelete,
}: Props) {
  const { t } = useI18n();
  const [menu, setMenu] = useState<{ pageId: string; top: number; left: number } | null>(null);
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

  const trimmed = query.trim();
  const groups = trimmed
    ? results
      ? buildResults(pages, results, t)
      : []
    : buildTree(pages, tree, t);
  const counts = treeCounts(pages, tree);

  const openMenu = (pageId: string, el: HTMLElement) => {
    const box = el.getBoundingClientRect();
    const width = 186;
    // Keep the menu on screen when the row sits near the right edge.
    const left = Math.min(box.right - width + 8, window.innerWidth - width - 8);
    const height = 230;
    const top = box.bottom + 4 + height > window.innerHeight ? Math.max(8, box.top - height) : box.bottom + 4;
    setMenu({ pageId, top, left: Math.max(8, left) });
  };

  const menuPage = menu ? pages.find((p) => p.id === menu.pageId) ?? null : null;

  const renderRow = (node: TreeNode) => {
    const { page, depth } = node;
    const section = sectionOf(tree, page.id);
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
          onClick={(e) => openMenu(page.id, e.currentTarget)}
        >
          ⋯
        </button>
      </div>
    );
  };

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
        <button type="button" className="wk-tree-new" onClick={onNew}>
          <span aria-hidden="true">＋</span> {t("ws.newPage")}
        </button>
      </div>

      <div className="wk-tree-body">
        {pages.length === 0 ? (
          <div className="wk-tree-blank">
            <b>{t("ws.noPages")}</b>
            <span>{t("ws.noPagesHint")}</span>
          </div>
        ) : trimmed && groups.length === 0 ? (
          <p className="wk-tree-note">{t("ws.noMatch", { q: trimmed })}</p>
        ) : (
          groups.map((group) => (
            <div key={group.key}>
              <div className="wk-tree-sec">{group.label}</div>
              {group.rows.map(renderRow)}
            </div>
          ))
        )}
      </div>

      <div className="wk-tree-foot">
        {counts.pages === 1
          ? t("ws.pageCountOne", { pinned: counts.pinned })
          : t("ws.pageCount", { count: counts.pages, pinned: counts.pinned })}
      </div>

      {menu && menuPage
        ? createPortal(
            <div ref={menuRef} className="wk-tree-menu" style={{ top: menu.top, left: menu.left }} role="menu">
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
              {SECTION_ORDER.filter((s) => s !== sectionOf(tree, menuPage.id)).map((s) => (
                <button
                  key={s}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onSection(menuPage.id, s);
                    setMenu(null);
                  }}
                >
                  {sectionLabel(s, t)}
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
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
