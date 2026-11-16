/* The shared link chip language (13a), used on all three sides — the Mission
   board card face + peek, the Chronology event editor and the card detail rail. Two exports:

     LinkChip        one compact 24px chip: TYPE badge + label (+ muted mono
                     meta) + an optional × where detach is allowed. The whole
                     chip minus the × is a button that opens the target.
     LinkAttachPicker the inline attach block: kind chips swap a live search
                     over tasks / pages / events (URL takes two text fields),
                     one implementation imported by every host.

   Badge colours come from CSS tokens only (--frost-violet / -teal / -ice /
   -steel), never a hardcoded hex. Both components self-inject their CSS once
   (the SelectSheet pattern) so hosts just render them. */

import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";
import type { LinkRel } from "../types";

/* -------------------------------------------------------------------------- */
/* CSS                                                                          */
/* -------------------------------------------------------------------------- */

const LINK_CHIPS_CSS = `
.lc-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  max-width: 100%;
  padding: 0 8px;
  border: 1px solid var(--frost-hair);
  border-radius: 6px;
  background: var(--frost-panel-2);
  font-size: 11px;
  line-height: 1;
  color: var(--frost-ink);
  cursor: pointer;
  transition: border-color 120ms ease, background 120ms ease;
}
.lc-chip:hover { border-color: var(--frost-hair-strong); background: var(--frost-panel-flat); }
.lc-chip:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 1px; }
.lc-badge {
  flex: none;
  font-family: var(--frost-mono);
  font-size: 8px;
  font-weight: 700;
  letter-spacing: 0.06em;
  padding: 2px 4px;
  border-radius: 4px;
  text-transform: uppercase;
}
.lc-badge--task  { color: var(--frost-violet); background: var(--frost-violet-wash); }
.lc-badge--event { color: var(--frost-teal);   background: var(--frost-teal-wash); }
.lc-badge--page  { color: var(--frost-ice-deep); background: var(--frost-ice-wash); }
.lc-badge--url   { color: var(--frost-steel);  background: rgba(100, 116, 139, 0.12); }
.lc-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 220px;
}
.lc-meta {
  flex: none;
  font-family: var(--frost-mono);
  font-size: 10px;
  color: var(--frost-ink-3);
}
.lc-x {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  margin-left: 2px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--frost-ink-3);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
}
.lc-x:hover { background: var(--frost-rose-wash); color: var(--frost-rose); }
.lc-x--armed {
  width: auto;
  padding: 0 6px;
  font-family: var(--frost-mono);
  font-size: 9px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--frost-rose);
  background: var(--frost-rose-wash);
}
.lc-list { display: flex; flex-wrap: wrap; gap: 6px; }

/* --- attach picker --- */
.lc-picker {
  border: 1px dashed var(--frost-ice);
  border-radius: 8px;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.lc-kinds { display: flex; flex-wrap: wrap; gap: 4px; }
.lc-kind {
  height: 24px;
  padding: 0 10px;
  border: 1px solid var(--frost-hair);
  border-radius: 12px;
  background: transparent;
  font-family: var(--frost-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--frost-ink-2);
  cursor: pointer;
}
.lc-kind--on {
  background: var(--frost-ice-wash-2);
  border-color: var(--frost-ice);
  color: var(--frost-ice-deep);
}
.lc-search {
  width: 100%;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--frost-hair);
  border-radius: 6px;
  background: var(--frost-panel-flat);
  font-size: 12px;
  color: var(--frost-ink);
}
.lc-search:focus { outline: none; border-color: var(--frost-ice); }
.lc-results {
  max-height: 180px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.lc-result {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 6px 8px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  text-align: left;
  cursor: pointer;
}
.lc-result:hover { background: var(--frost-panel-3); }
.lc-result--on { background: var(--frost-ice-wash); border-color: var(--frost-ice); }
.lc-result-title { font-size: 12px; color: var(--frost-ink); }
.lc-result-sub { font-size: 10px; color: var(--frost-ink-3); }
.lc-empty { font-size: 11px; color: var(--frost-ink-3); padding: 4px 2px; }
.lc-url-row { display: flex; gap: 6px; }
.lc-url-row .lc-search { flex: 1; }
.lc-attach {
  align-self: flex-end;
  height: 26px;
  padding: 0 12px;
  border: 1px solid var(--frost-ice);
  border-radius: 13px;
  background: var(--frost-ice);
  font-family: var(--frost-mono);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: #fff;
  cursor: pointer;
}
.lc-attach:disabled { opacity: 0.4; cursor: not-allowed; }
.lc-attach:not(:disabled):hover { background: var(--frost-ice-deep); }

/* --- the whole section (header row + chips + hint), one per host --- */
.lsec { display: flex; flex-direction: column; gap: 8px; }
.lsec-head { display: flex; align-items: center; gap: 8px; }
.lsec-lbl {
  flex: none;
  font-family: var(--frost-mono);
  font-size: 8px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
}
.lsec-rule { flex: 1; height: 1px; background: var(--frost-hair); }
.lsec-add {
  flex: none;
  height: 24px;
  padding: 0 10px;
  border: 1px solid var(--frost-ice);
  border-radius: 12px;
  background: transparent;
  font-family: var(--frost-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--frost-ice-deep);
  cursor: pointer;
}
.lsec-add:hover { background: var(--frost-ice-wash); }
.lsec-add:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 1px; }
.lsec-hint { font-size: 10.5px; line-height: 1.45; color: var(--frost-ink-3); }
.lsec-notice { font-size: 10.5px; color: var(--frost-rose); }

@media (max-width: 640px) {
  /* Phone: every chip and pill clears the 44px touch target. */
  .lc-chip { height: 44px; padding: 0 12px; font-size: 12px; }
  .lc-label { max-width: 150px; }
  .lc-x { width: 28px; height: 28px; font-size: 16px; }
  .lc-x--armed { width: auto; height: 28px; padding: 0 10px; }
  .lc-kind { height: 44px; padding: 0 16px; font-size: 11px; }
  .lc-search { height: 44px; font-size: 13px; }
  .lc-result { padding: 12px 10px; }
  .lc-result-title { font-size: 13px; }
  .lc-attach { height: 44px; padding: 0 20px; border-radius: 22px; }
  .lc-url-row { flex-direction: column; }
  .lsec-add { height: 44px; padding: 0 16px; border-radius: 22px; }
}
`;

/** Inject the chip CSS once; safe under strict-mode double mounts and HMR. */
export function ensureLinkChipsCss(): void {
  if (typeof document === "undefined") return;
  if (document.head.querySelector("style[data-linkchips-css]")) return;
  const style = document.createElement("style");
  style.setAttribute("data-linkchips-css", "");
  style.textContent = LINK_CHIPS_CSS;
  document.head.appendChild(style);
}

ensureLinkChipsCss();

/* -------------------------------------------------------------------------- */
/* Chip                                                                         */
/* -------------------------------------------------------------------------- */

export type LinkChipData = {
  id: string;
  kind: "task" | "page" | "event" | "url";
  label: string;
  meta?: string | null;
  href?: string | null;
};

const BADGE_KEY: Record<LinkChipData["kind"], string> = {
  task: "links.kindTask",
  page: "links.kindPage",
  event: "links.kindEvent",
  url: "links.kindUrl",
};

export function LinkChip({
  chip,
  onOpen,
  onDetach,
  detachArmed,
}: {
  chip: LinkChipData;
  onOpen?: () => void;
  onDetach?: () => void;
  detachArmed?: boolean;
}) {
  const { t } = useI18n();
  const badge = t(BADGE_KEY[chip.kind]);
  return (
    <span className="lc-chip" role="button" tabIndex={0} onClick={onOpen}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpen?.(); } }}
      aria-label={`${badge}: ${chip.label}`}>
      <span className={`lc-badge lc-badge--${chip.kind}`}>{badge}</span>
      <span className="lc-label">{chip.label}</span>
      {chip.meta ? <span className="lc-meta">{chip.meta}</span> : null}
      {onDetach ? (
        detachArmed ? (
          <button className="lc-x lc-x--armed" onClick={(e) => { e.stopPropagation(); onDetach(); }}>
            {t("links.detachConfirm")}
          </button>
        ) : (
          <button className="lc-x" aria-label={t("links.detach")}
            onClick={(e) => { e.stopPropagation(); onDetach(); }}>
            ×
          </button>
        )
      ) : null}
    </span>
  );
}

/** Convenience: a wrapping row of chips. */
export function LinkChipList({ chips }: { chips: LinkChipData[] }) {
  return (
    <span className="lc-list">
      {chips.map((chip) => (
        <LinkChip key={`${chip.kind}:${chip.id}`} chip={chip} />
      ))}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* Attach picker                                                                */
/* -------------------------------------------------------------------------- */

export type PickerKind = "task" | "event" | "url";

export type AttachTarget = {
  kind: PickerKind;
  id?: string;
  title?: string;
  url?: string;
  label?: string;
};

type SearchResult = { id: string; title: string; subtitle: string };

const KIND_SEARCH_KEY: Record<Exclude<PickerKind, "url">, string> = {
  task: "links.searchTask",
  event: "links.searchEvent",
};

/** server search kind — the endpoint calls cards "card" not "task". */
const KIND_ENDPOINT: Record<Exclude<PickerKind, "url">, string> = {
  task: "card",
  event: "event",
};

export function LinkAttachPicker({
  kinds,
  selfId,
  excludeIds,
  onAttach,
}: {
  kinds: PickerKind[];
  selfId?: string;
  excludeIds?: string[];
  onAttach: (target: AttachTarget) => void;
}) {
  const { t } = useI18n();
  const [kind, setKind] = useState<PickerKind>(kinds[0] ?? "task");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [selected, setSelected] = useState<SearchResult | null>(null);
  const [urlLabel, setUrlLabel] = useState("");
  const [urlHref, setUrlHref] = useState("");
  const seqRef = useRef(0);

  const hidden = new Set<string>([selfId ?? "", ...(excludeIds ?? [])]);

  // Live search, debounced; the seq guard drops out-of-order responses.
  useEffect(() => {
    if (kind === "url") return;
    const trimmed = query.trim();
    const seq = ++seqRef.current;
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ kind: KIND_ENDPOINT[kind as Exclude<PickerKind, "url">] });
        if (trimmed) params.set("q", trimmed);
        const res = await fetch(`/api/user/links/search?${params.toString()}`, { credentials: "include" });
        if (!res.ok) return;
        const data = (await res.json()) as { items: SearchResult[] };
        if (seq !== seqRef.current) return;
        setResults(data.items.filter((item) => !hidden.has(item.id)));
      } catch {
        if (seq === seqRef.current) setResults([]);
      }
    }, 200);
    return () => window.clearTimeout(timer);
    // hidden is derived from props; re-run only on the inputs that matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, query, selfId, excludeIds?.join(",")]);

  const reset = useCallback(() => {
    setQuery("");
    setSelected(null);
    setUrlLabel("");
    setUrlHref("");
  }, []);

  const attachEnabled =
    kind === "url" ? urlHref.trim().length > 0 : selected !== null;

  const handleAttach = () => {
    if (kind === "url") {
      onAttach({ kind: "url", url: urlHref.trim(), label: urlLabel.trim() || urlHref.trim() });
    } else if (selected) {
      onAttach({ kind, id: selected.id, title: selected.title });
    }
    reset();
  };

  return (
    <div className="lc-picker">
      <div className="lc-kinds">
        {kinds.map((k) => (
          <button
            key={k}
            className={`lc-kind${k === kind ? " lc-kind--on" : ""}`}
            onClick={() => { setKind(k); setSelected(null); }}
          >
            {t(BADGE_KEY[k])}
          </button>
        ))}
      </div>

      {kind === "url" ? (
        <div className="lc-url-row">
          <input
            className="lc-search"
            placeholder={t("links.urlLabel")}
            value={urlLabel}
            onChange={(e) => setUrlLabel(e.target.value)}
          />
          <input
            className="lc-search"
            placeholder={t("links.urlPlaceholder")}
            value={urlHref}
            onChange={(e) => setUrlHref(e.target.value)}
          />
        </div>
      ) : (
        <>
          <input
            className="lc-search"
            placeholder={t(KIND_SEARCH_KEY[kind as Exclude<PickerKind, "url">])}
            value={query}
            onChange={(e) => { setQuery(e.target.value); setSelected(null); }}
          />
          <div className="lc-results">
            {results.length === 0 ? (
              <div className="lc-empty">{t("links.searchNothing")}</div>
            ) : (
              results.map((item) => (
                <button
                  key={item.id}
                  className={`lc-result${selected?.id === item.id ? " lc-result--on" : ""}`}
                  onClick={() => setSelected(item)}
                >
                  <span className="lc-result-title">{item.title}</span>
                  {item.subtitle ? <span className="lc-result-sub">{item.subtitle}</span> : null}
                </button>
              ))
            )}
          </div>
        </>
      )}

      <button className="lc-attach" disabled={!attachEnabled} onClick={handleAttach}>
        {t("links.attach")}
      </button>
    </div>
  );
}

/** Map a hydrated server relation into chip data. */
export function relToChip(rel: LinkRel): LinkChipData {
  return { id: rel.id, kind: rel.kind, label: rel.label, meta: rel.meta, href: rel.href };
}

/* -------------------------------------------------------------------------- */
/* LinksSection — the whole block, one implementation for every host            */
/* -------------------------------------------------------------------------- */

/**
 * The full Links block (13c/13d): it fetches its own relations for one host
 * record (an event or a page), renders them as chips with an armed two-tap
 * detach, and reuses LinkAttachPicker for the ＋ Attach flow. Hosts pass
 * `onOpen` (how this surface navigates) and the hint line text.
 *
 * Detach is optimistic and self-healing: the chip vanishes instantly, and a
 * failed DELETE puts the list back. A vanished target never renders #ERROR —
 * a row whose endpoint no longer resolves is dropped server-side.
 */
export function LinksSection({
  type,
  id,
  onOpen,
  hint,
  kinds = ["task", "event", "url"],
  className,
}: {
  type: "event";
  id: string;
  onOpen: (href: string) => void;
  /** the two-way hint line from the render, already translated by the host. */
  hint: string;
  /** URL kind is offered only where a URL store exists (the card side). */
  kinds?: PickerKind[];
  className?: string;
}) {
  const { t } = useI18n();
  const [items, setItems] = useState<LinkRel[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [armedId, setArmedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/user/links?type=${type}&id=${encodeURIComponent(id)}`, {
        credentials: "include",
      });
      if (!res.ok) {
        setItems([]);
        return;
      }
      const data = (await res.json()) as { items: LinkRel[] };
      setItems(Array.isArray(data.items) ? data.items : []);
    } catch {
      setItems([]);
    }
  }, [type, id]);

  useEffect(() => {
    void load();
  }, [load]);

  const attach = async (target: AttachTarget) => {
    if (!target.id) return; // URL pills have no event/page-side store yet
    setNotice(null);
    try {
      const res = await fetch("/api/user/links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          type,
          id,
          targetType: target.kind === "task" ? "card" : target.kind,
          targetId: target.id,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { message?: string } | null;
        setNotice(body?.message ?? t("links.searchNothing"));
        return;
      }
      setPickerOpen(false);
      await load();
    } catch {
      setNotice(t("links.searchNothing"));
    }
  };

  const detach = async (rel: LinkRel) => {
    if (armedId !== rel.id) {
      setArmedId(rel.id);
      return;
    }
    const snapshot = items;
    setItems(items.filter((r) => r.id !== rel.id)); // vanish at once
    setArmedId(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/user/links/${rel.id}`, {
        method: "DELETE",
        credentials: "include",
      });
      if (!res.ok) setItems(snapshot); // failed detach: put the chip back
    } catch {
      setItems(snapshot);
    }
  };

  /* Page-kind relations are legacy data from the removed Workstation module:
     keep them out of the rendered list rather than offer a dead pill. */
  const visibleItems = items.filter((rel) => rel.kind !== "page");

  return (
    <div className={`lsec${className ? ` ${className}` : ""}`}>
      <div className="lsec-head">
        <span className="lsec-lbl">{t("links.title")}</span>
        <span className="lsec-rule" />
        <button
          type="button"
          className="lsec-add"
          onClick={() => {
            setPickerOpen((open) => !open);
            setArmedId(null);
          }}
        >
          {pickerOpen ? t("common.close") : t("links.attach")}
        </button>
      </div>

      {visibleItems.length === 0 ? (
        <p className="lc-empty">{t("links.noLinks")}</p>
      ) : (
        <div className="lc-list">
          {visibleItems.map((rel) => (
            <LinkChip
              key={rel.id}
              chip={relToChip(rel)}
              onOpen={() => onOpen(rel.href)}
              onDetach={() => void detach(rel)}
              detachArmed={armedId === rel.id}
            />
          ))}
        </div>
      )}

      {notice ? <p className="lsec-notice">{notice}</p> : null}

      {pickerOpen ? (
        <LinkAttachPicker
          kinds={kinds}
          selfId={id}
          excludeIds={visibleItems.map((rel) => rel.targetId ?? rel.id)}
          onAttach={(target) => void attach(target)}
        />
      ) : null}

      <p className="lsec-hint">{hint}</p>
    </div>
  );
}
