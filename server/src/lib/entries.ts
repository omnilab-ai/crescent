import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "../db/index.js";
import { pageAttachments } from "../db/schema.js";
import type { PageEntryData } from "../db/schema.js";

/* --------------------------------------------------------------------------
   The entry contract: one schema module used by the HTTP routes and by the
   one-shot migration script. Four kinds, one body, a folder path and an
   optional kind-specific payload. A mismatch is refused with a reason instead
   of being stored and rendered as nothing.
   -------------------------------------------------------------------------- */

export const ENTRY_KINDS = ["text", "html", "image", "table"] as const;
export type EntryKind = (typeof ENTRY_KINDS)[number];

export const ENTRY_BODY_MAX = 200_000;
export const ENTRY_TITLE_MAX = 300;

/** The four raster types the upload allowlist accepts (no SVG). */
export const ENTRY_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

export type EntryIssue = { path: string; message: string };

const ENTRY_KIND_VALUES = ENTRY_KINDS.map((kind) => `"${kind}"`).join(", ");

/* ------------------------------------------------------------- folder paths */

/** Letters, digits, space, dot, underscore, hyphen, ampersand, apostrophe,
 *  parentheses. A segment cannot start or end with a space. */
const SEGMENT_CHARS = /^[A-Za-z0-9 ._&'()-]+$/;
const MAX_SEGMENTS = 3;
const MAX_SEGMENT_LENGTH = 60;
const MAX_PATH_LENGTH = 180;

function folderIssue(
  ctx: z.RefinementCtx,
  path: (string | number)[],
  message: string
): void {
  ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
}

/**
 * Empty string is root. Up to three slash-separated segments, each 1 to 60
 * characters, no leading or trailing space, no `..`, whole path at most 180.
 * Every rejection names the segment it is about.
 */
export const folderPathSchema = z.string().superRefine((value, ctx) => {
  if (value.length > MAX_PATH_LENGTH) {
    folderIssue(
      ctx,
      ["folder"],
      `The folder path is ${value.length} characters; the limit is ${MAX_PATH_LENGTH}.`
    );
  }
  if (value === "") return;
  if (value.startsWith("/") || value.endsWith("/")) {
    folderIssue(ctx, ["folder"], "The folder path cannot start or end with a slash.");
  }
  if (value.includes("//")) {
    folderIssue(ctx, ["folder"], "The folder path has an empty segment.");
  }
  if (value.includes("..")) {
    folderIssue(ctx, ["folder"], "The folder path cannot contain ..");
  }
  const segments = value.split("/");
  if (segments.length > MAX_SEGMENTS) {
    folderIssue(
      ctx,
      ["folder"],
      `The folder path has ${segments.length} levels; the limit is ${MAX_SEGMENTS}.`
    );
  }
  segments.forEach((segment, index) => {
    if (segment.length < 1 || segment.length > MAX_SEGMENT_LENGTH) {
      folderIssue(
        ctx,
        ["folder", index],
        `Segment ${index + 1} must be 1 to ${MAX_SEGMENT_LENGTH} characters.`
      );
      return;
    }
    if (segment !== segment.trim()) {
      folderIssue(
        ctx,
        ["folder", index],
        `Segment ${index + 1} ("${segment}") cannot start or end with a space.`
      );
    }
    if (!SEGMENT_CHARS.test(segment)) {
      folderIssue(
        ctx,
        ["folder", index],
        `Segment ${index + 1} ("${segment}") has a character that is not allowed.`
      );
    }
  });
});

export function folderIssues(value: string): EntryIssue[] {
  const parsed = folderPathSchema.safeParse(value);
  if (parsed.success) return [];
  return parsed.error.issues.map((issue) => ({
    path: issue.path.join("."),
    message: issue.message,
  }));
}

/* ------------------------------------------------------------ table payload */

const COLUMN_KEY = /^[a-z][a-z0-9_]{0,23}$/;
const NUMBER_VALUE = /^-?\d+(\.\d+)?$/;
const DATE_VALUE = /^\d{4}-\d{2}-\d{2}$/;

export const columnSchema = z
  .object({
    key: z
      .string()
      .regex(
        COLUMN_KEY,
        "Column keys are lowercase letters, digits and _, start with a letter, and are at most 24 characters."
      ),
    label: z.string().trim().min(1, "A column needs a label.").max(40),
    type: z.enum(["text", "number", "date", "select", "url"]),
    options: z.array(z.string().max(40)).max(40).optional(),
  })
  .superRefine((column, ctx) => {
    if (column.type !== "select") return;
    if (!column.options || column.options.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["options"],
        message: `Select column "${column.key}" needs at least one option.`,
      });
      return;
    }
    const seen = new Set<string>();
    column.options.forEach((option, index) => {
      if (seen.has(option)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["options", index],
          message: `Option "${option}" is listed twice.`,
        });
      }
      seen.add(option);
    });
  });

export const entryDataSchema = z
  .object({
    columns: z.array(columnSchema).max(12, "A table can hold at most 12 columns."),
    rows: z
      .array(z.record(z.string(), z.string().max(2000)))
      .max(2000, "A table can hold at most 2000 rows."),
  })
  .superRefine((data, ctx) => {
    const columns = new Map<string, (typeof data.columns)[number]>();
    data.columns.forEach((column, index) => {
      if (columns.has(column.key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["columns", index, "key"],
          message: `Column key "${column.key}" is declared twice.`,
        });
      }
      columns.set(column.key, column);
    });
    data.rows.forEach((row, rowIndex) => {
      for (const key of Object.keys(row)) {
        if (!columns.has(key)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["rows", rowIndex, key],
            message: `Row ${rowIndex + 1} has "${key}", which is not a declared column.`,
          });
        }
      }
      for (const [key, column] of columns) {
        const value = row[key];
        if (value === undefined || value === "") continue;
        const at = ["rows", rowIndex, key];
        if (column.type === "number" && !NUMBER_VALUE.test(value)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: at,
            message: `Row ${rowIndex + 1}, "${column.label}": "${value}" is not a number.`,
          });
        }
        if (
          column.type === "date" &&
          (!DATE_VALUE.test(value) || Number.isNaN(Date.parse(value)))
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: at,
            message: `Row ${rowIndex + 1}, "${column.label}": use YYYY-MM-DD.`,
          });
        }
        if (column.type === "select" && !(column.options ?? []).includes(value)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: at,
            message: `Row ${rowIndex + 1}, "${column.label}": "${value}" is not one of the column options.`,
          });
        }
      }
    });
  });

export function emptyEntryData(): PageEntryData {
  return { columns: [], rows: [] };
}

/* -------------------------------------------------------- per-kind candidate */

/**
 * The effective row (after a partial PATCH is merged) must satisfy exactly one
 * branch. `data`/`mediaId` must be present and null on the kinds that do not
 * use them, so a kind change that would strand a payload is refused rather
 * than silently nulled by the route.
 */
export const entryCandidateSchema = z.discriminatedUnion(
  "kind",
  [
    z.object({
      kind: z.literal("text"),
      body: z.string().max(ENTRY_BODY_MAX),
      data: z.null(),
      mediaId: z.null(),
    }),
    z.object({
      kind: z.literal("html"),
      body: z.string().max(ENTRY_BODY_MAX),
      data: z.null(),
      mediaId: z.null(),
    }),
    z.object({
      kind: z.literal("image"),
      body: z.string().max(ENTRY_BODY_MAX),
      data: z.null(),
      mediaId: z.string().uuid("An image entry needs a mediaId."),
    }),
    z.object({
      kind: z.literal("table"),
      body: z.string().max(ENTRY_BODY_MAX),
      data: entryDataSchema,
      mediaId: z.null(),
    }),
  ],
  {
    errorMap: () => ({
      message: `kind must be ${ENTRY_KIND_VALUES} and carry exactly the payload that kind uses.`,
    }),
  }
);

export type EntryCandidate = {
  kind: EntryKind;
  body: string;
  data: unknown;
  mediaId: string | null;
};

export function validateEntryCandidate(
  candidate: EntryCandidate
): { ok: true } | { ok: false; issues: EntryIssue[] } {
  const parsed = entryCandidateSchema.safeParse(candidate);
  if (parsed.success) return { ok: true };
  return {
    ok: false,
    issues: parsed.error.issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    })),
  };
}

/* ------------------------------------------------------ image media resolution */

/**
 * An image entry's mediaId must point at an attachment row that belongs to the
 * same entry and is one of the four raster image types. Nothing else can be
 * rendered in the image slot.
 */
export async function checkImageMedia(
  entryId: string,
  mediaId: string
): Promise<EntryIssue | null> {
  const [row] = await db
    .select({
      id: pageAttachments.id,
      pageId: pageAttachments.pageId,
      mime: pageAttachments.mime,
    })
    .from(pageAttachments)
    .where(eq(pageAttachments.id, mediaId));
  if (!row) {
    return { path: "mediaId", message: "No attachment exists with that id." };
  }
  if (row.pageId !== entryId) {
    return { path: "mediaId", message: "That attachment belongs to a different entry." };
  }
  if (!ENTRY_IMAGE_MIMES.has((row.mime || "").trim().toLowerCase())) {
    return {
      path: "mediaId",
      message: "That attachment is not a PNG, JPEG, GIF or WebP image.",
    };
  }
  return null;
}
