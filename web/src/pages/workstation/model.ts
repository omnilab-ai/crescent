import type { PageAttachment, PageBlock, PageNode } from "../../types";

/* ==========================================================================
   STUDIO — the data half of the Workstation: grouping, copying, formatting.
   No JSX lives here so every rule below is testable by reading it.
   ========================================================================== */

export type StudioSection =
  | "research"
  | "projects"
  | "clientWork"
  | "fieldNotes"
  | "handbooks"
  | "operations"
  | "archive"
  /* legacy only — page rows filed here are migrated into a real Datasets
     folder on the first load and the seed is never written again */
  | "datasets";

/** The seeded root directories, in rail order. `datasets` is deliberately
    absent: it was an orphaned collection, not a directory. */
export const SECTION_ORDER: StudioSection[] = [
  "research",
  "projects",
  "clientWork",
  "fieldNotes",
  "handbooks",
  "operations",
  "archive",
];

const LEGACY_ONLY: StudioSection[] = ["datasets"];

/** The real folder legacy `sec:datasets` pages migrate into. A stable id so
    the migration is a no-op once it has run, and so it can be renamed or
    deleted like any other folder the user owns. */
export const DATASETS_FOLDER_ID = "dir:datasets";

/* The seeded directories wear stable ids so a folder the user never touched
   survives reloads and prefs bags written before folders existed. */
export const seedFolderId = (section: StudioSection): string => `sec:${section}`;

export function isSeedFolder(id: string): boolean {
  return SECTION_ORDER.some((s) => seedFolderId(s) === id);
}

/** "sec:research" -> "research"; anything else -> null. */
export function sectionOfSeedFolder(id: string): StudioSection | null {
  for (const s of [...SECTION_ORDER, ...LEGACY_ONLY]) if (seedFolderId(s) === id) return s;
  return null;
}

/** The translator `useI18n()` hands out — passed in so this module stays pure. */
export type Tr = (key: string, params?: Record<string, string | number>) => string;

/** English fallbacks for the roots the catalogue does not know yet. Folder
    names are user data, so rename still wins over this. */
const SECTION_NAMES: Record<StudioSection, string> = {
  research: "Research",
  projects: "Projects",
  clientWork: "Client Work",
  fieldNotes: "Field Notes",
  handbooks: "Handbooks",
  operations: "Operations",
  archive: "Archive",
  datasets: "Datasets",
};

/** Section names are catalogue strings when they exist; the newer roots fall
    back to the approved design's own labels. */
export function sectionLabel(section: StudioSection, t: Tr): string {
  const key = `ws.sections.${section}`;
  const hit = t(key);
  return hit === key ? SECTION_NAMES[section] : hit;
}



/**
 * Per-user view state for the page tree. The server's page rows are flat, so
 * pinning, the collection a page sits in, one level of nesting and the tags
 * shown in the info rail all live in `user_prefs.prefs.wkStudio` — a view, not
 * a document, which is why it never touches the pages table.
 */
/**
 * The pickable folder icons — stable ids, never paths or colours. The set is
 * fixed: an id outside it is kept on the record but resolves to the default at
 * render time, so a retired icon can come back without being rewritten.
 */
export const FOLDER_ICONS = [
  "folder",
  "orbit",
  "lab",
  "layers",
  "terminal",
  "database",
  "chip",
  "signals",
  "launch",
  "compass",
  "handbook",
  "telemetry",
  "grid",
  "archive",
  "flare",
  "tree",
] as const;

export type FolderIconId = (typeof FOLDER_ICONS)[number];

export const DEFAULT_FOLDER_ICON: FolderIconId = "folder";

/** Missing, empty or retired -> the default. Never mutates the stored value. */
export function resolveFolderIcon(icon: unknown): FolderIconId {
  return typeof icon === "string" && (FOLDER_ICONS as readonly string[]).includes(icon)
    ? (icon as FolderIconId)
    : DEFAULT_FOLDER_ICON;
}

export type StudioFolder = {
  id: string;
  name: string;
  parentId: string | null;
  /** Optional stable icon id from FOLDER_ICONS; absent means the default. */
  icon?: string;
};

export type StudioTree = {
  pinned: string[];
  section: Record<string, StudioSection>;
  parent: Record<string, string>;
  tags: Record<string, string[]>;
  /** The workstation's own tag vocabulary — never the Mission board's. */
  tagNames: string[];
  /** Array order IS display order; the seeded roots sit first. */
  folders: StudioFolder[];
  /** Page id -> folder id; absent (or dangling) means the page sits at root. */
  pageFolder: Record<string, string>;
};

export function emptyTree(): StudioTree {
  return { pinned: [], section: {}, parent: {}, tags: {}, tagNames: [], folders: [], pageFolder: {} };
}

const SECTION_VALUES: StudioSection[] = [...SECTION_ORDER, ...LEGACY_ONLY];

export const isSection = (value: unknown): value is StudioSection =>
  typeof value === "string" && (SECTION_VALUES as string[]).includes(value);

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
  /* The vocabulary is derived from every row when a bag predates it, so a tag
     already on a page still appears in the workstation dropdown. */
  const knownTags = new Set<string>(tree.tagNames);
  for (const list of Object.values(tree.tags)) for (const tag of list) knownTags.add(tag);
  if (Array.isArray(src.tagNames)) {
    for (const value of src.tagNames) {
      if (typeof value === "string" && value.trim()) knownTags.add(value.trim().slice(0, 24));
    }
  }
  tree.tagNames = [...knownTags];
  if (Array.isArray(src.folders)) {
    const seen = new Set<string>();
    for (const raw of src.folders) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const f = raw as Record<string, unknown>;
      if (typeof f.id !== "string" || !f.id || seen.has(f.id)) continue;
      const parentId = typeof f.parentId === "string" && f.parentId && f.parentId !== f.id ? f.parentId : null;
      seen.add(f.id);
      const folder: StudioFolder = {
        id: f.id,
        name: typeof f.name === "string" ? f.name.trim().slice(0, 48) : "",
        parentId,
      };
      /* The icon id is kept verbatim (trimmed, not validated): an id that is
         no longer in the set still resolves to the default at render time
         without rewriting what the user stored. */
      if (typeof f.icon === "string" && f.icon.trim()) folder.icon = f.icon.trim().slice(0, 24);
      tree.folders.push(folder);
    }
  }
  if (src.pageFolder && typeof src.pageFolder === "object" && !Array.isArray(src.pageFolder)) {
    for (const [id, value] of Object.entries(src.pageFolder as Record<string, unknown>)) {
      if (typeof value === "string" && value) tree.pageFolder[id] = value;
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
  const clean = [...new Set(tags.map((t) => t.trim().slice(0, 24)).filter(Boolean))];
  if (clean.length) next[pageId] = clean;
  else delete next[pageId];
  /* Adding a tag also teaches the workstation vocabulary. Nothing here ever
     writes a board card: this bag is `prefs.wkStudio`, not the kanban store. */
  const known = new Set(tree.tagNames);
  for (const tag of clean) known.add(tag);
  return { ...tree, tags: next, tagNames: [...known] };
}

/** Remove a tag from the workstation vocabulary and every WS page. */
export function forgetTag(tree: StudioTree, tag: string): StudioTree {
  const tags: Record<string, string[]> = {};
  for (const [id, list] of Object.entries(tree.tags)) {
    const rest = list.filter((value) => value !== tag);
    if (rest.length) tags[id] = rest;
  }
  return { ...tree, tags, tagNames: tree.tagNames.filter((value) => value !== tag) };
}

/** How many workstation pages carry each tag — the dropdown's right column. */
export function tagCounts(tree: StudioTree): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const list of Object.values(tree.tags)) {
    for (const tag of list) counts[tag] = (counts[tag] ?? 0) + 1;
  }
  return counts;
}

/* ---------------------------------------------------------------- folders */

/**
 * A bag written before folders existed gets the root directories as seed
 * folders, in section order. Once ANY folder exists the tree is considered
 * folder-native and this is a no-op — a user who deleted every folder keeps
 * that choice across reloads (the seeds can only die with their pages' views,
 * never silently resurrect).
 */
export function seedFolders(tree: StudioTree): StudioTree {
  if (tree.folders.length) return tree;
  return {
    ...tree,
    folders: SECTION_ORDER.map((s) => ({ id: seedFolderId(s), name: "", parentId: null })),
  };
}

/** Legacy `section` entries file themselves into the matching root folder.
    `datasets` has no seed any more, so it lands in the real Datasets folder. */
export function backfillPageFolders(tree: StudioTree, pages: PageNode[]): StudioTree {
  const pageFolder = { ...tree.pageFolder };
  let folders = tree.folders;
  let touched = false;
  for (const page of pages) {
    if (pageFolder[page.id]) continue;
    const section = sectionOf(tree, page.id);
    if (section === "datasets") {
      if (!folders.some((f) => f.id === DATASETS_FOLDER_ID)) {
        folders = [...folders, { id: DATASETS_FOLDER_ID, name: SECTION_NAMES.datasets, parentId: null }];
      }
      pageFolder[page.id] = DATASETS_FOLDER_ID;
    } else {
      pageFolder[page.id] = seedFolderId(section);
    }
    touched = true;
  }
  return touched ? { ...tree, folders, pageFolder } : tree;
}

/**
 * Retire the orphaned `sec:datasets` collection: its pages and subfolders move
 * into the real, renameable Datasets folder, and the seed row disappears. An
 * empty phantom is simply dropped — no folder is created for nothing.
 *
 * The caller writes the result once, through the ordinary prefs save, which is
 * why this is a pure transform and never talks to the API itself.
 */
export function migrateDatasets(tree: StudioTree): StudioTree {
  const legacyId = seedFolderId("datasets");
  const legacy = folderById(tree, legacyId);
  if (!legacy) return tree;

  const pageIds = Object.keys(tree.pageFolder).filter((id) => tree.pageFolder[id] === legacyId);
  const childIds = tree.folders.filter((f) => f.parentId === legacyId).map((f) => f.id);
  const rest = tree.folders.filter((f) => f.id !== legacyId);

  if (pageIds.length === 0 && childIds.length === 0) {
    return { ...tree, folders: rest };
  }

  const folders = rest.some((f) => f.id === DATASETS_FOLDER_ID)
    ? rest
    : [...rest, { id: DATASETS_FOLDER_ID, name: SECTION_NAMES.datasets, parentId: legacy.parentId ?? null }];

  const pageFolder = { ...tree.pageFolder };
  for (const id of pageIds) pageFolder[id] = DATASETS_FOLDER_ID;

  return {
    ...tree,
    folders: folders.map((f) => {
      if (f.parentId === legacyId) return { ...f, parentId: DATASETS_FOLDER_ID };
      if (f.id === DATASETS_FOLDER_ID && !f.name.trim()) return { ...f, name: SECTION_NAMES.datasets };
      return f;
    }),
    pageFolder,
  };
}

export function folderById(tree: StudioTree, id: string): StudioFolder | null {
  return tree.folders.find((f) => f.id === id) ?? null;
}

/** Dangling mappings (folder deleted, stale bag) resolve to root, never throw. */
export function folderOf(tree: StudioTree, pageId: string): string | null {
  const id = tree.pageFolder[pageId];
  return id && folderById(tree, id) ? id : null;
}

/** Seeds display their localized section name until the user renames them. */
export function folderNameOf(folder: StudioFolder, t: Tr): string {
  const named = folder.name.trim();
  if (named) return named;
  const seed = sectionOfSeedFolder(folder.id);
  return seed ? sectionLabel(seed, t) : t("ws.untitled");
}

/** Root -> folder chain, ending at `folderId`; [] for the loose-pages root. */
export function folderChain(tree: StudioTree, folderId: string | null): StudioFolder[] {
  const chain: StudioFolder[] = [];
  const seen = new Set<string>();
  let cursor = folderId;
  while (cursor && !seen.has(cursor)) {
    const folder = folderById(tree, cursor);
    if (!folder) break;
    seen.add(cursor);
    chain.unshift(folder);
    cursor = folder.parentId;
  }
  return chain;
}

/** The top-level directory a folder descends from (itself when it is a root). */
export function rootFolderOf(tree: StudioTree, folderId: string | null): StudioFolder | null {
  return folderChain(tree, folderId)[0] ?? null;
}

/** Direct children only — the rail's root rows and the explorer's folder rows. */
export function childFolders(tree: StudioTree, parentId: string | null): StudioFolder[] {
  const known = new Set(tree.folders.map((f) => f.id));
  return tree.folders.filter((f) => {
    const parent = f.parentId && known.has(f.parentId) ? f.parentId : null;
    return parent === parentId;
  });
}

/** Pages filed directly in one folder (null = the loose-pages root). */
export function pagesInFolder(pages: PageNode[], tree: StudioTree, folderId: string | null): PageNode[] {
  return pages
    .filter((page) => folderOf(tree, page.id) === folderId)
    .slice()
    .sort(byPosition);
}

export function setFolder(tree: StudioTree, pageId: string, folderId: string | null): StudioTree {
  const pageFolder = { ...tree.pageFolder };
  if (!folderId) delete pageFolder[pageId];
  else pageFolder[pageId] = folderId;
  return { ...tree, pageFolder };
}

export function addFolder(tree: StudioTree, folder: StudioFolder): StudioTree {
  if (!folder.id || folderById(tree, folder.id)) return tree;
  return { ...tree, folders: [...tree.folders, { ...folder, name: folder.name.trim().slice(0, 48) }] };
}

export function renameFolder(tree: StudioTree, id: string, name: string): StudioTree {
  const clean = name.trim().slice(0, 48);
  if (!clean) return tree;
  return { ...tree, folders: tree.folders.map((f) => (f.id === id ? { ...f, name: clean } : f)) };
}

/** Walks up from a folder to the root; a cycle guard for moveFolder. */
function folderAncestorChain(tree: StudioTree, id: string): string[] {
  const chain: string[] = [];
  let cursor = folderById(tree, id)?.parentId ?? null;
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    chain.push(cursor);
    seen.add(cursor);
    cursor = folderById(tree, cursor)?.parentId ?? null;
  }
  return chain;
}

/** Refuses a move that would make the folder its own ancestor. */
export function moveFolder(tree: StudioTree, id: string, parentId: string | null): StudioTree {
  const folder = folderById(tree, id);
  if (!folder) return tree;
  if (!parentId) {
    if (!folder.parentId) return tree;
    return { ...tree, folders: tree.folders.map((f) => (f.id === id ? { ...f, parentId: null } : f)) };
  }
  if (parentId === id || !folderById(tree, parentId)) return tree;
  if (folderAncestorChain(tree, id).includes(parentId)) return tree;
  return { ...tree, folders: tree.folders.map((f) => (f.id === id ? { ...f, parentId } : f)) };
}

/**
 * Delete a folder, delete NOTHING else: its pages and its direct subfolders
 * move up one level — to the deleted folder's parent when it still exists,
 * to the root otherwise. Pages never die with a folder.
 */
export function dissolveFolder(tree: StudioTree, id: string): StudioTree {
  const folder = folderById(tree, id);
  if (!folder) return tree;
  const lift = folder.parentId && folderById(tree, folder.parentId) ? folder.parentId : null;

  const pageFolder = { ...tree.pageFolder };
  for (const [pageId, fid] of Object.entries(pageFolder)) {
    if (fid !== id) continue;
    if (lift) pageFolder[pageId] = lift;
    else delete pageFolder[pageId];
  }
  return {
    ...tree,
    folders: tree.folders
      .filter((f) => f.id !== id)
      .map((f) => (f.parentId === id ? { ...f, parentId: lift } : f)),
    pageFolder,
  };
}

/** Pages visibly under a folder row: its own plus every recursive subfolder's. */
export function folderCounts(pages: PageNode[], tree: StudioTree, folderId: string): number {
  const ids = new Set([folderId]);
  for (const f of tree.folders) {
    if (ids.has(f.parentId ?? "")) ids.add(f.id);
  }
  // Two passes grow the set to full depth regardless of array order.
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of tree.folders) {
      if (f.parentId && ids.has(f.parentId) && !ids.has(f.id)) {
        ids.add(f.id);
        grew = true;
      }
    }
  }
  return pages.filter((p) => {
    const fid = folderOf(tree, p.id);
    return fid !== null && ids.has(fid) && !isPinned(tree, p.id);
  }).length;
}

export type TreeNode = { page: PageNode; depth: number };
export type TreeGroup = {
  key: string;
  kind: "pinned" | "root" | "folder" | "results";
  folderId?: string;
  label: string;
  rows: TreeNode[];
  /** Subfolder groups, recursive. */
  children: TreeGroup[];
};

const byPosition = (a: PageNode, b: PageNode) =>
  a.position - b.position || a.createdAt.localeCompare(b.createdAt);

/** One level of page-in-page nesting inside a set of sibling pages. */
function groupRows(
  members: PageNode[],
  memberIds: Set<string>,
  parentIdOf: (page: PageNode) => string | null,
): TreeNode[] {
  const rows: TreeNode[] = [];
  for (const page of members) {
    const parentId = parentIdOf(page);
    if (parentId !== null && memberIds.has(parentId)) continue;
    rows.push({ page, depth: 0 });
    for (const child of members) {
      if (parentIdOf(child) === page.id) rows.push({ page: child, depth: 1 });
    }
  }
  return rows;
}

/**
 * Pinned first (a plain section, not a folder), then the folders — top level
 * in creation order, each holding its direct pages with subfolders nested
 * under it — then any page sitting at root as one plain "Pages" section.
 * The three fixed sections are gone from the render: `section` survives only
 * as the info rail's Collection metadata.
 */
export function buildTree(pages: PageNode[], tree: StudioTree, t: Tr): TreeGroup[] {
  const ordered = pages.slice().sort(byPosition);
  const parentIdOf = (page: PageNode): string | null => tree.parent[page.id] ?? null;
  const groups: TreeGroup[] = [];

  const pinnedRows: TreeNode[] = [];
  for (const id of tree.pinned) {
    const page = ordered.find((p) => p.id === id);
    if (page) pinnedRows.push({ page, depth: 0 });
  }
  if (pinnedRows.length) {
    groups.push({ key: "pinned", kind: "pinned", label: t("ws.pinned"), rows: pinnedRows, children: [] });
  }

  const folderIds = new Set(tree.folders.map((f) => f.id));
  const childrenOf = (parentId: string | null): StudioFolder[] =>
    tree.folders.filter((f) => (f.parentId && folderIds.has(f.parentId) ? f.parentId : null) === parentId);

  const buildFolder = (folder: StudioFolder): TreeGroup => {
    const members = ordered.filter(
      (p) => !isPinned(tree, p.id) && folderOf(tree, p.id) === folder.id,
    );
    const memberIds = new Set(members.map((p) => p.id));
    return {
      key: folder.id,
      kind: "folder",
      folderId: folder.id,
      label: folderNameOf(folder, t),
      rows: groupRows(members, memberIds, parentIdOf),
      children: childrenOf(folder.id).map(buildFolder),
    };
  };
  for (const folder of childrenOf(null)) groups.push(buildFolder(folder));

  const loose = ordered.filter((p) => !isPinned(tree, p.id) && folderOf(tree, p.id) === null);
  if (loose.length) {
    groups.push({
      key: "root",
      kind: "root",
      label: t("ws.pages"),
      rows: groupRows(loose, new Set(loose.map((p) => p.id)), parentIdOf),
      children: [],
    });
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
  return rows.length
    ? [{ key: "results", kind: "results", label: t("ws.results"), rows, children: [] }]
    : [];
}

export function treeCounts(
  pages: PageNode[],
  tree: StudioTree,
): { pages: number; pinned: number; folders: number } {
  const known = new Set(pages.map((p) => p.id));
  return {
    pages: pages.length,
    pinned: tree.pinned.filter((id) => known.has(id)).length,
    folders: tree.folders.length,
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
