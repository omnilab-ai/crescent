/**
 * Blob storage for page attachments.
 *
 * The route layer talks to `BlobStore`, never to the filesystem directly, so
 * swapping local disk for R2/S3 later is one constructor call and no route
 * changes. Keys are always server-minted (`<uuid>.<ext>`), and every store
 * implementation must treat a key containing a path separator as unusable —
 * a key from the database is never trusted as a path component.
 */
import { createReadStream, promises as fs } from "node:fs";
import type { Readable } from "node:stream";
import path from "node:path";

export type StoredObject = {
  /** Byte stream, ready to hand to a Response body. */
  stream: Readable;
  size: number;
};

export interface BlobStore {
  /** Write bytes under `key`, creating the backing container if needed. */
  put(key: string, bytes: Uint8Array): Promise<void>;
  /** Open a stored object; null when it is missing or the key is unsafe. */
  open(key: string): Promise<StoredObject | null>;
  /** Remove an object. Missing bytes are not an error. */
  delete(key: string): Promise<void>;
  /** Public URL when the backend can serve bytes itself (object stores); null
   *  means the API route streams the bytes instead. */
  url(key: string): string | null;
}

/** A key is usable only as one path segment. */
export function isSafeKey(key: string): boolean {
  return key.length > 0 && path.basename(key) === key && !key.includes("..");
}

/** Local-disk store: one directory, one file per key. */
export class LocalDiskStore implements BlobStore {
  constructor(private readonly root: string) {}

  async put(key: string, bytes: Uint8Array): Promise<void> {
    if (!isSafeKey(key)) throw new Error("unsafe storage key");
    await fs.mkdir(this.root, { recursive: true });
    await fs.writeFile(path.join(this.root, key), bytes);
  }

  async open(key: string): Promise<StoredObject | null> {
    if (!isSafeKey(key)) return null;
    const file = path.join(this.root, key);
    try {
      const stat = await fs.stat(file);
      if (!stat.isFile()) return null;
      return { stream: createReadStream(file), size: stat.size };
    } catch {
      return null;
    }
  }

  async delete(key: string): Promise<void> {
    if (!isSafeKey(key)) return;
    try {
      // force:true swallows ENOENT — bytes that are already gone are a done deal.
      await fs.rm(path.join(this.root, key), { force: true });
    } catch (err) {
      console.error(
        "[crescent] attachment cleanup failed:",
        err instanceof Error ? err.message : err,
      );
    }
  }

  url(): string | null {
    // Served by GET /attachments/:id/file, not by a public URL.
    return null;
  }
}
