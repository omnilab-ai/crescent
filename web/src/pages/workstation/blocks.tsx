import { useEffect, useRef, useState } from "react";
import type { PageAttachment, PageBlock, TableBlock } from "../../types";
import { useI18n } from "../../i18n";
import { fileKind, fileMeta, formatBytes } from "./model";

/* ==========================================================================
   Block rendering for the Studio editor. One block is "open" at a time
   (click to edit), so a document reads at its designed type sizes — an
   always-on textarea would be forced to 16px by the phone zoom guard.
   ========================================================================== */

export const BLOCK_CSS = `
.wk-block { position: relative; padding: 3px 0; }
.wk-block-hit { cursor: text; }
.wk-block-hit:focus-visible { outline: 2px solid var(--frost-glow); outline-offset: 3px; border-radius: 4px; }
.wk-blk-p { margin: 0 0 12px; max-width: 62ch; font-size: 13.4px; line-height: 1.7; color: rgba(15, 23, 42, 0.86); white-space: pre-wrap; overflow-wrap: anywhere; }
.wk-blk-h { margin: 14px 0 7px; font-family: var(--font-sans); font-size: 16.5px; font-weight: 500; letter-spacing: -0.01em; line-height: 1.35; color: var(--frost-ink); overflow-wrap: anywhere; }
.wk-blk-h.l1 { font-size: 19px; }
.wk-blk-h.l3 { font-size: 14.5px; }
.wk-blk-ul { list-style: none; margin: 0 0 10px; padding: 0; }
.wk-blk-li { display: flex; gap: 8px; max-width: 62ch; font-size: 13.4px; line-height: 1.7; color: rgba(15, 23, 42, 0.86); }
.wk-blk-dot { color: var(--frost-ink-3); flex: none; }
.wk-blk-todo { display: flex; align-items: flex-start; gap: 9px; padding: 4px 0; max-width: 62ch; font-size: 13.2px; line-height: 1.6; color: rgba(15, 23, 42, 0.86); }
.wk-blk-box { flex: none; width: 14px; height: 14px; margin-top: 4px; border: 1.5px solid rgba(15, 23, 42, 0.26); border-radius: 4px; background: #fff; display: grid; place-items: center; padding: 0; cursor: pointer; }
.wk-blk-box svg { width: 9px; height: 9px; opacity: 0; }
.wk-blk-todo.done .wk-blk-box { background: var(--frost-teal); border-color: var(--frost-teal); }
.wk-blk-todo.done .wk-blk-box svg { opacity: 1; }
.wk-blk-todo.done .wk-blk-text { color: var(--frost-ink-3); text-decoration: line-through; }
.wk-blk-text { overflow-wrap: anywhere; }
.wk-blk-hr { border: 0; border-top: 1px solid var(--frost-hair); margin: 18px 0; }
.wk-blk-quote { position: relative; display: flex; gap: 11px; padding: 11px 13px; margin: 6px 0 14px; max-width: 62ch; border: 1px solid rgba(14, 165, 233, 0.22); border-radius: 10px; background: linear-gradient(180deg, #f6fbff, #eef8ff); }
.wk-blk-quote .bar { flex: none; width: 2.5px; border-radius: 2px; background: #0ea5e9; }
.wk-blk-quote p { margin: 0; font-size: 13px; line-height: 1.65; color: rgba(15, 23, 42, 0.8); overflow-wrap: anywhere; }
.wk-blk-table { width: 100%; max-width: 520px; border-collapse: collapse; margin: 4px 0 12px; }
.wk-blk-table th { padding: 0 10px 6px 0; border-bottom: 1px solid var(--frost-hair); text-align: left; font-family: var(--frost-mono); font-size: 8.5px; font-weight: 500; letter-spacing: 0.1em; text-transform: uppercase; color: rgba(15, 23, 42, 0.56); }
.wk-blk-table td { padding: 7px 10px 7px 0; border-bottom: 1px solid var(--frost-hair-soft); font-size: 12.4px; color: rgba(15, 23, 42, 0.84); vertical-align: top; overflow-wrap: anywhere; }
.wk-blk-table td.num { font-family: var(--frost-mono); font-size: 11.5px; text-align: right; padding-right: 12px; }
.wk-blk-table input { width: 100%; min-width: 40px; border: 1px solid transparent; border-radius: 5px; padding: 3px 5px; font: inherit; font-size: 12.2px; color: var(--frost-ink); background: transparent; }
.wk-blk-table input:hover { border-color: var(--frost-hair); }
.wk-blk-table input:focus { border-color: var(--frost-ice-deep); background: #fff; outline: none; }
.wk-blk-table th input { font-family: var(--frost-mono); font-size: 9px; letter-spacing: 0.08em; text-transform: uppercase; }
.wk-blk-tabletools { display: flex; flex-wrap: wrap; gap: 4px; margin: 2px 0 12px; }
.wk-blk-tabletools button { height: 24px; padding: 0 8px; border: 1px solid var(--frost-hair); border-radius: 6px; background: #fff; font-family: var(--frost-mono); font-size: 8.5px; letter-spacing: 0.04em; color: var(--frost-ink-2); cursor: pointer; }
.wk-blk-tabletools button:hover { border-color: var(--frost-ice-deep); color: var(--frost-ice-deep); }
.wk-blk-pill { display: inline-flex; align-items: center; gap: 7px; max-width: 100%; padding: 4px 9px; margin: 2px 0 8px; border: 1px solid rgba(14, 165, 233, 0.24); border-radius: 8px; background: var(--frost-ice-wash); color: var(--frost-ink); font-size: 12.2px; cursor: pointer; }
.wk-blk-pill:hover { background: var(--frost-ice-wash-2); }
.wk-blk-pill .k { font-family: var(--frost-mono); font-size: 7.5px; letter-spacing: 0.09em; color: var(--frost-ice-deep); }
.wk-blk-pill .t { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* link element: pill + edit + remove, so an existing link is never a dead end */
.wk-shortcut { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; max-width: 100%; margin: 2px 0 8px; }
.wk-shortcut .wk-blk-pill { margin: 0; }
.wk-sbtn { flex: none; height: 24px; padding: 0 8px; border: 1px solid var(--frost-hair); border-radius: 8px; background: var(--frost-panel-flat); font-family: var(--frost-mono); font-size: 7.5px; font-weight: 600; letter-spacing: 0.09em; text-transform: uppercase; color: var(--frost-ink-3); cursor: pointer; }
.wk-sbtn:hover { border-color: var(--frost-ice-deep); background: var(--frost-ice-wash); color: var(--frost-ice-deep); }
.wk-sbtn.danger:hover { border-color: var(--frost-rose); background: var(--frost-rose-wash); color: var(--frost-rose); }
.wk-blk-att { display: flex; align-items: center; gap: 9px; max-width: 520px; padding: 9px 11px; margin-bottom: 8px; border: 1px solid var(--frost-hair); border-radius: 10px; background: #fff; }
.wk-blk-att .fi { flex: none; width: 26px; height: 26px; border-radius: 7px; background: #f1f5f9; display: grid; place-items: center; font-family: var(--frost-mono); font-size: 7.5px; letter-spacing: 0.04em; color: var(--frost-ink-2); }
.wk-blk-att .nm { font-size: 12.2px; font-weight: 520; color: var(--frost-ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wk-blk-att .mt { font-family: var(--frost-mono); font-size: 8px; letter-spacing: 0.04em; color: var(--frost-ink-3); margin-top: 2px; }
.wk-blk-att .open { margin-left: auto; flex: none; border: 0; background: transparent; font-family: var(--frost-mono); font-size: 8px; letter-spacing: 0.09em; text-transform: uppercase; color: var(--frost-ice-deep); cursor: pointer; padding: 4px 2px; }
.wk-blk-att .open.danger { color: var(--frost-ink-3); }
.wk-blk-att .open.danger:hover { color: #b91c1c; }
/* Image attachments get a real thumbnail above their row: same hairline and
   radius as the row itself, capped so a tall photo never owns the page. */
.wk-blk-thumb { display: block; width: fit-content; max-width: 520px; margin: 0 0 8px; padding: 0; border: 1px solid var(--frost-hair); border-radius: 10px; background: #fff; overflow: hidden; cursor: zoom-in; line-height: 0; }
.wk-blk-thumb img { display: block; max-width: 100%; max-height: 260px; object-fit: contain; }
.wk-blk-thumb:hover { border-color: var(--frost-ice-deep); }
.wk-blk-thumb:focus-visible { outline: 2px solid var(--frost-glow); outline-offset: 3px; }

/* phone: the marks stay 14px but the hit areas grow to a thumb-sized box */
@media (max-width: 900px) {
  .wk-blk-box { position: relative; }
  .wk-blk-box::after { content: ""; position: absolute; inset: -9px; border-radius: 8px; }
  .wk-blk-att .open { min-height: 34px; padding: 8px 7px; font-size: 8.5px; }
  .wk-blk-att .open + .open { margin-left: 0; }
  .wk-sbtn { min-height: 34px; padding: 8px 10px; font-size: 8.5px; }
}
.wk-blk-drop { display: flex; align-items: center; gap: 8px; max-width: 520px; padding: 9px 11px; border: 1px dashed var(--frost-hair); border-radius: 9px; font-size: 12px; color: var(--frost-ink-3); }
.wk-blk-drop.over { border-color: var(--frost-ice-deep); background: var(--frost-ice-wash); color: var(--frost-ice-deep); }
.wk-blk-drop button { border: 0; background: transparent; color: var(--frost-ice-deep); font-size: 12px; cursor: pointer; padding: 2px 0; }
.wk-blk-input { display: block; width: 100%; max-width: 62ch; border: 0; outline: none; padding: 0; margin: 0 0 12px; resize: none; overflow: hidden; background: transparent; color: rgba(15, 23, 42, 0.9); font-family: inherit; font-size: 13.4px; line-height: 1.7; }
.wk-blk-input.h { margin: 14px 0 7px; font-size: 16.5px; font-weight: 500; letter-spacing: -0.01em; line-height: 1.35; color: var(--frost-ink); }
.wk-blk-input.quote { margin: 0; font-size: 13px; line-height: 1.65; }
.wk-blk-input::placeholder { color: var(--frost-ink-3); }
.wk-blk-empty { font-size: 12.8px; color: var(--frost-ink-3); margin: 0 0 10px; }
`;

/* ------------------------------------------------------------------ types */

type PillKind = "page" | "folder" | "task" | "event" | "link";

export function pillKind(href: string): PillKind {
  if (href.startsWith("page:") || href.startsWith("/docs?page=")) return "page";
  if (href.startsWith("folder:")) return "folder";
  if (href.startsWith("task:") || href.startsWith("/kanban?card=")) return "task";
  if (href.startsWith("event:") || href.startsWith("/chronology?event=")) return "event";
  return "link";
}

export function pageIdOf(href: string): string | null {
  if (href.startsWith("page:")) return href.slice(5);
  if (href.startsWith("/docs?page=")) return href.slice("/docs?page=".length);
  return null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

/** The four image types the docs upload allowlist accepts. */
const IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** True only for the raster types a browser can show inline. SVG is not on the
    upload allowlist and never becomes an <img> here. */
export function isImageAttachment(att: PageAttachment): boolean {
  return IMAGE_MIMES.has((att.mime || "").trim().toLowerCase());
}

/** The file endpoint with the disposition that makes <img> render the bytes. */
export function attachmentFileUrl(id: string): string {
  return `/api/user/attachments/${encodeURIComponent(id)}/file?inline=1`;
}

/** Thumbnail above an image attachment's row; click opens the normal preview. */
function AttachmentThumb({
  att,
  onPreview,
}: {
  att: PageAttachment;
  onPreview: (att: PageAttachment, opener: HTMLElement | null) => void;
}) {
  return (
    <button
      type="button"
      className="wk-blk-thumb"
      onClick={(e) => onPreview(att, e.currentTarget)}
    >
      <img src={attachmentFileUrl(att.id)} alt={att.filename} loading="lazy" />
    </button>
  );
}

/**
 * Coerce stored content into the flat family. Rows from the retired editor
 * (`columns` lanes, `database` links) and unknown shapes are dropped so a
 * corrupt page can never crash the reader.
 */
export function normalizeContent(raw: unknown): PageBlock[] {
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
      out.push({
        type: "todo",
        text: typeof b.text === "string" ? b.text : "",
        checked: b.checked === true,
      });
    } else if (type === "bullet") {
      out.push({ type: "bullet", text: typeof b.text === "string" ? b.text : "" });
    } else if (type === "quote") {
      out.push({ type: "quote", text: typeof b.text === "string" ? b.text : "" });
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
  }
  return out;
}

/* ------------------------------------------------------------- text input */

function useAutoGrow(value: string) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  return ref;
}

/* ------------------------------------------------------------ table editor */

function TableEditor({ block, onChange }: { block: TableBlock; onChange: (next: PageBlock) => void }) {
  const { t } = useI18n();
  const rows = block.rows.length ? block.rows : [["", "", ""]];
  const width = Math.max(...rows.map((r) => r.length), 1);
  const commit = (next: string[][]) => onChange({ type: "table", rows: next });

  const setCell = (r: number, c: number, value: string) => {
    commit(
      rows.map((row, ri) =>
        ri === r ? Array.from({ length: width }, (_, ci) => (ci === c ? value : row[ci] ?? "")) : row,
      ),
    );
  };

  return (
    <>
      <table className="wk-blk-table">
        <tbody>
          {rows.map((row, r) => (
            <tr key={r}>
              {Array.from({ length: width }, (_, c) => (
                <td key={c} className={r > 0 ? "num" : undefined}>
                  <input
                    value={row[c] ?? ""}
                    placeholder={r === 0 ? t("ws.block.header") : ""}
                    aria-label={
                      r === 0
                        ? t("ws.block.colHeader", { n: c + 1 })
                        : t("ws.block.rowCol", { r, c: c + 1 })
                    }
                    onChange={(e) => setCell(r, c, e.target.value)}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="wk-blk-tabletools">
        <button type="button" onClick={() => commit([...rows, Array.from({ length: width }, () => "")])}>
          ＋ row
        </button>
        <button type="button" onClick={() => commit(rows.map((r) => [...r, ""]))}>
          ＋ col
        </button>
        <button
          type="button"
          disabled={rows.length <= 1}
          onClick={() => commit(rows.slice(0, -1))}
        >
          − row
        </button>
        <button
          type="button"
          disabled={width <= 1}
          onClick={() => commit(rows.map((r) => r.slice(0, -1)))}
        >
          − col
        </button>
      </div>
    </>
  );
}

/* ---------------------------------------------------------------- one block */

type Props = {
  block: PageBlock;
  files: PageAttachment[];
  editing: boolean;
  onEdit: () => void;
  onChange: (next: PageBlock) => void;
  onDone: () => void;
  onToggleTodo: () => void;
  onPreview: (att: PageAttachment, opener: HTMLElement | null) => void;
  onRemoveAttachment: (att: PageAttachment) => void;
  onUpload: (blockId: string | null, picked: File[]) => void;
  onOpenHref: (href: string) => void;
  /** Remove this block — the gutter × and the link row both call it. */
  onRemove: () => void;
  /** Enter inside a text block: split and continue below. */
  onSplit: () => void;
  /** Backspace in an empty text block: swallow this row. */
  onBackspaceEmpty: () => void;
};

export function BlockView({
  block,
  files,
  editing,
  onEdit,
  onChange,
  onDone,
  onToggleTodo,
  onPreview,
  onRemoveAttachment,
  onUpload,
  onOpenHref,
  onRemove,
  onSplit,
  onBackspaceEmpty,
}: Props) {
  const { t } = useI18n();
  const text = "text" in block ? block.text : "";
  const areaRef = useAutoGrow(text);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const [dropOver, setDropOver] = useState(false);

  const textArea = (kind: "p" | "h" | "quote", placeholder: string) => (
    <textarea
      ref={areaRef}
      className={`wk-blk-input${kind === "h" ? " h" : kind === "quote" ? " quote" : ""}`}
      rows={1}
      autoFocus
      value={text}
      placeholder={placeholder}
      aria-label={placeholder}
      onChange={(e) => {
        const next = e.target.value;
        if (block.type === "paragraph" || block.type === "heading" || block.type === "bullet" || block.type === "todo" || block.type === "quote") {
          onChange({ ...block, text: next });
        }
      }}
      onBlur={onDone}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onDone();
          return;
        }
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          onSplit();
          return;
        }
        if (e.key === "Backspace" && text === "") {
          e.preventDefault();
          onBackspaceEmpty();
        }
      }}
    />
  );

  if (block.type === "divider") return <hr className="wk-blk-hr" />;

  if (block.type === "table") {
    if (editing) return <TableEditor block={block} onChange={onChange} />;
    const [head, ...rest] = block.rows;
    return (
      <div className="wk-block-hit" onClick={onEdit} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && onEdit()}>
        <table className="wk-blk-table">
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
                  <td key={c} className={c > 0 && /^[\d.,%m s]+$/i.test(cell.replace(/[^\w.,% ]/g, "")) ? "num" : undefined}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  if (block.type === "quote") {
    if (editing) {
      return (
        <div className="wk-blk-quote">
          <span className="bar" aria-hidden="true" />
          {textArea("quote", "A line worth calling out")}
        </div>
      );
    }
    return (
      <div className="wk-blk-quote wk-block-hit" onClick={onEdit} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && onEdit()}>
        <span className="bar" aria-hidden="true" />
        <p>{block.text || "\u00A0"}</p>
      </div>
    );
  }

  if (block.type === "todo") {
    return (
      <div className={`wk-blk-todo${block.checked ? " done" : ""}`}>
        <button
          type="button"
          role="checkbox"
          aria-checked={block.checked}
          aria-label={block.checked ? t("ws.block.markNotDone") : t("ws.block.markDone")}
          className="wk-blk-box"
          onClick={onToggleTodo}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="3.4" aria-hidden="true">
            <path d="M5 13l4 4L19 7" />
          </svg>
        </button>
        {editing ? (
          textArea("p", t("ws.block.checklistItem"))
        ) : (
          <span
            className="wk-blk-text wk-block-hit"
            onClick={onEdit}
            tabIndex={0}
            onKeyDown={(e) => e.key === "Enter" && onEdit()}
            style={{ flex: 1, minWidth: 0 }}
          >
            {block.text || "\u00A0"}
          </span>
        )}
      </div>
    );
  }

  if (block.type === "bullet") {
    if (editing) {
      return (
        <div className="wk-blk-todo" style={{ alignItems: "flex-start" }}>
          <span className="wk-blk-dot" aria-hidden="true">
            •
          </span>
          {textArea("p", t("ws.block.listItem"))}
        </div>
      );
    }
    return (
      <ul className="wk-blk-ul">
        <li className="wk-blk-li wk-block-hit" onClick={onEdit} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && onEdit()}>
          <span className="wk-blk-dot" aria-hidden="true">
            •
          </span>
          <span className="wk-blk-text">{block.text || "\u00A0"}</span>
        </li>
      </ul>
    );
  }

  if (block.type === "heading") {
    const level = block.level ?? 2;
    if (editing) return textArea("h", t("ws.block.sectionHeading"));
    return (
      <h2 className={`wk-blk-h l${level} wk-block-hit`} onClick={onEdit} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && onEdit()}>
        {block.text || "\u00A0"}
      </h2>
    );
  }

  if (block.type === "shortcut") {
    /* One row: the pill opens the target, and the two controls beside it make
       the element editable at last — change where it points, or drop it. */
    if (!block.href) {
      return (
        <span className="wk-shortcut">
          <button type="button" className="wk-blk-pill" onClick={onEdit}>
            <span className="k">LINK</span>
            <span className="t">Pick a page, card or event…</span>
          </button>
          <button type="button" className="wk-sbtn danger" onClick={onRemove}>
            {t("ws.block.remove")}
          </button>
        </span>
      );
    }
    const kind = pillKind(block.href);
    return (
      <span className="wk-shortcut">
        <button
          type="button"
          className="wk-blk-pill"
          onClick={() => onOpenHref(block.href)}
          title={block.href}
        >
          <span className="k">{kind.toUpperCase()}</span>
          <span className="t">{block.label || block.href}</span>
        </button>
        <button type="button" className="wk-sbtn" onClick={onEdit}>
          {t("common.edit")}
        </button>
        <button type="button" className="wk-sbtn danger" onClick={onRemove}>
          {t("ws.block.remove")}
        </button>
      </span>
    );
  }

  if (block.type === "attachment") {
    const mine = files.filter((f) => f.blockId === block.id);
    return (
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDropOver(true);
        }}
        onDragLeave={() => setDropOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDropOver(false);
          const picked = Array.from(e.dataTransfer.files ?? []);
          if (picked.length) onUpload(block.id, picked);
        }}
      >
        {mine.map((att) => (
          <div key={att.id}>
            {isImageAttachment(att) ? <AttachmentThumb att={att} onPreview={onPreview} /> : null}
            <div className="wk-blk-att">
              <span className="fi" aria-hidden="true">
                {fileKind(att)}
              </span>
              <span style={{ minWidth: 0 }}>
                <span className="nm" title={att.filename} style={{ display: "block" }}>
                  {att.filename}
                </span>
                <span className="mt">{fileMeta(att, t)}</span>
              </span>
              <button type="button" className="open" onClick={(e) => onPreview(att, e.currentTarget)}>
                {t("ws.block.open")}
              </button>
              <button
                type="button"
                className="open danger"
                onClick={() => onRemoveAttachment(att)}
                aria-label={t("ws.removeFile", { name: att.filename })}
              >
                {t("ws.block.remove")}
              </button>
            </div>
          </div>
        ))}
        <div className={`wk-blk-drop${dropOver ? " over" : ""}`}>
          <button type="button" onClick={() => fileInput.current?.click()}>
            {mine.length ? t("ws.block.anotherFile") : t("ws.block.addFile")}
          </button>
          <span>
            {mine.length
              ? t("ws.block.sizeHint", { count: mine.length })
              : t("ws.block.dropHint")}
          </span>
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const picked = Array.from(e.target.files ?? []);
              e.currentTarget.value = "";
              if (picked.length) onUpload(block.id, picked);
            }}
          />
        </div>
      </div>
    );
  }

  /* paragraph */
  if (editing) return textArea("p", t("ws.block.writeSomething"));
  if (!block.text) {
    return (
      <p className="wk-blk-empty wk-block-hit" onClick={onEdit} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && onEdit()}>
        {t("ws.block.writeSomething")}
      </p>
    );
  }
  return (
    <p className="wk-blk-p wk-block-hit" onClick={onEdit} tabIndex={0} onKeyDown={(e) => e.key === "Enter" && onEdit()}>
      {block.text}
    </p>
  );
}

/** File rows for the page that belong to no block (legacy, page-level drops). */
export function LooseFiles({
  files,
  onPreview,
  onRemove,
}: {
  files: PageAttachment[];
  onPreview: (att: PageAttachment, opener: HTMLElement | null) => void;
  onRemove: (att: PageAttachment) => void;
}) {
  const { t } = useI18n();
  if (files.length === 0) return null;
  return (
    <div>
      {files.map((att) => (
        <div key={att.id}>
          {isImageAttachment(att) ? <AttachmentThumb att={att} onPreview={onPreview} /> : null}
          <div className="wk-blk-att">
            <span className="fi" aria-hidden="true">
              {fileKind(att)}
            </span>
            <span style={{ minWidth: 0 }}>
              <span className="nm" title={att.filename} style={{ display: "block" }}>
                {att.filename}
              </span>
              <span className="mt">
                {fileKind(att)} · {formatBytes(att.size)}
              </span>
            </span>
            <button type="button" className="open" onClick={(e) => onPreview(att, e.currentTarget)}>
              {t("ws.block.open")}
            </button>
            <button
              type="button"
              className="open danger"
              onClick={() => onRemove(att)}
              aria-label={t("ws.removeFile", { name: att.filename })}
            >
              {t("ws.block.remove")}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
