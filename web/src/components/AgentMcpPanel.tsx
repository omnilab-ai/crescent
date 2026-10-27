import { useEffect, useState } from "react";
import { Modal } from "./Modal";
import type { Agent } from "../types";

/* ---------------------------------------------------------------------------
   MCP connection kit for one agent (or the Agents page empty state).

   Crescent's MCP server is a local stdio process at /home/agent/crescent-mcp/
   run.sh, so a web page cannot open the connection for the user. What this
   panel generates is the kit that makes the connection possible: the generic
   mcpServers JSON block, the Hermes one-liner, and the token file step with
   the plain-English note that explains how the launcher finds the token.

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
const DEFAULT_TOKEN_FILE = "/home/agent/.hermes/secrets/crescent_agent_token";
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
};

export function AgentMcpPanel({ agent, token, onClose, onCreateAgent }: AgentMcpPanelProps) {
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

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

  const hermesBlock = `hermes mcp add ${serverKey} --command ${MCP_COMMAND} --env CRESCENT_TOKEN_FILE=${tokenPath}`;

  const tokenFileBlock = [
    `mkdir -p ${TOKEN_DIR}`,
    `printf '%s' '${shownToken ?? TOKEN_PLACEHOLDER}' > ${tokenPath}`,
    `chmod 600 ${tokenPath}`,
  ].join("\n");

  const tokenNote = `run.sh reads the agent token from a 0600 file and exports it into the MCP server. CRESCENT_TOKEN_FILE overrides the default path, ${DEFAULT_TOKEN_FILE}. Keep any token file you write at 600.`;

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

  return (
    <Modal
      title={agent ? `MCP connection for "${agent.name}"` : "MCP connection"}
      onClose={onClose}
      wide
    >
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

        {renderBlock(
          "json",
          "1 · MCP client config",
          jsonBlock,
          "Standard mcpServers shape. Paste it into your MCP client's config file."
        )}

        {renderBlock(
          "hermes",
          "2 · Hermes",
          hermesBlock,
          "Run once to register the server with Hermes. It passes the token file path, never the token."
        )}

        <section className="mcp-block">
          <div className="mcp-block-head">
            <span className="mcp-k">3 · Token file</span>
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
          <p className="mcp-hint">{tokenNote}</p>
          {!shownToken && (
            <p className="mcp-hint">
              {token
                ? "Reveal the token before copying this block."
                : "This agent's token is not available in this session, so the value above is a stand-in."}
            </p>
          )}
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
