import type { ImageRef } from "@continuity/core";
import { setImage } from "@/app/actions";
import { ActionForm } from "./action-form";

/** The URL the web app serves an image from (`app/img/[...key]`). */
export const imageUrl = (ref: ImageRef) => `/img/${ref.key.split("/").map(encodeURIComponent).join("/")}`;

/**
 * Gap list Phase 4 (SPEC "Images"): a page's portrait or picture, or a world's cover, with the form that adds,
 * replaces or removes it. Images come from the web app only; the GM only reads that a page has one.
 */
export function ImageCard({
  image,
  target,
  path,
  name,
  kind,
}: {
  image: ImageRef | null;
  target: { entityId: string } | { worldId: string };
  path: string;
  name: string;
  kind: "image" | "cover";
}) {
  const hidden = (
    <>
      {"entityId" in target ? <input type="hidden" name="entityId" value={target.entityId} /> : <input type="hidden" name="worldId" value={target.worldId} />}
      <input type="hidden" name="path" value={path} />
    </>
  );
  const what = kind === "cover" ? "cover image" : "image";
  return (
    <section aria-label={kind === "cover" ? "Cover image" : "Image"} className={image ? "card-sm flex flex-col gap-2 overflow-hidden p-0" : "card-sm flex flex-col gap-2"}>
      {image ? (
        // eslint-disable-next-line @next/next/no-img-element -- served from our own route; sizes vary
        <img src={imageUrl(image)} alt={image.alt || `${name}`} className={`w-full object-cover ${kind === "cover" ? "max-h-72" : "max-h-[420px]"}`} />
      ) : (
        <p className="text-[13px] text-faint">No {what} yet.</p>
      )}
      <details className={`text-[13px] ${image ? "px-4 pb-3" : ""}`}>
        <summary className="link cursor-pointer list-none [&::-webkit-details-marker]:hidden">{image ? `Change ${what}` : `Add ${kind === "cover" ? "a" : "an"} ${what}`}</summary>
        <ActionForm action={setImage} className="mt-2 flex flex-col gap-2">
          {hidden}
          <input type="hidden" name="intent" value="upload" />
          <label className="flex flex-col gap-1 text-xs font-semibold text-muted">
            {image ? "New file (optional)" : "File"}
            <input type="file" name="file" accept="image/png,image/jpeg,image/webp" className="text-[13px] font-normal text-body" />
          </label>
          <label className="flex flex-col gap-1 text-xs font-semibold text-muted">
            Alt text
            <input name="alt" defaultValue={image?.alt ?? ""} maxLength={300} placeholder={`What the ${what} shows`} className="input font-normal" />
          </label>
          <p className="text-xs text-faint">PNG, JPEG or WebP, 2 MB at most. Large images are scaled down. The GM can&apos;t see images, only that the page has one.</p>
          <button className="btn btn-sm self-start">{image ? "Save" : `Add ${what}`}</button>
        </ActionForm>
        {image && (
          <ActionForm action={setImage} className="mt-2">
            {hidden}
            <input type="hidden" name="intent" value="remove" />
            <button className="btn btn-sm">Remove {what}</button>
          </ActionForm>
        )}
      </details>
    </section>
  );
}
