import { Hono } from "hono";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/index.js";
import { userPrefs, type UserPrefs } from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import type { AppEnv } from "../lib/types.js";

const here = path.dirname(fileURLToPath(import.meta.url));
// server/src/routes -> server/data/uploads (outside src so dev restarts never touch it)
const uploadsDir = path.resolve(here, "..", "..", "data", "uploads");

const MAX_BYTES = 6 * 1024 * 1024;
const PUBLIC_URL = "/api/user/background-image";

const EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
};

const DATA_URL = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/;

const bodySchema = z.object({
  dataUrl: z.string().min(1).max(12 * 1024 * 1024),
});

async function savePrefs(userId: string, patch: UserPrefs): Promise<void> {
  await db
    .insert(userPrefs)
    .values({ userId, prefs: patch })
    .onConflictDoUpdate({
      target: userPrefs.userId,
      set: {
        prefs: sql`${userPrefs.prefs} || ${JSON.stringify(patch)}::jsonb`,
        updatedAt: new Date(),
      },
    });
}

async function findUpload(userId: string): Promise<{ file: string; ext: string } | null> {
  try {
    const names = await fs.readdir(uploadsDir);
    const prefix = `bg-${userId}.`;
    const file = names.find((n) => n.startsWith(prefix));
    if (!file) return null;
    const ext = file.slice(prefix.length);
    return { file: path.join(uploadsDir, file), ext };
  } catch {
    return null;
  }
}

export const backgroundRoutes = new Hono<AppEnv>();
backgroundRoutes.use("*", requireUserSession);

backgroundRoutes.get("/background-image", async (c) => {
  const user = c.get("user");
  const found = await findUpload(user.id);
  // The shell probes with HEAD at boot to ask "is there a background?" without
  // downloading it. HEAD is routed here (Hono matches it against GET), so it has
  // to be answered here: 204 when nothing is stored, 200 when something is.
  // A 404 would make the browser log a failed request on every page load for
  // every user with no upload — noise that buries real console errors in QA.
  if (c.req.method === "HEAD") {
    if (!found) return c.body(null, 204);
    const stat = await fs.stat(found.file).catch(() => null);
    if (!stat) return c.body(null, 204);
    return c.body(null, 200, {
      "Content-Type": MIME_BY_EXT[found.ext] ?? "application/octet-stream",
      "Content-Length": String(stat.size),
      "Cache-Control": "no-store",
    });
  }
  if (!found) {
    return c.json(
      { error: "not_found", message: "No cabin background has been uploaded." },
      404
    );
  }
  try {
    const bytes = await fs.readFile(found.file);
    return new Response(bytes, {
      headers: {
        "Content-Type": MIME_BY_EXT[found.ext] ?? "application/octet-stream",
        "Cache-Control": "no-store",
        "Content-Length": String(bytes.byteLength),
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return c.json(
      { error: "not_found", message: "Cabin background file is missing." },
      404
    );
  }
});

backgroundRoutes.post("/background-image", async (c) => {
  const user = c.get("user");
  const raw = await c.req.json().catch(() => null);
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      { error: "invalid_body", message: "Send JSON { dataUrl } with a base64 image." },
      400
    );
  }

  const match = DATA_URL.exec(parsed.data.dataUrl);
  if (!match) {
    return c.json(
      { error: "invalid_image", message: "Use a PNG, JPEG or WebP data URL." },
      400
    );
  }

  const mime = match[1];
  const bytes = Buffer.from(match[2], "base64");
  if (bytes.byteLength === 0) {
    return c.json({ error: "invalid_image", message: "Image is empty." }, 400);
  }
  if (bytes.byteLength > MAX_BYTES) {
    return c.json(
      { error: "image_too_large", message: "Image is larger than 6 MB." },
      413
    );
  }

  const ext = EXT_BY_MIME[mime];
  await fs.mkdir(uploadsDir, { recursive: true });

  // One image per user: drop the previous file whatever its extension was.
  const previous = await findUpload(user.id);
  if (previous) await fs.rm(previous.file, { force: true });

  const target = path.join(uploadsDir, `bg-${user.id}.${ext}`);
  await fs.writeFile(target, bytes);

  await savePrefs(user.id, { backgroundImage: PUBLIC_URL });
  return c.json({ url: PUBLIC_URL });
});

backgroundRoutes.delete("/background-image", async (c) => {
  const user = c.get("user");
  const previous = await findUpload(user.id);
  if (previous) await fs.rm(previous.file, { force: true });
  await savePrefs(user.id, { backgroundImage: null });
  return c.json({ url: null });
});
