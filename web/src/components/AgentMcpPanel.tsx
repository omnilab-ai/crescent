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
            className="btn btn-sm"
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
        <div className="mcp-status">
          <span className="mcp-k">Agent token</span>

          {token ? (
            <>
              <div className="mcp-token-row">
                <code className={`mcp-token${revealed ? "" : " masked"}`}>
                  {shownToken ?? MASKED_TOKEN}
                </code>
                <button className="btn btn-sm" onClick={() => setRevealed((v) => !v)}>
                  {revealed ? "Hide" : "Reveal"}
                </button>
                <button className="btn btn-sm" onClick={() => void copyBlock("token", token)}>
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
                <button className="btn btn-primary" onClick={onCreateAgent}>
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
              className="btn btn-sm"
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
          <button className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </Modal>
  );
}
