import { useEffect, useRef, useState } from "react";
import { api } from "../api/client";
import type { CockpitData } from "../types";

const MAX_BYTES = 6 * 1024 * 1024;
const ACCEPTED = ["image/png", "image/jpeg", "image/webp"];

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Could not read that file."));
    reader.readAsDataURL(file);
  });
}

/* ---------------------------------------------------------------------------
   Wallpaper presets.

   The surfaces themselves live in index.css as `html[data-bg="…"]` blocks —
   this component only owns the switch, the mini previews and the storage key.
   ------------------------------------------------------------------------- */

export const BG_PRESET_KEYS = ["glacier", "aurora", "dusk", "paper"] as const;
export type BgPresetKey = (typeof BG_PRESET_KEYS)[number];
export const BG_PRESET_STORAGE = "crescent-bg-preset";

type BgPreset = { key: BgPresetKey; label: string; preview: string };

/* The previews are the very gradients the index.css presets paint — no images,
   so the chip always matches what the wall does. */
const BG_PRESETS: BgPreset[] = [
  {
    key: "glacier",
    label: "Glacier",
    preview:
      "radial-gradient(ellipse 46% 38% at 14% 4%, rgba(34,211,238,0.10) 0%, rgba(34,211,238,0.045) 44%, rgba(34,211,238,0) 74%)," +
      "linear-gradient(180deg, #f8fbfe 0%, #f1f6fb 42%, rgba(241,246,251,0) 72%)," +
      "linear-gradient(180deg, #eef4fa 0%, #e7eef8 58%, #e3ecf7 100%)",
  },
  {
    key: "aurora",
    label: "Aurora",
    preview:
      "linear-gradient(104deg, rgba(20,184,166,0) 12%, rgba(20,184,166,0.10) 26%, rgba(20,184,166,0) 40%)," +
      "linear-gradient(104deg, rgba(34,211,238,0) 30%, rgba(34,211,238,0.12) 44%, rgba(34,211,238,0) 58%)," +
      "linear-gradient(104deg, rgba(139,92,246,0) 48%, rgba(139,92,246,0.10) 62%, rgba(139,92,246,0) 78%)," +
      "linear-gradient(104deg, rgba(14,165,233,0) 8%, rgba(14,165,233,0.08) 20%, rgba(14,165,233,0) 32%)," +
      "linear-gradient(180deg, #eef4fa 0%, #e7eef8 58%, #e3ecf7 100%)",
  },
  {
    key: "dusk",
    label: "Dusk",
    preview:
      "radial-gradient(ellipse 120% 42% at 50% 104%, rgba(56,189,248,0.16) 0%, rgba(56,189,248,0.05) 34%, rgba(56,189,248,0) 68%)," +
      "radial-gradient(circle at 18% 26%, rgba(255,255,255,0.85) 0 0.7px, rgba(255,255,255,0) 0.8px)," +
      "radial-gradient(circle at 62% 18%, rgba(255,255,255,0.60) 0 0.6px, rgba(255,255,255,0) 0.7px)," +
      "radial-gradient(circle at 82% 62%, rgba(255,255,255,0.70) 0 0.7px, rgba(255,255,255,0) 0.8px)," +
      "linear-gradient(180deg, #0b1220 0%, #0d1728 52%, #101a2e 100%)",
  },
  {
    key: "paper",
    label: "Paper",
    preview: "linear-gradient(180deg, #f5f8fb 0%, #f5f8fb 100%)",
  },
];

function readStoredPreset(): BgPresetKey | null {
  try {
    const stored = window.localStorage.getItem(BG_PRESET_STORAGE);
    return stored && (BG_PRESET_KEYS as readonly string[]).includes(stored)
      ? (stored as BgPresetKey)
      : null;
  } catch {
    return null;
  }
}

/* The background lives on <html> as custom properties so it covers the whole
   app — sidebar and every page — and not just the cockpit pane. */
function applyBackground(url: string | null) {
  const root = document.documentElement;
  if (url) {
    root.style.setProperty("--bg-image", `url("${url}")`);
    root.style.setProperty("--bg-image-size", "cover");
    root.style.setProperty("--bg-image-position", "center");
    root.style.setProperty("--bg-image-repeat", "no-repeat");
  } else {
    root.style.removeProperty("--bg-image");
    root.style.removeProperty("--bg-image-size");
    root.style.removeProperty("--bg-image-position");
    root.style.removeProperty("--bg-image-repeat");
  }
}

export function CabinBackground({ bay = "05" }: { bay?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [preset, setPreset] = useState<BgPresetKey>(() => readStoredPreset() ?? "glacier");
  const [hovered, setHovered] = useState<BgPresetKey | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    api<CockpitData>("/api/user/cockpit")
      .then((res) => {
        if (cancelled) return;
        setUrl(res.background_image);
        // An uploaded image paints over the preset (it is set as an inline
        // custom property, which beats the stylesheet), so the preset is only
        // re-applied when the cabin has no upload of its own.
        if (!res.background_image) {
          const stored = readStoredPreset();
          if (stored) document.documentElement.dataset.bg = stored;
        }
      })
      .catch(() => {
        /* preview simply stays on the default texture */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function onPreset(key: BgPresetKey) {
    document.documentElement.dataset.bg = key;
    try {
      window.localStorage.setItem(BG_PRESET_STORAGE, key);
    } catch {
      /* private mode: the preset still applies for this session */
    }
    setPreset(key);
  }

  async function onPick(file: File | undefined) {
    if (!file) return;
    setError(null);
    setNotice(null);
    if (!ACCEPTED.includes(file.type)) {
      setError("Use a PNG, JPEG or WebP image.");
      return;
    }
    if (file.size > MAX_BYTES) {
      setError("Image is larger than 6 MB.");
      return;
    }
    setBusy(true);
    try {
      const dataUrl = await readAsDataUrl(file);
      const res = await api<{ url: string | null }>("/api/user/background-image", {
        method: "POST",
        body: JSON.stringify({ dataUrl }),
      });
      setUrl(res.url);
      setVersion((v) => v + 1);
      applyBackground(res.url);
      setNotice("Cabin background updated.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function onReset() {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      await api("/api/user/background-image", { method: "DELETE" });
      setUrl(null);
      setVersion((v) => v + 1);
      applyBackground(null);
      setNotice("Back to the default wallpaper.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Reset failed.");
    } finally {
      setBusy(false);
    }
  }

  const src = url ? `${url}?v=${version}` : null;

  return (
    <section className="fc-panel st-panel">
      <header className="st-panel-header">
        <div className="st-panel-title">
          <span className="st-bay">{bay}</span>
          <h2>Cabin background</h2>
          <span className="st-panel-kicker">wallpaper</span>
        </div>
      </header>
      <div className="st-panel-body st-panel-body-flush">
      <p className="muted">
        Pick a wallpaper preset below, or upload your own image (PNG, JPEG or WebP, up to
        6 MB) to replace it.
      </p>
      <div className="settings-bg-preview">
        {src ? <img src={src} alt="Current cabin background" /> : null}
      </div>
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 12,
          width: "100%",
        }}
      >
        <span
          style={{
            fontSize: 11,
            fontWeight: 600,
            letterSpacing: "0.12em",
            textTransform: "uppercase",
            color: "var(--frost-ink-3)",
            whiteSpace: "nowrap",
          }}
        >
          Wallpaper presets
        </span>
        <div
          role="group"
          aria-label="Wallpaper presets"
          style={{
            display: "inline-flex",
            flexWrap: "wrap",
            gap: 6,
            padding: 5,
            borderRadius: 999,
            border: "1px solid var(--frost-hair)",
            background: "var(--frost-panel-2)",
            boxShadow: "inset 0 1px 0 rgba(255,255,255,0.72)",
          }}
        >
          {BG_PRESETS.map((item) => {
            const active = item.key === preset;
            const hot = hovered === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => onPreset(item.key)}
                onMouseEnter={() => setHovered(item.key)}
                onMouseLeave={() => setHovered(null)}
                aria-pressed={active}
                title={`${item.label} wallpaper`}
                style={{
                  display: "grid",
                  gap: 4,
                  justifyItems: "center",
                  padding: "6px 10px 7px",
                  borderRadius: 999,
                  border: `1px solid ${
                    active ? "rgba(14,165,233,0.55)" : "var(--frost-hair)"
                  }`,
                  background: active
                    ? "var(--frost-ice-wash-2)"
                    : hot
                      ? "rgba(255,255,255,0.86)"
                      : "rgba(255,255,255,0.60)",
                  boxShadow: active
                    ? "0 0 0 2px rgba(14,165,233,0.18)"
                    : "inset 0 1px 0 rgba(255,255,255,0.75)",
                  color: active ? "var(--frost-ice-deep)" : "var(--frost-ink-2)",
                  font: "inherit",
                  fontSize: 11,
                  fontWeight: active ? 600 : 500,
                  letterSpacing: "0.04em",
                  cursor: "pointer",
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: 46,
                    height: 30,
                    display: "block",
                    borderRadius: 8,
                    background: item.preview,
                    backgroundSize: "cover",
                    border: "1px solid rgba(15,23,42,0.14)",
                    boxShadow: "inset 0 1px 0 rgba(255,255,255,0.65)",
                  }}
                />
                {item.label}
              </button>
            );
          })}
        </div>
      </div>
      <div className="settings-bg-actions">
        <input
          ref={inputRef}
          className="settings-bg-file"
          id="cabin-bg-file"
          type="file"
          accept={ACCEPTED.join(",")}
          onChange={(e) => void onPick(e.target.files?.[0])}
        />
        <label htmlFor="cabin-bg-file" className="btn btn-sm" aria-disabled={busy}>
          {busy ? "Working…" : url ? "Replace image" : "Upload image"}
        </label>
        {url && (
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void onReset()}>
            Reset to default
          </button>
        )}
      </div>
      {error && <p className="error-text">{error}</p>}
      {notice && <p className="settings-bg-note">{notice}</p>}
      </div>
    </section>
  );
}
