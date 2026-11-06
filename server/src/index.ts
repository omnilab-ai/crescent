import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import type { AppEnv } from "./lib/types.js";
import { authRoutes } from "./routes/auth.js";
import { agentAdminRoutes } from "./routes/agents.js";
import { userKanbanRoutes, agentKanbanRoutes } from "./routes/kanban.js";
import { eventRoutes, agentEventRoutes } from "./routes/events.js";
import { cockpitRoutes } from "./routes/cockpit.js";
import { jumpRoutes } from "./routes/jump.js";
import { activityRoutes } from "./routes/activity.js";
import { backgroundRoutes } from "./routes/background.js";
import { userPrefsRoutes } from "./routes/prefs.js";
import { pageRoutes, agentPageRoutes } from "./routes/pages.js";
import { pageAttachmentRoutes } from "./routes/pageAttachments.js";
import { agentPageAttachmentRoutes } from "./routes/agentPageAttachments.js";
import { cardAttachmentRoutes, agentCardAttachmentRoutes } from "./routes/cardAttachments.js";
import { vaultRoutes, agentVaultRoutes } from "./routes/vault.js";
import { memoRoutes } from "./routes/memos.js";
import { cardExtrasRoutes, agentCardCommentRoutes, agentCardLinkRoutes } from "./routes/card_extras.js";
import { messageRoutes } from "./routes/messages.js";
import { notificationRoutes } from "./routes/notifications.js";
import { agentNotifyRoutes } from "./routes/agentNotify.js";
import { userLinkRoutes, agentLinkRoutes, backfillPageCardLinks, cleanupOrphanLinks } from "./routes/links.js";
import { recurringRoutes } from "./routes/recurring.js";
import { friendRoutes } from "./routes/friends.js";
import { ensurePersonalSpacesForAllUsers } from "./lib/spaces.js";
import { archiveExpiredCards, ARCHIVE_SWEEP_INTERVAL_MS } from "./lib/archiveSweep.js";
import {
  materialiseDueRecurringTasks,
  RECURRING_SWEEP_INTERVAL_MS,
} from "./lib/recurringSweep.js";
import { migrateRecurringCards } from "./lib/recurringMigration.js";
import { backfillCardLinkedEvents } from "./lib/cardEvents.js";

export const app = new Hono<AppEnv>();

app.use(
  "*",
  cors({
    origin: [config.webOrigin, "http://localhost:5180", "http://127.0.0.1:5180"],
    credentials: true,
  })
);

app.get("/health", (c) =>
  c.json({ ok: true, name: "crescent", time: new Date().toISOString() })
);

// Human routes: full access (single user == admin).
app.route("/api/user", authRoutes);
app.route("/api/user", agentAdminRoutes);
app.route("/api/user", userKanbanRoutes);
app.route("/api/user", eventRoutes);
app.route("/api/user", cockpitRoutes);
// ⌘K "jump to…" — titles across cards, events, pages and agents.
app.route("/api/user", jumpRoutes);
app.route("/api/user", activityRoutes);
app.route("/api/user", backgroundRoutes);
// Generic per-account prefs (jsonb bag; PATCH shallow-merges the keys it gets).
app.route("/api/user", userPrefsRoutes);
app.route("/api/user", pageRoutes);
// Workspace documents (user-session only; cards stay links-only).
app.route("/api/user", pageAttachmentRoutes);
app.route("/api/user", vaultRoutes);
app.route("/api/user", memoRoutes);
app.route("/api/user", cardExtrasRoutes);
// Card file attachments (images, PDFs, the docs document types). The paths are
// /api/cards/:cardId/attachments and /api/card-attachments/:id/file, kept
// distinct from the docs attachment routes mounted under /api/user.
app.route("/api/user", cardAttachmentRoutes);
app.route("/api/user", messageRoutes);
// Comms feed: the Messages pop-up reads this now. Stored notifications (friend
// requests/accepts, agent keys) merged at read time with cards due today or
// tomorrow and events starting in the next 48h — no cron, no derived rows.
app.route("/api/user", notificationRoutes);
app.route("/api/user", userLinkRoutes);
// Recurring task templates (the series object) and the manual materialiser
// trigger. The 60s sweep below is the normal creation path; these routes never
// create a card themselves.
app.route("/api/user", recurringRoutes);
// Friends + personal spaces: requests/accept/decline/remove, and the container
// every board, event and page is filed under.
app.route("/api/user", friendRoutes);

// Agent routes: bearer token + per-section scopes. Never expose users or tokens.
// Each mount carries its own guard: kanban -> "kanban", calendar -> events,
// docs -> pages, vault -> tag-granted credentials (read only).
// Links are polymorphic, so agentLinkRoutes resolves the section per endpoint
// (card -> kanban, page -> docs, event -> calendar) inside each handler.
app.route("/api/agent", agentKanbanRoutes);
app.route("/api/agent", agentEventRoutes);
app.route("/api/agent", agentPageRoutes);
// Docs attachments for agents: list/file need the docs read scope, upload the
// docs write scope. Same storage + allowlist as the user routes above.
app.route("/api/agent", agentPageAttachmentRoutes);
app.route("/api/agent", agentVaultRoutes);
app.route("/api/agent", agentLinkRoutes);
// Card link pills (GET/POST /cards/:cardId/links, DELETE /card-links/:linkId),
// kanban-scoped like every other card write; mounted after the kanban routes
// so their /cards/:cardId PATCH/DELETE keep winning for the bare card path.
app.route("/api/agent", agentCardLinkRoutes);
// Threaded card comments: the agent reads the owner's instructions, questions
// and approvals off the thread and posts its own questions / progress reports
// back into it (kanban scope). Mounted with the other card-extras routes.
app.route("/api/agent", agentCardCommentRoutes);
// Card file attachments for agents: same three (plus delete) endpoints, guarded
// by the kanban scope — read for list/file, write for upload/delete.
app.route("/api/agent", agentCardAttachmentRoutes);
// Comms: an agent with the `comms` scope can push a notification into its
// OWNER's feed (POST) and read that feed back (GET). Same table and column
// shape as the human feed in routes/notifications.ts, so the Comms pop-up
// renders an agent row with no frontend change; links are in-app paths only.
app.route("/api/agent", agentNotifyRoutes);


// Single-port mode: serve the built SPA from Hono so the tunnel only needs one
// origin. API and health routes above always win; everything else is a static
// file or the index.html SPA fallback. Path resolved from this module, not cwd.
const here = path.dirname(fileURLToPath(import.meta.url));
const webDist = path.resolve(here, "..", "..", "web", "dist");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
};

async function readIfFile(file: string): Promise<Buffer | null> {
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile()) return null;
    return await fs.readFile(file);
  } catch {
    return null;
  }
}

app.get("*", async (c) => {
  const pathname = decodeURIComponent(new URL(c.req.url).pathname);

  // Unknown API paths stay JSON 404s; only the SPA gets an HTML fallback.
  if (pathname.startsWith("/api/") || pathname === "/health") {
    return c.json(
      { error: "not_found", message: `No route for ${c.req.method} ${pathname}` },
      404
    );
  }

  const candidate = path.resolve(webDist, "." + pathname);
  const insideDist = candidate === webDist || candidate.startsWith(webDist + path.sep);
  if (insideDist) {
    const bytes = await readIfFile(candidate);
    if (bytes) {
      const ext = path.extname(candidate).toLowerCase();
      return new Response(bytes, {
        headers: {
          "Content-Type": MIME[ext] ?? "application/octet-stream",
          "Cache-Control": ext === ".html" ? "no-cache" : "public, max-age=3600",
        },
      });
    }
  }

  const indexHtml = await readIfFile(path.join(webDist, "index.html"));
  if (indexHtml) {
    return new Response(indexHtml, {
      headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" },
    });
  }

  return c.json(
    { error: "not_found", message: "Web build not found. Run npm run build in web/." },
    404
  );
});

app.notFound((c) =>
  c.json({ error: "not_found", message: `No route for ${c.req.method} ${c.req.path}` }, 404)
);

app.onError((err, c) => {
  console.error("[crescent] unhandled error:", err);
  return c.json(
    { error: "internal_error", message: "Something went wrong on the server." },
    500
  );
});

/**
 * Boot-sweep failures used to be logged as `err.message` only — and for a
 * DrizzleQueryError that message is just the SQL plus its params, so the real
 * Postgres complaint (the part that tells you *why*) never reached the log.
 * Prefer the `cause` (the PostgresError) and keep the failing SQL behind it.
 */
function describeSweepError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = (err as { cause?: unknown }).cause;
  if (cause instanceof Error) return `${cause.message} | ${err.message}`;
  return err.message;
}

if (config.nodeEnv !== "test") {
  // Personal spaces are structural: every user needs one before any board,
  // event or page can be filed under it. Idempotent, never fatal.
  void ensurePersonalSpacesForAllUsers()
    .then((created) => {
      if (created > 0) {
        console.log(`[crescent] created ${created} personal space(s)`);
      }
    })
    .catch((err: unknown) => {
      console.error(
        "[crescent] personal space sweep failed:",
        describeSweepError(err)
      );
    });

  // One-off data backfill (idempotent): card_links rows that point at a
  // workspace page become real card<->page links, so the page side sees the
  // tasks that reference it. Never fatal, never destructive.
  void backfillPageCardLinks()
    .then((inserted) => {
      console.log(`[crescent] links backfill: ok (${inserted} row(s) migrated)`);
    })
    .catch((err: unknown) => {
      console.error(
        "[crescent] links backfill failed:",
        describeSweepError(err)
      );
    });

  // One-off data backfill (idempotent): cards already carrying a remind_at /
  // due_date before hard-linked events existed get exactly one linked
  // reminder/deadline row. Guarded by the (card_id, kind) lookup, so every
  // later boot is a no-op. Never fatal, never destructive.
  void backfillCardLinkedEvents()
    .then((created) => {
      if (created > 0) {
        console.log(`[crescent] linked ${created} card reminder/deadline event(s)`);
      }
    })
    .catch((err: unknown) => {
      console.error(
        "[crescent] card event backfill failed:",
        describeSweepError(err)
      );
    });

  // The polymorphic links endpoints carry no foreign keys, so a delete path
  // that forgot its cleanup (or raw SQL) leaves rows pointing at nothing.
  // Every reader filters those out anyway; this sweep is the broom. Never
  // fatal.
  void cleanupOrphanLinks()
    .then((swept) => {
      console.log(`[crescent] links orphan sweep: ok (${swept} row(s) removed)`);
    })
    .catch((err: unknown) => {
      console.error(
        "[crescent] links orphan sweep failed:",
        describeSweepError(err)
      );
    });

  // One-off data migration (idempotent): legacy cards that carried their own
  // repeat rule become the first occurrence of a real recurring_tasks template.
  // The card keeps its id, title and column and only gains recurring_id /
  // occurrence_at. Single transaction, guarded by recurring_id IS NULL, so a
  // second boot is a no-op. Never fatal, never destructive.
  void migrateRecurringCards()
    .then((migrated) => {
      if (migrated > 0) {
        console.log(`[crescent] migrated ${migrated} recurring card(s) to templates`);
      }
    })
    .catch((err: unknown) => {
      console.error(
        "[crescent] recurring card migration failed:",
        describeSweepError(err)
      );
    });

  // Recurring templates: this is what actually creates an occurrence card, at
  // its scheduled instant, never on page load and never from the editor.
  // Every 60 seconds plus once at boot so a restart does not leave a due
  // occurrence waiting. Idempotent and race-safe by the unique index +
  // FOR UPDATE SKIP LOCKED (see lib/recurringSweep.ts).
  const runRecurringSweep = () => {
    void materialiseDueRecurringTasks()
      .then((created) => {
        if (created > 0) {
          console.log(`[crescent] recurring sweep: ${created} card(s) created`);
        }
      })
      .catch((err: unknown) => {
        console.error(
          "[crescent] recurring sweep failed:",
          describeSweepError(err)
        );
      });
  };
  runRecurringSweep();
  setInterval(runRecurringSweep, RECURRING_SWEEP_INTERVAL_MS);

  // Terminal states carry an archive timer; this interval is what actually
  // removes a card from the board when its timer runs out. ARCHIVE ONLY — the
  // hard-delete of long-archived rows is a separate job on purpose, so the two
  // cannot double-fire (see lib/archiveSweep.ts). Hourly, plus once at boot so
  // a restart does not leave a stale board up for another hour.
  const runArchiveSweep = () => {
    void archiveExpiredCards()
      .then((archived) => {
        console.log(`[crescent] archive sweep: ok (${archived} card(s) archived)`);
      })
      .catch((err: unknown) => {
        console.error(
          "[crescent] archive sweep failed:",
          describeSweepError(err)
        );
      });
  };
  runArchiveSweep();
  setInterval(runArchiveSweep, ARCHIVE_SWEEP_INTERVAL_MS);

  serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
    console.log(`[crescent] server listening on http://${config.host}:${info.port}`);
  });
}
