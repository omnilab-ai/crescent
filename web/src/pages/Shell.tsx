import { Fragment, useEffect, useId, useMemo, useState } from "react";
import { NavLink, Navigate, Outlet, useLocation } from "react-router-dom";
import { api } from "../api/client";
import { SwUpdateBadge } from "../components/SwUpdateBadge";
import { BG_PRESET_KEYS, BG_PRESET_STORAGE } from "../components/CabinBackground";
import { useAuth } from "../hooks/useAuth";
import type { Agent } from "../types";
import "../shell.css";

const AGENTS_REFRESH_MS = 60_000;

/* The section glyphs: one shaped icon per destination, drawn on a 24px grid
   with ~30px of usable area. They are stroke-only and inherit `currentColor`,
   so the shell CSS owns the ink — steel at rest, ice-cyan when the section is
   the active one. */
const ICON = {
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
  focusable: false,
} as const;

/* Template nav order: cockpit, board, calendar, workspace, (sep), vault, agents, settings.
   `icon` is the glyph the sidebar shows — it is the only mark left when the
   sidebar collapses into the 56px icon rail. */
const NAV: { to: string; label: string; icon: JSX.Element }[] = [
  {
    to: "/cockpit",
    label: "Cockpit",
    /* crosshair / reticle */
    icon: (
      <svg {...ICON}>
        <circle cx="12" cy="12" r="6.4" />
        <path d="M12 2.6v3.4M12 18v3.4M2.6 12H6M18 12h3.4" />
      </svg>
    ),
  },
  {
    to: "/kanban",
    label: "Task board",
    /* kanban: three columns of different heights inside a frame */
    icon: (
      <svg {...ICON}>
        <rect x="3.2" y="4.6" width="17.6" height="14.8" rx="2.6" />
        <path d="M7.9 16.4V9.8M12 16.4V7.6M16.1 16.4v-4.6" />
      </svg>
    ),
  },
  {
    to: "/calendar",
    label: "Calendar",
    /* calendar: frame, header rule, two filled day dots */
    icon: (
      <svg {...ICON}>
        <rect x="3.2" y="4.8" width="17.6" height="15.4" rx="2.6" />
        <path d="M3.2 9.7h17.6" />
        <circle cx="8.3" cy="14.4" r="1.15" fill="currentColor" stroke="none" />
        <circle cx="12" cy="14.4" r="1.15" fill="currentColor" stroke="none" />
      </svg>
    ),
  },
  {
    to: "/docs",
    label: "Workspace",
    /* workspace: a sheet with a folded corner and two text lines */
    icon: (
      <svg {...ICON}>
        <path d="M13.8 3.6H6.6a2 2 0 0 0-2 2v12.8a2 2 0 0 0 2 2h10.8a2 2 0 0 0 2-2V8.2z" />
        <path d="M13.8 3.6v2.6a2 2 0 0 0 2 2h2.6" />
        <path d="M8.4 13.2h7.2M8.4 16.6h4.6" />
      </svg>
    ),
  },
  {
    to: "/vault",
    label: "Vault",
    /* vault: a hexagonal gem with a keyhole at its heart */
    icon: (
      <svg {...ICON}>
        <path d="M12 3.2l7.5 4.3v9L12 20.8 4.5 16.5v-9z" />
        <circle cx="12" cy="12" r="1.9" fill="currentColor" stroke="none" />
      </svg>
    ),
  },
  {
    to: "/agents",
    label: "Agents",
    /* agents: two small nodes linked to one larger hub */
    icon: (
      <svg {...ICON}>
        <circle cx="12" cy="7.4" r="2.7" />
        <circle cx="5.4" cy="16.8" r="1.9" />
        <circle cx="18.6" cy="16.8" r="1.9" />
        <path d="M10.4 9.6 6.6 15.1M13.6 9.6l3.8 5.5" />
      </svg>
    ),
  },
  {
    to: "/settings",
    label: "Settings",
    /* settings: two slider rails with an offset knob each */
    icon: (
      <svg {...ICON}>
        <path d="M4 8.6h9M17.4 8.6H20M4 15.4h2.5M11.1 15.4H20" />
        <circle cx="15.2" cy="8.6" r="2.1" />
        <circle cx="8.8" cy="15.4" r="2.1" />
      </svg>
    ),
  },
];

/* Below 900px the sidebar collapses into the icon rail. */
const STACK_QUERY = "(max-width: 900px)";
/* Below 760px the fixed bottom nav replaces the sidebar entirely. */
const COMPACT_QUERY = "(max-width: 760px)";

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(
    () => typeof window !== "undefined" && window.matchMedia(query).matches
  );

  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);

  return matches;
}

/* ---------------------------------------------------------------------------
   The Project Crescent mark: a crescent slice lit by an orbital arc, with a
   four-point glint. One inline SVG, used by the sidebar brand and the top
   status strip — the favicon is the same drawing.
   ------------------------------------------------------------------------- */
export function BrandMark({ size = 28 }: { size?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const grad = `fcBrand-${uid}`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={grad} gradientUnits="userSpaceOnUse" x1="0" y1="6.4" x2="0" y2="26.4">
          <stop offset="0" stopColor="#22d3ee" />
          <stop offset="0.5" stopColor="#0ea5e9" />
          <stop offset="1" stopColor="#0369a1" />
        </linearGradient>
      </defs>
      <path
        d="M19.405 24.682A10 10 0 1 1 15.302 6.513A9.7 9.7 0 0 0 19.405 24.682Z"
        fill={`url(#${grad})`}
      />
      <path
        d="M27.04 11.991A12.6 4.8 -20 0 1 3.36 20.609"
        stroke="rgba(240,250,255,0.85)"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <path
        d="M24.8 4.2L25.3 6.5L27.6 7L25.3 7.5L24.8 9.8L24.3 7.5L22 7L24.3 6.5Z"
        fill="rgba(240,250,255,0.92)"
      />
    </svg>
  );
}

/* The wallpaper preset the browser last chose (see CabinBackground). */
function readStoredPreset(): string | null {
  try {
    const stored = window.localStorage.getItem(BG_PRESET_STORAGE);
    return stored && (BG_PRESET_KEYS as readonly string[]).includes(stored) ? stored : null;
  } catch {
    return null;
  }
}

export function Shell() {
  const { user, loading } = useAuth();
  const [agents, setAgents] = useState<Agent[]>([]);
  const location = useLocation();
  const railed = useMediaQuery(STACK_QUERY);
  const compact = useMediaQuery(COMPACT_QUERY);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const load = () => {
      api<{ agents: Agent[] }>("/api/user/agents")
        .then((res) => {
          // Revoked (and purged) agents must not show up in the status list.
          if (!cancelled) setAgents(res.agents.filter((a) => a.active));
        })
        .catch(() => {
          if (!cancelled) setAgents([]);
        });
    };
    load();
    const interval = setInterval(load, AGENTS_REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [user]);

  // The cabin background (default wallpaper or the uploaded override) is a
  // whole-app surface: the four custom properties are set on <html> once at
  // boot so every page inherits them. Deliberately not cleaned up on unmount —
  // the background must survive route changes and is only dropped when the
  // server reports that no image is stored (the settings widget updates these
  // vars in-place on upload/reset).
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    fetch("/api/user/background-image", { method: "HEAD" })
      .then((res) => {
        if (cancelled) return;
        const root = document.documentElement;
        // 200 = an image is stored; 204 = none (the probe uses 204 rather than
        // 404 so a user without a background doesn't log a failed request on
        // every page load). Both are `ok`, so test the status, not res.ok.
        if (res.status === 200) {
          root.style.setProperty("--bg-image", 'url("/api/user/background-image")');
          root.style.setProperty("--bg-image-size", "cover");
          root.style.setProperty("--bg-image-position", "center");
          root.style.setProperty("--bg-image-repeat", "no-repeat");
        } else {
          for (const v of ["--bg-image", "--bg-image-size", "--bg-image-position", "--bg-image-repeat"]) {
            root.style.removeProperty(v);
          }
          // No upload -> the stored wallpaper preset owns the surface. It is
          // re-applied here so a reload never needs the settings page.
          const stored = readStoredPreset();
          if (stored) root.dataset.bg = stored;
        }
      })
      .catch(() => {
        /* offline: keep whatever is already applied */
      });
    return () => {
      cancelled = true;
    };
  }, [user]);

  // The status strip titles itself from the route.
  const route = location.pathname.replace(/\/+$/, "");
  const pageTitle = useMemo(
    () => NAV.find((item) => item.to === route)?.label ?? "Project Crescent",
    [route]
  );

  if (loading) {
    return <div className="boot-screen">Loading Project Crescent…</div>;
  }
  if (!user) {
    return <Navigate to="/login" replace />;
  }

  // Poor man's middle truncation: keep the local prefix, elide the rest, keep
  // the domain readable — always exactly one line. Clicking is a no-op.
  const emailAt = user.email.lastIndexOf("@");
  const emailDomain = emailAt >= 0 ? user.email.slice(emailAt) : "";
  const emailLocal = emailAt >= 0 ? user.email.slice(0, emailAt) : user.email;
  const truncatedEmail =
    emailLocal.length > 12 ? `${emailLocal.slice(0, 1)}…${emailDomain}` : user.email;

  return (    <div className={`dashboard fc-shell${railed ? " fc-shell--rail" : ""}`}>
      <aside className="sidebar fc-sidebar" style={compact ? { display: "none" } : undefined}>
        <div className="fc-brand">
          <span className="fc-brand-mark" aria-hidden="true">
            <BrandMark size={28} />
          </span>
          <span className="fc-brand-text">
            <b>Project Crescent</b>
            <span>Console</span>
          </span>
        </div>

        <nav className="fc-nav" aria-label="Sections">
          {NAV.map((item) => (
            <Fragment key={item.to}>
              {item.to === "/vault" && <div className="fc-nav-sep" role="presentation" />}
              <NavLink
                to={item.to}
                title={item.label}
                aria-label={item.label}
                className={({ isActive }) => `fc-nav-link${isActive ? " active" : ""}`}
              >
                <span className="fc-nav-glyph" aria-hidden="true">
                  {item.icon}
                </span>
                <span className="fc-nav-label">{item.label}</span>
              </NavLink>
            </Fragment>
          ))}
        </nav>

        <div className="fc-agents">
          <div className="fc-agents-title">Agent status</div>
          <div className="fc-agents-list">
            {agents.length === 0 && (
              <div className="fc-agent-row">
                <span className="fc-agent-dot idle" aria-hidden="true" />
                <span className="fc-agent-name">No agents registered</span>
              </div>
            )}
            {agents.map((agent) => (
              <div key={agent.id} className="fc-agent-row" title="Active">
                <span className="fc-agent-dot" aria-hidden="true" />
                <span className="fc-agent-name">{agent.name}</span>
                <span className="fc-agent-status">Active</span>
              </div>
            ))}
          </div>
        </div>

        <div className="fc-sidebar-footer">
          <span
            className="fc-user-email"
            title={user.email}
            onClick={(e) => e.preventDefault()}
          >
            {truncatedEmail}
          </span>
        </div>
      </aside>

      <header className="fc-topbar">
        <span className="fc-topbar-mark" aria-hidden="true">
          <BrandMark size={18} />
        </span>
        <span className="fc-topbar-title">{pageTitle}</span>
        <span className="fc-topbar-path">{route}</span>
        <div className="fc-topbar-meta">
          <span className="fc-topbar-leds" aria-hidden="true">
            {agents.length === 0 ? (
              <span className="fc-led idle" />
            ) : (
              agents.map((agent) => <span key={agent.id} className="fc-led" />)
            )}
          </span>
          <span className="fc-topbar-count">
            {agents.length} agent{agents.length === 1 ? "" : "s"}
          </span>
        </div>
      </header>

      <main className="main fc-main">
        {/* Keeps the app-layer `.shell .btn` overrides alive for the pages that
            are still bound to the old markup (kanban, agents, settings). */}
        <div className="shell" style={{ display: "block", height: "auto" }}>
          <Outlet />
        </div>
        <SwUpdateBadge />
      </main>

      <nav className="bottom-nav" aria-label="Sections">
        {NAV.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            aria-label={item.label}
            title={item.label}
            className={({ isActive }) => `bottom-nav-item${isActive ? " active" : ""}`}
          >
            <span className="bottom-nav-code" aria-hidden="true">{item.icon}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
