import { db } from "../db/index.js";
import { activityLog, type ActivityAction, type ActivitySection } from "../db/schema.js";

export type ActivityEntry = {
  actorType: "user" | "agent";
  userId?: string | null;
  agentId?: string | null;
  section: ActivitySection;
  action: ActivityAction;
  detail?: string | null;
};

/**
 * Fire-and-forget activity write.
 *
 * Callers never await this: a failed/slow audit write must not delay or fail the
 * user-facing response. Failures are logged to the console only.
 */
export function logActivity(entry: ActivityEntry): void {
  void db
    .insert(activityLog)
    .values({
      actorType: entry.actorType,
      userId: entry.userId ?? null,
      agentId: entry.agentId ?? null,
      section: entry.section,
      action: entry.action,
      detail: entry.detail ?? null,
    })
    .then(() => undefined)
    .catch((err: unknown) => {
      console.error(
        "[crescent] activity log write failed:",
        err instanceof Error ? err.message : err
      );
    });
}

/**
 * Verb behind an agent API call, used as the `detail` verb for `api_call` rows.
 * Method -> action, with path-aware refinement (PUT/PATCH on .../move is a move).
 */
export function detectedVerb(method: string, path: string): string {
  switch (method.toUpperCase()) {
    case "GET":
      return "read";
    case "POST":
      return "create";
    case "DELETE":
      return "delete";
    case "PUT":
    case "PATCH":
      return /\/move\/?$/.test(path) ? "move" : "update";
    default:
      return "call";
  }
}
