/**
 * Images in an export (SPEC "Images", "Page format and export layout"). A page's front matter names its image
 * as `image: {file: images/<slug>.<ext>, alt: ...}`, relative to the folder the page's export root is in (the
 * world folder, or the campaign folder for a campaign-only page); the world's cover is `cover` in the load
 * guide, file `images/_cover.<ext>`. The files themselves are binary, so they travel beside the text `Files`.
 */
import { z } from "zod";
import { contentTypeOf, type FileStore } from "../files";
import type { ImageRef, ImageType } from "../enums";
import { IMAGE_TYPES } from "../enums";
import type { Storage, WriteMeta } from "../storage/types";
import { randomUUID } from "node:crypto";

export type ImageFiles = Map<string, Uint8Array>;

export const ImageFrontMatter = z.object({ file: z.string().regex(/^images\/[A-Za-z0-9_.-]+$/, "must be images/<file>"), alt: z.string().max(300).default("") });
export type ImageFrontMatter = z.infer<typeof ImageFrontMatter>;

const extOf = (ref: ImageRef) => ref.key.slice(ref.key.lastIndexOf(".") + 1);
export const COVER_NAME = "_cover";

/** The front matter for an image, or undefined when there is none. */
export function imageFm(ref: ImageRef | null, name: string): ImageFrontMatter | undefined {
  return ref ? { file: `images/${name}.${extOf(ref)}`, alt: ref.alt } : undefined;
}

/** Copy each image's bytes from the file store into `out` at `<root>/<file>`. A file the store lacks is left out. */
export async function collectImage(store: FileStore, ref: ImageRef | null, root: string, name: string, out: ImageFiles): Promise<void> {
  const fm = imageFm(ref, name);
  if (!fm) return;
  const file = await store.get(ref!.key);
  if (file) out.set(`${root}/${fm.file}`, file.bytes);
}

/** Read an imported image from the bundle into the file store; returns its ref, or null when the file isn't there. */
export async function storeImage(store: FileStore, images: ImageFiles, root: string, fm: ImageFrontMatter | undefined, ownerId: string): Promise<ImageRef | null> {
  if (!fm) return null;
  const bytes = images.get(`${root}${fm.file}`);
  const type = contentTypeOf(fm.file);
  if (!bytes || !type) return null;
  const key = `${ownerId}/${randomUUID()}.${IMAGE_TYPES[type as ImageType]}`;
  await store.put(key, { bytes, contentType: type });
  return { key, alt: fm.alt, uploadedBy: null };
}

export interface ImageImport {
  files: ImageFiles;
  store: FileStore;
}

/** Set an imported page's image (one entity write), when the bundle has its file. */
export async function applyPageImage(storage: Storage, images: ImageImport | undefined, root: string, entityId: string, fm: ImageFrontMatter | undefined, ownerId: string, meta: WriteMeta): Promise<void> {
  if (!images || !fm) return;
  const ref = await storeImage(images.store, images.files, root, fm, ownerId);
  if (ref) await storage.updateEntity(entityId, { image: ref }, meta);
}
