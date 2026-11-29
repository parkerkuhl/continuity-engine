/**
 * Where image files live (SPEC "Images"). Local: `images/` next to the SQLite file. Hosted: the private Supabase
 * Storage bucket `images`, reached with the signed-in user's session, so its policies keep each account to its
 * own folder (keys start with the owner's user id). Resizing happens here, before the engine sees a file.
 */
import { LocalFileStore, MAX_IMAGE_BYTES, MemoryFileStore, type FileStore, type StoredFile } from "@continuity/core";
import { dirname, join } from "node:path";
import { supabase } from "./auth";

export const IMAGE_BUCKET = "images";

export function localFiles(dbPath: string): FileStore {
  return dbPath === ":memory:" ? new MemoryFileStore() : new LocalFileStore(join(dirname(dbPath), "images"));
}

/** The signed-in user's view of the Storage bucket. */
export function supabaseFiles(): FileStore {
  return {
    async put(key, file) {
      const { error } = await (await supabase()).storage.from(IMAGE_BUCKET).upload(key, file.bytes, { contentType: file.contentType, upsert: false });
      if (error) throw new Error(`Couldn't store the image: ${error.message}`);
    },
    async get(key) {
      const { data, error } = await (await supabase()).storage.from(IMAGE_BUCKET).download(key);
      if (error || !data) return null;
      return { bytes: new Uint8Array(await data.arrayBuffer()), contentType: data.type || "application/octet-stream" };
    },
  };
}

/** The longest side a stored image keeps. */
export const MAX_SIDE = 1600;
const ACCEPTED = new Set(["image/png", "image/jpeg", "image/webp"]);

/**
 * An uploaded file, checked and resized: PNG, JPEG or WebP up to 2 MB, scaled down to MAX_SIDE and stored as
 * WebP (PNG kept as PNG only when it can't shrink). Returns an error message for the user instead of throwing.
 */
export async function prepareUpload(file: File): Promise<StoredFile | string> {
  if (!ACCEPTED.has(file.type)) return "Images must be PNG, JPEG or WebP.";
  if (file.size > MAX_IMAGE_BYTES) return "Images are 2 MB at most.";
  const input = Buffer.from(await file.arrayBuffer());
  try {
    const sharp = (await import("sharp")).default;
    const out = await sharp(input).rotate().resize({ width: MAX_SIDE, height: MAX_SIDE, fit: "inside", withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();
    return { bytes: new Uint8Array(out), contentType: "image/webp" };
  } catch {
    return "That file isn't a readable image.";
  }
}
