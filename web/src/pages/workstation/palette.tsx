import { useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../../i18n";
import { filterPalette, paletteItems, type PaletteItem } from "./model";

/* ==========================================================================
   Block palette — a centred panel on the desktop, a bottom sheet on a phone.
   ========================================================================== */

export const PALETTE_CSS = `
.wk-pal-scrim { position: fixed; inset: 0; z-index: 60; background: rgba(15, 23, 42, 0.22); backdrop-filter: blur(2px); -webkit-backdrop-filter: blur(2px); }
.wk-pal { position: fixed; left: 50%; top: 24%; transform: translateX(-50%); z-index: 61; width: min(520px, calc(100vw - 32px)); border: 1px solid var(--frost-hair); border-radius: 14px; background: #fff; box-shadow: 0 30px 60px -40px rgba(15, 23, 42, 0.5), 0 0 0 1px rgba(255, 255, 255, 0.6) inset; overflow: hidden; animation: wk-pal-in 120ms ease-out; }
@keyframes wk-pal-in { from { opacity: 0; transform: translateX(-50%) scale(0.985); } to { opacity: 1; transform: translateX(-50%) scale(1); } }
.wk-pal-head { display: flex; align-items: center; gap: 8px; padding: 11px 13px; border-bottom: 1px solid var(--frost-hair-soft); color: var(--frost-ink-3); }
.wk-pal-head input { flex: 1; height: 44px; min-width: 0; border: 1px solid var(--frost-hair); border-radius: 7px; padding: 0 9px; font-size: 12px; color: var(--frost-ink-2); background: #fff; outline: none; }
.wk-pal-head input:focus { border-color: var(--frost-ice-deep); box-shadow: 0 0 0 3px var(--frost-glow); }
.wk-pal-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; padding: 10px; max-height: min(60vh, 420px); overflow: auto; }
.wk-pal-it { display: grid; grid-template-columns: 26px 1fr; gap: 8px; align-items: center; padding: 8px 9px; border: 0; border-radius: 9px; background: transparent; text-align: left; cursor: pointer; }
.wk-pal-it:hover, .wk-pal-it:focus-visible { background: var(--frost-ice-wash); }
.wk-pal-ic { width: 26px; height: 26px; border-radius: 7px; display: grid; place-items: center; background: #f1f5f9; color: var(--frost-ink-2); }
.wk-pal-ic svg { width: 14px; height: 14px; }
.wk-pal-n { display: block; font-size: 12.4px; font-weight: 520; color: var(--frost-ink); }
.wk-pal-d { display: block; font-family: var(--frost-mono); font-size: 7.5px; color: var(--frost-ink-3); letter-spacing: 0.03em; margin-top: 1px; text-transform: uppercase; }
.wk-pal-none { padding: 22px 14px; text-align: center; font-family: var(--frost-mono); font-size: 10px; letter-spacing: 0.04em; color: var(--frost-ink-3); }
.wk-pal-foot { padding: 9px 13px; border-top: 1px solid var(--frost-hair-soft); font-family: var(--frost-mono); font-size: 8px; letter-spacing: 0.04em; color: var(--frost-ink-3); }

@media (max-width: 900px) {
  .wk-pal { top: auto; bottom: 0; left: 0; right: 0; width: auto; transform: none; border-radius: 14px 14px 0 0; animation: wk-pal-sheet 140ms ease-out; padding-bottom: env(safe-area-inset-bottom); }
  @keyframes wk-pal-sheet { from { transform: translateY(12px); opacity: 0.6; } to { transform: translateY(0); opacity: 1; } }
  .wk-pal-grid { grid-template-columns: 1fr; max-height: 62vh; }
  .wk-pal-it { padding: 11px 9px; }
}
/* reduced motion: the sheet keeps its fade and drops the 12px rise */
@media (prefers-reduced-motion: reduce) {
  .wk-pal { animation: wk-pal-fade 140ms linear; }
  @keyframes wk-pal-fade { from { opacity: 0; } to { opacity: 1; } }
}
`;

function PaletteIcon({ type }: { type: PaletteItem["type"] }) {
  const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 1.7 } as const;
  switch (type) {
    case "heading":
      return (
        <svg viewBox="0 0 24 24" {...stroke} aria-hidden="true">
          <path d="M6 5v14M18 5v14M6 12h12" />
        </svg>
      );
    case "todo":
      return (
        <svg viewBox="0 0 24 24" {...stroke} aria-hidden="true">
          <rect x="4" y="4" width="16" height="16" rx="4" />
          <path d="m8 12 3 3 5-6" />
        </svg>
      );
    case "bullet":
      return (
        <svg viewBox="0 0 24 24" {...stroke} aria-hidden="true">
          <path d="M9 7h11M9 12h11M9 17h11" />
          <circle cx="5" cy="7" r="1" />
          <circle cx="5" cy="12" r="1" />
          <circle cx="5" cy="17" r="1" />
        </svg>
      );
    case "table":
      return (
        <svg viewBox="0 0 24 24" {...stroke} aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M3 10h18M9 10v10" />
        </svg>
      );
    case "attachment":
      return (
        <svg viewBox="0 0 24 24" {...stroke} aria-hidden="true">
          <path d="M14 3H7v18h10V6z" />
          <path d="M14 3v3h3" />
        </svg>
      );
    case "shortcut":
      return (
        <svg viewBox="0 0 24 24" {...stroke} aria-hidden="true">
          <path d="M10 14a4 4 0 0 1 0-6l2-2a4 4 0 0 1 6 6l-1 1" />
          <path d="M14 10a4 4 0 0 1 0 6l-2 2a4 4 0 0 1-6-6l1-1" />
        </svg>
      );
    case "divider":
      return (
        <svg viewBox="0 0 24 24" {...stroke} aria-hidden="true">
          <path d="M4 12h16" />
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 24 24" {...stroke} aria-hidden="true">
          <path d="M5 7h14M5 12h14M5 17h9" />
        </svg>
      );
  }
}

type Props = {
  open: boolean;
  onClose: () => void;
  onPick: (item: PaletteItem) => void;
};

export function BlockPalette({ open, onClose, onPick }: Props) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const items = useMemo(() => filterPalette(query, paletteItems(t)), [query, t]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const id = window.setTimeout(() => inputRef.current?.focus(), 20);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
      if (e.key === "Tab" && panelRef.current) {
        // Keep focus inside the sheet: the scrim swallows anything behind it.
        const focusable = panelRef.current.querySelectorAll<HTMLElement>("input, button");
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        } else if (e.shiftKey && (document.activeElement === first || document.activeElement === inputRef.current)) {
          e.preventDefault();
          last.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      window.clearTimeout(id);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <>
      <div className="wk-pal-scrim" onMouseDown={onClose} />
      <div className="wk-pal" role="dialog" aria-modal="true" aria-label={t("ws.addBlock")} ref={panelRef}>
        <div className="wk-pal-head">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="m16.5 16.5 4 4" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            type="search"
            value={query}
            placeholder={t("ws.palette.placeholder")}
            aria-label={t("ws.palette.placeholder")}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && items.length > 0) {
                e.preventDefault();
                onPick(items[0]);
              }
            }}
          />
        </div>
        {items.length === 0 ? (
          <p className="wk-pal-none">{t("ws.palette.none")}</p>
        ) : (
          <div className="wk-pal-grid">
            {items.map((item) => (
              <button key={item.type} type="button" className="wk-pal-it" onClick={() => onPick(item)}>
                <span className="wk-pal-ic">
                  <PaletteIcon type={item.type} />
                </span>
                <span>
                  <span className="wk-pal-n">{item.name}</span>
                  <span className="wk-pal-d">{item.desc}</span>
                </span>
              </button>
            ))}
          </div>
        )}
        <div className="wk-pal-foot">{t("ws.palette.tip")}</div>
      </div>
    </>
  );
}
