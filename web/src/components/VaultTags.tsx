import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";

/* ---------------------------------------------------------------------------
   Vault tags — one shared resolution layer (spec 2.0), the item picker (2.1)
   and the tag manager (2.2 / 2.3).

   A tag is an access-control principal: `vault_grants` allowlists tags per
   agent, so this file keeps two hard rules:
     - the picker writes ONLY the caller's `onChange`, which the vault page
       routes to `PATCH /api/user/vault/:id { tags }` — it can never rename or
       delete a tag globally (C1);
     - rename and delete live in the manager, behind a consequence panel, and
       are issued as one call each on the server (C2/C4).

   Colours come from `prefs.tagColors` through `tagToneOf` / `tagColourOf`:
   a tone name paints its frost token, any other CSS colour passes through,
   anything else is the neutral default. Nothing here writes a colour by
   itself; the caller owns the map.
   ------------------------------------------------------------------------- */

export const TAG_TONES = ["ice", "teal", "amber", "rose"] as const;
export type TagToneName = (typeof TAG_TONES)[number];
/** What a tag resolves to: a stored tone, a legacy raw colour, or the default. */
export type TagTone = TagToneName | "custom" | "default";
export const TAG_TONE_LABELS: Record<TagToneName, string> = {
  ice: "Ice",
  teal: "Teal",
  amber: "Amber",
  rose: "Rose",
};
/** Same map as VaultPage TONE_TOKENS: a tone name paints one frost token. */
const TONE_TOKENS: Record<TagToneName, string> = {
  ice: "--frost-ice",
  teal: "--frost-teal",
  amber: "--frost-amber",
  rose: "--frost-rose",
};

/** Server caps (normalizeTags): 30 tags per item, 40 characters per tag. */
export const MAX_TAGS_PER_ITEM = 30;
export const MAX_TAG_LENGTH = 40;

/** Same leniency as the vault and CardPeek: the browser accepts the colour. */
function cssAcceptsColour(value: string): boolean {
  if (typeof CSS === "undefined" || typeof CSS.supports !== "function") {
    return /^#[0-9a-f]{3,8}$/i.test(value);
  }
  return CSS.supports("color", value);
}

/** Stored value -> tone name, "custom" for a legacy raw colour, else default. */
export function tagToneOf(tagColors: Record<string, string>, tag: string): TagTone {
  const raw = tagColors[tag];
  if (!raw) return "default";
  if ((TAG_TONES as readonly string[]).includes(raw)) return raw as TagToneName;
  return cssAcceptsColour(raw) ? "custom" : "default";
}

/** CSS colour for a dot/border: var(--frost-*) for a tone, raw CSS for a
 *  legacy value, null for the default (hollow ice ring). Never writes prefs. */
export function tagColourOf(tagColors: Record<string, string>, tag: string): string | null {
  const raw = tagColors[tag];
  if (!raw) return null;
  if (TONE_TOKENS[raw as TagToneName]) return `var(${TONE_TOKENS[raw as TagToneName]})`;
  return cssAcceptsColour(raw) ? raw : null;
}

/** Case-insensitive key; grant matching on the server is case-insensitive too. */
function tagKey(tag: string): string {
  return tag.trim().toLowerCase();
}

/** Native colour inputs only accept #rrggbb; expand a short hex, drop alpha,
 *  and fall back to black for a legacy value in another CSS notation. */
function toInputHex(value: string): string {
  if (/^#[0-9a-f]{6}$/i.test(value)) return value;
  if (/^#[0-9a-f]{3}$/i.test(value)) {
    const [r, g, b] = value.slice(1);
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  if (/^#[0-9a-f]{8}$/i.test(value)) return value.slice(0, 7);
  return "#000000";
}

/* ---------------------------------------------------------------- stylesheet
   Self-contained, injected once into <head> (same pattern as SelectSheet and
   PriorityLevelsEditor). Scoped to .vtp-* (picker) and .vtm-* (manager). */

const VAULT_TAGS_CSS = `
/* ---- trigger, field variant: matches .vt-field input exactly ---- */
.vtp-root *, .vtp-root *::before, .vtp-root *::after { box-sizing: border-box; }
.vtp-trigger{
  appearance:none; display:flex; align-items:center; gap:8px; width:100%;
  min-height:40px; padding:8px 10px;
  background:rgba(255,255,255,0.8); border:1px solid var(--frost-hair);
  border-radius:var(--frost-radius-sm);
  color:var(--frost-ink); font-family:inherit; font-size:13px; text-align:left; cursor:pointer;
  transition:border-color .14s ease, box-shadow .14s ease, background .14s ease;
}
.vtp-trigger:hover:not(:disabled){ border-color:rgba(14,165,233,0.45); }
.vtp-trigger[aria-expanded="true"],
.vtp-trigger:focus-visible{
  outline:none; border-color:rgba(14,165,233,0.75);
  box-shadow:0 0 0 3px rgba(14,165,233,0.18); background:#ffffff;
}
.vtp-trigger:disabled{ opacity:0.55; cursor:default; }
.vtp-trigger.is-error{ border-color:rgba(190,18,60,0.55); }
.vtp-ph{ flex:1 1 auto; min-width:0; color:var(--frost-ink-3); font-size:13px; }
.vtp-chips{ flex:1 1 auto; min-width:0; display:flex; align-items:center; gap:5px; flex-wrap:nowrap; overflow:hidden; }
.vtp-chip{
  display:inline-flex; align-items:center; gap:4px; min-width:0; max-width:140px;
  padding:2px 6px; border:1px solid rgba(15,23,42,0.10); border-radius:6px;
  background:var(--frost-panel-2); color:var(--frost-ink);
  font-family:var(--frost-mono); font-size:9px; font-weight:600;
  letter-spacing:.1em; text-transform:uppercase;
}
.vtp-chip > span:last-child{ min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.vtp-more{
  flex:none; font-family:var(--frost-mono); font-size:9.5px; font-weight:700;
  letter-spacing:.08em; color:var(--frost-steel);
}
.vtp-caret{ flex:none; margin-left:auto; width:14px; height:14px; color:var(--frost-steel); transition:transform .15s ease, color .15s ease; }
.vtp-trigger[aria-expanded="true"] .vtp-caret{ transform:rotate(180deg); color:var(--frost-ice); }

/* ---- trigger, inline variant: a chip-sized dashed cell in .vt-pop-tags ---- */
.vtp-root[data-variant="inline"]{ display:inline-flex; }
.vtp-root[data-variant="inline"] .vtp-trigger{
  width:auto; min-height:22px; padding:2px 8px; gap:5px;
  border:1px dashed var(--frost-hair-strong); border-radius:6px;
  background:rgba(255,255,255,0.55);
}
.vtp-add{
  display:inline-flex; align-items:center; gap:5px;
  font-family:var(--frost-mono); font-size:9px; font-weight:600;
  letter-spacing:.1em; text-transform:uppercase; color:var(--frost-ink-3);
}
.vtp-add svg{ width:9px; height:9px; stroke:currentColor; fill:none; stroke-width:1.8; stroke-linecap:round; }
.vtp-root[data-variant="inline"] .vtp-trigger:hover:not(:disabled){
  border-style:solid; border-color:rgba(14,165,233,0.55);
  background:var(--frost-ice-wash); box-shadow:none;
}
.vtp-root[data-variant="inline"] .vtp-trigger:hover .vtp-add{ color:var(--frost-ice-deep); }
.vtp-root[data-variant="inline"] .vtp-trigger[aria-expanded="true"]{
  border-style:solid; border-color:rgba(14,165,233,0.75);
  box-shadow:0 0 0 3px rgba(14,165,233,0.18); background:#ffffff;
}

/* ---- the sheet: the mission board's .kb-menu skeleton, flat plate ---- */
.vtp-sheet{
  position:fixed; z-index:1000; box-sizing:border-box;
  display:flex; flex-direction:column; overflow:hidden;
  padding:0; border:1px solid var(--frost-hair-strong); border-radius:12px;
  background:var(--frost-panel-flat);
  box-shadow:0 1px 2px rgba(15,23,42,0.05), 0 18px 38px -20px rgba(15,23,42,0.34);
  animation:vtp-in .12s ease-out;
}
@keyframes vtp-in{ from{opacity:0; transform:translateY(-4px);} to{opacity:1; transform:none;} }
.vtp-sheet.is-up{ animation-name:vtp-in-up; }
@keyframes vtp-in-up{ from{opacity:0; transform:translateY(4px);} to{opacity:1; transform:none;} }

.vtp-search{
  display:flex; align-items:center; gap:7px; padding:7px 8px;
  border-bottom:1px solid var(--frost-hair-soft); background:var(--frost-panel-2);
}
.vtp-search svg{ flex:none; width:13px; height:13px; stroke:var(--frost-steel); fill:none; stroke-width:1.7; stroke-linecap:round; stroke-linejoin:round; }
.vtp-input{
  flex:1 1 auto; min-width:0; padding:2px 0; border:none; background:transparent;
  outline:none; font-family:inherit; font-size:12.5px; color:var(--frost-ink);
}
.vtp-input::placeholder{
  font-family:var(--frost-mono); font-size:10px; letter-spacing:.1em;
  text-transform:uppercase; color:var(--frost-ink-3);
}
.vtp-list{
  flex:1 1 auto; min-height:0; display:flex; flex-direction:column; gap:2px;
  padding:5px; overflow-y:auto; overflow-x:hidden; overscroll-behavior:contain;
  scrollbar-width:thin; scrollbar-color:rgba(14,165,233,0.45) transparent;
}
.vtp-row{
  display:flex; align-items:center; gap:8px; width:100%; min-height:30px;
  padding:0 8px; border:1px solid transparent; border-radius:6px;
  background:transparent; color:var(--frost-ink-2);
  font-family:var(--frost-mono); font-size:10px; font-weight:600;
  letter-spacing:.1em; text-transform:uppercase; text-align:left; cursor:pointer;
  transition:background .12s ease, border-color .12s ease, color .12s ease;
}
.vtp-row:hover, .vtp-row.is-active{
  background:var(--frost-ice-wash); border-color:rgba(14,165,233,0.30); color:var(--frost-ice-deep);
}
.vtp-row.is-on{ color:var(--frost-ink); }
.vtp-row.is-on.is-active, .vtp-row.is-on:hover{ color:var(--frost-ice-deep); }
.vtp-row-t{ flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.vtp-dot{
  flex:none; width:6px; height:6px; border-radius:1.5px;
  background:var(--vt-tagc, var(--frost-ice));
  box-shadow:inset 0 0 0 1px rgba(15,23,42,0.10);
}
.vtp-dot.is-default{ background:transparent; box-shadow:inset 0 0 0 1px var(--frost-ice); }
.vtp-row svg.vtp-check{ flex:none; width:11px; height:11px; stroke:var(--frost-ice-deep); fill:none; stroke-width:1.8; stroke-linecap:round; stroke-linejoin:round; }
.vtp-row-create{
  color:var(--frost-ice-deep); border-style:dashed;
  border-color:rgba(14,165,233,0.38); background:rgba(14,165,233,0.06);
}
.vtp-row-create:hover, .vtp-row-create.is-active{ background:rgba(14,165,233,0.14); }
.vtp-row-create svg{ flex:none; width:9px; height:9px; stroke:currentColor; fill:none; stroke-width:2; stroke-linecap:round; }
.vtp-empty{
  margin:0; padding:12px 8px; text-align:center;
  font-family:var(--frost-mono); font-size:10px; letter-spacing:.1em;
  text-transform:uppercase; color:var(--frost-steel);
}
.vtp-cap{
  margin:0; padding:8px; text-align:center;
  font-family:var(--frost-mono); font-size:9px; letter-spacing:.08em;
  text-transform:uppercase; color:var(--frost-rose);
}
.vtp-grant{
  margin:0; padding:6px 10px; border-top:1px solid var(--frost-hair-soft);
  background:var(--frost-panel-2);
  font-family:var(--frost-mono); font-size:9px; font-weight:600;
  letter-spacing:.08em; text-transform:uppercase; color:var(--frost-ice-deep);
}
.vtp-grant.is-none{ color:var(--frost-steel); }
.vtp-foot{
  display:flex; align-items:center; justify-content:space-between; gap:8px;
  min-height:34px; padding:6px 8px 6px 10px;
  border-top:1px solid var(--frost-hair-soft); background:var(--frost-panel-flat);
  font-family:var(--frost-mono); font-size:9px; letter-spacing:.12em;
  text-transform:uppercase; color:var(--frost-steel);
}
.vtp-manage{
  appearance:none; min-height:24px; padding:0 8px; border:1px solid var(--frost-hair-strong);
  border-radius:6px; background:var(--frost-panel-2); color:var(--frost-ice-deep);
  font-family:var(--frost-mono); font-size:9px; font-weight:700;
  letter-spacing:.1em; text-transform:uppercase; cursor:pointer;
}
.vtp-manage:hover{ border-color:rgba(14,165,233,0.45); background:var(--frost-ice-wash); }
.vtp-manage:focus-visible{ outline:2px solid var(--frost-ice); outline-offset:1px; }
.vtp-err{
  display:block; margin-top:4px;
  font-family:var(--frost-mono); font-size:9px; letter-spacing:.06em;
  text-transform:uppercase; color:var(--frost-rose);
}
@media (max-width: 760px) {
  .vtp-row { min-height: 44px; }
  .vtp-trigger { min-height: 44px; }
  .vtp-input { font-size: 16px; }
  .vtp-sheet { max-height: min(60vh, 340px); }
  .vtp-manage { min-height: 44px; }
}
@media (prefers-reduced-motion: reduce){ .vtp-sheet{ animation:none; } }
`;

/** Inject the stylesheet once; safe under strict-mode double mounts and HMR. */
export function ensureVaultTagsCss(): void {
  if (typeof document === "undefined") return;
  if (document.head.querySelector("style[data-vault-tags-css]")) return;
  const style = document.createElement("style");
  style.setAttribute("data-vault-tags-css", "");
  style.textContent = VAULT_TAGS_CSS + "\n" + VAULT_TAG_MANAGER_CSS;
  document.head.appendChild(style);
}

/* ---------------------------------------------------------------- picker (2.1)
   One component, three mount points: the create sheet, the edit sheet (both
   variant="field") and the pop-up tag cell (variant="inline"). Multi-select,
   additive, the sheet stays open; every toggle commits through onChange
   immediately. Typing inside the sheet produces a CREATE row, never an
   immediate tag, and no colour is ever written from here. */

export type VaultTagPickerProps = {
  /** tags on this item */
  value: string[];
  /** vocabulary, sorted, from the vault's tag vocabulary */
  options: string[];
  /** resolve true (or a promise of false) when the caller could not save */
  onChange: (next: string[]) => void | boolean | Promise<boolean>;
  tagColors: Record<string, string>;
  /** opens the tag manager */
  onManage: () => void;
  /** agent names granted any of `value`; the strip hides when absent */
  grantedAgents?: string[];
  variant?: "field" | "inline";
  disabled?: boolean;
  "aria-label"?: string;
};

type Row =
  | { kind: "option"; tag: string }
  | { kind: "create"; label: string }
  | { kind: "cap"; label: string };

type Placement = {
  up: boolean;
  left: number;
  width: number;
  top: number;
  bottom: number;
  maxH: number;
};

const INITIAL_PLACEMENT: Placement = { up: false, left: 0, width: 0, top: 0, bottom: 0, maxH: 220 };

export function VaultTagPicker({
  value,
  options,
  onChange,
  tagColors,
  onManage,
  grantedAgents,
  variant = "field",
  disabled = false,
  "aria-label": ariaLabel,
}: VaultTagPickerProps) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [placement, setPlacement] = useState<Placement>(INITIAL_PLACEMENT);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const rowRefs = useRef<Array<HTMLDivElement | null>>([]);

  /* Parents save asynchronously (the item PATCH re-renders from the server),
     so the sheet toggles against `pending` — the last selection it emitted —
     until the prop catches up. A rejected save drops it immediately. */
  const selectedKey = value.join("\u0001");
  const [pending, setPending] = useState<string[] | null>(null);
  useEffect(() => {
    setPending(null);
  }, [selectedKey]);
  const activeValue = pending ?? value;

  const trimmed = query.trim();
  const lower = trimmed.toLowerCase();
  const filtered = useMemo(
    () => (lower ? options.filter((t) => t.toLowerCase().includes(lower)) : options),
    [options, lower],
  );
  const exactExists = trimmed.length > 0 && options.some((t) => tagKey(t) === lower);
  const atCap = value.length >= MAX_TAGS_PER_ITEM;
  const overLength = trimmed.length > MAX_TAG_LENGTH;
  const showCreate = trimmed.length > 0 && !exactExists && !atCap && !overLength;

  const rows = useMemo<Row[]>(() => {
    const list: Row[] = filtered.map((tag) => ({ kind: "option" as const, tag }));
    if (showCreate) list.push({ kind: "create" as const, label: trimmed });
    else if (trimmed.length > 0 && atCap && !exactExists) {
      list.push({ kind: "cap" as const, label: "30 tags maximum" });
    } else if (trimmed.length > 0 && overLength && !exactExists) {
      list.push({ kind: "cap" as const, label: "40 characters maximum" });
    }
    return list;
  }, [filtered, showCreate, trimmed, atCap, overLength]);

  const position = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - 6;
    const above = rect.top - 6;
    const up = window.innerHeight - rect.bottom - 14 < 220 && above > below;
    const width = Math.max(240, Math.min(320, rect.width, window.innerWidth - 16));
    const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
    setPlacement({
      up,
      left,
      width,
      top: rect.bottom + 6,
      bottom: window.innerHeight - rect.top + 6,
      maxH: Math.max(180, Math.min(340, up ? above : below)),
    });
  }, []);

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    setQuery("");
    setPending(null);
    setError(null);
    if (refocus) triggerRef.current?.focus();
  }, []);

  const openSheet = useCallback(
    (startActive: number) => {
      if (disabled) return;
      position();
      setQuery("");
      setActive(Math.max(0, startActive));
      setOpen(true);
    },
    [disabled, position],
  );

  // Escape (capture, so a host dialog on window never sees it) and outside click.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    };
    const onDocClick = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && (rootRef.current?.contains(target) || sheetRef.current?.contains(target))) {
        return;
      }
      close(false);
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("click", onDocClick, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("click", onDocClick, true);
    };
  }, [open, close]);

  useEffect(() => {
    if (!open) return;
    position();
    inputRef.current?.focus();
    const onReflow = () => position();
    window.addEventListener("resize", onReflow);
    window.addEventListener("scroll", onReflow, true);
    return () => {
      window.removeEventListener("resize", onReflow);
      window.removeEventListener("scroll", onReflow, true);
    };
  }, [open, position]);

  useEffect(() => {
    if (!open) return;
    const list = listRef.current;
    const row = rowRefs.current[active];
    if (!list || !row) return;
    const top = row.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, [open, active]);

  useEffect(() => {
    if (active > 0 && active >= rows.length) setActive(Math.max(rows.length - 1, 0));
  }, [rows.length, active]);

  /** One tap = one toggle, sheet stays open. A rejected save reverts.
   *  Selection is case-insensitive, like the server's dedupe: picking "Prod"
   *  when the item already carries "prod" removes it, it never adds a second
   *  spelling the server would silently drop. */
  const commit = (row: Row | undefined) => {
    if (!row) return;
    if (row.kind === "cap") return;
    if (row.kind === "create") {
      const label = trimmed;
      if (!label || activeValue.some((t) => tagKey(t) === lower)) return;
      const next = [...activeValue, label];
      setPending(next);
      setQuery("");
      setActive(0);
      void Promise.resolve(onChange(next)).then((ok) => {
        if (ok === false) {
          setPending(null);
          setError("Could not save the tag. Nothing was changed.");
        }
      });
      return;
    }
    const tag = row.tag;
    const key = tagKey(tag);
    const present = activeValue.some((t) => tagKey(t) === key);
    const next = present
      ? activeValue.filter((t) => tagKey(t) !== key)
      : [...activeValue, tag];
    setPending(next);
    setError(null);
    void Promise.resolve(onChange(next)).then((ok) => {
      if (ok === false) {
        setPending(null);
        setError("Could not save the tag. Nothing was changed.");
      }
    });
  };

  const onSheetKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const last = Math.max(rows.length - 1, 0);
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        setActive((a) => Math.min(a + 1, last));
        break;
      case "ArrowUp":
        event.preventDefault();
        setActive((a) => Math.max(a - 1, 0));
        break;
      case "Home":
        event.preventDefault();
        setActive(0);
        break;
      case "End":
        event.preventDefault();
        setActive(last);
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        commit(rows[active]);
        break;
      case "Tab":
        // Close and let the browser move focus on (spec 2.1); trapping Tab
        // here would fight the sheet's own tab order.
        close(false);
        break;
      case "Backspace":
        if (query === "" && variant === "field" && activeValue.length > 0) {
          const next = activeValue.slice(0, -1);
          setPending(next);
          void Promise.resolve(onChange(next)).then((ok) => {
            if (ok === false) setPending(null);
          });
        }
        break;
      default:
        break;
    }
  };

  const labels = value.join(", ");
  const triggerLabel = ariaLabel
    ? labels
      ? `${ariaLabel}: ${labels}`
      : ariaLabel
    : value.length
      ? `Tags: ${labels}`
      : "Tags";

  const dotStyle = (tag: string): CSSProperties | undefined => {
    const colour = tagColourOf(tagColors, tag);
    return colour ? ({ ["--vt-tagc" as string]: colour } as CSSProperties) : undefined;
  };

  return (
    <div ref={rootRef} className="vtp-root" data-variant={variant}>
      <button
        type="button"
        ref={triggerRef}
        className={`vtp-trigger${error ? " is-error" : ""}`}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={triggerLabel}
        onClick={() => (open ? close(false) : openSheet(0))}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            openSheet(0);
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            openSheet(Math.max(options.length - 1, 0));
          }
        }}
      >
        {variant === "field" ? (
          value.length ? (
            <span className="vtp-chips">
              {value.slice(0, 2).map((tag) => (
                <span key={tag} className="vtp-chip">
                  <span
                    className={`vtp-dot${
                      tagToneOf(tagColors, tag) === "default" ? " is-default" : ""
                    }`}
                    style={dotStyle(tag)}
                    aria-hidden="true"
                  />
                  <span>{tag}</span>
                </span>
              ))}
              {value.length > 2 && <span className="vtp-more">+{value.length - 2}</span>}
            </span>
          ) : (
            <span className="vtp-ph">No tags</span>
          )
        ) : (
          <span className="vtp-add">
            <svg viewBox="0 0 12 12" aria-hidden="true">
              <path d="M6 1.5v9M1.5 6h9" />
            </svg>
            Tag
          </span>
        )}
        {variant === "field" && (
          <svg className="vtp-caret" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.6" />
          </svg>
        )}
      </button>

      {error && (
        <span className="vtp-err" role="alert">
          {error}
        </span>
      )}

      {open &&
        createPortal(
          <div
            ref={sheetRef}
            className={`vtp-sheet${placement.up ? " is-up" : ""}`}
            role="dialog"
            aria-label="Tags"
            style={{
              left: placement.left,
              width: placement.width,
              top: placement.up ? undefined : placement.top,
              bottom: placement.up ? placement.bottom : undefined,
              maxHeight: placement.maxH,
            }}
            onKeyDown={onSheetKeyDown}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="vtp-search">
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="7" cy="7" r="4.2" />
                <path d="M10.2 10.2L13.5 13.5" />
              </svg>
              <input
                ref={inputRef}
                className="vtp-input"
                type="text"
                role="combobox"
                aria-expanded
                aria-controls={listId}
                aria-activedescendant={rows.length ? `${listId}-o${active}` : undefined}
                aria-autocomplete="list"
                aria-label="Search or add a tag"
                placeholder="Search or add a tag"
                autoComplete="off"
                spellCheck={false}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActive(0);
                }}
              />
            </div>

            <div
              className="vtp-list"
              id={listId}
              role="listbox"
              aria-multiselectable="true"
              aria-label="Tag options"
              ref={listRef}
            >
              {rows.length === 0 ? (
                <p className="vtp-empty">{lower ? "No matches" : "No tags yet"}</p>
              ) : (
                rows.map((row, i) => {
                  const cls = `vtp-row${i === active ? " is-active" : ""}`;
                  if (row.kind === "option") {
                    const on = activeValue.some((t) => tagKey(t) === tagKey(row.tag));
                    const tone = tagToneOf(tagColors, row.tag);
                    return (
                      <div
                        key={row.tag}
                        id={`${listId}-o${i}`}
                        role="option"
                        aria-selected={on}
                        className={`${cls}${on ? " is-on" : ""}`}
                        ref={(el) => {
                          rowRefs.current[i] = el;
                        }}
                        onMouseDown={(event) => event.preventDefault()}
                        onMouseEnter={() => setActive(i)}
                        onClick={() => commit(row)}
                      >
                        <span
                          className={`vtp-dot${tone === "default" ? " is-default" : ""}`}
                          style={dotStyle(row.tag)}
                          aria-hidden="true"
                        />
                        <span className="vtp-row-t">{row.tag}</span>
                        {on && (
                          <svg className="vtp-check" viewBox="0 0 12 12" aria-hidden="true">
                            <path d="M2.4 6.3l2.5 2.5 4.7-5.1" />
                          </svg>
                        )}
                      </div>
                    );
                  }
                  if (row.kind === "cap") {
                    return (
                      <p
                        key="__cap__"
                        id={`${listId}-o${i}`}
                        role="option"
                        aria-selected={false}
                        aria-disabled="true"
                        className="vtp-cap"
                      >
                        {row.label}
                      </p>
                    );
                  }
                  return (
                    <div
                      key="__create__"
                      id={`${listId}-o${i}`}
                      role="option"
                      aria-selected={false}
                      className={`vtp-row vtp-row-create${i === active ? " is-active" : ""}`}
                      ref={(el) => {
                        rowRefs.current[i] = el;
                      }}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setActive(i)}
                      onClick={() => commit(row)}
                    >
                      <svg viewBox="0 0 12 12" aria-hidden="true">
                        <path d="M6 1.5v9M1.5 6h9" />
                      </svg>
                      <span className="vtp-row-t">Create "{row.label}"</span>
                    </div>
                  );
                })
              )}
            </div>

            {grantedAgents && (
              <p className={`vtp-grant${grantedAgents.length ? "" : " is-none"}`}>
                {grantedAgents.length
                  ? `${grantedAgents.length} ${
                      grantedAgents.length === 1 ? "agent reads" : "agents read"
                    } this through these tags`
                  : "No agent reads this with these tags"}
              </p>
            )}

            <div className="vtp-foot">
              <span>{value.length} on this item</span>
              <button
                type="button"
                className="vtp-manage"
                onClick={() => {
                  close(false);
                  onManage();
                }}
              >
                Manage tags
              </button>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

/* ------------------------------------------------------------ manager (2.2)
   The vault's own dialog language (frost backdrop + .vt-pop recipe), widened.
   Two columns at 761px+, list-or-detail below that. */

const VAULT_TAG_MANAGER_CSS = `
/* The manager is reachable from the create/edit sheet, whose Modal sits at
   z-index 1000; this keeps the manager above it (one overlay at a time, C9).
   Double-class specificity beats the vault's own .vt-pop-backdrop rule even
   though that stylesheet is inserted later in the document. */
.vt-pop-backdrop.vtm-backdrop{ z-index:1200; }
.vtm-pane{
  position:relative; z-index:1; display:flex; flex-direction:column;
  width:min(720px,100%); max-height:min(92dvh,760px); overflow:hidden;
  border:1px solid rgba(255,255,255,0.9); border-radius:var(--frost-radius-sm);
  background:
    radial-gradient(120% 70% at 12% 0%, rgba(56,189,248,0.10) 0%, rgba(56,189,248,0) 58%),
    linear-gradient(180deg, rgba(255,255,255,0.95) 0%, rgba(246,251,254,0.90) 46%, rgba(237,246,252,0.92) 100%);
  backdrop-filter:blur(26px) saturate(150%); -webkit-backdrop-filter:blur(26px) saturate(150%);
  box-shadow:0 0 0 1px rgba(14,165,233,0.14), inset 0 1px 0 #ffffff,
             0 3px 6px rgba(15,23,42,0.05), 0 40px 76px -34px rgba(15,23,42,0.38);
}
.vtm-pane::before{
  content:""; position:absolute; left:22px; right:22px; top:0; height:1px;
  pointer-events:none;
  background:linear-gradient(90deg, rgba(14,165,233,0), rgba(14,165,233,0.85) 22%, rgba(34,211,238,0.9) 50%, rgba(14,165,233,0.85) 78%, rgba(14,165,233,0));
}
.vtm-hd{
  position:relative; z-index:2; flex:none; display:flex; align-items:center; gap:10px;
  min-height:56px; padding:12px 14px 10px; border-bottom:1px solid rgba(15,23,42,0.06);
}
.vtm-title{ font-size:17px; font-weight:600; letter-spacing:-0.012em; color:var(--frost-ink); }
.vtm-close{
  margin-left:auto; flex:none; width:34px; height:34px; padding:0;
  display:grid; place-items:center;
  appearance:none; border:1px solid rgba(255,255,255,0.9); border-radius:8px;
  background:rgba(255,255,255,0.6); color:var(--frost-ink-2);
  font-size:15px; line-height:1; cursor:pointer;
}
.vtm-close:hover{ background:#ffffff; color:var(--frost-ice-deep); }
.vtm-close:focus-visible{ outline:2px solid var(--frost-ice); outline-offset:2px; }

.vtm{ display:grid; grid-template-columns:236px minmax(0,1fr); gap:0;
      height:min(520px, calc(100dvh - 220px)); }
.vtm-list{ display:flex; flex-direction:column; min-height:0; min-width:0;
           border-right:1px solid rgba(15,23,42,0.07); }
.vtm-search{ display:flex; align-items:center; gap:7px; padding:8px 10px;
             border-bottom:1px solid rgba(15,23,42,0.06); }
.vtm-search svg{ flex:none; width:13px; height:13px; stroke:var(--frost-steel); fill:none;
                 stroke-width:1.7; stroke-linecap:round; stroke-linejoin:round; }
.vtm-search input{ flex:1 1 auto; min-width:0; border:none; background:transparent;
                   outline:none; font-family:inherit; font-size:12.5px; color:var(--frost-ink); }
.vtm-rows{ flex:1 1 auto; min-height:0; overflow-y:auto; padding:5px; display:flex;
           flex-direction:column; gap:2px; overscroll-behavior:contain; }
.vtm-row{
  display:grid; grid-template-columns:6px minmax(0,1fr) auto; align-items:center;
  gap:8px; width:100%; min-height:34px; padding:0 8px;
  border:1px solid transparent; border-radius:6px; background:transparent;
  color:var(--frost-ink-2); font-family:var(--frost-mono); font-size:10px;
  font-weight:600; letter-spacing:.1em; text-transform:uppercase;
  text-align:left; cursor:pointer;
}
.vtm-row:hover{ background:var(--frost-ice-wash); border-color:rgba(14,165,233,0.30); color:var(--frost-ice-deep); }
.vtm-row.is-on{ background:var(--frost-panel-2); border-color:rgba(15,23,42,0.10);
                color:var(--frost-ink); box-shadow:inset 2px 0 0 var(--frost-ice); }
.vtm-dot{ flex:none; width:6px; height:6px; border-radius:1.5px;
          background:var(--vt-tagc, var(--frost-ice)); box-shadow:inset 0 0 0 1px rgba(15,23,42,0.10); }
.vtm-dot.is-default{ background:transparent; box-shadow:inset 0 0 0 1px var(--frost-ice); }
.vtm-row-t{ min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.vtm-row-n{ flex:none; font-family:var(--frost-mono); font-size:9px; letter-spacing:.06em;
            font-variant-numeric:tabular-nums; color:var(--frost-steel); }
.vtm-group{
  margin:6px 4px 2px; font-family:var(--frost-mono); font-size:8.5px; font-weight:700;
  letter-spacing:.14em; text-transform:uppercase; color:var(--frost-steel);
}
.vtm-empty{
  margin:0; padding:14px 10px; text-align:center;
  font-family:var(--frost-mono); font-size:10px; letter-spacing:.1em;
  text-transform:uppercase; color:var(--frost-steel);
}

.vtm-detail{ display:flex; flex-direction:column; min-height:0; overflow-y:auto; padding:12px 14px; gap:0; }
.vtm-block{ padding:10px 0; border-top:1px solid rgba(15,23,42,0.06); }
.vtm-block:first-child{ border-top:0; padding-top:2px; }
.vtm-h{ display:flex; align-items:center; gap:7px; margin:0 0 8px;
        font-family:var(--frost-mono); font-size:9px; font-weight:700;
        letter-spacing:.14em; text-transform:uppercase; color:var(--frost-steel); }
.vtm-name{ display:flex; align-items:center; gap:8px; }
.vtm-name b{ font-family:var(--frost-mono); font-size:13px; font-weight:700;
             letter-spacing:.04em; text-transform:uppercase; color:var(--frost-ink);
             min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.vtm-name .vtm-counts{ margin-left:auto; flex:none; font-family:var(--frost-mono);
  font-size:9px; letter-spacing:.1em; text-transform:uppercase; color:var(--frost-steel); }
.vtm-row2{ display:grid; grid-template-columns:minmax(0,1fr) auto; gap:8px; align-items:center; }
.vtm-input{
  min-height:40px; min-width:0; padding:8px 10px; border:1px solid var(--frost-hair);
  border-radius:var(--frost-radius-sm); background:rgba(255,255,255,0.85);
  color:var(--frost-ink); font-family:var(--frost-mono); font-size:12.5px;
  letter-spacing:.04em; text-transform:uppercase;
}
.vtm-input:focus-visible{ outline:none; border-color:rgba(14,165,233,0.75);
  box-shadow:0 0 0 3px rgba(14,165,233,0.18); background:#ffffff; }
.vtm-input:disabled{ background:var(--frost-panel-3); color:var(--frost-steel); }
.vtm-err{ margin:6px 0 0; font-family:var(--frost-mono); font-size:9px;
          letter-spacing:.06em; color:#be123c; }
.vtm-warn{ margin:6px 0 0; padding:7px 9px; border:1px solid rgba(245,158,11,0.40);
           border-radius:6px; background:var(--frost-amber-wash);
           font-family:var(--frost-mono); font-size:9px; line-height:1.55;
           letter-spacing:.04em; color:#8a5a12; }
.vtm-note{ margin:6px 0 0; font-family:var(--frost-mono); font-size:9px;
           letter-spacing:.06em; text-transform:uppercase; color:var(--frost-teal); }

.vtm-preview{ display:flex; align-items:center; gap:8px; margin:0 0 9px; }
.vtm-preview .k{ font-family:var(--frost-mono); font-size:8px; letter-spacing:.14em;
                 text-transform:uppercase; color:var(--frost-steel); }
.vtm-palette{ display:flex; flex-wrap:wrap; gap:6px; }
.vtm-cell{
  appearance:none; position:relative; display:inline-flex; align-items:center; gap:7px;
  min-height:32px; padding:4px 10px; border:1px solid var(--frost-hair);
  border-radius:6px; background:var(--frost-panel-flat);
  font-family:var(--frost-mono); font-size:9.5px; font-weight:600;
  letter-spacing:.1em; text-transform:uppercase; color:var(--frost-ink-2); cursor:pointer;
}
.vtm-cell i{ width:12px; height:12px; border-radius:50%; flex:none;
             background:var(--vt-tagc, var(--frost-ice)); }
.vtm-cell.is-default i{ background:var(--frost-ice-wash); box-shadow:inset 0 0 0 1px var(--frost-ice); }
.vtm-cell:hover{ background:var(--frost-ice-wash); color:var(--frost-ice-deep); }
.vtm-cell.is-on{ border-color:rgba(14,165,233,0.55);
                 box-shadow:0 0 0 2px rgba(14,165,233,0.22); color:var(--frost-ink); }
.vtm-cell:focus-visible{ outline:2px solid var(--frost-ice); outline-offset:1px; }
.vtm-cell:focus-within{ outline:2px solid var(--frost-ice); outline-offset:1px; }
.vtm-cell:disabled{ opacity:0.5; cursor:default; }
.vtm-cell input[type="color"]{
  position:absolute; inset:0; width:100%; height:100%; opacity:0;
  border:none; padding:0; background:none; cursor:pointer;
}

.vtm-usage{ display:grid; grid-template-columns:minmax(0,1fr) auto; gap:4px 10px; align-items:baseline; margin:0; }
.vtm-usage dt{ font-family:var(--frost-mono); font-size:9px; letter-spacing:.1em;
               text-transform:uppercase; color:var(--frost-steel); }
.vtm-usage dd{ margin:0; font-family:var(--frost-mono); font-size:11px; font-weight:700;
               font-variant-numeric:tabular-nums; color:var(--frost-ink); text-align:right; }
.vtm-agents{ display:flex; flex-wrap:wrap; gap:4px; margin:6px 0 0; padding:0; list-style:none; }
.vtm-agent{ padding:2px 7px; border:1px solid var(--frost-hair-strong); border-radius:6px;
            background:var(--frost-panel-flat); font-family:var(--frost-mono);
            font-size:9px; letter-spacing:.06em; text-transform:uppercase; color:var(--frost-ink-2); }
.vtm-agent.is-inactive{ color:var(--frost-steel); border-style:dashed; }

.vtm-danger{ margin-top:4px; padding:10px; border:1px solid rgba(239,68,68,0.28);
             border-radius:8px; background:var(--frost-rose-wash); }
.vtm-danger p{ margin:0 0 8px; font-size:12px; line-height:1.5; color:var(--frost-ink-2); }
.vtm-danger b{ font-family:var(--frost-mono); font-size:11px; font-weight:700;
               letter-spacing:.04em; text-transform:uppercase; color:#be123c; }
.vtm-confirm{ display:grid; gap:9px; padding:11px; border:1px solid rgba(239,68,68,0.40);
              border-radius:8px; background:#ffffff; }
.vtm-confirm p{ margin:0; font-size:12px; line-height:1.5; color:var(--frost-ink-2); }
.vtm-confirm-acts{ display:flex; gap:8px; flex-wrap:wrap; justify-content:flex-end; }
.vtm-back{
  display:none; align-items:center; gap:6px; width:100%; min-height:40px;
  padding:8px 10px; margin-bottom:6px;
  appearance:none; border:1px solid var(--frost-hair); border-radius:6px;
  background:var(--frost-panel-flat); color:var(--frost-ice-deep);
  font-family:var(--frost-mono); font-size:9px; font-weight:700;
  letter-spacing:.1em; text-transform:uppercase; cursor:pointer;
}
.vtm-landing{
  display:flex; flex-direction:column; align-items:center; justify-content:center;
  gap:8px; height:100%; padding:24px; text-align:center;
}
.vtm-landing h3{ margin:0; font-size:14px; font-weight:600; color:var(--frost-ink); }
.vtm-landing p{ margin:0; font-size:12.5px; line-height:1.5; color:var(--frost-ink-2); max-width:360px; }

@media (max-width:760px){
  .vtm{ grid-template-columns:minmax(0,1fr); height:calc(100dvh - 180px); }
  .vtm-list{ border-right:0; }
  .vtm-detail{ display:none; }
  .vtm[data-pane="detail"] .vtm-list{ display:none; }
  .vtm[data-pane="detail"] .vtm-detail{ display:flex; }
  .vtm-row{ min-height:44px; }
  .vtm-cell{ min-height:44px; padding:8px 12px; font-size:10px; }
  .vtm-input, .vtm-search input{ min-height:44px; font-size:16px; }
  .vtm-back{ display:flex; min-height:44px; }
  .vtm-close{ width:44px; height:44px; }
  .vtm-name .vtm-counts{ font-size:8.5px; }
}
@media (min-width:761px){ .vtm-back{ display:none; } }
`;

/* ---------------------------------------------------------------- manager
   One surface for rename, recolour and delete. It never grants (C10): counts
   and names come from the caller's loaded items + grantees (C7), and every
   destructive step shows its consequence before it happens (C5). */

export type VaultTagItem = { id: string; tags: string[] };
export type VaultTagGrantee = { id: string; name: string; active: boolean; tags: string[] };
export type TagGrantsState = "loading" | "ready" | "unknown";

export type RenameResult = {
  ok: boolean;
  merged?: boolean;
  agents?: number;
  /** false when the server took the case-only no-op (C2 step 2: no writes) */
  changed?: boolean;
  /** false when the cosmetic colour move failed (C3: access is already right) */
  colourSaved?: boolean;
  error?: string;
};

export type DeleteResult = { ok: boolean; error?: string };

export type VaultTagManagerProps = {
  open: boolean;
  onClose: () => void;
  /** loaded vault items — item counts come from here, never invented */
  items: VaultTagItem[];
  /** loaded grantees — agent counts and names come from here */
  grantees: VaultTagGrantee[];
  grantsState: TagGrantsState;
  tagColors: Record<string, string>;
  /** the one place in the vault that writes prefs.tagColors. Resolve false
   *  when the write failed so the manager can say the colour did not save. */
  onColour: (tag: string, colour: string | null) => void | boolean | Promise<boolean>;
  /** one call, one server transaction (C2) */
  onRename?: (from: string, to: string) => Promise<RenameResult>;
  /** one call, one server transaction (C4) */
  onDelete?: (tag: string) => Promise<DeleteResult>;
};

type ManagerRow = {
  key: string;
  tag: string;
  items: number;
  agentIds: string[];
  orphan: boolean;
};

function countGlyph(state: TagGrantsState, n: number): string {
  if (state === "loading") return "\u2026";
  if (state === "unknown") return "\u2014";
  return String(n);
}

export function VaultTagManager({
  open,
  onClose,
  items,
  grantees,
  grantsState,
  tagColors,
  onColour,
  onRename,
  onDelete,
}: VaultTagManagerProps) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [pane, setPane] = useState<"list" | "detail">("list");
  const [renameDraft, setRenameDraft] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameErr, setRenameErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [colourErr, setColourErr] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteErr, setDeleteErr] = useState<string | null>(null);
  const paneRef = useRef<HTMLDivElement | null>(null);
  const firstRef = useRef<HTMLButtonElement | null>(null);
  const noteTimer = useRef<number | null>(null);

  const rows = useMemo<ManagerRow[]>(() => {
    const byKey = new Map<string, { tag: string; items: Set<string>; agents: Set<string>; orphan: boolean }>();
    const touch = (raw: string) => {
      const key = tagKey(raw);
      if (!key) return null;
      let entry = byKey.get(key);
      if (!entry) {
        entry = { tag: raw, items: new Set(), agents: new Set(), orphan: false };
        byKey.set(key, entry);
      }
      return entry;
    };
    for (const item of items) for (const raw of item.tags) touch(raw)?.items.add(item.id);
    // Orphaned grants are only surfaced where they can be repaired (C6).
    if (onDelete) {
      for (const grantee of grantees) {
        for (const raw of grantee.tags) {
          const key = tagKey(raw);
          if (!key || byKey.has(key)) continue;
          byKey.set(key, { tag: raw, items: new Set(), agents: new Set(), orphan: true });
        }
      }
    }
    for (const grantee of grantees) {
      for (const raw of grantee.tags) byKey.get(tagKey(raw))?.agents.add(grantee.id);
    }
    const list: ManagerRow[] = [];
    byKey.forEach((entry, key) => {
      list.push({
        key,
        tag: entry.tag,
        items: entry.items.size,
        agentIds: [...entry.agents],
        orphan: entry.orphan,
      });
    });
    list.sort((a, b) => a.tag.localeCompare(b.tag));
    return list;
  }, [items, grantees, onDelete]);

  const lowerQuery = query.trim().toLowerCase();
  const visible = useMemo(
    () => (lowerQuery ? rows.filter((row) => row.tag.toLowerCase().includes(lowerQuery)) : rows),
    [rows, lowerQuery],
  );
  const itemRows = visible.filter((row) => !row.orphan);
  const orphanRows = visible.filter((row) => row.orphan);

  const current = selected ? rows.find((row) => row.key === selected) ?? null : null;
  const currentGrantees = current
    ? grantees.filter((agent) => current.agentIds.includes(agent.id))
    : [];
  const tone: TagTone = current ? tagToneOf(tagColors, current.tag) : "default";
  const legacyColour = tone === "custom" ? tagColors[current?.tag ?? ""] : null;

  /** Rename target that already exists (case-insensitively) = a merge. */
  const mergeRow = useMemo(() => {
    const target = tagKey(renameDraft);
    if (!current || !target || target === current.key) return null;
    return rows.find((row) => row.key === target) ?? null;
  }, [renameDraft, current, rows]);

  const showNote = useCallback((text: string) => {
    setNote(text);
    if (noteTimer.current) window.clearTimeout(noteTimer.current);
    noteTimer.current = window.setTimeout(() => setNote(null), 4000);
  }, []);

  useEffect(
    () => () => {
      if (noteTimer.current) window.clearTimeout(noteTimer.current);
    },
    [],
  );

  // Reset per-tag UI when the selection changes or the manager closes.
  useEffect(() => {
    setRenameDraft(current?.tag ?? "");
    setRenameErr(null);
    setColourErr(null);
    setConfirming(false);
    setDeleteErr(null);
  }, [current?.key, current?.tag, open]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setPane("list");
    setNote(null);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.setTimeout(() => firstRef.current?.focus(), 0);
    const focusables = (): HTMLElement[] => {
      const pane = paneRef.current;
      if (!pane) return [];
      return Array.from(
        pane.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      // aria-modal without a trap would let Tab wander onto the page behind.
      const nodes = focusables();
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const activeEl = document.activeElement;
      if (event.shiftKey && (activeEl === first || !paneRef.current?.contains(activeEl))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && activeEl === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, onClose]);

  const select = (key: string) => {
    setSelected(key);
    setPane("detail");
  };

  /** The palette writes through the caller's existing debounced prefs PATCH.
   *  A failed write is cosmetic only, and says so inline (spec 2.3). */
  const chooseColour = (colour: string | null) => {
    if (!current) return;
    setColourErr(null);
    void Promise.resolve(onColour(current.tag, colour)).then((ok) => {
      if (ok === false) {
        setColourErr("Colour not saved. Tag colours need the user-prefs endpoint.");
      }
    });
  };

  const submitRename = async () => {
    if (!current || !onRename || renameBusy) return;
    const next = renameDraft.trim();
    if (!next) return;
    if (next.length > 40) {
      setRenameErr("40 characters maximum");
      return;
    }
    if (next.toLowerCase() === current.key) {
      setRenameErr(null);
      return;
    }
    setRenameBusy(true);
    setRenameErr(null);
    const result = await onRename(current.tag, next);
    setRenameBusy(false);
    if (!result.ok) {
      setRenameErr(result.error ?? "Could not rename that tag.");
      return;
    }
    setRenameDraft(next);
    if (result.changed === false) return;
    // Keep the selection on the renamed (or merged-into) spelling, so the
    // detail pane follows the tag instead of falling back to the list.
    setSelected(tagKey(next));
    if (result.colourSaved === false) showNote("Renamed. Colour not saved.");
    else if (typeof result.agents === "number") {
      showNote(
        result.agents === 1
          ? "Renamed. 1 agent keeps access."
          : `Renamed. ${result.agents} agents keep access.`,
      );
    } else showNote("Renamed.");
  };

  const submitDelete = async () => {
    if (!current || !onDelete || deleteBusy) return;
    if (grantsState !== "ready") return;
    setDeleteBusy(true);
    setDeleteErr(null);
    const result = await onDelete(current.tag);
    setDeleteBusy(false);
    if (!result.ok) {
      setDeleteErr(result.error ?? "Could not delete that tag.");
      return;
    }
    setConfirming(false);
    setSelected(null);
    setPane("list");
  };

  /** Something is always selected while tags exist, so the detail pane never
   *  renders an empty right column (and 390px never lands on a blank view). */
  useEffect(() => {
    if (!open || selected !== null || rows.length === 0) return;
    setSelected(rows[0].key);
  }, [open, selected, rows]);

  if (!open) return null;

  const agentLine = (names: string[]): string => names.join(", ");

  return createPortal(
    <div
      className="vt-pop-backdrop vtm-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={paneRef}
        className="vtm-pane"
        role="dialog"
        aria-modal="true"
        aria-label="Tags"
        tabIndex={-1}
      >
        <div className="vtm-hd">
          <div>
            <div className="vtm-title">Tags</div>
          </div>
          <button
            type="button"
            ref={firstRef}
            className="vtm-close"
            aria-label="Close tag manager"
            onClick={onClose}
          >
            &times;
          </button>
        </div>

        <div className="vtm" data-pane={pane}>
          <div className="vtm-list">
            <div className="vtm-search">
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="7" cy="7" r="4.2" />
                <path d="M10.2 10.2L13.5 13.5" />
              </svg>
              <input
                type="text"
                aria-label="Search tags"
                placeholder="Search tags"
                autoComplete="off"
                spellCheck={false}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </div>
            <div className="vtm-rows">
              {rows.length === 0 ? (
                <p className="vtm-empty">No tags yet</p>
              ) : itemRows.length === 0 && orphanRows.length === 0 ? (
                <p className="vtm-empty">No matches</p>
              ) : (
                <>
                  {itemRows.map((row) => (
                    <button
                      key={row.key}
                      type="button"
                      className={`vtm-row${selected === row.key ? " is-on" : ""}`}
                      aria-current={selected === row.key}
                      onClick={() => select(row.key)}
                    >
                      <span
                        className={`vtm-dot${
                          tagToneOf(tagColors, row.tag) === "default" ? " is-default" : ""
                        }`}
                        style={
                          tagColourOf(tagColors, row.tag)
                            ? ({
                                ["--vt-tagc" as string]: tagColourOf(tagColors, row.tag),
                              } as CSSProperties)
                            : undefined
                        }
                        aria-hidden="true"
                      />
                      <span className="vtm-row-t">{row.tag}</span>
                      <span className="vtm-row-n">
                        {row.items} &middot; {countGlyph(grantsState, row.agentIds.length)}
                      </span>
                    </button>
                  ))}
                  {orphanRows.length > 0 && (
                    <>
                      <p className="vtm-group">Granted, no items</p>
                      {orphanRows.map((row) => (
                        <button
                          key={row.key}
                          type="button"
                          className={`vtm-row${selected === row.key ? " is-on" : ""}`}
                          aria-current={selected === row.key}
                          onClick={() => select(row.key)}
                        >
                          <span
                            className={`vtm-dot${
                              tagToneOf(tagColors, row.tag) === "default" ? " is-default" : ""
                            }`}
                            aria-hidden="true"
                          />
                          <span className="vtm-row-t">{row.tag}</span>
                          <span className="vtm-row-n">
                            0 &middot; {countGlyph(grantsState, row.agentIds.length)}
                          </span>
                        </button>
                      ))}
                    </>
                  )}
                </>
              )}
            </div>
          </div>

          {rows.length === 0 ? (
            <div className="vtm-detail">
              <div className="vtm-landing">
                <h3>No tags yet</h3>
                <p>
                  Tags appear here when you add one to a credential. Open a credential, use its
                  Tags field, then come back to rename, recolour or delete.
                </p>
              </div>
            </div>
          ) : current ? (
            <div className="vtm-detail">
              <button type="button" className="vtm-back" onClick={() => setPane("list")}>
                <svg width="10" height="10" viewBox="0 0 12 12" aria-hidden="true">
                  <path
                    d="M7.5 2.5L4 6l3.5 3.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                All tags
              </button>

              <div className="vtm-block">
                <div className="vtm-name">
                  <span
                    className={`vtm-dot${tone === "default" ? " is-default" : ""}`}
                    style={
                      tagColourOf(tagColors, current.tag)
                        ? ({
                            ["--vt-tagc" as string]: tagColourOf(tagColors, current.tag),
                          } as CSSProperties)
                        : undefined
                    }
                    aria-hidden="true"
                  />
                  <b title={current.tag}>{current.tag}</b>
                  <span className="vtm-counts">
                    {current.items} &middot; {countGlyph(grantsState, current.agentIds.length)}
                  </span>
                </div>
              </div>

              {onRename && (
                <div className="vtm-block">
                  <p className="vtm-h">Rename</p>
                  <div className="vtm-row2">
                    <input
                      className="vtm-input"
                      value={renameDraft}
                      disabled={renameBusy}
                      aria-label="Rename tag"
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(event) => {
                        setRenameDraft(event.target.value);
                        setRenameErr(null);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void submitRename();
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="vt-bbtn"
                      aria-busy={renameBusy}
                      disabled={renameBusy || !renameDraft.trim()}
                      onClick={() => void submitRename()}
                    >
                      {renameBusy ? "Saving" : "Save"}
                    </button>
                  </div>
                  {renameErr && <p className="vtm-err">{renameErr}</p>}
                  {(() => {
                    const next = renameDraft.trim();
                    const nextKey = tagKey(next);
                    if (!next || nextKey === current.key) return null;
                    if (mergeRow) {
                      const a = countGlyph(grantsState, current.agentIds.length);
                      const b = countGlyph(grantsState, mergeRow.agentIds.length);
                      return (
                        <p className="vtm-warn">
                          {mergeRow.tag} already exists. Renaming merges them: {current.items} +{" "}
                          {mergeRow.items} credentials, {a} + {b} agents.
                        </p>
                      );
                    }
                    return (
                      <p className="vtm-warn">
                        Renaming to {next} moves the grant with it. {current.items} credentials
                        updated.{" "}
                        {grantsState === "ready"
                          ? `${current.agentIds.length} ${
                              current.agentIds.length === 1 ? "agent" : "agents"
                            } keep access${
                              currentGrantees.length ? `: ${agentLine(currentGrantees.map((g) => g.name))}` : "."
                            }`
                          : grantsState === "loading"
                            ? "Agent access is still loading."
                            : "Agent access could not be loaded."}
                      </p>
                    );
                  })()}
                  {note && <p className="vtm-note">{note}</p>}
                </div>
              )}

              <div className="vtm-block">
                <p className="vtm-h">Colour</p>
                <div className="vtm-preview">
                  <span className="k">Preview</span>
                  <span
                    className="vt-tag"
                    data-tone={tone}
                    title={current.tag}
                    style={
                      tagColourOf(tagColors, current.tag)
                        ? ({
                            ["--vt-tagc" as string]: tagColourOf(tagColors, current.tag),
                          } as CSSProperties)
                        : undefined
                    }
                  >
                    <span className="vt-tag-dot" aria-hidden="true" />
                    <span className="vt-tag-t">{current.tag}</span>
                  </span>
                </div>
                <div className="vtm-palette" role="group" aria-label="Tag colour">
                  {TAG_TONES.map((name) => (
                    <button
                      key={name}
                      type="button"
                      className={`vtm-cell${tone === name ? " is-on" : ""}`}
                      aria-pressed={tone === name}
                      onClick={() => chooseColour(name)}
                    >
                      <i
                        style={{ ["--vt-tagc" as string]: `var(${TONE_TOKENS[name]})` }}
                        aria-hidden="true"
                      />
                      {TAG_TONE_LABELS[name]}
                    </button>
                  ))}
                  <button
                    type="button"
                    className={`vtm-cell is-default${tone === "default" ? " is-on" : ""}`}
                    aria-pressed={tone === "default"}
                    onClick={() => chooseColour(null)}
                  >
                    <i aria-hidden="true" />
                    Default
                  </button>
                  {tone === "custom" && legacyColour && (
                    <button
                      type="button"
                      className={`vtm-cell${tone === "custom" ? " is-on" : ""}`}
                      aria-pressed={tone === "custom"}
                      title="Custom colour"
                    >
                      <i style={{ background: legacyColour }} aria-hidden="true" />
                      Custom
                      <input
                        type="color"
                        aria-label="Custom colour"
                        value={toInputHex(legacyColour)}
                        onChange={(event) => chooseColour(event.target.value)}
                      />
                    </button>
                  )}
                </div>
                {colourErr && <p className="vtm-err">{colourErr}</p>}
              </div>

              <div className="vtm-block">
                <dl className="vtm-usage">
                  <dt>Items carrying it</dt>
                  <dd>{current.items}</dd>
                  <dt>Agents granted it</dt>
                  <dd>{countGlyph(grantsState, current.agentIds.length)}</dd>
                </dl>
                {grantsState === "ready" && currentGrantees.length > 0 && (
                  <ul className="vtm-agents">
                    {currentGrantees.map((agent) => (
                      <li
                        key={agent.id}
                        className={`vtm-agent${agent.active ? "" : " is-inactive"}`}
                      >
                        {agent.name}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {onDelete && (
                <div className="vtm-block">
                  {!confirming ? (
                    <div className="vtm-danger">
                      <p>
                        <b>{current.tag}</b>
                        <br />
                        {current.items} credentials carry this tag.{" "}
                        {grantsState === "ready"
                          ? current.agentIds.length === 0
                            ? "No agent is granted this tag."
                            : `${current.agentIds.length} ${
                                current.agentIds.length === 1 ? "agent is" : "agents are"
                              } granted it: ${agentLine(currentGrantees.map((g) => g.name))}.`
                          : grantsState === "loading"
                            ? "Agent access is still loading."
                            : "Agent access could not be loaded. Retry before deleting."}
                      </p>
                      <button
                        type="button"
                        className="vt-bbtn is-danger"
                        disabled={grantsState !== "ready"}
                        onClick={() => setConfirming(true)}
                      >
                        Delete tag
                      </button>
                    </div>
                  ) : (
                    <div className="vtm-confirm">
                      <p>
                        Delete "{current.tag}"? It comes off {current.items} credentials
                        {grantsState === "ready"
                          ? current.agentIds.length === 0
                            ? " and revokes it from no agent. No agent is granted this tag."
                            : ` and revokes it from ${current.agentIds.length} ${
                                current.agentIds.length === 1 ? "agent" : "agents"
                              }: ${agentLine(currentGrantees.map((g) => g.name))}.`
                          : grantsState === "loading"
                            ? " Agent access is still loading."
                            : " Agent access could not be loaded. Retry before deleting."}{" "}
                        They keep access to everything else. This cannot be undone.
                      </p>
                      {deleteErr && <p className="vtm-err">{deleteErr}</p>}
                      <div className="vtm-confirm-acts">
                        <button
                          type="button"
                          className="vt-bbtn"
                          disabled={deleteBusy}
                          onClick={() => setConfirming(false)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="vt-bbtn is-danger is-armed"
                          aria-busy={deleteBusy}
                          disabled={deleteBusy || grantsState !== "ready"}
                          onClick={() => void submitDelete()}
                        >
                          {deleteBusy ? "Deleting" : "Delete"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}

ensureVaultTagsCss();
