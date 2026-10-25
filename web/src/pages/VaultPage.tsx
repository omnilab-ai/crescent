import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import { SelectSheet, type SelectSheetOption } from "../components/SelectSheet";
import type { VaultItem } from "../types";

/* ---------------------------------------------------------------------------
   Crescent Vault — sealed credentials.

   Frost rebuild: the toolbar and form sheet reuse the .fc-page contract; each
   credential is an "Ice shelf telemetry" widget — a faceted glacier card with
   HUD chips, a hairline crease set, and a sealed password strip at the foot.
   ------------------------------------------------------------------------- */

const VAULT_CSS = `
/* ------------------------------------------------------------------ page */
.vt-page { width: 100%; max-width: 1080px; margin: 0 auto; font-size: 13px; }
.vt-page .fc-head { align-items: center; }
.vt-page .fc-body { display: flex; flex-direction: column; gap: 16px; }
.vt-count {
  margin-left: auto;
  font-family: var(--frost-mono);
  font-size: 10.5px;
  letter-spacing: 0.08em;
  color: var(--frost-ink-2);
  background: var(--frost-glass);
  border: 1px solid var(--frost-hair);
  border-radius: 999px;
  padding: 4px 10px;
  box-shadow: inset 0 1px 0 rgba(255,255,255,0.72), var(--frost-shadow);
}

/* ------------------------------------------------------------- toolbar */
.vt-toolbar { display: flex; align-items: center; gap: 10px; }
.vt-toolbar .vt-add {
  background: linear-gradient(180deg, #0ea5e9 0%, #0284c7 100%);
  border: 1px solid rgba(2, 132, 199, 0.55);
  color: #ffffff;
  font-weight: 600;
  border-radius: 10px;
  min-height: 40px;
  padding: 8px 15px;
  font-size: 13px;
  cursor: pointer;
  box-shadow: var(--frost-glow);
  transition: box-shadow .2s ease, background .2s ease, border-color .2s ease;
}
.vt-toolbar .vt-add:hover {
  background: linear-gradient(180deg, #38bdf8 0%, #0ea5e9 100%);
  border-color: rgba(2, 132, 199, 0.72);
  box-shadow: rgba(14, 165, 233, 0.42) 0 8px 20px -8px;
}
.vt-toolbar .vt-add:focus-visible,
.vt-page .btn:focus-visible,
.vt-btn:focus-visible { outline: 2px solid #0ea5e9; outline-offset: 2px; }

/* ------------------------------------------------------------ form sheet */
.vt-sheet { padding: 16px; display: flex; flex-direction: column; gap: 12px; }
.vt-sheet-title { font-size: 13px; font-weight: 600; color: var(--frost-ink); }
.vt-grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.vt-field { display: flex; flex-direction: column; gap: 5px; }
.vt-field.vt-span2 { grid-column: 1 / -1; }
.vt-field label, .vt-field .vt-label {
  font-family: var(--frost-mono);
  font-size: 9px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
}
.vt-field input, .vt-field textarea {
  font: inherit;
  color: var(--frost-ink);
  background: rgba(255,255,255,0.8);
  border: 1px solid var(--frost-hair);
  border-radius: var(--frost-radius-sm);
  padding: 8px 10px;
  font-size: 13px;
}
.vt-field input { min-height: 40px; }
.vt-field textarea { min-height: 64px; resize: vertical; font-family: var(--frost-mono); font-size: 12px; }
.vt-pwrow { display: flex; align-items: center; gap: 8px; }
.vt-pwrow input { flex: 1; min-width: 0; }
.vt-gen {
  font-family: var(--frost-mono);
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--frost-ice-deep);
  background: var(--frost-ice-wash);
  border: 1px solid var(--frost-hair);
  border-radius: var(--frost-radius-sm);
  min-height: 40px;
  padding: 6px 10px;
  cursor: pointer;
}
.vt-gen:hover { background: var(--frost-ice-wash-2); }
.vt-actions { display: flex; justify-content: flex-end; gap: 8px; }
.vt-help {
  margin: 0;
  font-size: 11px;
  line-height: 1.45;
  color: var(--frost-ink-3);
}

/* ------------------------------------------------------------- cards grid */
.vt-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: 14px; }

/* ------------------------------------------------- ice shelf telemetry card */
.vt-card {
  position: relative;
  overflow: hidden;
  min-height: 148px;
  border-radius: var(--frost-radius);
  border: 1px solid var(--frost-hair);
  background: linear-gradient(170deg, #f4fbff 0%, #e4f4fd 38%, #cfeaf9 66%, #b6dcf1 100%);
  box-shadow: var(--frost-shadow);
  transition: transform .18s ease, box-shadow .18s ease;
  display: flex;
  flex-direction: column;
}
.vt-card:hover {
  transform: translateY(-1px);
  box-shadow: var(--frost-shadow-lift), var(--frost-glow);
}
.vt-facet { position: absolute; inset: 0; pointer-events: none; }
.vt-facet::before {
  content: "";
  position: absolute; inset: 0;
  background: linear-gradient(115deg, rgba(255,255,255,.75) 0 18%, transparent 18% 42%, rgba(255,255,255,.42) 42% 58%, transparent 58%);
}
.vt-facet::after {
  content: "";
  position: absolute; inset: 0;
  background: linear-gradient(25deg, rgba(255,255,255,.6) 0 14%, transparent 14% 52%, rgba(255,255,255,.35) 52% 70%, transparent 70%);
}
.vt-crease {
  position: absolute; top: 0; bottom: 0; width: 1px;
  background: linear-gradient(180deg, transparent, rgba(255,255,255,.9), transparent);
}
.vt-shade {
  position: absolute; inset: 0; pointer-events: none;
  background: linear-gradient(120deg, rgba(255,255,255,.45), transparent 40%, rgba(3,105,161,.08));
}

/* Card header — HUD chips left, title right.
   ROOT CAUSE OF THE OLD OVERLAP: .vt-hud and .vt-title were position:absolute
   at top:10px while the card's only in-flow children (.vt-tags, .vt-passrow)
   were bottom-anchored with auto margins inside a min-height:148px box — the
   78px-tall chip stack reached down into the tags row and the password strip
   (and into the title at 390px, where 210px of chips + a 55% title cannot fit
   side by side). Both are now normal flex children of .vt-top, so the three
   regions share the column flow and cannot intersect at any width. */
.vt-top {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px 0;
}
.vt-hud {
  display: flex; flex-direction: column; gap: 4px; align-items: flex-start;
  flex: 0 1 auto;
  min-width: 0;
  max-width: 60%;
}
.vt-chip {
  display: inline-flex; align-items: baseline; gap: 5px;
  background: rgba(255,255,255,.86);
  border: 1px solid rgba(255,255,255,0.95);
  border-radius: 3px;
  padding: 3px 8px;
  box-shadow: 0 2px 6px -3px rgba(15,23,42,0.28);
  max-width: min(210px, 100%);
}
.vt-chip .k {
  font-family: var(--frost-mono);
  font-size: 8.5px; letter-spacing: 0.12em; color: #5b7e96;
}
.vt-chip .v {
  font-family: var(--frost-mono);
  font-size: 10.5px; color: #123449;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}

/* Title block (right half of the header row) */
.vt-title {
  flex: 1 1 auto;
  min-width: 0;
  max-width: 55%;
  text-align: right;
  display: flex; flex-direction: column; gap: 3px; align-items: flex-end;
}
.vt-title b { font-size: 15px; font-weight: 700; color: #123449; line-height: 1.2; }
.vt-title span {
  font-family: var(--frost-mono);
  font-size: 8.5px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: #4d7791;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  display: block; max-width: 100%;
}

/* Tag chips (above the password strip) */
.vt-tags {
  position: relative; z-index: 2;
  margin: auto 12px 7px;
  display: flex; flex-wrap: wrap; gap: 5px;
}
.vt-tag {
  display: inline-block;
  max-width: 148px;
  padding: 2px 8px;
  border: 1px solid rgba(14, 165, 233, 0.30);
  border-radius: 999px;
  background: var(--frost-ice-wash);
  color: var(--frost-ice-deep);
  font-family: var(--frost-mono);
  font-size: 9px;
  letter-spacing: 0.11em;
  text-transform: uppercase;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}

/* Bottom password strip */
.vt-passrow {
  margin-top: auto;
  margin-left: 12px; margin-right: 12px; margin-bottom: 12px;
  padding: 8px 10px;
  display: flex; align-items: center; gap: 8px;
  background: rgba(255,255,255,.72);
  border: 1px solid var(--frost-hair-soft);
  border-radius: var(--frost-radius-sm);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  box-shadow: inset 0 1px 0 rgba(255,255,255,0.6);
  position: relative; z-index: 2;
}
.vt-pass {
  flex: 1; min-width: 0;
  font-family: var(--frost-mono);
  font-size: 11.5px; color: var(--frost-ink);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.vt-btn {
  font-family: var(--frost-mono);
  font-size: 10px;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  color: var(--frost-ink-2);
  background: transparent;
  border: 1px solid transparent;
  border-radius: 5px;
  padding: 4px 6px;
  cursor: pointer;
  white-space: nowrap;
}
.vt-btn:hover { color: var(--frost-ice-deep); background: var(--frost-ice-wash); }
.vt-btn.vt-revealed { color: var(--frost-teal); }
.vt-btn.vt-copied { color: var(--frost-teal); }
.vt-btn.vt-confirm {
  color: #b91c1c;
  background: rgba(239, 68, 68, 0.12);
  border-color: rgba(239, 68, 68, 0.32);
}
.vt-passrow .vt-right { margin-left: auto; display: flex; align-items: center; gap: 2px; }

/* Edit sheet inside a card */
.vt-edit { position: relative; z-index: 2; padding: 14px; display: flex; flex-direction: column; gap: 10px; }

/* ------------------------------------------------------------ empty state */
.vt-empty {
  padding: 42px 24px;
  text-align: center;
  display: flex; flex-direction: column; align-items: center; gap: 10px;
}
.vt-empty h2 { font-size: 14.5px; font-weight: 600; color: var(--frost-ink); }
.vt-empty p { font-size: 12.5px; color: var(--frost-ink-2); max-width: 420px; margin: 0; }

/* ------------------------------------------------- search + tag filtering */
.vt-filters { display: flex; flex-direction: column; gap: 10px; }
.vt-searchrow { display: flex; align-items: center; gap: 8px; }
.vt-search {
  flex: 1 1 auto;
  min-width: 0;
  width: 100%;
  min-height: 40px;
  appearance: none;
  -webkit-appearance: none;
  font: inherit;
  font-size: 13px;
  color: var(--frost-ink);
  background: rgba(255,255,255,0.8);
  border: 1px solid var(--frost-hair);
  border-radius: var(--frost-radius-sm);
  padding: 8px 12px;
  box-shadow: inset 0 1px 0 rgba(255,255,255,0.6);
}
.vt-search::placeholder { color: var(--frost-ink-3); }
.vt-search:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 1px; }
.vt-search::-webkit-search-cancel-button { -webkit-appearance: none; appearance: none; }
.vt-clear {
  flex: 0 0 auto;
  min-height: 40px;
  padding: 8px 14px;
  font-family: var(--frost-mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--frost-ice-deep);
  background: var(--frost-ice-wash);
  border: 1px solid var(--frost-hair);
  border-radius: var(--frost-radius-sm);
  cursor: pointer;
  white-space: nowrap;
}
.vt-clear:hover { background: var(--frost-ice-wash-2); }
.vt-clear:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 2px; }
.vt-frow { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.vt-flabel,
.vt-fhint {
  font-family: var(--frost-mono);
  font-size: 9px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
}
.vt-fhint { color: var(--frost-ice-deep); }
.vt-fchip {
  display: inline-flex;
  align-items: center;
  min-height: 40px;
  max-width: min(220px, 100%);
  padding: 8px 13px;
  font-family: var(--frost-mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--frost-ink-2);
  background: var(--frost-glass);
  border: 1px solid var(--frost-hair);
  border-radius: 999px;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition: background .15s ease, border-color .15s ease, color .15s ease;
}
.vt-fchip:hover { background: var(--frost-ice-wash); color: var(--frost-ice-deep); }
.vt-fchip:focus-visible { outline: 2px solid var(--frost-ice); outline-offset: 2px; }
.vt-fchip.is-on {
  background: var(--frost-ice-wash-2);
  border-color: var(--frost-ice-deep);
  color: var(--frost-ice-deep);
  box-shadow: inset 0 1px 0 rgba(255,255,255,0.6);
}
.vt-nomatch {
  font-family: var(--frost-mono);
  font-size: 11px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
}

/* --------------------------------------------------------------- mobile */
@media (max-width: 720px) {
  .vt-cards { grid-template-columns: 1fr; }
  .vt-grid2 { grid-template-columns: 1fr; }
}
@media (max-width: 760px) {
  .vt-page { padding-bottom: calc(74px + env(safe-area-inset-bottom)); }
  /* Mobile tap targets: 21px tall actions are unusable with a thumb and
     Delete is destructive, so grow every credential action to 40px. Widths are
     deliberately left alone (41-63px already) — extra horizontal padding would
     eat the password strip's only content at 390px — and the separation that
     matters (Edit next to Delete) goes from 2px to 6px instead. */
  .vt-passrow .vt-btn {
    min-height: 40px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
  .vt-passrow .vt-right { gap: 6px; }
}
`;

const PASS_MASK = "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022";

const GEN_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!#$%&*+?=";

function generatePassword(): string {
  const length = 16 + Math.floor(Math.random() * 5); // 16..20
  const bytes = new Uint32Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < length; i++) out += GEN_ALPHABET[bytes[i] % GEN_ALPHABET.length];
  return out;
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

type Draft = {
  title: string;
  url: string;
  username: string;
  password: string;
  notes: string;
  tags: string[];
};

const EMPTY_DRAFT: Draft = { title: "", url: "", username: "", password: "", notes: "", tags: [] };

export function VaultPage() {
  const [items, setItems] = useState<VaultItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<Draft>(EMPTY_DRAFT);
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const [query, setQuery] = useState("");
  const [activeTags, setActiveTags] = useState<string[]>([]);
  const confirmTimer = useRef<number | null>(null);
  const copyTimer = useRef<number | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await api<{ items: VaultItem[] }>("/api/user/vault");
      setItems(data.items);
      setError(null);
    } catch {
      setError("Could not load the vault. Try again.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
    };
  }, [load]);

  const draftValid = useMemo(() => draft.title.trim().length > 0, [draft.title]);

  /* Debounce the query: the input stays controlled and live, but the filter
     itself only re-runs 160ms after the last keystroke (and matching is purely
     client-side over already-loaded items — the list never re-fetches). */
  useEffect(() => {
    const t = window.setTimeout(() => setQuery(searchInput.trim().toLowerCase()), 160);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  /** Tags present on the loaded items — the filter vocabulary, no server calls. */
  const filterTags = useMemo(() => {
    const seen = new Set<string>();
    for (const item of items) for (const tag of item.tags) if (tag) seen.add(tag);
    return [...seen].sort((a, b) => a.localeCompare(b));
  }, [items]);

  /* Drop filter tags that no longer exist (item deleted / retagged). Depends on
     filterTags only, so it cannot loop. */
  useEffect(() => {
    setActiveTags((prev) => (prev.length ? prev.filter((t) => filterTags.includes(t)) : prev));
  }, [filterTags]);

  const filtersActive = query.length > 0 || activeTags.length > 0;

  const clearFilters = useCallback(() => {
    setSearchInput("");
    setQuery("");
    setActiveTags([]);
  }, []);

  /** Search (title / url / username / tags, case-insensitive) AND tag filter
   *  (an item must carry every selected tag). */
  const filteredItems = useMemo(() => {
    if (!filtersActive) return items;
    return items.filter((item) => {
      if (!activeTags.every((tag) => item.tags.includes(tag))) return false;
      if (!query) return true;
      const haystack = [
        item.title,
        item.url ?? "",
        item.username ?? "",
        item.tags.join("\n"),
      ]
        .join("\n")
        .toLowerCase();
      return haystack.includes(query);
    });
  }, [items, query, activeTags, filtersActive]);

  /* The card being edited stays rendered even if a filter would hide it, so an
     in-progress edit is never yanked away mid-typing. */
  const visibleItems = useMemo(() => {
    if (!editingId || filteredItems.some((it) => it.id === editingId)) return filteredItems;
    const editing = items.find((it) => it.id === editingId);
    return editing ? [editing, ...filteredItems] : filteredItems;
  }, [filteredItems, editingId, items]);

  /** Every tag already in use — so re-using one is a single click. */
  const tagVocabulary: SelectSheetOption[] = useMemo(() => {
    const seen = new Set<string>();
    for (const item of items) for (const tag of item.tags) if (tag) seen.add(tag);
    for (const tag of draft.tags) if (tag) seen.add(tag);
    for (const tag of editDraft.tags) if (tag) seen.add(tag);
    return [...seen].sort((a, b) => a.localeCompare(b)).map((tag) => ({ id: tag, label: tag }));
  }, [items, draft.tags, editDraft.tags]);

  async function createItem() {
    if (!draftValid || saving) return;
    setSaving(true);
    try {
      const body: Record<string, unknown> = { title: draft.title.trim(), tags: draft.tags };
      if (draft.username) body.username = draft.username;
      if (draft.url) body.url = draft.url;
      if (draft.notes) body.notes = draft.notes;
      if (draft.password) body.password = draft.password;
      await api<{ item: VaultItem }>("/api/user/vault", {
        method: "POST",
        body: JSON.stringify(body),
      });
      setDraft(EMPTY_DRAFT);
      setSheetOpen(false);
      await load();
    } catch {
      setError("Could not seal that credential. Try again.");
    } finally {
      setSaving(false);
    }
  }

  function startEdit(item: VaultItem) {
    setEditingId(item.id);
    setEditDraft({
      title: item.title,
      url: item.url ?? "",
      username: item.username ?? "",
      password: "",
      notes: item.notes ?? "",
      tags: item.tags,
    });
    // leave any revealed password visible while editing metadata
  }

  async function saveEdit() {
    if (!editingId || saving) return;
    setSaving(true);
    try {
      const body: Record<string, unknown> = {
        title: editDraft.title.trim(),
        tags: editDraft.tags,
      };
      if (editDraft.username) body.username = editDraft.username;
      if (editDraft.url) body.url = editDraft.url;
      if (editDraft.notes) body.notes = editDraft.notes;
      if (editDraft.password) body.password = editDraft.password; // blank = unchanged
      await api<{ item: VaultItem }>(`/api/user/vault/${editingId}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      setEditingId(null);
      setEditDraft(EMPTY_DRAFT);
      await load();
    } catch {
      setError("Could not update that credential. Try again.");
    } finally {
      setSaving(false);
    }
  }

  async function reveal(item: VaultItem) {
    if (revealed[item.id]) {
      // already revealed
      return;
    }
    try {
      const data = await api<{ password: string }>(`/api/user/vault/${item.id}/reveal`, {
        method: "POST",
      });
      setRevealed((prev) => ({ ...prev, [item.id]: data.password }));
    } catch {
      setError("Could not unseal that password.");
    }
  }

  async function copy(item: VaultItem) {
    try {
      let value = revealed[item.id];
      if (!value) {
        const data = await api<{ password: string }>(`/api/user/vault/${item.id}/reveal`, {
          method: "POST",
        });
        value = data.password;
        setRevealed((prev) => ({ ...prev, [item.id]: value }));
      }
      await navigator.clipboard.writeText(value);
      setCopiedId(item.id);
      if (copyTimer.current) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopiedId(null), 1200);
    } catch {
      setError("Could not copy the password.");
    }
  }

  function requestDelete(item: VaultItem) {
    if (confirmId !== item.id) {
      setConfirmId(item.id);
      if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
      confirmTimer.current = window.setTimeout(() => setConfirmId(null), 4000);
      return;
    }
    // second click inside the 4s window — fire the actual delete
    if (confirmTimer.current) window.clearTimeout(confirmTimer.current);
    setConfirmId(null);
    void (async () => {
      try {
        await api(`/api/user/vault/${item.id}`, { method: "DELETE" });
        setItems((prev) => prev.filter((it) => it.id !== item.id));
      } catch {
        setError("Could not delete that credential.");
      }
    })();
  }

  return (
    <div className="fc-page vt-page">
      <style>{VAULT_CSS}</style>

      <div className="fc-head">
        <h1 className="fc-title">
          Vault{" "}
          <span className="fc-subtitle">
            Sealed credentials
          </span>
        </h1>
        <span className="vt-count">
          {filtersActive
            ? `${filteredItems.length} / ${items.length} sealed`
            : `${items.length} sealed`}
        </span>
      </div>

      <div className="fc-body">
        <div className="vt-toolbar">
          <button
            type="button"
            className="vt-add"
            onClick={() => {
              setDraft(EMPTY_DRAFT);
              setSheetOpen((open) => !open);
            }}
          >
            Add credential
          </button>
          {error && (
            <span style={{ color: "var(--frost-rose)", fontSize: 12 }}>{error}</span>
          )}
        </div>

        {!loading && items.length > 0 && (
          <div className="vt-filters">
            <div className="vt-searchrow">
              <input
                type="search"
                className="vt-search"
                placeholder="Search title, URL or tag"
                aria-label="Search credentials"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
              {filtersActive && (
                <button type="button" className="vt-clear" onClick={clearFilters}>
                  Clear
                </button>
              )}
            </div>
            {filterTags.length > 0 && (
              <div className="vt-frow" role="group" aria-label="Filter by tag">
                <span className="vt-flabel">Tags</span>
                {filterTags.map((tag) => {
                  const on = activeTags.includes(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      className={`vt-fchip${on ? " is-on" : ""}`}
                      aria-pressed={on}
                      title={on ? `Remove tag filter: ${tag}` : `Filter by tag: ${tag}`}
                      onClick={() =>
                        setActiveTags((prev) =>
                          on ? prev.filter((t) => t !== tag) : [...prev, tag],
                        )
                      }
                    >
                      {tag}
                    </button>
                  );
                })}
                {activeTags.length > 1 && (
                  <span className="vt-fhint">matches all</span>
                )}
              </div>
            )}
          </div>
        )}

        {sheetOpen && (
          <div className="fc-panel vt-sheet">
            <div className="vt-sheet-title">Seal a new credential</div>
            <div className="vt-grid2">
              <div className="vt-field">
                <label htmlFor="vt-new-title">Title</label>
                <input
                  id="vt-new-title"
                  value={draft.title}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                  placeholder="Mail server, side project..."
                />
              </div>
              <div className="vt-field">
                <label htmlFor="vt-new-url">URL</label>
                <input
                  id="vt-new-url"
                  value={draft.url}
                  onChange={(e) => setDraft({ ...draft, url: e.target.value })}
                  placeholder="https://..."
                />
              </div>
              <div className="vt-field">
                <label htmlFor="vt-new-user">Username</label>
                <input
                  id="vt-new-user"
                  value={draft.username}
                  onChange={(e) => setDraft({ ...draft, username: e.target.value })}
                  autoComplete="off"
                />
              </div>
              <div className="vt-field">
                <label htmlFor="vt-new-pw">Password</label>
                <div className="vt-pwrow">
                  <input
                    id="vt-new-pw"
                    type="text"
                    value={draft.password}
                    onChange={(e) => setDraft({ ...draft, password: e.target.value })}
                    autoComplete="new-password"
                  />
                  <button
                    type="button"
                    className="vt-gen"
                    onClick={() => setDraft({ ...draft, password: generatePassword() })}
                  >
                    Generate
                  </button>
                </div>
              </div>
              <div className="vt-field vt-span2">
                <label htmlFor="vt-new-notes">Notes</label>
                <textarea
                  id="vt-new-notes"
                  value={draft.notes}
                  onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                />
              </div>
              <div className="vt-field vt-span2">
                <span className="vt-label">Tags</span>
                <SelectSheet
                  mode="multi"
                  creatable
                  clearable
                  value={draft.tags}
                  onChange={(next) => setDraft({ ...draft, tags: next })}
                  options={tagVocabulary}
                  placeholder="No tags"
                  aria-label="Tags"
                />
                <p className="vt-help">
                  Agents can only read credentials whose tags they are granted.
                </p>
              </div>
            </div>
            <div className="vt-actions">
              <button type="button" className="btn btn-ghost" onClick={() => setSheetOpen(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!draftValid || saving}
                onClick={createItem}
              >
                Save
              </button>
            </div>
          </div>
        )}

        {loading ? (
          <div className="fc-panel vt-empty">
            <h2>Loading...</h2>
          </div>
        ) : items.length === 0 ? (
          <div className="fc-panel vt-empty">
            <h2>No credentials sealed yet</h2>
            <p>Everything you save here is AES-256-GCM encrypted on the server.</p>
            <button
              type="button"
              className="vt-add"
              onClick={() => {
                setDraft(EMPTY_DRAFT);
                setSheetOpen(true);
              }}
            >
              Add credential
            </button>
          </div>
        ) : visibleItems.length === 0 ? (
          <div className="fc-panel vt-empty">
            <span className="vt-nomatch">NO MATCHES</span>
            <p>
              {activeTags.length > 0
                ? "No credential matches this search and tag filter."
                : "No credential matches your search."}
            </p>
            <button type="button" className="vt-clear" onClick={clearFilters}>
              Clear filters
            </button>
          </div>
        ) : (
          <div className="vt-cards">
            {visibleItems.map((item) => {
              if (editingId === item.id) {
                return (
                  <div key={item.id} className="vt-card">
                    <div className="vt-facet">
                      <span className="vt-crease" style={{ left: "24%", transform: "rotate(9deg)" }} />
                      <span className="vt-crease" style={{ left: "52%", transform: "rotate(-7deg)" }} />
                      <span className="vt-crease" style={{ left: "78%", transform: "rotate(14deg)" }} />
                      <div className="vt-shade" />
                    </div>
                    <div className="vt-edit">
                      <div className="vt-grid2">
                        <div className="vt-field">
                          <label htmlFor={`vt-e-title-${item.id}`}>Title</label>
                          <input
                            id={`vt-e-title-${item.id}`}
                            value={editDraft.title}
                            onChange={(e) => setEditDraft({ ...editDraft, title: e.target.value })}
                          />
                        </div>
                        <div className="vt-field">
                          <label htmlFor={`vt-e-url-${item.id}`}>URL</label>
                          <input
                            id={`vt-e-url-${item.id}`}
                            value={editDraft.url}
                            onChange={(e) => setEditDraft({ ...editDraft, url: e.target.value })}
                          />
                        </div>
                        <div className="vt-field">
                          <label htmlFor={`vt-e-user-${item.id}`}>Username</label>
                          <input
                            id={`vt-e-user-${item.id}`}
                            value={editDraft.username}
                            onChange={(e) => setEditDraft({ ...editDraft, username: e.target.value })}
                            autoComplete="off"
                          />
                        </div>
                        <div className="vt-field">
                          <label htmlFor={`vt-e-pw-${item.id}`}>Password</label>
                          <div className="vt-pwrow">
                            <input
                              id={`vt-e-pw-${item.id}`}
                              type="text"
                              value={editDraft.password}
                              placeholder="unchanged"
                              onChange={(e) =>
                                setEditDraft({ ...editDraft, password: e.target.value })
                              }
                              autoComplete="new-password"
                            />
                            <button
                              type="button"
                              className="vt-gen"
                              onClick={() =>
                                setEditDraft({ ...editDraft, password: generatePassword() })
                              }
                            >
                              Generate
                            </button>
                          </div>
                        </div>
                        <div className="vt-field vt-span2">
                          <label htmlFor={`vt-e-notes-${item.id}`}>Notes</label>
                          <textarea
                            id={`vt-e-notes-${item.id}`}
                            value={editDraft.notes}
                            onChange={(e) => setEditDraft({ ...editDraft, notes: e.target.value })}
                          />
                        </div>
                        <div className="vt-field vt-span2">
                          <span className="vt-label">Tags</span>
                          <SelectSheet
                            mode="multi"
                            creatable
                            clearable
                            value={editDraft.tags}
                            onChange={(next) => setEditDraft({ ...editDraft, tags: next })}
                            options={tagVocabulary}
                            placeholder="No tags"
                            aria-label="Tags"
                          />
                          <p className="vt-help">
                            Agents can only read credentials whose tags they are granted.
                          </p>
                        </div>
                      </div>
                      <div className="vt-actions">
                        <button
                          type="button"
                          className="btn btn-ghost"
                          onClick={() => {
                            setEditingId(null);
                            setEditDraft(EMPTY_DRAFT);
                          }}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={saving}
                          onClick={saveEdit}
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  </div>
                );
              }

              const isRevealed = revealed[item.id] !== undefined;
              const desc = item.url || item.notes || "";
              return (
                <div key={item.id} className="vt-card">
                  <div className="vt-facet">
                    <span className="vt-crease" style={{ left: "24%", transform: "rotate(9deg)" }} />
                    <span className="vt-crease" style={{ left: "52%", transform: "rotate(-7deg)" }} />
                    <span className="vt-crease" style={{ left: "78%", transform: "rotate(14deg)" }} />
                    <div className="vt-shade" />
                  </div>

                  <div className="vt-top">
                    <div className="vt-hud">
                      <span className="vt-chip">
                        <span className="k">USER</span>
                        <span className="v">{item.username || "\u2014"}</span>
                      </span>
                      <span className="vt-chip">
                        <span className="k">PW</span>
                        <span className="v">{isRevealed || item.hasPassword ? "SSH" : "-"}</span>
                      </span>
                      <span className="vt-chip">
                        <span className="k">UPD</span>
                        <span className="v">{shortDate(item.updatedAt)}</span>
                      </span>
                    </div>

                    <div className="vt-title">
                      <b>{item.title}</b>
                      {desc && <span title={desc}>{desc}</span>}
                    </div>
                  </div>

                  {item.tags.length > 0 && (
                    <div className="vt-tags">
                      {item.tags.map((tag) => (
                        <span key={tag} className="vt-tag" title={tag}>
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="vt-passrow">
                    <span className="vt-pass">
                      {isRevealed ? revealed[item.id] : PASS_MASK}
                    </span>
                    <button
                      type="button"
                      className={`vt-btn${isRevealed ? " vt-revealed" : ""}`}
                      title={isRevealed ? "Hide" : "Reveal"}
                      onClick={() => (isRevealed
                        ? setRevealed((prev) => {
                            const next = { ...prev };
                            delete next[item.id];
                            return next;
                          })
                        : reveal(item))}
                    >
                      {isRevealed ? "Hide" : "Reveal"}
                    </button>
                    <button
                      type="button"
                      className={`vt-btn${copiedId === item.id ? " vt-copied" : ""}`}
                      onClick={() => copy(item)}
                    >
                      {copiedId === item.id ? "Copied" : "Copy"}
                    </button>
                    <span className="vt-right">
                      <button type="button" className="vt-btn" onClick={() => startEdit(item)}>
                        Edit
                      </button>
                      <button
                        type="button"
                        className={`vt-btn${confirmId === item.id ? " vt-confirm" : ""}`}
                        onClick={() => requestDelete(item)}
                      >
                        {confirmId === item.id ? "Confirm" : "Delete"}
                      </button>
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
