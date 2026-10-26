/**
 * Notification writer.
 *
 * Every stored row in the Comms feed is written through `notify()` so there is
 * one place that knows the column set, the kind allowlist and the failure rule.
 * Time-based nudges (a card due today, an event in the next 48h) never come
 * through here: those are derived at read time in routes/notifications.ts.
 *
 * Failure policy: `notify()` NEVER rejects. A notification is a side effect of
 * someone else's real action (creating a key, accepting a friend), so a failed
 * write is logged and swallowed rather than turning a successful action into a
 * 500. Callers may await it — awaiting only guarantees the row is committed
 * before the response, it never adds an error path.
 */
import { db } from "../db/index.js";
import { notifications, type NotificationKind } from "../db/schema.js";

export type NotifyEntry = {
  /** Recipient. Required: a notification always belongs to one user's feed. */
  userId: string;
  kind: NotificationKind;
  title: string;
  body?: string | null;
  /** In-app path to open on click ("/agents", "/kanban", "/calendar"). */
  link?: string | null;
  /** Who caused it, when that is a person (rendered as `actorName`). */
  actorId?: string | null;
};

export async function notify(entry: NotifyEntry): Promise<void> {
  try {
    await db.insert(notifications).values({
      userId: entry.userId,
      kind: entry.kind,
      // Titles are rendered verbatim in a narrow pop-up row; keep them one line.
      title: entry.title.replace(/\s+/g, " ").trim().slice(0, 200),
      body: entry.body ?? null,
      link: entry.link ?? null,
      actorId: entry.actorId ?? null,
    });
  } catch (err) {
    console.error(
      "[crescent] notification write failed:",
      err instanceof Error ? err.message : err
    );
  }
}
