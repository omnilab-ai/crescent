import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { NavLink, Navigate, Outlet, useLocation, useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { BrandMark } from "../components/BrandMark";
import { JumpPalette } from "../components/JumpPalette";
import { SwUpdateBadge } from "../components/SwUpdateBadge";
import { BG_PRESET_KEYS, BG_PRESET_STORAGE } from "../components/CabinBackground";
import { useAuth } from "../hooks/useAuth";
import { useI18n } from "../i18n";
import { displayNameOf, initialsOf } from "../lib/user";

import type { Agent } from "../types";
import "../shell.css";

export { BrandMark };

const AGENTS_REFRESH_MS = 60_000;

/* Inputs that never raise a keyboard: focusing them must not hide the bottom
   nav, so they are excluded from the "user is typing" signal below. */
const NON_TEXT_INPUT_TYPES = new Set([
  "checkbox",
  "radio",
  "button",
  "submit",
  "reset",
  "range",
  "color",
  "file",
]);

/* True for the controls that open the on-screen keyboard (or otherwise accept
   text): a textarea, a non-button-ish input, or a contentEditable element. */
function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLInputElement) return !NON_TEXT_INPUT_TYPES.has(target.type);
  return false;
}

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

export type NavId =
  | "cockpit"
  | "board"
  | "chronology"
  | "workspace"
  | "vault"
  | "agents"
  | "people"
  | "settings";

type NavEntry = {
  to: string;
  /* Full label — sidebar row, aria-label, tooltip, topbar title. */
  labelKey: string;
  /* Bottom-nav caption. Only the four bar destinations carry one (every
     translation is validated to <= 8 characters so it fits one phone cell);
     everything else falls back to the full label. */
  shortKey?: string;
  /* Mono kicker printed beside the page title in the 56px topbar. */
  kickerKey: string;
  /* ⌘/Ctrl + digit shortcut, shown as a chip in the sidebar row. */
  shortcut?: string;
  icon: JSX.Element;
};

/* `icon` is the glyph the sidebar shows — the only mark left when the sidebar
   collapses into the icon rail. */
const NAV: Record<NavId, NavEntry> = {
  cockpit: {
    to: "/cockpit",
    labelKey: "nav.cockpit",
    shortKey: "nav.short.cockpit",
    kickerKey: "nav.kicker.cockpit",
    shortcut: "⌘1",
    /* command grid: four panes, the shape of the cockpit itself */
    icon: (
      <svg {...ICON}>
        <rect x="3" y="3" width="7.5" height="7.5" rx="2" />
        <rect x="13.5" y="3" width="7.5" height="7.5" rx="2" />
        <rect x="3" y="13.5" width="7.5" height="7.5" rx="2" />
        <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="2" />
      </svg>
    ),
  },
  board: {
    to: "/kanban",
    labelKey: "nav.board",
    shortKey: "nav.short.board",
    kickerKey: "nav.kicker.board",
    shortcut: "⌘2",
    /* board: three lanes of different heights */
    icon: (
      <svg {...ICON}>
        <rect x="3" y="4" width="5.5" height="16" rx="1.6" />
        <rect x="9.25" y="4" width="5.5" height="11" rx="1.6" />
        <rect x="15.5" y="4" width="5.5" height="14" rx="1.6" />
      </svg>
    ),
  },
  chronology: {
    to: "/chronology",
    labelKey: "nav.chronology",
    shortKey: "nav.short.chronology",
    kickerKey: "nav.kicker.chronology",
    shortcut: "⌘3",
    /* calendar: a month frame with its two binder tabs */
    icon: (
      <svg {...ICON}>
        <rect x="3" y="5" width="18" height="16" rx="2.4" />
        <path d="M3 10h18M8 3v4M16 3v4" />
      </svg>
    ),
  },
  workspace: {
    to: "/docs",
    labelKey: "nav.workspace",
    shortKey: "nav.short.workspace",
    kickerKey: "nav.kicker.workspace",
    shortcut: "⌘4",
    /* workspace: a sheet with a folded corner */
    icon: (
      <svg {...ICON}>
        <path d="M4 4h10l6 6v10H4z" />
        <path d="M14 4v6h6" />
      </svg>
    ),
  },
  vault: {
    to: "/vault",
    labelKey: "nav.vault",
    shortKey: "nav.short.vault",
    kickerKey: "nav.kicker.vault",
    /* vault: a padlock */
    icon: (
      <svg {...ICON}>
        <rect x="4" y="10" width="16" height="10" rx="2.2" />
        <path d="M8 10V7.5a4 4 0 0 1 8 0V10" />
      </svg>
    ),
  },
  agents: {
    to: "/agents",
    labelKey: "nav.agents",
    kickerKey: "nav.kicker.agents",
    /* agents: a core with radial spokes */
    icon: (
      <svg {...ICON}>
        <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1" />
        <circle cx="12" cy="12" r="3.4" />
      </svg>
    ),
  },
  people: {
    to: "/friends",
    labelKey: "nav.people",
    kickerKey: "nav.kicker.people",
    /* people: two figures, the nearer one filled at the shoulder */
    icon: (
      <svg {...ICON}>
        <circle cx="9.5" cy="8.6" r="2.9" />
        <path d="M4.4 19.4c0-2.7 2.3-4.6 5.1-4.6s5.1 1.9 5.1 4.6" />
        <path d="M15.9 6.3a2.7 2.7 0 0 1 0 5.2" />
        <path d="M17.2 15.2c1.6.6 2.6 2.1 2.6 4.2" />
      </svg>
    ),
  },
  settings: {
    to: "/settings",
    labelKey: "nav.settings",
    kickerKey: "nav.kicker.settings",
    /* settings: two slider rails with an offset knob each */
    icon: (
      <svg {...ICON}>
        <path d="M4 8.6h9M17.4 8.6H20M4 15.4h2.5M11.1 15.4H20" />
        <circle cx="15.2" cy="8.6" r="2.1" />
        <circle cx="8.8" cy="15.4" r="2.1" />
      </svg>
    ),
  },
};

/* One navigation model, three presentations. The sidebar and the phone bar are
   different cuts of the same catalogue, so a destination can never exist in one
   and be missing from the other:

     sidebar primary    Cockpit ⌘1, Mission board ⌘2, Calendar ⌘3, Workstation ⌘4,
                        then Vault — above the rule, directly under Workstation
     sidebar secondary  Agents, Settings (only these two fall below the rule)
     bottom bar         Cockpit, Board, Chrono, Station
     drawer (phones)    Vault, Agents, People, Settings

   The phone bar deliberately stops at four: everything beyond the daily
   destinations lives in the top-left drawer. People keeps a home in that
   drawer only — the approved shell lists nothing between Agents and Settings. */
const SIDEBAR_PRIMARY: NavId[] = ["cockpit", "board", "chronology", "workspace", "vault"];
const SIDEBAR_SECONDARY: NavId[] = ["agents", "settings"];
const BOTTOM_BAR: NavId[] = ["cockpit", "board", "chronology", "workspace"];
const DRAWER: NavId[] = ["vault", "agents", "people", "settings"];

/* The route catalogue used to resolve the topbar title: every destination the
   shell knows, including the ones without a sidebar row (People), so a page
   that is only reachable by URL or the drawer still names itself. */
const ALL_NAV: NavId[] = [
  "cockpit",
  "board",
  "chronology",
  "workspace",
  "vault",
  "agents",
  "people",
  "settings",
];

/* ⌘1…4 belong to the four modules; Vault carries no digit, so the shortcut
   list is derived from the entries that actually print a chip. */
const SHORTCUT_NAV: NavId[] = SIDEBAR_PRIMARY.filter((id) => Boolean(NAV[id].shortcut));

/* /calendar stays a working alias of the chronology page; the topbar title has
   to resolve both to the one label. */
const ROUTE_ALIAS: Record<string, string> = { "/calendar": "/chronology" };

/* Below 900px the sidebar collapses into the icon rail. */
const STACK_QUERY = "(max-width: 900px)";
/* Below 760px the fixed bottom nav replaces the sidebar entirely. */
const COMPACT_QUERY = "(max-width: 760px)";

/* Tab order inside the drawer: the first/last real controls, so Tab and
   Shift+Tab cycle inside the panel instead of walking out into the page. */
const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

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
   The Project Crescent mark lives in ../components/BrandMark (a rounded night
   tile carrying the crescent glyph, re-exported above for older callers) — the
   same drawing the favicon and the PWA icons are generated from.
   ------------------------------------------------------------------------- */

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
  const { t } = useI18n();
  const { user, loading } = useAuth();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [jumpOpen, setJumpOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const jumpButtonRef = useRef<HTMLButtonElement | null>(null);
  const location = useLocation();
  const navigate = useNavigate();
  const railed = useMediaQuery(STACK_QUERY);
  const compact = useMediaQuery(COMPACT_QUERY);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const load = () => {
      api<{ agents: Agent[] }>("/api/user/agents")
        .then((res) => {
          // Revoked keys stay in the list: the rail names each key's own state
          // (ACTIVE / REVOKED), so the filtering happens in the render, not here.
          if (!cancelled) setAgents(res.agents);
        })
        .catch(() => {
          if (!cancelled) setAgents([]);
        });
    };
    load();
    const interval = setInterval(load, AGENTS_REFRESH_MS);
    // An agents mutation on the Agents page fires this so the rail's per-key
    // words and the active count update immediately rather than on the next tick.
    window.addEventListener("crescent:agents-changed", load);
    return () => {
      cancelled = true;
      clearInterval(interval);
      window.removeEventListener("crescent:agents-changed", load);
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

  // Mobile: while a text field has focus the on-screen keyboard covers the
  // fixed .bottom-nav, so flag the body and let CSS stand the nav down. The
  // flag is on <body> (not the shell subtree) because the focused field can
  // live in a portal, e.g. a dialog rendered outside the shell.
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      if (isTextEntry(event.target)) document.body.dataset.typing = "1";
    };
    const onFocusOut = (event: FocusEvent) => {
      if (isTextEntry(event.target)) delete document.body.dataset.typing;
    };
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      delete document.body.dataset.typing;
    };
  }, []);

  /* The drawer closes itself on every route change: the tapped row is a link,
     so leaving the panel open would hide the page it just navigated to. */
  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  /* Widening past 760px hands navigation back to the sidebar, so an open drawer
     would only be a stranded overlay over the desktop layout. */
  useEffect(() => {
    if (!compact) setMenuOpen(false);
  }, [compact]);

  /* Deck shortcuts: ⌘/Ctrl+1…4 jump to the four daily destinations, ⌘K (or
     Ctrl+K on Windows/Linux) raises the jump palette. Bound on window so they
     work from any page; a page's own handler still runs first. */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey)) return;
      if (event.key.toLowerCase() === "k") {
        event.preventDefault();
        setJumpOpen((open) => !open);
        return;
      }
      const digit = Number(event.key);
      if (digit >= 1 && digit <= SHORTCUT_NAV.length) {
        event.preventDefault();
        navigate(NAV[SHORTCUT_NAV[digit - 1]].to);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate]);

  const closeJump = useCallback(() => {
    setJumpOpen(false);
    // Focus returns to the field that opened the palette.
    requestAnimationFrame(() => jumpButtonRef.current?.focus());
  }, []);

  const closeMenu = useCallback(() => {
    setMenuOpen(false);
    // Focus goes back to the control that opened the panel (a11y: the drawer
    // is a dialog, so dismissing it must not drop focus onto <body>).
    requestAnimationFrame(() => menuButtonRef.current?.focus());
  }, []);

  /* While the drawer is open: lock the page behind it, move focus inside, and
     let ESC dismiss it. Restores the previous body overflow on close so the
     lock never leaks onto the page. */
  useEffect(() => {
    if (!menuOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const node = drawerRef.current;
    const first = node?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? node)?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setMenuOpen(false);
        requestAnimationFrame(() => menuButtonRef.current?.focus());
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [menuOpen]);

  // Keep Tab inside the drawer while it is modal.
  const trapFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") return;
    const node = drawerRef.current;
    if (!node) return;
    const items = Array.from(node.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  // The status strip titles itself from the route.
  const route = location.pathname.replace(/\/+$/, "");
  const titleRoute = ROUTE_ALIAS[route] ?? route;
  const navHit = useMemo(
    () => ALL_NAV.map((id) => NAV[id]).find((item) => item.to === titleRoute),
    [titleRoute]
  );
  const pageTitle = useMemo(() => {
    // Unrouted / nested paths fall back to the product name, which stays
    // untranslated (it is a brand).
    return navHit ? t(navHit.labelKey) : "Project Crescent";
  }, [navHit, t]);
  // The mono kicker beside the title: the section's own register (COMMAND DECK
  // on the cockpit, MISSION BOARD on the board…), falling back to the product
  // kicker on an unrouted path.
  const pageKicker = navHit ? t(navHit.kickerKey) : t("nav.brandKicker");

  /* Only live keys light the topbar LEDs and feed the count chip — the rail
     below still lists revoked keys so their own state stays visible. */
  const activeAgents = useMemo(() => agents.filter((a) => a.active), [agents]);

  // The footer role line pairs who you are with the zone the deck is running in
  // — the same zone the hero clock prints. Read it above the loading/redirect
  // guards so the hook order never changes between renders.
  const zone = useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    } catch {
      return "UTC";
    }
  }, []);

  if (loading) {
    return <div className="boot-screen">{t("common.loading")}</div>;
  }
  if (!user) {
    return <Navigate to="/login" replace />;
  }

  // Sidebar identity: the display name ("Carson Yeung") plus a two-letter mark.
  // The email stays the login identifier and rides on the title tooltip.
  const identityName = displayNameOf(user);
  const identityInitials = initialsOf(identityName);

  /* One row renderer, shared by the sidebar (twice: primary + secondary) and
     the drawer, so a destination's label/glyph can never drift between them. */
  const navRow = (id: NavId, variant: "sidebar" | "drawer") => {
    const item = NAV[id];
    const label = t(item.labelKey);
    return (
      <NavLink
        key={id}
        to={item.to}
        title={label}
        aria-label={label}
        className={({ isActive }) =>
          `${variant === "drawer" ? "fc-drawer-link" : "fc-nav-link"}${isActive ? " active" : ""}`
        }
      >
        <span className={variant === "drawer" ? "fc-drawer-glyph" : "fc-nav-glyph"} aria-hidden="true">
          {item.icon}
        </span>
        <span className={variant === "drawer" ? "fc-drawer-label" : "fc-nav-label"}>{label}</span>
        {variant === "sidebar" && item.shortcut && (
          <kbd className="fc-nav-k" aria-hidden="true">
            {item.shortcut}
          </kbd>
        )}
      </NavLink>
    );
  };

  return (
    <div className={`dashboard fc-shell${railed ? " fc-shell--rail" : ""}`}>
      <aside className="sidebar fc-sidebar" style={compact ? { display: "none" } : undefined}>
        <div className="fc-brand">
          <BrandMark size={26} />
          <span className="fc-brand-text">
            <b>Crescent</b>
            <span>{t("nav.brandKicker")}</span>
          </span>
        </div>

        <nav className="fc-nav" aria-label={t("nav.sections")}>
          {/* primary: the four daily destinations, each with its ⌘ digit */}
          {SIDEBAR_PRIMARY.map((id) => navRow(id, "sidebar"))}
          <div className="fc-nav-sep" role="presentation" />
          {/* secondary: account-scoped destinations, behind the rule */}
          {SIDEBAR_SECONDARY.map((id) => navRow(id, "sidebar"))}
        </nav>

        <div className="fc-sidebar-footer" title={user.email}>
          {/* The deck's own health line. It reads "Systems nominal" while at
              least one agent key is live, and says so plainly when none is —
              the crew *list* now lives in the Cockpit's Telemetry widget, so
              the rail only carries the verdict. */}
          <div className={`fc-sys${activeAgents.length > 0 ? "" : " is-down"}`}>
            <span className="fc-sys-dot" aria-hidden="true" />
            {activeAgents.length > 0 ? t("nav.systemsNominal") : t("nav.systemsDegraded")}
          </div>
          <div className="fc-me">
            <span className="fc-user-avatar" aria-hidden="true">
              {identityInitials}
            </span>
            <span className="fc-me-text">
              <span className="fc-me-name" title={user.email}>
                {identityName}
              </span>
              <span className="fc-me-role">
                {t("nav.owner")} · {zone}
              </span>
            </span>
          </div>
        </div>
      </aside>

      <header className="fc-topbar">
        {/* Phones only (CSS-hidden above 760px): the drawer entry point. It sits
            first in the strip so the thumb reaches it from either edge. */}
        <button
          ref={menuButtonRef}
          type="button"
          className="fc-menu-btn"
          aria-label={t("nav.menu")}
          aria-expanded={menuOpen}
          aria-controls="fc-nav-drawer"
          title={t("nav.menu")}
          onClick={() => (menuOpen ? closeMenu() : setMenuOpen(true))}
        >
          <span className="fc-menu-glyph" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
        </button>
        {/* Phones carry the mark in the strip (the sidebar is gone there). */}
        <span className="fc-topbar-mark-wrap">
          <BrandMark size={22} />
        </span>
        <div className="fc-topbar-head">
          <span className="fc-topbar-title">{pageTitle}</span>
          <span className="fc-topbar-kicker">{pageKicker}</span>
        </div>

        {/* The ⌘K jump field. It is a button, not an input: typing happens in
            the palette, so focus (and Escape) behave in one place only. */}
        <button
          ref={jumpButtonRef}
          type="button"
          className="fc-jump"
          aria-label={t("nav.jumpAria")}
          aria-haspopup="dialog"
          aria-expanded={jumpOpen}
          title={t("nav.jumpAria")}
          onClick={() => setJumpOpen(true)}
        >
          <svg
            width="13"
            height="13"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="m16.5 16.5 4 4" strokeLinecap="round" />
          </svg>
          <span className="fc-jump-text">{t("nav.jump")}</span>
          <kbd className="fc-jump-kbd">⌘K</kbd>
        </button>

        <div className="fc-topbar-meta">
          <span className="fc-topbar-leds" aria-hidden="true">
            {activeAgents.length === 0 ? (
              <span className="fc-led idle" />
            ) : (
              activeAgents.map((agent) => <span key={agent.id} className="fc-led" />)
            )}
          </span>
          <span className="fc-topbar-count">
            {/* Singular/plural are separate keys: {{count}} interpolation with
                no ICU keeps every catalogue a flat string table. */}
            {activeAgents.length === 1
              ? t("nav.liveCountOne")
              : t("nav.liveCount", { count: activeAgents.length })}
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

      {/* Phones only: five cells, the centre one (Cockpit) raised and filled. */}
      <nav className="bottom-nav" aria-label={t("nav.sections")}>
        {BOTTOM_BAR.map((id) => {
          const item = NAV[id];
          const label = t(item.labelKey);
          const core = id === "cockpit";
          return (
            <NavLink
              key={id}
              to={item.to}
              aria-label={label}
              title={label}
              className={({ isActive }) =>
                `bottom-nav-item${core ? " bottom-nav-item--core" : ""}${isActive ? " active" : ""}`
              }
            >
              {core ? (
                <span className="bottom-nav-core" aria-hidden="true">
                  {item.icon}
                </span>
              ) : (
                <span className="bottom-nav-code" aria-hidden="true">
                  {item.icon}
                </span>
              )}
              <span className="bottom-nav-lab">{t(item.shortKey ?? item.labelKey)}</span>
            </NavLink>
          );
        })}
      </nav>

      {/* ⌘K palette: a launcher over the whole shell, so it lives here rather
          than inside any page. */}
      <JumpPalette open={jumpOpen} onClose={closeJump} />

      {/* The drawer exists in the DOM at all widths (it transitions, and a
          display:none toggle cannot animate); CSS only reveals it ≤760px. */}
      <div
        className={`fc-scrim${menuOpen ? " is-open" : ""}`}
        onClick={closeMenu}
        aria-hidden="true"
      />
      <div
        id="fc-nav-drawer"
        ref={drawerRef}
        className={`fc-drawer${menuOpen ? " is-open" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={t("nav.sections")}
        aria-hidden={!menuOpen}
        tabIndex={-1}
        onKeyDown={trapFocus}
      >
        <div className="fc-drawer-head">
          <span className="fc-drawer-kicker">{t("nav.menu")}</span>
          <button
            type="button"
            className="fc-drawer-close"
            aria-label={t("nav.closeMenu")}
            title={t("nav.closeMenu")}
            onClick={closeMenu}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>

        <nav className="fc-drawer-nav" aria-label={t("nav.sections")}>
          {DRAWER.map((id) => navRow(id, "drawer"))}
        </nav>

        <div className="fc-drawer-user" title={user.email}>
          <span className="fc-user-avatar" aria-hidden="true">
            {identityInitials}
          </span>
          <span className="fc-drawer-user-text">
            <span className="fc-drawer-user-name">{identityName}</span>
            <span className="fc-drawer-user-email">{user.email}</span>
          </span>
        </div>
      </div>
    </div>
  );
}
