/**
 * File store (SPEC "Images"): where image files live. Supabase Storage on the hosted app (implemented in
 * apps/web, since it needs the signed-in user's session), a folder next to the SQLite file locally, memory in tests.
 * Files are never deleted: an earlier version of a page can point back at an older image.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, normalize, sep } from "node:path";
import { IMAGE_TYPES, type ImageType } from "./enums";

export interface StoredFile {
  bytes: Uint8Array;
  contentType: string;
}

export interface FileStore {
  put(key: string, file: StoredFile): Promise<void>;
  get(key: string): Promise<StoredFile | null>;
}

/** The content type for a key's extension (keys end in .png, .jpg or .webp). */
export function contentTypeOf(key: string): ImageType | null {
  const ext = key.slice(key.lastIndexOf(".") + 1).toLowerCase();
  const hit = Object.entries(IMAGE_TYPES).find(([, e]) => e === ext || (ext === "jpeg" && e === "jpg"));
  return hit ? (hit[0] as ImageType) : null;
}

/** Keys are `<owner id>/<uuid>.<ext>`: no `..`, no leading slash. */
export function safeKey(key: string): boolean {
  return /^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/.test(key) && !key.includes("..");
}

export class MemoryFileStore implements FileStore {
  private files = new Map<string, StoredFile>();
  async put(key: string, file: StoredFile): Promise<void> {
    this.files.set(key, { bytes: new Uint8Array(file.bytes), contentType: file.contentType });
  }
  async get(key: string): Promise<StoredFile | null> {
    return this.files.get(key) ?? null;
  }
}

/** A folder on disk (local installs: `images/` next to the database file). */
export class LocalFileStore implements FileStore {
  constructor(readonly dir: string) {}
  private path(key: string): string {
    if (!safeKey(key)) throw new Error(`bad file key ${key}`);
    const p = normalize(join(this.dir, key));
    if (!p.startsWith(normalize(this.dir) + sep)) throw new Error(`bad file key ${key}`);
    return p;
  }
  async put(key: string, file: StoredFile): Promise<void> {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, file.bytes);
  }
  async get(key: string): Promise<StoredFile | null> {
    try {
      return { bytes: new Uint8Array(await readFile(this.path(key))), contentType: contentTypeOf(key) ?? "application/octet-stream" };
    } catch {
      return null;
    }
  }
}
