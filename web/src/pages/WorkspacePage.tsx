import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { AttachmentPreview } from "../components/AttachmentPreview";
import type {
  PageAttachment,
  PageBlock,
  PageNode,
  ShortcutBlock,
  TableBlock,
} from "../types";

/* ==========================================================================
   WORKSTATION — a read-first document shelf.

   Design contract (2026-10-26):
     · flat page list — no subpages, no nestable tree, no parentId anywhere
     · no `database` block and no `columns` ("Slice") block; kanban boards have
       their own surface and the slice row was the most confusing control in
       the old editor
     · documents open in READ mode; editing is a deliberate second click
     · files preview inline (AttachmentPreview) instead of forcing a download
     · one search field covers page titles, block text and attachment names
     · mentions of another page / task / event survive as `shortcut` blocks
       with a PAGE / TASK / EVENT pill

   The shell owns the frame (`.fc-page`, `.fc-head`, `.fc-body`); everything
   below is namespaced `wk-*` so no rule can leak into another page.
   ========================================================================== */

const CSS = `
.wk { display: flex; flex-direction: column; min-height: 0; }
.wk-head { align-items: center; gap: 14px; }
.wk-head-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.wk-head-actions { display: flex; align-items: center; gap: 8px; margin-left: auto; }
.wk-save { font-family: var(--frost-mono); font-size: 9px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--frost-ice-deep); opacity: 0; transition: opacity 160ms ease; }
.wk-save.on { opacity: 1; }

.wk-body { display: grid; grid-template-columns: 268px minmax(0, 1fr); gap: 0; min-height: 0; flex: 1; border-top: 1px solid var(--frost-hair); }
/* grid children default to min-width:auto, which lets a wide row push the whole
   grid past the viewport on phones */
.wk-body > * { min-width: 0; }

.wk-rail { display: flex; flex-direction: column; min-height: 0; border-right: 1px solid var(--frost-hair); padding: 12px 10px 14px; gap: 10px; }
.wk-search { position: relative; display: flex; align-items: center; }
.wk-search input {
  width: 100%; padding: 8px 10px 8px 26px; border-radius: 8px;
  border: 1px solid var(--frost-hair); background: var(--frost-panel-flat);
  color: var(--frost-ink); font-size: 12px; outline: none;
}
.wk-search input:focus { border-color: var(--frost-ice-deep); }
.wk-search svg { position: absolute; left: 8px; width: 12px; height: 12px; opacity: 0.5; }
.wk-tabs { display: flex; gap: 4px; }
.wk-tab {
  flex: 1; padding: 5px 0; font-family: var(--frost-mono); font-size: 9px; letter-spacing: 0.16em;
  text-transform: uppercase; background: transparent; border: 1px solid transparent; border-radius: 6px;
  color: var(--frost-steel); cursor: pointer;
}
.wk-tab.on { color: var(--frost-ink); border-color: var(--frost-hair); background: var(--frost-panel-flat); }
.wk-list { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; display: flex; flex-direction: column; gap: 1px; padding-right: 2px; }
.wk-list::-webkit-scrollbar { width: 4px; }
.wk-list::-webkit-scrollbar-thumb { background: var(--frost-hair-strong); border-radius: 999px; }
.wk-row {
  display: flex; align-items: center; gap: 8px; width: 100%; text-align: left;
  padding: 7px 8px; border-radius: 7px; border: 1px solid transparent; background: transparent;
  color: var(--frost-ink); cursor: pointer; font-size: 12.5px; line-height: 1.3;
}
.wk-row:hover { background: var(--frost-panel-flat); border-color: var(--frost-hair-soft); }
.wk-row.on { background: var(--frost-ice-wash); border-color: var(--frost-hair); }
.wk-row-ico { width: 16px; flex: none; text-align: center; opacity: 0.9; }
.wk-row-main { flex: 1; min-width: 0; }
.wk-row-title { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wk-row-sub { display: block; font-size: 10px; color: var(--frost-steel); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wk-row-x {
  flex: none; width: 20px; height: 20px; border-radius: 5px; border: 1px solid transparent;
  background: transparent; color: var(--frost-steel); cursor: pointer; font-size: 12px; line-height: 1;
  opacity: 0; transition: opacity 120ms ease;
}
.wk-rowwrap { display: flex; align-items: center; gap: 2px; width: 100%; }
/* a row inside a wrapper sizes itself from flex, not 100%, or the delete button
   pushes the row past the rail and spawns a horizontal scrollbar */
.wk-rowwrap .wk-row { width: auto; min-width: 0; }
.wk-rowwrap:hover .wk-row-x, .wk-rowwrap:focus-within .wk-row-x { opacity: 1; }
.wk-row-x:hover { color: var(--frost-rose); border-color: var(--frost-rose); }
.wk-empty { padding: 14px 8px; font-size: 11.5px; color: var(--frost-steel); line-height: 1.5; }
.wk-rail-foot { display: flex; gap: 6px; border-top: 1px solid var(--frost-hair); padding-top: 10px; }
.wk-rail-foot .btn { flex: 1; justify-content: center; font-size: 11px; padding: 7px 10px; }

.wk-paper-wrap { min-height: 0; min-width: 0; overflow-y: auto; overflow-x: hidden; padding: 26px 30px 60px; display: flex; justify-content: center; }
.wk-paper-wrap::-webkit-scrollbar { width: 6px; }
.wk-paper-wrap::-webkit-scrollbar-thumb { background: var(--frost-hair-strong); border-radius: 999px; }
.wk-paper { width: min(760px, 100%); }
.wk-title-row { display: flex; align-items: flex-start; gap: 10px; margin-bottom: 4px; }
.wk-title-ico { font-size: 26px; line-height: 1.1; padding-top: 3px; }
.wk-title {
  flex: 1; font-size: 30px; font-weight: 650; letter-spacing: -0.02em; color: var(--frost-ink);
  background: transparent; border: 1px solid transparent; border-radius: 6px; padding: 2px 4px; margin: 0;
  font-family: inherit;
}
/* Read mode renders a real heading: inputs are forced to 16px on phones (iOS
   zoom guard) and a document title must not collapse to body size. */
h1.wk-title { line-height: 1.25; min-width: 0; overflow-wrap: anywhere; }
input.wk-title:hover { border-color: var(--frost-hair-soft); }
input.wk-title:focus { outline: none; border-color: var(--frost-ice-deep); background: var(--frost-panel-flat); }
.wk-meta {
  display: flex; flex-wrap: wrap; align-items: center; gap: 10px;
  font-family: var(--frost-mono); font-size: 9px; letter-spacing: 0.14em; text-transform: uppercase;
  color: var(--frost-steel); margin: 6px 0 18px 4px;
}
.wk-meta-sep { opacity: 0.4; }

.wk-blocks { display: flex; flex-direction: column; gap: 2px; }
.wk-p { margin: 0; font-size: 14px; line-height: 1.65; color: var(--frost-ink); white-space: pre-wrap; }
.wk-h { margin: 18px 0 2px; font-weight: 650; letter-spacing: -0.01em; color: var(--frost-ink); }
.wk-h.l1 { font-size: 21px; }
.wk-h.l2 { font-size: 17px; }
.wk-h.l3 { font-size: 14.5px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--frost-steel); }
.wk-ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
.wk-li { display: flex; gap: 8px; font-size: 14px; line-height: 1.6; align-items: flex-start; }
.wk-li-dot { color: var(--frost-ice-deep); flex: none; padding-top: 1px; }
.wk-todo { display: flex; gap: 9px; align-items: flex-start; font-size: 14px; line-height: 1.6; }
.wk-todo input { margin-top: 3px; accent-color: var(--frost-ice-deep); cursor: pointer; }
.wk-todo.done span { color: var(--frost-steel); text-decoration: line-through; }
.wk-hr { border: 0; border-top: 1px solid var(--frost-hair); margin: 14px 0; width: 100%; }
.wk-table { width: 100%; border-collapse: collapse; margin: 8px 0; font-size: 12.5px; }
.wk-table td, .wk-table th { border: 1px solid var(--frost-hair); padding: 6px 9px; text-align: left; vertical-align: top; }
.wk-table th { background: var(--frost-panel-flat); font-weight: 600; font-size: 11px; letter-spacing: 0.04em; }

.wk-pill {
  display: inline-flex; align-items: center; gap: 8px; max-width: 100%;
  padding: 7px 12px; border-radius: 8px; border: 1px solid var(--frost-hair);
  background: var(--frost-panel-flat); color: var(--frost-ink); cursor: pointer;
  font-size: 12.5px; text-decoration: none; transition: border-color 140ms ease, background 140ms ease;
}
.wk-pill:hover { border-color: var(--frost-ice-deep); background: var(--frost-ice-wash); }
.wk-pill-tag { font-family: var(--frost-mono); font-size: 8.5px; letter-spacing: 0.16em; color: var(--frost-ice-deep); flex: none; }
.wk-pill-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.wk-files { display: flex; flex-direction: column; gap: 4px; margin: 6px 0 12px; min-width: 0; }
.wk-file {
  display: flex; align-items: center; gap: 10px; padding: 8px 10px; border-radius: 8px;
  border: 1px solid var(--frost-hair); background: var(--frost-panel-flat); font-size: 12.5px;
}
.wk-file-main { flex: 1; min-width: 0; }
.wk-file-name { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--frost-ink); cursor: pointer; text-align: left; border: 0; background: transparent; padding: 0; font: inherit; }
.wk-file-name:hover { color: var(--frost-ice-deep); }
.wk-file-meta { display: block; font-family: var(--frost-mono); font-size: 9px; letter-spacing: 0.1em; text-transform: uppercase; color: var(--frost-steel); }
.wk-file-btn {
  font-family: var(--frost-mono); font-size: 9px; letter-spacing: 0.12em; text-transform: uppercase;
  padding: 4px 8px; border-radius: 5px; border: 1px solid var(--frost-hair); background: transparent;
  color: var(--frost-steel); cursor: pointer;
}
.wk-file-btn:hover { color: var(--frost-ink); border-color: var(--frost-ice-deep); }
.wk-file-btn.danger:hover { color: var(--frost-rose); border-color: var(--frost-rose); }

.wk-edit-row { display: flex; align-items: flex-start; gap: 6px; padding: 2px 0; border-radius: 6px; position: relative; }
.wk-edit-row.is-dragging { opacity: 0.45; }
/* slash menu: type "/" at the start of a text block to open it */
.wk-slash {
  position: absolute; top: calc(100% + 2px); left: 26px; z-index: 40;
  min-width: 224px; max-height: 260px; overflow-y: auto; padding: 4px;
  background: #fff; border: 1px solid var(--frost-hair); border-radius: 8px;
  box-shadow: 0 10px 30px rgba(14, 165, 233, 0.10), 0 2px 8px rgba(14, 27, 40, 0.08);
  display: flex; flex-direction: column; gap: 1px;
}
.wk-slash button {
  text-align: left; padding: 7px 9px; border: 0; background: none; border-radius: 6px;
  cursor: pointer; font: inherit; font-size: 12.5px; color: var(--frost-ink);
}
.wk-slash button:hover { background: var(--frost-ice-wash); color: var(--frost-ice-deep); }
.wk-slash-empty { padding: 7px 9px; color: var(--frost-steel); font-size: 12.5px; }
.wk-handle { cursor: grab; user-select: none; }
.wk-edit-row:hover { background: var(--frost-panel-flat); }
.wk-gutter { display: flex; flex-direction: column; gap: 2px; flex: none; opacity: 0; transition: opacity 120ms ease; padding-top: 3px; }
.wk-edit-row:hover .wk-gutter, .wk-edit-row:focus-within .wk-gutter { opacity: 1; }
.wk-gbtn {
  width: 18px; height: 16px; border: 0; background: transparent; color: var(--frost-steel);
  font-size: 10px; line-height: 1; cursor: pointer; border-radius: 4px;
}
.wk-gbtn:hover { background: var(--frost-hair-soft); color: var(--frost-ink); }
.wk-gbtn.danger:hover { color: var(--frost-rose); }
.wk-input, .wk-textarea {
  flex: 1; min-width: 0; width: 100%; background: transparent; border: 1px solid transparent; border-radius: 6px;
  color: var(--frost-ink); font-family: inherit; font-size: 14px; line-height: 1.6; padding: 3px 6px; resize: none; overflow: hidden;
}
.wk-input:hover, .wk-textarea:hover { border-color: var(--frost-hair-soft); }
.wk-input:focus, .wk-textarea:focus { outline: none; border-color: var(--frost-ice-deep); background: var(--frost-panel-flat); }
.wk-textarea.h1 { font-size: 21px; font-weight: 650; }
.wk-textarea.h2 { font-size: 17px; font-weight: 650; }
.wk-textarea.h3 { font-size: 14.5px; font-weight: 650; text-transform: uppercase; letter-spacing: 0.08em; }
.wk-type {
  flex: none; font-family: var(--frost-mono); font-size: 8.5px; letter-spacing: 0.1em; text-transform: uppercase;
  background: transparent; border: 1px solid var(--frost-hair-soft); border-radius: 5px; color: var(--frost-steel);
  padding: 3px 4px; cursor: pointer; margin-top: 3px;
}
.wk-addbar { display: flex; align-items: center; gap: 8px; margin-top: 14px; padding-top: 12px; border-top: 1px dashed var(--frost-hair); flex-wrap: wrap; }
.wk-addbar select {
  font-family: var(--frost-mono); font-size: 9.5px; letter-spacing: 0.1em; text-transform: uppercase;
  background: var(--frost-panel-flat); border: 1px solid var(--frost-hair); border-radius: 6px;
  color: var(--frost-steel); padding: 5px 7px;
}
.wk-add { display: inline-flex; align-items: center; gap: 6px; padding: 6px 10px; border-radius: 6px; border: 1px solid var(--frost-hair); background: transparent; color: var(--frost-ink); font-size: 12px; cursor: pointer; }
.wk-add:hover { border-color: var(--frost-ice-deep); background: var(--frost-ice-wash); }

.wk-hit { display: block; width: 100%; text-align: left; padding: 8px; border-radius: 7px; border: 1px solid transparent; background: transparent; cursor: pointer; color: var(--frost-ink); }
.wk-hit:hover { background: var(--frost-panel-flat); border-color: var(--frost-hair-soft); }
.wk-hit-title { display: flex; gap: 6px; align-items: center; font-size: 12.5px; }
.wk-hit-snip { display: block; margin-top: 2px; font-size: 11px; color: var(--frost-steel); line-height: 1.45; }
.wk-hit-tag { font-family: var(--frost-mono); font-size: 8px; letter-spacing: 0.14em; color: var(--frost-ice-deep); text-transform: uppercase; }

.wk-modal-scrim { position: fixed; inset: 0; background: rgba(6, 10, 16, 0.62); backdrop-filter: blur(3px); display: flex; align-items: center; justify-content: center; z-index: 80; }
.wk-modal { width: min(520px, 92vw); max-height: 76vh; display: flex; flex-direction: column; border-radius: 12px; border: 1px solid var(--frost-hair-strong); background: var(--frost-panel); box-shadow: var(--frost-shadow-lift); overflow: hidden; }
.wk-modal-head { display: flex; align-items: center; gap: 8px; padding: 12px 14px; border-bottom: 1px solid var(--frost-hair); }
.wk-modal-title { font-family: var(--frost-mono); font-size: 9.5px; letter-spacing: 0.18em; text-transform: uppercase; color: var(--frost-steel); }
.wk-modal-x { margin-left: auto; background: transparent; border: 0; color: var(--frost-steel); font-size: 15px; cursor: pointer; }
.wk-modal-body { padding: 8px; overflow-y: auto; display: flex; flex-direction: column; gap: 2px; }
.wk-modal-empty { padding: 18px; text-align: center; font-size: 12px; color: var(--frost-steel); }

@media (max-width: 820px) {
  .wk-body { grid-template-columns: 1fr; grid-template-rows: minmax(0, 34vh) minmax(0, 1fr); }
  .wk-rail { border-right: 0; border-bottom: 1px solid var(--frost-hair); }
  .wk-paper-wrap { padding: 18px 14px 60px; }
  .wk-title { font-size: 24px; }
  h1.wk-title { font-size: 25px; }
  .wk-file-btn, .wk-gbtn { min-height: 30px; }
  .wk-gutter { opacity: 1; }
  /* the block-type select is fixed-width; give the block content the full line
     and let the select drop beneath it, so text is never squeezed or clipped */
  .wk-edit-row { flex-wrap: wrap; row-gap: 4px; }
  .wk-edit-row > *:not(.wk-gutter):not(.wk-type) { flex: 1 1 100%; }
  .wk-type { margin-left: auto; }
  .wk-gbtn { width: 24px; }
  .wk-file { flex-wrap: wrap; row-gap: 6px; }
}
`;

/* ------------------------------------------------------------------ model */

type BlockType = PageBlock["type"];

const TYPE_LABEL: Record<BlockType, string> = {
  paragraph: "Text",
  heading: "Heading",
  todo: "Checklist",
  bullet: "Bullet",
  divider: "Divider",
  table: "Table",
  shortcut: "Mention",
  attachment: "File",
};

/** Every insertable row. Deliberately no database / no columns. */
const INSERT_TYPES: BlockType[] = [
  "paragraph",
  "heading",
  "todo",
  "bullet",
  "divider",
  "table",
  "shortcut",
  "attachment",
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Index of the block row currently being HTML5-dragged across the page, shared
 *  between rows because dataTransfer.getData() is not readable during dragover. */
let dragFrom = -1;

function uid(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `b-${Math.random().toString(36).slice(2)}-${Date.now()}`;
}

function buildBlock(type: BlockType): PageBlock {
  switch (type) {
    case "divider":
      return { type: "divider" };
    case "todo":
      return { type: "todo", text: "", checked: false };
    case "bullet":
      return { type: "bullet", text: "" };
    case "heading":
      return { type: "heading", text: "", level: 2 };
    case "table":
      return { type: "table", rows: [["", "", ""], ["", "", ""]] };
    case "shortcut":
      return { type: "shortcut", label: "", href: "" };
    case "attachment":
      return { type: "attachment", id: uid() };
    default:
      return { type: "paragraph", text: "" };
  }
}

/**
 * Coerce stored content into the flat family. Rows from the retired editor —
 * `columns` lanes and `database` links — are dropped on purpose (a database
 * link held no content; a lane row can only be represented by picking one
 * lane). Unknown shapes are dropped too, so a corrupt page can never crash
 * the reader.
 */
function normalizeContent(raw: unknown): PageBlock[] {
  if (!Array.isArray(raw)) return [];
  const out: PageBlock[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const b = entry as Record<string, unknown>;
    const type = b.type;
    if (type === "paragraph" || type === "heading") {
      const level = b.level === 1 || b.level === 2 || b.level === 3 ? b.level : undefined;
      out.push({
        type,
        text: typeof b.text === "string" ? b.text : "",
        ...(type === "heading" ? { level: level ?? 2 } : {}),
      });
    } else if (type === "todo") {
      out.push({ type: "todo", text: typeof b.text === "string" ? b.text : "", checked: b.checked === true });
    } else if (type === "bullet") {
      out.push({ type: "bullet", text: typeof b.text === "string" ? b.text : "" });
    } else if (type === "divider") {
      out.push({ type: "divider" });
    } else if (type === "table") {
      const rows = Array.isArray(b.rows)
        ? (b.rows as unknown[]).map((r) =>
            Array.isArray(r) ? r.map((c) => (typeof c === "string" ? c : "")) : [],
          )
        : [];
      if (rows.length) out.push({ type: "table", rows });
    } else if (type === "shortcut") {
      out.push({
        type: "shortcut",
        label: typeof b.label === "string" ? b.label : "",
        href: typeof b.href === "string" ? b.href : "",
        ...(b.ticked === true ? { ticked: true } : {}),
      });
    } else if (type === "attachment") {
      if (typeof b.id === "string" && b.id.trim()) out.push({ type: "attachment", id: b.id.trim() });
    }
    /* columns / database / anything else: dropped */
  }
  return out;
}

function pageText(page: PageNode): string {
  const parts: string[] = [];
  for (const b of normalizeContent(page.content)) {
    if (b.type === "table") parts.push(b.rows.flat().join(" "));
    else if (b.type === "shortcut") parts.push(b.label);
    else if ("text" in b) parts.push(b.text);
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

type PillKind = "page" | "task" | "event" | "link";

function pillKind(href: string): PillKind {
  if (href.startsWith("page:") || href.startsWith("/docs?page=")) return "page";
  if (href.startsWith("task:") || href.startsWith("/kanban?card=")) return "task";
  if (href.startsWith("event:") || href.startsWith("/chronology?event=")) return "event";
  return "link";
}

function pageIdOf(href: string): string | null {
  if (href.startsWith("page:")) return href.slice(5);
  if (href.startsWith("/docs?page=")) return href.slice("/docs?page=".length);
  return null;
}

function relativeDay(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const diff = Math.round((then - Date.now()) / 86_400_000);
  if (diff === 0) return "Today";
  if (diff === -1) return "Yesterday";
  if (diff > 0 && diff < 7) return `In ${diff} days`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

type SearchHit = {
  pageId: string;
  title: string;
  icon: string | null;
  snippet: string;
  match: "title" | "content" | "file";
};

type MentionTab = "page" | "task" | "event";
type TaskOption = { id: string; boardId: string; title: string };
type EventOption = { id: string; title: string; startsAt: string };

/* ------------------------------------------------------------------- page */

export function WorkspacePage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [pages, setPages] = useState<PageNode[]>([]);
  const [files, setFiles] = useState<PageAttachment[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<"read" | "edit">("read");
  const [view, setView] = useState<"pages" | "files">("pages");

  const [title, setTitle] = useState("");
  const [blocks, setBlocks] = useState<PageBlock[]>([]);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [busy, setBusy] = useState(false);

  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);

  const [preview, setPreview] = useState<PageAttachment | null>(null);
  const [previewOpener, setPreviewOpener] = useState<HTMLElement | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<PageNode | null>(null);
  const [mention, setMention] = useState<{ index: number; tab: MentionTab } | null>(null);
  const [tasks, setTasks] = useState<TaskOption[]>([]);
  const [events, setEvents] = useState<EventOption[]>([]);

  const titleRef = useRef<HTMLInputElement | null>(null);
  const saveTimer = useRef<number | null>(null);
  const pendingRef = useRef<{ id: string; content: PageBlock[] | null; title: string | null } | null>(null);
  const loadedIdRef = useRef<string | null>(null);

  const selected = useMemo(() => pages.find((p) => p.id === selectedId) ?? null, [pages, selectedId]);
  const selectedFiles = useMemo(() => files.filter((f) => f.pageId === selectedId), [files, selectedId]);

  /* ---------- loaders ---------- */

  const loadFiles = async (list: PageNode[]): Promise<PageAttachment[]> => {
    const group = await Promise.all(
      list.map(async (p) => {
        try {
          const res = await fetch(`/api/user/pages/${p.id}/attachments`, { credentials: "include" });
          if (!res.ok) return [] as PageAttachment[];
          const body = (await res.json()) as { attachments?: PageAttachment[] };
          return (Array.isArray(body.attachments) ? body.attachments : []).map((a) => ({
            ...a,
            pageTitle: p.title,
          }));
        } catch {
          return [] as PageAttachment[];
        }
      }),
    );
    return group.flat();
  };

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
        const wanted = searchParams.get("page");
        setSelectedId((wanted && list.some((p) => p.id === wanted) ? wanted : null) ?? list[0]?.id ?? null);
        void loadFiles(list).then((all) => {
          if (alive) setFiles(all);
        });
      } catch (err) {
        if (alive) setLoadError(err instanceof Error ? err.message : String(err));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
    // mount-only; later ?page changes are handled by the effect below
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- deep link: /docs?page=<id> ---------- */
  useEffect(() => {
    const wanted = searchParams.get("page");
    if (!wanted || loading) return;
    setSelectedId((cur) => (cur === wanted ? cur : pages.some((p) => p.id === wanted) ? wanted : cur));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, loading, pages]);

  /* ---------- selection → drafts ---------- */
  useEffect(() => {
    if (!selected) {
      setTitle("");
      setBlocks([]);
      return;
    }
    if (loadedIdRef.current === selected.id) return;
    if (saveTimer.current) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const pending = pendingRef.current;
    if (pending) {
      pendingRef.current = null;
      void persist(pending.id, pending.title, pending.content);
    }
    loadedIdRef.current = selected.id;
    setTitle(selected.title || "Untitled");
    setBlocks(normalizeContent(selected.content));
    setSaveState("idle");
    setMode("read");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  /* ---------- search ---------- */
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setHits([]);
      return;
    }
    const timer = window.setTimeout(() => {
      (async () => {
        try {
          const res = await fetch(`/api/user/pages/search?q=${encodeURIComponent(q)}&limit=20`, {
            credentials: "include",
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const body = (await res.json()) as { results?: SearchHit[] };
          setHits(Array.isArray(body.results) ? body.results : []);
        } catch {
          setHits([]);
        }
      })();
    }, 220);
    return () => window.clearTimeout(timer);
  }, [query]);

  /* ---------- persistence ---------- */

  const persist = async (id: string, nextTitle: string | null, content: PageBlock[] | null) => {
    setSaveState("saving");
    try {
      const payload: Record<string, unknown> = {};
      if (nextTitle !== null) payload.title = nextTitle.trim() || "Untitled";
      if (content !== null) payload.content = content;
      const res = await fetch(`/api/user/pages/${id}`, {
        method: "PATCH",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json().catch(() => null)) as { page?: PageNode } | null;
      const saved = body?.page;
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
      window.setTimeout(() => setSaveState((s) => (s === "saved" ? "idle" : s)), 1600);
    } catch {
      setSaveState("idle");
    }
  };

  /** Autosave 700 ms after the last keystroke. */
  const scheduleSave = (nextBlocks: PageBlock[], nextTitle?: string) => {
    if (!selected) return;
    pendingRef.current = { id: selected.id, content: nextBlocks, title: nextTitle ?? null };
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      const pending = pendingRef.current;
      pendingRef.current = null;
      saveTimer.current = null;
      if (pending) void persist(pending.id, pending.title, pending.content);
    }, 700);
  };

  const updateBlocks = (next: PageBlock[]) => {
    setBlocks(next);
    scheduleSave(next);
  };

  const patchBlock = (index: number, next: PageBlock) => {
    const copy = blocks.slice();
    copy[index] = next;
    updateBlocks(copy);
  };

  const addBlock = (type: BlockType) => {
    const copy = blocks.slice();
    copy.push(buildBlock(type));
    updateBlocks(copy);
    if (type === "shortcut") setMention({ index: copy.length - 1, tab: "page" });
  };

  const removeBlock = (index: number) => updateBlocks(blocks.filter((_, i) => i !== index));

  const moveBlock = (index: number, delta: number) => {
    const to = index + delta;
    if (to < 0 || to >= blocks.length) return;
    const copy = blocks.slice();
    const [row] = copy.splice(index, 1);
    copy.splice(to, 0, row);
    updateBlocks(copy);
  };

  const convertBlock = (index: number, type: BlockType) => {
    const cur = blocks[index];
    if (!cur || cur.type === type) return;
    const text = "text" in cur ? cur.text : cur.type === "shortcut" ? cur.label : "";
    let next: PageBlock;
    switch (type) {
      case "heading":
        next = { type: "heading", text, level: 2 };
        break;
      case "todo":
        next = { type: "todo", text, checked: false };
        break;
      case "bullet":
        next = { type: "bullet", text };
        break;
      case "divider":
        next = { type: "divider" };
        break;
      case "table":
        next = { type: "table", rows: [["", "", ""], ["", "", ""]] };
        break;
      case "shortcut":
        next = { type: "shortcut", label: text, href: cur.type === "shortcut" ? cur.href : "" };
        break;
      case "attachment":
        next = { type: "attachment", id: cur.type === "attachment" ? cur.id : uid() };
        break;
      default:
        next = { type: "paragraph", text };
    }
    patchBlock(index, next);
  };

  /* ---------- page actions ---------- */

  const createPage = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/user/pages", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Untitled" }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { page?: PageNode };
      if (!body.page) throw new Error("no page");
      const page = body.page;
      setPages((prev) => [...prev, page]);
      setSelectedId(page.id);
      loadedIdRef.current = page.id;
      setTitle(page.title);
      setBlocks([]);
      setMode("edit");
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set("page", page.id);
          return next;
        },
        { replace: true },
      );
      window.setTimeout(() => {
        titleRef.current?.focus();
        titleRef.current?.select();
      }, 30);
    } catch {
      /* keep the rail usable */
    } finally {
      setBusy(false);
    }
  };

  const deletePage = async (page: PageNode) => {
    setDeleteTarget(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/user/pages/${page.id}`, { method: "DELETE", credentials: "include" });
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
      const rest = pages.filter((p) => p.id !== page.id);
      setPages(rest);
      setFiles((prev) => prev.filter((f) => f.pageId !== page.id));
      if (selectedId === page.id) {
        loadedIdRef.current = null;
        setSelectedId(rest[0]?.id ?? null);
      }
    } catch {
      /* leave the row in place */
    } finally {
      setBusy(false);
    }
  };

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

  const commitTitle = () => {
    if (!selected) return;
    const next = title.trim() || "Untitled";
    if (next === selected.title) return;
    void persist(selected.id, next, null);
  };

  /* ---------- attachments ---------- */

  const uploadFiles = async (pageId: string, blockId: string | null, picked: File[]) => {
    const created: PageAttachment[] = [];
    for (const file of picked) {
      const form = new FormData();
      form.append("file", file);
      /* the server validates blockId as a UUID; an attachment block written by an
         older editor revision could carry another shape — upload page-level then */
      if (blockId && UUID_RE.test(blockId)) form.append("blockId", blockId);
      try {
        const res = await fetch(`/api/user/pages/${pageId}/attachments`, {
          method: "POST",
          credentials: "include",
          body: form,
        });
        if (!res.ok) continue;
        const body = (await res.json()) as { attachment?: PageAttachment };
        if (body.attachment) created.push(body.attachment);
      } catch {
        /* skip this file, keep the rest */
      }
    }
    if (created.length) {
      setFiles((prev) => [...prev, ...created.map((a) => ({ ...a, pageTitle: selected?.title ?? "" }))]);
    }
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
      /* leave the row */
    }
  };

  const openPreview = (att: PageAttachment, opener: HTMLElement | null) => {
    setPreviewOpener(opener);
    setPreview(att);
  };

  /* ---------- mentions ---------- */

  const mentionLoaded = useRef(false);
  useEffect(() => {
    if (!mention || mentionLoaded.current) return;
    let alive = true;
    mentionLoaded.current = true;
    (async () => {
      try {
        const boardsRes = await fetch("/api/user/boards", { credentials: "include" });
        const boardsBody = (await boardsRes.json()) as { boards?: Array<{ id: string; name: string }> };
        const boards = Array.isArray(boardsBody.boards) ? boardsBody.boards : [];
        const perBoard = await Promise.all(
          boards.map(async (b) => {
            try {
              const res = await fetch(`/api/user/boards/${b.id}`, { credentials: "include" });
              const body = (await res.json()) as { cards?: Array<{ id: string; title: string }> };
              return (Array.isArray(body.cards) ? body.cards : []).map((c) => ({
                id: c.id,
                boardId: b.id,
                title: c.title,
              }));
            } catch {
              return [] as TaskOption[];
            }
          }),
        );
        const evRes = await fetch("/api/user/events", { credentials: "include" });
        const evBody = (await evRes.json()) as {
          events?: Array<{ id: string; title: string; startsAt?: string; starts_at?: string }>;
        };
        if (!alive) return;
        setTasks(perBoard.flat());
        setEvents(
          (Array.isArray(evBody.events) ? evBody.events : []).map((e) => ({
            id: e.id,
            title: e.title,
            startsAt: e.startsAt ?? e.starts_at ?? "",
          })),
        );
      } catch {
        /* pages are already in memory; the modal still works */
      }
    })();
    return () => {
      alive = false;
    };
  }, [mention]);

  const applyMention = (href: string, label: string) => {
    if (!mention) return;
    const copy = blocks.slice();
    const cur = copy[mention.index];
    const base: ShortcutBlock =
      cur && cur.type === "shortcut"
        ? { ...cur, href, label: cur.label.trim() ? cur.label : label }
        : { type: "shortcut", href, label };
    if (mention.index >= copy.length) copy.push(base);
    else copy[mention.index] = base;
    setMention(null);
    updateBlocks(copy);
  };

  /* ---------- render helpers ---------- */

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

  const toggleTodo = (index: number) => {
    const cur = blocks[index];
    if (!cur || cur.type !== "todo") return;
    updateBlocks(blocks.map((b, i) => (i === index ? { ...cur, checked: !cur.checked } : b)));
  };

  const filteredPages = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return pages;
    return pages.filter(
      (p) => p.title.toLowerCase().includes(q) || pageText(p).toLowerCase().includes(q),
    );
  }, [pages, query]);

  const filteredFiles = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return files;
    return files.filter(
      (f) => f.filename.toLowerCase().includes(q) || (f.pageTitle ?? "").toLowerCase().includes(q),
    );
  }, [files, query]);

  /* ---------- render ---------- */

  if (loading) {
    return (
      <div className="fc-page wk">
        <style>{CSS}</style>
        <header className="fc-head wk-head">
          <div className="wk-head-main">
            <h1 className="fc-title">Workstation</h1>
            <span className="fc-subtitle">Documents and files, read first.</span>
          </div>
        </header>
        <div className="wk-empty">Loading the workstation…</div>
      </div>
    );
  }

  const readBlocks = selected ? normalizeContent(selected.content) : [];

  return (
    <div className="fc-page wk">
      <style>{CSS}</style>

      <header className="fc-head wk-head">
        <div className="wk-head-main">
          <h1 className="fc-title">Workstation</h1>
          <span className="fc-subtitle">
            {pages.length} {pages.length === 1 ? "document" : "documents"} · {files.length}{" "}
            {files.length === 1 ? "file" : "files"}
          </span>
        </div>
        <div className="wk-head-actions">
          <span className={`wk-save${saveState !== "idle" ? " on" : ""}`} aria-live="polite">
            {saveState === "saving" ? "Saving" : saveState === "saved" ? "Saved" : ""}
          </span>
          {selected ? (
            <button
              type="button"
              className={mode === "edit" ? "btn btn-primary" : "btn"}
              onClick={() => {
                if (mode === "edit") {
                  const pending = pendingRef.current;
                  if (pending) {
                    pendingRef.current = null;
                    if (saveTimer.current) window.clearTimeout(saveTimer.current);
                    saveTimer.current = null;
                    void persist(pending.id, pending.title, pending.content);
                  }
                  setMode("read");
                } else {
                  setMode("edit");
                }
              }}
            >
              {mode === "edit" ? "Done" : "Edit"}
            </button>
          ) : null}
          <button type="button" className="btn btn-primary" onClick={() => void createPage()} disabled={busy}>
            New page
          </button>
        </div>
      </header>

      <div className="fc-body wk-body">
        <aside className="wk-rail" aria-label="Workstation index">
          <div className="wk-search">
            <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6">
              <circle cx="7" cy="7" r="4.2" />
              <path d="M10.4 10.4 14 14" />
            </svg>
            <input
              type="search"
              value={query}
              placeholder={view === "files" ? "Search files" : "Search documents"}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search the workstation"
            />
          </div>

          <div className="wk-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={view === "pages"}
              className={`wk-tab${view === "pages" ? " on" : ""}`}
              onClick={() => setView("pages")}
            >
              Pages
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={view === "files"}
              className={`wk-tab${view === "files" ? " on" : ""}`}
              onClick={() => setView("files")}
            >
              Files
            </button>
          </div>

          {loadError ? <p className="wk-empty">Could not load pages ({loadError}).</p> : null}

          <div className="wk-list">
            {query.trim().length >= 2 && hits.length > 0
              ? hits.map((hit) => (
                  <button
                    key={`hit-${hit.pageId}-${hit.match}`}
                    type="button"
                    className="wk-hit"
                    onClick={() => {
                      openPage(hit.pageId);
                      setView("pages");
                      setQuery("");
                    }}
                  >
                    <span className="wk-hit-title">
                      <span>{hit.icon || "◆"}</span>
                      <span>{hit.title || "Untitled"}</span>
                      <span className="wk-hit-tag">{hit.match}</span>
                    </span>
                    <span className="wk-hit-snip">{hit.snippet}</span>
                  </button>
                ))
              : null}

            {view === "pages"
              ? filteredPages.map((page) => (
                  <div key={page.id} className="wk-rowwrap">
                    <button
                      type="button"
                      className={`wk-row${page.id === selectedId ? " on" : ""}`}
                      style={{ flex: 1 }}
                      onClick={() => openPage(page.id)}
                    >
                      <span className="wk-row-ico">{page.icon || "◆"}</span>
                      <span className="wk-row-main">
                        <span className="wk-row-title">{page.title || "Untitled"}</span>
                        <span className="wk-row-sub">
                          {pageText(page).slice(0, 60) || relativeDay(page.updatedAt)}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="wk-row-x"
                      aria-label={`Delete ${page.title || "Untitled"}`}
                      title="Delete page"
                      onClick={() => setDeleteTarget(page)}
                    >
                      ×
                    </button>
                  </div>
                ))
              : filteredFiles.map((file) => (
                  <button
                    key={file.id}
                    type="button"
                    className="wk-row"
                    onClick={(e) => openPreview(file, e.currentTarget)}
                  >
                    <span className="wk-row-ico">▤</span>
                    <span className="wk-row-main">
                      <span className="wk-row-title">{file.filename}</span>
                      <span className="wk-row-sub">
                        {formatBytes(file.size)} · {file.pageTitle || "Untitled"}
                      </span>
                    </span>
                  </button>
                ))}

            {view === "pages" && filteredPages.length === 0 ? (
              <p className="wk-empty">
                {query ? "No documents match." : "No documents yet — start one below."}
              </p>
            ) : null}
            {view === "files" && filteredFiles.length === 0 ? (
              <p className="wk-empty">
                {query ? "No files match." : "No files yet. Attach one inside a document."}
              </p>
            ) : null}
          </div>

          <div className="wk-rail-foot">
            <button type="button" className="btn" onClick={() => void createPage()} disabled={busy}>
              + New
            </button>
          </div>
        </aside>

        <div className="wk-paper-wrap">
          {!selected ? (
            <div className="wk-paper">
              <p className="wk-empty">
                {pages.length ? "Pick a document on the left." : "No documents yet. Create one to get started."}
              </p>
            </div>
          ) : (
            <article className="wk-paper">
              <div className="wk-title-row">
                <span className="wk-title-ico" aria-hidden="true">
                  {selected.icon || "◆"}
                </span>
                {mode === "edit" ? (
                  <input
                    ref={titleRef}
                    className="wk-title"
                    value={title}
                    aria-label="Document title"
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
                    }}
                  />
                ) : (
                  <h1 className="wk-title">{title || "Untitled"}</h1>
                )}
              </div>

              <div className="wk-meta">
                <span>{mode === "edit" ? "Editing" : "Reading"}</span>
                <span className="wk-meta-sep">·</span>
                <span>Updated {relativeDay(selected.updatedAt)}</span>
                <span className="wk-meta-sep">·</span>
                <span>
                  {selectedFiles.length} {selectedFiles.length === 1 ? "file" : "files"}
                </span>
              </div>

              {mode === "read" ? (
                <div className="wk-blocks">
                  {readBlocks.length === 0 ? (
                    <p className="wk-empty">This document is empty.</p>
                  ) : (
                    readBlocks.map((block, index) => (
                      <ReadBlock
                        key={`${selected.id}-${index}`}
                        block={block}
                        files={selectedFiles.filter((f) => block.type !== "attachment" || f.blockId === block.id)}
                        allFiles={selectedFiles}
                        onNavigate={navigateHref}
                        onPreview={openPreview}
                        onToggleTodo={() => toggleTodo(index)}
                      />
                    ))
                  )}
                </div>
              ) : (
                <div className="wk-blocks">
                  {blocks.map((block, index) => (
                    <EditBlock
                      key={`${selected.id}-e-${index}`}
                      block={block}
                      index={index}
                      total={blocks.length}
                      files={selectedFiles.filter((f) => block.type !== "attachment" || f.blockId === block.id)}
                      onChange={(next) => patchBlock(index, next)}
                      onRemove={() => removeBlock(index)}
                      onMove={(delta) => moveBlock(index, delta)}
                      onConvert={(type) => convertBlock(index, type)}
                      onPickMention={() => setMention({ index, tab: "page" })}
                      onUpload={(picked) =>
                        void uploadFiles(selected.id, block.type === "attachment" ? block.id : null, picked)
                      }
                      onRemoveFile={(att) => void removeAttachment(att)}
                      onPreview={openPreview}
                      onMergeBack={() => removeBlock(index)}
                      onReorderTo={(from, to) => moveBlock(from, to - from)}
                    />
                  ))}

                  <div className="wk-addbar">
                    <button type="button" className="wk-add" onClick={() => addBlock("paragraph")}>
                      + Add block
                    </button>
                    <select
                      aria-label="Block type to add"
                      defaultValue=""
                      onChange={(e) => {
                        if (e.target.value) addBlock(e.target.value as BlockType);
                        e.currentTarget.value = "";
                      }}
                    >
                      <option value="">Other type…</option>
                      {INSERT_TYPES.filter((t) => t !== "paragraph").map((t) => (
                        <option key={t} value={t}>
                          {TYPE_LABEL[t]}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className="wk-add"
                      onClick={() => setMention({ index: blocks.length, tab: "page" })}
                    >
                      @ Mention
                    </button>
                  </div>
                </div>
              )}
            </article>
          )}
        </div>
      </div>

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
          title="Delete document"
          message={`Delete “${deleteTarget.title || "Untitled"}” and its files? This cannot be undone.`}
          confirmLabel="Delete"
          onCancel={() => setDeleteTarget(null)}
          onConfirm={() => void deletePage(deleteTarget)}
        />
      ) : null}

      {mention ? (
        <MentionModal
          tab={mention.tab}
          onTab={(tab) => setMention({ ...mention, tab })}
          pages={pages}
          tasks={tasks}
          events={events}
          onPick={(href, label) => applyMention(href, label)}
          onClose={() => {
            const cur = blocks[mention.index];
            if (cur && cur.type === "shortcut" && !cur.href) removeBlock(mention.index);
            setMention(null);
          }}
        />
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------ read render */

function ReadBlock({
  block,
  files,
  allFiles,
  onNavigate,
  onPreview,
  onToggleTodo,
}: {
  block: PageBlock;
  files: PageAttachment[];
  allFiles: PageAttachment[];
  onNavigate: (href: string) => void;
  onPreview: (att: PageAttachment, opener: HTMLElement | null) => void;
  onToggleTodo: () => void;
}) {
  if (block.type === "paragraph") return <p className="wk-p">{block.text}</p>;
  if (block.type === "heading") {
    const level = block.level ?? 2;
    return <h2 className={`wk-h l${level}`}>{block.text || "\u00A0"}</h2>;
  }
  if (block.type === "todo") {
    return (
      <label className={`wk-todo${block.checked ? " done" : ""}`}>
        <input type="checkbox" checked={block.checked} onChange={onToggleTodo} />
        <span>{block.text || "\u00A0"}</span>
      </label>
    );
  }
  if (block.type === "bullet") {
    return (
      <ul className="wk-ul">
        <li className="wk-li">
          <span className="wk-li-dot" aria-hidden="true">
            •
          </span>
          <span>{block.text || "\u00A0"}</span>
        </li>
      </ul>
    );
  }
  if (block.type === "divider") return <hr className="wk-hr" />;
  if (block.type === "table") {
    const [head, ...rest] = block.rows;
    return (
      <table className="wk-table">
        {head ? (
          <thead>
            <tr>
              {head.map((cell, i) => (
                <th key={i}>{cell}</th>
              ))}
            </tr>
          </thead>
        ) : null}
        <tbody>
          {rest.map((row, r) => (
            <tr key={r}>
              {row.map((cell, c) => (
                <td key={c}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  }
  if (block.type === "shortcut") {
    if (!block.href) return <p className="wk-p">{block.label}</p>;
    const kind = pillKind(block.href);
    return (
      <button type="button" className="wk-pill" onClick={() => onNavigate(block.href)} title={block.href}>
        <span className="wk-pill-tag">{kind === "link" ? "LINK" : kind.toUpperCase()}</span>
        <span className="wk-pill-label">{block.label || block.href}</span>
      </button>
    );
  }
  /* attachment block: files joined on blockId (legacy page-level rows show as
     an empty block rather than pretending they belong to it) */
  const list = files.length ? files : allFiles.filter((f) => !f.blockId);
  return (
    <div className="wk-files">
      {list.length === 0 ? <p className="wk-empty">No files in this block.</p> : null}
      {list.map((att) => (
        <div key={att.id} className="wk-file">
          <span aria-hidden="true">▤</span>
          <span className="wk-file-main">
            <button
              type="button"
              className="wk-file-name"
              onClick={(e) => onPreview(att, e.currentTarget)}
              title={`Preview ${att.filename}`}
            >
              {att.filename}
            </button>
            <span className="wk-file-meta">{formatBytes(att.size)}</span>
          </span>
          <button type="button" className="wk-file-btn" onClick={(e) => onPreview(att, e.currentTarget)}>
            Preview
          </button>
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------ edit render */

function EditBlock({
  block,
  index,
  total,
  files,
  onChange,
  onRemove,
  onMove,
  onConvert,
  onPickMention,
  onUpload,
  onRemoveFile,
  onPreview,
  onMergeBack,
  onReorderTo,
}: {
  block: PageBlock;
  index: number;
  total: number;
  files: PageAttachment[];
  onChange: (next: PageBlock) => void;
  onRemove: () => void;
  onMove: (delta: number) => void;
  onConvert: (type: BlockType) => void;
  onPickMention: () => void;
  onUpload: (picked: File[]) => void;
  onRemoveFile: (att: PageAttachment) => void;
  onPreview: (att: PageAttachment, opener: HTMLElement | null) => void;
  onMergeBack: () => void;
  onReorderTo: (from: number, to: number) => void;
}) {
  const dragArmedRef = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [slash, setSlash] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const textValue = "text" in block ? block.text : block.type === "shortcut" ? block.label : "";

  const setText = (next: string) => {
    if (block.type === "shortcut") onChange({ ...block, label: next });
    else if ("text" in block) onChange({ ...block, text: next } as PageBlock);
  };

  return (
    <div
      className={`wk-edit-row${dragging ? " is-dragging" : ""}`}
      draggable={true}
      onDragStart={(e) => {
        if (!dragArmedRef.current) { e.preventDefault(); return; }
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", String(index));
        dragFrom = index;
        setDragging(true);
      }}
      onDragOver={(e) => {
        if (dragFrom >= 0) { e.preventDefault(); setDragOver(true); }
      }}
      onDrop={(e) => {
        e.preventDefault();
        if (dragFrom >= 0 && dragFrom !== index) onReorderTo(dragFrom, index);
      }}
      onDragEnd={() => {
        dragArmedRef.current = false;
        setDragging(false);
        setDragOver(false);
      }}
      onDragLeave={() => setDragOver(false)}
    >
      <span className="wk-gutter">
        <button
          type="button"
          className="wk-gbtn wk-handle"
          aria-label="Drag block"
          title="Drag to reorder"
          onMouseDown={() => { dragArmedRef.current = true; }}
          onMouseUp={() => { dragArmedRef.current = false; }}
        >
          ⠿
        </button>
        <button
          type="button"
          className="wk-gbtn"
          aria-label="Move up"
          onClick={() => onMove(-1)}
          disabled={index === 0}
        >
          ↑
        </button>
        <button
          type="button"
          className="wk-gbtn"
          aria-label="Move down"
          onClick={() => onMove(1)}
          disabled={index === total - 1}
        >
          ↓
        </button>
        <button type="button" className="wk-gbtn danger" aria-label="Delete block" onClick={onRemove}>
          ×
        </button>
      </span>

      {block.type === "divider" ? (
        <hr className="wk-hr" />
      ) : block.type === "table" ? (
        <TableEditor block={block} onChange={onChange} />
      ) : block.type === "todo" ? (
        <div className="wk-todo" style={{ flex: 1, alignItems: "flex-start" }}>
          <input
            type="checkbox"
            checked={block.checked}
            aria-label="Done"
            onChange={(e) => onChange({ ...block, checked: e.target.checked })}
          />
          <textarea
            className="wk-textarea"
            rows={1}
            value={block.text}
            placeholder="Checklist item"
            onChange={(e) => onChange({ ...block, text: e.target.value })}
            onInput={(e) => {
              const el = e.currentTarget;
              el.style.height = "auto";
              el.style.height = `${el.scrollHeight}px`;
            }}
          />
        </div>
      ) : block.type === "attachment" ? (
        <div
          className="wk-files"
          style={{
            flex: 1,
            margin: 0,
            border: dragOver ? "1px dashed var(--frost-ice-deep)" : "1px dashed transparent",
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            const picked = Array.from(e.dataTransfer.files ?? []);
            if (picked.length) onUpload(picked);
          }}
        >
          {files.map((att) => (
            <div key={att.id} className="wk-file">
              <span aria-hidden="true">▤</span>
              <span className="wk-file-main">
                <button type="button" className="wk-file-name" onClick={(e) => onPreview(att, e.currentTarget)}>
                  {att.filename}
                </button>
                <span className="wk-file-meta">{formatBytes(att.size)}</span>
              </span>
              <button type="button" className="wk-file-btn" onClick={(e) => onPreview(att, e.currentTarget)}>
                Open
              </button>
              <button type="button" className="wk-file-btn danger" onClick={() => onRemoveFile(att)}>
                Remove
              </button>
            </div>
          ))}
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <button type="button" className="wk-add" onClick={() => inputRef.current?.click()}>
              + Attach file
            </button>
            <input
              ref={inputRef}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                const picked = Array.from(e.target.files ?? []);
                e.currentTarget.value = "";
                if (picked.length) onUpload(picked);
              }}
            />
            <span className="wk-file-meta">or drop files here · 25 MB each</span>
          </div>
        </div>
      ) : block.type === "shortcut" ? (
        <div style={{ flex: 1, display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <input
            className="wk-input"
            style={{ flex: "1 1 180px" }}
            value={block.label}
            placeholder="Mention label"
            onChange={(e) => onChange({ ...block, label: e.target.value })}
          />
          <button type="button" className="wk-add" onClick={onPickMention}>
            Pick page / task / event
          </button>
          <span className="wk-pill-tag">{pillKind(block.href || "").toUpperCase()}</span>
          {block.href ? (
            <button
              type="button"
              className="wk-file-btn danger"
              onClick={() => onChange({ ...block, href: "" })}
              aria-label="Clear mention target"
            >
              Clear
            </button>
          ) : null}
        </div>
      ) : (
        <textarea
          className={`wk-textarea${block.type === "heading" ? ` h${block.level ?? 2}` : ""}`}
          rows={1}
          value={textValue}
          placeholder={
            block.type === "heading" ? "Heading" : block.type === "bullet" ? "Bullet" : "Write something…"
          }
          onChange={(e) => {
            const next = e.target.value;
            setText(next);
            setSlash(next.match(/^\/([^/ ]*)$/) ? next.slice(1) : null);
          }}
          onKeyDown={(e) => {
            if (slash !== null) {
              const q = slash.toLowerCase();
              const filtered = INSERT_TYPES.filter((t) => TYPE_LABEL[t].toLowerCase().includes(q));
              if (e.key === "Enter") {
                e.preventDefault();
                if (filtered.length) { onConvert(filtered[0]); }
                setSlash(null);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setSlash(null);
                return;
              }
            }
            /* Backspace on an empty text block deletes it and drops the caret
               into the block above, the way the old editor merged blocks. */
            if (e.key === "Backspace" && (e.currentTarget as HTMLTextAreaElement).value === "" && index > 0) {
              e.preventDefault();
              onMergeBack();
            }
          }}
          onInput={(e) => {
            const el = e.currentTarget;
            el.style.height = "auto";
            el.style.height = `${el.scrollHeight}px`;
          }}
        />
      )}

      {slash !== null && (
        <div className="wk-slash" role="listbox" aria-label="Insert block">
          {INSERT_TYPES.filter((t) => TYPE_LABEL[t].toLowerCase().includes(slash.toLowerCase()))
            .slice(0, 8)
            .map((t) => (
              <button
                key={t}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  onConvert(t);
                  setSlash(null);
                }}
              >
                {TYPE_LABEL[t]}
              </button>
            ))}
          {INSERT_TYPES.filter((t) => TYPE_LABEL[t].toLowerCase().includes(slash.toLowerCase()))
            .length === 0 && <span className="wk-slash-empty">No block matches</span>}
        </div>
      )}

      <select
        className="wk-type"
        aria-label="Change block type"
        value={block.type}
        onChange={(e) => onConvert(e.target.value as BlockType)}
      >
        {INSERT_TYPES.map((t) => (
          <option key={t} value={t}>
            {TYPE_LABEL[t]}
          </option>
        ))}
      </select>
    </div>
  );
}

function TableEditor({ block, onChange }: { block: TableBlock; onChange: (next: PageBlock) => void }) {
  const rows = block.rows.length ? block.rows : [["", "", ""]];
  const width = Math.max(...rows.map((r) => r.length), 1);
  const setCell = (r: number, c: number, value: string) => {
    const next = rows.map((row, ri) =>
      ri === r ? Array.from({ length: width }, (_, ci) => (ci === c ? value : row[ci] ?? "")) : row,
    );
    onChange({ type: "table", rows: next });
  };
  return (
    <div style={{ flex: 1, minWidth: 0 }}>
      <table className="wk-table">
        <tbody>
          {rows.map((row, r) => (
            <tr key={r}>
              {Array.from({ length: width }, (_, c) => (
                <td key={c}>
                  <input
                    className="wk-input"
                    style={{ fontSize: 12.5, padding: "2px 4px" }}
                    value={row[c] ?? ""}
                    onChange={(e) => setCell(r, c, e.target.value)}
                    placeholder={r === 0 ? "Header" : ""}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <button
        type="button"
        className="wk-file-btn"
        onClick={() => onChange({ type: "table", rows: [...rows, Array.from({ length: width }, () => "")] })}
      >
        + Row
      </button>{" "}
      <button
        type="button"
        className="wk-file-btn"
        onClick={() => onChange({ type: "table", rows: rows.map((r) => [...r, ""]) })}
      >
        + Column
      </button>
    </div>
  );
}

/* ------------------------------------------------------------- mention UI */

function MentionModal({
  tab,
  onTab,
  pages,
  tasks,
  events,
  onPick,
  onClose,
}: {
  tab: MentionTab;
  onTab: (tab: MentionTab) => void;
  pages: PageNode[];
  tasks: TaskOption[];
  events: EventOption[];
  onPick: (href: string, label: string) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="wk-modal-scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="wk-modal" role="dialog" aria-modal="true" aria-label="Mention a page, task or event">
        <div className="wk-modal-head">
          <span className="wk-modal-title">Mention</span>
          <div className="wk-tabs" style={{ marginLeft: 12, width: 220 }}>
            {(["page", "task", "event"] as MentionTab[]).map((t) => (
              <button
                key={t}
                type="button"
                className={`wk-tab${tab === t ? " on" : ""}`}
                onClick={() => onTab(t)}
              >
                {t === "page" ? "Pages" : t === "task" ? "Tasks" : "Events"}
              </button>
            ))}
          </div>
          <button type="button" className="wk-modal-x" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <div className="wk-modal-body">
          {tab === "page"
            ? pages.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="wk-hit"
                  onClick={() => onPick(`page:${p.id}`, p.title || "Untitled")}
                >
                  <span className="wk-hit-title">
                    <span>{p.icon || "◆"}</span>
                    <span>{p.title || "Untitled"}</span>
                  </span>
                </button>
              ))
            : null}
          {tab === "task"
            ? tasks.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className="wk-hit"
                  onClick={() => onPick(`task:${t.id}`, t.title)}
                >
                  <span className="wk-hit-title">
                    <span className="wk-hit-tag">TASK</span>
                    <span>{t.title}</span>
                  </span>
                </button>
              ))
            : null}
          {tab === "event"
            ? events.map((e) => (
                <button
                  key={e.id}
                  type="button"
                  className="wk-hit"
                  onClick={() => onPick(`event:${e.id}`, e.title)}
                >
                  <span className="wk-hit-title">
                    <span className="wk-hit-tag">EVENT</span>
                    <span>{e.title}</span>
                  </span>
                  <span className="wk-hit-snip">{e.startsAt ? relativeDay(e.startsAt) : ""}</span>
                </button>
              ))
            : null}
          {(tab === "page" && pages.length === 0) ||
          (tab === "task" && tasks.length === 0) ||
          (tab === "event" && events.length === 0) ? (
            <p className="wk-modal-empty">
              {tab === "task" ? "No tasks found." : tab === "event" ? "No events found." : "No pages yet."}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export default WorkspacePage;
