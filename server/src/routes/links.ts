import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";
import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { db } from "../db/index.js";
import {
  agents,
  cards,
  events,
  links,
  pages,
  scopes,
  LINK_TYPES,
  type ActivitySection,
  type LinkType,
  type Section,
} from "../db/schema.js";
import { requireUserSession } from "../middleware/session.js";
import { sha256Hex } from "../lib/crypto.js";
import { logActivity } from "../lib/activity.js";
import type { AppEnv } from "../lib/types.js";

// ---------------------------------------------------------------------------
// Polymorphic links: one symmetric row per relationship between two records.
//
//   card  <-> page     "this task belongs to that doc"
//   card  <-> event    "this task is for that meeting"
//   page  <-> event
//   card  <-> card / page <-> page / event <-> event also allowed
//
// Both ends read the same row, so the relationship is bidirectional without a
// second write. Endpoints are stored normalised (A sorts before B by
// type then id) and the table's unique index + check constraint keep the pair
// unique in both directions and make self-links impossible.
// ---------------------------------------------------------------------------

/** Which scope section owns each endpoint kind. */
const SECTION_FOR: Record<LinkType, Section> = {
  card: "kanban",
  page: "docs",
  event: "calendar",
};

/**
 * THE deep-link contract. Every href this API emits is composed here and
 * nowhere else, because a path the SPA does not serve is a dead link:
 *
 *   card  ->  /kanban?card=<uuid>              web/src/pages/KanbanPage.tsx
 *   page  ->  /docs?page=<uuid>                web/src/pages/WorkspacePage.tsx
 *                                              (the workspace is mounted at /docs)
 *   event ->  /calendar?date=<YYYY-MM-DD>&event=<uuid>
 *                                              web/src/pages/CalendarPage.tsx
 *
 * The event day is mandatory: the calendar needs it to frame the month, and a
 * recurring series is one row whose occurrences live in many months. Each
 * client page owns the other half of the contract — it reads these params on
 * first load, on every later param change, and degrades quietly when an id no
 * longer resolves.
 */
type DeepLinkTarget =
  | { type: "card"; id: string }
  | { type: "page"; id: string }
  | { type: "event"; id: string; day: string };

function deepLink(target: DeepLinkTarget): string {
  const id = encodeURIComponent(target.id);
  switch (target.type) {
    case "card":
      return `/kanban?card=${id}`;
    case "page":
      return `/docs?page=${id}`;
    case "event":
      return `/calendar?date=${encodeURIComponent(target.day)}&event=${id}`;
  }
}

/**
 * "2026-10-24" — the event's own start day, in the same local calendar the
 * client uses to bucket days (`web/src/lib/recurrence.ts` dateKey). NOT
 * `toISOString().slice(0, 10)`: that is the UTC day, so a 23:00 local event
 * came out as the following/previous day and the calendar opened the wrong
 * date.
 */
function localDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function columnLabel(column: string): string {
  return column ? column.charAt(0).toUpperCase() + column.slice(1) : column;
}

/** "Oct 24, 14:00" (UTC, matching the rest of the calendar code). */
function shortDateTime(date: Date): string {
  const hh = String(date.getUTCHours()).padStart(2, "0");
  const mm = String(date.getUTCMinutes()).padStart(2, "0");
  return `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}, ${hh}:${mm}`;
}

const uuidSchema = z.string().uuid();
const typeSchema = z.enum(LINK_TYPES);

const createLinkSchema = z.object({
  type: typeSchema,
  id: uuidSchema,
  targetType: typeSchema,
  targetId: uuidSchema,
  /** Optional note about the relationship ("context for", "blocks", …). */
  label: z.string().trim().min(1).max(120).nullable().optional(),
});

const endpointQuerySchema = z.object({
  type: typeSchema,
  id: uuidSchema,
});

/** A resolved endpoint of a link. */
type Endpoint = { type: LinkType; id: string };

type Pair = { aType: LinkType; aId: string; bType: LinkType; bId: string };

const endpointKey = (type: LinkType, id: string): string => `${type}:${id}`;

/**
 * Canonical storage order: (type, id) string comparison. Postgres stores uuids
 * lowercase, so ids are lowercased here too — otherwise a mixed-case input
 * could normalise the wrong way round and trip links_pair_order_chk.
 */
export function normalizePair(
  aType: LinkType,
  aId: string,
  bType: LinkType,
  bId: string
): Pair {
  const a = { type: aType, id: aId.trim().toLowerCase() };
  const b = { type: bType, id: bId.trim().toLowerCase() };
  const swap = a.type > b.type || (a.type === b.type && a.id > b.id);
  const first = swap ? b : a;
  const second = swap ? a : b;
  return { aType: first.type, aId: first.id, bType: second.type, bId: second.id };
}

/** Given one end of a row, the other end. */
export function otherEnd(row: typeof links.$inferSelect, type: LinkType, id: string): Endpoint {
  if (row.aType === type && row.aId === id) return { type: row.bType, id: row.bId };
  return { type: row.aType, id: row.aId };
}

/** Human term for an endpoint kind, used in activity detail. */
function pairDetail(
  verb: "linked" | "unlinked",
  type: LinkType,
  title: string,
  targetType: LinkType,
  targetTitle: string
): string {
  const joiner = verb === "linked" ? "to" : "from";
  return `${verb} ${type} "${title}" ${joiner} ${targetType} "${targetTitle}"`;
}

function publicLink(row: typeof links.$inferSelect) {
  return {
    id: row.id,
    aType: row.aType,
    aId: row.aId,
    bType: row.bType,
    bId: row.bId,
    label: row.label,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  };
}

// ---------------------------------------------------------------------------
// Data helpers shared with kanban.ts / pages.ts / events.ts. They live here so
// the cascade rules stay next to the table definition and the routes.
// ---------------------------------------------------------------------------

/**
 * Drop every link that references this record, from either side. Called in the
 * same request as the delete so no relationship outlives its endpoint.
 */
export async function deleteLinksFor(type: LinkType, id: string): Promise<number> {
  const removed = await db
    .delete(links)
    .where(
      or(
        and(eq(links.aType, type), eq(links.aId, id)),
        and(eq(links.bType, type), eq(links.bId, id))
      )
    )
    .returning({ id: links.id });
  return removed.length;
}

/**
 * Pages delete their whole subtree (parent_id cascades in Postgres), so links
 * to any descendant must go too — otherwise the FK-free polymorphic rows would
 * point at pages that no longer exist. The depth guard stops a (corrupt)
 * parent cycle from looping forever.
 */
export async function deleteLinksForPageTree(pageId: string): Promise<number> {
  const rows = (await db.execute(sql`
    with recursive tree as (
      select id, 0 as depth from pages where id = ${pageId}::uuid
      union all
      select p.id, t.depth + 1
        from pages p
        join tree t on p.parent_id = t.id
       where t.depth < 64
    )
    delete from links
     where (a_type = 'page' and a_id in (select id from tree))
        or (b_type = 'page' and b_id in (select id from tree))
    returning id
  `)) as unknown as { id: string }[];
  return rows.length;
}

/**
 * Recurring tasks: the spawned occurrence keeps the predecessor's context, so
 * the new card is linked to the same pages and events. Card<->card relations
 * are deliberately not cloned (a link to the previous card would be wrong on
 * the new one), which also means a predecessor->successor link can never be
 * created here.
 */
export async function inheritLinksOnSpawn(
  sourceCardId: string,
  spawnedCardId: string
): Promise<number> {
  const source = sourceCardId.trim().toLowerCase();
  const target = spawnedCardId.trim().toLowerCase();
  if (source === target) return 0;

  const rows = await db
    .select()
    .from(links)
    .where(
      or(
        and(eq(links.aType, "card"), eq(links.aId, source)),
        and(eq(links.bType, "card"), eq(links.bId, source))
      )
    );
  if (!rows.length) return 0;

  const values: (typeof links.$inferInsert)[] = [];
  for (const row of rows) {
    const other = otherEnd(row, "card", source);
    if (other.type === "card") continue;
    const pair = normalizePair("card", target, other.type, other.id);
    values.push({
      ...pair,
      label: row.label,
      createdBy: "system",
    });
  }
  if (!values.length) return 0;

  const created = await db
    .insert(links)
    .values(values)
    .onConflictDoNothing({
      target: [links.aType, links.aId, links.bType, links.bId],
    })
    .returning({ id: links.id });
  return created.length;
}

/**
 * Backfill: `card_links` rows that point at a workspace page (kind 'page', or
 * 'workspace' with a "page:<uuid>" href) become real card<->page links, so the
 * page side finally sees the tasks that reference it.
 *
 * A true migration, not a copy: the rows that were migrated are deleted right
 * after, so a page relation is stored exactly once, in the symmetric `links`
 * table. Idempotent (ON CONFLICT DO NOTHING + the delete only takes rows whose
 * links row now exists), and safe to run on every boot: the joins skip href
 * whose page is gone, and those un-migratable rows are left as the user's data.
 */
export async function backfillPageCardLinks(): Promise<number> {
  const rows = (await db.execute(sql`
    insert into links (a_type, a_id, b_type, b_id, label, created_by)
    select 'card', cl.card_id, 'page', p.id, cl.label, 'system'
      from card_links cl
      join cards c on c.id = cl.card_id
      join pages p on p.id::text = substring(cl.href, 6)
     where cl.kind in ('page', 'workspace')
       and cl.href ~* '^page:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    on conflict (a_type, a_id, b_type, b_id) do nothing
    returning id
  `)) as unknown as { id: string }[];

  // Remove the source rows for anything that now lives in `links`, so the two
  // stores never hold the same relation twice (the card peek would show it
  // twice, and a delete from one side would strand the other copy).
  // NOTE: `links.b_id` is uuid and `substring()` returns text, so the raw
  // comparison must cast — `uuid = text` has no operator in PG. The regex
  // above already proves the substring is a uuid (hex only, `~*` accepts upper
  // case too, and PG's uuid input does as well), so the cast cannot throw.
  await db.execute(sql`
    delete from card_links cl
     where cl.kind in ('page', 'workspace')
       and cl.href ~* '^page:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       and exists (
         select 1 from links l
          where l.a_type = 'card' and l.a_id = cl.card_id
            and l.b_type = 'page' and l.b_id = substring(cl.href, 6)::uuid
       )
  `);

  return rows.length;
}

/**
 * One-time-per-boot cleanup: the polymorphic endpoints carry no foreign keys,
 * so any delete path that forgets to clean up (or raw SQL run by hand) leaves a
 * row pointing at nothing. Every reader filters those out anyway — but a row
 * that resolves for nobody is dead weight, so sweep it once at boot.
 */
export async function cleanupOrphanLinks(): Promise<number> {
  // Every id column here is uuid (links.a_id/b_id and cards/pages/events.id),
  // so compare them directly: `text = uuid` has no operator in PG, which is
  // exactly what made the old `id::text = l.a_id` form fail on every boot.
  // uuid = uuid also keeps the PK lookup indexed, unlike casting both sides.
  const result = (await db.execute(sql`
    with orphaned as (
      select l.id from links l
       where (l.a_type = 'card'   and not exists (select 1 from cards   c where c.id = l.a_id))
          or (l.b_type = 'card'   and not exists (select 1 from cards   c where c.id = l.b_id))
          or (l.a_type = 'page'   and not exists (select 1 from pages   p where p.id = l.a_id))
          or (l.b_type = 'page'   and not exists (select 1 from pages   p where p.id = l.b_id))
          or (l.a_type = 'event'  and not exists (select 1 from events  e where e.id = l.a_id))
          or (l.b_type = 'event'  and not exists (select 1 from events  e where e.id = l.b_id))
      limit 1000
    ), gone as (
      delete from links where id in (select id from orphaned) returning id
    )
    select count(*)::int as n from gone
  `)) as unknown as { rows: { n: number }[] };
  const count = result?.rows?.[0]?.n ?? 0;
  if (count > 0) console.log(`[links] swept ${count} orphaned link row(s).`);
  return count;
}

// ---------------------------------------------------------------------------
// Route helpers
// ---------------------------------------------------------------------------

async function endpointExists(type: LinkType, id: string): Promise<boolean> {
  switch (type) {
    case "card": {
      const rows = await db.select({ id: cards.id }).from(cards).where(eq(cards.id, id));
      return rows.length > 0;
    }
    case "page": {
      const rows = await db.select({ id: pages.id }).from(pages).where(eq(pages.id, id));
      return rows.length > 0;
    }
    case "event": {
      const rows = await db.select({ id: events.id }).from(events).where(eq(events.id, id));
      return rows.length > 0;
    }
  }
}

const DAY_ABBREV = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/**
 * Chip meta, short enough for a 24px chip: a card shows its short id, an event
 * shows its start time in UTC — matching the rest of the calendar code — a page
 * needs nothing.
 */
function endpointMeta(type: LinkType, row: { id: string; startsAt?: Date; allDay?: boolean }): string | null {
  if (type === "card") return row.id.slice(0, 8);
  if (type === "event") {
    const d = row.startsAt!;
    const day = DAY_ABBREV[d.getUTCDay()];
    if (row.allDay) return `${day} all day`;
    const hh = String(d.getUTCHours()).padStart(2, "0");
    const mm = String(d.getUTCMinutes()).padStart(2, "0");
    return `${day} ${hh}:${mm}`;
  }
  return null;
}

export type EndpointInfo = { title: string; subtitle: string; href: string; meta: string | null };

/** Title + subtitle + meta + href for a set of endpoints, batched per kind. */
export async function loadEndpointInfo(endpoints: Endpoint[]): Promise<Map<string, EndpointInfo>> {
  const info = new Map<string, EndpointInfo>();
  const idsOf = (type: LinkType): string[] => [
    ...new Set(endpoints.filter((e) => e.type === type).map((e) => e.id)),
  ];

  const cardIds = idsOf("card");
  const pageIds = idsOf("page");
  const eventIds = idsOf("event");

  if (cardIds.length) {
    const found = await db
      .select({ id: cards.id, title: cards.title, column: cards.column, tags: cards.tags })
      .from(cards)
      .where(inArray(cards.id, cardIds));
    for (const card of found) {
      const tag = card.tags?.[0];
      const shortTag = tag ? ` · #${tag.slice(0, 24)}` : "";
      info.set(endpointKey("card", card.id), {
        title: card.title,
        // "Doing · #vault": where it sits plus its first tag.
        subtitle: `${columnLabel(card.column)}${shortTag}`,
        href: deepLink({ type: "card", id: card.id }),
        meta: endpointMeta("card", card),
      });
    }
  }

  if (pageIds.length) {
    // Workspaces are not a table: the "workspace" of a page is the root of its
    // tree, so the whole (small) page list is loaded to walk up to it.
    const all = await db
      .select({ id: pages.id, title: pages.title, parentId: pages.parentId })
      .from(pages);
    const byId = new Map(all.map((p) => [p.id, p] as const));
    for (const id of pageIds) {
      const page = byId.get(id);
      if (!page) continue;
      let root = page;
      for (let depth = 0; depth < 64; depth += 1) {
        const parent = root.parentId ? byId.get(root.parentId) : undefined;
        if (!parent) break;
        root = parent;
      }
      info.set(endpointKey("page", id), {
        title: page.title,
        subtitle: root.id === page.id ? "Workspace" : `in "${root.title}"`,
        href: deepLink({ type: "page", id }),
        meta: null,
      });
    }
  }

  if (eventIds.length) {
    const found = await db
      .select({
        id: events.id,
        title: events.title,
        startsAt: events.startsAt,
        allDay: events.allDay,
        repeat: events.repeat,
      })
      .from(events)
      .where(inArray(events.id, eventIds));
    for (const event of found) {
      // A recurring series is one row; its occurrences are virtual, so the
      // link hangs off the series and inherits to every occurrence.
      const subtitle =
        event.repeat !== "none"
          ? `Recurring · ${MONTHS[event.startsAt.getUTCMonth()]} ${event.startsAt.getUTCDate()}`
          : event.allDay
            ? `${MONTHS[event.startsAt.getUTCMonth()]} ${event.startsAt.getUTCDate()} · all day`
            : shortDateTime(event.startsAt);
      info.set(endpointKey("event", event.id), {
        title: event.title,
        subtitle,
        href: deepLink({ type: "event", id: event.id, day: localDay(event.startsAt) }),
        meta: endpointMeta("event", event),
      });
    }
  }

  return info;
}

/**
 * Hydrated relations for a batch of cards, for the board payload — one query
 * over the links table for every card at once, then one batched endpoint
 * lookup. READ-SIDE FILTER: a row whose other end no longer resolves (deleted
 * behind our back — the polymorphic endpoints carry no foreign keys) is
 * dropped entirely: no chip, no label, nothing broken on the board.
 */
export async function loadRelationsForCards(
  cardIds: string[]
): Promise<
  Map<string, { id: string; kind: "task" | "page" | "event"; label: string; meta: string | null; href: string }[]>
> {
  const out = new Map<
    string,
    { id: string; kind: "task" | "page" | "event"; label: string; meta: string | null; href: string }[]
  >();
  if (!cardIds.length) return out;

  const rows = await db
    .select()
    .from(links)
    .where(
      or(
        and(eq(links.aType, "card"), inArray(links.aId, cardIds)),
        and(eq(links.bType, "card"), inArray(links.bId, cardIds))
      )
    );
  if (!rows.length) return out;

  const info = await loadEndpointInfo(
    rows.map((row) => {
      // For each row find which end is NOT one of the requested cards.
      const aIsCard = row.aType === "card" && cardIds.includes(row.aId);
      return aIsCard ? { type: row.bType, id: row.bId } : { type: row.aType, id: row.aId };
    })
  );

  for (const row of rows) {
    const aIsCard = row.aType === "card" && cardIds.includes(row.aId);
    const cardId = aIsCard ? row.aId : row.bId;
    const other = aIsCard ? { type: row.bType, id: row.bId } : { type: row.aType, id: row.aId };
    const endpoint = info.get(endpointKey(other.type, other.id));
    if (!endpoint) continue; // target gone — the row dies with it, render nothing
    const kind = other.type === "card" ? "task" : other.type;
    const list = out.get(cardId) ?? [];
    list.push({ id: row.id, kind, label: endpoint.title, meta: endpoint.meta, href: endpoint.href });
    out.set(cardId, list);
  }
  return out;
}

/** Scope grants of an agent, keyed by section. Missing row == no access. */
async function loadGrants(
  agentId: string
): Promise<Map<Section, { canRead: boolean; canWrite: boolean }>> {
  const rows = await db.select().from(scopes).where(eq(scopes.agentId, agentId));
  const grants = new Map<Section, { canRead: boolean; canWrite: boolean }>();
  for (const row of rows) {
    grants.set(row.section, { canRead: row.canRead, canWrite: row.canWrite });
  }
  return grants;
}

function allowed(
  grants: Map<Section, { canRead: boolean; canWrite: boolean }>,
  section: Section,
  mode: "read" | "write"
): boolean {
  const grant = grants.get(section);
  if (!grant) return false;
  return mode === "write" ? grant.canWrite : grant.canRead || grant.canWrite;
}

/** 403 body shaped exactly like requireAgentScope's, for parity. */
function scopeDenied(
  c: Context<AppEnv>,
  section: Section,
  mode: "read" | "write",
  grants: Map<Section, { canRead: boolean; canWrite: boolean }>
) {
  const grant = grants.get(section);
  return c.json(
    {
      error: "missing_scope",
      message: `This agent is not allowed to ${mode} the "${section}" section.`,
      required: { section, mode },
      granted: {
        section,
        canRead: grant?.canRead ?? false,
        canWrite: grant?.canWrite ?? false,
      },
    },
    403
  );
}

/**
 * Bearer-token auth for the agent mounts. The section a links call touches
 * depends on the payload (card -> kanban, page -> docs, event -> calendar), so
 * the per-section scope check lives in each handler instead of a static
 * requireAgentScope mount. Same error bodies and last_seen_at touch as the
 * shared guard; the audit row is written once per call by logLinkCall with the
 * resolved endpoints in its detail.
 */
const agentLinkAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const header = c.req.header("Authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match) {
    return c.json(
      {
        error: "missing_bearer_token",
        message: "Provide the agent token as an Authorization: Bearer ***",
      },
      401
    );
  }
  const tokenHash = sha256Hex(match[1]);
  const [agent] = await db.select().from(agents).where(eq(agents.tokenHash, tokenHash));
  if (!agent) {
    return c.json({ error: "invalid_token", message: "Agent token is not recognized." }, 401);
  }
  if (!agent.active) {
    return c.json(
      { error: "agent_revoked", message: "This agent token has been revoked." },
      403
    );
  }
  await db.update(agents).set({ lastSeenAt: new Date() }).where(eq(agents.id, agent.id));
  c.set("agent", agent);
  await next();
};

export function linkRoutesFor(auth: "user" | "agent"): Hono<AppEnv> {
  const r = new Hono<AppEnv>();

  if (auth === "user") {
    r.use("*", requireUserSession);
  } else {
    r.use("*", agentLinkAuth);
  }

  /**
   * One activity row per write. Human writes log create/delete on the section
   * of the endpoint that initiated the call; agent writes log a single
   * api_call row (the guard for agent mounts does not log, so this is not a
   * double count) with the same human detail.
   */
  function logLinkCall(
    c: Context<AppEnv>,
    section: ActivitySection,
    action: "create" | "delete",
    detail: string
  ): void {
    if (auth === "agent") {
      const agent = c.get("agent");
      if (!agent) return;
      logActivity({
        actorType: "agent",
        agentId: agent.id,
        section,
        action: "api_call",
        detail,
      });
      return;
    }
    const user = c.get("user");
    if (!user) return;
    logActivity({ actorType: "user", userId: user.id, section, action, detail });
  }

  // --- list the relationships of one record ---------------------------------

  r.get("/links", async (c) => {
    const parsed = endpointQuerySchema.safeParse({
      type: c.req.query("type") ?? "",
      id: (c.req.query("id") ?? "").toLowerCase(),
    });
    if (!parsed.success) {
      return c.json(
        {
          error: "invalid_query",
          message: "type must be card|page|event and id must be a uuid.",
          issues: parsed.error.issues,
        },
        400
      );
    }
    const { type, id } = parsed.data;

    let readable: Set<Section> | null = null;
    if (auth === "agent") {
      const agent = c.get("agent")!;
      const grants = await loadGrants(agent.id);
      // Reading the record itself requires read on its own section.
      if (!allowed(grants, SECTION_FOR[type], "read")) {
        return scopeDenied(c, SECTION_FOR[type], "read", grants);
      }
      readable = new Set(
        [...grants.entries()]
          .filter(([, grant]) => grant.canRead || grant.canWrite)
          .map(([section]) => section)
      );
    }

    const rows = await db
      .select()
      .from(links)
      .where(
        or(
          and(eq(links.aType, type), eq(links.aId, id)),
          and(eq(links.bType, type), eq(links.bId, id))
        )
      )
      .orderBy(asc(links.createdAt), asc(links.id));
    if (!rows.length) return c.json({ items: [] });

    const others = rows.map((row) => otherEnd(row, type, id));
    const info = await loadEndpointInfo(others);

    const items = [] as {
      id: string;
      /** the chip shape the web renders — "card" is called "task" up there. */
      kind: "task" | "page" | "event";
      /** display label: the target's title, same as the board hydration. */
      label: string;
      meta: string | null;
      href: string;
      type: LinkType;
      targetId: string;
      title: string;
      subtitle: string;
      /** the optional human note about the relationship (was `label`). */
      note: string | null;
      createdAt: Date;
    }[];
    for (const row of rows) {
      const other = otherEnd(row, type, id);
      const endpoint = info.get(endpointKey(other.type, other.id));
      // Target row is gone (a cascade that has not run yet, or a manual SQL
      // delete): never surface a dangling link.
      if (!endpoint) continue;
      // Deny-by-default: an agent without docs scope must not learn a page
      // title through a link listing, so the whole row disappears.
      if (readable && !readable.has(SECTION_FOR[other.type])) continue;
      items.push({
        id: row.id,
        // The web renders "task" where the server says "card" — same mapping
        // the board hydration above uses, so every chip has the same shape.
        kind: other.type === "card" ? "task" : other.type,
        label: endpoint.title,
        meta: endpoint.meta,
        href: endpoint.href,
        type: other.type,
        targetId: other.id,
        title: endpoint.title,
        subtitle: endpoint.subtitle,
        note: row.label,
        createdAt: row.createdAt,
      });
    }
    return c.json({ items });
  });

  // Registered before any /links/:id route on purpose.
  r.get("/links/count", async (c) => {
    const parsed = endpointQuerySchema.safeParse({
      type: c.req.query("type") ?? "",
      id: (c.req.query("id") ?? "").toLowerCase(),
    });
    if (!parsed.success) {
      return c.json(
        { error: "invalid_query", message: "type must be card|page|event and id must be a uuid." },
        400
      );
    }
    const { type, id } = parsed.data;

    if (auth === "agent") {
      const agent = c.get("agent")!;
      const grants = await loadGrants(agent.id);
      if (!allowed(grants, SECTION_FOR[type], "read")) {
        return scopeDenied(c, SECTION_FOR[type], "read", grants);
      }
      // Counting requires resolving which endpoints are visible, so reuse the
      // listing logic rather than exposing a number that could include links
      // the agent may not see.
      const rows = await db
        .select()
        .from(links)
        .where(
          or(
            and(eq(links.aType, type), eq(links.aId, id)),
            and(eq(links.bType, type), eq(links.bId, id))
          )
        );
      const others = rows.map((row) => otherEnd(row, type, id));
      const count = others.filter((other) => allowed(grants, SECTION_FOR[other.type], "read"))
        .length;
      return c.json({ count });
    }

    const rows = await db
      .select({ id: links.id })
      .from(links)
      .where(
        or(
          and(eq(links.aType, type), eq(links.aId, id)),
          and(eq(links.bType, type), eq(links.bId, id))
        )
      );
    return c.json({ count: rows.length });
  });

  /**
   * Search one kind for the attach picker (shared by the card peek, the event
   * editor and the workstation rail). Registered before /links/:id like the
   * count route. Empty q returns the most recent records so the picker opens
   * with something to click.
   */
  r.get("/links/search", async (c) => {
    const kind = c.req.query("kind") ?? "";
    const q = (c.req.query("q") ?? "").trim();
    if (kind !== "card" && kind !== "page" && kind !== "event") {
      return c.json(
        { error: "invalid_query", message: "kind must be card|page|event." },
        400
      );
    }

    if (auth === "agent") {
      const agent = c.get("agent")!;
      const grants = await loadGrants(agent.id);
      if (!allowed(grants, SECTION_FOR[kind], "read")) {
        return scopeDenied(c, SECTION_FOR[kind], "read", grants);
      }
    }

    const items: { id: string; title: string; subtitle: string }[] = [];
    if (kind === "card") {
      const rows = q
        ? await db
            .select({ id: cards.id, title: cards.title, column: cards.column, tags: cards.tags })
            .from(cards)
            .where(and(ilike(cards.title, `%${q}%`), sql`${cards.archivedAt} is null`))
            .orderBy(desc(cards.updatedAt))
            .limit(30)
        : await db
            .select({ id: cards.id, title: cards.title, column: cards.column, tags: cards.tags })
            .from(cards)
            .where(sql`${cards.archivedAt} is null`)
            .orderBy(desc(cards.updatedAt))
            .limit(30);
      for (const card of rows) {
        const tag = card.tags?.[0];
        items.push({
          id: card.id,
          title: card.title,
          subtitle: `${columnLabel(card.column)}${tag ? ` · #${tag.slice(0, 24)}` : ""}`,
        });
      }
    } else if (kind === "page") {
      const rows = q
        ? await db
            .select({ id: pages.id, title: pages.title, updatedAt: pages.updatedAt })
            .from(pages)
            .where(ilike(pages.title, `%${q}%`))
            .orderBy(desc(pages.updatedAt))
            .limit(30)
        : await db
            .select({ id: pages.id, title: pages.title, updatedAt: pages.updatedAt })
            .from(pages)
            .orderBy(desc(pages.updatedAt))
            .limit(30);
      for (const page of rows) {
        items.push({ id: page.id, title: page.title, subtitle: "Page" });
      }
    } else {
      const rows = q
        ? await db
            .select({
              id: events.id,
              title: events.title,
              startsAt: events.startsAt,
              allDay: events.allDay,
              repeat: events.repeat,
            })
            .from(events)
            .where(ilike(events.title, `%${q}%`))
            .orderBy(desc(events.startsAt))
            .limit(30)
        : await db
            .select({
              id: events.id,
              title: events.title,
              startsAt: events.startsAt,
              allDay: events.allDay,
              repeat: events.repeat,
            })
            .from(events)
            .orderBy(desc(events.startsAt))
            .limit(30);
      for (const event of rows) {
        const subtitle =
          event.repeat !== "none"
            ? `Recurring · ${MONTHS[event.startsAt.getUTCMonth()]} ${event.startsAt.getUTCDate()}`
            : event.allDay
              ? `${MONTHS[event.startsAt.getUTCMonth()]} ${event.startsAt.getUTCDate()} · all day`
              : shortDateTime(event.startsAt);
        items.push({ id: event.id, title: event.title, subtitle });
      }
    }

    return c.json({ items });
  });

  // --- create a relationship ------------------------------------------------

  r.post("/links", async (c) => {
    const parsed = createLinkSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        {
          error: "invalid_body",
          message:
            "type and targetType must be card|page|event; id and targetId must be uuids.",
          issues: parsed.error.issues,
        },
        400
      );
    }
    const body = parsed.data;
    const type = body.type;
    const id = body.id.toLowerCase();
    const targetType = body.targetType;
    const targetId = body.targetId.toLowerCase();

    if (type === targetType && id === targetId) {
      return c.json(
        { error: "self_link", message: "A record cannot be linked to itself." },
        400
      );
    }

    let grants: Map<Section, { canRead: boolean; canWrite: boolean }> | null = null;
    if (auth === "agent") {
      const agent = c.get("agent")!;
      grants = await loadGrants(agent.id);
      // Write on the section of the initiating endpoint, read on the target's.
      if (!allowed(grants, SECTION_FOR[type], "write")) {
        return scopeDenied(c, SECTION_FOR[type], "write", grants);
      }
      if (!allowed(grants, SECTION_FOR[targetType], "read")) {
        return scopeDenied(c, SECTION_FOR[targetType], "read", grants);
      }
    }

    // Both endpoints must exist — the table is polymorphic, so there is no FK
    // to lean on and a typo must not create a dangling relationship.
    if (!(await endpointExists(type, id))) {
      return c.json(
        { error: "not_found", message: `No ${type} with that id.` },
        404
      );
    }
    if (!(await endpointExists(targetType, targetId))) {
      return c.json(
        { error: "not_found", message: `No ${targetType} with that id.` },
        404
      );
    }

    const titles = await loadEndpointInfo([
      { type, id },
      { type: targetType, id: targetId },
    ]);
    const title = titles.get(endpointKey(type, id))?.title ?? "untitled";
    const targetTitle = titles.get(endpointKey(targetType, targetId))?.title ?? "untitled";

    const pair = normalizePair(type, id, targetType, targetId);
    const [inserted] = await db
      .insert(links)
      .values({
        ...pair,
        label: body.label ?? null,
        createdBy: auth === "agent" ? `agent:${c.get("agent")!.id}` : "user",
      })
      .onConflictDoNothing({ target: [links.aType, links.aId, links.bType, links.bId] })
      .returning();

    if (!inserted) {
      // Idempotent create: the relationship already exists, so answer 200 with
      // the stored row instead of a conflict.
      const [existing] = await db
        .select()
        .from(links)
        .where(
          and(
            eq(links.aType, pair.aType),
            eq(links.aId, pair.aId),
            eq(links.bType, pair.bType),
            eq(links.bId, pair.bId)
          )
        );
      if (!existing) {
        return c.json(
          { error: "link_conflict", message: "The link could not be created or found." },
          409
        );
      }
      return c.json({ link: publicLink(existing), created: false }, 200);
    }

    logLinkCall(c, SECTION_FOR[type], "create", pairDetail("linked", type, title, targetType, targetTitle));
    return c.json({ link: publicLink(inserted), created: true }, 201);
  });

  // --- remove a relationship ------------------------------------------------

  r.delete("/links/:id", async (c) => {
    const parsed = uuidSchema.safeParse((c.req.param("id") ?? "").toLowerCase());
    if (!parsed.success) {
      return c.json({ error: "invalid_id", message: "Link id must be a uuid." }, 400);
    }
    const linkId = parsed.data;
    const [row] = await db.select().from(links).where(eq(links.id, linkId));
    if (!row) {
      return c.json({ error: "not_found", message: "No link with that id." }, 404);
    }

    if (auth === "agent") {
      const agent = c.get("agent")!;
      const grants = await loadGrants(agent.id);
      // Removing a relationship mutates both records, so both sections need
      // write. An agent that cannot even read one end is told 404, not 403, so
      // it cannot probe for links it is not allowed to see.
      for (const end of [
        { type: row.aType, id: row.aId },
        { type: row.bType, id: row.bId },
      ]) {
        const section = SECTION_FOR[end.type];
        if (!allowed(grants, section, "read")) {
          return c.json({ error: "not_found", message: "No link with that id." }, 404);
        }
        if (!allowed(grants, section, "write")) {
          return scopeDenied(c, section, "write", grants);
        }
      }
    }

    const info = await loadEndpointInfo([
      { type: row.aType, id: row.aId },
      { type: row.bType, id: row.bId },
    ]);
    // Detail names the user's own framing: the A end first, then the B end.
    const detail = pairDetail(
      "unlinked",
      row.aType,
      info.get(endpointKey(row.aType, row.aId))?.title ?? "untitled",
      row.bType,
      info.get(endpointKey(row.bType, row.bId))?.title ?? "untitled"
    );

    const deleted = await db
      .delete(links)
      .where(eq(links.id, linkId))
      .returning({ id: links.id });
    if (!deleted.length) {
      return c.json({ error: "not_found", message: "No link with that id." }, 404);
    }

    logLinkCall(c, SECTION_FOR[row.aType], "delete", detail);
    return c.json({ deleted: true, id: linkId });
  });

  return r;
}

/** User-session links: GET /links, GET /links/count, POST /links, DELETE /links/:id. */
export const userLinkRoutes = linkRoutesFor("user");
/** Agent-scoped links (bearer token; per-section scopes enforced per call). */
export const agentLinkRoutes = linkRoutesFor("agent");
