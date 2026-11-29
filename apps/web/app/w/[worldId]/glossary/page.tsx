import { GlossaryScreen } from "@/components/glossary";
import { scopeTitle, worldScope } from "@/lib/server";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ worldId: string }> }) {
  return scopeTitle(await worldScope((await params).worldId), "Glossary");
}

export default async function WorldGlossary({ params, searchParams }: { params: Promise<{ worldId: string }>; searchParams: Promise<{ q?: string }> }) {
  const scope = await worldScope((await params).worldId);
  const { q } = await searchParams;
  return <GlossaryScreen scope={scope} {...(q && { query: q })} />;
}
