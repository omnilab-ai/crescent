import { useEffect, useState } from "react";
import { Modal } from "./Modal";
import type { Agent } from "../types";

/* ---------------------------------------------------------------------------
   MCP connection kit for one agent (or the Agents page empty state).

   Crescent's MCP server is a local stdio process at /home/agent/crescent-mcp/
   run.sh, so a web page cannot open the connection for the user. What this
   panel generates is the kit that makes the connection possible, and it is
   harness-agnostic on purpose: the token file step, the generic mcpServers
   JSON block, and a paste-ready prompt any LLM or agent chat can follow by
   itself — no client-specific one-liner to adapt.

   Token rule: the plaintext token exists only in the create response, so it
   lives in this component's state for as long as the panel is open. It is
   masked by default, never rendered until the user reveals it, and never
   written into a data attribute or a log. For an agent created earlier the
   token is not recoverable, so that path renders an honest message and a
   create action instead of a placeholder that would fail with a 401.
   ------------------------------------------------------------------------- */

const MCP_COMMAND = "/home/agent/crescent-mcp/run.sh";
const MCP_URL = "http://127.0.0.1:4300";
const TOKEN_DIR = "/home/agent/.config/crescent/agents";
/** Visible stand-in used only while the token is masked. Never a real value. */
const TOKEN_PLACEHOLDER = "<your-agent-token>";
const MASKED_TOKEN = "••••••••••••••••••••";

/* ---------------------------------------------------------------------------
   Panel styles. These classes had no stylesheet at all when the kit was first
   built, so the panel rendered with the app's legacy filled-pill buttons and
   its <pre> blocks had no overflow handling. Everything here is scoped to the
   mcp- prefix and speaks the same mono/hairline instrument language as the
   board and the agent roster.
   ------------------------------------------------------------------------- */
const MCP_CSS = `
.mcp-kit {
  display: grid;
  gap: 14px;
}
.mcp-status {
  display: grid;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--frost-hair);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.72);
}
.mcp-k {
  font-family: var(--frost-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: .14em;
  text-transform: uppercase;
  color: var(--frost-ink-3);
}
.mcp-token-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.mcp-token {
  flex: 1 1 200px;
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid var(--frost-hair);
  border-radius: 6px;
  background: var(--frost-panel-2);
  font-family: var(--frost-mono);
  font-size: 11.5px;
  color: var(--frost-ink);
  overflow-x: auto;
  white-space: nowrap;
}
.mcp-token.masked {
  letter-spacing: .12em;
  color: var(--frost-ink-3);
}
.mcp-note,
.mcp-hint {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--frost-ink-3);
}
.mcp-block {
  display: grid;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--frost-hair-soft);
}
.mcp-block-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
/* label + context tag share the head's left side; the copy button stays right */
.mcp-head-left {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  min-width: 0;
}
.mcp-tag {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: var(--frost-mono);
  font-size: 8px;
  font-weight: 600;
  letter-spacing: .12em;
  text-transform: uppercase;
  white-space: nowrap;
  color: var(--frost-ice-deep);
  background: var(--frost-ice-wash);
  border: 1px solid rgba(14, 165, 233, 0.28);
  border-radius: 999px;
  padding: 2px 8px;
}
/* Long commands scroll inside their block instead of widening the dialog. */
.mcp-code {
  margin: 0;
  padding: 10px 12px;
  border: 1px solid var(--frost-hair);
  border-radius: 8px;
  background: var(--frost-panel-2);
  font-family: var(--frost-mono);
  font-size: 11px;
  line-height: 1.6;
  color: var(--frost-ink);
  overflow-x: auto;
  max-width: 100%;
}
.mcp-code code {
  font: inherit;
  white-space: pre;
}
.mcp-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  flex-wrap: wrap;
}
/* The app's single control language: mono, uppercase, transparent, hairline. */
.mcp-btn {
  -webkit-appearance: none;
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 30px;
  padding: 0 11px;
  border: 1px solid var(--frost-hair-strong);
  border-radius: 6px;
  background: transparent;
  color: var(--frost-ice-deep);
  font-family: var(--frost-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: .1em;
  text-transform: uppercase;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: border-color .14s ease, background .14s ease, color .14s ease;
}
.mcp-btn:hover:not(:disabled) {
  border-color: rgba(14, 165, 233, 0.45);
  background: var(--frost-ice-wash);
}
.mcp-btn:focus-visible {
  outline: none;
  border-color: rgba(14, 165, 233, 0.7);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.16);
}
.mcp-btn:disabled {
  opacity: 0.55;
  cursor: default;
}
.mcp-btn-primary {
  border-color: rgba(14, 165, 233, 0.42);
}
.mcp-btn-primary:hover:not(:disabled) {
  border-color: rgba(14, 165, 233, 0.62);
}
/* Rename right on the title: a pencil next to the close button, and the h2's
   place taken by an inline input with Save / Esc. Scoped to this kit so every
   other dialog header keeps its stock <h2>. */
.mcp-title {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.title-edit {
  -webkit-appearance: none;
  appearance: none;
  flex: none;
  width: 28px;
  height: 28px;
  margin-left: 10px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 1px solid var(--frost-hair);
  border-radius: 8px;
  background: #fff;
  color: var(--frost-ink-3);
  cursor: pointer;
  transition: border-color .14s ease, background .14s ease, color .14s ease;
}
.title-edit svg {
  width: 12px;
  height: 12px;
  stroke: currentColor;
  fill: none;
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.title-edit:hover {
  color: var(--frost-ice-deep);
  border-color: rgba(14, 165, 233, 0.5);
  background: var(--frost-ice-wash);
}
.title-rename {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  flex: 1;
  min-width: 0;
}
.title-rename input {
  flex: 1 1 160px;
  min-width: 120px;
  height: 32px;
  padding: 0 9px;
  border: 1px solid var(--frost-ice);
  border-radius: 8px;
  background: #fff;
  font-family: var(--font-sans);
  font-size: 15px;
  font-weight: 600;
  line-height: 1;
  color: var(--frost-ink);
  outline: none;
  box-shadow: 0 0 0 3px var(--frost-ice-wash);
}
/* the kit's own copy of the app's control mini-button, for Save / Esc */
.mcp-mini {
  -webkit-appearance: none;
  appearance: none;
  flex: none;
  height: 30px;
  padding: 0 11px;
  border: 1px solid var(--frost-hair-strong);
  border-radius: 8px;
  background: transparent;
  color: var(--frost-ice-deep);
  font-family: var(--frost-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: .1em;
  text-transform: uppercase;
  line-height: 1;
  cursor: pointer;
  transition: border-color .14s ease, background .14s ease;
}
.mcp-mini:hover:not(:disabled) {
  border-color: rgba(14, 165, 233, 0.45);
}
.mcp-mini:disabled {
  opacity: .55;
  cursor: default;
}
.mcp-mini-primary {
  border-color: rgba(14, 165, 233, 0.42);
}
.mcp-mini-primary:hover:not(:disabled) {
  background: var(--frost-ice-wash);
}
/* name_taken keeps the draft in the input; the reason lands on its own line */
.mcp-rename-error {
  flex-basis: 100%;
  margin: 0;
  font-size: 11.5px;
  line-height: 1.4;
  color: #9f1239;
}
@media (max-width: 760px) {
  .mcp-btn {
    min-height: 44px;
    padding: 0 14px;
  }
  .mcp-code {
    font-size: 10.5px;
  }
  .mcp-token {
    font-size: 11px;
  }
  /* the header pair matches the close button's thumb size down here */
  .title-edit {
    width: 44px;
    height: 44px;
  }
  .title-edit svg {
    width: 14px;
    height: 14px;
  }
  .mcp-mini {
    height: 44px;
    padding: 0 14px;
  }
}
`;

/** Client-side config key for this agent's server entry. */
function serverKeyFor(agent: Agent | null): string {
  if (!agent) return "crescent";
  const slug = agent.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `crescent-${slug || "agent"}`;
}

type AgentMcpPanelProps = {
  /** Null in the page's empty state, where the kit is shown without an agent. */
  agent: Agent | null;
  /** Plaintext token from the create response, or null when not recoverable. */
  token: string | null;
  onClose: () => void;
  /** Opens the create flow; the page hands the fresh token back to this panel. */
  onCreateAgent: () => void;
  /**
   * Renames through the page's PATCH route. The page owns the fetch and the
   * state patch, so a success updates this header via the `agent` prop; a
   * rejection is shown here, next to the input, with the draft kept.
   */
  onRename?: (name: string) => Promise<void>;
};

export function AgentMcpPanel({
  agent,
  token,
  onClose,
  onCreateAgent,
  onRename,
}: AgentMcpPanelProps) {
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  /** title rename: draft, in-flight flag and inline name_taken reason */
  const [titleEditing, setTitleEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [titleBusy, setTitleBusy] = useState(false);
  const [titleError, setTitleError] = useState<string | null>(null);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const serverKey = serverKeyFor(agent);
  const agentId = agent ? agent.id : "<agent-id>";
  const tokenPath = `${TOKEN_DIR}/${agentId}.token`;
  const shownToken = revealed ? token : null;

  const jsonBlock = JSON.stringify(
    {
      mcpServers: {
        [serverKey]: {
          command: MCP_COMMAND,
          args: [],
          env: { CRESCENT_URL: MCP_URL, CRESCENT_TOKEN_FILE: tokenPath },
        },
      },
    },
    null,
    2
  );

  /**
   * Paste-ready prompt for block 3. Its mcpServers block is the same JSON as
   * block 2, indented to sit inside the numbered step, so the two can never
   * drift apart — and the token stays out of it: the prompt only points at the
   * 0600 file and tells the reader to read, never print, it.
   */
  const llmPrompt = [
    "Set up my connection to Crescent.",
    "",
    "1. Add this MCP server to your configuration:",
    ...jsonBlock.split("\n").map((line) => `   ${line}`),
    "",
    "2. The agent token is in that file (mode 600). Read it from there — never",
    "   print it, never commit it. If the file does not exist, tell me instead",
    "   of guessing a value.",
    "",
    "3. Restart your MCP client, then confirm the Crescent tools are listed",
    "   before you act on anything.",
  ].join("\n");

  const tokenFileBlock = [
    `mkdir -p ${TOKEN_DIR}`,
    `printf '%s' '${shownToken ?? TOKEN_PLACEHOLDER}' > ${tokenPath}`,
    `chmod 600 ${tokenPath}`,
  ].join("\n");

  const titleText = agent ? `MCP connection for "${agent.name}"` : "MCP connection";

  function startTitleEdit() {
    if (!agent) return;
    setTitleDraft(agent.name);
    setTitleError(null);
    setTitleEditing(true);
  }

  function cancelTitleEdit() {
    setTitleEditing(false);
    setTitleError(null);
  }

  async function saveTitleEdit() {
    if (!agent || !onRename) return;
    const name = titleDraft.trim();
    if (!name || titleBusy) return;
    setTitleBusy(true);
    setTitleError(null);
    try {
      await onRename(name);
      setTitleEditing(false);
    } catch (err) {
      // The draft stays in the input: a name_taken collision is fixed by
      // editing, not by closing.
      setTitleError(err instanceof Error ? err.message : "Failed to rename agent.");
    } finally {
      setTitleBusy(false);
    }
  }

  async function copyBlock(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
    } catch {
      setCopied(null);
    }
  }

  function renderBlock(id: string, label: string, text: string, hint: string, canCopy = true) {
    return (
      <section className="mcp-block">
        <div className="mcp-block-head">
          <span className="mcp-k">{label}</span>
          <button
            className="mcp-btn"
            onClick={() => void copyBlock(id, text)}
            disabled={!canCopy || copied === id}
          >
            {copied === id ? "Copied" : canCopy ? "Copy" : "Reveal to copy"}
          </button>
        </div>
        <pre className="mcp-code">
          <code>{text}</code>
        </pre>
        <p className="mcp-hint">{hint}</p>
      </section>
    );
  }

  /** Header slot: the title (or its inline editor) plus the rename pencil. */
  const titleSlot = (
    <>
      {titleEditing ? (
        <div className="title-rename">
          <input
            value={titleDraft}
            aria-label="Agent name"
            maxLength={100}
            autoFocus
            onChange={(e) => {
              setTitleDraft(e.target.value);
              setTitleError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void saveTitleEdit();
              } else if (e.key === "Escape") {
                // Cancel the rename only: stop the event before the modal's
                // own Escape handler can close the whole dialog.
                e.preventDefault();
                e.nativeEvent.stopPropagation();
                cancelTitleEdit();
              }
            }}
          />
          <button
            className="mcp-mini mcp-mini-primary"
            onClick={() => void saveTitleEdit()}
            disabled={titleBusy || !titleDraft.trim()}
          >
            {titleBusy ? "Saving" : "Save"}
          </button>
          <button className="mcp-mini" onClick={cancelTitleEdit} disabled={titleBusy}>
            Esc
          </button>
          {titleError && (
            <span className="mcp-rename-error" role="alert">
              {titleError}
            </span>
          )}
        </div>
      ) : (
        <h2 className="mcp-title">{titleText}</h2>
      )}
      {agent && onRename && (
        <button className="title-edit" aria-label="Rename agent" onClick={startTitleEdit}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M11.2 2.8l2 2L6 12H4v-2z" />
            <path d="M2.5 14h11" />
          </svg>
        </button>
      )}
    </>
  );

  return (
    <Modal title={titleText} titleSlot={titleSlot} onClose={onClose} wide>
      <div className="mcp-kit">
        <style>{MCP_CSS}</style>
        <div className="mcp-status">
          <span className="mcp-k">Agent token</span>

          {token ? (
            <>
              <div className="mcp-token-row">
                <code className={`mcp-token${revealed ? "" : " masked"}`}>
                  {shownToken ?? MASKED_TOKEN}
                </code>
                <button className="mcp-btn" onClick={() => setRevealed((v) => !v)}>
                  {revealed ? "Hide" : "Reveal"}
                </button>
                <button className="mcp-btn" onClick={() => void copyBlock("token", token)}>
                  {copied === "token" ? "Copied" : "Copy"}
                </button>
              </div>
              <p className="mcp-note">
                Shown once at creation. The server keeps only a SHA-256 hash, so this value
                cannot be shown again.
              </p>
            </>
          ) : agent ? (
            <>
              <p className="warning-text">
                Token is shown once at creation and cannot be retrieved. Create a new agent to
                get a fresh token for the config below.
              </p>
              <div className="mcp-actions">
                <button className="mcp-btn mcp-btn-primary" onClick={onCreateAgent}>
                  New agent
                </button>
              </div>
            </>
          ) : (
            <p className="mcp-note">
              No agent yet. Create one and its token appears here, ready for the config below.
            </p>
          )}

          {agent && !agent.active && (
            <p className="mcp-hint">
              This agent is revoked. Re-activate it before its token will authenticate.
            </p>
          )}
        </div>

        <section className="mcp-block">
          <div className="mcp-block-head">
            <span className="mcp-k">1 · Token file</span>
            <button
              className="mcp-btn"
              onClick={() => void copyBlock("file", tokenFileBlock)}
              disabled={!shownToken || copied === "file"}
            >
              {copied === "file" ? "Copied" : shownToken ? "Copy" : "Reveal to copy"}
            </button>
          </div>
          <pre className="mcp-code">
            <code>{tokenFileBlock}</code>
          </pre>
          <p className="mcp-hint">
            The launcher reads the token from this 0600 file — the token never appears in
            your config. Point <b>CRESCENT_TOKEN_FILE</b> somewhere else if your setup keeps
            secrets elsewhere.
          </p>
          {!shownToken && (
            <p className="mcp-hint">
              {token
                ? "Reveal the token before copying this block."
                : "This agent's token is not available in this session, so the value above is a stand-in."}
            </p>
          )}
        </section>

        {renderBlock(
          "json",
          "2 · MCP client config",
          jsonBlock,
          "Standard mcpServers shape. Paste it into your MCP client's config file."
        )}

        <section className="mcp-block">
          <div className="mcp-block-head">
            <span className="mcp-head-left">
              <span className="mcp-k">3 · Copy for LLM</span>
              <span className="mcp-tag">works with any agent</span>
            </span>
            <button
              className="mcp-btn mcp-btn-primary"
              onClick={() => void copyBlock("llm", llmPrompt)}
              disabled={copied === "llm"}
            >
              {copied === "llm" ? "Copied" : "Copy prompt"}
            </button>
          </div>
          <pre className="mcp-code">
            <code>{llmPrompt}</code>
          </pre>
          <p className="mcp-hint">
            Paste this into any agent or LLM chat — it configures itself from the block
            above. No harness-specific command, nothing to adapt.
          </p>
        </section>

        <div className="modal-actions">
          <button className="mcp-btn mcp-btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </Modal>
  );
}
