import { WikiBrowser, WikiHeader } from "@/components/wiki-browser";
import { WorldHome } from "@/components/world-home";
import { scopeTitle, worldScope } from "@/lib/server";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ worldId: string }> }) {
  return scopeTitle(await worldScope((await params).worldId), "Wiki");
}

export default async function WorldWiki({ params, searchParams }: { params: Promise<{ worldId: string }>; searchParams: Promise<{ q?: string; source?: string; type?: string; view?: string }> }) {
  const scope = await worldScope((await params).worldId);
  const { q, source, type, view } = await searchParams;
  return (
    <>
      <WikiHeader scope={scope} title={scope.world.name} />
      {!q && !type && !source && <WorldHome scope={scope} />}
      <WikiBrowser scope={scope} {...(q && { query: q })} {...(source && { source })} {...(type && { type })} {...(view && { view })} />
    </>
  );
}
