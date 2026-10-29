import type { PageAttachment, PageBlock, PageNode } from "../../types";

/* ==========================================================================
   STUDIO — the data half of the Workstation: grouping, copying, formatting.
   No JSX lives here so every rule below is testable by reading it.
   ========================================================================== */

export type StudioSection = "research" | "datasets" | "archive";
export const SECTION_ORDER: StudioSection[] = ["research", "datasets", "archive"];

/** The translator `useI18n()` hands out — passed in so this module stays pure. */
export type Tr = (key: string, params?: Record<string, string | number>) => string;

/** Section names are catalogue strings: the studio reads them through `t`. */
export function sectionLabel(section: StudioSection, t: Tr): string {
  return t(`ws.sections.${section}`);
}

/**
 * Per-user view state for the page tree. The server's page rows are flat, so
 * pinning, the collection a page sits in, one level of nesting and the tags
 * shown in the info rail all live in `user_prefs.prefs.wkStudio` — a view, not
 * a document, which is why it never touches the pages table.
 */
export type StudioTree = {
  pinned: string[];
  section: Record<string, StudioSection>;
  parent: Record<string, string>;
  tags: Record<string, string[]>;
};

export function emptyTree(): StudioTree {
  return { pinned: [], section: {}, parent: {}, tags: {} };
}

const isSection = (value: unknown): value is StudioSection =>
  value === "research" || value === "datasets" || value === "archive";

/** Never throws: a corrupt or half-written prefs bag degrades to no view state. */
export function sanitizeTree(raw: unknown): StudioTree {
  const tree = emptyTree();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return tree;
  const src = raw as Record<string, unknown>;

  if (Array.isArray(src.pinned)) {
    const seen = new Set<string>();
    for (const id of src.pinned) {
      if (typeof id !== "string" || seen.has(id)) continue;
      seen.add(id);
      tree.pinned.push(id);
    }
  }
  if (src.section && typeof src.section === "object" && !Array.isArray(src.section)) {
    for (const [id, value] of Object.entries(src.section as Record<string, unknown>)) {
      if (isSection(value)) tree.section[id] = value;
    }
  }
  if (src.parent && typeof src.parent === "object" && !Array.isArray(src.parent)) {
    for (const [id, value] of Object.entries(src.parent as Record<string, unknown>)) {
      // A self-parent would make the tree walk recurse forever.
      if (typeof value === "string" && value && value !== id) tree.parent[id] = value;
    }
  }
  if (src.tags && typeof src.tags === "object" && !Array.isArray(src.tags)) {
    for (const [id, value] of Object.entries(src.tags as Record<string, unknown>)) {
      if (!Array.isArray(value)) continue;
      const tags = value.filter((t): t is string => typeof t === "string" && t.trim().length > 0);
      if (tags.length) tree.tags[id] = tags.map((t) => t.trim().slice(0, 24));
    }
  }
  return tree;
}

export function sectionOf(tree: StudioTree, pageId: string): StudioSection {
  const value = tree.section[pageId];
  return isSection(value) ? value : "research";
}

export function isPinned(tree: StudioTree, pageId: string): boolean {
  return tree.pinned.includes(pageId);
}

export function togglePin(tree: StudioTree, pageId: string): StudioTree {
  const pinned = tree.pinned.includes(pageId)
    ? tree.pinned.filter((id) => id !== pageId)
    : [...tree.pinned, pageId];
  return { ...tree, pinned };
}

export function setSection(tree: StudioTree, pageId: string, section: StudioSection): StudioTree {
  return { ...tree, section: { ...tree.section, [pageId]: section } };
}

/** Refuses a move that would make the page its own ancestor. */
export function setParent(tree: StudioTree, pageId: string, parentId: string | null): StudioTree {
  const parent = { ...tree.parent };
  if (!parentId) {
    delete parent[pageId];
    return { ...tree, parent };
  }
  let cursor: string | undefined = parentId;
  const seen = new Set<string>([pageId]);
  while (cursor) {
    if (seen.has(cursor)) return tree;
    seen.add(cursor);
    cursor = parent[cursor];
  }
  if (parentId === pageId) return tree;
  parent[pageId] = parentId;
  return { ...tree, parent };
}

export function setTags(tree: StudioTree, pageId: string, tags: string[]): StudioTree {
  const next = { ...tree.tags };
  const clean = tags.map((t) => t.trim().slice(0, 24)).filter(Boolean);
  if (clean.length) next[pageId] = clean;
  else delete next[pageId];
  return { ...tree, tags: next };
}

export type TreeNode = { page: PageNode; depth: number };
export type TreeGroup = { key: "pinned" | StudioSection | "results"; label: string; rows: TreeNode[] };

const byPosition = (a: PageNode, b: PageNode) =>
  a.position - b.position || a.createdAt.localeCompare(b.createdAt);

/**
 * Pinned pages first (in the order they were pinned), then the three
 * collections. Nesting is one level and only inside a collection: a page whose
 * parent is pinned or filed elsewhere stands as a root of its own collection, so
 * a row can never appear twice in the tree.
 */
export function buildTree(pages: PageNode[], tree: StudioTree, t: Tr): TreeGroup[] {
  const ordered = pages.slice().sort(byPosition);
  const byId = new Map(ordered.map((p) => [p.id, p]));
  const groups: TreeGroup[] = [];

  const pinnedRows: TreeNode[] = [];
  for (const id of tree.pinned) {
    const page = byId.get(id);
    if (page) pinnedRows.push({ page, depth: 0 });
  }
  if (pinnedRows.length) groups.push({ key: "pinned", label: t("ws.pinned"), rows: pinnedRows });

  for (const section of SECTION_ORDER) {
    const inSection = ordered.filter(
      (p) => !isPinned(tree, p.id) && sectionOf(tree, p.id) === section,
    );
    if (!inSection.length) continue;

    const isChildHere = (page: PageNode): boolean => {
      const parentId = tree.parent[page.id];
      if (!parentId) return false;
      const parent = byId.get(parentId);
      if (!parent) return false;
      return !isPinned(tree, parent.id) && sectionOf(tree, parent.id) === section;
    };

    const rows: TreeNode[] = [];
    for (const page of inSection) {
      if (isChildHere(page)) continue;
      rows.push({ page, depth: 0 });
      for (const child of inSection) {
        if (tree.parent[child.id] === page.id) rows.push({ page: child, depth: 1 });
      }
    }
    groups.push({ key: section, label: sectionLabel(section, t), rows });
  }
  return groups;
}

/** Search results keep the server's ranking and ignore the grouping entirely. */
export function buildResults(pages: PageNode[], pageIds: string[], t: Tr): TreeGroup[] {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const rows: TreeNode[] = [];
  for (const id of pageIds) {
    const page = byId.get(id);
    if (page) rows.push({ page, depth: 0 });
  }
  return rows.length ? [{ key: "results", label: t("ws.results"), rows }] : [];
}

export function treeCounts(
  pages: PageNode[],
  tree: StudioTree,
): { pages: number; pinned: number } {
  const known = new Set(pages.map((p) => p.id));
  return {
    pages: pages.length,
    pinned: tree.pinned.filter((id) => known.has(id)).length,
  };
}

export type PaletteType =
  | "paragraph"
  | "heading"
  | "todo"
  | "bullet"
  | "table"
  | "attachment"
  | "shortcut"
  | "divider";

export type PaletteItem = { type: PaletteType; name: string; desc: string };

const PALETTE_ORDER: PaletteType[] = [
  "paragraph",
  "heading",
  "todo",
  "bullet",
  "table",
  "attachment",
  "shortcut",
  "divider",
];

/** The eight rows of the palette, in the design's order, named by the catalogue. */
export function paletteItems(t: Tr): PaletteItem[] {
  return PALETTE_ORDER.map((type) => ({
    type,
    name: t(`ws.palette.${type}`),
    desc: t(`ws.palette.${type}Hint`),
  }));
}

export function filterPalette(query: string, items: PaletteItem[] = paletteItems(() => "")): PaletteItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  return items.filter(
    (item) =>
      item.name.toLowerCase().includes(q) || item.desc.toLowerCase().includes(q),
  );
}

export function uid(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `b-${Math.random().toString(36).slice(2)}-${Date.now()}`;
}

/** Attachment blocks carry a client-made id so the upload can join on it. */
export function emptyBlock(type: PaletteType): PageBlock | null {
  switch (type) {
    case "divider":
      return { type: "divider" };
    case "heading":
      return { type: "heading", text: "", level: 2 };
    case "todo":
      return { type: "todo", text: "", checked: false };
    case "bullet":
      return { type: "bullet", text: "" };
    case "table":
      return { type: "table", rows: [["", "", ""], ["", "", ""]] };
    case "shortcut":
      return { type: "shortcut", label: "", href: "" };
    case "attachment":
      return { type: "attachment", id: uid() };
    default:
      return { type: "paragraph", text: "" };
  }
}

export function plainText(block: PageBlock): string {
  switch (block.type) {
    case "paragraph":
    case "heading":
    case "bullet":
    case "todo":
    case "quote":
      return block.text;
    case "shortcut":
      return block.label;
    case "table":
      return block.rows.flat().join(" ");
    default:
      return "";
  }
}

export function wordsOf(content: PageBlock[] | null): number {
  if (!Array.isArray(content)) return 0;
  const text = content.map(plainText).join(" ").trim();
  if (!text) return 0;
  return text.split(/\s+/).filter(Boolean).length;
}

export function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size < 0) return "0 KB";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

const KIND_BY_MIME: Record<string, string> = {
  "application/pdf": "PDF",
  "text/csv": "CSV",
  "text/plain": "TXT",
  "text/markdown": "MD",
  "application/json": "JSON",
  "application/zip": "ZIP",
  "image/png": "PNG",
  "image/jpeg": "JPG",
  "image/gif": "GIF",
  "image/webp": "WEBP",
  "application/msword": "DOC",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "DOCX",
  "application/vnd.ms-excel": "XLS",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "XLSX",
  "application/vnd.ms-powerpoint": "PPT",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "PPTX",
};

export function fileKind(att: PageAttachment): string {
  const known = KIND_BY_MIME[att.mime];
  if (known) return known;
  const ext = att.filename.split(".").pop();
  if (ext && ext.length <= 5 && ext !== att.filename) return ext.toUpperCase();
  return "FILE";
}

const MINUTE = 60_000;
const DAY = 86_400_000;

/* Weekday and date fragments follow the interface language, which the i18n
   module keeps on <html lang>; en-GB is the fallback before it is set. */
function localeTag(): string {
  const tag = typeof document !== "undefined" ? document.documentElement.lang : "";
  return tag || "en-GB";
}

/**
 * Human distance into the past. Pages are never "in 2 days", so a row whose
 * timestamp lands in the future (clock skew, a server in another zone) reads as
 * "just now" rather than as a countdown.
 */
export function relativeDay(iso: string, t: Tr): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const delta = Date.now() - then;
  if (delta < 90_000) return t("ws.justNow");
  if (delta < 60 * MINUTE) return t("ws.minutesAgo", { count: Math.max(1, Math.round(delta / MINUTE)) });
  if (delta < DAY) return t("ws.today");
  if (delta < 2 * DAY) return t("ws.yesterday");
  if (delta < 7 * DAY) {
    return new Intl.DateTimeFormat(localeTag(), { weekday: "short" }).format(then);
  }
  return new Intl.DateTimeFormat(localeTag(), { day: "numeric", month: "short" }).format(then);
}

export function fileMeta(att: PageAttachment, t: Tr): string {
  return `${fileKind(att)} · ${formatBytes(att.size)} · ${relativeDay(att.createdAt, t)}`;
}

export function metaLine(page: PageNode, fileCount: number, owner: string, t: Tr): string {
  const words = wordsOf(page.content);
  const parts = [
    t("ws.metaEdited", { when: relativeDay(page.updatedAt, t), name: owner || t("ws.owner") }),
    words === 1 ? t("ws.wordsOne") : t("ws.words", { count: words }),
  ];
  if (fileCount > 0) {
    parts.push(fileCount === 1 ? t("ws.filesCountOne") : t("ws.filesCount", { count: fileCount }));
  }
  return parts.join(" · ");
}
