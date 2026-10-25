import { useMemo } from "react";
import type { AttachmentBlock, ColumnsBlock, DatabaseBlock, ShortcutBlock, TableBlock } from "../types";

/** W2: a block may be associated with a Kanban task (chip under the block). */
export type TaskLink = { boardId: string; cardId: string; cardTitle: string };

export type PageBlock =
  & { taskLink?: TaskLink }
  & (
    | {
        type: "paragraph" | "heading";
        text: string;
        /** Heading outline depth (1..3); 1 is the default heading look. */
        level?: 1 | 2 | 3;
      }
    | { type: "todo"; text: string; checked: boolean }
    | { type: "bullet"; text: string }
    | { type: "divider" }
    | TableBlock
    | DatabaseBlock
    | ColumnsBlock
    | ShortcutBlock
    | AttachmentBlock
  );

export type PageNode = {
  id: string;
  parentId: string | null;
  title: string;
  icon: string | null;
  content: PageBlock[] | null;
  position: number;
  createdAt: string;
  updatedAt: string;
};

export type TreeEntry = {
  page: PageNode;
  children: TreeEntry[];
};

export function buildTree(pages: PageNode[]): TreeEntry[] {
  const entries = new Map<string, TreeEntry>();
  for (const page of pages) entries.set(page.id, { page, children: [] });
  const byPos = (a: TreeEntry, b: TreeEntry) =>
    a.page.position - b.page.position ||
    a.page.createdAt.localeCompare(b.page.createdAt);
  const roots: TreeEntry[] = [];
  for (const entry of entries.values()) {
    const parent = entry.page.parentId ? entries.get(entry.page.parentId) : null;
    if (parent && parent.page.id !== entry.page.id) parent.children.push(entry);
    else roots.push(entry);
  }
  for (const entry of entries.values()) entry.children.sort(byPos);
  // avoid rendering orphan chains as shared children
  const seen = new Set<string>();
  const walk = (list: TreeEntry[]) => {
    for (const entry of list) {
      seen.add(entry.page.id);
      walk(entry.children);
    }
  };
  walk(roots);
  return roots;
}

export function flattenTree(roots: TreeEntry[]): PageNode[] {
  const out: PageNode[] = [];
  const walk = (list: TreeEntry[]) => {
    for (const entry of list) {
      out.push(entry.page);
      walk(entry.children);
    }
  };
  walk(roots);
  return out;
}

export function countDescendants(entry: TreeEntry): number {
  let n = 0;
  for (const child of entry.children) {
    n += 1 + countDescendants(child);
  }
  return n;
}

export function useTree(pages: PageNode[]): TreeEntry[] {
  return useMemo(() => buildTree(pages), [pages]);
}
