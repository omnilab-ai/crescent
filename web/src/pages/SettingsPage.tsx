import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { useNavigate } from "react-router-dom";
import { CabinBackground } from "../components/CabinBackground";
import { SelectSheet, type SelectSheetOption } from "../components/SelectSheet";
import { useAuth } from "../hooks/useAuth";
import { LOCALE_LABELS, isLocale, useI18n } from "../i18n";
import { composeDisplayName } from "../lib/user";

/* ---------------------------------------------------------------------------
   Crescent Settings page.

   Frost rebuild: wraps in .fc-page with frost panels for Account and About.
   The CabinBackground preview/upload remains (component keeps its logic) but is
   restyled through .st-page .settings-section to fit the glacier treatment.

   i18n: every heading/label here goes through useI18n(). The Language panel
   writes the ACCOUNT preference (users.locale via PATCH /api/user/profile) and
   applies immediately — no save button, same "Saved" kicker as the name form.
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

/* ---------- INSTRUMENT STACK ----------
   Chosen direction: each panel is a numbered instrument bay. A 3px ice rail runs
   down the panel's left edge, the header carries a mono bay number, and the
   header ground is tinted so the bay reads as a slot rather than a card. */
.st-panel {
  position: relative;
  display: flex;
  flex-direction: column;
}
/* A bay's body fills the panel, so two panels sharing a row bottom-align */
.st-panel-body {
  flex: 1 1 auto;
  align-content: start;
}
.st-panel-body-flush {
  padding: 0;
  gap: 0;
}
.st-panel::after {
  content: "";
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 3px;
  background: linear-gradient(180deg, var(--frost-ice), rgba(14, 165, 233, 0.05));
  pointer-events: none;
}
.st-bay {
  font-family: var(--st-mono);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.1em;
  line-height: 1;
  color: var(--frost-ice-deep, #0369a1);
  background: rgba(14, 165, 233, 0.14);
  border: 1px solid rgba(14, 165, 233, 0.34);
  border-radius: 5px;
  padding: 3px 6px;
  flex: 0 0 auto;
  align-self: center;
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
  min-width: 0;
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

/* Your name and Language sit side by side on desktop; below 900px they stack
   so the 390px viewport never gets a two-column squeeze. */
.st-duo {
  display: grid;
  grid-template-columns: minmax(0, 1.12fr) minmax(0, 0.88fr);
  gap: 16px;
  /* stretch, not start: a short panel beside a tall one must share the row's
     bottom edge instead of leaving a ragged step */
  align-items: stretch;
}

/* Name form: mono kickers over 44px fields; 16px text on phones so iOS
   does not zoom the viewport on focus. */
.st-name-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
.st-field {
  display: grid;
  gap: 6px;
  min-width: 0;
}
.st-field > span {
  font-family: var(--st-mono);
  font-size: 9px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--st-ink-3);
}
.st-field input {
  width: 100%;
  height: 44px;
  padding: 0 12px;
  border: 1px solid var(--st-line);
  border-radius: 10px;
  background: rgba(255, 255, 255, 0.82);
  color: var(--st-ink);
  font-family: inherit;
  font-size: 14px;
  line-height: 1;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.7);
  transition: border-color .16s ease, box-shadow .16s ease, background .16s ease;
}
.st-field input::placeholder {
  color: var(--st-ink-3);
}
.st-field input:focus {
  outline: none;
  border-color: rgba(14, 165, 233, 0.5);
  background: #ffffff;
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.14);
}
.st-name-preview {
  margin: 0;
  font-family: var(--st-mono);
  font-size: 10.5px;
  letter-spacing: 0.06em;
  color: var(--st-ink-3);
}
.st-name-preview strong {
  color: var(--st-ink);
  font-weight: 600;
}
.st-name-error {
  margin: 0;
  font-family: var(--st-mono);
  font-size: 10.5px;
  letter-spacing: 0.04em;
  color: #b91c1c;
}
.st-saved-kicker {
  font-family: var(--st-mono);
  font-size: 9px;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: #0f766e;
}
.st-panel-actions .btn {
  min-height: 44px;
}

/* Language picker: a native select (44px, ellipsis) so all 15 languages get a
   real listbox + keyboard support on iOS/Android without a modal. */
.st-lang-select {
  display: block;
  position: relative;
  min-width: 0;
}
.st-lang-select select {
  display: block;
  width: 100%;
  min-height: 44px;
  padding: 0 34px 0 12px;
  border: 1px solid #d7e1ec;
  border-radius: 10px;
  background: linear-gradient(180deg, #ffffff 0%, #f7fafd 100%);
  color: var(--st-ink);
  font-family: inherit;
  /* metrics mirror the SelectSheet trigger in the timezone bay, so the two
     pickers read as one control even though this one opens a native listbox */
  font-size: 13px;
  line-height: 1.25;
  appearance: none;
  -webkit-appearance: none;
  text-overflow: ellipsis;
  white-space: nowrap;
  box-shadow: inset 0 1px 2px rgba(15, 23, 42, 0.04), 0 1px 2px rgba(15, 23, 42, 0.05);
  transition: border-color .16s ease, box-shadow .16s ease, background .16s ease;
}
.st-lang-select select:focus {
  outline: none;
  border-color: rgba(14, 165, 233, 0.75);
  background: #ffffff;
  box-shadow: inset 0 1px 2px rgba(15, 23, 42, 0.04), 0 0 0 3px rgba(14, 165, 233, 0.18);
}
.st-lang-select select:focus-visible {
  box-shadow: inset 0 1px 2px rgba(15, 23, 42, 0.04), 0 0 0 3px rgba(14, 165, 233, 0.18);
}
.st-lang-select::after {
  content: "";
  position: absolute;
  top: 50%;
  right: 13px;
  width: 8px;
  height: 8px;
  margin-top: -6px;
  border-right: 1.6px solid var(--st-ink-3);
  border-bottom: 1.6px solid var(--st-ink-3);
  transform: rotate(45deg);
  pointer-events: none;
}
html[dir="rtl"] .st-lang-select select {
  padding: 0 12px 0 34px;
}
html[dir="rtl"] .st-lang-select::after {
  right: auto;
  left: 13px;
}
.st-lang-hint {
  margin: 0;
  color: var(--st-ink-3);
  font-size: 12px;
  line-height: 1.6;
}

/* ---------- timezone bay ---------- */
.st-tz {
  display: grid;
  gap: 8px;
}
/* SelectSheet's trigger is the mission board's dropdown; only its height is
   lifted to sit flush with the 44px text fields beside it. */
.st-tz .ss-trigger {
  min-height: 44px;
}
.st-tz-meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.st-tz-offset {
  font-family: var(--st-mono);
  font-size: 9.5px;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--st-ink-3);
  border: 1px solid var(--st-line);
  border-radius: 4px;
  padding: 2px 6px;
  white-space: nowrap;
}

/* ---------- controls: the mission board's button language ----------
   Mono 10px/600, .1em tracking, uppercase, transparent ground, hairline that
   only strengthens on hover. No gradient and no filled block on app pages. */
.st-btn {
  -webkit-appearance: none;
  appearance: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 30px;
  padding: 0 11px;
  border: 1px solid var(--st-line);
  border-radius: 6px;
  background: transparent;
  color: var(--frost-ice-deep, #0369a1);
  font-family: var(--st-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  line-height: 1;
  cursor: pointer;
  transition: border-color .15s ease, background .15s ease, color .15s ease;
}
.st-btn:hover:not(:disabled) {
  border-color: rgba(14, 165, 233, 0.45);
  background: rgba(14, 165, 233, 0.08);
}
.st-btn:focus-visible {
  outline: none;
  border-color: rgba(14, 165, 233, 0.75);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.18);
}
.st-btn:disabled {
  opacity: 0.6;
  cursor: default;
}
.st-btn-ghost {
  color: var(--st-ink-3);
}
/* Primary action: same shape, a firmer hairline. No filled block, so it stays
   in the board's language while still reading as the page's main move. */
.st-btn-primary {
  border-color: rgba(14, 165, 233, 0.42);
}
.st-btn-primary:hover:not(:disabled) {
  border-color: rgba(14, 165, 233, 0.62);
}
.st-btn-ghost:hover:not(:disabled) {
  color: var(--st-ink);
  border-color: rgba(15, 23, 42, 0.22);
  background: rgba(15, 23, 42, 0.04);
}
.st-btn-danger {
  color: #b91c1c;
  border-color: rgba(185, 28, 28, 0.28);
}
.st-btn-danger:hover:not(:disabled) {
  border-color: rgba(185, 28, 28, 0.55);
  background: rgba(185, 28, 28, 0.07);
}

@media (max-width: 900px) {
  .st-duo {
    grid-template-columns: minmax(0, 1fr);
  }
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
  max-width: 100%;
  height: 180px;
  aspect-ratio: auto;
  margin: 12px 16px 0;
  border-radius: 12px;
  border: 1px solid var(--st-line);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.7);
}
/* Upload / reset keep their handlers but adopt the board's metrics so the
   page does not carry two button languages. */
.st-page .settings-bg-actions .btn {
  min-height: 30px;
  padding: 0 11px;
  border: 1px solid var(--st-line);
  border-radius: 6px;
  background: transparent;
  box-shadow: none;
  color: var(--frost-ice-deep, #0369a1);
  font-family: var(--st-mono);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  line-height: 1;
}
.st-page .settings-bg-actions .btn:hover:not(:disabled) {
  border-color: rgba(14, 165, 233, 0.45);
  background: rgba(14, 165, 233, 0.08);
}
/* Presets read as one column: the label takes the full line so the swatch row
   and the upload control below it start flush left, instead of zig-zagging. */
.st-page .st-panel-body > div > span[style] {
  flex: 1 0 100%;
}
/* Preset swatches are styled inline, so their focus ring has to come from a
   real rule rather than the UA default. */
.st-page [aria-label="Wallpaper presets"] button:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.22);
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

/* ---------- mobile ----------
   Kept last on purpose: these override base rules above, and a media query
   that appears earlier in the sheet loses to a later rule of equal
   specificity, which is exactly how the upload button stayed 30px tall. */
@media (max-width: 760px) {
  .st-name-grid {
    grid-template-columns: 1fr;
  }
  /* 16px keeps iOS from zooming the page when a field takes focus */
  .st-field input,
  .st-lang-select select {
    font-size: 16px;
  }
  /* 44px floor for every control once the pointer is a thumb */
  .st-btn {
    min-height: 44px;
    padding: 0 14px;
  }
  /* Upload/reset draw their height from CabinBackground's own markup */
  .st-page .settings-bg-actions .btn {
    min-height: 44px;
  }
  /* Both pickers are 16px on a phone, whatever opens them */
  .st-tz .ss-trigger {
    font-size: 16px;
  }
}
`;

type NameDraft = { firstName: string; middleName: string; lastName: string };

/* ---------------------------------------------------------------------------
   Default timezone.

   The account override lives in users.timezone and is written through
   PATCH /api/user/profile; null (an empty selection) means "follow the
   browser", which is the behaviour the account had before the setting
   existed. Zone ids come from the platform's own IANA vocabulary via
   Intl.supportedValuesOf, each labelled with the offset it is running NOW,
   because a stored id alone does not tell the user what time it is there.
   ------------------------------------------------------------------------- */
function zoneOffset(zone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      timeZoneName: "shortOffset",
    }).formatToParts(new Date());
    const raw = parts.find((part) => part.type === "timeZoneName")?.value ?? "";
    const match = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(raw);
    if (!match) return "UTC+00:00";
    const hours = match[2].padStart(2, "0");
    const minutes = (match[3] ?? "00").padStart(2, "0");
    return `UTC${match[1]}${hours}:${minutes}`;
  } catch {
    return "UTC+00:00";
  }
}

function timeZoneIds(): string[] {
  const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
  if (typeof intl.supportedValuesOf === "function") {
    try {
      const zones = intl.supportedValuesOf("timeZone");
      if (Array.isArray(zones) && zones.length > 0) return zones;
    } catch {
      /* older engine: fall through to the short list */
    }
  }
  return [
    "UTC",
    "Asia/Hong_Kong",
    "Asia/Singapore",
    "Asia/Tokyo",
    "Asia/Shanghai",
    "Europe/London",
    "Europe/Paris",
    "America/New_York",
    "America/Los_Angeles",
    "Australia/Sydney",
  ];
}

function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function SettingsPage() {
  const { t, locale, setLocale } = useI18n();
  const { user, logout, updateProfile } = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);

  const [draft, setDraft] = useState<NameDraft>({
    firstName: "",
    middleName: "",
    lastName: "",
  });
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [nameError, setNameError] = useState("");
  const [langSaved, setLangSaved] = useState(false);
  const [tzSaved, setTzSaved] = useState(false);
  const [tzError, setTzError] = useState("");
  const savedTimer = useRef<number | null>(null);
  const langTimer = useRef<number | null>(null);
  const tzTimer = useRef<number | null>(null);

  // Keep the form in step with the session user (mount, and after a save the
  // hook hands back the canonical payload, so trimmed values snap into place).
  useEffect(() => {
    setDraft({
      firstName: user?.firstName ?? "",
      middleName: user?.middleName ?? "",
      lastName: user?.lastName ?? "",
    });
  }, [user?.id, user?.firstName, user?.middleName, user?.lastName]);

  useEffect(
    () => () => {
      if (savedTimer.current !== null) window.clearTimeout(savedTimer.current);
      if (langTimer.current !== null) window.clearTimeout(langTimer.current);
      if (tzTimer.current !== null) window.clearTimeout(tzTimer.current);
    },
    []
  );

  // The zone vocabulary is the platform's own IANA list, labelled with the
  // offset each zone is running right now. Built once, not per keystroke.
  const tzOptions = useMemo<SelectSheetOption[]>(
    () => timeZoneIds().map((id) => ({ id, label: `${id}  ${zoneOffset(id)}` })),
    []
  );
  const tzStored = user?.timezone ?? "";
  const tzEffective = tzStored || browserTimeZone();

  const pickTimezone = async (zone: string) => {
    if (zone === tzStored) return;
    setTzError("");
    try {
      await updateProfile({ timezone: zone });
      setTzSaved(true);
      if (tzTimer.current !== null) window.clearTimeout(tzTimer.current);
      tzTimer.current = window.setTimeout(() => setTzSaved(false), 1800);
    } catch {
      setTzError(t("settings.timezoneError"));
    }
  };

  const stored: NameDraft = {
    firstName: user?.firstName ?? "",
    middleName: user?.middleName ?? "",
    lastName: user?.lastName ?? "",
  };
  const next: NameDraft = {
    firstName: draft.firstName.trim(),
    middleName: draft.middleName.trim(),
    lastName: draft.lastName.trim(),
  };
  const dirty =
    next.firstName !== stored.firstName ||
    next.middleName !== stored.middleName ||
    next.lastName !== stored.lastName;
  const preview = composeDisplayName(next) || user?.email || t("settings.emailFallback");

  const onField = (key: keyof NameDraft) => (event: ChangeEvent<HTMLInputElement>) => {
    setDraft((prev) => ({ ...prev, [key]: event.target.value }));
    setSaved(false);
    setNameError("");
  };

  const saveName = async () => {
    if (saving || !dirty) return;
    setSaving(true);
    setNameError("");
    try {
      await updateProfile({
        firstName: next.firstName,
        middleName: next.middleName,
        lastName: next.lastName,
      });
      setSaved(true);
      if (savedTimer.current !== null) window.clearTimeout(savedTimer.current);
      savedTimer.current = window.setTimeout(() => setSaved(false), 1800);
    } catch (error) {
      setNameError(
        error instanceof Error && error.message ? error.message : t("settings.nameError")
      );
    } finally {
      setSaving(false);
    }
  };

  /* Language is account-level and applies instantly: setLocale() writes the
     localStorage cache, flips <html lang/dir> and PATCHes the profile. The
     kicker is the same feedback the name form uses. */
  const onPickLanguage = (event: ChangeEvent<HTMLSelectElement>) => {
    const value = event.target.value;
    if (!isLocale(value)) return;
    setLocale(value);
    setLangSaved(true);
    if (langTimer.current !== null) window.clearTimeout(langTimer.current);
    langTimer.current = window.setTimeout(() => setLangSaved(false), 1800);
  };

  return (
    <div className="fc-page st-page">
      <style>{SETTINGS_CSS}</style>
      <header className="fc-head st-head">
        <div>
          <h1 className="fc-title">{t("settings.title")}</h1>
          <span className="fc-subtitle">{t("settings.subtitle")}</span>
        </div>
      </header>
      <div className="fc-body st-body">
        <div className="st-duo">
          <section className="fc-panel st-panel">
            <header className="st-panel-header">
              <div className="st-panel-title">
                <span className="st-bay">01</span>
                <h2>{t("settings.nameTitle")}</h2>
                <span className="st-panel-kicker">{t("settings.kickerProfile")}</span>
              </div>
              {saved && <span className="st-saved-kicker">{t("settings.saved")}</span>}
            </header>
            <div className="st-panel-body">
              <div className="st-name-grid">
                <label className="st-field">
                  <span>{t("settings.first")}</span>
                  <input
                    type="text"
                    value={draft.firstName}
                    onChange={onField("firstName")}
                    placeholder="Carson"
                    autoComplete="given-name"
                    maxLength={64}
                  />
                </label>
                <label className="st-field">
                  <span>{t("settings.middle")}</span>
                  <input
                    type="text"
                    value={draft.middleName}
                    onChange={onField("middleName")}
                    placeholder={t("settings.optional")}
                    autoComplete="additional-name"
                    maxLength={64}
                  />
                </label>
                <label className="st-field">
                  <span>{t("settings.last")}</span>
                  <input
                    type="text"
                    value={draft.lastName}
                    onChange={onField("lastName")}
                    placeholder="…"
                    autoComplete="family-name"
                    maxLength={64}
                  />
                </label>
              </div>
              <p className="st-name-preview">
                {t("settings.shownAs")} <strong>{preview}</strong>
              </p>
              {nameError && <p className="st-name-error">{nameError}</p>}
              <div className="st-panel-actions">
                <button
                  className="st-btn st-btn-primary"
                  disabled={saving || !dirty}
                  onClick={() => void saveName()}
                >
                  {saving ? t("common.saving") : t("common.save")}
                </button>
              </div>
            </div>
          </section>

          <section className="fc-panel st-panel">
            <header className="st-panel-header">
              <div className="st-panel-title">
                <span className="st-bay">02</span>
                <h2>{t("settings.languageTitle")}</h2>
                <span className="st-panel-kicker">{t("settings.kickerLocale")}</span>
              </div>
              {langSaved && <span className="st-saved-kicker">{t("settings.saved")}</span>}
            </header>
            <div className="st-panel-body">
              {/* Native select: real listbox + keyboard support on iOS and
                  Android, 44px tall, ellipsis instead of horizontal overflow.
                  Each language is listed in its own script, English appended
                  as the secondary hint. */}
              <div className="st-lang-select">
                <select
                  value={locale}
                  onChange={onPickLanguage}
                  aria-label={t("settings.languageTitle")}
                >
                  {LOCALE_LABELS.map((item) => (
                    <option key={item.tag} value={item.tag} lang={item.tag}>
                      {item.native === item.english
                        ? item.native
                        : `${item.native} · ${item.english}`}
                    </option>
                  ))}
                </select>
              </div>
              <p className="st-lang-hint">{t("settings.languageHint")}</p>
            </div>
          </section>
        </div>

        <section className="fc-panel st-panel">
          <header className="st-panel-header">
            <div className="st-panel-title">
              <span className="st-bay">03</span>
              <h2>{t("settings.timezoneTitle")}</h2>
              <span className="st-panel-kicker">{t("settings.kickerTimezone")}</span>
            </div>
            {tzSaved && <span className="st-saved-kicker">{t("settings.saved")}</span>}
          </header>
          <div className="st-panel-body">
            <div className="st-tz">
              <SelectSheet
                mode="single"
                options={tzOptions}
                value={tzStored}
                onChange={(zone) => void pickTimezone(zone)}
                placeholder={t("settings.timezoneFollow")}
                clearable
                aria-label={t("settings.timezoneTitle")}
              />
              <div className="st-tz-meta">
                <span className="st-lang-hint">
                  {tzStored
                    ? t("settings.timezoneHint")
                    : t("settings.timezoneDetected", { zone: browserTimeZone() })}
                </span>
                <span className="st-tz-offset">
                  {zoneOffset(tzEffective)}
                </span>
              </div>
              {tzError && <p className="st-name-error">{tzError}</p>}
            </div>
          </div>
        </section>

        <section className="fc-panel st-panel">
          <header className="st-panel-header">
            <div className="st-panel-title">
              <span className="st-bay">04</span>
              <h2>{t("settings.accountTitle")}</h2>
              <span className="st-panel-kicker">{t("settings.kickerSession")}</span>
            </div>
          </header>
          <div className="st-panel-body">
            <p>
              {t("settings.signedInAs")} <strong>{user?.displayName || user?.email}</strong> ·{" "}
              {user?.email}
            </p>
            <div className="st-panel-actions">
              <button
                className="st-btn st-btn-danger"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  await logout();
                  navigate("/login");
                }}
              >
                {t("settings.logout")}
              </button>
            </div>
          </div>
        </section>

        <CabinBackground bay="05" />

        <section className="fc-panel st-panel">
          <header className="st-panel-header">
            <div className="st-panel-title">
              <span className="st-bay">06</span>
              <h2>{t("settings.aboutTitle")}</h2>
              <span className="st-panel-kicker">{t("settings.kickerBuild")}</span>
            </div>
          </header>
          <div className="st-panel-body">
            <p>{t("settings.aboutBody")}</p>
          </div>
        </section>
      </div>
    </div>
  );
}
