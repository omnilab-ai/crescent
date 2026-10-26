import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, ApiError } from "../api/client";
import { Modal } from "../components/Modal";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { SelectSheet, type SelectSheetOption } from "../components/SelectSheet";
import {
  SECTIONS,
  SECTION_LABEL,
  type Agent,
  type Section,
  type ScopeFlags,
  type ScopeMode,
} from "../types";

/* ---------------------------------------------------------------------------
   Crescent Agents page.

   Frost rebuild: the agent roster is a grid of glacier panels on the .fc-page
   grid. Every card carries a teal LED for live agents, the agent id in mono,
   its scope grants as steel pills and its actions as ghost controls. Tokens
   and the scope editor keep the same behaviour as before.

   Page-scoped styles only — index.css is not touched.
   ------------------------------------------------------------------------- */

const AGENTS_CSS = `
.ag-page {
  --ag-line: var(--frost-hair);
  --ag-line-soft: var(--frost-hair-soft);
  --ag-ink: var(--frost-ink);
  --ag-ink-2: var(--frost-ink-2);
  --ag-ink-3: var(--frost-ink-3);
  --ag-mono: var(--frost-mono);
  --ag-ice: var(--frost-ice);
  --ag-ice-deep: var(--frost-ice-deep);
  --ag-teal: var(--frost-teal);
  width: 100%;
  max-width: 1480px;
  margin: 0 auto;
}

/* ---------- head ---------- */
.ag-page .ag-head {
  align-items: center;
  justify-content: space-between;
}
.ag-head-main {
  display: flex;
  align-items: baseline;
  gap: 12px;
  flex-wrap: wrap;
}
.ag-head-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}
.ag-count {
  font-family: var(--ag-mono);
  font-size: 10.5px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--ag-ink-3);
  white-space: nowrap;
}
.ag-page .ag-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* ---------- panels ---------- */
.ag-page .fc-panel {
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.94) 0%, rgba(240, 245, 250, 0.88) 100%);
  border: 1px solid var(--ag-line);
  border-radius: 14px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.75), var(--frost-shadow);
  backdrop-filter: blur(14px) saturate(118%);
  -webkit-backdrop-filter: blur(14px) saturate(118%);
  overflow: hidden;
}

/* ---------- roster ---------- */
.ag-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(320px, 1fr));
  gap: 14px;
  align-items: start;
}
.ag-card {
  display: flex;
  flex-direction: column;
}
.ag-card-head {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 14px;
  border-bottom: 1px solid var(--ag-line-soft);
  background: linear-gradient(180deg, rgba(238, 243, 249, 0.85), rgba(238, 243, 249, 0.30));
}
.ag-led {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  flex: none;
  margin-top: 5px;
  background: var(--ag-teal);
  box-shadow: 0 0 0 3px rgba(20, 184, 166, 0.16);
}
.ag-led.off {
  background: #dc2626;
  box-shadow: 0 0 0 3px rgba(220, 38, 38, 0.18);
}
.ag-card-title {
  flex: 1;
  min-width: 0;
}
.ag-card-title h2 {
  font-size: 14px;
  font-weight: 600;
  color: var(--ag-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ag-id {
  display: block;
  margin-top: 3px;
  font-family: var(--ag-mono);
  font-size: 10px;
  letter-spacing: 0.04em;
  color: var(--ag-ink-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ag-state {
  flex: none;
  max-width: 58%;
  font-family: var(--ag-mono);
  font-size: 9px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--ag-ink-3);
  background: var(--frost-panel-2);
  border: 1px solid var(--ag-line);
  border-radius: 999px;
  padding: 2px 8px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ag-state.on {
  color: #0f766e;
  border-color: rgba(20, 184, 166, 0.38);
  background: var(--frost-teal-wash);
}
.ag-state.off {
  color: #b91c1c;
  border-color: rgba(220, 38, 38, 0.36);
  background: rgba(220, 38, 38, 0.08);
}
.ag-facts {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 12px;
  margin: 0;
  padding: 12px 14px 0;
}
.ag-facts dt {
  font-family: var(--ag-mono);
  font-size: 9px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--ag-ink-3);
}
.ag-facts dd {
  margin: 3px 0 0;
  font-family: var(--ag-mono);
  font-size: 11.5px;
  color: var(--ag-ink);
}
.ag-scopes {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 12px 14px 0;
}
.ag-scope {
  font-family: var(--ag-mono);
  font-size: 10px;
  letter-spacing: 0.04em;
  color: var(--ag-ink-2);
  background: var(--frost-panel-2);
  border: 1px solid var(--ag-line);
  border-radius: 999px;
  padding: 2px 9px;
  white-space: nowrap;
}
.ag-scope.rw {
  color: #0f766e;
  border-color: rgba(20, 184, 166, 0.42);
  background: var(--frost-teal-wash);
}
.ag-scope.r {
  color: var(--ag-ice-deep);
  border-color: rgba(14, 165, 233, 0.40);
  background: var(--frost-ice-wash);
}
.ag-scope.none {
  color: var(--ag-ink-3);
  opacity: 0.72;
}
.ag-card-foot {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  padding: 14px;
  margin-top: 12px;
  border-top: 1px solid var(--ag-line-soft);
}

/* ---------- scope editor ---------- */
.ag-editor {
  padding: 14px;
  border-top: 1px solid var(--ag-line-soft);
  background: rgba(238, 243, 249, 0.42);
}
.ag-editor-hint {
  margin: 0 0 10px;
  font-size: 11.5px;
  color: var(--ag-ink-3);
}
.ag-toggles {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(124px, 1fr));
  gap: 8px;
}
.ag-toggle {
  display: grid;
  gap: 3px;
  text-align: left;
  cursor: pointer;
  font: inherit;
  min-height: 52px;
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid var(--ag-line);
  background: var(--frost-panel-flat);
  color: var(--ag-ink);
  transition: border-color 0.15s ease, background 0.15s ease, box-shadow 0.15s ease;
}
.ag-toggle:hover {
  border-color: rgba(14, 165, 233, 0.32);
  background: var(--frost-ice-wash);
}
.ag-toggle:focus-visible {
  outline: 2px solid var(--ag-ice);
  outline-offset: 1px;
}
.ag-toggle-section {
  font-family: var(--ag-mono);
  font-size: 9.5px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--ag-ink-3);
}
.ag-toggle-value {
  font-family: var(--ag-mono);
  font-size: 11px;
  color: var(--ag-ink-2);
}
.ag-toggle.read {
  border-color: rgba(14, 165, 233, 0.42);
  background: var(--frost-ice-wash);
  box-shadow: 0 0 0 2px rgba(14, 165, 233, 0.10);
}
.ag-toggle.read .ag-toggle-value {
  color: var(--ag-ice-deep);
}
.ag-toggle.write {
  border-color: rgba(20, 184, 166, 0.45);
  background: var(--frost-teal-wash);
  box-shadow: 0 0 0 2px rgba(20, 184, 166, 0.12);
}
.ag-toggle.write .ag-toggle-value {
  color: #0f766e;
}
.ag-editor-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  margin-top: 12px;
}

/* ---------- vault access (tag grants) ---------- */
.ag-vault {
  margin-top: 12px;
  padding-top: 11px;
  border-top: 1px dashed var(--ag-line-soft);
  display: grid;
  gap: 8px;
}
.ag-vault-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
.ag-vault-k {
  font-family: var(--ag-mono);
  font-size: 9px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--ag-ink-3);
}
.ag-vault-count {
  font-family: var(--ag-mono);
  font-size: 9.5px;
  letter-spacing: 0.04em;
  color: var(--ag-ink-3);
}
.ag-vault-note {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--ag-ink-3);
}
.ag-vault-none {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--ag-ink-3);
  opacity: 0.85;
}
.ag-vault-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.ag-vault-chip {
  display: inline-block;
  max-width: 160px;
  padding: 2px 8px;
  border: 1px solid rgba(14, 165, 233, 0.30);
  border-radius: 999px;
  background: var(--frost-ice-wash);
  color: var(--ag-ice-deep);
  font-family: var(--ag-mono);
  font-size: 9.5px;
  letter-spacing: 0.09em;
  text-transform: uppercase;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ag-vault-err {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: #9f1239;
}
.ag-vault-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

/* ---------- empty state ---------- */
.ag-empty-body {
  display: grid;
  gap: 12px;
  justify-items: center;
  text-align: center;
  padding: 44px 24px;
}
.ag-empty-glyph {
  width: 44px;
  height: 44px;
  border-radius: 12px;
  display: grid;
  place-items: center;
  font-size: 17px;
  color: var(--ag-ice-deep);
  background: var(--frost-ice-wash);
  border: 1px solid rgba(14, 165, 233, 0.28);
}
.ag-empty-body h2 {
  font-size: 15px;
  font-weight: 600;
  color: var(--ag-ink);
}
.ag-empty-body p {
  margin: 0;
  max-width: 46ch;
  font-size: 12.5px;
  line-height: 1.6;
  color: var(--ag-ink-2);
}

/* ---------- dialogs ---------- */
.ag-page .modal-backdrop {
  background: rgba(15, 23, 42, 0.34);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
}
.ag-page .modal {
  border-radius: 14px;
}
.ag-page .warning-text {
  color: #9f1239;
  background: rgba(225, 29, 72, 0.08);
  border-color: rgba(225, 29, 72, 0.28);
}
.ag-page .token-code {
  font-family: var(--ag-mono);
  font-size: 11.5px;
  background: var(--frost-panel-2);
  border-color: var(--frost-hair-strong);
  color: var(--ag-ink);
}

@media (max-width: 760px) {
  .ag-page .ag-head {
    align-items: flex-start;
  }
}
`;

function modeOf(scope: ScopeFlags | undefined): ScopeMode {
  if (!scope) return "none";
  if (scope.canWrite) return "write";
  if (scope.canRead) return "read";
  return "none";
}

function cycleMode(mode: ScopeMode): ScopeMode {
  return mode === "none" ? "read" : mode === "read" ? "write" : "none";
}

function flagsFromMode(section: Section, mode: ScopeMode): ScopeFlags {
  return { section, canRead: mode === "read" || mode === "write", canWrite: mode === "write" };
}

/** Draft scope map with every section off, derived from SECTIONS. */
function emptyDraftScopes(): Record<Section, ScopeMode> {
  const out = {} as Record<Section, ScopeMode>;
  for (const section of SECTIONS) out[section] = "none";
  return out;
}

const MONTHS_SHORT = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/**
 * Compact activity stamp. Suspicious input (null, unparseable, clock skew into
 * the future) collapses to "never"/"just now" rather than a negative age.
 */
export function relativeTime(iso: string | null): string {
  if (!iso) return "never";
  const at = new Date(iso).getTime();
  if (!Number.isFinite(at)) return "never";
  const ms = Date.now() - at;
  if (ms < 60_000) return "just now";
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day === 1) return "yesterday";
  if (day < 7) return `${day}d ago`;
  const d = new Date(at);
  return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]}`;
}

/**
 * Boundary guard for every agent that enters state. The list endpoint always
 * sends `scopes`, but the create/activate responses are built from
 * `publicAgent()` and can arrive without one — and the card renders
 * `agent.scopes.map(...)`, so a missing array is a hard crash. Normalise here
 * instead of trusting each call site.
 */
function withScopes(agent: Agent): Agent {
  return Array.isArray(agent.scopes) ? agent : { ...agent, scopes: [] };
}

export function AgentsPage() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [createdToken, setCreatedToken] = useState<{ token: string; name: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<Agent | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Agent | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftScopes, setDraftScopes] = useState<Record<Section, ScopeMode>>(
    // Derived from SECTIONS so a new section needs no edit here.
    () => emptyDraftScopes()
  );
  const [busy, setBusy] = useState(false);
  /** revoked agent whose re-activate request is in flight */
  const [activatingId, setActivatingId] = useState<string | null>(null);
  /**
   * Vault access for the agent whose scope editor is open: the tags granted to
   * it (draft + last saved), every tag currently used in the vault as the
   * picker vocabulary, and its own inline error line.
   */
  const [grantTags, setGrantTags] = useState<string[]>([]);
  const [savedGrants, setSavedGrants] = useState<string[]>([]);
  const [vaultTags, setVaultTags] = useState<string[]>([]);
  const [grantsLoading, setGrantsLoading] = useState(false);
  const [grantsSaving, setGrantsSaving] = useState(false);
  const [grantsError, setGrantsError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api<{ agents: Agent[] }>("/api/user/agents");
      setAgents(res.agents.map(withScopes));
      // The shell rail polls every 60s; announce the fresh list so the rail's
      // ACTIVE/REVOKED words and its count chip flip the moment the page does,
      // instead of a minute later (or after a reload) on create/revoke/delete.
      window.dispatchEvent(new Event("crescent:agents-changed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load agents.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function createAgent(e: FormEvent) {
    e.preventDefault();
    if (!newName.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ agent: Agent; token: string }>("/api/user/agents", {
        method: "POST",
        body: JSON.stringify({ name: newName.trim() }),
      });
      setCreateOpen(false);
      setNewName("");
      setCopied(false);
      setCreatedToken({ token: res.token, name: res.agent.name });
      // The create response also comes from `publicAgent()` (plus scopes today,
      // but we do not put it in state from here): refetching the list is what
      // guarantees the new card renders with a real `scopes` array.
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create agent.");
    } finally {
      setBusy(false);
    }
  }

  async function revokeAgent() {
    if (!revokeTarget) return;
    setBusy(true);
    try {
      await api(`/api/user/agents/${revokeTarget.id}`, { method: "DELETE" });
      setRevokeTarget(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revoke agent.");
    } finally {
      setBusy(false);
    }
  }

  /**
   * Re-activate a revoked agent. The server keeps the row (and its token hash)
   * and simply flips the status back on, so the returned agent is authoritative
   * — but only about the fields `publicAgent()` exposes: it carries no
   * `scopes`. Merge it over the row the list gave us instead of replacing it,
   * otherwise the scope pills go blank and the card dies on `agent.scopes.map`.
   */
  async function activateAgent(agent: Agent) {
    setActivatingId(agent.id);
    setError(null);
    try {
      const res = await api<{ agent?: Partial<Agent>; activated: boolean }>(
        `/api/user/agents/${agent.id}/activate`,
        { method: "POST" },
      );
      const fresh: Partial<Agent> = res && res.agent ? res.agent : {};
      const updated: Agent = withScopes({
        ...agent,
        ...fresh,
        active: fresh.active ?? true,
      });
      setAgents((list) => list.map((a) => (a.id === agent.id ? updated : a)));
      window.dispatchEvent(new Event("crescent:agents-changed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to re-activate agent.");
    } finally {
      setActivatingId(null);
    }
  }

  /** Hard delete of a revoked agent. Activity rows survive with the actor cleared. */
  async function deleteAgent() {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await api<{ deleted: boolean }>(`/api/user/agents/${deleteTarget.id}?purge=true`, {
        method: "DELETE",
      });
      setDeleteTarget(null);
      await load();
    } catch (err) {
      // 404 means the agent is already gone — refresh so the list matches the server.
      if (err instanceof ApiError && err.status === 404) {
        setDeleteTarget(null);
        await load();
        return;
      }
      setError(err instanceof Error ? err.message : "Failed to delete agent.");
    } finally {
      setBusy(false);
    }
  }

  function openScopeEditor(agent: Agent) {
    const next = { ...draftScopes };
    for (const section of SECTIONS) next[section] = "none";
    for (const s of agent.scopes) next[s.section] = modeOf(s);
    setDraftScopes(next);
    setEditingId(agent.id);
    // clear the previous agent's grants before the new ones land
    setGrantTags([]);
    setSavedGrants([]);
    setGrantsError(null);
    void loadVaultAccess(agent.id);
  }

  function closeScopeEditor() {
    setEditingId(null);
    setGrantTags([]);
    setSavedGrants([]);
    setGrantsError(null);
  }

  /** Current grants for an agent plus the tag vocabulary in use across the vault. */
  async function loadVaultAccess(agentId: string) {
    setGrantsLoading(true);
    setGrantsError(null);
    try {
      const [grants, vault] = await Promise.all([
        api<{ tags: string[] }>(`/api/user/agents/${agentId}/vault-grants`),
        api<{ items: Array<{ tags?: string[] }> }>("/api/user/vault"),
      ]);
      const granted = Array.isArray(grants.tags) ? grants.tags : [];
      setGrantTags(granted);
      setSavedGrants(granted);
      const seen = new Set<string>();
      for (const item of vault.items ?? []) {
        for (const tag of item.tags ?? []) if (tag) seen.add(tag);
      }
      setVaultTags([...seen].sort((a, b) => a.localeCompare(b)));
    } catch (err) {
      setGrantsError(err instanceof Error ? err.message : "Failed to load vault access.");
    } finally {
      setGrantsLoading(false);
    }
  }

  /** PUT replaces the whole grant set, so an empty list means full revocation. */
  async function saveGrants() {
    if (!editingId) return;
    setGrantsSaving(true);
    setGrantsError(null);
    try {
      const res = await api<{ tags: string[] }>(`/api/user/agents/${editingId}/vault-grants`, {
        method: "PUT",
        body: JSON.stringify({ tags: grantTags }),
      });
      const next = Array.isArray(res.tags) ? res.tags : grantTags;
      setGrantTags(next);
      setSavedGrants(next);
    } catch (err) {
      setGrantsError(err instanceof Error ? err.message : "Failed to save vault access.");
    } finally {
      setGrantsSaving(false);
    }
  }

  async function saveScopes() {
    if (!editingId) return;
    setBusy(true);
    setError(null);
    try {
      const payload = {
        scopes: SECTIONS.map((section) => flagsFromMode(section, draftScopes[section])),
      };
      await api(`/api/user/agents/${editingId}/scopes`, {
        method: "PUT",
        body: JSON.stringify(payload),
      });
      closeScopeEditor();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save scopes.");
    } finally {
      setBusy(false);
    }
  }

  async function copyToken(token: string) {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  const activeCount = agents.filter((a) => a.active).length;

  /** Picker choices: vault tags in use, plus anything already granted. */
  const grantOptions: SelectSheetOption[] = (() => {
    const seen = new Set<string>();
    for (const tag of vaultTags) if (tag) seen.add(tag);
    for (const tag of grantTags) if (tag) seen.add(tag);
    return [...seen].sort((a, b) => a.localeCompare(b)).map((tag) => ({ id: tag, label: tag }));
  })();
  const grantsDirty =
    grantTags.length !== savedGrants.length ||
    grantTags.some((tag) => !savedGrants.includes(tag));

  return (
    <div className="fc-page ag-page">
      <style>{AGENTS_CSS}</style>

      <header className="fc-head ag-head">
        <div className="ag-head-main">
          <h1 className="fc-title">Agents</h1>
          <span className="fc-subtitle">Bearer tokens, scoped per section</span>
        </div>
        <div className="ag-head-actions">
          <span className="ag-count">
            {agents.length} agent{agents.length === 1 ? "" : "s"} · {activeCount} active
          </span>
          <button className="btn btn-primary" onClick={() => setCreateOpen(true)}>
            New agent
          </button>
        </div>
      </header>

      <div className="fc-body ag-body">
        {error && <p className="error-text">{error}</p>}
        {loading ? (
          <p className="muted">Loading agents…</p>
        ) : agents.length === 0 ? (
          <section className="fc-panel ag-empty">
            <div className="ag-empty-body">
              <span className="ag-empty-glyph" aria-hidden="true">
                ⌬
              </span>
              <h2>No agents yet</h2>
              <p>
                Agents authenticate with a bearer token and only see the sections you grant them.
              </p>
              <button className="btn btn-primary" onClick={() => setCreateOpen(true)}>
                New agent
              </button>
            </div>
          </section>
        ) : (
          <div className="ag-grid">
            {agents.map((agent) => (
              <article key={agent.id} className="fc-panel ag-card">
                <header className="ag-card-head">
                  <span
                    className={`ag-led${agent.active ? "" : " off"}`}
                    aria-hidden="true"
                  />
                  <div className="ag-card-title">
                    <h2>{agent.name}</h2>
                    <span className="ag-id">{agent.id}</span>
                  </div>
                  <span
                    className={`ag-state ${agent.active ? "on" : "off"}`}
                    title={
                      agent.active
                        ? `Last activity ${relativeTime(agent.lastSeenAt)}`
                        : "Revoked"
                    }
                  >
                    {agent.active ? relativeTime(agent.lastSeenAt) : "revoked"}
                  </span>
                </header>

                <dl className="ag-facts">
                  <div>
                    <dt>Last seen</dt>
                    <dd>{relativeTime(agent.lastSeenAt)}</dd>
                  </div>
                  <div>
                    <dt>Created</dt>
                    <dd>{new Date(agent.createdAt).toLocaleDateString()}</dd>
                  </div>
                </dl>

                <div className="ag-scopes">
                  {agent.scopes.map((s) => (
                    <span
                      key={s.section}
                      className={`ag-scope ${
                        s.canWrite ? "rw" : s.canRead ? "r" : "none"
                      }`}
                    >
                      {SECTION_LABEL[s.section]}: {s.canWrite ? "read+write" : s.canRead ? "read" : "—"}
                    </span>
                  ))}
                </div>

                <footer className="ag-card-foot">
                  <button className="btn btn-sm" onClick={() => openScopeEditor(agent)}>
                    Scopes
                  </button>
                  {agent.active && (
                    <button
                      className="btn btn-sm btn-danger"
                      onClick={() => setRevokeTarget(agent)}
                    >
                      Revoke
                    </button>
                  )}
                  {!agent.active && (
                    <button
                      className="btn btn-sm btn-ghost"
                      onClick={() => void activateAgent(agent)}
                      disabled={activatingId === agent.id}
                    >
                      {activatingId === agent.id ? "Re-activating…" : "Re-activate"}
                    </button>
                  )}
                  {!agent.active && (
                    <button
                      className="btn btn-sm btn-danger"
                      onClick={() => setDeleteTarget(agent)}
                    >
                      Delete
                    </button>
                  )}
                </footer>

                {editingId === agent.id && (
                  <div className="ag-editor">
                    <p className="ag-editor-hint">
                      Click to cycle: none → read → read+write
                    </p>
                    <div className="ag-toggles">
                      {SECTIONS.map((section) => (
                        <button
                          key={section}
                          className={`ag-toggle ${draftScopes[section]}`}
                          onClick={() =>
                            setDraftScopes({
                              ...draftScopes,
                              [section]: cycleMode(draftScopes[section]),
                            })
                          }
                        >
                          <span className="ag-toggle-section">{SECTION_LABEL[section]}</span>
                          <span className="ag-toggle-value">
                            {draftScopes[section] === "write"
                              ? "read+write"
                              : draftScopes[section]}
                          </span>
                        </button>
                      ))}
                    </div>
                    <div className="ag-vault">
                      <div className="ag-vault-head">
                        <span className="ag-vault-k">Vault access</span>
                        {draftScopes.vault !== "none" && !grantsLoading && (
                          <span className="ag-vault-count">
                            {grantTags.length === 0
                              ? "no tags granted"
                              : `${grantTags.length} tag${grantTags.length === 1 ? "" : "s"} granted`}
                          </span>
                        )}
                      </div>

                      {draftScopes.vault === "none" ? (
                        <p className="ag-vault-note">Enable Vault read scope first.</p>
                      ) : grantsLoading ? (
                        <p className="ag-vault-note">Loading vault access…</p>
                      ) : (
                        <>
                          <SelectSheet
                            mode="multi"
                            creatable
                            clearable
                            value={grantTags}
                            onChange={setGrantTags}
                            options={grantOptions}
                            placeholder="No tags granted"
                            aria-label="Vault credential tags"
                            disabled={grantsSaving}
                          />
                          <p className="ag-vault-note">
                            Agents can only read credentials whose tags they are granted.
                          </p>
                          {grantTags.length === 0 ? (
                            <p className="ag-vault-none">
                              No vault access. This agent cannot read any credential.
                            </p>
                          ) : (
                            <div className="ag-vault-chips">
                              {grantTags.map((tag) => (
                                <span key={tag} className="ag-vault-chip" title={tag}>
                                  {tag}
                                </span>
                              ))}
                            </div>
                          )}
                          <div className="ag-vault-actions">
                            <button
                              className="btn btn-sm"
                              onClick={() => void saveGrants()}
                              disabled={grantsSaving || !grantsDirty}
                            >
                              {grantsSaving ? "Saving…" : "Save access"}
                            </button>
                          </div>
                        </>
                      )}

                      {grantsError && <p className="ag-vault-err">{grantsError}</p>}
                    </div>

                    <div className="ag-editor-actions">
                      <button className="btn" onClick={closeScopeEditor} disabled={busy}>
                        Cancel
                      </button>
                      <button
                        className="btn btn-primary"
                        onClick={() => void saveScopes()}
                        disabled={busy}
                      >
                        Save scopes
                      </button>
                    </div>
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </div>

      {createOpen && (
        <Modal title="Create agent" onClose={() => setCreateOpen(false)}>
          <form onSubmit={createAgent}>
            <label className="field">
              <span>Name</span>
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="worker-1"
                autoFocus
                required
                maxLength={100}
              />
            </label>
            <p className="hint">
              A bearer token is generated now and shown once. Scopes default to none — grant
              them after creation.
            </p>
            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => setCreateOpen(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                Create
              </button>
            </div>
          </form>
        </Modal>
      )}

      {createdToken && (
        <Modal
          title={`Token for "${createdToken.name}"`}
          onClose={() => setCreatedToken(null)}
          wide
        >
          <p className="warning-text">
            Store this token now — it is shown only once and cannot be recovered. The server
            keeps only a SHA-256 hash.
          </p>
          <div className="token-row">
            <code className="token-code">{createdToken.token}</code>
            <button className="btn" onClick={() => void copyToken(createdToken.token)}>
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
          <div className="modal-actions">
            <button className="btn btn-primary" onClick={() => setCreatedToken(null)}>
              I stored it safely
            </button>
          </div>
        </Modal>
      )}

      {revokeTarget && (
        <ConfirmDialog
          title="Revoke agent"
          message={`Revoke "${revokeTarget.name}"? Its token stops working immediately. Cards already assigned stay assigned.`}
          confirmLabel="Revoke"
          onConfirm={() => void revokeAgent()}
          onCancel={() => setRevokeTarget(null)}
        />
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Delete agent"
          message={`Permanently delete "${deleteTarget.name}"? This removes the agent, its scopes and its assignment for good. Activity history stays, but the agent is cleared from those rows.`}
          confirmLabel="Delete"
          onConfirm={() => void deleteAgent()}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
