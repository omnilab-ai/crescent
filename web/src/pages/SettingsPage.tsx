import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { CabinBackground } from "../components/CabinBackground";
import { useAuth } from "../hooks/useAuth";

/* ---------------------------------------------------------------------------
   Crescent Settings page.

   Frost rebuild: wraps in .fc-page with frost panels for Account and About.
   The CabinBackground preview/upload remains (component keeps its logic) but is
   restyled through .st-page .settings-section to fit the glacier treatment.
   ------------------------------------------------------------------------- */

const SETTINGS_CSS = `
.st-page {
  --st-line: var(--frost-hair);
  --st-line-soft: var(--frost-hair-soft);
  --st-ink: var(--frost-ink);
  --st-ink-2: var(--frost-ink-2);
  --st-ink-3: var(--frost-ink-3);
  --st-mono: var(--frost-mono);
  width: 100%;
  max-width: 1080px;
  margin: 0 auto;
}
.st-page .st-head {
  align-items: baseline;
}
.st-page .st-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.st-page .fc-panel {
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.94) 0%, rgba(240, 245, 250, 0.88) 100%);
  border: 1px solid var(--st-line);
  border-radius: 14px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.75), var(--frost-shadow);
  backdrop-filter: blur(14px) saturate(118%);
  -webkit-backdrop-filter: blur(14px) saturate(118%);
  overflow: hidden;
}
.st-panel-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--st-line-soft);
  background: linear-gradient(180deg, rgba(238, 243, 249, 0.86), rgba(238, 243, 249, 0.32));
}
.st-panel-title {
  display: flex;
  align-items: baseline;
  gap: 10px;
}
.st-panel-title h2 {
  font-size: 14px;
  font-weight: 600;
  color: var(--st-ink);
}
.st-panel-kicker {
  font-family: var(--st-mono);
  font-size: 9px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--st-ink-3);
}
.st-panel-body {
  display: grid;
  gap: 12px;
  padding: 16px;
}
.st-panel-body p {
  margin: 0;
  color: var(--st-ink-2);
  font-size: 13px;
  line-height: 1.7;
}
.st-panel-body strong {
  color: var(--st-ink);
  font-weight: 600;
}
.st-panel-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

/* Restyle the existing CabinBackground .settings-section inside the frost shell */
.st-page .settings-section {
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.94) 0%, rgba(240, 245, 250, 0.88) 100%);
  border: 1px solid var(--st-line);
  border-radius: 14px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.75), var(--frost-shadow);
  backdrop-filter: blur(14px) saturate(118%);
  -webkit-backdrop-filter: blur(14px) saturate(118%);
  padding: 0;
  overflow: hidden;
}
.st-page .settings-section > h2 {
  display: flex;
  align-items: baseline;
  gap: 10px;
  font-size: 14px;
  font-weight: 600;
  color: var(--st-ink);
  padding: 12px 16px;
  border-bottom: 1px solid var(--st-line-soft);
  background: linear-gradient(180deg, rgba(238, 243, 249, 0.86), rgba(238, 243, 249, 0.32));
}
.st-page .settings-section > p.muted {
  padding: 16px 16px 0;
  margin: 0;
  color: var(--st-ink-2);
  font-size: 13px;
  line-height: 1.7;
}
.st-page .settings-section > p.error-text {
  padding: 0 16px;
  margin: 0;
}
.st-page .settings-bg-preview {
  width: calc(100% - 32px);
  max-width: 420px;
  margin: 12px 16px 0;
  border-radius: 12px;
  border: 1px solid var(--st-line);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.7);
}
.st-page .settings-bg-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  width: 100%;
  padding: 14px 16px;
  border-top: 1px solid var(--st-line-soft);
  background: rgba(238, 243, 249, 0.42);
}
.st-page .settings-bg-note {
  padding: 0 16px 16px;
  margin: 0;
  color: var(--st-ink-3);
  font-size: 12px;
}
`;

export function SettingsPage() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);

  return (
    <div className="fc-page st-page">
      <style>{SETTINGS_CSS}</style>
      <header className="fc-head st-head">
        <div>
          <h1 className="fc-title">Settings</h1>
          <span className="fc-subtitle">Console configuration</span>
        </div>
      </header>
      <div className="fc-body st-body">
        <section className="fc-panel st-panel">
          <header className="st-panel-header">
            <div className="st-panel-title">
              <h2>Account</h2>
              <span className="st-panel-kicker">session</span>
            </div>
          </header>
          <div className="st-panel-body">
            <p>
              Signed in as <strong>{user?.email}</strong> — single-user instance with full
              admin access.
            </p>
            <div className="st-panel-actions">
              <button
                className="btn btn-danger"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  await logout();
                  navigate("/login");
                }}
              >
                Log out
              </button>
            </div>
          </div>
        </section>

        <CabinBackground />

        <section className="fc-panel st-panel">
          <header className="st-panel-header">
            <div className="st-panel-title">
              <h2>About</h2>
              <span className="st-panel-kicker">build</span>
            </div>
          </header>
          <div className="st-panel-body">
            <p>Project Crescent Phase 1 — backend + shell. More settings in later phases.</p>
          </div>
        </section>
      </div>
    </div>
  );
}
