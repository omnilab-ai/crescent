import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PageAttachment, PageNode } from "../../types";
import { LinksSection } from "../../components/LinkChips";
import { useI18n } from "../../i18n";
import {
  fileKind,
  formatBytes,
  folderNameOf,
  type StudioFolder,
} from "./model";

/* ==========================================================================
   Page info rail — the properties, files, history and links of ONE page.
   Every value here is derived from the page row, its attachments or the
   shortcut blocks inside it; nothing is decorative.

   The Status field is gone (it was never a workstation fact). Tags open a
   dropdown backed by the workstation's own vocabulary — a separate prefs
   collection, so editing here can never touch a Mission Control card.
   ========================================================================== */

export const INFO_CSS = `
.wk-info-body { padding: 13px 13px 16px; display: flex; flex-direction: column; gap: 4px; overflow: auto; }
.wk-info-body::-webkit-scrollbar { width: 0; }
.wk-info-sec { border-top: 1px solid var(--frost-hair-soft); padding: 11px 0 5px; }
.wk-info-sec:first-child { border-top: 0; padding-top: 2px; }
.wk-info-lbl { display: block; margin-bottom: 7px; font-family: var(--frost-mono); font-size: 8px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--frost-ink-3); }
.wk-info-prop { display: flex; align-items: center; gap: 8px; padding: 3px 0; font-size: 11.4px; color: var(--frost-ink-2); min-height: 24px; }
.wk-info-prop > b { margin-left: auto; color: var(--frost-ink); font-weight: 500; font-size: 11.4px; max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wk-info-prop select { margin-left: auto; border: 0; background: transparent; color: var(--frost-ink); font: inherit; font-weight: 500; text-align: right; cursor: pointer; outline: none; padding: 2px 0; }
.wk-info-prop select:focus-visible { box-shadow: 0 0 0 3px var(--frost-glow); border-radius: 4px; }
.wk-info-tags { display: flex; flex-wrap: wrap; gap: 4px; margin-left: auto; justify-content: flex-end; }
.wk-info-tag { display: inline-flex; align-items: center; gap: 3px; padding: 1px 4px 1px 6px; border-radius: 4px; background: var(--frost-panel-3); color: var(--frost-ink-2); font-size: 10.4px; }
.wk-info-tag button { border: 0; background: transparent; color: var(--frost-ink-3); font-size: 11px; line-height: 1; padding: 0 1px; cursor: pointer; }
.wk-info-tag button:hover { color: var(--frost-rose); }
.wk-info-addtag { border: 1px dashed var(--frost-hair); border-radius: 4px; background: transparent; color: var(--frost-ink-3); font-size: 10.4px; padding: 1px 6px; cursor: pointer; }
.wk-info-addtag:hover, .wk-info-addtag.on { border-color: var(--frost-ice-deep); color: var(--frost-ice-deep); background: var(--frost-ice-wash); border-style: solid; }
.wk-info-none { font-size: 11px; color: var(--frost-ink-3); padding: 3px 0; }
.wk-info-file { display: flex; align-items: center; gap: 7px; width: 100%; padding: 6px 0; border: 0; border-top: 1px solid var(--frost-hair-soft); background: transparent; text-align: left; cursor: pointer; color: var(--frost-ink-2); font-size: 11.4px; }
.wk-info-file:hover { color: var(--frost-ink); }
.wk-info-file:first-of-type { border-top: 0; }
.wk-info-file .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.wk-info-file .sz { margin-left: auto; flex: none; font-family: var(--frost-mono); font-size: 8px; color: var(--frost-ink-3); }
.wk-info-hist { display: flex; gap: 8px; padding: 5px 0; font-size: 11.2px; color: var(--frost-ink-2); }
.wk-info-hist .d { flex: none; width: 42px; font-family: var(--frost-mono); font-size: 8px; letter-spacing: 0.04em; color: var(--frost-ink-3); padding-top: 2px; }
.wk-info-links { padding-top: 4px; }

/* the workstation tag dropdown — portalled so the rail can never clip it */
.wk-tagsheet { position: fixed; z-index: 76; width: 252px; max-height: min(70vh, 460px); display: flex; flex-direction: column; border: 1px solid var(--frost-hair); border-radius: 10px; background: var(--frost-panel-flat); box-shadow: 0 26px 50px -30px rgba(15, 23, 42, 0.5); overflow: hidden; }
.wk-ts-search { flex: none; display: flex; align-items: center; gap: 8px; height: 38px; padding: 0 9px 0 10px; border-bottom: 1px solid var(--frost-hair); background: var(--frost-panel-2); }
.wk-ts-search svg { width: 13px; height: 13px; flex: none; color: var(--frost-ink-3); }
.wk-ts-search input { flex: 1 1 auto; min-width: 0; height: 100%; border: 0; outline: 0; background: transparent; font: inherit; font-size: 12.5px; color: var(--frost-ink); }
.wk-ts-search input::placeholder { color: var(--frost-ink-3); }
.wk-ts-search .esc { flex: none; display: inline-flex; align-items: center; justify-content: center; height: 16px; padding: 0 5px; border: 1px solid var(--frost-hair); border-radius: 4px; background: var(--frost-panel-flat); font-family: var(--frost-mono); font-size: 7.5px; letter-spacing: 0.08em; line-height: 1; color: var(--frost-ink-3); }
.wk-ts-meta { flex: none; display: flex; align-items: center; gap: 6px; padding: 7px 10px 5px; font-family: var(--frost-mono); font-size: 7px; letter-spacing: 0.13em; text-transform: uppercase; color: var(--frost-ink-3); }
.wk-ts-meta .own { margin-left: auto; padding: 1px 5px; border-radius: 4px; background: var(--frost-ice-wash); color: var(--frost-ice-deep); letter-spacing: 0.09em; }
.wk-ts-list { flex: 1; min-height: 0; overflow: auto; padding: 0 5px 5px; display: grid; gap: 1px; }
.wk-tsrow { display: flex; align-items: center; gap: 8px; min-height: 31px; padding: 0 7px; border: 1px solid transparent; border-radius: 6px; cursor: pointer; }
.wk-tsrow:hover { background: var(--frost-ice-wash); border-color: rgba(14, 165, 233, 0.28); }
.wk-tsrow .sw { width: 13px; height: 13px; flex: none; border-radius: 4px; background: var(--frost-ice); box-shadow: inset 0 0 0 1px rgba(15, 23, 42, 0.14); }
.wk-tsrow .sw.teal { background: var(--frost-teal); }
.wk-tsrow .sw.amber { background: var(--frost-amber); }
.wk-tsrow .sw.rose { background: var(--frost-rose); }
.wk-tsrow .sw.violet { background: var(--frost-violet); }
.wk-tsrow .nm { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--frost-mono); font-size: 9.5px; font-weight: 600; letter-spacing: 0.1em; text-transform: uppercase; color: var(--frost-ink-2); }
.wk-tsrow.on .nm { color: var(--frost-ink); }
.wk-tsrow .meta { flex: none; font-family: var(--frost-mono); font-size: 7.6px; letter-spacing: 0.06em; color: var(--frost-ink-3); }
.wk-tsrow .tick { flex: none; width: 11px; height: 11px; color: var(--frost-ice-deep); }
.wk-tsrow .tr { flex: none; width: 22px; height: 22px; display: none; place-items: center; border: 0; border-radius: 4px; background: transparent; color: var(--frost-ink-3); cursor: pointer; }
.wk-tsrow .tr svg { width: 12px; height: 12px; }
.wk-tsrow:hover .tr { display: grid; }
.wk-tsrow:hover .meta { display: none; }
.wk-tsrow .tr:hover { color: var(--frost-rose); background: var(--frost-rose-wash); }
.wk-tsnew { flex: none; display: flex; align-items: center; gap: 7px; height: 30px; margin: 3px 5px 0; padding: 0 8px; border-radius: 6px; border: 1px dashed rgba(14, 165, 233, 0.42); background: rgba(14, 165, 233, 0.05); font-family: var(--frost-mono); font-size: 9px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; color: var(--frost-ice-deep); cursor: pointer; }
.wk-tsfoot { flex: none; display: flex; align-items: center; gap: 8px; padding: 7px 10px; border-top: 1px solid var(--frost-hair); font-family: var(--frost-mono); font-size: 7px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--frost-ink-3); }
.wk-tsfoot .manage { margin-left: auto; padding: 0; border: 0; background: transparent; font: inherit; letter-spacing: 0.1em; text-transform: uppercase; color: var(--frost-ice-deep); cursor: pointer; }
.wk-tsfoot .manage:hover { color: var(--frost-ink); }
.wk-tsfoot .manage.on { color: var(--frost-ink); }
/* Manage… pins the trash buttons open: hover does not exist on a touch row. */
.wk-tagsheet.managing .wk-tsrow { min-height: 44px; }
.wk-tagsheet.managing .wk-tsrow .tr { display: grid; width: 32px; height: 32px; }
.wk-tagsheet.managing .wk-tsrow .meta { display: none; }
.wk-tsnote { flex: none; padding: 6px 10px 8px; border-top: 1px dashed var(--frost-hair-soft); background: rgba(15, 23, 42, 0.015); font-size: 9.4px; line-height: 1.45; color: var(--frost-ink-3); }
.wk-tsnote b { color: var(--frost-ink-2); font-weight: 600; }
.wk-ts-empty { padding: 14px 10px; text-align: center; font-size: 10.6px; color: var(--frost-ink-3); }
`;

type Props = {
  page: PageNode;
  folderId: string | null;
  folders: StudioFolder[];
  tags: string[];
  /** The workstation's own vocabulary. */
  tagLibrary: string[];
  tagCounts: Record<string, number>;
  files: PageAttachment[];
  history: { when: string; what: string }[];
  owner: string;
  onFolder: (folderId: string | null) => void;
  onTags: (tags: string[]) => void;
  onForgetTag: (tag: string) => void;
  onPreview: (att: PageAttachment) => void;
  onOpenLinked: (href: string) => void;
};

const TONES = ["", "teal", "amber", "rose", "violet"] as const;

function toneOf(tag: string): string {
  let sum = 0;
  for (let i = 0; i < tag.length; i += 1) sum = (sum + tag.charCodeAt(i)) % 997;
  return TONES[sum % TONES.length];
}

function TagSheet({
  tags,
  library,
  counts,
  anchor,
  onClose,
  onTags,
  onForgetTag,
}: {
  tags: string[];
  library: string[];
  counts: Record<string, number>;
  anchor: { left: number; top: number };
  onClose: () => void;
  onTags: (tags: string[]) => void;
  onForgetTag: (tag: string) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  /* The footer's Manage… is a real toggle: on touch there is no hover, so the
     per-row trash buttons have to be pinned open to be reachable at all. */
  const [managing, setManaging] = useState(false);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    const down = (e: PointerEvent) => {
      if (sheetRef.current && e.target instanceof Node && sheetRef.current.contains(e.target)) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("keydown", key);
    };
  }, [onClose]);

  const needle = query.trim();
  const all = [...new Set([...library, ...tags])];
  const visible = needle
    ? all.filter((tag) => tag.toLowerCase().includes(needle.toLowerCase()))
    : all;
  const canCreate = needle.length > 0 && !all.some((tag) => tag.toLowerCase() === needle.toLowerCase());

  const add = (tag: string) => {
    if (tags.includes(tag)) onTags(tags.filter((x) => x !== tag));
    else onTags([...tags, tag].slice(0, 8));
  };

  return createPortal(
    <div
      ref={sheetRef}
      className={`wk-tagsheet${managing ? " managing" : ""}`}
      style={{ left: anchor.left, top: anchor.top }}
      role="dialog"
      aria-label={t("ws.tags")}
    >
      <div className="wk-ts-search">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <input
          ref={inputRef}
          type="text"
          value={query}
          maxLength={24}
          aria-label="Search or add a tag"
          placeholder="Search or add a tag"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && canCreate) {
              e.preventDefault();
              onTags([...tags, needle].slice(0, 8));
              setQuery("");
            }
          }}
        />
        <span className="esc">esc</span>
      </div>
      <div className="wk-ts-meta">
        WS tags · {all.length}
        <span className="own">own collection</span>
      </div>
      <div className="wk-ts-list" role="listbox" aria-multiselectable="true">
        {visible.length === 0 && !canCreate ? (
          <p className="wk-ts-empty">No workstation tags yet — type to create one.</p>
        ) : null}
        {visible.map((tag) => {
          const on = tags.includes(tag);
          const count = counts[tag] ?? 0;
          return (
            <div
              key={tag}
              className={`wk-tsrow${on ? " on" : ""}`}
              role="option"
              aria-selected={on}
              onClick={() => add(tag)}
            >
              <span className={`sw ${toneOf(tag)}`} aria-hidden="true" />
              <span className="nm">{tag}</span>
              <span className="meta">
                {count} {count === 1 ? "page" : "pages"}
              </span>
              {on ? (
                <svg className="tick" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" aria-hidden="true">
                  <path d="m4 12 5 5L20 6" />
                </svg>
              ) : null}
              <button
                type="button"
                className="tr"
                aria-label={`Remove tag ${tag} from the workstation`}
                onClick={(e) => {
                  e.stopPropagation();
                  onForgetTag(tag);
                }}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                  <path d="M4 7h16" />
                  <path d="M9 7V4h6v3" />
                  <path d="M6 7l1 13h10l1-13" />
                </svg>
              </button>
            </div>
          );
        })}
        {canCreate ? (
          <div
            className="wk-tsrow"
            role="option"
            aria-selected={false}
            onClick={() => {
              onTags([...tags, needle].slice(0, 8));
              setQuery("");
            }}
          >
            <span className="sw" aria-hidden="true" />
            <span className="nm">Create “{needle}”</span>
          </div>
        ) : null}
      </div>
      <button
        type="button"
        className="wk-tsnew"
        onClick={() => {
          if (canCreate) {
            onTags([...tags, needle].slice(0, 8));
            setQuery("");
          } else {
            inputRef.current?.focus();
          }
        }}
      >
        ＋ New workstation tag
      </button>
      <div className="wk-tsfoot">
        <span>
          {tags.length} on this page
        </span>
        <button
          type="button"
          className={`manage${managing ? " on" : ""}`}
          aria-pressed={managing}
          onClick={() => setManaging((m) => !m)}
        >
          {managing ? "Done" : "Manage…"}
        </button>
      </div>
      <div className="wk-tsnote">
        A <b>separate vocabulary</b> from the Mission Control tags — editing here never touches a card.
      </div>
    </div>,
    document.body,
  );
}

export function PageInfo({
  page,
  folderId,
  folders,
  tags,
  tagLibrary,
  tagCounts,
  files,
  history,
  owner,
  onFolder,
  onTags,
  onForgetTag,
  onPreview,
  onOpenLinked,
}: Props) {
  const { t } = useI18n();
  const [tagOpen, setTagOpen] = useState(false);
  const [anchor, setAnchor] = useState({ left: 12, top: 12 });
  const addRef = useRef<HTMLButtonElement | null>(null);

  const openTags = () => {
    const box = addRef.current?.getBoundingClientRect();
    if (!box) return;
    const width = 252;
    const height = 420;
    const left = Math.max(12, Math.min(window.innerWidth - width - 12, box.right - width));
    const top = box.bottom + height + 8 > window.innerHeight
      ? Math.max(12, box.top - height - 8)
      : box.bottom + 6;
    setAnchor({ left, top });
    setTagOpen(true);
  };

  return (
    <div className="wk-info-body">
      <section className="wk-info-sec">
        <span className="wk-info-lbl">{t("ws.thisPage")}</span>
        <div className="wk-info-prop">
          <span>{t("ws.collection")}</span>
          <select
            value={folderId ?? ""}
            aria-label={t("ws.collection")}
            onChange={(e) => onFolder(e.target.value || null)}
          >
            <option value="">{t("ws.topLevel")}</option>
            {folders.map((f) => (
              <option key={f.id} value={f.id}>
                {folderNameOf(f, t)}
              </option>
            ))}
          </select>
        </div>
        <div className="wk-info-prop">
          <span>{t("ws.owner")}</span>
          <b title={owner}>{owner}</b>
        </div>
        <div className="wk-info-prop">
          <span>{t("ws.tags")}</span>
          <span className="wk-info-tags">
            {tags.map((tag) => (
              <span key={tag} className="wk-info-tag">
                {tag}
                <button
                  type="button"
                  aria-label={t("ws.removeTag", { tag })}
                  onClick={() => onTags(tags.filter((x) => x !== tag))}
                >
                  ×
                </button>
              </span>
            ))}
            <button
              ref={addRef}
              type="button"
              className={`wk-info-addtag${tagOpen ? " on" : ""}`}
              aria-haspopup="dialog"
              aria-expanded={tagOpen}
              onClick={() => (tagOpen ? setTagOpen(false) : openTags())}
            >
              {t("ws.addTag")}
            </button>
          </span>
        </div>
      </section>

      <section className="wk-info-sec">
        <span className="wk-info-lbl">{t("ws.files", { count: files.length })}</span>
        {files.length === 0 ? (
          <p className="wk-info-none">{t("ws.noFiles")}</p>
        ) : (
          files.map((att) => (
            <button
              key={att.id}
              type="button"
              className="wk-info-file"
              onClick={(e) => {
                e.currentTarget.blur();
                onPreview(att);
              }}
              title={t("ws.preview", { name: att.filename })}
            >
              <span className="nm">{att.filename}</span>
              <span className="sz">
                {fileKind(att)} · {formatBytes(att.size)}
              </span>
            </button>
          ))
        )}
      </section>

      <section className="wk-info-sec">
        <span className="wk-info-lbl">{t("ws.history")}</span>
        {history.length === 0 ? (
          <p className="wk-info-none">{t("ws.noHistory")}</p>
        ) : (
          history.map((row, i) => (
            <div key={`${row.when}-${i}`} className="wk-info-hist">
              <span className="d">{row.when}</span>
              <span>{row.what}</span>
            </div>
          ))
        )}
      </section>

      <section className="wk-info-sec">
        {/* stage 13d — the rail's LINKED CARDS list is now the shared Links
            block: same chips, same picker, same two-way hint as the event
            dialog. It fetches its own rows for this page. */}
        <LinksSection
          type="page"
          id={page.id}
          onOpen={onOpenLinked}
          hint={t("links.hintPage")}
          className="wk-info-links"
        />
      </section>

      {tagOpen ? (
        <TagSheet
          tags={tags}
          library={tagLibrary}
          counts={tagCounts}
          anchor={anchor}
          onClose={() => setTagOpen(false)}
          onTags={(next) => onTags(next)}
          onForgetTag={(tag) => onForgetTag(tag)}
        />
      ) : null}
    </div>
  );
}
