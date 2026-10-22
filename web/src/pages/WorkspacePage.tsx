import { useEffect, useMemo, useRef, useState } from "react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import {
  buildTree,
  countDescendants,
  flattenTree,
  useTree,
  type PageBlock,
  type PageNode,
  type TreeEntry,
} from "../components/PageTree";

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
  margin-left: auto;
  flex: none;
  font-family: var(--frost-mono);
  font-size: 9.5px;
  letter-spacing: 0.08em;
  color: var(--frost-ink-3);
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
  display: grid;
  grid-template-columns: 14px 18px minmax(0, 1fr);
  column-gap: 8px;
  align-items: start;
  padding: 5px 10px;
  border: 1px solid transparent;
  border-radius: 10px;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.fc-ws-block:hover {
  border-color: var(--frost-hair-strong);
  background: rgba(255, 255, 255, 0.72);
}

/* cyan drag-handle affordance (affordance only — blocks are not draggable) */
.fc-ws-handle {
  flex: none;
  height: 18px;
  margin-top: 6px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: var(--frost-mono);
  font-size: 11px;
  line-height: 1;
  letter-spacing: -0.5px;
  color: var(--frost-hair-strong);
  opacity: 0;
  transition: opacity 0.14s ease, color 0.14s ease;
  user-select: none;
}
.fc-ws-block:hover .fc-ws-handle { opacity: 1; color: var(--frost-ice); }

.fc-ws-gutter {
  flex: none;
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

/* ---------- phones: the rail folds above the sheet ---------- */

.fc-ws-drawer-btn { display: none; }

@media (max-width: 760px) {
  .fc-ws-body { grid-template-columns: minmax(0, 1fr); }
  .fc-ws-drawer-btn { display: inline-flex; }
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
`

/* ------------------------------------------------------------- block model */

const BLOCK_LABELS: Record<PageBlock["type"], string> = {
  paragraph: "Text",
  heading: "Heading",
  todo: "To-do",
  bullet: "Bullet",
  divider: "Divider",
};

const isListType = (t: PageBlock["type"]) => t === "bullet" || t === "todo";

function normalizeContent(raw: unknown): PageBlock[] {
  if (!Array.isArray(raw)) return [{ type: "paragraph", text: "" }];
  const blocks: PageBlock[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const b = item as Record<string, unknown>;
    if (b.type === "divider") blocks.push({ type: "divider" });
    else if (
      b.type === "paragraph" || b.type === "heading" || b.type === "todo" || b.type === "bullet"
    ) {
      const text = typeof b.text === "string" ? b.text : "";
      blocks.push(
        b.type === "todo"
          ? { type: "todo", text, checked: b.checked === true }
          : { type: b.type, text },
      );
    }
  }
  return blocks.length ? blocks : [{ type: "paragraph", text: "" }];
}

function setText(block: PageBlock, text: string): PageBlock {
  if (block.type === "divider") return { type: "paragraph", text };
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

  // pending autosave, held in refs so switching pages / unmount can flush it
  const saveTimerRef = useRef<number | null>(null);
  const savePageRef = useRef<string | null>(null);
  const saveBlocksRef = useRef<PageBlock[] | null>(null);

  // the title field and the page menu own their own refs
  const titleRef = useRef<HTMLInputElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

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
        setSelectedId(flat.length ? flat[0].id : null);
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
  const addPage = async (parentId?: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const siblings = pages.filter((p) => (p.parentId ?? null) === (parentId ?? null));
      const position = siblings.reduce((max, p) => Math.max(max, p.position), -1) + 1;
      const res = await fetch("/api/user/pages", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parentId, title: "Untitled", position }),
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
      setDrawerOpen(false);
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
          setSelectedId(remaining.length ? remaining[0].id : null);
        }
      }
    } catch {
      setLoadError("Could not delete the page. Try again.");
      window.setTimeout(() => setLoadError(null), 4000);
    }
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
      // only a plain-text caret at position 0 with an empty block, and a
      // previous text block to join into, merges back up
      const cur = prev[index];
      if (prev.length === 1 || index === 0) return prev;
      if (cur.type !== "paragraph") return prev;
      if (!el) return prev;
      if (el.selectionStart !== 0 || el.selectionEnd !== 0 || cur.text !== "") return prev;
      const prevBlock = prev[index - 1];
      if (prevBlock.type === "divider") return prev;
      const merged: PageBlock =
        prevBlock.type === "todo"
          ? { type: "todo", text: prevBlock.text, checked: prevBlock.checked }
          : { type: prevBlock.type, text: prevBlock.text };
      const blocks = prev.slice();
      blocks.splice(index - 1, 2, merged);
      setFocusAt((prevF) => ({ seq: prevF.seq + 1, index: index - 1 }));
      scheduleSave(blocks);
      return blocks;
    });
  };

  const setBlockType = (index: number, type: PageBlock["type"]) => {
    setContentDraft((prev) => {
      if (!prev) return prev;
      const blocks = prev.slice();
      if (type === "divider") blocks[index] = { type: "divider" };
      else if (type === "todo") blocks[index] = { type: "todo", text: "", checked: false };
      else blocks[index] = { type, text: "" };
      setFocusAt((prevF) => ({ seq: prevF.seq + 1, index }));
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

  const addBlockOfType = (type: PageBlock["type"]) => {
    setContentDraft((prev) => {
      const base = prev ?? normalizeContent(null);
      const blocks = base.slice();
      const spawn: PageBlock =
        type === "todo" ? { type: "todo", text: "", checked: false } : { type, text: "" };
      blocks.push(spawn);
      setFocusAt((prevF) => ({ seq: prevF.seq + 1, index: blocks.length - 1 }));
      scheduleSave(blocks);
      return blocks;
    });
  };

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
                    if (selected) void addPage(selected.id);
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

          <div className="fc-ws-rail-scroll" role="tree">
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
                  onToggle={(id) => toggleNode(id, setOpen)}
                  onSelect={(id) => {
                    setSelectedId(id);
                    setDrawerOpen(false);
                  }}
                  onAddChild={(pid) => void addPage(pid)}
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
                  {contentDraft.map((block, index) => (
                    <BlockRow
                      key={index}
                      block={block}
                      index={index}
                      count={contentDraft.length}
                      focusAt={focusAt}
                      onChange={changeBlock}
                      onEnter={enterBlock}
                      onBackEmpty={backOnEmpty}
                      onToggleType={setBlockType}
                      onRemove={removeBlock}
                      onAddAfter={addParagraphAfter}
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
  onToggle: (id: string) => void;
  onSelect: (id: string) => void;
  onAddChild: (parentId: string) => void;
  onStartRename: (id: string) => void;
  onRenameCommit: (page: PageNode, draft: string) => void;
  onAskDelete: (entry: TreeEntry) => void;
  setOpen?: React.Dispatch<React.SetStateAction<Set<string>>>;
}) {
  const { entry, depth, selectedId, open, renaming } = props;
  const { page, children } = entry;
  const hasKids = children.length > 0;
  const expanded = open.has(page.id);
  const editing = renaming === page.id;
  const [draft, setDraft] = useState(page.title);

  useEffect(() => {
    if (editing) setDraft(page.title);
  }, [editing, page.title]);

  return (
    <>
      <div
        className={`fc-ws-row${selectedId === page.id ? " is-active" : ""}`}
        style={{ paddingLeft: 10 + depth * 15 }}
        role="treeitem"
        aria-selected={selectedId === page.id || undefined}
        aria-expanded={hasKids ? expanded : undefined}
      >
        {hasKids ? (
          <button
            type="button"
            className="fc-ws-caret"
            aria-label={expanded ? `Collapse ${page.title}` : `Expand ${page.title}`}
            onClick={() => props.onToggle(page.id)}
          >
            <span style={{ display: "inline-block", transform: expanded ? "rotate(90deg)" : "none" }}>
              {"\u25B8"}
            </span>
          </button>
        ) : (
          <span className="fc-ws-caret-ph" />
        )}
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
          <>
            <button
              type="button"
              className="fc-ws-row-btn"
              title={`Add sub-page under ${page.title || "Untitled"}`}
              onClick={() => {
                if (hasKids && !expanded) props.onToggle(page.id);
                props.onAddChild(page.id);
              }}
            >
              +
            </button>
            <button
              type="button"
              className="fc-ws-row-btn"
              title={`Rename ${page.title || "Untitled"}`}
              onClick={() => props.onStartRename(page.id)}
            >
              {"\u270E"}
            </button>
            <button
              type="button"
              className="fc-ws-row-btn is-danger"
              title={`Delete ${page.title || "Untitled"}`}
              onClick={() => props.onAskDelete(entry)}
            >
              {"\u00D7"}
            </button>
          </>
        )}
      </div>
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

function BlockRow(props: {
  block: PageBlock;
  index: number;
  count: number;
  focusAt: { seq: number; index: number };
  onChange: OnChange;
  onEnter: OnEnter;
  onBackEmpty: OnBack;
  onToggleType: (index: number, type: PageBlock["type"]) => void;
  onRemove: (index: number) => void;
  onAddAfter: (index: number) => void;
}) {
  const { block, index, count, focusAt } = props;
  const areaRef = useRef<HTMLTextAreaElement | null>(null);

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
        const atEnd = focusAt.seq % 1 === 0;
        area.focus();
        void atEnd;
        const len = area.value.length;
        area.setSelectionRange(len, len);
      }
    }
  }, [focusAt]); // eslint-disable-line react-hooks/exhaustive-deps

  if (block.type === "divider") {
    return (
      <div className="fc-ws-divider-row">
        <hr className="fc-ws-divider" />
        <button
          type="button"
          className="fc-ws-row-btn is-danger"
          title="Remove divider"
          onClick={() => props.onToggleType(index, "paragraph")}
        >
          {"\u00D7"}
        </button>
      </div>
    );
  }

  return (
    <div
      className={`fc-ws-block${block.type === "heading" ? " is-heading" : ""}${
        block.type === "todo" && block.checked ? " is-done" : ""
      }`}
    >
      <span className="fc-ws-handle" aria-hidden="true">
        {"\u283F"}
      </span>

      {block.type === "todo" ? (
        <span className="fc-ws-gutter">
          <input
            type="checkbox"
            className="fc-ws-check"
            checked={block.checked}
            aria-label={`Mark "${block.text || "to-do"}" done`}
            onChange={(e) => props.onChange(index, { ...block, checked: e.target.checked })}
          />
        </span>
      ) : isListType(block.type) ? (
        <span className="fc-ws-gutter" aria-hidden="true">
          {"\u2022"}
        </span>
      ) : (
        <span className="fc-ws-gutter">
          <button
            type="button"
            className="fc-ws-plus"
            title="Add paragraph below"
            aria-label="Add paragraph below"
            tabIndex={-1}
            onClick={() => props.onAddAfter(index)}
          >
            {"\u002B"}
          </button>
        </span>
      )}

      <textarea
        ref={areaRef}
        className="fc-ws-text"
        rows={1}
        spellCheck={false}
        value={block.text}
        placeholder={count === 1 && index === 0 && block.text === "" ? "Type anything. Enter adds a new block. Shift+Enter makes a line break." : undefined}
        onChange={(e) => props.onChange(index, setText(block, e.target.value))}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            props.onEnter(index, e.currentTarget);
          } else if (e.key === "Backspace") {
            props.onBackEmpty(index, e.currentTarget);
          }
        }}
        aria-label={`${BLOCK_LABELS[block.type]} block`}
      />
    </div>
  );
}

/* keep OnChange / OnEnter / OnBack exports referenced for future tree features */
export type { OnChange, OnEnter, OnBack, OnToggle };
