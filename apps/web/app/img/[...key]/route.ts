import { app } from "@/lib/server";

export const dynamic = "force-dynamic";

/** An image file (SPEC "Images") by its file store key. Keys never change, so the browser may keep it. */
export async function GET(_: Request, { params }: { params: Promise<{ key: string[] }> }) {
  const key = (await params).key.map(decodeURIComponent).join("/");
  const file = await (await app()).engine.readImage(key);
  if (!file) return new Response("Not found", { status: 404 });
  return new Response(Buffer.from(file.bytes), {
    headers: { "content-type": file.contentType, "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff" },
  });
}
