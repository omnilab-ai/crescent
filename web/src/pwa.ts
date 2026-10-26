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
 *
 * On top of the manual badge, two automatic triggers apply a waiting update
 * when doing so cannot interrupt anyone. Without them a long-lived tab keeps
 * executing yesterday's bundle for hours (a shipped fix looks broken to anyone
 * who never clicks the badge).
 *
 *   1. HIDDEN — when the document is hidden the user cannot be interrupted, so
 *      the waiting worker is activated (and the reload happens off-screen).
 *   2. IDLE 10 MIN — no keydown / pointerdown / wheel / input for 10 minutes
 *      means the user is reading or away, not actively working; apply then.
 *   3. BOOT / FOREGROUND — the moment the app is opened (or returns to the
 *      foreground) an update check runs, and a worker already waiting is applied
 *      immediately: a reload at open time cannot interrupt anyone. This is what
 *      stops a device from opening onto yesterday's bundle.
 *
 * Both triggers defer the reload if the tab becomes visible/active again before
 * the new worker finishes activating, and neither may fire while an input,
 * textarea, select or contenteditable element has focus or within 60s of the
 * last keystroke.
 */

type Listener = (waiting: ServiceWorker | null) => void;

/** Longest gap between user input that still counts as "idle". */
const IDLE_MS = 10 * 60 * 1000;
/** Quiet period after the last keystroke before an idle apply is allowed. */
const TYPING_QUIET_MS = 60 * 1000;
/** How often the idle trigger re-checks the clock/focus state. */
const IDLE_POLL_MS = 30 * 1000;
/** Bail-out for a SKIP_WAITING handshake that never completes. */
const APPLY_TIMEOUT_MS = 15 * 1000;

/** Events that count as "the user is here". */
const ACTIVITY_EVENTS = ["keydown", "pointerdown", "wheel", "input"] as const;

let waitingWorker: ServiceWorker | null = null;
const listeners = new Set<Listener>();
let started = false;

let lastActivityAt = Date.now();
let lastTypedAt = 0;
let idleTimerId: number | null = null;

/** True while a SKIP_WAITING handshake is in flight — blocks double-application. */
let applyInFlight = false;
/** The worker we already applied; blocks re-applying until a NEW one waits. */
let appliedWorker: ServiceWorker | null = null;
/** Set when activation finished but the reload was postponed (tab visible/active). */
let reloadDeferred = false;

function publish(): void {
  for (const listener of [...listeners]) listener(waitingWorker);
}

function setWaiting(worker: ServiceWorker | null): void {
  if (waitingWorker === worker) return;
  waitingWorker = worker;
  // Only poll for idleness while there is something to apply.
  if (worker) startIdleWatch();
  else stopIdleWatch();
  publish();
  // A worker that starts waiting while the tab is already in the background
  // (e.g. an hourly update check in an unfocused tab) gets applied right away:
  // no visibilitychange will ever arrive to trigger it otherwise.
  if (worker && document.visibilityState === "hidden") onDocumentHidden();
}

/** True when focus sits in a field the user could be in the middle of filling. */
function isEditableFocused(): boolean {
  const el = document.activeElement;
  if (!el) return false;
  if (el instanceof HTMLElement && el.isContentEditable) return true;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT";
}

/** Idle = 10 min without activity, >60s since the last keystroke, no field focused. */
function isIdleSafe(): boolean {
  const now = Date.now();
  if (now - lastActivityAt < IDLE_MS) return false;
  if (now - lastTypedAt < TYPING_QUIET_MS) return false;
  return !isEditableFocused();
}

/** Safe to drop the page = nobody is looking at it, or the user is idle.
 *  Recent typing always blocks; a hidden tab skips the focus test (the caret
 *  stays in a backgrounded field, which would otherwise block updates forever). */
function isSafeToReload(): boolean {
  if (Date.now() - lastTypedAt < TYPING_QUIET_MS) return false;
  return document.visibilityState === "hidden" || isIdleSafe();
}

function reloadNow(): void {
  reloadDeferred = false;
  window.location.reload();
}

function clearApplied(worker: ServiceWorker): void {
  if (appliedWorker === worker) appliedWorker = null;
}

/**
 * Activate `worker` (SKIP_WAITING) and reload this tab once it activates.
 * `deferIfUnsafe` is set by the automatic triggers: if the tab is visible and
 * in use when activation lands, the reload waits for the next hidden/idle
 * moment instead of yanking the page out from under the user.
 */
function beginApply(worker: ServiceWorker, deferIfUnsafe: boolean): void {
  if (applyInFlight || appliedWorker === worker) return;
  applyInFlight = true;
  appliedWorker = worker;

  let guardTimer: number | null = null;
  const clearGuard = () => {
    worker.removeEventListener("statechange", onStateChange);
    if (guardTimer !== null) window.clearTimeout(guardTimer);
    guardTimer = null;
  };

  const onStateChange = () => {
    if (worker.state === "activated") {
      clearGuard();
      applyInFlight = false;
      if (!deferIfUnsafe || isSafeToReload()) reloadNow();
      else reloadDeferred = true;
    } else if (worker.state === "redundant") {
      // Worker never took over: clean up and let a future one be applied.
      clearGuard();
      applyInFlight = false;
      clearApplied(worker);
      reloadDeferred = false;
      setWaiting(null);
    }
  };

  worker.addEventListener("statechange", onStateChange);
  worker.postMessage({ type: "SKIP_WAITING" });
  // If the worker never answers (message lost, bad worker build), release the
  // in-flight guard so the badge can retry. `appliedWorker` stays set so the
  // automatic triggers do not hammer the same worker every poll.
  guardTimer = window.setTimeout(() => {
    guardTimer = null;
    if (worker.state !== "activated") applyInFlight = false;
  }, APPLY_TIMEOUT_MS);
}

function startIdleWatch(): void {
  if (idleTimerId !== null) return;
  idleTimerId = window.setInterval(idleTick, IDLE_POLL_MS);
}

function stopIdleWatch(): void {
  if (idleTimerId === null) return;
  window.clearInterval(idleTimerId);
  idleTimerId = null;
}

function noteActivity(event: Event): void {
  const now = Date.now();
  lastActivityAt = now;
  if (event.type === "input") lastTypedAt = now;
}

/** Trigger 2: apply while the user has been idle for IDLE_MS. */
function idleTick(): void {
  if (reloadDeferred) {
    if (isSafeToReload()) reloadNow();
    return;
  }
  const worker = waitingWorker;
  if (!worker) {
    stopIdleWatch();
    return;
  }
  if (applyInFlight || appliedWorker === worker) return;
  if (isIdleSafe()) beginApply(worker, true);
}

/** Trigger 1: the document went hidden — nobody can be interrupted. */
function onDocumentHidden(): void {
  if (reloadDeferred) {
    // An activation already landed; the reload was only waiting for this moment.
    reloadNow();
    return;
  }
  const worker = waitingWorker;
  if (!worker) return;
  if (applyInFlight || appliedWorker === worker) return;
  beginApply(worker, true);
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
  if (applyInFlight) return;
  if (worker.state === "redundant") {
    setWaiting(null);
    return;
  }
  if (worker.state === "activated") {
    // Already activated by an automatic trigger: reload on the user's word,
    // even if a deferred automatic reload is still pending.
    reloadNow();
    return;
  }
  // Explicit user action: reload as soon as the new worker activates. Drop any
  // earlier automatic attempt for this worker so a stuck handshake can retry.
  if (appliedWorker === worker) appliedWorker = null;
  beginApply(worker, false);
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

    // Capture phase so a handler that calls stopPropagation cannot hide the
    // fact that the user is still here from the idle trigger.
    for (const event of ACTIVITY_EVENTS) {
      window.addEventListener(event, noteActivity, { passive: true, capture: true });
    }

    const checkForUpdate = () => {
      registration.update().catch(() => undefined);
    };

    /* Boot / foreground: check, then take a worker that is already waiting.
       Passing deferIfUnsafe=false means the tab reloads as soon as the new
       worker activates — safe here because the app has only just been opened
       or brought forward. */
    const bootApply = () => {
      registration
        .update()
        .catch(() => undefined)
        .then(() => {
          const next = registration.waiting;
          if (!next || !navigator.serviceWorker.controller) return;
          if (applyInFlight || appliedWorker === next) return;
          beginApply(next, false);
        });
    };

    window.setInterval(checkForUpdate, 15 * 60 * 1000);
    window.addEventListener("focus", checkForUpdate);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        checkForUpdate();
        bootApply();
      } else {
        onDocumentHidden();
      }
    });
    bootApply();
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
