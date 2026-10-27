import { useEffect, useState, type FormEvent } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { BrandMark } from "../components/BrandMark";
import { MoonDisc } from "../components/MoonDisc";
import { useAuth } from "../hooks/useAuth";
import { moonIllumination, moonName, moonPhase } from "../lib/moon";

const SLOGANS = [
  "Calibrating compass",
  "Engaging hyperdrive",
  "Initiating launch",
  "Charging thrusters",
  "Aligning orbit",
  "Mapping galaxies",
  "Plotting trajectory",
  "Scanning sectors",
  "Probing atmosphere",
  "Tracing cosmos",
  "Warming warp core",
  "Bending spacetime",
  "Rerouting power",
  "Bypassing gravity",
  "Establishing signal",
];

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

function usePrefersReducedMotion(): boolean {
  return useMediaQuery("(prefers-reduced-motion: reduce)");
}

/**
 * Types one slogan character by character, holds it, deletes it and moves on
 * to the next one. With reduced motion the current slogan is shown as-is.
 */
function TypingSlogan() {
  const [index, setIndex] = useState(0);
  const [text, setText] = useState("");
  const reduced = usePrefersReducedMotion();

  useEffect(() => {
    const slogan = SLOGANS[index];

    if (reduced) {
      setText(slogan);
      return;
    }

    let cancelled = false;
    let timer = 0;
    let pos = 0;
    let erasing = false;

    const step = () => {
      if (cancelled) return;
      if (!erasing) {
        if (pos < slogan.length) {
          const char = slogan[pos];
          pos += 1;
          setText(slogan.slice(0, pos));
          timer = window.setTimeout(step, char === " " ? 60 : 18);
          return;
        }
        timer = window.setTimeout(() => {
          erasing = true;
          step();
        }, 1600);
        return;
      }
      if (pos > 0) {
        pos -= 1;
        setText(slogan.slice(0, pos));
        timer = window.setTimeout(step, 9);
        return;
      }
      timer = window.setTimeout(() => {
        if (cancelled) return;
        setIndex((i) => (i + 1) % SLOGANS.length);
      }, 300);
    };

    setText("");
    timer = window.setTimeout(step, 18);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [index, reduced]);

  return <div className="login-slogan">{text}</div>;
}

function LoginStrip() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  const phase = moonPhase(now);
  const illumination = Math.round(moonIllumination(phase) * 100);
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const time = now.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const date = now.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });

  return (
    <div className="login-strip" aria-hidden>
      <div className="login-strip-moon">
        <MoonDisc phase={phase} />
        <div>
          <div className="login-strip-title">
            {moonName(phase)} · {illumination}%
          </div>
          <div className="login-strip-sub">{zone}</div>
        </div>
      </div>
      <TypingSlogan />
      <div>
        <div className="login-strip-time">{time}</div>
        <div className="login-strip-date">{date}</div>
      </div>
    </div>
  );
}

export function LoginPage() {
  const { user, loading, login, register } = useAuth();
  const location = useLocation();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!loading && user) {
    const dest = (location.state as { from?: string } | null)?.from ?? "/";
    return <Navigate to={dest} replace />;
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === "login") await login(email, password);
      else await register(email, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-page">
      <LoginStrip />
      <form className="login-card" onSubmit={onSubmit}>
        <div className="login-brand">
          <BrandMark size={40} className="login-mark" />
          <h1>Project Crescent</h1>
          <p className="muted">Agent Native Mission Control</p>
          <p className="login-kicker">Command deck</p>
        </div>
        {mode === "register" && (
          <p className="hint">
            First run: create the single admin account for this instance.
          </p>
        )}
        <label className="field">
          <span>Email</span>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            required
          />
        </label>
        <label className="field">
          <span>Password</span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            minLength={8}
            required
          />
        </label>
        {error && <p className="error-text">{error}</p>}
        <button className="btn btn-primary btn-block" type="submit" disabled={busy}>
          {busy ? "Working…" : mode === "login" ? "Log in" : "Create account"}
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-block"
          onClick={() => {
            setMode(mode === "login" ? "register" : "login");
            setError(null);
          }}
        >
          {mode === "login" ? "First run? Create the admin account" : "Already have an account? Log in"}
        </button>
      </form>
    </div>
  );
}
