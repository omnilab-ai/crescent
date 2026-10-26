import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/* --------------------------------------------------------------------------
   Inline attachment preview sheet.

   Portalled to document.body on purpose: the Workstation shell establishes a
   z-index:1 stacking context, so an overlay rendered in-tree would paint under
   the sidebar. Nothing here may download a file the browser can render, and
   nothing here may navigate away from the page.
   -------------------------------------------------------------------------- */

export type PreviewAttachment = { id: string; filename: string; mime: string; size: number };

type PreviewKind = "image" | "video" | "audio" | "pdf" | "text" | "other";

/** 400k characters is plenty for a glance and keeps the DOM light. */
const TEXT_LIMIT = 400_000;

const TEXT_EXT = new Set(["txt", "md", "csv", "json", "log"]);

function extOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/** MIME first, extension second — uploads sometimes arrive as octet-stream. */
function kindOf(mime: string, filename: string): PreviewKind {
  const m = (mime || "").toLowerCase();
  const ext = extOf(filename);
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("audio/")) return "audio";
  if (m === "application/pdf" || ext === "pdf") return "pdf";
  if (m.startsWith("text/") || m === "application/json" || TEXT_EXT.has(ext)) return "text";
  return "other";
}

function humanSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

/** Embeds (img/video/iframe/object) need an inline disposition or Chrome
    downloads the bytes instead of rendering them; the Download links below keep
    the `download` attribute, which forces a save even for an inline URL. */
function fileUrl(id: string): string {
  return `/api/user/attachments/${encodeURIComponent(id)}/file?inline=1`;
}

export function AttachmentPreview({ attachment, onClose, opener }: {
  attachment: PreviewAttachment;
  onClose: () => void;
  /** element to return focus to when the sheet closes */
  opener?: HTMLElement | null;
}): JSX.Element {
  const kind = kindOf(attachment.mime, attachment.filename);
  const url = fileUrl(attachment.id);

  const [text, setText] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [failed, setFailed] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);

  /* Escape closes. Tab is deliberately not trapped — this is a read-only
     sheet, not a modal form. */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  /* Freeze the page behind the sheet, restoring whatever it had before. */
  useEffect(() => {
    if (typeof document === "undefined") return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  /* Hand focus back to whatever opened the sheet. */
  useEffect(() => {
    const el = opener;
    return () => {
      if (el && el.isConnected) el.focus();
    };
  }, [opener]);

  /* Move focus into the sheet without stealing it from a live iframe later. */
  useEffect(() => {
    panelRef.current?.focus({ preventScroll: true });
  }, []);

  /* Text-ish files come through fetch so they can render as preformatted
     text; binary formats never touch this path. */
  useEffect(() => {
    if (kind !== "text") return;
    const ac = new AbortController();
    let alive = true;
    setText(null);
    setTruncated(false);
    setFailed(false);

    (async () => {
      try {
        const res = await fetch(url, { credentials: "include", signal: ac.signal });
        if (!res.ok) throw new Error(`status ${res.status}`);
        const raw = await res.text();
        if (!alive) return;
        setText(raw.slice(0, TEXT_LIMIT));
        setTruncated(raw.length > TEXT_LIMIT);
      } catch (err) {
        if (!alive || ac.signal.aborted) return;
        console.warn("[crescent] attachment preview failed:", err);
        setFailed(true);
      }
    })();

    return () => {
      alive = false;
      ac.abort();
    };
  }, [kind, url]);

  if (typeof document === "undefined") return null as unknown as JSX.Element;

  const meta = `${attachment.mime || "unknown type"} · ${humanSize(attachment.size)}`;

  let body: JSX.Element;
  if (kind === "image") {
    body = <img className="ap-img" src={url} alt={attachment.filename} />;
  } else if (kind === "video") {
    body = <video controls className="ap-media" src={url} />;
  } else if (kind === "audio") {
    body = <audio controls className="ap-media" src={url} />;
  } else if (kind === "pdf") {
    body = (
      <>
        <iframe className="ap-frame" src={`${url}?inline=1`} title={attachment.filename} />
        <p className="ap-note">
          If the preview is blank,{" "}
          <a className="ap-link" href={url} target="_blank" rel="noreferrer">
            open it directly
          </a>
          .
        </p>
      </>
    );
  } else if (kind === "text") {
    if (failed) {
      body = (
        <div className="ap-fallback">
          <div className="ap-glyph" aria-hidden="true">▤</div>
          <div className="ap-fb-name" title={attachment.filename}>{attachment.filename}</div>
          <div className="ap-fb-meta">{humanSize(attachment.size)}</div>
          <a className="ap-dl" href={url} download={attachment.filename}>Download</a>
        </div>
      );
    } else if (text === null) {
      body = <p className="ap-note">Loading preview…</p>;
    } else {
      body = (
        <>
          <pre className="ap-pre">{text}</pre>
          {truncated && (
            <p className="ap-note">
              Showing the first {TEXT_LIMIT.toLocaleString()} characters —{" "}
              <a className="ap-link" href={url} target="_blank" rel="noreferrer">
                open the full file
              </a>
              .
            </p>
          )}
        </>
      );
    }
  } else {
    body = (
      <div className="ap-fallback">
        <div className="ap-glyph" aria-hidden="true">▤</div>
        <div className="ap-fb-name" title={attachment.filename}>{attachment.filename}</div>
        <div className="ap-fb-meta">{humanSize(attachment.size)}</div>
        <a className="ap-dl" href={url} download={attachment.filename}>Download</a>
      </div>
    );
  }

  return createPortal(
    <div
      className="ap-scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="ap-panel"
        role="dialog"
        aria-modal="true"
        aria-label={attachment.filename}
        tabIndex={-1}
        ref={panelRef}
      >
        <style>{`
.ap-scrim {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background-color: var(--sky-overlay);
  backdrop-filter: blur(10px) saturate(108%) brightness(0.78);
  -webkit-backdrop-filter: blur(10px) saturate(108%) brightness(0.78);
  font-family: inherit;
}
.ap-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 980px;
  max-height: 86vh;
  overflow: hidden;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: var(--frost-radius);
  background: linear-gradient(180deg, rgba(17, 25, 40, 0.92) 0%, rgba(10, 16, 27, 0.95) 100%);
  box-shadow: var(--frost-shadow-lift), 0 40px 90px -40px rgba(0, 0, 0, 0.75);
  backdrop-filter: blur(22px) saturate(130%);
  -webkit-backdrop-filter: blur(22px) saturate(130%);
  color: #e8eef7;
  outline: none;
}
.ap-head {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 0 0 auto;
  padding: 12px 14px 12px 16px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.10);
  background: rgba(255, 255, 255, 0.03);
}
.ap-title { min-width: 0; flex: 1 1 auto; display: flex; flex-direction: column; gap: 3px; }
.ap-name {
  font-size: 13.5px;
  font-weight: 600;
  letter-spacing: 0.01em;
  color: #f2f7ff;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ap-meta {
  font-family: var(--frost-mono);
  font-size: 10.5px;
  letter-spacing: 0.02em;
  color: rgba(232, 238, 247, 0.55);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ap-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 16px;
  overscroll-behavior: contain;
}
.ap-img {
  display: block;
  margin: 0 auto;
  max-width: 100%;
  max-height: 70vh;
  object-fit: contain;
  border-radius: var(--frost-radius-sm);
  background: rgba(0, 0, 0, 0.25);
}
.ap-media {
  display: block;
  margin: 0 auto;
  width: 100%;
  max-width: 720px;
  border-radius: var(--frost-radius-sm);
  background: rgba(0, 0, 0, 0.25);
}
.ap-frame {
  display: block;
  width: 100%;
  height: 70vh;
  border: 0;
  border-radius: var(--frost-radius-sm);
  background: #ffffff;
}
.ap-pre {
  margin: 0;
  padding: 12px 14px;
  border: 1px solid rgba(255, 255, 255, 0.09);
  border-radius: var(--frost-radius-sm);
  background: rgba(0, 0, 0, 0.22);
  font-family: var(--frost-mono);
  font-size: 12px;
  line-height: 1.55;
  color: #dbe6f5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  tab-size: 2;
}
.ap-fallback {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 44px 20px;
  text-align: center;
}
.ap-glyph {
  font-size: 34px;
  line-height: 1;
  color: var(--frost-ice);
  opacity: 0.85;
}
.ap-fb-name {
  max-width: 100%;
  font-size: 13.5px;
  font-weight: 600;
  color: #f2f7ff;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ap-fb-meta {
  font-family: var(--frost-mono);
  font-size: 10.5px;
  color: rgba(232, 238, 247, 0.55);
}
.ap-fallback .ap-dl { margin-top: 6px; padding: 9px 18px; font-size: 13px; }
.ap-dl {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
  padding: 7px 13px;
  border: 1px solid var(--frost-ice);
  border-radius: 999px;
  background: var(--frost-ice-wash-2);
  color: var(--frost-ice-bright);
  font-family: var(--frost-mono);
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  text-decoration: none;
  transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease;
}
.ap-dl:hover {
  background: var(--frost-ice);
  border-color: var(--frost-ice-bright);
  color: #04121f;
}
.ap-close {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 9px;
  background: transparent;
  color: #dbe6f5;
  font: inherit;
  font-size: 16px;
  line-height: 1;
  cursor: pointer;
  transition: background 0.14s ease, color 0.14s ease;
}
.ap-close:hover { background: rgba(255, 255, 255, 0.09); color: #ffffff; }
.ap-note {
  margin: 12px 0 0;
  font-family: var(--frost-mono);
  font-size: 11px;
  color: rgba(232, 238, 247, 0.55);
  text-align: center;
}
.ap-link { color: var(--frost-ice-bright); text-decoration: underline; text-underline-offset: 2px; }
.ap-link:hover { color: #ffffff; }
@media (max-width: 640px) {
  .ap-scrim { padding: 10px; }
  .ap-panel { max-height: 92vh; }
  .ap-body { padding: 12px; }
  .ap-frame { height: 62vh; }
}
        `}</style>

        <div className="ap-head">
          <div className="ap-title">
            <div className="ap-name" title={attachment.filename}>{attachment.filename}</div>
            <div className="ap-meta" title={meta}>{meta}</div>
          </div>
          <a className="ap-dl" href={url} download={attachment.filename}>Download</a>
          <button type="button" className="ap-close" aria-label="Close preview" onClick={onClose}>
            ×
          </button>
        </div>

        <div className="ap-body">{body}</div>
      </div>
    </div>,
    document.body
  );
}

export default AttachmentPreview;
