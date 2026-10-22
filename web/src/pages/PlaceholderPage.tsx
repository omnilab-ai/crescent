/* ---------------------------------------------------------------------------
   Crescent placeholder page.

   Frost rebuild: the roadmap sections (Vault, and anything else routed here)
   land as a quiet empty-state panel on the glacier deck — a mono section
   mark, a short roadmap note and a disabled action that states what is still
   missing.
   ------------------------------------------------------------------------- */

const PLACEHOLDER_CSS = `
.ph-page {
  --ph-line: var(--frost-hair);
  --ph-line-soft: var(--frost-hair-soft);
  --ph-ink: var(--frost-ink);
  --ph-ink-2: var(--frost-ink-2);
  --ph-ink-3: var(--frost-ink-3);
  --ph-mono: var(--frost-mono);
  width: 100%;
  max-width: 1080px;
  margin: 0 auto;
}
.ph-page .ph-head {
  align-items: baseline;
}
.ph-page .ph-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.ph-page .fc-panel {
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.94) 0%, rgba(240, 245, 250, 0.88) 100%);
  border: 1px solid var(--ph-line);
  border-radius: 14px;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.75), var(--frost-shadow);
  backdrop-filter: blur(14px) saturate(118%);
  -webkit-backdrop-filter: blur(14px) saturate(118%);
  overflow: hidden;
}
.ph-panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--ph-line-soft);
  background: linear-gradient(180deg, rgba(238, 243, 249, 0.86), rgba(238, 243, 249, 0.32));
}
.ph-panel-head h2 {
  font-size: 14px;
  font-weight: 600;
  color: var(--ph-ink);
}
.ph-tag {
  font-family: var(--ph-mono);
  font-size: 9px;
  letter-spacing: 0.18em;
  text-transform: uppercase;
  color: var(--ph-ink-3);
  border: 1px solid var(--ph-line);
  border-radius: 999px;
  padding: 2px 9px;
  background: var(--frost-panel-2);
}
.ph-empty {
  display: grid;
  gap: 14px;
  justify-items: center;
  text-align: center;
  padding: 52px 24px;
}
.ph-mark {
  width: 46px;
  height: 46px;
  border-radius: 13px;
  display: grid;
  place-items: center;
  font-size: 19px;
  line-height: 1;
  color: var(--ph-ink-3);
  background: var(--frost-panel-2);
  border: 1px solid var(--ph-line);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.8);
}
.ph-empty h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--ph-ink);
}
.ph-empty p {
  margin: 0;
  max-width: 52ch;
  font-size: 12.5px;
  line-height: 1.7;
  color: var(--ph-ink-2);
}
.ph-hint {
  font-family: var(--ph-mono);
  font-size: 10.5px;
  letter-spacing: 0.06em;
  color: var(--ph-ink-3);
}
.ph-btn {
  pointer-events: none;
  opacity: 0.55;
}
`;

export function PlaceholderPage({ section }: { section: string }) {
  return (
    <div className="fc-page ph-page">
      <style>{PLACEHOLDER_CSS}</style>
      <header className="fc-head ph-head">
        <div>
          <h1 className="fc-title">{section}</h1>
          <span className="fc-subtitle">Roadmap section — model and scopes are live</span>
        </div>
      </header>
      <div className="fc-body ph-body">
        <section className="fc-panel ph-panel">
          <header className="ph-panel-head">
            <h2>{section}</h2>
            <span className="ph-tag">phase 2</span>
          </header>
          <div className="ph-empty">
            <span className="ph-mark" aria-hidden="true">
              ⌬
            </span>
            <h3>Coming in the next phase</h3>
            <p>
              {section} is part of the Project Crescent roadmap. The section already exists in the
              data model and scope system — agents can be granted access to it today, and its UI
              will land in a future phase.
            </p>
            <span className="ph-hint">grant access from the agents console</span>
            <button className="btn ph-btn" disabled>
              {section} arrives in a later phase
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
