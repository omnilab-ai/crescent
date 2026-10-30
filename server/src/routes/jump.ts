import { Hono } from "hono";
import { and, desc, eq, ilike, isNull, notInArray, or, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import { agents, cards, events, pages } from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import { loadClosedStatusKeys, loadStatusesByBoard } from "../lib/statuses.js";
import type { AppEnv } from "../lib/types.js";

/**
 * "Jump to…" — the ⌘K field in the Command Deck topbar.
 *
 * One cheap query per kind over the user's own rows, merged and capped, so the
 * palette opens with a single round-trip and no index of its own:
 *
 *   card   -> /kanban?card=<id>     (the board's link handler opens the peek)
 *   event  -> /calendar?event=<id>  (the calendar's link handler opens the day)
 *   page   -> /docs?page=<id>       (Workspace deep link)
 *   agent  -> /agents
 *
 * Titles only — the palette is a launcher, not a search engine, and a 2-char
 * floor keeps it from matching half the workspace on every keystroke.
 */

const MIN_TERM = 2;
const PER_KIND = 5;
const MAX_RESULTS = 12;

export type JumpKind = "card" | "event" | "page" | "agent";

export type JumpResult = {
  kind: JumpKind;
  id: string;
  title: string;
  /** Raw, machine-ish detail the client formats: a column key, an ISO stamp. */
  meta: string | null;
  /** Card hits only: the owning board's OWN state row for `meta` — its label
   *  and colour, resolved here so the palette never guesses from a key table. */
  metaLabel?: string | null;
  metaColor?: string | null;
  /** Where the row goes. */
  route: string;
};

/** Escape LIKE wildcards so a literal "%" searches for a percent sign. */
function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

export const jumpRoutes = new Hono<AppEnv>();
jumpRoutes.use("*", requireUserSession);

jumpRoutes.get("/jump", async (c) => {
  const term = (c.req.query("q") ?? "").trim();
  if (term.length < MIN_TERM) {
    return c.json({ query: term, results: [] as JumpResult[] });
  }
  const pattern = likePattern(term);
  // Finished work is not a jump target: closed states come from board_statuses
  // (the Terminal switch + the completion state), not from a hardcoded lane.
  const closedKeys = await loadClosedStatusKeys();
  const openCard = closedKeys.length
    ? and(notInArray(cards.column, closedKeys), isNull(cards.archivedAt))
    : isNull(cards.archivedAt);

  const [cardRows, eventRows, pageRows, agentRows] = await Promise.all([
    db
      .select({
        id: cards.id,
        title: cards.title,
        column: cards.column,
        boardId: cards.boardId,
        dueDate: cards.dueDate,
      })
      .from(cards)
      .where(and(openCard, ilike(cards.title, pattern)))
      .orderBy(desc(cards.updatedAt))
      .limit(PER_KIND),
    db
      .select({ id: events.id, title: events.title, startsAt: events.startsAt })
      .from(events)
      .where(or(ilike(events.title, pattern), ilike(sql`coalesce(${events.notes}, '')`, pattern)))
      .orderBy(desc(events.startsAt))
      .limit(PER_KIND),
    db
      .select({ id: pages.id, title: pages.title, updatedAt: pages.updatedAt })
      .from(pages)
      .where(ilike(pages.title, pattern))
      .orderBy(desc(pages.updatedAt))
      .limit(PER_KIND),
    db
      .select({ id: agents.id, name: agents.name, active: agents.active })
      .from(agents)
      .where(and(eq(agents.active, true), ilike(agents.name, pattern)))
      .orderBy(agents.name)
      .limit(PER_KIND),
  ]);

  /* A card's pill must speak the board's own state — same source the cockpit
     queue reads. One extra query, only when cards actually matched. */
  const statesByBoard = cardRows.length ? await loadStatusesByBoard() : null;

  const results: JumpResult[] = [
    ...cardRows.map((row) => {
      const state = statesByBoard
        ?.get(row.boardId)
        ?.find((status) => status.key === row.column);
      return {
        kind: "card" as const,
        id: row.id,
        title: row.title,
        meta: row.column,
        metaLabel: state?.label ?? null,
        metaColor: state?.color ?? null,
        route: `/kanban?card=${row.id}`,
      };
    }),
    ...eventRows.map((row) => ({
      kind: "event" as const,
      id: row.id,
      title: row.title,
      meta: row.startsAt.toISOString(),
      route: `/calendar?event=${row.id}`,
    })),
    ...pageRows.map((row) => ({
      kind: "page" as const,
      id: row.id,
      title: row.title,
      meta: row.updatedAt.toISOString(),
      route: `/docs?page=${row.id}`,
    })),
    ...agentRows.map((row) => ({
      kind: "agent" as const,
      id: row.id,
      title: row.name,
      meta: null,
      route: "/agents",
    })),
  ].slice(0, MAX_RESULTS);

  return c.json({ query: term, results });
});
