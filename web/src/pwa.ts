/**
 * Service-worker registration + update handling (multi-tab safe).
 *
 * vite-plugin-pwa is configured with `registerType: "prompt"` and
 * `injectRegister: null`, so this module owns registration.
 *
 * Why not `registerType: "autoUpdate"`: that sets skipWaiting + clientsClaim on
 * the generated worker and its register helper calls `window.location.reload()`
 * on every tab's `activated` event (see vite-plugin-pwa
 * dist/client/build/register.js). An update would silently reload tabs the user
 * is actively working in.
 *
 * Prompt mode + manual registration instead:
 *  - a new worker installs into the "waiting" state; each tab shows a badge;
 *  - clicking Reload posts SKIP_WAITING and reloads ONLY the tab that accepted;
 *  - other tabs are never reloaded — they pick the new worker up on their next
 *    navigation (the old controller keeps serving the loaded page until then).
 */

type Listener = (waiting: ServiceWorker | null) => void;

let waitingWorker: ServiceWorker | null = null;
const listeners = new Set<Listener>();
let started = false;

function publish(): void {
  for (const listener of [...listeners]) listener(waitingWorker);
}

function setWaiting(worker: ServiceWorker | null): void {
  if (waitingWorker === worker) return;
  waitingWorker = worker;
  publish();
}

/** Subscribe to "an update is waiting" changes. Returns an unsubscribe fn. */
export function subscribeToSwUpdate(listener: Listener): () => void {
  listeners.add(listener);
  listener(waitingWorker);
  return () => {
    listeners.delete(listener);
  };
}

/** Accept the waiting update. Only the calling tab reloads. */
export function applySwUpdate(): void {
  const worker = waitingWorker;
  if (!worker) return;
  if (worker.state === "redundant") {
    setWaiting(null);
    return;
  }
  if (worker.state === "activated") {
    window.location.reload();
    return;
  }

  const onStateChange = () => {
    if (worker.state === "activated") {
      worker.removeEventListener("statechange", onStateChange);
      window.location.reload();
    } else if (worker.state === "redundant") {
      worker.removeEventListener("statechange", onStateChange);
      setWaiting(null);
    }
  };
  worker.addEventListener("statechange", onStateChange);
  worker.postMessage({ type: "SKIP_WAITING" });
}

async function register(): Promise<void> {
  try {
    const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });

    const watchInstalling = () => {
      const installing = registration.installing;
      if (!installing) return;
      installing.addEventListener("statechange", () => {
        if (installing.state === "installed") {
          // No controller means this is the first install: nothing to prompt.
          if (navigator.serviceWorker.controller) setWaiting(installing);
        } else if (installing.state === "redundant" && waitingWorker === installing) {
          setWaiting(null);
        }
      });
    };

    registration.addEventListener("updatefound", watchInstalling);
    if (registration.waiting && navigator.serviceWorker.controller) {
      setWaiting(registration.waiting);
    }
    watchInstalling();

    const checkForUpdate = () => {
      registration.update().catch(() => undefined);
    };
    window.setInterval(checkForUpdate, 60 * 60 * 1000);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") checkForUpdate();
    });
  } catch (err) {
    console.warn("[crescent] service worker registration failed", err);
  }
}

export function initServiceWorker(): void {
  if (started || !("serviceWorker" in navigator)) return;
  started = true;
  // No /sw.js is served in dev (vite-plugin-pwa devOptions are disabled).
  if (!import.meta.env.PROD) return;
  void register();
}
