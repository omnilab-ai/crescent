import { useEffect, useRef, useState } from "react";
import type { PageAttachment, PageNode } from "../../types";
import { LinksSection } from "../../components/LinkChips";
import { useI18n } from "../../i18n";
import {
  fileKind,
  folderNameOf,
  formatBytes,
  type StudioFolder,
} from "./model";

/* ==========================================================================
   Page info rail — the properties, files, history and links of ONE page.
   Every value here is derived from the page row, its attachments or the
   shortcut blocks inside it; nothing is decorative.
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
.wk-info-chip { margin-left: auto; font-family: var(--frost-mono); font-size: 7.5px; letter-spacing: 0.08em; text-transform: uppercase; padding: 2px 6px; border-radius: 4px; background: var(--frost-ice-wash); color: var(--frost-ice-deep); }
.wk-info-tags { display: flex; flex-wrap: wrap; gap: 4px; margin-left: auto; justify-content: flex-end; }
.wk-info-tag { display: inline-flex; align-items: center; gap: 3px; padding: 1px 4px 1px 6px; border-radius: 4px; background: #f1f5f9; color: var(--frost-ink-2); font-size: 10.4px; }
.wk-info-tag button { border: 0; background: transparent; color: var(--frost-ink-3); font-size: 11px; line-height: 1; padding: 0 1px; cursor: pointer; }
.wk-info-tag button:hover { color: #b91c1c; }
.wk-info-addtag { border: 1px dashed var(--frost-hair); border-radius: 4px; background: transparent; color: var(--frost-ink-3); font-size: 10.4px; padding: 1px 6px; cursor: pointer; }
.wk-info-addtag:hover { border-color: var(--frost-ice-deep); color: var(--frost-ice-deep); }
.wk-info-taginput { width: 84px; height: 20px; border: 1px solid var(--frost-hair); border-radius: 4px; padding: 0 5px; font-size: 10.6px; }
.wk-info-none { font-size: 11px; color: var(--frost-ink-3); padding: 3px 0; }
.wk-info-file { display: flex; align-items: center; gap: 7px; width: 100%; padding: 6px 0; border: 0; border-top: 1px solid var(--frost-hair-soft); background: transparent; text-align: left; cursor: pointer; color: var(--frost-ink-2); font-size: 11.4px; }
.wk-info-file:hover { color: var(--frost-ink); }
.wk-info-file:first-of-type { border-top: 0; }
.wk-info-file .nm { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.wk-info-file .sz { margin-left: auto; flex: none; font-family: var(--frost-mono); font-size: 8px; color: var(--frost-ink-3); }
.wk-info-hist { display: flex; gap: 8px; padding: 5px 0; font-size: 11.2px; color: var(--frost-ink-2); }
.wk-info-hist .d { flex: none; width: 42px; font-family: var(--frost-mono); font-size: 8px; letter-spacing: 0.04em; color: var(--frost-ink-3); padding-top: 2px; }
.wk-info-links { padding-top: 4px; }
`;

type Props = {
  page: PageNode;
  folderId: string | null;
  folders: StudioFolder[];
  tags: string[];
  files: PageAttachment[];
  history: { when: string; what: string }[];
  owner: string;
  onFolder: (folderId: string | null) => void;
  onTags: (tags: string[]) => void;
  onPreview: (att: PageAttachment) => void;
  onOpenLinked: (href: string) => void;
};

type Status = "draft" | "inProgress" | "done";

function statusOf(page: PageNode): Status {
  const blocks = Array.isArray(page.content) ? page.content : [];
  if (blocks.length === 0) return "draft";
  const todos = blocks.filter((b) => b.type === "todo");
  if (todos.length > 0 && todos.every((b) => b.type === "todo" && b.checked)) return "done";
  return "inProgress";
}

export function PageInfo({
  page,
  folderId,
  folders,
  tags,
  files,
  history,
  owner,
  onFolder,
  onTags,
  onPreview,
  onOpenLinked,
}: Props) {
  const { t } = useI18n();
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (adding) inputRef.current?.focus();
  }, [adding]);

  const commitTag = () => {
    const value = draft.trim();
    setDraft("");
    setAdding(false);
    if (!value || tags.includes(value)) return;
    onTags([...tags, value].slice(0, 8));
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
          <span>{t("ws.statusLabel")}</span>
          <span className="wk-info-chip">{t(`ws.status.${statusOf(page)}`)}</span>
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
            {adding ? (
              <input
                ref={inputRef}
                className="wk-info-taginput"
                value={draft}
                maxLength={24}
                aria-label={t("ws.newTag")}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={commitTag}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitTag();
                  }
                  if (e.key === "Escape") {
                    setDraft("");
                    setAdding(false);
                  }
                  if (e.key === "Backspace" && draft === "" && tags.length > 0) {
                    e.preventDefault();
                    onTags(tags.slice(0, -1));
                  }
                }}
              />
            ) : (
              <button type="button" className="wk-info-addtag" onClick={() => setAdding(true)}>
                {t("ws.addTag")}
              </button>
            )}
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
    </div>
  );
}
